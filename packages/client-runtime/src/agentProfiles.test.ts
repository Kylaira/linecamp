import { describe, expect, it } from "@effect/vitest";
import type { AgentProfile } from "@linecamp/contracts/agentProfile";
import { EnvironmentId } from "@linecamp/contracts/baseSchemas";
import type { OrchestratorMcpCapabilitiesResult } from "@linecamp/contracts/orchestratorMcp";
import { ProviderDriverKind, ProviderInstanceId } from "@linecamp/contracts/providerInstance";
import {
  agentProfileDraft,
  agentProfileEditorState,
  mergeRemoteAgentModels,
  parseAgentProfileDraft,
  selectAgentModelOption,
  agentModelKey,
} from "./agentProfiles.ts";
const host = EnvironmentId.make("host");
const model = {
  instanceId: ProviderInstanceId.make("provider"),
  model: "model",
  options: [{ id: "effort", value: "high" }],
};
describe("agent profile drafts", () => {
  it("retains exact host and model options in the accepted profile", () => {
    const value = parseAgentProfileDraft("stable", {
      ...agentProfileDraft(host),
      name: "  Research  ",
      model,
      concurrency: "2",
    });
    expect(value).toMatchObject({
      id: "stable",
      name: "Research",
      environmentId: host,
      modelSelection: model,
      concurrency: 2,
      runtimeModeCeiling: "approval-required",
    });
  });
  it.each(["", "1.5", "0", "33", "-1", "1e1"])("rejects invalid concurrency %s", (concurrency) => {
    expect(() =>
      parseAgentProfileDraft("stable", {
        ...agentProfileDraft(host),
        name: "Agent",
        model,
        concurrency,
      }),
    ).toThrow();
  });
  it("replaces one option without discarding others and supports provider defaults", () => {
    const next = selectAgentModelOption(model, "enabled", false);
    expect(next.options).toEqual([
      { id: "effort", value: "high" },
      { id: "enabled", value: false },
    ]);
    expect(selectAgentModelOption(next, "effort", undefined).options).toEqual([
      { id: "enabled", value: false },
    ]);
    expect(model.options).toEqual([{ id: "effort", value: "high" }]);
  });
  it("distinguishes the same model across provider instances", () => {
    expect(agentModelKey(model)).not.toBe(
      agentModelKey({ ...model, instanceId: ProviderInstanceId.make("other") }),
    );
  });
});

it("reload replaces the accepted revision and all draft fields together without mutating unsaved work", () => {
  const old: AgentProfile = {
    id: "agent",
    name: "Researcher",
    purpose: "Original",
    environmentId: host,
    modelSelection: model,
    runtimeModeCeiling: "approval-required",
    concurrency: 1,
    revision: 1,
    archivedAt: null,
    createdAt: "2026-12-22T00:00:00Z",
    updatedAt: "2026-12-22T00:00:00Z",
  };
  const initial = agentProfileEditorState(host, old);
  const editing = { ...initial, draft: { ...initial.draft, name: "Unsaved name" } };
  const latest = {
    ...old,
    revision: 2,
    purpose: "Updated from another device",
    concurrency: 3,
    modelSelection: { ...model, options: [{ id: "effort", value: "low" }] },
  };
  const reloaded = agentProfileEditorState(host, latest, editing.generation + 1);
  expect(editing.draft.name).toBe("Unsaved name");
  expect(editing.accepted?.revision).toBe(1);
  expect(reloaded.accepted?.revision).toBe(2);
  expect(reloaded.draft).toMatchObject({
    name: "Researcher",
    purpose: latest.purpose,
    concurrency: "3",
    model: latest.modelSelection,
  });
  expect(reloaded.generation).toBe(1);
  expect(parseAgentProfileDraft(old.id, reloaded.draft)).toMatchObject({
    purpose: latest.purpose,
    concurrency: 3,
    modelSelection: latest.modelSelection,
  });
});

it("retains omitted-model guidance and hydrates only the exact selected provider/model options", () => {
  const provider: OrchestratorMcpCapabilitiesResult["providers"][number] = {
    providerInstanceId: model.instanceId,
    driverKind: ProviderDriverKind.make("test"),
    displayName: "Test",
    models: [{ id: "shortlist" }],
    canRunChildTask: true,
    canRunCrossProviderChildTask: true,
    constraints: [],
    omittedModels: 12,
  };
  const catalog = { providers: [provider] };
  const hydrated = {
    providers: [
      {
        ...provider,
        models: [{ id: model.model, options: [{ id: "effort", values: ["low", "high"] }] }],
      },
      {
        ...provider,
        providerInstanceId: ProviderInstanceId.make("foreign"),
        models: [{ id: model.model }],
      },
    ],
  };
  const result = mergeRemoteAgentModels(catalog, model, hydrated);
  expect(result.omittedModels).toBe(12);
  expect(result.choices.map((choice) => choice.selection.model)).toEqual([
    "shortlist",
    model.model,
  ]);
  expect(result.choices[1]?.selection.instanceId).toBe(model.instanceId);
  expect(result.choices[1]?.options[0]?.values.map((option) => option.value)).toEqual([
    "low",
    "high",
  ]);
  expect(mergeRemoteAgentModels(hydrated, model, hydrated).choices).toHaveLength(2);
});
