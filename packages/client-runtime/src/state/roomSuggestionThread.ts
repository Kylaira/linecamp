import type {
  OrchestrationV2AppThread,
  OrchestrationV2PromptSuggestion,
  OrchestrationV2Run,
  OrchestrationV2ThreadStreamItem,
} from "@linecamp/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import { offeredPromptSuggestion } from "./threadActivityAnnouncement.ts";

type RoomSuggestionThread = {
  readonly sequence: number;
  readonly deleted: boolean;
  readonly runs: ReadonlyArray<OrchestrationV2Run>;
};
type Frame =
  | {
      readonly kind: "snapshot";
      readonly snapshotSequence: number;
      readonly projection: {
        readonly thread: Pick<OrchestrationV2AppThread, "deletedAt">;
        readonly runs: ReadonlyArray<OrchestrationV2Run>;
      };
    }
  | Exclude<OrchestrationV2ThreadStreamItem, { readonly kind: "snapshot" }>;

/** Retain run state only: room hints need no second copy of the agent's transcript. */
export function roomSuggestionThreadFrame(
  current: RoomSuggestionThread | null,
  frame: Frame,
): RoomSuggestionThread | null {
  if (frame.kind === "snapshot") {
    if (current && frame.snapshotSequence < current.sequence) return current;
    return {
      sequence: frame.snapshotSequence,
      deleted: frame.projection.thread.deletedAt !== null,
      runs: frame.projection.runs,
    };
  }
  if (frame.kind !== "event" || current === null || frame.sequence <= current.sequence)
    return current;
  if (frame.event.type === "thread.deleted")
    return { ...current, sequence: frame.sequence, deleted: true };
  if (frame.event.type !== "run.created" && frame.event.type !== "run.updated") return current;
  const run = frame.event.payload;
  const index = current.runs.findIndex((candidate) => candidate.id === run.id);
  const runs = current.runs.slice();
  if (index === -1) runs.push(run);
  else runs[index] = run;
  return { ...current, sequence: frame.sequence, runs };
}

export function offeredRoomThreadSuggestion(
  suggestion: OrchestrationV2PromptSuggestion,
  thread: RoomSuggestionThread | null,
): OrchestrationV2PromptSuggestion {
  if (thread === null || thread.deleted) return null;
  const latest = thread.runs.reduce<OrchestrationV2Run | null>(
    (previous, run) => (!previous || run.ordinal > previous.ordinal ? run : previous),
    null,
  );
  return offeredPromptSuggestion(
    suggestion,
    latest && {
      runId: latest.id,
      status: latest.status,
      startedAt: latest.startedAt === null ? null : DateTime.formatIso(latest.startedAt),
    },
    thread.runs,
  );
}
