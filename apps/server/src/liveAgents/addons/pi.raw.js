const linecampTool = "pi";
const textOf = (content) =>
  typeof content === "string"
    ? content
    : content
        .filter((part) => part.type === "text")
        .map((part) => part.text)
        .join("\n");

/**
 * The first finished answer after our message, or undefined while there is none. Once the session's
 * own person has written too, an answer can be about their work, so it stays in the session.
 */
function findPiAnswer(entries, prompt) {
  const start = entries.findLastIndex(
    (entry) =>
      entry.type === "message" &&
      entry.message.role === "user" &&
      textOf(entry.message.content) === prompt,
  );
  if (start < 0) return { started: false };
  for (const entry of entries.slice(start + 1)) {
    if (entry.type !== "message") continue;
    if (entry.message.role === "user") break;
    if (entry.message.role !== "assistant") continue;
    const text = textOf(entry.message.content).trim();
    if (["stop", "length"].includes(entry.message.stopReason) && text)
      return { started: true, text };
  }
  return { started: true };
}

export default function linecampLiveAgent(pi) {
  let stop;
  let connection;
  let context;
  let settled = () => {};

  const ask = async (prompt, { signal, accepted }) => {
    const answer = new Promise((resolve, reject) => {
      const sentAt = Date.now();
      const check = (runEnded) => {
        const found = findPiAnswer(context.sessionManager.getBranch(), prompt);
        const idle = runEnded || (context.isIdle() && !context.hasPendingMessages());
        if (!idle) return;
        if (found.text) finish(() => resolve(found.text));
        // A run that ended without our message was already ending when the message came in.
        else if (found.started || Date.now() - sentAt > 30_000)
          finish(() => reject(new Error("The agent stopped without an answer.")));
      };
      const timer = setInterval(() => check(false), 5_000);
      const aborted = () => finish(() => reject(new Error("Disconnected.")));
      const finish = (settle) => {
        clearInterval(timer);
        signal.removeEventListener("abort", aborted);
        settled = () => {};
        settle();
      };
      signal.addEventListener("abort", aborted);
      settled = () => check(true);
    });
    // Reported below, after the message is confirmed.
    answer.catch(() => {});
    pi.sendUserMessage(prompt, { deliverAs: "followUp" });
    await accepted();
    return await answer;
  };
  const showStatus = () =>
    context?.ui.setStatus("linecamp", connection ? `LineCamp: ${connection.name}` : undefined);
  const start = (next) => {
    stop?.();
    connection = next;
    stop = runLinecampConnection(next, {
      ask,
      disconnected: async () => {
        if (connection !== next) return;
        connection = undefined;
        await forgetLinecampConnection(linecampTool, next.session);
        showStatus();
        context.ui.notify("LineCamp disconnected this agent.", "warning");
      },
    });
    showStatus();
  };

  pi.registerCommand("linecamp", {
    description: "Connect this session to a LineCamp room",
    handler: async (args, ctx) => {
      context = ctx;
      const command = parseLinecampCommand(args);
      const session = ctx.sessionManager.getSessionId();
      if (command.action === "help") return ctx.ui.notify(linecampUsage, "warning");
      if (command.action === "status")
        return ctx.ui.notify(
          connection
            ? `Connected to ${connection.address} as ${connection.name}.`
            : `Not connected. ${linecampUsage}`,
          "info",
        );
      if (command.action === "off") {
        stop?.();
        stop = undefined;
        connection = undefined;
        await forgetLinecampConnection(linecampTool, session);
        showStatus();
        return ctx.ui.notify("This session no longer answers in LineCamp.", "info");
      }
      try {
        const joined = {
          ...(await joinLinecamp(
            linecampTool,
            command.address,
            command.code,
            session,
            pi.getSessionName() || NodePath.basename(ctx.cwd),
          )),
          file: ctx.sessionManager.getSessionFile(),
        };
        await saveLinecampConnection(linecampTool, joined);
        start(joined);
        ctx.ui.notify(
          `Connected to LineCamp as ${joined.name}. People in its rooms can now write to this session.`,
          "info",
        );
      } catch (error) {
        ctx.ui.notify(error.message, "error");
      }
    },
  });

  pi.on("session_start", async (event, ctx) => {
    context = ctx;
    // A one-off `pi -p` run must not answer for the open session.
    if (ctx.mode !== "tui" && ctx.mode !== "rpc") return;
    const session = ctx.sessionManager.getSessionId();
    // /new and /fork continue in the same terminal, so the agent people write to moves along.
    const moved = event.reason === "new" || event.reason === "fork";
    const [saved] = await findLinecampConnections(
      linecampTool,
      (item) =>
        item.session === session ||
        (moved && event.previousSessionFile && item.file === event.previousSessionFile),
    );
    if (!saved) return;
    if (saved.session === session) return start(saved);
    const next = { ...saved, session, file: ctx.sessionManager.getSessionFile() };
    await saveLinecampConnection(linecampTool, next);
    await forgetLinecampConnection(linecampTool, saved.session);
    start(next);
  });
  pi.on("agent_settled", (_event, ctx) => {
    context = ctx;
    settled();
  });
  pi.on("session_shutdown", () => {
    stop?.();
    stop = undefined;
    connection = undefined;
  });
}
