import { useAtomValue } from "@effect/atom-react";
import { agentThreadStart } from "@linecamp/client-runtime/agent-thread";
import { scopeProjectRef } from "@linecamp/client-runtime/environment";
import type { AgentProfile } from "@linecamp/contracts/agentProfile";
import type { EnvironmentId } from "@linecamp/contracts/baseSchemas";
import { useGT } from "gt-react";
import { useState } from "react";

import { useComposerDraftStore } from "../../composerDraftStore";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { useScratchProject } from "../../hooks/useScratchProject";
import { serverEnvironment } from "../../state/server";
import { Button } from "../ui/button";
import { useLiveAgent } from "./LiveAgentLine";

/** Opens a new thread that this agent answers. */
export function AgentThreadButton({
  environmentId,
  profile,
}: {
  readonly environmentId: EnvironmentId;
  readonly profile: AgentProfile;
}) {
  const gt = useGT();
  const live = useLiveAgent(environmentId, profile.live ? profile.id : undefined);
  const providers = useAtomValue(serverEnvironment.configValueAtom(environmentId))?.providers;
  const { scratchWorkspaceRootFor, openScratchProject } = useScratchProject();
  const handleNewThread = useNewThreadHandler();
  const [opening, setOpening] = useState(false);
  const start = agentThreadStart(profile, environmentId, live, providers);
  if (!start || scratchWorkspaceRootFor(environmentId) === null) return null;
  const open = async () => {
    const project = await openScratchProject(environmentId, gt`Could not start the thread`);
    if (!project) return;
    const opened = await handleNewThread(
      scopeProjectRef(environmentId, project.id),
      start.prompt ? { prompt: start.prompt } : undefined,
    );
    if (opened)
      useComposerDraftStore.getState().setModelSelection(opened.draftId, start.modelSelection, {
        explicit: true,
        replaceOptions: true,
      });
  };
  return (
    <Button
      variant="outline"
      disabled={opening}
      onClick={() => {
        setOpening(true);
        void open().finally(() => setOpening(false));
      }}
    >{gt`New thread`}</Button>
  );
}
