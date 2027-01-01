const linecampTool = "pi";
const textOf = (content) =>
  typeof content === "string"
    ? content
    : content
        .filter((part) => part.type === "text")
        .map((part) => part.text)
        .join("\n");

/**
 * What the agent did after our message. Once the session's own person has written too, the rest
 * can be about their work, so it stays in the session.
 */
function findPiTurn(entries, prompt) {
  const start = entries.findLastIndex(
    (entry) =>
      entry.type === "message" &&
      entry.message.role === "user" &&
      textOf(entry.message.content) === prompt,
  );
  if (start < 0) return { started: false, messages: [] };
  const messages = entries
    .slice(start + 1)
    .filter((entry) => entry.type === "message")
    .map((entry) => entry.message);
  const next = messages.findIndex((message) => message.role === "user");
  const ours = next < 0 ? messages : messages.slice(0, next);
  const text = ours
    .filter(
      (message) => message.role === "assistant" && ["stop", "length"].includes(message.stopReason),
    )
    .map((message) => textOf(message.content).trim())
    .find(Boolean);
  return { started: true, shared: next >= 0, messages: ours, text };
}
function listPiSteps({ messages, shared }, writing) {
  const results = new Map(
    messages
      .filter((message) => message.role === "toolResult")
      .map((message) => [message.toolCallId, message]),
  );
  const written = messages.filter((message) => message.role === "assistant");
  // Pi saves a message once it is complete, so the one being written comes from its events.
  if (writing && !shared && written.at(-1)?.timestamp !== writing.timestamp) written.push(writing);
  return written.flatMap((message, index) =>
    message.content.flatMap((part, at) => {
      const key = `${index}.${at}`;
      const done = message !== writing || at < message.content.length - 1;
      if (part.type === "text" && part.text.trim()) return [linecampTextStep(key, part.text, done)];
      if (part.type !== "toolCall" || message === writing) return [];
      const result = results.get(part.id);
      const status = !result ? "running" : result.isError ? "failed" : "completed";
      return [
        linecampToolStep(key, part.name, status, part.arguments, result && textOf(result.content)),
      ];
    }),
  );
}

/** An invite from before this add-on was loaded. A process number is used again after a while. */
async function takeRecentInvite(id) {
  const left = await NodeFSP.stat(linecampInviteFolder(linecampTool, id)).catch(() => undefined);
  return left && Date.now() - left.mtimeMs < 3_600_000
    ? takeLinecampInvite(linecampTool, id)
    : undefined;
}

export default function linecampLiveAgent(pi) {
  let stop;
  let stopWatching;
  let connection;
  let context;
  let settled = () => {};
  let writing;
  // While the agent works on our message: shows people in LineCamp what an extension asks.
  let permit;
  let dialogs = 0;
  let waitingElsewhere;

  // Pi itself never asks. Extensions that guard its tools do, with a dialog that all of them share.
  const shareConfirm = (ui) => {
    const confirm = ui.confirm?.linecampOriginal ?? ui.confirm;
    if (!confirm) return;
    ui.confirm = async (title, message, options) => {
      if (!permit) return confirm(title, message, options);
      const answeredHere = new AbortController();
      const answeredThere = new AbortController();
      const signals = [answeredThere.signal, ...(options?.signal ? [options.signal] : [])];
      let decision;
      void permit(
        { key: `dialog-${NodeCrypto.randomUUID()}`, action: title, detail: message || title },
        answeredHere.signal,
      ).then(
        (found) => {
          decision = found;
          if (found) answeredThere.abort();
        },
        () => {},
      );
      try {
        const here = await confirm(title, message, {
          ...options,
          signal: AbortSignal.any(signals),
        });
        return decision ? decision !== "deny" : here;
      } finally {
        answeredHere.abort();
      }
    };
    ui.confirm.linecampOriginal = confirm;
  };
  // The other dialogs need more than yes or no, so LineCamp only says that the agent waits.
  pi.on("ui_prompt_start", (event) => {
    if (!permit || event.kind === "confirm") return;
    waitingElsewhere?.abort();
    waitingElsewhere = new AbortController();
    const title = event.title || "The agent is waiting for an answer.";
    void permit(
      {
        key: `prompt-${++dialogs}-${Date.now()}`,
        action: "question",
        detail: title,
        elsewhere: true,
      },
      waitingElsewhere.signal,
    ).catch(() => {});
  });
  pi.on("ui_prompt_end", () => waitingElsewhere?.abort());

  const ask = async (prompt, { signal, halted, accepted, show, permit: showPermission }) => {
    const turn = () => findPiTurn(context.sessionManager.getBranch(), prompt);
    const answer = new Promise((resolve, reject) => {
      const sentAt = Date.now();
      const check = (runEnded) => {
        const found = turn();
        const idle = runEnded || (context.isIdle() && !context.hasPendingMessages());
        // Before our message starts, the run belongs to the session's own person.
        if (!idle && halted.aborted && found.started && !found.shared) context.abort();
        if (!idle) return;
        if (found.text) finish(() => resolve(found.text));
        // A run that ended without our message was already ending when the message came in.
        else if (found.started || Date.now() - sentAt > 30_000)
          finish(() => reject(new Error("The agent stopped without an answer.")));
      };
      const timer = setInterval(() => check(false), 5_000);
      const aborted = () => finish(() => reject(new Error("Disconnected.")));
      const halt = () => check(false);
      const finish = (settle) => {
        clearInterval(timer);
        signal.removeEventListener("abort", aborted);
        halted.removeEventListener("abort", halt);
        settled = () => {};
        settle();
      };
      signal.addEventListener("abort", aborted);
      halted.addEventListener("abort", halt);
      settled = () => check(true);
    });
    // Reported below, after the message is confirmed.
    answer.catch(() => {});
    // Before the message, because a dialog can open before LineCamp has heard that it arrived.
    permit = async (...asked) => {
      const found = turn();
      return found.started && !found.shared ? showPermission(...asked) : undefined;
    };
    try {
      pi.sendUserMessage(prompt, { deliverAs: "followUp" });
      await accepted();
      show(() => listPiSteps(turn(), writing));
      return await answer;
    } finally {
      permit = undefined;
    }
  };
  const showStatus = () =>
    context?.ui.setStatus("linecamp", connection ? `LineCamp: ${connection.name}` : undefined);
  const connectedNotice = (name) =>
    `Connected to LineCamp as ${name}. People in its rooms can now write to this session.`;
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
        ctx.ui.notify(connectedNotice(joined.name), "info");
      } catch (error) {
        ctx.ui.notify(error.message, "error");
      }
    },
  });

  pi.on("session_start", async (event, ctx) => {
    context = ctx;
    // A one-off `pi -p` run must not answer for the open session.
    if (ctx.mode !== "tui" && ctx.mode !== "rpc") return;
    shareConfirm(ctx.ui);
    const session = ctx.sessionManager.getSessionId();
    // Pi does not tell a command that a person runs which session it is in. The invite script reads this.
    process.env.LINECAMP_PI_SESSION = session;
    stopWatching?.();
    stopWatching = watchLinecampInvites(linecampTool, async () => {
      const taken =
        (await takeLinecampInvite(linecampTool, session)) ??
        (await takeRecentInvite(String(process.pid)));
      if (!taken) return;
      const joined = { ...taken, session, file: ctx.sessionManager.getSessionFile() };
      await saveLinecampConnection(linecampTool, joined);
      start(joined);
      ctx.ui.notify(connectedNotice(joined.name), "info");
    });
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
  pi.on("message_update", (event) => {
    if (event.message.role === "assistant") writing = event.message;
  });
  pi.on("message_end", () => {
    writing = undefined;
  });
  pi.on("agent_settled", (_event, ctx) => {
    context = ctx;
    writing = undefined;
    settled();
  });
  pi.on("session_shutdown", () => {
    stopWatching?.();
    stopWatching = undefined;
    stop?.();
    stop = undefined;
    connection = undefined;
  });
}
