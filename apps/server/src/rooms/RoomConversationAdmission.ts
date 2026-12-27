import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { ROOM_CONVERSATION_WORKFLOW, RoomError } from "@linecamp/contracts/room";
import * as Workflows from "../workflows/Workflows.ts";

type Commit = (
  runId: string,
  createRun: Effect.Effect<void>,
) => Effect.Effect<void, Workflows.WorkflowInputError>;
export const RoomConversationAdmission = Context.Reference<{ readonly commit: Commit } | undefined>(
  "linecamp/rooms/RoomConversationAdmission",
  { defaultValue: () => undefined },
);
export const RoomConversationStarter = Context.Reference<{
  readonly start: (messageId: string, commit: Commit) => Effect.Effect<void, RoomError>;
  readonly cancel: (runId: string) => Effect.Effect<void>;
}>("linecamp/rooms/RoomConversationStarter", {
  defaultValue: () => ({
    start: () => Effect.fail(new RoomError({ reason: "execution_unavailable" })),
    cancel: () => Effect.void,
  }),
});
export const layer = Layer.effect(
  RoomConversationStarter,
  Effect.gen(function* () {
    const workflows = yield* Workflows.Workflows;
    return {
      start: Effect.fn("RoomConversationStarter.start")((messageId: string, commit: Commit) =>
        workflows
          .start(ROOM_CONVERSATION_WORKFLOW, { messageId }, { idempotencyKey: messageId })
          .pipe(
            Effect.provideService(RoomConversationAdmission, { commit }),
            Effect.mapError((cause) => new RoomError({ reason: "execution_unavailable", cause })),
            Effect.asVoid,
          ),
      ),
      cancel: Effect.fn("RoomConversationStarter.cancel")((runId: string) =>
        workflows.cancel(runId).pipe(Effect.ignore({ log: true })),
      ),
    };
  }),
);
