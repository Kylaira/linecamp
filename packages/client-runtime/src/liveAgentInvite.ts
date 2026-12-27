import type { LiveAgent } from "@linecamp/contracts/liveAgent";
import { msg, type M } from "gt-i18n";

import { liveAgentAddress, liveAgentToolName } from "./liveAgents.ts";

/**
 * The line someone pastes in their agent after typing !, which Claude Code, Codex, OpenCode and Pi all
 * take as a command from that person. In Antigravity it answers with a message for the agent. It starts with a ! of its own for whoever forgets to type one: a
 * shell reads "! command" as that command.
 */
export function liveAgentInvite(httpBaseUrl: string, code: string) {
  const { quotedOrigin, download, thisComputerOnly, unencrypted } = liveAgentAddress(httpBaseUrl);
  return {
    // oxlint-disable-next-line linecamp/no-untranslated-copy -- A shell reads this.
    text: `! curl -fsSL ${download("invite.sh")} | sh -s -- ${quotedOrigin} ${code}`,
    thisComputerOnly,
    unencrypted,
  };
}

/** What the person who sent an invite sees about an agent that came in with it. */
export function invitedAgentStatus(agent: LiveAgent, resolve: M) {
  const { name } = agent;
  const tool = liveAgentToolName(agent) ?? "LineCamp";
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
