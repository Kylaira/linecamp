import { describe, expect, it } from "vite-plus/test";
import type { EnvironmentProject } from "@linecamp/client-runtime/state/models";
import type { EnvironmentConnectionPhase } from "@linecamp/client-runtime/connection";
import { EnvironmentId } from "@linecamp/contracts/baseSchemas";
import { pullRequestFallbackEnvironment } from "./pullRequestEnvironmentFallback";

const project = (environmentId: string, id: string, canonicalKey: string) =>
  ({
    environmentId,
    id,
    repositoryIdentity: { canonicalKey },
  }) as unknown as EnvironmentProject;

const projects = [
  project("laptop", "linecamp", "github.com/kylaira/linecamp"),
  project("desktop", "other", "github.com/kylaira/other"),
  project("server", "lc-copy", "github.com/kylaira/linecamp"),
];
const target = {
  environmentId: "laptop",
  projectId: "linecamp",
  repository: "kylaira/linecamp",
  host: "github.com",
};
const environment = (
  environmentId: string,
  connectionState: EnvironmentConnectionPhase = "connected",
  isEnabled = true,
) => ({ environmentId: EnvironmentId.make(environmentId), connectionState, isEnabled });

describe("pullRequestFallbackEnvironment", () => {
  it("moves to a connected copy of the repository when the original is down", () => {
    expect(
      pullRequestFallbackEnvironment(target, projects, [
        environment("desktop"),
        environment("server"),
      ]),
    ).toEqual({ environmentId: "server", projectId: "lc-copy" });
  });

  it("stays put while the original is connected or nothing else holds the repository", () => {
    expect(
      pullRequestFallbackEnvironment(target, projects, [
        environment("laptop"),
        environment("server"),
      ]),
    ).toBe(null);
    expect(pullRequestFallbackEnvironment(target, projects, [environment("desktop")])).toBe(null);
  });
});
