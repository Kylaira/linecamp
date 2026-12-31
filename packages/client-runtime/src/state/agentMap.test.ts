import { EnvironmentId, RunId, ThreadId } from "@linecamp/contracts/baseSchemas";
import { ProviderInstanceId } from "@linecamp/contracts/providerInstance";
import { describe, expect, it } from "vite-plus/test";

import { buildAgentMap, layoutAgentMap, type AgentMapNode } from "./agentMap.ts";
import { groupFilesByFolder } from "./agentMapFiles.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import { previewThreads } from "../threadRowPreviewThreads.ts";

const environmentId = EnvironmentId.make("env");
const sample = previewThreads({
  environmentId,
  providerInstanceId: ProviderInstanceId.make("codex"),
  now: Date.parse("2026-06-20T12:00:00.000Z"),
  random: null,
})[0]!.thread;

let created = 0;
function thread(
  id: string,
  patch: Partial<EnvironmentThreadShell> & { readonly parent?: string } = {},
): EnvironmentThreadShell {
  const { parent, ...rest } = patch;
  return {
    ...sample,
    id: ThreadId.make(id),
    createdAt: `2026-06-20T10:00:00.${String((created += 1)).padStart(3, "0")}Z`,
    archivedAt: null,
    deletedAt: null,
    settledOverride: null,
    settledAt: null,
    lineage: {
      parentThreadId: parent ? ThreadId.make(parent) : null,
      relationshipToParent: parent ? "subagent" : null,
      rootThreadId: ThreadId.make(parent ?? id),
    },
    delegatedFrom: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    hasActionableProposedPlan: false,
    pendingSubagentRequest: null,
    pendingGuestMessageCount: 0,
    pendingBackgroundTasks: [],
    runtime: null,
    latestRun: null,
    remoteWorking: false,
    lastVisitedAt: "2026-06-20T09:00:00.000Z",
    source: { ...sample.source, pendingRuntimeRequest: null },
    ...rest,
  };
}

const running: Pick<EnvironmentThreadShell, "runtime"> = {
  runtime: {
    status: "running",
    activeRunId: RunId.make("run"),
    providerInstanceId: ProviderInstanceId.make("codex"),
    providerName: null,
    lastError: null,
    updatedAt: "2026-06-20T11:00:00.000Z",
  },
};
const done: Pick<EnvironmentThreadShell, "latestRun"> = {
  latestRun: {
    runId: RunId.make("run"),
    status: "completed",
    requestedAt: "2026-06-20T10:00:00.000Z",
    startedAt: "2026-06-20T10:00:00.000Z",
    completedAt: "2026-06-20T11:00:00.000Z",
    assistantMessageId: null,
  },
};

const titles = (nodes: ReadonlyArray<AgentMapNode>): unknown =>
  nodes.map((node) => [node.thread.id, node.tone, titles(node.children)]);

describe("buildAgentMap", () => {
  it("groups threads under the thread that started them and hides idle families", () => {
    const threads = [
      thread("lead"),
      thread("worker", { parent: "lead", ...running }),
      thread("asking", { parent: "lead", hasPendingApprovals: true }),
      thread("resting", { parent: "lead" }),
      thread("resting-under-worker", { parent: "worker" }),
      thread("finished", { parent: "worker", ...done }),
      thread("quiet-root"),
      thread("cleared", { settledOverride: "settled" }),
      thread("orphan", { parent: "not-loaded", ...running }),
      thread("archived", { archivedAt: "2026-06-20T11:00:00.000Z", ...running }),
    ];

    const map = buildAgentMap(threads, { showIdle: false });
    expect(titles(map.roots)).toEqual([
      [
        "lead",
        "idle",
        [
          [
            "worker",
            "working",
            [
              ["resting-under-worker", "idle", []],
              ["finished", "review", []],
            ],
          ],
          ["asking", "attention", []],
        ],
      ],
      ["orphan", "working", []],
    ]);
    expect(map.counts).toEqual({ attention: 1, review: 1, working: 2 });
    expect(map.hiddenIdleCount).toBe(1);
    expect(map.roots[0]!.children[0]!.children[1]!.canMarkSeen).toBe(true);

    const withIdle = buildAgentMap(threads, { showIdle: true });
    expect(withIdle.roots.map((node) => node.thread.id)).toEqual(["lead", "orphan", "quiet-root"]);
    expect(withIdle.counts).toEqual(map.counts);
  });

  it("puts a settled thread's finished run away instead of asking for a review", () => {
    const map = buildAgentMap(
      [
        thread("lead", running),
        thread("put-away", { parent: "lead", settledOverride: "settled", ...done }),
        thread("settled-root", { settledOverride: "settled", ...done }),
      ],
      { showIdle: true },
    );
    expect(map.roots.map((node) => node.thread.id)).toEqual(["lead"]);
    expect(map.roots[0]!.children[0]).toMatchObject({ status: "done", canMarkSeen: false });
    expect(map.counts.review).toBe(0);
  });

  it("keeps threads whose stored lineage loops", () => {
    const map = buildAgentMap(
      [thread("a", { parent: "b", ...running }), thread("b", { parent: "a", ...running })],
      { showIdle: false },
    );
    expect(map.counts.working).toBe(2);
  });
});

describe("layoutAgentMap", () => {
  const { roots } = buildAgentMap(
    [
      thread("lead", running),
      thread("one", { parent: "lead", ...running }),
      thread("three", { parent: "lead", ...running }),
    ],
    { showIdle: false },
  );
  const options = {
    width: 300,
    nodeWidth: 100,
    nodeHeight: 40,
    columnGap: 50,
    rowGap: 10,
    familyGap: 20,
    indent: 20,
  };

  it("centers a parent on its children in columns", () => {
    const layout = layoutAgentMap(roots, { ...options, mode: "columns" });
    const box = (id: string) => layout.boxes.find((entry) => entry.node.thread.id === id)!;
    expect([box("one").y, box("three").y, box("lead").y]).toEqual([0, 50, 25]);
    expect(box("one").x).toBe(150);
    expect([layout.width, layout.height]).toEqual([250, 90]);
    expect(layout.edges).toHaveLength(2);
    const short = layoutAgentMap(roots, { ...options, mode: "columns", centerOnChildren: 1 });
    expect(short.boxes.find((entry) => entry.node.thread.id === "lead")!.y).toBe(0);
  });

  it("puts roots without children side by side within the wrap width", () => {
    const map = buildAgentMap(
      [
        thread("solo-1", running),
        thread("solo-2", running),
        thread("solo-3", running),
        thread("lead", running),
        thread("helper", { parent: "lead", ...running }),
      ],
      { showIdle: false },
    );
    const layout = layoutAgentMap(map.roots, { ...options, mode: "columns", wrapWidth: 250 });
    expect(layout.boxes.map((box) => [box.node.thread.id, box.x, box.y])).toEqual([
      ["helper", 150, 0],
      ["lead", 0, 0],
      ["solo-3", 0, 70],
      ["solo-2", 150, 70],
      ["solo-1", 0, 140],
    ]);
    expect([layout.width, layout.height]).toEqual([250, 180]);
  });

  it("indents children in an outline that fits the given width", () => {
    const layout = layoutAgentMap(roots, { ...options, mode: "outline" });
    expect(layout.boxes.map((box) => [box.x, box.y, box.width])).toEqual([
      [0, 0, 300],
      [20, 50, 280],
      [20, 100, 280],
    ]);
    expect([layout.width, layout.height]).toEqual([300, 140]);
  });
});

describe("groupFilesByFolder", () => {
  const group = (...paths: string[]) =>
    groupFilesByFolder(
      paths.map((path) => ({ path, edits: 1, changedAt: "2026-06-20T10:00:00.000Z" })),
      "/repo",
    ).map(({ folder, files }) => [folder, files.map(({ name }) => name)]);

  it("keeps every file once, under its folder", () => {
    expect(group("/repo/a.md", "/repo/src/b.ts", "/repo/src/ui/c.ts", "/etc/hosts")).toEqual([
      ["", ["a.md"]],
      ["/etc", ["hosts"]],
      ["src", ["b.ts"]],
      ["src/ui", ["c.ts"]],
    ]);
  });

  it("names folders less deep when there are many", () => {
    const paths = Array.from({ length: 13 }, (_, index) => `/repo/games/part${index}/x.ts`);
    expect(group(...paths)).toEqual([
      ["games", Array.from({ length: 13 }, (_, index) => `part${index}/x.ts`)],
    ]);
  });
});
