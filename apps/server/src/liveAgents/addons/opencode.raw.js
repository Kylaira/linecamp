const linecampTool = "opencode";

/**
 * The first finished answer after our message, or how the run ended without one. Once the session's
 * own person has written too, an answer can be about their work, so it stays in the session.
 */
function findOpenCodeAnswer(messages, id) {
  const start = messages.findIndex((message) => message.id === id);
  if (start < 0) return { started: false };
  for (const message of messages.slice(start + 1)) {
    if (message.type === "assistant") {
      const text = message.content
        .filter((part) => part.type === "text")
        .map((part) => part.text)
        .join("\n")
        .trim();
      if (["stop", "length"].includes(message.finish) && text) return { started: true, text };
    }
    if (message.type === "idle" || message.type === "user") return { started: true, ended: true };
  }
  return { started: true };
}

export default {
  id: "linecamp-live-agent",
  async setup(ctx) {
    // One background OpenCode can load this file once per folder, and again after an update.
    const running = (globalThis.__linecampLiveAgents ??= new Map());
    const mine = new Set();
    const directory = ctx.location.directory;

    const ask = async (session, prompt, { signal, accepted }) => {
      const sent = await ctx.session.prompt({ sessionID: session, text: prompt });
      await accepted();
      let missing = 0;
      while (!signal.aborted) {
        await ctx.session.wait({ sessionID: session });
        const answer = findOpenCodeAnswer(
          await ctx.session.context({ sessionID: session }),
          sent.id,
        );
        if (answer.text) return answer.text;
        if (answer.ended) break;
        // The queue can still hold our message, or a summary can have replaced it.
        if (!answer.started && ++missing > 30) break;
        await linecampPause(1_000, signal);
      }
      throw new Error("The agent stopped without an answer.");
    };
    const stop = (session) => {
      running.get(session)?.();
      running.delete(session);
      mine.delete(session);
    };
    const start = (connection) => {
      const { session } = connection;
      stop(session);
      mine.add(session);
      running.set(
        session,
        runLinecampConnection(connection, {
          ask: (prompt, options) => ask(session, prompt, options),
          disconnected: async () => {
            stop(session);
            await forgetLinecampConnection(linecampTool, session);
          },
        }),
      );
    };

    await ctx.command.transform((editor) => {
      editor.add({
        name: "linecamp",
        description: "Connect this session to a LineCamp room",
        execute: async ({ sessionID, prompt }) => {
          const command = parseLinecampCommand(prompt?.text ?? "");
          if (command.action === "off") {
            stop(sessionID);
            await forgetLinecampConnection(linecampTool, sessionID);
            return;
          }
          if (command.action === "status" && running.has(sessionID)) return;
          if (command.action !== "join") throw new Error(linecampUsage);
          const joined = {
            ...(await joinLinecamp(
              linecampTool,
              command.address,
              command.code,
              sessionID,
              NodePath.basename(directory),
            )),
            directory,
          };
          await saveLinecampConnection(linecampTool, joined);
          start(joined);
        },
      });
    });
    for (const saved of await findLinecampConnections(
      linecampTool,
      (item) => item.directory === directory,
    ))
      start(saved);
    return () => {
      for (const session of mine) stop(session);
    };
  },
};
