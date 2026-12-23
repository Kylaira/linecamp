import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type { WorkflowInputError } from "../workflows/Workflows.ts";

// Only acceptance supplies this callback. It commits the run and owner receipt together,
// before the engine forks execution. It is never part of a wire payload.
export const AgentAssignmentAdmission = Context.Reference<
  | {
      readonly commit: (
        runId: string,
        createRun: Effect.Effect<void>,
      ) => Effect.Effect<void, WorkflowInputError>;
    }
  | undefined
>("linecamp/agents/AgentAssignmentAdmission", { defaultValue: () => undefined });
