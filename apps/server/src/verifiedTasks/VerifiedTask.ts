import {
  VerificationReceipt,
  VERIFIED_TASK_WORKFLOW,
  VerifiedTaskInput,
} from "@linecamp/contracts/verifiedTasks";
import * as Effect from "effect/Effect";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import {
  claim,
  journaled,
  RunContext,
  StepFailed,
  title,
  workflow,
} from "../workflows/workflow.ts";
import { agent } from "../workflows/workflowAgent.ts";
import * as TaskVerifier from "./TaskVerifier.ts";

export const definition = (verifier: TaskVerifier.TaskVerifier["Service"]) =>
  workflow(
    VERIFIED_TASK_WORKFLOW,
    { version: 1, payload: VerifiedTaskInput, returns: VerificationReceipt },
    (input) =>
      Effect.gen(function* () {
        yield* title(input.outcome);
        const context = yield* RunContext;
        const active = Effect.gen(function* () {
          const row = yield* context.store.run(context.runId);
          if (row === undefined || row.ended_at !== null || row.status === "cancelled")
            return yield* Effect.interrupt;
        });
        const heldStep = Effect.fn("VerifiedTask.heldStep")(function* <A, I, E>(
          name: string,
          returns: Schema.Codec<A, I>,
          body: Effect.Effect<A, E>,
        ) {
          const run = yield* claim(name);
          return yield* journaled(
            run,
            name,
            `step/${name}`,
            returns,
            Effect.gen(function* () {
              yield* active;
              yield* run.store.stepStarted(run.runId, name, "step");
              const value = yield* body;
              yield* active;
              yield* run.store.stepResult(
                run.runId,
                name,
                // oxlint-disable-next-line linecamp/no-inline-schema-compile -- The journal helper receives a different runtime codec per step.
                yield* Schema.encodeEffect(Schema.toCodecJson(returns))(value),
              );
              yield* run.store.stepEnded(run.runId, name, "completed", null);
              return value;
            }),
            true,
          );
        });
        const prepared = yield* heldStep(
          "accept-verifier",
          TaskVerifier.PreparedTask,
          verifier.prepare(input),
        );
        let evidence = "";
        for (let ordinal = 0; ordinal <= (input.repairBudget ?? 2); ordinal++) {
          yield* active;
          yield* Effect.gen(function* () {
            const current = yield* verifier.prepare(input);
            if (
              current.cwd !== prepared.cwd ||
              current.protectedIdentity !== prepared.protectedIdentity
            )
              return yield* new TaskVerifier.VerifierError({
                reason:
                  "The accepted workspace or protected verifier changed before agent work. Start a new task after reviewing the change.",
              });
          }).pipe(
            Effect.catch((error) =>
              heldStep(`workspace-blocker/${ordinal}`, Schema.Void, Effect.fail(error)),
            ),
          );
          yield* active;
          const result = yield* agent.try(ordinal === 0 ? "implement" : `repair/${ordinal}`, {
            brief: `${input.outcome}\nAcceptance criteria:\n${input.acceptanceCriteria.join("\n")}\n${evidence}\nDo not modify protected verifier files: ${(input.verifier.protectedPaths ?? []).join(", ")}. Your final answer is not verification; the host runs the accepted verifier.`,
            timeout: input.agentTimeoutMs ?? 1800000,
            failureRetries: input.recoveryBudget ?? 2,
            project: prepared.cwd,
            model: input.model,
            runtimeMode: input.runtimeMode,
            workspace: { type: "root" as const },
          });
          if (result.outcome !== "done")
            return yield* heldStep(
              `agent-blocker/${ordinal}`,
              VerificationReceipt,
              Effect.fail(new StepFailed({ step: "agent", reason: result.reason })),
            );
          const receipt = yield* heldStep(
            `verify/${ordinal}`,
            VerificationReceipt,
            Effect.scoped(
              Effect.gen(function* () {
                const changes = yield* PubSub.subscribe(context.store.changes);
                yield* active;
                const count = yield* context.store.mark(context.runId, `verify-intent/${ordinal}`);
                if (count !== 1)
                  return yield* new TaskVerifier.VerifierError({
                    reason:
                      "Verifier execution has no committed receipt. Reconcile this attempt; it will not execute again.",
                  });
                const cancelled = Effect.gen(function* () {
                  while (true) {
                    yield* active;
                    yield* PubSub.take(changes);
                  }
                });
                return yield* verifier
                  .verify(input, prepared, context.runId, ordinal)
                  .pipe(Effect.interruptible, Effect.raceFirst(cancelled));
              }),
            ),
          );
          if (receipt.verdict === "passed") {
            yield* verifier
              .accept(input, prepared, receipt)
              .pipe(
                Effect.catch((error) =>
                  heldStep(`acceptance-blocker/${ordinal}`, Schema.Void, Effect.fail(error)),
                ),
              );
            yield* active;
            return receipt;
          }
          evidence = receipt.evidence;
          if (receipt.verdict === "held" || ordinal === (input.repairBudget ?? 2))
            return yield* heldStep(
              `verification-blocker/${ordinal}`,
              VerificationReceipt,
              Effect.fail(
                new StepFailed({
                  step: "verification",
                  reason:
                    receipt.verdict === "held"
                      ? receipt.evidence
                      : `Repair budget exhausted. ${receipt.evidence}`,
                }),
              ),
            );
        }
        return yield* Effect.die("Unreachable verified task state");
      }),
  );
