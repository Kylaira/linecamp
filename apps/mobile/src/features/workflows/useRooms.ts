import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { type EnvironmentId, ThreadId } from "@linecamp/contracts/baseSchemas";
import { StackActions, useNavigation } from "@react-navigation/native";
import { useContext, useState, useSyncExternalStore } from "react";

import { uuidv4 as randomUUID } from "../../lib/uuid";
import { serverEnvironment } from "../../state/server";

export const ROOM_ICON = "number";

export function useRooms(environmentId: EnvironmentId) {
  const registry = useContext(RegistryContext);
  const controller = serverEnvironment.roomController(registry, environmentId, randomUUID);
  const view = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const refresh = () => {
    serverEnvironment.refreshRoomAccess(registry, environmentId);
    return controller.refresh();
  };
  return { controller, view, refresh };
}

/** Drives a pull-to-refresh spinner until the reload it started has finished. */
export function usePullToRefresh(refresh: () => Promise<void>) {
  const [refreshing, setRefreshing] = useState(false);
  return {
    refreshing,
    onRefresh: () => {
      setRefreshing(true);
      void refresh().finally(() => setRefreshing(false));
    },
  };
}

export function useLiveAgent(environmentId: EnvironmentId, profileId: string | undefined) {
  return useAtomValue(serverEnvironment.liveAgentsAtom(environmentId))?.agents.find(
    (candidate) => candidate.profileId === profileId,
  );
}

/** Opens an agent's thread, also when it runs on a linked machine. */
export function useOpenRoomThread(environmentId: EnvironmentId) {
  const navigation = useNavigation();
  return (thread: {
    readonly threadId: string;
    readonly environmentId?: EnvironmentId | string | null | undefined;
    readonly agentName: string;
    readonly title?: string;
  }) =>
    navigation.dispatch(
      thread.environmentId
        ? StackActions.push("LinkedThread", {
            viaEnvironmentId: environmentId,
            environmentId: thread.environmentId,
            threadId: ThreadId.make(thread.threadId),
            label: thread.agentName,
            title: thread.title ?? thread.agentName,
          })
        : StackActions.push("Thread", {
            environmentId,
            threadId: ThreadId.make(thread.threadId),
          }),
    );
}

export function useOpenWorkflowRun(environmentId: EnvironmentId) {
  const navigation = useNavigation();
  return (runId: string) =>
    navigation.dispatch(StackActions.push("WorkflowRun", { environmentId, runId }));
}
