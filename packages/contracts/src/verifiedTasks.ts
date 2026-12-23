import * as Schema from "effect/Schema";
import { ProjectId } from "./baseSchemas.ts";
import { ProviderOptionSelections } from "./model.ts";
import { RuntimeMode } from "./providerPolicy.ts";

export const VERIFIED_TASK_WORKFLOW = "linecamp.verified-task";
const Text = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(16000),
  Schema.isPattern(/\S/),
);
const argvEncoder = new TextEncoder();
const Paths = Schema.Array(Text).check(Schema.isMaxLength(128));
export const VerifiedTaskInput = Schema.Struct({
  outcome: Text,
  acceptanceCriteria: Schema.Array(Text).check(Schema.isMinLength(1), Schema.isMaxLength(64)),
  projectId: ProjectId,
  model: Schema.Struct({
    instanceId: Text,
    model: Text,
    options: Schema.optionalKey(ProviderOptionSelections),
  }),
  runtimeMode: RuntimeMode,
  environment: Schema.optional(Text),
  verifier: Schema.Struct({
    command: Text.check(Schema.isMaxLength(4096)),
    args: Schema.Array(Schema.String.check(Schema.isMaxLength(4096))).check(
      Schema.isMaxLength(128),
    ),
    timeoutMs: Schema.Number.check(
      Schema.isInt(),
      Schema.isBetween({ minimum: 1, maximum: 600000 }),
    ),
    artifactPaths: Paths.check(Schema.isMinLength(1)),
    protectedPaths: Schema.optional(Paths),
  }).check(
    Schema.makeFilter(
      (verifier) =>
        [verifier.command, ...verifier.args].reduce(
          (bytes, arg) => bytes + argvEncoder.encode(arg).byteLength + 1,
          0,
        ) <= 65536,
    ),
  ),
  /** Per implementation or repair stage; restart does not replenish attempts. */
  recoveryBudget: Schema.optional(
    Schema.Number.check(Schema.isInt(), Schema.isBetween({ minimum: 0, maximum: 3 })),
  ),
  agentTimeoutMs: Schema.optional(
    Schema.Number.check(Schema.isInt(), Schema.isBetween({ minimum: 1, maximum: 1800000 })),
  ),
  repairBudget: Schema.optional(
    Schema.Number.check(Schema.isInt(), Schema.isBetween({ minimum: 0, maximum: 3 })),
  ),
});
export type VerifiedTaskInput = typeof VerifiedTaskInput.Type;
export const VerificationReceipt = Schema.Struct({
  taskId: Schema.String,
  ordinal: Schema.Number,
  startedAt: Schema.String,
  finishedAt: Schema.String,
  configIdentity: Schema.String,
  artifactIdentity: Schema.String,
  exitCode: Schema.NullOr(Schema.Number),
  verdict: Schema.Literals(["passed", "failed", "held"]),
  evidence: Schema.String,
});
export type VerificationReceipt = typeof VerificationReceipt.Type;

export const VerifiedTaskStartInput = Schema.Struct({
  idempotencyKey: Text,
  input: VerifiedTaskInput,
});
