import type {
  LiveAgentActivityItem,
  LiveAgentPermission,
  LiveAgentPermissionDecision,
} from "@linecamp/contracts/liveAgent";
import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2ExecutionNode,
  OrchestrationV2ProviderCapabilities,
  OrchestrationV2ProviderSession,
  OrchestrationV2ProviderThread,
  OrchestrationV2ProviderTurn,
  OrchestrationV2RuntimeRequest,
  OrchestrationV2TurnItem,
  OrchestrationV2TurnItemStatus,
} from "@linecamp/contracts/orchestrationV2";
import { ProviderDriverKind, type ProviderInstanceId } from "@linecamp/contracts/providerInstance";
import type {
  ProviderApprovalDecision,
  ProviderRequestKind,
} from "@linecamp/contracts/providerPolicy";
import { makeProviderFailure } from "@linecamp/provider-core/server/failure";
import * as IdAllocator from "@linecamp/provider-core/server/IdAllocator";
import * as ProviderAdapter from "@linecamp/provider-core/server/ProviderAdapter";
import { randomUuidV4 } from "@linecamp/provider-core/server/randomUuid";
import type { ProviderSelectionTransitionInput } from "@linecamp/provider-core/server/selectionTransition";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import { withoutRoomTask } from "../rooms/roomTask.ts";
import { liveAgentToolItem } from "./liveAgentItems.ts";
import type { LiveAgentTurn, LiveAgentTurns } from "./LiveAgentTurns.ts";

export const LIVE_AGENT_DRIVER = ProviderDriverKind.make("live");
const STOP_TIMEOUT = "10 seconds";

export const LiveAgentCapabilities = {
  // The agent's own tool decides what it may do and when it asks. LineCamp only passes that on.
  runtimePolicy: { enforcement: "client-boundary" },
  sessions: {
    supportsMultipleProviderThreadsPerSession: false,
    supportsModelSwitchInSession: false,
    supportsProviderSwitchingViaHandoff: true,
    supportsRuntimeModeSwitchInSession: true,
    pendingRequestsSurviveRestart: false,
  },
  threads: {
    canCreateEmptyThread: true,
    canReadThreadSnapshot: false,
    canRollbackThread: false,
    canForkThread: false,
    canForkFromTurn: false,
    canForkFromSubagentThread: false,
    exposesNativeThreadId: true,
  },
  turns: {
    exposesNativeTurnId: true,
    emitsTurnStarted: true,
    emitsTurnCompleted: true,
    supportsInterrupt: true,
    supportsNativeResume: false,
    supportsActiveSteering: false,
    supportsSteeringByInterruptRestart: false,
    supportsQueuedMessages: true,
    terminalStatusQuality: "strong",
  },
  streaming: {
    streamsAssistantText: false,
    streamsReasoning: false,
    streamsToolOutput: false,
    streamsPlanText: false,
    emitsMessageCompleted: true,
  },
  tools: {
    exposesToolItemIds: true,
    emitsToolStarted: true,
    emitsToolCompleted: true,
    emitsToolOutput: true,
    supportsMcpTools: false,
    supportsDynamicToolCallbacks: false,
  },
  approvals: {
    supportsCommandApproval: true,
    supportsFileReadApproval: true,
    supportsFileChangeApproval: true,
    supportsApplyPatchApproval: true,
    approvalsHaveNativeRequestIds: true,
    approvalCallbacksAreLiveOnly: true,
    approvalsCanOriginateFromSubagents: true,
  },
  planning: {
    emitsPlanUpdated: false,
    emitsTodoList: false,
    emitsProposedPlan: false,
    supportsStructuredQuestions: false,
    planDeltasHaveItemIds: false,
  },
  subagents: {
    supportsSubagents: false,
    exposesSubagentThreadIds: false,
    emitsSubagentLifecycle: false,
    canWaitForSubagents: false,
    canCloseSubagents: false,
    canForkSubagentThread: false,
  },
  context: {
    acceptsSystemContext: false,
    acceptsDeveloperContext: false,
    acceptsSyntheticUserContext: true,
    canGenerateSummaries: false,
    canConsumeHandoffSummaries: true,
    supportsDeltaHandoff: true,
    supportsFullThreadHandoff: true,
    maxRecommendedHandoffChars: null,
  },
  // The files the agent changes are on its own computer.
  checkpointing: {
    appCanCheckpointFilesystem: false,
    supportsNestedCheckpointScopes: false,
    providerCanRollbackConversation: false,
    providerRollbackReturnsSnapshot: false,
    providerCanReadConversationSnapshot: false,
  },
  identity: {
    nativeThreadIds: "strong",
    nativeTurnIds: "strong",
    nativeItemIds: "strong",
    nativeRequestIds: "strong",
  },
} satisfies OrchestrationV2ProviderCapabilities;

/** Each agent has its own session and memory, so another agent starts from a handoff. */
export const liveAgentSelectionTransition = (input: ProviderSelectionTransitionInput) =>
  input.current.model === input.target.model
    ? ({ type: "apply_on_next_turn" } as const)
    : ({ type: "create_with_handoff" } as const);

type ApprovalItem = Extract<OrchestrationV2TurnItem, { type: "approval_request" }>;
interface PendingApproval {
  readonly key: string;
  request: OrchestrationV2RuntimeRequest;
  node: OrchestrationV2ExecutionNode;
  item: ApprovalItem;
  /** Set before the agent hears it, because the agent can go on before this does. */
  decision?: ProviderApprovalDecision;
}

interface ActiveTurn {
  readonly input: ProviderAdapter.ProviderAdapterTurnInput;
  readonly nativeId: string;
  readonly done: Deferred.Deferred<void>;
  readonly shown: Map<
    string,
    {
      readonly item: LiveAgentActivityItem;
      readonly status: OrchestrationV2TurnItemStatus;
      readonly startedAt: DateTime.Utc;
    }
  >;
  readonly ordinals: Map<string, number>;
  /** What the agent waits for, by the key its add-on gave it. */
  readonly asking: Map<string, PendingApproval>;
  providerTurn: OrchestrationV2ProviderTurn;
  deliveryId: string | undefined;
  stopRequested: boolean;
}

const nativeRef = (nativeId: string) => ({
  driver: LIVE_AGENT_DRIVER,
  nativeId,
  strength: "strong" as const,
});
const words = (text: string) => text.replaceAll(/\s+/g, " ").trim();

const permissionKind = (action: string): ProviderRequestKind =>
  /edit|write|patch/i.test(action)
    ? "file-change"
    : /^(read|glob|grep|external_directory)$/i.test(action)
      ? "file-read"
      : /shell|bash|exec/i.test(action)
        ? "command"
        : "permission";
const permissionDecision = (decision: ProviderApprovalDecision): LiveAgentPermissionDecision =>
  decision === "accept"
    ? "once"
    : decision === "acceptForSession" || decision === "acceptAlways"
      ? "always"
      : "deny";

export const makeLiveAgentAdapter = Effect.fn("makeLiveAgentAdapter")(function* (options: {
  readonly instanceId: ProviderInstanceId;
  readonly turns: LiveAgentTurns["Service"];
}) {
  const ids = yield* IdAllocator.IdAllocatorV2;
  const { instanceId, turns } = options;
  const driver = LIVE_AGENT_DRIVER;

  const openSession = Effect.fn("LiveAgentAdapter.openSession")(function* (
    input: ProviderAdapter.ProviderAdapterOpenSessionInput,
  ) {
    const scope = yield* Effect.scope;
    const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterEvent>();
    const emit = (event: ProviderAdapter.ProviderAdapterEvent) =>
      Queue.offer(events, event).pipe(Effect.asVoid);
    const now = yield* DateTime.now;
    let session: OrchestrationV2ProviderSession = {
      id: input.providerSessionId,
      driver,
      providerInstanceId: instanceId,
      status: "ready",
      cwd: input.runtimePolicy.cwd ?? "",
      model: input.modelSelection.model,
      capabilities: LiveAgentCapabilities,
      createdAt: now,
      updatedAt: now,
      lastError: null,
    };
    let thread: OrchestrationV2ProviderThread | undefined;
    let active: ActiveTurn | undefined;

    const updateSession = Effect.fnUntraced(function* (
      status: OrchestrationV2ProviderSession["status"],
      lastError: string | null = null,
    ) {
      session = { ...session, status, lastError, updatedAt: yield* DateTime.now };
      yield* emit({ type: "provider_session.updated", driver, providerSession: session });
    });
    const updateThread = Effect.fnUntraced(function* (
      patch: Partial<OrchestrationV2ProviderThread>,
    ) {
      if (!thread) return;
      thread = { ...thread, ...patch, updatedAt: yield* DateTime.now };
      yield* emit({ type: "provider_thread.updated", driver, providerThread: thread });
    });
    const itemBase = (turn: ActiveTurn, key: string) => {
      if (!turn.ordinals.has(key))
        turn.ordinals.set(key, turn.input.providerTurnOrdinal * 100 + 1 + turn.ordinals.size);
      const nativeItemId = `${instanceId}:${turn.nativeId}:${key}`;
      return {
        id: ids.derive.turnItemFromProviderItem({ driver, nativeItemId }),
        nodeId: ids.derive.nodeFromProviderItem({ driver, nativeItemId }),
        threadId: turn.input.threadId,
        runId: turn.input.runId,
        providerThreadId: turn.input.providerThread.id,
        providerTurnId: turn.providerTurn.id,
        nativeItemRef: nativeRef(key),
        parentItemId: null,
        ordinal: turn.ordinals.get(key)!,
      };
    };

    const show = Effect.fnUntraced(function* (
      turn: ActiveTurn,
      item: LiveAgentActivityItem,
      endedAs?: OrchestrationV2TurnItemStatus,
    ) {
      const text = item.kind === "text" ? withoutRoomTask(item.text ?? "") : (item.text ?? "");
      if (item.kind !== "tool" && text.trim() === "") return;
      const status = item.status === "running" ? (endedAs ?? "running") : item.status;
      const before = turn.shown.get(item.key);
      if (before?.status === status && Equal.equals(before.item, item)) return;
      const time = yield* DateTime.now;
      const startedAt = before?.startedAt ?? time;
      turn.shown.set(item.key, { item, status, startedAt });
      const streaming = status === "running";
      const base = {
        ...itemBase(turn, item.key),
        status,
        title: item.kind === "tool" ? (item.title ?? null) : null,
        startedAt,
        completedAt: streaming ? null : time,
        updatedAt: time,
      };
      let turnItem: OrchestrationV2TurnItem;
      if (item.kind === "text") {
        const message: OrchestrationV2ConversationMessage = {
          id: ids.derive.messageFromProviderItem({
            driver,
            nativeItemId: `${instanceId}:${turn.nativeId}:${item.key}`,
          }),
          threadId: base.threadId,
          runId: base.runId,
          nodeId: base.nodeId,
          role: "assistant",
          text,
          attachments: [],
          streaming,
          createdBy: "agent",
          creationSource: "provider",
          createdAt: startedAt,
          updatedAt: time,
        };
        yield* emit({ type: "message.updated", driver, message });
        turnItem = { ...base, type: "assistant_message", messageId: message.id, text, streaming };
      } else turnItem = { ...base, ...liveAgentToolItem(item) };
      yield* emit({
        type: "node.updated",
        driver,
        node: {
          id: base.nodeId,
          threadId: base.threadId,
          runId: base.runId,
          parentNodeId: turn.input.rootNodeId,
          rootNodeId: turn.input.rootNodeId,
          kind: item.kind === "text" ? "assistant_message" : "tool_call",
          status,
          countsForRun: false,
          providerThreadId: base.providerThreadId,
          providerTurnId: base.providerTurnId,
          nativeItemRef: base.nativeItemRef,
          runtimeRequestId: null,
          checkpointScopeId: null,
          startedAt,
          completedAt: base.completedAt,
        },
      });
      yield* emit({ type: "turn_item.updated", driver, turnItem });
    });

    const emitApproval = Effect.fnUntraced(function* (turn: ActiveTurn, entry: PendingApproval) {
      yield* emit({
        type: "runtime_request.updated",
        driver,
        threadId: turn.input.threadId,
        runtimeRequest: entry.request,
      });
      yield* emit({ type: "node.updated", driver, node: entry.node });
      yield* emit({ type: "turn_item.updated", driver, turnItem: entry.item });
    });
    const askPerson = Effect.fnUntraced(function* (
      turn: ActiveTurn,
      permission: LiveAgentPermission,
    ) {
      const requestId = yield* ids.allocate.runtimeRequest({
        driver,
        providerTurnId: turn.providerTurn.id,
        nativeRequestId: permission.key,
      });
      const time = yield* DateTime.now;
      const base = itemBase(turn, `permission:${requestId}`);
      const nodeId = ids.derive.approvalNode({ requestId });
      const kind = permissionKind(permission.action);
      const always = permission.elsewhere ? "" : words(permission.always ?? "");
      const reason = [
        permission.reason?.trim(),
        always === "" ? undefined : `Always allow would cover: ${always}`,
        permission.elsewhere
          ? "LineCamp cannot answer this one. Answer it in the agent's own session."
          : undefined,
      ]
        .filter(Boolean)
        .join("\n");
      const entry: PendingApproval = {
        key: permission.key,
        request: {
          id: requestId,
          nodeId,
          providerTurnId: turn.providerTurn.id,
          nativeRequestRef: nativeRef(permission.key),
          kind,
          status: "pending",
          responseCapability: { type: "live", providerSessionId: input.providerSessionId },
          createdAt: time,
          resolvedAt: null,
        },
        node: {
          id: nodeId,
          threadId: base.threadId,
          runId: base.runId,
          parentNodeId: turn.input.rootNodeId,
          rootNodeId: turn.input.rootNodeId,
          kind: "approval_request",
          status: "waiting",
          countsForRun: false,
          providerThreadId: base.providerThreadId,
          providerTurnId: base.providerTurnId,
          nativeItemRef: nativeRef(permission.key),
          runtimeRequestId: requestId,
          checkpointScopeId: null,
          startedAt: time,
          completedAt: null,
        },
        item: {
          ...base,
          id: ids.derive.approvalTurnItem({ requestId }),
          nodeId,
          nativeItemRef: nativeRef(permission.key),
          status: "waiting",
          title: permission.action,
          startedAt: time,
          completedAt: null,
          updatedAt: time,
          type: "approval_request",
          requestId,
          requestKind: kind,
          prompt: permission.detail?.trim() || permission.action,
          ...(reason === "" ? {} : { reason }),
          options: permission.elsewhere
            ? []
            : [
                { decision: "decline", label: "Decline" },
                ...(always === ""
                  ? []
                  : [
                      {
                        decision: "acceptAlways" as const,
                        label: `Always allow ${always}`,
                        // The agent's tool saves this for the whole project.
                        scope: "project" as const,
                      },
                    ]),
                { decision: "accept", label: "Approve" },
              ],
        },
      };
      turn.asking.set(permission.key, entry);
      yield* emitApproval(turn, entry);
      yield* updateSession("waiting");
    });
    /** Without a decision, someone answered at the agent's own computer, or the work ended. */
    const settleApproval = Effect.fnUntraced(function* (turn: ActiveTurn, entry: PendingApproval) {
      if (turn.asking.get(entry.key) !== entry) return;
      turn.asking.delete(entry.key);
      const time = yield* DateTime.now;
      const { decision } = entry;
      const status = decision === undefined ? ("cancelled" as const) : ("completed" as const);
      entry.request = {
        ...entry.request,
        ...(decision === undefined ? {} : { decision }),
        status: decision === undefined ? "cancelled" : "resolved",
        resolvedAt: time,
        responseCapability: { type: "not_resumable", reason: "The agent no longer asks this." },
      };
      entry.node = { ...entry.node, status, completedAt: time };
      entry.item = { ...entry.item, status, completedAt: time, updatedAt: time };
      yield* emitApproval(turn, entry);
      if (turn.asking.size === 0) yield* updateSession("running");
    });

    const finish = Effect.fnUntraced(function* (
      turn: ActiveTurn,
      status: "completed" | "interrupted" | "failed",
      detail?: string,
    ) {
      if (active !== turn) return;
      for (const entry of turn.asking.values()) yield* settleApproval(turn, entry);
      const completedAt = yield* DateTime.now;
      turn.providerTurn = { ...turn.providerTurn, status, completedAt };
      yield* emit({
        type: "provider_turn.updated",
        driver,
        threadId: turn.input.threadId,
        providerTurn: turn.providerTurn,
      });
      yield* updateThread({ status: "idle" });
      yield* updateSession("ready", detail ?? null);
      active = undefined;
      const terminal = {
        type: "turn.terminal" as const,
        driver,
        providerThreadId: turn.providerTurn.providerThreadId,
        providerTurnId: turn.providerTurn.id,
        runOrdinal: turn.input.runOrdinal,
        threadDisposition: "reusable" as const,
      };
      if (status === "failed") {
        const failure = makeProviderFailure({
          class: "provider_error",
          message: detail,
          // The agent may already have done part of the work, so only a person sends it again.
          retryable: false,
        });
        yield* emit({
          ...terminal,
          status,
          failure,
          failureItemOrdinal: itemBase(turn, "failure").ordinal,
        });
      } else yield* emit({ ...terminal, status, failure: null });
      yield* Deferred.succeed(turn.done, undefined);
    });

    const follow = Effect.fnUntraced(function* (turn: ActiveTurn, state: LiveAgentTurn) {
      const outcome =
        state.status === "replied"
          ? "completed"
          : state.status === "cancelled"
            ? "interrupted"
            : "failed";
      for (const item of state.items) yield* show(turn, item, state.ended ? outcome : undefined);
      const open = new Set(state.ended ? [] : state.permissions.map(({ key }) => key));
      for (const entry of turn.asking.values())
        if (!open.has(entry.key)) yield* settleApproval(turn, entry);
      if (!state.ended) {
        for (const permission of state.permissions)
          if (!turn.asking.has(permission.key)) yield* askPerson(turn, permission);
        return;
      }
      const answer = state.answer ?? "";
      const said = words(
        state.items.flatMap((item) => (item.kind === "text" ? [item.text ?? ""] : [])).join("\n"),
      );
      if (answer.trim() !== "" && !said.endsWith(words(answer)))
        yield* show(turn, { key: "answer", kind: "text", status: "completed", text: answer });
      yield* finish(
        turn,
        outcome,
        state.status === "failed"
          ? "The agent stopped without an answer. Its own session may show why."
          : state.status === "expired"
            ? "The agent did not come back, so LineCamp stopped waiting for it."
            : undefined,
      );
      if (turn.deliveryId !== undefined) yield* turns.release(turn.deliveryId);
    });

    const startTurn = Effect.fn("LiveAgentAdapter.startTurn")(function* (
      turnInput: ProviderAdapter.ProviderAdapterTurnInput,
    ) {
      if (active)
        return yield* new ProviderAdapter.ProviderAdapterProtocolError({
          driver,
          detail: "The agent already works on a message in this thread",
          reason: "previous_turn_active",
        });
      const nativeId = `${turnInput.providerThread.id}:${turnInput.attemptId}`;
      const turn: ActiveTurn = {
        input: turnInput,
        nativeId,
        done: yield* Deferred.make<void>(),
        shown: new Map(),
        ordinals: new Map(),
        asking: new Map(),
        deliveryId: undefined,
        stopRequested: false,
        providerTurn: {
          id: ids.derive.providerTurn({ driver, nativeTurnId: `${instanceId}:${nativeId}` }),
          providerThreadId: turnInput.providerThread.id,
          nodeId: turnInput.rootNodeId,
          runAttemptId: turnInput.attemptId,
          nativeTurnRef: nativeRef(nativeId),
          ordinal: turnInput.providerTurnOrdinal,
          status: "running",
          startedAt: yield* DateTime.now,
          completedAt: null,
        },
      };
      active = turn;
      // Nothing has been stored for the agent yet, so a refused offer leaves the thread free.
      yield* (turnInput.onPromptOffer ?? Effect.void).pipe(
        Effect.onError(() =>
          Effect.sync(() => {
            if (active === turn) active = undefined;
          }),
        ),
      );
      thread = turnInput.providerThread;
      yield* emit({
        type: "provider_turn.updated",
        driver,
        threadId: turnInput.threadId,
        providerTurn: turn.providerTurn,
      });
      yield* updateThread({
        status: "active",
        firstRunOrdinal: thread.firstRunOrdinal ?? turnInput.runOrdinal,
        lastRunOrdinal: turnInput.runOrdinal,
      });
      yield* updateSession("running");
      yield* turns
        .open({
          profileId: turnInput.modelSelection.model,
          threadId: turnInput.threadId,
          threadTitle: turnInput.appThread.title,
          runId: turnInput.runId,
          attemptId: turnInput.attemptId,
          continuationOf: turnInput.restartContinuationOfRunId,
          message: turnInput.message,
        })
        .pipe(
          Effect.flatMap((id) => {
            turn.deliveryId = id;
            return (turn.stopRequested ? turns.stop(id) : Effect.void).pipe(
              Effect.andThen(
                turns.watch(id).pipe(Stream.runForEach((state) => follow(turn, state))),
              ),
            );
          }),
          Effect.catchTags({
            LiveAgentTurnError: (error) => finish(turn, "failed", error.message),
          }),
          // Closing the session, as a server stop does, leaves the agent working: its message is
          // stored, and the turn that goes on after the restart picks it up again.
          Effect.forkIn(scope, { startImmediately: true }),
        );
    });

    const attach = Effect.fn("LiveAgentAdapter.attach")(function* (
      threadId: OrchestrationV2ProviderThread["appThreadId"],
      existing: OrchestrationV2ProviderThread | undefined,
    ) {
      const time = yield* DateTime.now;
      if (existing?.nativeThreadRef?.nativeId)
        thread = {
          ...existing,
          providerSessionId: input.providerSessionId,
          status: "idle",
          updatedAt: time,
        };
      else {
        const nativeThreadId = yield* randomUuidV4;
        thread = {
          id: ids.derive.providerThread({
            driver,
            providerInstanceId: instanceId,
            nativeThreadId,
          }),
          driver,
          providerInstanceId: instanceId,
          providerSessionId: input.providerSessionId,
          appThreadId: threadId,
          ownerNodeId: null,
          nativeThreadRef: nativeRef(nativeThreadId),
          nativeConversationHeadRef: null,
          status: "idle",
          firstRunOrdinal: null,
          lastRunOrdinal: null,
          handoffIds: [],
          forkedFrom: null,
          createdAt: time,
          updatedAt: time,
        };
      }
      yield* emit({ type: "provider_thread.updated", driver, providerThread: thread });
      return thread;
    });

    return {
      instanceId,
      driver,
      providerSessionId: input.providerSessionId,
      providerSession: session,
      events: Stream.fromQueue(events),
      ensureThread: (args) =>
        attach(args.threadId, args.forceNewNativeThread ? undefined : args.existingProviderThread),
      resumeThread: (args) =>
        attach(args.threadId ?? args.providerThread.appThreadId, args.providerThread),
      startTurn: (args) =>
        startTurn(args).pipe(
          Effect.mapError((cause) =>
            cause._tag === "ProviderAdapterTurnStartError"
              ? cause
              : new ProviderAdapter.ProviderAdapterTurnStartError({
                  driver,
                  threadId: args.threadId,
                  providerThreadId: args.providerThread.id,
                  runId: args.runId,
                  cause,
                }),
          ),
        ),
      steerTurn: (args) =>
        Effect.fail(
          new ProviderAdapter.ProviderAdapterSteerRunUnsupportedError({
            driver,
            providerThreadId: args.providerThread.id,
          }),
        ),
      interruptTurn: Effect.fn("LiveAgentAdapter.interruptTurn")(function* (args) {
        const turn = active;
        if (!turn || turn.providerTurn.id !== args.providerTurnId) {
          if (args.requestRuntimeRestart === true) return;
          return yield* new ProviderAdapter.ProviderAdapterInterruptError({
            driver,
            providerThreadId: args.providerThread.id,
            providerTurnId: args.providerTurnId,
          });
        }
        turn.stopRequested = true;
        yield* (turn.deliveryId === undefined ? Effect.void : turns.stop(turn.deliveryId)).pipe(
          Effect.andThen(Deferred.await(turn.done).pipe(Effect.timeout(STOP_TIMEOUT))),
          Effect.mapError(
            (cause) =>
              new ProviderAdapter.ProviderAdapterInterruptError({
                driver,
                providerThreadId: args.providerThread.id,
                providerTurnId: args.providerTurnId,
                cause,
              }),
          ),
        );
      }),
      respondToRuntimeRequest: Effect.fn("LiveAgentAdapter.respondToRuntimeRequest")(
        function* (args) {
          const turn = active;
          const entry = turn
            ? [...turn.asking.values()].find(({ request }) => request.id === args.requestId)
            : undefined;
          const gone = new ProviderAdapter.ProviderAdapterRuntimeRequestResponseError({
            driver,
            requestId: args.requestId,
            cause: "The agent no longer asks this.",
          });
          if (!turn || turn.deliveryId === undefined || !entry || args.decision === undefined)
            return yield* gone;
          if (entry.item.options?.length === 0) return yield* gone;
          // A second answer must not change the first.
          if (entry.decision !== undefined) return yield* gone;
          entry.decision = args.decision;
          const heard = yield* turns.decide(
            turn.deliveryId,
            entry.key,
            permissionDecision(args.decision),
          );
          if (!heard) {
            delete entry.decision;
            return yield* gone;
          }
          yield* settleApproval(turn, entry);
        },
      ),
      readThreadSnapshot: (args) =>
        Effect.fail(
          new ProviderAdapter.ProviderAdapterReadThreadSnapshotError({
            driver,
            providerThreadId: args.providerThread.id,
            cause: "LineCamp cannot read a connected agent's own session.",
          }),
        ),
      rollbackThread: (args) =>
        Effect.fail(
          new ProviderAdapter.ProviderAdapterRollbackThreadError({
            driver,
            providerThreadId: args.providerThread.id,
            checkpointId: args.target.checkpointId,
            cause: "A connected agent keeps its own memory, which LineCamp cannot rewind.",
          }),
        ),
      forkThread: (args) =>
        Effect.fail(
          new ProviderAdapter.ProviderAdapterForkThreadError({
            driver,
            providerThreadId: args.sourceProviderThread.id,
            cause: "A connected agent has one session, which LineCamp cannot copy.",
          }),
        ),
    } satisfies ProviderAdapter.ProviderAdapterSessionRuntime;
  });

  return ProviderAdapter.ProviderAdapter.of({
    instanceId,
    driver,
    getCapabilities: Effect.fn("LiveAgentAdapter.getCapabilities")(() =>
      Effect.succeed(LiveAgentCapabilities),
    ),
    planSelectionTransition: Effect.fn("LiveAgentAdapter.planSelectionTransition")((input) =>
      Effect.succeed(liveAgentSelectionTransition(input)),
    ),
    openSession,
  });
});
