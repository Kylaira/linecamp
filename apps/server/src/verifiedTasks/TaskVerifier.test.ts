import * as CoordinatorPolicy from "../auth/CoordinatorPolicy.ts";
import { ProjectId } from "@linecamp/contracts/baseSchemas";
import type { Project } from "@linecamp/contracts/project";
import { VERIFIED_TASK_WORKFLOW, VerifiedTaskInput } from "@linecamp/contracts/verifiedTasks";
import * as WorkflowEngine from "../workflows/WorkflowEngine.ts";
import * as Workflows from "../workflows/Workflows.ts";
import { WorkflowAgents } from "../workflows/WorkflowAgents.ts";
import * as VerifiedTask from "./VerifiedTask.ts";
import * as ProjectEnrichmentService from "../project/ProjectEnrichmentService.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as RuntimeLayer from "../orchestration-v2/runtimeLayer.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ServerConfig from "../config.ts";
import * as ProjectFaviconResolver from "../project/ProjectFaviconResolver.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as SqlClient from "effect/sql/SqlClient";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as HostProcess from "@linecamp/shared/HostProcess";
import * as Schema from "effect/Schema";
import * as ProcessRunner from "../processRunner.ts";
import * as TaskVerifier from "./TaskVerifier.ts";

const acceptsTask = Schema.is(VerifiedTaskInput);

it.live(
  "host verification runs with real project reads in workflow SQL context and rejects unsafe artifacts",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const cwd = yield* fs.makeTempDirectoryScoped();
      yield* fs.writeFileString(path.join(cwd, "answer.ts"), "correct");
      yield* fs.writeFileString(path.join(cwd, "verify.ts"), "approved");
      const project: Project = {
        id: ProjectId.make("fixture"),
        title: "Fixture",
        workspaceRoot: cwd,
        defaultModelSelection: null,
        scripts: [],
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
        deletedAt: null,
      };
      const database = SqlitePersistence.layerMemory;
      const projects = RuntimeLayer.layerProjectService.pipe(
        Layer.provide(ProjectEnrichmentService.layer),
        Layer.provide(WorkspacePaths.layer),
        Layer.provide(
          Layer.succeed(ProjectFaviconResolver.ProjectFaviconResolver, {
            invalidate: () => Effect.void,
            resolvePath: () => Effect.succeed(null),
          }),
        ),
        Layer.provide(
          Layer.succeed(RepositoryIdentityResolver.RepositoryIdentityResolver, {
            resolve: () => Effect.succeed(null),
          }),
        ),
        Layer.provide(CoordinatorPolicy.layer.pipe(Layer.provide(database))),
        Layer.provideMerge(database),
        Layer.provide(ServerSettings.layerTest()),
        Layer.provide(ServerConfig.layerTest(cwd, { prefix: "verifier-test-" })),
        Layer.provide(NodeCrypto.layer),
      );
      let executions = 0;
      const runner = ProcessRunner.ProcessRunner.of({
        run: () =>
          Effect.sync(() => {
            executions++;
            return {
              stdout: "pass",
              stderr: "",
              code: ChildProcessSpawner.ExitCode(0),
              timedOut: false,
              stdoutTruncated: true,
              stderrTruncated: false,
              stdoutInvalidUtf8: false,
              stderrInvalidUtf8: false,
            };
          }),
      });
      const input: VerifiedTaskInput = {
        outcome: "fix",
        acceptanceCriteria: ["passes"],
        projectId: project.id,
        model: { instanceId: "fixture", model: "fixture" },
        runtimeMode: "full-access",
        verifier: {
          command: "fixture",
          args: [],
          timeoutMs: 1000,
          artifactPaths: ["answer.ts"],
          protectedPaths: ["verify.ts"],
        },
      };
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`INSERT INTO projection_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at) VALUES (${project.id}, ${project.title}, ${cwd}, '[]', ${project.createdAt}, ${project.updatedAt})`;
        const verifier = yield* TaskVerifier.TaskVerifier;
        const prepared = yield* verifier.prepare(input);
        const receipt = yield* verifier.verify(input, prepared, "task", 0);
        assert.equal(receipt.verdict, "passed");
        assert.include(receipt.evidence, "[Verifier output truncated]");
        yield* verifier.accept(input, prepared, receipt);
        const agents = WorkflowAgents.of({
          start: (input) => Effect.succeed({ threadId: "fixture-thread", turnId: input.key }),
          result: () => Effect.succeed({ ending: "completed", detail: "", reply: "done" }),
          interrupt: () => Effect.succeed("ended"),
        });
        yield* Effect.gen(function* () {
          const workflows = yield* Workflows.Workflows;
          const { runId } = yield* workflows.start(VERIFIED_TASK_WORKFLOW, input, {
            idempotencyKey: "real-project-context",
          });
          const result = yield* workflows.waitFor(
            runId,
            (run) => run.status === "completed" || run.status === "paused",
          );
          assert.equal(result.status, "completed", result.detail ?? undefined);
        }).pipe(
          Effect.provide(
            WorkflowEngine.layer([VerifiedTask.definition(verifier)]).pipe(
              Layer.provide(CoordinatorPolicy.layer),
              Layer.provide(Layer.succeed(WorkflowAgents, agents)),
              Layer.provide(NodeCrypto.layer),
            ),
          ),
          Effect.scoped,
        );

        yield* fs.writeFileString(path.join(cwd, "answer.ts"), "changed");
        assert.equal(
          (yield* verifier.accept(input, prepared, receipt).pipe(Effect.result))._tag,
          "Failure",
        );
        yield* fs.writeFileString(path.join(cwd, "verify.ts"), "tampered");
        assert.equal(
          (yield* verifier.verify(input, prepared, "task", 1).pipe(Effect.result))._tag,
          "Failure",
        );
        assert.equal(executions, 2);
        assert.equal(
          (yield* verifier.prepare({ ...input, environment: "remote" }).pipe(Effect.result))._tag,
          "Failure",
        );
        const unsafe = { ...input, verifier: { ...input.verifier, protectedPaths: ["../escape"] } };
        assert.equal((yield* verifier.prepare(unsafe).pipe(Effect.result))._tag, "Failure");
        assert.isFalse(
          acceptsTask({ ...input, verifier: { ...input.verifier, args: ["x".repeat(4097)] } }),
        );
        assert.isFalse(
          acceptsTask({
            ...input,
            verifier: {
              ...input.verifier,
              args: Array.from({ length: 17 }, () => "x".repeat(4096)),
            },
          }),
        );
        assert.isFalse(
          acceptsTask({
            ...input,
            verifier: {
              ...input.verifier,
              args: Array.from({ length: 6 }, () => "界".repeat(4096)),
            },
          }),
        );
        assert.isTrue(
          acceptsTask({
            ...input,
            verifier: { ...input.verifier, args: ["--runInBand", "path with spaces.test.ts"] },
          }),
        );
        assert.equal(
          (yield* verifier
            .prepare({ ...input, verifier: { ...input.verifier, args: ["x".repeat(4097)] } })
            .pipe(Effect.result))._tag,
          "Failure",
        );
        if (!(yield* HostProcess.isWindows)) {
          const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
          assert.equal(
            yield* spawner.exitCode(ChildProcess.make("mkfifo", [path.join(cwd, "fifo")])),
            0,
          );
          const protectedFifo = {
            ...input,
            verifier: { ...input.verifier, protectedPaths: ["fifo"] },
          };
          const protectedResult = yield* verifier.prepare(protectedFifo).pipe(Effect.result);
          assert.equal(protectedResult._tag, "Failure");
          if (protectedResult._tag === "Failure")
            assert.include(protectedResult.failure.reason, "regular files");
          const artifactFifo = {
            ...input,
            verifier: { ...input.verifier, artifactPaths: ["fifo"], protectedPaths: [] },
          };
          const fifoPrepared = yield* verifier.prepare(artifactFifo);
          const artifactResult = yield* verifier
            .verify(artifactFifo, fifoPrepared, "fifo-task", 0)
            .pipe(Effect.result);
          assert.equal(artifactResult._tag, "Failure");
          if (artifactResult._tag === "Failure")
            assert.include(artifactResult.failure.reason, "regular files");
          assert.equal(executions, 2);
        }
      }).pipe(
        Effect.provide(
          TaskVerifier.layer.pipe(
            Layer.provideMerge(projects),
            Layer.provide(Layer.succeed(ProcessRunner.ProcessRunner, runner)),
          ),
        ),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);
