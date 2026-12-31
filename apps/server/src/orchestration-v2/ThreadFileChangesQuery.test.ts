import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  CheckpointScopeId,
  ProjectId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@linecamp/contracts/baseSchemas";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2TurnItem,
} from "@linecamp/contracts/orchestrationV2";
import { ProviderDriverKind } from "@linecamp/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import {
  checkpointCapturedEvent,
  checkpointScopeCreatedEvent,
  makeCheckpoint,
  makeCheckpointScope,
} from "../../testkit/CheckpointFixtures.ts";
import {
  makeRun,
  makeThread,
  makeTurnItem,
  runEvent,
  threadCreatedEvent,
  turnItemUpdatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as EventSink from "./EventSink.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ThreadFileChangesQuery from "./ThreadFileChangesQuery.ts";

const databaseLayer = SqlitePersistence.layerMemory;
const runtime = ProviderReplayHarness.layerWithRegistry(
  { name: "thread-file-changes-query" },
  ProviderAdapterRegistry.layerFromAdapters([]),
  { databaseLayer, runEffectWorker: false },
);

const parent = ThreadId.make("parent");
const helper = ThreadId.make("helper");
const nested = ThreadId.make("nested");
const fork = ThreadId.make("fork");
const undone = RunId.make("run-undone");
const claudeRun = RunId.make("run-claude");

it.effect("lists each agent's files below a thread and leaves unclaimed ones to the folder", () =>
  Effect.gen(function* () {
    const sink = yield* EventSink.EventSinkV2;
    const now = DateTime.makeUnsafe("2026-12-30T10:00:00.000Z");
    const child = (
      id: ThreadId,
      parentThreadId: ThreadId,
      relationshipToParent: "subagent" | "fork",
    ) =>
      threadCreatedEvent(
        `thread:${id}`,
        makeThread(id, now, {
          projectId: ProjectId.make("project"),
          worktreePath: "/repo/app",
          lineage: { parentThreadId, relationshipToParent, rootThreadId: parent },
        } satisfies Partial<OrchestrationV2AppThread>),
        now,
      );
    let ordinal = 0;
    const edit = (
      threadId: ThreadId,
      fields: Partial<Extract<OrchestrationV2TurnItem, { type: "file_change" }>> & {
        readonly fileName: string;
      },
    ) => {
      ordinal += 1;
      const at = DateTime.add(now, { minutes: ordinal });
      return turnItemUpdatedEvent(
        `edit:${ordinal}`,
        makeTurnItem(threadId, TurnItemId.make(`edit:${ordinal}`), at, {
          type: "file_change",
          ordinal,
          ...fields,
        }),
      );
    };
    const scopeId = CheckpointScopeId.make("scope");
    yield* sink.write({
      events: [
        threadCreatedEvent(
          "thread:parent",
          makeThread(parent, now, {
            projectId: ProjectId.make("project"),
            worktreePath: "/repo/app",
          }),
          now,
        ),
        child(helper, parent, "subagent"),
        child(nested, helper, "subagent"),
        child(fork, parent, "fork"),
        runEvent(
          "run",
          "run.created",
          makeRun(parent, undone, now, { status: "rolled_back" }),
          now,
        ),
        runEvent("run:claude", "run.created", makeRun(nested, claudeRun, now), now),
        edit(parent, { fileName: "/repo/app/new.ts", operation: "create" }),
        edit(parent, { fileName: "/repo/app/new.ts", operation: "edit" }),
        edit(parent, { fileName: "/repo/app/undone.ts", runId: undone }),
        edit(parent, { fileName: "/repo/app/refused.ts", status: "failed" }),
        // Several files in one edit, named from the agent's folder.
        edit(helper, {
          fileName: "new.ts",
          changes: [
            { operation: "update", path: "new.ts" },
            { operation: "delete", path: "old.ts" },
          ],
        }),
        turnItemUpdatedEvent(
          "command",
          makeTurnItem(helper, TurnItemId.make("command"), DateTime.add(now, { hours: 1 }), {
            type: "command_execution",
            input: "cat > made.ts <<'EOF'\nx\nEOF\nsed -i 's/x/y/' new.ts; npm test > /tmp/run.log",
          }),
        ),
        // Claude's shell is still in the folder an earlier command went to.
        ...["cd src && ls", "echo x > kept.ts"].map((input, at) =>
          turnItemUpdatedEvent(
            `claude:${at}`,
            makeTurnItem(
              nested,
              TurnItemId.make(`claude:${at}`),
              DateTime.add(now, { hours: 2, minutes: at }),
              {
                type: "command_execution",
                runId: claudeRun,
                nativeItemRef: {
                  driver: ProviderDriverKind.make("claudeAgent"),
                  nativeId: `claude:${at}`,
                  strength: "strong",
                },
                input,
              },
            ),
          ),
        ),
        edit(nested, { fileName: "/repo/app/deep.ts" }),
        edit(fork, { fileName: "/repo/app/fork.ts" }),
        checkpointScopeCreatedEvent(
          "scope",
          makeCheckpointScope(parent, scopeId, now, { cwd: "/repo/app" }),
        ),
        checkpointCapturedEvent(
          "checkpoint",
          makeCheckpoint(parent, scopeId, 1, now, {
            files: [
              { path: "app/new.ts", kind: "modified", additions: 1, deletions: 0 },
              { path: "app/made.ts", kind: "modified", additions: 1, deletions: 0 },
              { path: "app/generated.ts", kind: "modified", additions: 1, deletions: 0 },
            ],
          }),
        ),
      ],
    });

    const query = yield* ThreadFileChangesQuery.ThreadFileChangesQuery;
    const result = yield* query.getThreadFileChanges({ threadId: parent });
    expect(
      result.agents.map((agent) => [
        agent.threadId,
        agent.depth,
        agent.files.map(({ path, operation, edits, byCommand }) => [
          path,
          operation,
          edits,
          byCommand,
        ]),
      ]),
    ).toEqual([
      [parent, 0, [["/repo/app/new.ts", "create", 2, undefined]]],
      [
        helper,
        1,
        [
          ["/repo/app/made.ts", undefined, 1, true],
          ["/repo/app/new.ts", "edit", 2, undefined],
          ["/repo/app/old.ts", "delete", 1, undefined],
        ],
      ],
      [
        nested,
        2,
        [
          ["/repo/app/deep.ts", undefined, 1, undefined],
          ["/repo/app/src/kept.ts", undefined, 1, true],
        ],
      ],
    ]);
    expect(result.folderFiles.map(({ path, duringThreadIds }) => [path, duringThreadIds])).toEqual([
      ["app/generated.ts", [parent]],
    ]);

    // Asked from a helper, the answer starts there.
    const below = yield* query.getThreadFileChanges({ threadId: helper });
    expect(below.agents.map((agent) => [agent.threadId, agent.depth])).toEqual([
      [helper, 0],
      [nested, 1],
    ]);
  }).pipe(
    Effect.provide(
      ThreadFileChangesQuery.layer.pipe(
        Layer.provideMerge(Layer.mergeAll(runtime, databaseLayer, NodeServices.layer)),
      ),
    ),
  ),
);
