import { useAtomValue } from "@effect/atom-react";
import { agentThreadStart } from "@linecamp/client-runtime/agent-thread";
import { errorDisplayMessage } from "@linecamp/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@linecamp/client-runtime/state/runtime";
import type { AgentProfile } from "@linecamp/contracts/agentProfile";
import type { EnvironmentId } from "@linecamp/contracts/baseSchemas";
import { StackActions, useNavigation } from "@react-navigation/native";
import { useGT, useMessages } from "gt-react-native";

import * as Dialog from "../../components/ui/Dialog";
import { projectEnvironment } from "../../state/projects";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  createNewTaskDraft,
  setComposerDraftText,
  updateComposerDraftSettings,
  waitForComposerDraftsLoaded,
} from "../../state/use-composer-drafts";
import { useLiveAgent } from "./useRooms";

/** Opens a new thread that this agent answers, or null when one can't start here. */
export function useAgentThread(environmentId: EnvironmentId, profile: AgentProfile) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const live = useLiveAgent(environmentId, profile.live ? profile.id : undefined);
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const openScratch = useAtomCommand(projectEnvironment.openScratch, { reportFailure: false });
  const start = agentThreadStart(profile, environmentId, live, config?.providers);
  if (!start || !config?.scratchWorkspaceRoot) return null;
  return async () => {
    const result = await openScratch({ environmentId, input: {} });
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result))
        Dialog.alert(
          gt`Could not start the thread`,
          errorDisplayMessage(squashAtomCommandFailure(result), m) ?? gt`Try again.`,
        );
      return;
    }
    await waitForComposerDraftsLoaded();
    const projectId = result.value.id;
    const draftId = createNewTaskDraft({ environmentId, projectId });
    updateComposerDraftSettings(draftId, { modelSelection: start.modelSelection });
    if (start.prompt) setComposerDraftText(draftId, start.prompt);
    navigation.dispatch(
      StackActions.push("Thread", { draft: { environmentId, projectId, draftId } }),
    );
  };
}
