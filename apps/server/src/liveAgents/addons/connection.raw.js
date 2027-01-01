// linecamp-live-agent
// oxlint-disable no-unused-vars -- The add-on that the server joins to this file uses these.
// Downloaded from a LineCamp server. Connects an agent session that is already open to LineCamp
// rooms. It only makes outgoing requests to that server, and /linecamp off disconnects it.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

const linecampFolder = NodePath.join(
  process.env.XDG_CONFIG_HOME || NodePath.join(NodeOS.homedir(), ".config"),
  "linecamp",
  "live",
);
const linecampBusyInterval = 20_000;
const linecampReplyLimit = 90_000;
const linecampStepInterval = 1_500;
const linecampStepLimit = 8_000;

const linecampFile = (tool, session) =>
  NodePath.join(
    linecampFolder,
    `${tool}-${NodeCrypto.createHash("sha256").update(session).digest("hex").slice(0, 32)}.json`,
  );

/** Every saved connection of this tool that `matches` accepts. */
async function findLinecampConnections(tool, matches) {
  const names = await NodeFSP.readdir(linecampFolder).catch(() => []);
  const found = [];
  for (const name of names) {
    if (!name.startsWith(`${tool}-`) || !name.endsWith(".json")) continue;
    try {
      const saved = JSON.parse(await NodeFSP.readFile(NodePath.join(linecampFolder, name), "utf8"));
      if (saved.address && saved.token && saved.session && matches(saved)) found.push(saved);
    } catch {
      // A damaged file only means this session has to be connected again.
    }
  }
  return found;
}
async function saveLinecampConnection(tool, connection) {
  await NodeFSP.mkdir(linecampFolder, { recursive: true, mode: 0o700 });
  const file = linecampFile(tool, connection.session);
  // The token lets its holder answer as this agent, so other accounts must not read it.
  await NodeFSP.writeFile(`${file}.new`, JSON.stringify(connection), { mode: 0o600 });
  await NodeFSP.rename(`${file}.new`, file);
}
async function forgetLinecampConnection(tool, session) {
  await NodeFSP.rm(linecampFile(tool, session), { force: true });
  await NodeFSP.rm(linecampRoomFile(tool, session), { force: true });
}
const linecampRoomFile = (tool, session) => linecampFile(tool, session).replace(/json$/, "room");
/** With this file, `curl -K` lets the agent read its rooms, and the token stays out of what it types. */
async function saveLinecampRoomFile(tool, { address, session, token }) {
  const file = linecampRoomFile(tool, session);
  const options = [
    `url = "${address}/api/live-agents/room"`,
    `header = "authorization: Bearer ${token}"`,
    'header = "accept: text/plain"',
    'request = "POST"',
    "silent",
    "show-error",
    "max-time = 45",
  ];
  await NodeFSP.mkdir(linecampFolder, { recursive: true, mode: 0o700 });
  await NodeFSP.writeFile(`${file}.new`, `${options.join("\n")}\n`, { mode: 0o600 });
  await NodeFSP.rename(`${file}.new`, file);
  return file;
}

const linecampInviteFolder = (tool, session) => NodePath.join(linecampFolder, `${tool}-${session}`);
/** Takes over the connection that the invite script left in a folder named after the session. */
async function takeLinecampInvite(tool, session) {
  const folder = linecampInviteFolder(tool, session);
  const taken = `${folder}.taken`;
  try {
    await NodeFSP.rename(folder, taken);
  } catch {
    return undefined;
  }
  try {
    const read = async (name) =>
      (await NodeFSP.readFile(NodePath.join(taken, name), "utf8")).trim();
    const token = (await read("token")).replace(/^authorization: Bearer /, "");
    return { address: await read("address"), session, token, name: await read("name") };
  } finally {
    await NodeFSP.rm(taken, { recursive: true, force: true });
  }
}
/** Calls `look` now and each time an invite may have come in. Returns a function that stops this. */
function watchLinecampInvites(tool, look) {
  const run = () => void look().catch(() => {});
  let watcher;
  try {
    NodeFS.mkdirSync(linecampFolder, { recursive: true, mode: 0o700 });
    watcher = NodeFS.watch(linecampFolder, (_event, name) => {
      if (name?.startsWith(`${tool}-`) && !name.includes(".")) run();
    });
    watcher.on("error", () => {});
    watcher.unref();
  } catch {
    // Without a watcher, an invited session connects the next time it opens.
  }
  run();
  return () => watcher?.close();
}

async function linecampRequest(address, path, token, body, signal) {
  const timeout = AbortSignal.timeout(45_000);
  const response = await fetch(`${address}/api/live-agents/${path}`, {
    method: "POST",
    // Following a redirect could hand the token to another server.
    redirect: "error",
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  const result = await response.json().catch(() => null);
  if (response.ok && result) return result;
  const error = new Error(result?.message || `LineCamp answered with status ${response.status}.`);
  error.status = response.status;
  throw error;
}

/** Reads what someone typed after /linecamp. */
function parseLinecampCommand(text) {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return { action: "status" };
  if (words.length === 1 && words[0].toLowerCase() === "off") return { action: "off" };
  if (words.length === 2) {
    try {
      const url = new URL(words[0]);
      if (url.protocol === "https:" || url.protocol === "http:")
        return { action: "join", address: url.origin, code: words[1] };
    } catch {
      // Falls through to the usage message.
    }
  }
  return { action: "help" };
}
const linecampUsage =
  "Copy the /linecamp line from LineCamp: open a room, choose Add agent, then Connect a running agent. /linecamp off disconnects.";

/** `invited` holds the name for an invited agent, and the token of the agent this session already is. */
async function joinLinecamp(tool, address, code, session, label, invited = {}) {
  let result;
  try {
    result = await linecampRequest(address, "join", invited.token, {
      code,
      tool,
      ...(invited.name ? { name: invited.name } : {}),
      host: NodeOS.hostname().slice(0, 200),
      session: label.slice(0, 200),
    });
  } catch (error) {
    if (error.status) throw error;
    throw new Error(`This computer cannot reach LineCamp at ${address}.`, { cause: error });
  }
  return { address, session, token: result.token, name: result.name };
}

const linecampPause = (milliseconds, signal) =>
  new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, milliseconds);
    signal.addEventListener("abort", done);
    if (signal.aborted) done();
  });

const linecampCut = (text, limit) =>
  text.length > limit ? `${text.slice(0, limit)}\n\n[The rest did not fit.]` : text;
/**
 * One step of the agent's work: something it wrote, or a tool it used. What it only thought never
 * leaves its session.
 */
const linecampTextStep = (key, text, done) => ({
  key,
  kind: "text",
  status: done ? "completed" : "running",
  text: linecampCut(text, linecampReplyLimit),
});
function linecampToolStep(key, title, status, input, output) {
  const json = JSON.stringify(input ?? {}, (_name, value) =>
    typeof value === "string" ? linecampCut(value, linecampStepLimit) : value,
  );
  return {
    key,
    kind: "tool",
    status,
    title: title.slice(0, 200),
    ...(json.length > linecampReplyLimit ? {} : { input: json }),
    ...(output ? { text: linecampCut(output, linecampStepLimit) } : {}),
  };
}

/**
 * Takes one message at a time. `ask` puts the text in the session and returns the agent's answer. It
 * calls `accepted` once the session has the message, and `permit` to let people answer what the tool
 * asks. `next` aborts once another message waits. `working` hears when a message comes in and when LineCamp has its answer.
 */
function runLinecampConnection(connection, { ask, disconnected, working = () => {} }) {
  const stopped = new AbortController();
  const { signal } = stopped;
  const send = (path, body, until = signal) =>
    linecampRequest(connection.address, path, connection.token, body, until);
  const refused = (error) => error.status === 401;
  const report = async (body) => {
    for (let wait = 1_000; !signal.aborted; wait = Math.min(wait * 2, 60_000)) {
      try {
        return await send("report", body);
      } catch (error) {
        if (refused(error)) throw error;
        // Any other refusal would be repeated, and the agent can still take the next message.
        if (error.status >= 400 && error.status < 500) return undefined;
        await linecampPause(wait, signal);
      }
    }
  };
  const answer = async ({ id, prompt }) => {
    const finished = new AbortController();
    const halted = new AbortController();
    const next = new AbortController();
    const until = AbortSignal.any([signal, finished.signal]);
    // LineCamp holds this request until someone stops the work.
    const stayBusy = async () => {
      while (!until.aborted) {
        const asked = Date.now();
        try {
          const body = halted.signal.aborted
            ? { busy: true }
            : { busy: true, id, ...(next.signal.aborted ? {} : { next: true }) };
          const found = await send("poll", body, until);
          if (found.stop) halted.abort();
          if (found.next) {
            next.abort();
            continue;
          }
        } catch (error) {
          // Disconnect ends the work too. After any other error, the next request says the same.
          if (refused(error)) halted.abort();
        }
        // An older server answers at once.
        if (halted.signal.aborted || Date.now() - asked < 1_000)
          await linecampPause(linecampBusyInterval, until);
      }
    };
    let steps;
    const sent = new Map();
    const showSteps = async (end) => {
      const changed = (await steps?.())?.filter(
        (step) => sent.get(step.key) !== JSON.stringify(step),
      );
      while (changed?.length) {
        const items = [];
        let size = 0;
        while (changed.length && items.length < 50 && size < 200_000) {
          const step = changed.shift();
          items.push(step);
          size += JSON.stringify(step).length;
        }
        if ((await send("activity", { id, items }, end)).stop) halted.abort();
        for (const step of items) sent.set(step.key, JSON.stringify(step));
      }
    };
    const followSteps = async () => {
      while (!until.aborted) {
        await linecampPause(linecampStepInterval, until);
        try {
          if (!until.aborted) await showSteps(until);
        } catch (error) {
          if (refused(error)) halted.abort();
          // An older server has no place for steps.
          if (error.status >= 400 && error.status < 500) return void (steps = undefined);
        }
      }
    };
    const permit = async (permission, asking) => {
      const waiting = AbortSignal.any([until, asking]);
      const shown = {
        ...permission,
        action: permission.action.slice(0, 200) || "permission",
        ...(permission.detail ? { detail: linecampCut(permission.detail, linecampStepLimit) } : {}),
        ...(permission.always ? { always: linecampCut(permission.always, 1_000) } : {}),
      };
      for (let wait = 1_000; !waiting.aborted;) {
        const asked = Date.now();
        try {
          const found = await send("permission", { id, permission: shown }, waiting);
          if (found.stop) halted.abort();
          if (found.stop || found.decision) return found.decision ?? undefined;
          wait = 1_000;
        } catch (error) {
          if (waiting.aborted) return undefined;
          if (refused(error)) halted.abort();
          // An older server has no place for this, and the tool still asks in its own session.
          if (error.status >= 400 && error.status < 500) return undefined;
          wait = Math.min(wait * 2, 10_000);
        }
        if (Date.now() - asked < 1_000) await linecampPause(wait, waiting);
      }
      return undefined;
    };
    const background = [stayBusy(), followSteps()];
    let result;
    try {
      const text = await ask(prompt, {
        signal,
        halted: halted.signal,
        next: next.signal,
        accepted: () => report({ id, status: "delivered" }),
        show: (list) => (steps = list),
        permit,
      });
      result = { id, status: "replied", text: linecampCut(text, linecampReplyLimit) };
    } catch (error) {
      if (signal.aborted || refused(error)) throw error;
      result = { id, status: "failed" };
    } finally {
      finished.abort();
      await Promise.all(background);
    }
    await showSteps(signal).catch(() => {});
    await report(result);
  };
  void (async () => {
    // Without it, the agent only answers what it is sent.
    const roomFile = await saveLinecampRoomFile(linecampTool, connection).catch(() => undefined);
    let wait = 1_000;
    while (!signal.aborted) {
      try {
        const { delivery } = await send("poll", roomFile ? { roomFile } : {});
        wait = 1_000;
        if (!delivery) continue;
        working(true);
        try {
          await answer(delivery);
        } finally {
          working(false);
        }
      } catch (error) {
        if (signal.aborted) return;
        if (refused(error)) {
          stopped.abort();
          await disconnected();
          return;
        }
        await linecampPause(wait, signal);
        wait = Math.min(wait * 2, 60_000);
      }
    }
  })();
  return () => stopped.abort();
}
