import { mSource } from "gt-i18n";
import { describe, expect, it } from "vite-plus/test";
import { ProviderInstanceId } from "@linecamp/contracts/providerInstance";
import type { WorkflowRunDetail } from "@linecamp/contracts/workflow";
import {
  newVerifiedTaskDraft,
  parseVerifiedTaskDraft,
  assignmentProgress,
} from "./verifiedTasks.ts";

const model = {
  instanceId: ProviderInstanceId.make("replay"),
  model: "replay",
  options: [{ id: "reasoning", value: "high" }],
};
const draft = {
  ...newVerifiedTaskDraft(),
  outcome: "Build artifact",
  criteria: "\n Valid result \n\n",
  command: "check",
  artifacts: "answer.txt",
  args: '["--name", "two words", ""]',
};
const parse = (patch = {}) =>
  parseVerifiedTaskDraft({ ...draft, ...patch }, "project", model, "approval-required");
describe("verified task drafts", () => {
  it("keeps model options and argument boundaries while removing empty criterion lines", () => {
    const input = parse();
    expect(input.model).toEqual(model);
    expect(input.acceptanceCriteria).toEqual(["Valid result"]);
    expect(input.verifier.args).toEqual(["--name", "two words", ""]);
    expect(input.recoveryBudget).toBe(2);
    expect(input.agentTimeoutMs).toBe(1800000);
  });
  it.each([
    { criteria: " \n " },
    { budget: "" },
    { recoveryBudget: "" },
    { recoveryBudget: "4" },
    { agentTimeout: "1801" },
    { budget: "4" },
    { budget: "1.5" },
    { args: "check --flag" },
    { args: "[1]" },
    { timeout: "601" },
    { timeout: "0.5" },
  ])("rejects invalid input %j", (patch) => {
    expect(() => parse(patch)).toThrow();
  });
});

it("does not mistake a previous passed check for final verified completion or a cancelled check for ongoing work", () => {
  const receipt = {
    taskId: "run",
    ordinal: 0,
    startedAt: "now",
    finishedAt: "now",
    configIdentity: "config",
    artifactIdentity: "artifact",
    exitCode: 0,
    verdict: "passed" as const,
    evidence: "Checks passed",
  };
  const detail: WorkflowRunDetail = {
    run: {
      runId: "run",
      workflow: "task",
      version: 1,
      title: "Task",
      status: "cancelled",
      detail: "Cancelled by owner",
      result: null,
      pauses: 0,
      retired: false,
      resumesAt: null,
      parentRunId: null,
      parentStep: null,
      startedAt: "now",
      updatedAt: "now",
      endedAt: "now",
    },
    steps: [
      {
        name: "verify/0",
        kind: "step",
        status: "running",
        attempts: 1,
        detail: null,
        threadId: null,
        environmentId: null,
        result: receipt,
        said: null,
        startedAt: "now",
        endedAt: null,
      },
    ],
    references: [],
  };
  const resolve = mSource;
  expect(assignmentProgress(detail, resolve).label).not.toBe("Checking results");
  expect(
    assignmentProgress(
      { ...detail, run: { ...detail.run, status: "paused", resumesAt: "later" } },
      resolve,
    ).label,
  ).toBe("Recovering");
  expect(assignmentProgress(detail, resolve).blocker).toBe("Cancelled by owner");
  const remote = {
    environmentId: "worker",
    runId: "remote-run",
    threadId: "remote-thread",
    waitingForApproval: true,
    activeStep: "implement",
  };
  const remoteDetail = {
    ...detail,
    steps: [{ ...detail.steps[0]!, name: "remote-assignment/observe/0", result: remote }],
  };
  expect(
    assignmentProgress(
      { ...remoteDetail, run: { ...detail.run, status: "waiting", endedAt: null } },
      resolve,
    ),
  ).toMatchObject({ label: "Waiting for approval", remote });
  expect(assignmentProgress(remoteDetail, resolve).label).not.toBe("Waiting for approval");
  expect(
    assignmentProgress({ ...detail, run: { ...detail.run, status: "completed" } }, resolve).label,
  ).not.toBe("Verified complete");
  expect(
    assignmentProgress(
      { ...detail, run: { ...detail.run, status: "completed", result: receipt } },
      resolve,
    ).label,
  ).toBe("Verified complete");
});
