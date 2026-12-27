import {
  ownerBoundControllerAtoms,
  workspaceOwnerConnectionAtom,
} from "./roomControllerBinding.ts";
import type { EnvironmentId } from "@linecamp/contracts/baseSchemas";
import { ORCHESTRATION_V2_WS_METHODS } from "@linecamp/contracts/orchestrationV2";
import { ROOM_CONVERSATION_WORKFLOW } from "@linecamp/contracts/room";
import { WS_METHODS } from "@linecamp/contracts/rpc";
import type { ServerConfig } from "@linecamp/contracts/server";
import * as Stream from "effect/Stream";
import { roomSuggestionThreadFrame, offeredRoomThreadSuggestion } from "./roomSuggestionThread.ts";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { RoomController } from "../roomController.ts";
import type * as EnvironmentRegistry from "../connection/registry.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
  runAtomCommand,
  type AtomCommand,
} from "./runtime.ts";
export function createRoomRuntime<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry.EnvironmentRegistry | R, E>,
  config: (environmentId: EnvironmentId) => Atom.Atom<ServerConfig | null> = () => Atom.make(null),
) {
  const suggestions = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "rooms:prompt-suggestion",
    idleTtlMs: 0,
    tag: ORCHESTRATION_V2_WS_METHODS.subscribePromptSuggestion,
  });
  const suggestionThread = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "rooms:prompt-suggestion-thread",
    idleTtlMs: 0,
    tag: ORCHESTRATION_V2_WS_METHODS.subscribeThread,
    transform: (frames) =>
      frames.pipe(
        Stream.scan(
          (): ReturnType<typeof roomSuggestionThreadFrame> => null,
          roomSuggestionThreadFrame,
        ),
        Stream.changes,
      ),
  });
  const updates = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "rooms:workflow-updates",
    idleTtlMs: 0,
    tag: WS_METHODS.workflowsSubscribe,
  });
  const access = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "rooms:owner-access",
    idleTtlMs: 0,
    tag: WS_METHODS.workspaceOwnerSubscribeAccess,
  });
  const liveAgents = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "rooms:live-agents",
    idleTtlMs: 0,
    tag: WS_METHODS.liveAgentsSubscribe,
  });
  const createLive = createEnvironmentRpcCommand(runtime, {
    label: "rooms:live-agents:create",
    tag: WS_METHODS.liveAgentsCreate,
  });
  const renewLiveCode = createEnvironmentRpcCommand(runtime, {
    label: "rooms:live-agents:renew-code",
    tag: WS_METHODS.liveAgentsRenewCode,
  });
  const inviteLive = createEnvironmentRpcCommand(runtime, {
    label: "rooms:live-agents:invite",
    tag: WS_METHODS.liveAgentsInvite,
  });
  const endLiveInvite = createEnvironmentRpcCommand(runtime, {
    label: "rooms:live-agents:end-invite",
    tag: WS_METHODS.liveAgentsEndInvite,
  });
  const disconnectLive = createEnvironmentRpcCommand(runtime, {
    label: "rooms:live-agents:disconnect",
    tag: WS_METHODS.liveAgentsDisconnect,
  });
  /** Null while this server cannot connect running agents. */
  const liveAgentsAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => {
      if (get(config(environmentId))?.environment.capabilities.liveAgents !== true) return null;
      const result = get(liveAgents({ environmentId, input: {} }));
      return result._tag === "Success" ? result.value : null;
    }),
  );
  const list = createEnvironmentRpcCommand(runtime, {
    label: "rooms:list",
    tag: WS_METHODS.roomsList,
  });
  const get = createEnvironmentRpcCommand(runtime, {
    label: "rooms:get",
    tag: WS_METHODS.roomsGet,
  });
  const history = createEnvironmentRpcCommand(runtime, {
    label: "rooms:history",
    tag: WS_METHODS.roomsHistory,
  });
  const profiles = createEnvironmentRpcCommand(runtime, {
    label: "rooms:profiles",
    tag: WS_METHODS.agentProfilesList,
  });
  const create = createEnvironmentRpcCommand(runtime, {
    label: "rooms:create",
    tag: WS_METHODS.roomsCreate,
  });
  const post = createEnvironmentRpcCommand(runtime, {
    label: "rooms:post",
    tag: WS_METHODS.roomsPost,
  });
  const archive = createEnvironmentRpcCommand(runtime, {
    label: "rooms:archive",
    tag: WS_METHODS.roomsSetArchived,
  });
  const member = createEnvironmentRpcCommand(runtime, {
    label: "rooms:member",
    tag: WS_METHODS.roomsSetMember,
  });
  const taskProject = createEnvironmentRpcCommand(runtime, {
    label: "rooms:task-project",
    tag: WS_METHODS.roomsSetTaskProject,
  });
  const agentHandoffs = createEnvironmentRpcCommand(runtime, {
    label: "rooms:agent-handoffs",
    tag: WS_METHODS.roomsSetAgentHandoffs,
  });
  const resumeHandoff = createEnvironmentRpcCommand(runtime, {
    label: "rooms:resume-handoff",
    tag: WS_METHODS.roomsResumeHandoff,
  });
  const stopHandoffs = createEnvironmentRpcCommand(runtime, {
    label: "rooms:stop-handoffs",
    tag: WS_METHODS.roomsStopHandoffs,
  });
  const factories = new Map<EnvironmentId, () => string>();
  const controllers = ownerBoundControllerAtoms(
    (environmentId: EnvironmentId, registry) => {
      const newId = () => factories.get(environmentId)!();
      const run = async <W, A, F>(command: AtomCommand<W, A, F>, input: W) => {
        const result = await runAtomCommand(registry, command, input, {
          reportFailure: false,
          reportDefect: false,
        });
        if (result._tag !== "Success") throw new Error("Room request failed");
        return result.value;
      };
      const controller = new RoomController(
        {
          watchMentionSupport: (listener) =>
            registry.subscribe(
              Atom.make((get) => {
                const server = get(config(environmentId));
                // Replies run as workflows, so with those off a message reaches no agent.
                return (
                  server?.environment.capabilities.roomMentions === true &&
                  server.settings.workflowsEnabled
                );
              }),
              listener,
              { immediate: true },
            ),
          watchSuggestion: (threadId, listener) =>
            registry.subscribe(
              Atom.make((get) => {
                const server = get(config(environmentId));
                if (
                  server?.environment.capabilities.roomMentions !== true ||
                  server.settings.promptSuggestionsEnabled !== true
                )
                  return null;
                const result = get(suggestions({ environmentId, input: { threadId } }));
                const thread = get(
                  suggestionThread({
                    environmentId,
                    input: {
                      threadId,
                      acceptBoundedSnapshot: true,
                      acceptDeferredWork: true,
                      acceptDeferredTurns: true,
                      acceptTextDeltas: true,
                      acceptCompactItemBodies: true,
                      acceptPrunedOffWindowMessages: true,
                      acceptHistoryGap: true,
                    },
                  }),
                );
                return offeredRoomThreadSuggestion(
                  result._tag === "Success" ? result.value : null,
                  thread._tag === "Success" ? thread.value : null,
                );
              }),
              listener,
              { immediate: true },
            ),
          watchUpdates: (listener) => {
            const seen = new Map<string, string>();
            let queued = false;
            let active = true;
            const schedule = () => {
              if (queued) return;
              queued = true;
              queueMicrotask(() => {
                queued = false;
                if (active) listener();
              });
            };
            const stopLive = registry.subscribe(
              // Follows the messages and leaves out the regular online checks.
              Atom.make((get) => get(liveAgentsAtom(environmentId))?.revision ?? null),
              (revision) => {
                if (revision !== null) schedule();
              },
            );
            const stop = registry.subscribe(
              updates({ environmentId, input: { changes: true } }),
              (result) => {
                if (result._tag !== "Success") return;
                const changed = result.value.runs.filter((run) => {
                  if (run.workflow !== ROOM_CONVERSATION_WORKFLOW) return false;
                  const signature = JSON.stringify([run.status, run.progress, run.endedAt]);
                  if (seen.get(run.runId) === signature) return false;
                  seen.set(run.runId, signature);
                  if (seen.size > 512) seen.delete(seen.keys().next().value!);
                  return true;
                });
                if (changed.length) schedule();
              },
            );
            return () => {
              active = false;
              stop();
              stopLive();
            };
          },
          list: (after) => run(list, { environmentId, input: { after } }),
          get: (id) => run(get, { environmentId, input: { id } }),
          history: (roomId, after, latest) =>
            run(history, {
              environmentId,
              input: { roomId, after, ...(latest ? { latest } : {}) },
            }),
          profiles: () => run(profiles, { environmentId, input: { includeArchived: true } }),
          create: (input) => run(create, { environmentId, input }),
          post: (input) => run(post, { environmentId, input }),
          archive: (roomId, archived) =>
            run(archive, { environmentId, input: { roomId, archived } }),
          member: (roomId, profileId, present) =>
            run(member, { environmentId, input: { roomId, profileId, present } }),
          taskProject: (roomId, projectId) =>
            run(taskProject, { environmentId, input: { roomId, projectId } }),
          agentHandoffs: (roomId, limit) =>
            run(agentHandoffs, { environmentId, input: { roomId, limit } }),
          resumeHandoff: (roomId, messageId) =>
            run(resumeHandoff, { environmentId, input: { roomId, messageId } }),
          stopHandoffs: (roomId, messageId) =>
            run(stopHandoffs, { environmentId, input: { roomId, messageId } }),
          createLive: (input) => run(createLive, { environmentId, input }),
          renewLiveCode: (profileId) => run(renewLiveCode, { environmentId, input: { profileId } }),
          inviteLive: (roomId) => run(inviteLive, { environmentId, input: { roomId } }),
          endLiveInvite: (inviteId) => run(endLiveInvite, { environmentId, input: { inviteId } }),
          disconnectLive: (profileId) =>
            run(disconnectLive, { environmentId, input: { profileId } }),
        },
        newId,
      );

      return controller;
    },
    (environmentId) => access({ environmentId, input: {} }),
    (environmentId) => workspaceOwnerConnectionAtom(runtime, environmentId),
  );
  return {
    liveAgentsAtom,
    liveAgentsCreate: createLive,
    roomController(
      registry: AtomRegistry.AtomRegistry,
      environmentId: EnvironmentId,
      newId: () => string,
    ) {
      factories.set(environmentId, newId);
      return registry.get(controllers(environmentId));
    },
    refreshRoomAccess(registry: AtomRegistry.AtomRegistry, environmentId: EnvironmentId) {
      registry.refresh(access({ environmentId, input: {} }));
    },
  };
}
