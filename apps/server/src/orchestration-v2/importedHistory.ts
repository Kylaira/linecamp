import { EventId, MessageId, TurnItemId, type ThreadId } from "@linecamp/contracts/baseSchemas";
import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2DomainEvent,
  OrchestrationV2TurnItem,
} from "@linecamp/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";

/** One message of a conversation that happened before its thread ran here. */
export interface ImportedHistoryMessage {
  readonly role: "user" | "assistant" | "reasoning";
  readonly text: string;
  readonly createdAt: string;
}

/**
 * The run-less events for one imported message. A thread marked `v1_import` hands these to its
 * first run as context. `prefix` names the importer, so two importers' ids never collide.
 */
export function importedMessageEvents(input: {
  readonly prefix: string;
  readonly threadId: ThreadId;
  readonly index: number;
  /** Its place in the thread, when the thread also holds what the agent did. */
  readonly ordinal?: number;
  readonly message: ImportedHistoryMessage;
}): ReadonlyArray<OrchestrationV2DomainEvent> {
  const ordinal = input.ordinal ?? input.index + 1;
  const suffix = String(input.index).padStart(6, "0");
  const messageId = MessageId.make(`${input.threadId}:${suffix}`);
  const turnItemId = TurnItemId.make(`${input.prefix}:turn-item:${input.threadId}:${suffix}`);
  const at = DateTime.makeUnsafe(input.message.createdAt);
  const common = {
    id: turnItemId,
    threadId: input.threadId,
    runId: null,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal,
    status: "completed" as const,
    title: null,
    startedAt: at,
    completedAt: at,
    updatedAt: at,
  };
  const turnItemEvent = (payload: OrchestrationV2TurnItem): OrchestrationV2DomainEvent => ({
    id: EventId.make(turnItemId),
    type: "turn-item.updated",
    threadId: input.threadId,
    occurredAt: at,
    payload,
  });
  if (input.message.role === "reasoning") {
    return [
      turnItemEvent({ ...common, type: "reasoning", text: input.message.text, streaming: false }),
    ];
  }
  const message: OrchestrationV2ConversationMessage = {
    createdBy: input.message.role === "user" ? "user" : "agent",
    creationSource: "server",
    id: messageId,
    threadId: input.threadId,
    runId: null,
    nodeId: null,
    role: input.message.role,
    text: input.message.text,
    attachments: [],
    streaming: false,
    createdAt: at,
    updatedAt: at,
  };
  const turnItem: OrchestrationV2TurnItem =
    input.message.role === "user"
      ? {
          ...common,
          createdBy: "user",
          creationSource: "server",
          type: "user_message",
          messageId,
          inputIntent: "turn_start",
          text: input.message.text,
          attachments: [],
        }
      : {
          ...common,
          type: "assistant_message",
          messageId,
          text: input.message.text,
          streaming: false,
        };
  return [
    {
      id: EventId.make(`${input.prefix}:message:${input.threadId}:${suffix}`),
      type: "message.updated",
      threadId: input.threadId,
      occurredAt: at,
      payload: message,
    },
    turnItemEvent(turnItem),
  ];
}

/** The run-less event for a command or a file change from before its thread ran here. */
export function importedActionEvent(input: {
  readonly prefix: string;
  readonly threadId: ThreadId;
  /** Its number among the thread's imported actions, which names it. */
  readonly index: number;
  readonly ordinal: number;
  readonly action: {
    readonly role: "command" | "file_change";
    readonly text: string;
    readonly createdAt: string;
  };
}): OrchestrationV2DomainEvent {
  const id = `${input.prefix}:action:${input.threadId}:${String(input.index).padStart(6, "0")}`;
  const at = DateTime.makeUnsafe(input.action.createdAt);
  return {
    id: EventId.make(id),
    type: "turn-item.updated",
    threadId: input.threadId,
    occurredAt: at,
    payload: {
      id: TurnItemId.make(id),
      threadId: input.threadId,
      runId: null,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: input.ordinal,
      status: "completed",
      title: null,
      startedAt: at,
      completedAt: at,
      updatedAt: at,
      ...(input.action.role === "command"
        ? { type: "command_execution", input: input.action.text }
        : { type: "file_change", fileName: input.action.text }),
    },
  };
}
