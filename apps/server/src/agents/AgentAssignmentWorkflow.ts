import { AGENT_ASSIGNMENT_WORKFLOW } from "@linecamp/contracts/agentAssignment";
import * as Effect from "effect/Effect";
import * as VerifiedTask from "../verifiedTasks/VerifiedTask.ts";
import type * as TaskVerifier from "../verifiedTasks/TaskVerifier.ts";
import { within, StepFailed } from "../workflows/workflow.ts";
import * as RemoteAssignment from "./RemoteAssignment.ts";
import { assignmentForRun } from "./AgentAssignmentPolicy.ts";

export const definition = Effect.fn("AgentAssignmentWorkflow.definition")(function* (
  verifier: TaskVerifier.TaskVerifier["Service"],
  remote?: RemoteAssignment.Service,
) {
  const services = yield* Effect.context<import("effect/sql/SqlClient").SqlClient>();
  const verified = VerifiedTask.definition(verifier);
  return {
    ...verified,
    name: AGENT_ASSIGNMENT_WORKFLOW,
    body: Effect.fn("AgentAssignmentWorkflow.body")(function* (
      input: never,
      run: { readonly id: string },
    ) {
      const receipt = yield* assignmentForRun(run.id).pipe(
        Effect.provide(services),
        Effect.mapError((error) => new StepFailed({ step: "assignment", reason: error.message })),
      );
      if (!receipt)
        return yield* new StepFailed({
          step: "assignment",
          reason: "Assignment receipt is missing.",
        });
      return yield* within(
        `${receipt.task.environment === undefined ? "agent-profile" : "accepted-remote-profile"}:${receipt.profile.id}`,
        { limit: receipt.profile.concurrency },
        receipt.task.environment === undefined
          ? verified.body(input, run)
          : remote === undefined
            ? Effect.fail(
                new StepFailed({
                  step: "remote-assignment",
                  reason: "Remote assignment service is unavailable.",
                }),
              )
            : remote.execute(receipt),
      );
    }),
  };
});
