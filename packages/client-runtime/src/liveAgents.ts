import {
  LIVE_AGENT_ADDON_PREFIX,
  type LiveAgent,
  type LiveAgentDeliveryStatus,
  type LiveAgentTool,
} from "@linecamp/contracts";
import { msg, type M } from "gt-i18n";

/** The two lines that connect an agent, for its computer's shell and for its open session. */
export function liveAgentCommands(httpBaseUrl: string, code: string) {
  const address = new URL(httpBaseUrl);
  return {
    install: `curl -fsSL ${address.origin}${LIVE_AGENT_ADDON_PREFIX}/install.sh | sh -s -- ${address.origin}`,
    connect: `/linecamp ${address.origin} ${code}`,
    /** Another computer cannot reach this address. */
    thisComputerOnly:
      address.hostname === "localhost" ||
      address.hostname === "[::1]" ||
      address.hostname.startsWith("127."),
  };
}

const toolNames: Record<LiveAgentTool, string | null> = {
  pi: "Pi",
  opencode: "OpenCode",
  codex: "Codex",
  claude: "Claude Code",
  other: null,
};
/** Which session answers, such as "Pi on ava". */
export function liveAgentPlace(agent: LiveAgent) {
  return [agent.tool === null ? null : toolNames[agent.tool], agent.host, agent.session]
    .filter(Boolean)
    .join(" · ");
}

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
