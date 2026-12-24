import { LIVE_AGENT_API_PREFIX, type LiveAgent } from "@linecamp/contracts";
import { msg, type M } from "gt-i18n";

import { liveAgentToolNames } from "./liveAgents.ts";

/**
 * The line someone pastes in their agent after typing !, which Claude Code, Codex, OpenCode and Pi all
 * take as a command from that person. It starts with a ! of its own for whoever forgets to type one: a
 * shell reads "! command" as that command.
 */
export function liveAgentInvite(httpBaseUrl: string, code: string) {
  const address = new URL(httpBaseUrl);
  // A host name may hold characters that a shell would run or expand, such as $( ) or [ ].
  const quoted = (text: string) =>
    /^[\w.:/-]+$/.test(text) ? text : `'${text.replaceAll("'", `'\\''`)}'`;
  return {
    // oxlint-disable-next-line linecamp/no-untranslated-copy -- A shell reads this.
    text: `! curl -fsSL ${quoted(`${address.origin}${LIVE_AGENT_API_PREFIX}/invite.sh`)} | sh -s -- ${quoted(address.origin)} ${code}`,
    /** Another computer cannot reach this address. */
    thisComputerOnly:
      address.hostname === "localhost" ||
      address.hostname === "[::1]" ||
      address.hostname.startsWith("127."),
  };
}

/** What the person who sent an invite sees about an agent that came in with it. */
export function invitedAgentStatus(agent: LiveAgent, resolve: M) {
  const { name } = agent;
  const tool = (agent.tool && liveAgentToolNames[agent.tool]) || "LineCamp";
  if (agent.status === "online") return resolve(msg`${{ name }} is in the room.`);
  if (agent.lastSeenAt !== null || agent.status !== "offline")
    return resolve(
      msg`${{ name }} was here, but its session is closed. Open it again to bring it back.`,
    );
  switch (agent.tool) {
    case "pi":
      return resolve(msg`One step left for ${{ name }}: type /reload in its ${{ tool }} session.`);
    case "claude":
      return resolve(
        msg`${{ name }} is joining. If this takes more than a minute, type /reload-plugins in its ${{ tool }} session.`,
      );
    default:
      return resolve(
        msg`${{ name }} is joining. If this takes more than a minute, close ${{ tool }} and open that session again.`,
      );
  }
}
