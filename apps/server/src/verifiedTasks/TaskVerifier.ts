// oxlint-disable-next-line effecttsgo/node-builtin-import -- Pure synchronous digest of bounded manifest bytes.
import * as NodeCrypto from "node:crypto";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Descriptor metadata before and after reading binds each bounded manifest entry.
import * as NodeFSP from "node:fs/promises";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Pure path checks inside the descriptor-based manifest adapter.
import * as NodePath from "node:path";
import { type VerificationReceipt, VerifiedTaskInput } from "@linecamp/contracts/verifiedTasks";
import * as DateTime from "effect/DateTime";
import { jsonText } from "../workflows/WorkflowStore.ts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as ProcessRunner from "../processRunner.ts";
import * as ProjectService from "../project/ProjectService.ts";

export class VerifierError extends Schema.TaggedError<VerifierError>()("VerifierError", {
  reason: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message() {
    return this.reason;
  }
}
const isVerifierError = Schema.is(VerifierError);
export const PreparedTask = Schema.Struct({ cwd: Schema.String, protectedIdentity: Schema.String });
export type PreparedTask = typeof PreparedTask.Type;
const digest = (value: string | Uint8Array) =>
  NodeCrypto.createHash("sha256").update(value).digest("hex");
const decodeInput = Schema.decodeUnknownEffect(VerifiedTaskInput);
const encodeInput = Schema.encodeEffect(Schema.fromJsonString(VerifiedTaskInput));
const failure = (cause: unknown) =>
  new VerifierError({
    reason:
      "Verifier workspace or execution is unavailable. Inspect the recorded cause before retrying.",
    cause,
  });

// Only explicitly accepted regular files are covered; dependencies and unlisted files are not.
const manifest = Effect.fn("TaskVerifier.manifest")(function* (
  cwd: string,
  paths: ReadonlyArray<string>,
) {
  return yield* Effect.tryPromise({
    try: async (signal) => {
      const root = await NodeFSP.realpath(cwd);
      const entries: Array<readonly [string, string]> = [];
      let bytes = 0;
      for (const relative of [...paths].sort()) {
        signal.throwIfAborted();
        if (
          NodePath.isAbsolute(relative) ||
          relative.split(/[\\/]/).some((part) => part === ".." || part === "")
        )
          throw new Error(`Unsafe artifact path: ${relative}`);
        const absolute = NodePath.resolve(root, relative);
        const real = await NodeFSP.realpath(absolute);
        if (real !== absolute || !real.startsWith(root + NodePath.sep))
          throw new Error(`Symlink or escaped artifact: ${relative}`);
        const before = await NodeFSP.lstat(absolute);
        if (!before.isFile())
          throw new VerifierError({
            reason:
              "Verifier manifests require regular files; directories, symlinks and special files are unsupported.",
          });
        signal.throwIfAborted();
        const file = await NodeFSP.open(
          absolute,
          NodeFSP.constants.O_RDONLY |
            (NodeFSP.constants.O_NOFOLLOW ?? 0) |
            (NodeFSP.constants.O_NONBLOCK ?? 0),
        );
        let closing: Promise<void> | undefined;
        const close = () => (closing ??= file.close());
        const onAbort = () => {
          void close().catch(() => undefined);
        };
        signal.addEventListener("abort", onAbort, { once: true });
        try {
          signal.throwIfAborted();
          const stat = await file.stat();
          if (stat.dev !== before.dev || stat.ino !== before.ino)
            throw new VerifierError({
              reason: "An accepted file was replaced during manifest acquisition.",
            });
          bytes += stat.size;
          if (!stat.isFile() || bytes > 32 * 1024 * 1024)
            throw new Error("Manifest requires regular files totaling at most 32 MiB.");
          signal.throwIfAborted();
          const content = Buffer.alloc(stat.size + 1);
          const read = await file.read(content, 0, content.length, 0);
          if (read.bytesRead !== stat.size) throw new Error(`Artifact changed size: ${relative}`);
          signal.throwIfAborted();
          const after = await file.stat();
          if (
            after.size !== stat.size ||
            after.mtimeMs !== stat.mtimeMs ||
            after.ctimeMs !== stat.ctimeMs
          )
            throw new Error(`Artifact changed while reading: ${relative}`);
          const linked = await NodeFSP.lstat(absolute);
          if (linked.ino !== after.ino || linked.dev !== after.dev || linked.isSymbolicLink())
            throw new Error(`Artifact replaced while reading: ${relative}`);
          entries.push([
            relative,
            digest(content.subarray(0, read.bytesRead)) +
              `:${after.ino}:${after.mtimeMs}:${after.ctimeMs}`,
          ]);
        } finally {
          signal.removeEventListener("abort", onAbort);
          await close();
        }
      }
      return digest(jsonText(entries));
    },
    catch: (cause) => (isVerifierError(cause) ? cause : failure(cause)),
  }).pipe(
    Effect.interruptible,
    Effect.timeoutOrElse({
      duration: "10 seconds",
      orElse: () =>
        Effect.fail(
          new VerifierError({
            reason:
              "Verifier manifest I/O exceeded 10 seconds. Check the workspace filesystem before retrying.",
          }),
        ),
    }),
  );
});

export class TaskVerifier extends Context.Service<
  TaskVerifier,
  {
    readonly accept: (
      input: VerifiedTaskInput,
      prepared: PreparedTask,
      receipt: VerificationReceipt,
    ) => Effect.Effect<void, VerifierError>;
    readonly prepare: (input: VerifiedTaskInput) => Effect.Effect<PreparedTask, VerifierError>;
    readonly verify: (
      input: VerifiedTaskInput,
      prepared: PreparedTask,
      taskId: string,
      ordinal: number,
    ) => Effect.Effect<VerificationReceipt, VerifierError>;
  }
>()("linecamp/verifiedTasks/TaskVerifier") {}

const make = Effect.gen(function* () {
  const projects = yield* ProjectService.ProjectService;
  const runner = yield* ProcessRunner.ProcessRunner;
  const prepare = Effect.fn("TaskVerifier.prepare")(function* (input: VerifiedTaskInput) {
    yield* decodeInput(input).pipe(
      Effect.mapError(
        (cause) =>
          new VerifierError({
            reason: "Verifier input exceeds accepted limits or is malformed.",
            cause,
          }),
      ),
    );
    if (input.environment !== undefined)
      return yield* new VerifierError({
        reason: "Remote verification is unsupported. Select a project on this server.",
      });
    if (
      input.verifier.command.includes("\0") ||
      input.verifier.args.some((arg) => arg.includes("\0"))
    )
      return yield* new VerifierError({ reason: "Verifier argv contains a NUL byte." });
    if (
      [...input.verifier.artifactPaths, ...(input.verifier.protectedPaths ?? [])].some(
        (relative) =>
          NodePath.isAbsolute(relative) ||
          relative.split(/[\\/]/).some((part) => part === ".." || part === "" || part === "."),
      )
    )
      return yield* new VerifierError({
        reason: "Verifier paths must name regular files relative to the registered project root.",
      });
    const project = yield* projects.getById(input.projectId).pipe(
      // Workflow bodies inherit bigint SQL reads; the project's row codecs expect numbers.
      Effect.provideService(SqlClient.SafeIntegers, false),
      Effect.mapError(failure),
    );
    if (Option.isNone(project))
      return yield* new VerifierError({ reason: "The accepted project is not registered." });
    const cwd = yield* Effect.tryPromise({
      try: () => NodeFSP.realpath(project.value.workspaceRoot),
      catch: failure,
    }).pipe(
      Effect.interruptible,
      Effect.timeoutOrElse({
        duration: "10 seconds",
        orElse: () =>
          Effect.fail(
            new VerifierError({
              reason:
                "Project workspace lookup exceeded 10 seconds. Check the workspace filesystem before retrying.",
            }),
          ),
      }),
    );
    return { cwd, protectedIdentity: yield* manifest(cwd, input.verifier.protectedPaths ?? []) };
  });
  const verify = Effect.fn("TaskVerifier.verify")(function* (
    input: VerifiedTaskInput,
    prepared: PreparedTask,
    taskId: string,
    ordinal: number,
  ) {
    const current = yield* prepare(input);
    if (current.cwd !== prepared.cwd)
      return yield* new VerifierError({
        reason: "The registered project workspace changed after acceptance.",
      });
    const startedAt = DateTime.formatIso(yield* DateTime.now);
    const configIdentity = digest(yield* encodeInput(input).pipe(Effect.mapError(failure)));
    const protectedBefore = yield* manifest(prepared.cwd, input.verifier.protectedPaths ?? []);
    if (protectedBefore !== prepared.protectedIdentity)
      return yield* new VerifierError({
        reason: "Protected verifier files changed after acceptance.",
      });
    const artifactIdentity = yield* manifest(prepared.cwd, input.verifier.artifactPaths);
    const output = yield* runner
      .run({
        command: input.verifier.command,
        args: input.verifier.args,
        cwd: prepared.cwd,
        timeout: input.verifier.timeoutMs,
        maxOutputBytes: 16000,
        outputMode: "truncate",
        timeoutBehavior: "timedOutResult",
      })
      .pipe(Effect.interruptible, Effect.mapError(failure));
    const after = yield* manifest(prepared.cwd, input.verifier.artifactPaths);
    const protectedAfter = yield* manifest(prepared.cwd, input.verifier.protectedPaths ?? []);
    const changed = after !== artifactIdentity || protectedAfter !== prepared.protectedIdentity;
    const verdict =
      changed || output.timedOut || output.code === null
        ? "held"
        : output.code === 0
          ? "passed"
          : "failed";
    return {
      taskId,
      ordinal,
      startedAt,
      finishedAt: DateTime.formatIso(yield* DateTime.now),
      configIdentity,
      artifactIdentity,
      exitCode: output.code,
      verdict,
      evidence:
        (changed
          ? "Accepted artifact or protected verifier changed during verification.\n"
          : output.timedOut
            ? "Verifier timed out; execution requires reconciliation.\n"
            : "") +
        `${output.stdout}\n${output.stderr}` +
        (output.stdoutTruncated || output.stderrTruncated ? "\n[Verifier output truncated]\n" : ""),
    } satisfies VerificationReceipt;
  });
  const accept = Effect.fn("TaskVerifier.accept")(function* (
    input: VerifiedTaskInput,
    prepared: PreparedTask,
    receipt: VerificationReceipt,
  ) {
    const current = yield* prepare(input);
    if (
      current.cwd !== prepared.cwd ||
      (yield* manifest(prepared.cwd, input.verifier.artifactPaths)) !== receipt.artifactIdentity ||
      (yield* manifest(prepared.cwd, input.verifier.protectedPaths ?? [])) !==
        prepared.protectedIdentity
    )
      return yield* new VerifierError({
        reason: "The verified artifact changed before acceptance. Start a new task.",
      });
  });
  return TaskVerifier.of({ prepare, verify, accept });
});
export const layer = Layer.effect(TaskVerifier, make);
