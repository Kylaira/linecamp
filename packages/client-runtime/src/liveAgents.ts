import {
  LIVE_AGENT_API_PREFIX,
  LIVE_AGENT_INSTANCE_ID,
  type LiveAgent,
  type LiveAgentDeliveryStatus,
  type LiveAgentTool,
} from "@linecamp/contracts/liveAgent";
import type { ModelSelection } from "@linecamp/contracts/modelSelection";
import { msg, type M } from "gt-i18n";

export const CONNECTABLE_TOOLS = ["claude", "codex", "antigravity", "opencode", "pi"] as const;
export type ConnectableTool = (typeof CONNECTABLE_TOOLS)[number];

/** The server's address as the lines people paste need it. */
export function liveAgentAddress(httpBaseUrl: string) {
  const address = new URL(httpBaseUrl);
  // A host name may hold characters that a shell would run or expand, such as $( ) or [ ].
  const quoted = (text: string) =>
    /^[\w.:/-]+$/.test(text) ? text : `'${text.replaceAll("'", `'\\''`)}'`;
  const thisComputerOnly =
    address.hostname === "localhost" ||
    address.hostname === "[::1]" ||
    address.hostname.startsWith("127.");
  // Tailscale encrypts what it carries, so its own addresses are safe over http.
  const tailscale =
    address.hostname.endsWith(".ts.net") ||
    /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(address.hostname);
  return {
    origin: address.origin,
    quotedOrigin: quoted(address.origin),
    download: (file: string) => quoted(`${address.origin}${LIVE_AGENT_API_PREFIX}/${file}`),
    /** Another computer cannot reach this address. */
    thisComputerOnly,
    /** Someone on the network between the two computers can change what the lines download. */
    unencrypted: address.protocol === "http:" && !thisComputerOnly && !tailscale,
  };
}

/** The lines that connect an agent: one for its computer's shell, the others for its open session. */
export function liveAgentCommands(httpBaseUrl: string, code: string, tool: ConnectableTool) {
  const { origin, quotedOrigin, download, thisComputerOnly, unencrypted } =
    liveAgentAddress(httpBaseUrl);
  const command = {
    claude: "/linecamp:connect",
    codex: `!curl -fsSL ${download("codex.sh")} | sh -s --`,
    // Its agent runs this, because Antigravity does not tell a ! command which session it is in.
    antigravity: `Please run this command, so you can answer in my LineCamp room: curl -fsSL ${download("antigravity.sh")} | sh -s --`,
    opencode: "/linecamp",
    pi: "/linecamp",
  }[tool];
  const runsInSession = tool === "codex" || tool === "antigravity";
  return {
    /** Null for a tool that runs the add-on from its session, so nothing is installed. */
    install: runsInSession
      ? null
      : `curl -fsSL ${download("install.sh")} | sh -s -- ${quotedOrigin} ${tool}`,
    /** Makes a session that was open during the install load the add-on. */
    reload: tool === "claude" ? "/reload-plugins" : tool === "pi" ? "/reload" : null,
    connect: `${command} ${runsInSession ? quotedOrigin : origin} ${code}`,
    /** The person sends `connect` to the agent as a message. Otherwise they type it themselves. */
    connectIsMessage: tool === "antigravity",
    thisComputerOnly,
    unencrypted,
  };
}

export const liveAgentToolNames = {
  pi: "Pi",
  opencode: "OpenCode",
  codex: "Codex",
  claude: "Claude Code",
  antigravity: "Antigravity",
  other: null,
} satisfies Record<LiveAgentTool, string | null>;
export const liveAgentToolName = (agent: LiveAgent) =>
  agent.toolName ?? (agent.tool === null ? null : liveAgentToolNames[agent.tool]);
/** Which session answers, such as "Pi on ava". */
export function liveAgentPlace(agent: LiveAgent) {
  return [liveAgentToolName(agent), agent.host, agent.session].filter(Boolean).join(" · ");
}

/** The connected agent that this model stands for. */
export const liveAgentOf = (selection: Pick<ModelSelection, "instanceId" | "model"> | undefined) =>
  selection?.instanceId === LIVE_AGENT_INSTANCE_ID ? selection.model : undefined;

/** What a thread shows while the agent that works in it can't be reached. */
export const liveAgentAwayLabel = (agent: LiveAgent | undefined, resolve: M) =>
  agent?.status === "offline"
    ? resolve(msg`${{ agent: agent.name }} is offline. LineCamp is waiting for it.`)
    : null;

export function liveAgentStatusLabel(status: LiveAgent["status"], resolve: M) {
  switch (status) {
    case "online":
      return resolve(msg("Online"));
    case "offline":
      return resolve(msg("Offline"));
    case "waiting":
      return resolve(msg("Not connected yet"));
    case "disconnected":
      return resolve(msg("Disconnected"));
  }
}

/** Null once the answer itself is in the room. */
export function liveDeliveryLabel(status: LiveAgentDeliveryStatus, resolve: M) {
  switch (status) {
    case "queued":
      return resolve(msg("Waiting for the agent"));
    case "sent":
    case "delivered":
      return resolve(msg({ context: "workflow run status" })`Working`);
    case "failed":
      return resolve(msg("Stopped without an answer"));
    case "expired":
      return resolve(msg("The agent was offline for a day, so this was not delivered"));
    case "cancelled":
      return resolve(msg({ context: "workflow run status" })`Cancelled`);
    case "replied":
      return null;
  }
}
