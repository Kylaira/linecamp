const linecampTool = "opencode";

const textOf = (content) =>
  (content ?? [])
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("\n");

const startsLinecampTurn = (message) => message.text?.startsWith("[LineCamp ") ?? false;
/**
 * What the agent did after our message, and whether that run ended. A subagent goes on in the
 * background and wakes the agent when it is done, and what follows is still about our message. What
 * the session's own person started can be about their work, so it stays in the session.
 */
function findOpenCodeTurn(messages, id) {
  const turn = { started: false, shared: false, ended: false, messages: [] };
  const ours = new Set();
  const theirs = new Set();
  const running = new Set();
  let mine = false;
  let idle = false;
  for (const message of messages) {
    if (message.type === "user") {
      if (turn.started) turn.shared = true;
      if (message.id === id) turn.started = true;
      mine = message.id === id || startsLinecampTurn(message);
      idle = false;
    } else if (message.type === "idle") idle = true;
    else if (message.type === "synthetic" && message.metadata?.source === "subagent") {
      const subagent = message.metadata.childID;
      running.delete(subagent);
      if (idle) mine = ours.has(subagent);
      idle = false;
    } else if (message.type === "assistant") {
      for (const { type, state } of message.content ?? []) {
        const subagent = type === "tool" ? state.metadata?.sessionID : undefined;
        if (!subagent) continue;
        (mine ? ours : theirs).add(subagent);
        if (mine && state.status === "completed" && state.metadata.status === "running")
          running.add(subagent);
      }
      if (mine && turn.started && !turn.shared) turn.messages.push(message);
    }
  }
  const text = turn.messages
    .filter((message) => ["stop", "length"].includes(message.finish))
    .map((message) => textOf(message.content).trim())
    .findLast(Boolean);
  turn.ended = turn.started && (turn.shared || idle || !mine);
  return { ...turn, text, ours, theirs, running };
}
const listOpenCodeSteps = ({ messages, ended }) =>
  messages.flatMap((message) =>
    message.content.flatMap((part, at) => {
      const key = `${message.id}.${at}`;
      const done = ended || Boolean(message.finish) || at < message.content.length - 1;
      if (part.type === "text")
        return part.text.trim() ? [linecampTextStep(key, part.text, done)] : [];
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

    /** The subagent of this session that is asking, also for one of its own. Undefined for another session. */
    const findSubagent = async (asking, session) => {
      for (let id = asking, depth = 0; id && depth < 10; depth++) {
        const { parentID } = await ctx.session.get({ sessionID: id });
        if (parentID === session) return id;
        id = parentID;
      }
      return undefined;
    };
    /** Lets people in LineCamp answer what OpenCode asks for our message. */
    const passOnPermissions = async (session, turn, permit, over) => {
      // An older OpenCode does not show these to add-ons.
      if (!ctx.permission?.list) return;
      const sessions = new Map([[session, undefined]]);
      const asked = new Map();
      const isOurs = async (subagent) => {
        const { started, ended, ours, theirs } = await turn();
        return ours.has(subagent) || (started && !ended && !theirs.has(subagent));
      };
      const events = ctx.event.subscribe()[Symbol.asyncIterator]();
      // The subagent a session belongs to, undefined for our own session, or null for any other.
      const ownerOf = async (sessionID) => {
        if (!sessions.has(sessionID)) {
          const subagent = await findSubagent(sessionID, session).catch(() => undefined);
          if (!subagent) return null;
          sessions.set(sessionID, subagent);
        }
        return sessions.get(sessionID);
      };
      // Add-ons can see OpenCode's questions but not answer them.
      const questions = new Map();
      const showQuestion = async (form) => {
        const subagent = await ownerOf(form.sessionID);
        if (subagent === null || !(await isOurs(subagent))) return;
        const asking = new AbortController();
        questions.set(form.id, asking);
        const fields = (form.fields ?? []).map(({ title, description }) => description || title);
        const detail = [form.title, ...fields].filter(Boolean).join("\n");
        void permit({ key: form.id, action: "question", detail, elsewhere: true }, asking.signal);
      };
      // A subagent asks in a session of its own, which only its event names.
      const followEvents = async () => {
        for (;;) {
          const { done, value: event } = await events.next();
          if (done) return;
          if (event.type === "permission.asked") await ownerOf(event.data.sessionID);
          else if (event.type === "form.created")
            await showQuestion(event.data.form).catch(() => {});
          else if (event.type === "form.replied" || event.type === "form.cancelled")
            questions.get(event.data.id)?.abort();
        }
      };
      void followEvents().catch(() => {});
      const answer = async (request, asking) => {
        const save = request.save ?? [];
        const decision = await permit(
          {
            key: request.id,
            action: request.action,
            detail: request.resources.join("\n") || request.action,
            ...(request.message ? { reason: request.message } : {}),
            ...(save.length ? { always: save.join(", ") } : {}),
          },
          asking.signal,
        );
        if (!decision) return;
        await ctx.permission.reply({
          sessionID: request.sessionID,
          requestID: request.id,
          decision: decision === "deny" ? "reject" : decision,
          // With a message, the agent hears it and goes on. Without one, its whole run ends.
          ...(decision === "deny" ? { message: "A person declined this in LineCamp." } : {}),
        });
      };
      try {
        for (let round = 0; !over.aborted; round++) {
          // Also those that asked before this add-on listened, now and then, because this reads it all.
          if (round % 5 === 0)
            for (const id of (await turn().catch(() => undefined))?.ours ?? [])
              if (!sessions.has(id)) sessions.set(id, id);
          const open = new Set();
          let complete = true;
          for (const [sessionID, subagent] of sessions)
            for (const request of await ctx.permission.list({ sessionID }).catch(() => {
              complete = false;
              return [];
            })) {
              open.add(request.id);
              if (asked.has(request.id) || !(await isOurs(subagent).catch(() => false))) continue;
              const asking = new AbortController();
              asked.set(request.id, asking);
              // A failed reply leaves it open, so it is shown again.
              void answer(request, asking).catch(() => asked.delete(request.id));
            }
          // Someone answered it in the session itself.
          if (complete)
            for (const [id, asking] of asked)
              if (!open.has(id)) {
                asking.abort();
                asked.delete(id);
              }
          await linecampPause(1_000, over);
        }
      } finally {
        for (const asking of [...asked.values(), ...questions.values()]) asking.abort();
        void events.return?.();
      }
    };

    const ask = async (session, prompt, { signal, halted, next, accepted, show, permit }) => {
      const sent = await ctx.session.prompt({ sessionID: session, text: prompt });
      const turn = async () =>
        findOpenCodeTurn(await ctx.session.context({ sessionID: session }), sent.id);
      const ended = new AbortController();
      const over = AbortSignal.any([signal, ended.signal]);
      void passOnPermissions(session, turn, permit, over).catch(() => {});
      await accepted();
      show(async () => listOpenCodeSteps(await turn()));
      const watched = new Map();
      const isRunning = (subagent) => {
        const known = watched.get(subagent);
        if (known) return known.running;
        const state = { running: true };
        watched.set(subagent, state);
        const settled = () => (state.running = false);
        ctx.session.wait({ sessionID: subagent }).then(settled, settled);
        return true;
      };
      // A subagent's permission or result would reach nobody once LineCamp has the answer. Another
      // message goes first, though, and its turn watches over the same subagents.
      let quiet = 0;
      const waitsForSubagents = ({ ended, shared, running }) => {
        if (!ended || shared || !running.size || halted.aborted || next.aborted) return false;
        for (const known of watched.keys()) if (!running.has(known)) watched.delete(known);
        // Its result arrives just after it ends. One that OpenCode lost in a restart never reports.
        quiet = [...running].map(isRunning).includes(true) ? 0 : quiet + 1;
        return quiet < 5;
      };
      const halt = async () => {
        while (!over.aborted) {
          const found = await turn();
          if (found.started && !found.shared)
            for (const subagent of found.running)
              await ctx.session.interrupt({ sessionID: subagent }).catch(() => {});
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
        let unsettled = 0;
        while (!signal.aborted) {
          await ctx.session.wait({ sessionID: session });
          const found = await turn();
          if (waitsForSubagents(found)) {
            await linecampPause(1_000, signal);
            continue;
          }
          // A subagent's result can have started the agent again.
          if (found.text && (found.ended || ++unsettled > 5)) return found.text;
          if (found.ended) break;
          // The queue can still hold our message, or a summary can have replaced it.
          if (!found.started && ++missing > 30) break;
          await linecampPause(1_000, signal);
        }
        throw new Error("The agent stopped without an answer.");
      } finally {
        ended.abort();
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
