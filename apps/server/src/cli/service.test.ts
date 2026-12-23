import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as HostProcess from "@linecamp/shared/HostProcess";
import * as NetService from "@linecamp/shared/Net";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as TestConsole from "effect/testing/TestConsole";
import { Command } from "effect/cli";

import packageJson from "../../package.json" with { type: "json" };
import * as BootService from "../cloud/bootService.ts";
import * as ServerConfig from "../config.ts";
import { resolveHostCliCommand } from "./invocation.ts";
import { installLocalArtifact, serviceCommand } from "./service.ts";

const status = {
  supported: true,
  installed: true,
  current: true,
  unitPath: "/home/me/.config/systemd/user/linecamp.service",
  logPath: "/home/me/.linecamp/userdata/logs/boot-service.log",
} as const;

const newerServiceStatus = { ...status, current: false, installedVersion: "999.0.0" };

function makeTestService(
  serviceStatus: BootService.BootServiceStatus,
  restartOutcome: "restarted" | "queued" | "skipped" = "restarted",
  upgradeOutcome: "committed" | "pending" | "committed-readiness-unconfirmed" = "committed",
) {
  const installOptions: Array<Parameters<BootService.BootService["Service"]["install"]>[0]> = [];
  const upgradeOptions: Array<Parameters<BootService.BootService["Service"]["upgradeLocal"]>[0]> =
    [];
  const restarts: Array<true> = [];
  const uninstalls: Array<true> = [];
  const service = BootService.BootService.of({
    upgradeLocal: (options) =>
      Effect.sync(() => {
        upgradeOptions.push(options);
        return {
          transactionId: "local-transaction",
          oldVersion: "1.0.0",
          targetVersion: "1.1.0",
          outcome: upgradeOutcome,
        };
      }),
    status: Effect.succeed(serviceStatus),
    withStopped: (operation) => operation,
    restart: Effect.sync(() => {
      restarts.push(true);
      return serviceStatus.installed ? restartOutcome : "skipped";
    }),
    install: (options) =>
      Effect.sync(() => {
        installOptions.push(options);
        return {
          program: ["/test/linecamp/runtime/versions/1.0.0/linecamp", "__service-launcher"],
          baseDir: "/test/linecamp",
          unitPath: serviceStatus.unitPath,
          logPath: serviceStatus.logPath,
        };
      }),
    uninstall: Effect.sync(() => {
      uninstalls.push(true);
      return serviceStatus.installed;
    }),
  });
  return { service, installOptions, upgradeOptions, restarts, uninstalls };
}

const layerTest = Layer.mergeAll(NodeServices.layer, NetService.layer, FetchHttpClient.layer);

it.layer(layerTest)("service commands", (it) => {
  it.effect.each([true, false])("local upgrade requires --yes (%s)", (yes) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "lc-service-upgrade-cli-" });
      const { service, installOptions, upgradeOptions } = makeTestService(status);
      const result = yield* Command.runWith(serviceCommand, { version: packageJson.version })([
        "upgrade",
        "--base-dir",
        baseDir,
        "--local-archive",
        "/build.tar.gz",
        "--sha256",
        "a".repeat(64),
        "--source-revision",
        "b".repeat(40),
        ...(yes ? ["--yes"] : []),
      ]).pipe(
        Effect.provideService(BootService.BootService, service),
        Effect.provideService(HostProcess.Environment, {}),
        Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} }))),
        Effect.exit,
      );
      expect(result._tag).toBe(yes ? "Success" : "Failure");
      expect(installOptions).toEqual([]);
      expect(upgradeOptions).toHaveLength(yes ? 1 : 0);
      if (yes)
        expect(upgradeOptions[0]?.localArtifact).toEqual({
          archivePath: "/build.tar.gz",
          sha256: "a".repeat(64),
          sourceRevision: "b".repeat(40),
        });
    }),
  );

  it.effect.each(["pending", "committed-readiness-unconfirmed"] as const)(
    "upgrade fails the CLI when %s",
    (outcome) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "lc-service-upgrade-cli-" });
        const { service } = makeTestService(status, "restarted", outcome);
        const error = yield* Command.runWith(serviceCommand, { version: packageJson.version })([
          "upgrade",
          "--base-dir",
          baseDir,
          "--local-archive",
          "/build.tar.gz",
          "--sha256",
          "a".repeat(64),
          "--source-revision",
          "b".repeat(40),
          "--yes",
        ]).pipe(
          Effect.provideService(BootService.BootService, service),
          Effect.provideService(HostProcess.Environment, {}),
          Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} }))),
          Effect.flip,
        );
        expect(error).toMatchObject({ _tag: "BootServiceCommandError" });
        expect(error.message).toContain(
          outcome === "pending"
            ? "transaction remains pending"
            : "committed, but application readiness is unconfirmed",
        );
        expect(error.message).not.toContain("backups retained");
      }),
  );

  it.effect.each(
    (["install", "update"] as const).flatMap((command) => [
      {
        command,
        label: "a downgrade",
        status: newerServiceStatus,
        error: {
          _tag: "BootServiceDowngradeRefusedError",
          installedVersion: "999.0.0",
          targetVersion: packageJson.version,
        },
      },
      // This home's newer state must not ask for --allow-downgrade first.
      {
        command,
        label: "another home's service",
        status: { ...newerServiceStatus, otherBaseDir: "/srv/linecamp" },
        error: { _tag: "BootServiceOtherBaseDirError", installedBaseDir: "/srv/linecamp" },
      },
    ]),
  )(
    "$command refuses $label before changing the service",
    ({ command, status: serviceStatus, error: expected }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "lc-service-cli-test-" });
        const { service, installOptions } = makeTestService(serviceStatus);

        const error = yield* Command.runWith(serviceCommand, { version: packageJson.version })([
          command,
          "--base-dir",
          baseDir,
        ]).pipe(
          Effect.provideService(BootService.BootService, service),
          Effect.provideService(HostProcess.Environment, {}),
          Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} }))),
          Effect.flip,
        );

        expect(error).toMatchObject(expected);
        expect(installOptions).toEqual([]);
      }),
  );

  it.effect.each([
    { label: "a new service", installed: false, env: "", expected: "LINECAMP_LAN=false\n" },
    // Services installed before LINECAMP_LAN existed keep listening on the local network.
    { label: "an older service", installed: true, env: "", expected: "" },
    {
      label: "a set host",
      installed: false,
      env: "LINECAMP_HOST=::\n",
      expected: "LINECAMP_HOST=::\n",
    },
  ])("install keeps $label off the local network only when it is new", (input) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "lc-service-cli-test-" });
      yield* fs.writeFileString(`${baseDir}/service.env`, input.env);
      const { service } = makeTestService({
        ...status,
        installed: input.installed,
        current: false,
      });

      const [lines, up] = yield* Command.runWith(serviceCommand, { version: packageJson.version })([
        "install",
        "--base-dir",
        baseDir,
      ]).pipe(
        Effect.andThen(
          Effect.all([TestConsole.logLines, resolveHostCliCommand("up", ["--base-dir", baseDir])]),
        ),
        Effect.provideService(BootService.BootService, service),
        Effect.provideService(HostProcess.Environment, {}),
        Effect.provide(
          Layer.mergeAll(
            ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} })),
            Layer.fresh(TestConsole.layer),
          ),
        ),
      );
      expect(yield* fs.readFileString(`${baseDir}/service.env`)).toBe(input.expected);
      expect(lines.map(String).filter((line) => line.includes("other devices"))).toEqual(
        input.installed ? [] : [`Run \`${up.command}\` to choose how your other devices reach it.`],
      );
    }),
  );

  it.effect.each([
    { label: "a new service", installed: false, env: "", expected: "LINECAMP_LAN=false\n" },
    {
      label: "a reinstall that had network access",
      installed: false,
      env: "LINECAMP_LAN=true\n",
      expected: "LINECAMP_LAN=true\n",
    },
    {
      label: "a set host",
      installed: false,
      env: "LINECAMP_HOST=::\n",
      expected: "LINECAMP_HOST=::\n",
    },
    { label: "a service that is already there", installed: true, env: "", expected: "" },
  ])("installing an archive sets network access before starting $label", (input) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "lc-service-local-test-" });
      const envPath = `${baseDir}/service.env`;
      yield* fs.writeFileString(envPath, input.env);
      const envAtInstall: Array<string> = [];
      const paths = { unitPath: "/unit", logPath: "/log" };
      const service = BootService.BootService.of({
        upgradeLocal: () => Effect.die("unexpected upgrade"),
        status: Effect.succeed({
          supported: true,
          installed: input.installed,
          current: false,
          ...paths,
        }),
        withStopped: (operation) => operation,
        restart: Effect.succeed("skipped"),
        install: () =>
          fs.readFileString(envPath).pipe(
            Effect.orDie,
            Effect.map((contents) => {
              envAtInstall.push(contents);
              return { program: ["/linecamp"], baseDir, ...paths };
            }),
          ),
        uninstall: Effect.succeed(false),
      });

      yield* installLocalArtifact({
        archivePath: "/build.tar.gz",
        sha256: "a".repeat(64),
        sourceRevision: "b".repeat(40),
      }).pipe(
        Effect.provideService(BootService.BootService, service),
        Effect.provide(ServerConfig.layerTest(baseDir, baseDir)),
      );

      expect(envAtInstall).toEqual([input.expected]);
    }),
  );

  it.effect.each([
    { label: "this home's service", otherHome: false, unreadable: false, removed: [true] },
    { label: "another home's service", otherHome: true, unreadable: false, removed: [] },
  ])("uninstall removes only $label", (input) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "lc-service-cli-test-" });
      const { service, uninstalls } = makeTestService({
        ...status,
        installedBaseDir: input.otherHome ? "/home/me/.linecamp" : baseDir,
        ...(input.otherHome ? { otherBaseDir: "/home/me/.linecamp" } : {}),
      });
      const bootService = input.unreadable
        ? {
            ...service,
            status: Effect.fail(new BootService.BootServiceInstallError({ cause: "EACCES" })),
          }
        : service;

      const output = yield* Command.runWith(serviceCommand, { version: packageJson.version })([
        "uninstall",
        "--base-dir",
        baseDir,
      ]).pipe(
        Effect.andThen(TestConsole.logLines),
        Effect.map((lines) => lines.join("\n")),
        Effect.provideService(BootService.BootService, bootService),
        Effect.provideService(HostProcess.Environment, {}),
        Effect.provide(
          Layer.mergeAll(
            ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} })),
            Layer.fresh(TestConsole.layer),
          ),
        ),
      );
      expect(uninstalls).toEqual(input.removed);
      expect(output).toContain(input.otherHome ? "--base-dir '/home/me/.linecamp'" : "Removed");
    }),
  );
});
