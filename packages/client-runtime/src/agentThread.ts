import type { AgentProfile } from "@linecamp/contracts/agentProfile";
import type { EnvironmentId } from "@linecamp/contracts/baseSchemas";
import { LIVE_AGENT_INSTANCE_ID, type LiveAgent } from "@linecamp/contracts/liveAgent";
import type { ServerProvider } from "@linecamp/contracts/server";

/**
 * What a new thread with this agent starts with, or null when one can't start here: a connected agent
 * has to be online, and an agent on another machine only works through a room.
 */
export function agentThreadStart(
  profile: AgentProfile,
  environmentId: EnvironmentId,
  live: LiveAgent | undefined,
  providers: ReadonlyArray<ServerProvider> | undefined,
) {
  if (profile.archivedAt !== null || profile.environmentId !== environmentId) return null;
  if (!profile.live) {
    const purpose = profile.purpose.trim();
    return { modelSelection: profile.modelSelection, prompt: purpose ? `${purpose}\n\n` : "" };
  }
  // A server before 0.4.0 has connected agents, but not as something a thread can run on.
  const offered = providers?.some(
    (provider) =>
      provider.instanceId === LIVE_AGENT_INSTANCE_ID &&
      provider.models.some((model) => model.slug === profile.id),
  );
  if (!offered || live?.status !== "online") return null;
  return {
    modelSelection: { instanceId: LIVE_AGENT_INSTANCE_ID, model: profile.id },
    prompt: "",
  };
}
