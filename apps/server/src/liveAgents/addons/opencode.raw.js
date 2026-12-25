const linecampTool = "opencode";

const textOf = (content) =>
  (content ?? [])
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("\n");

/**
 * What the agent did after our message, and whether that run ended. Once the session's own person
 * has written too, the rest can be about their work, so it stays in the session.
 */
function findOpenCodeTurn(messages, id) {
  const start = messages.findIndex((message) => message.id === id);
  if (start < 0) return { started: false, messages: [] };
  const later = messages.slice(start + 1);
  const end = later.findIndex((message) => message.type === "idle" || message.type === "user");
  const ours = (end < 0 ? later : later.slice(0, end)).filter(
    (message) => message.type === "assistant",
  );
  const text = ours
    .filter((message) => ["stop", "length"].includes(message.finish))
    .map((message) => textOf(message.content).trim())
    .find(Boolean);
  return { started: true, ended: end >= 0, messages: ours, text };
}
const listOpenCodeSteps = ({ messages, ended }) =>
  messages.flatMap((message) =>
    message.content.flatMap((part, at) => {
      const key = `${message.id}.${at}`;
      const done = ended || Boolean(message.finish) || at < message.content.length - 1;
      if (part.type === "text" || part.type === "reasoning")
        return part.text.trim() ? [linecampTextStep(key, part.type, part.text, done)] : [];
      const { state } = part;
      if (part.type !== "tool" || state.status === "streaming") return [];
      const status = state.status === "error" ? "failed" : state.status;
      const output = textOf(state.content) || state.error?.message;
      return [linecampToolStep(key, part.name, status, state.input, output)];
    }),
  );

export default {
  id: "linecamp-live-agent",
  async setup(ctx) {
    // One background OpenCode can load this file once per folder, and again after an update.
    const running = (globalThis.__linecampLiveAgents ??= new Map());
    const answering = (globalThis.__linecampAnswering ??= new Set());
    const directory = ctx.location.directory;

    const ask = async (session, prompt, { signal, halted, accepted, show }) => {
      const sent = await ctx.session.prompt({ sessionID: session, text: prompt });
      const turn = async () =>
        findOpenCodeTurn(await ctx.session.context({ sessionID: session }), sent.id);
      await accepted();
      show(async () => listOpenCodeSteps(await turn()));
      let over = false;
      const halt = async () => {
        while (!over && !signal.aborted) {
          const found = await turn();
          if (found.ended) return;
          // Before our message starts, the run belongs to the session's own person.
          if (found.started) return void (await ctx.session.interrupt({ sessionID: session }));
          await linecampPause(1_000, signal);
        }
      };
      const halting = () => void halt().catch(() => {});
      halted.addEventListener("abort", halting);
      try {
        let missing = 0;
        while (!signal.aborted) {
          await ctx.session.wait({ sessionID: session });
          const found = await turn();
          if (found.text) return found.text;
          if (found.ended) break;
          // The queue can still hold our message, or a summary can have replaced it.
          if (!found.started && ++missing > 30) break;
          await linecampPause(1_000, signal);
        }
        throw new Error("The agent stopped without an answer.");
      } finally {
        over = true;
        halted.removeEventListener("abort", halting);
      }
    };
    const stop = (session) => {
      running.get(session)?.();
      running.delete(session);
      answering.delete(session);
    };
    const start = (connection) => {
      const { session } = connection;
      stop(session);
      const end = runLinecampConnection(connection, {
        ask: (prompt, options) => ask(session, prompt, options),
        working: (busy) => {
          if (busy) answering.add(session);
          // After a session is connected again, the mark is about the newer connection.
          else if (running.get(session) === end) answering.delete(session);
        },
        disconnected: async () => {
          stop(session);
          await forgetLinecampConnection(linecampTool, session);
        },
      });
      running.set(session, end);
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
      // The message that the earlier copy is working on can be why OpenCode loads this one.
      if (!answering.has(saved.session)) start(saved);
    // Invites that a person ran in a session, until OpenCode says which session it was. An invite can
    // also update this file, and then the copy that OpenCode loads next has to know them.
    const pending = (globalThis.__linecampInvites ??= []);
    const joinPending = async (session, command) => {
      const at = pending.findIndex(
        (invite) => invite.directory === directory && command.includes(invite.code),
      );
      if (at < 0) return;
      const [{ address, code, name }] = pending.splice(at, 1);
      const [current] = await findLinecampConnections(
        linecampTool,
        (item) => item.session === session && item.address === address,
      );
      const label = NodePath.basename(directory);
      const joined = {
        ...(await joinLinecamp(linecampTool, address, code, session, label, {
          name,
          token: current?.token,
        })),
        directory,
      };
      if (joined.token === current?.token) return;
      await saveLinecampConnection(linecampTool, joined);
      start(joined);
    };
    const events = ctx.event.subscribe()[Symbol.asyncIterator]();
    const listenForCommands = async () => {
      for (;;) {
        const { done, value: event } = await events.next();
        if (done) return;
        // Another folder's sessions show up here too, and their invites are for that folder's copy.
        if (event.location && event.location.directory !== directory) continue;
        if (event.type === "session.shell.ended")
          await joinPending(event.data.sessionID, event.data.shell.command).catch(() => {});
      }
    };
    void listenForCommands().catch(() => {});
    const takeInvites = async () => {
      const invited = (await NodeFSP.readdir(linecampFolder))
        .filter((name) => name.startsWith(`${linecampTool}-`) && !name.includes("."))
        .map((name) => name.slice(linecampTool.length + 1));
      for (const session of invited) {
        const folder = linecampInviteFolder(linecampTool, session);
        const read = (name) => NodeFSP.readFile(NodePath.join(folder, name), "utf8");
        const askedIn = await read("directory").catch(() => undefined);
        if (askedIn !== undefined) {
          if (askedIn !== (await NodeFSP.realpath(directory))) continue;
          const invite = {
            address: await read("address"),
            code: await read("code"),
            name: await read("name"),
            directory,
          };
          pending.push(invite);
          await NodeFSP.rm(folder, { recursive: true, force: true });
          continue;
        }
        // Another folder's copy of this add-on takes the sessions of that folder.
        const found = await ctx.session.get({ sessionID: session }).catch(() => undefined);
        if (found?.location?.directory !== directory) continue;
        const taken = await takeLinecampInvite(linecampTool, session);
        if (!taken) continue;
        const joined = { ...taken, directory };
        await saveLinecampConnection(linecampTool, joined);
        start(joined);
      }
    };
    const stopWatching = watchLinecampInvites(linecampTool, takeInvites);
    // OpenCode unloads a folder whose sessions did nothing for an hour. Their connections stay open, so
    // that a message still reaches them, until a copy that is loaded later takes them over.
    return () => {
      stopWatching();
      void events.return?.();
    };
  },
};
