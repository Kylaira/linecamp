import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it, vi } from "@effect/vitest";
import * as NetService from "@linecamp/shared/Net";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import type * as Command from "effect/cli/Command";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as TestConsole from "effect/testing/TestConsole";

import { makeCli, runCliWith } from "./binCli.ts";
import * as CoordinatorPolicy from "./auth/CoordinatorPolicy.ts";
import { McpRequestAuthorization } from "./mcp/McpRequestAuthorization.ts";
import { McpAdmissionDenied } from "./mcp/McpSessionRegistry.ts";
import * as Sqlite from "./persistence/Sqlite.ts";

const CliTestLayer = Layer.mergeAll(
  NodeServices.layer,
  NodeCrypto.layer,
  NetService.layer,
  FetchHttpClient.layer,
  CoordinatorPolicy.layer.pipe(
    Layer.provide(Sqlite.layerMemory),
    Layer.provide(NodeServices.layer),
  ),
  // Help must render without an admitted MCP request.
  Layer.succeed(McpRequestAuthorization, {
    assertCurrent: Effect.fail(new McpAdmissionDenied({})),
    awaitInvalidation: Effect.void,
  }),
);

it.effect("root help stubs describe each subcommand like the subcommand itself", () =>
  Effect.gen(function* () {
    const describe = (cli: Command.Command.Any) =>
      cli.subcommands
        .flatMap((group) => group.commands)
        .map(({ name, description, shortDescription }) => ({
          name,
          description,
          shortDescription,
        }));
    const stubs = describe(yield* makeCli({ args: [], cloudEnabled: true }));
    const loaded = describe(yield* makeCli({ cloudEnabled: true }));
    assert.deepStrictEqual(stubs, loaded);
  }),
);

it.effect("makeCli eagerly loads real subcommands for --wizard=true", () =>
  Effect.gen(function* () {
    const cli = yield* makeCli({ args: ["--wizard=true"] });
    const serviceSubcommand = cli.subcommands
      .flatMap((group) => group.commands)
      .find((command) => command.name === "service");
    assert.isDefined(serviceSubcommand);
    const nestedNames = serviceSubcommand.subcommands.flatMap((group) =>
      group.commands.map((command) => command.name),
    );
    assert.include(nestedNames, "status");
    assert.include(nestedNames, "install");
  }),
);

it.effect("runCliWith renders full subcommand help for `linecamp --help true service`", () =>
  Effect.gen(function* () {
    yield* runCliWith(["--help", "true", "service"], { version: "0.0.0" });
    const output = (yield* TestConsole.logLines).map(String).join("\n");

    assert.include(output, "linecamp service");
    assert.include(output, "install");
    assert.include(output, "status");
  }).pipe(Effect.provide(Layer.merge(CliTestLayer, Layer.fresh(TestConsole.layer)))),
);

it.effect("compile cache cleanup removes only this program's engine folders", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "compile-cache-" });
    vi.stubEnv("APPIMAGE", "/test/application.AppImage");
    vi.stubEnv("XDG_CACHE_HOME", root);
    const own = path.join(root, "linecamp", "compile-cache", "v26-cache");
    const other = path.join(root, "another-program", "compile-cache", "v26-cache");
    yield* fs.makeDirectory(own, { recursive: true });
    yield* fs.makeDirectory(other, { recursive: true });
    const { enableCliCompileCache } = yield* Effect.promise(() => import("./cliCompileCache.ts"));
    enableCliCompileCache();
    assert.isFalse(yield* fs.exists(own));
    assert.isTrue(yield* fs.exists(other));
  }).pipe(
    Effect.ensuring(Effect.sync(() => vi.unstubAllEnvs())),
    Effect.provide(NodeServices.layer),
  ),
);

it("version probes print the version without starting the CLI on any platform", async () => {
  const originalPlatform = Object.getOwnPropertyDescriptor(process, "platform")!;
  const originalArgv = process.argv;
  const output = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  vi.stubGlobal("__LINECAMP_DISTRIBUTION__", "linecamp");
  try {
    vi.resetModules();
    const { runCliCommand } = await import("./binMain.ts");
    for (const platform of ["darwin", "win32"]) {
      Object.defineProperty(process, "platform", { ...originalPlatform, value: platform });
      for (const flag of ["--version", "-v"]) {
        output.mockClear();
        process.argv = ["node", "bin.mjs", flag];
        await runCliCommand();
        assert.equal(output.mock.calls.length, 1);
        assert.match(String(output.mock.calls[0]?.[0]), /linecamp.*v/);
      }
    }
  } finally {
    process.argv = originalArgv;
    Object.defineProperty(process, "platform", originalPlatform);
    output.mockRestore();
    vi.unstubAllGlobals();
    vi.resetModules();
  }
});
