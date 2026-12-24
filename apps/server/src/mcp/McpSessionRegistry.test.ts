import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Layer from "effect/Layer";
import { expect, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@linecamp/contracts/baseSchemas";
import { ProviderInstanceId } from "@linecamp/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Scope from "effect/Scope";
import * as Exit from "effect/Exit";
import * as HttpServer from "effect/http/HttpServer";
import * as NetAddress from "effect/net/NetAddress";
import * as TestClock from "effect/testing/TestClock";

import * as CoordinatorPolicy from "../auth/CoordinatorPolicy.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as SqlClient from "effect/sql/SqlClient";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as McpSessionRegistry from "./McpSessionRegistry.ts";

const environmentId = EnvironmentId.make("environment-1");
const makeFakeHttpServer = (hostname: string, port = 43123) =>
  HttpServer.HttpServer.of({
    address: NetAddress.inetAddressFromIpStringUnsafe(hostname, port),
    serve: (() => Effect.void) as HttpServer.HttpServer["Service"]["serve"],
  });
const fakeHttpServer = makeFakeHttpServer("127.0.0.1");
const fakeEnvironment = ServerEnvironment.ServerEnvironment.of({
  getEnvironmentId: Effect.succeed(environmentId),
  getDescriptor: Effect.die("unused"),
});

// Without `now`, the registry reads the Effect Clock (TestClock in these tests).
const makeRegistry = (now: (() => number) | undefined, httpServer = fakeHttpServer) =>
  McpSessionRegistry.__testing
    .make({
      ...(now ? { now } : {}),
      livenessWindowMs: 100,
    })
    .pipe(
      Effect.provideService(HttpServer.HttpServer, httpServer),
      Effect.provideService(ServerEnvironment.ServerEnvironment, fakeEnvironment),
      Effect.provide(
        CoordinatorPolicy.layer.pipe(
          Layer.provide(Sqlite.layerMemory),
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    );

it.effect("stores only a token hash, resolves the bearer token, and revokes by thread", () =>
  Effect.gen(function* () {
    let timestamp = 1_000;
    const registry = yield* makeRegistry(() => timestamp);
    const threadId = ThreadId.make("thread-1");
    const issued = yield* registry.issue({
      threadId,
      providerInstanceId: ProviderInstanceId.make("codex"),
      capabilities: new Set(["preview"]),
    });
    expect(issued.config.endpoint).toBe("http://127.0.0.1:43123/mcp");
    const token = issued.config.authorizationHeader.replace(/^Bearer\s+/, "");
    expect(token.length).toBeGreaterThan(20);

    const resolved = yield* registry.resolve(token);
    expect(resolved?.thread.threadId).toBe(threadId);
    expect(resolved?.capabilities).toEqual(
      new Set(["preview", "orchestration", "worktree", "pull-requests", "issues"]),
    );

    yield* registry.revokeThread(threadId);
    expect(yield* registry.resolve(token)).toBeUndefined();

    timestamp += 2_000;
  }),
);

it.effect("always grants pull-requests and gates browser and device access independently", () =>
  Effect.gen(function* () {
    const registry = yield* makeRegistry(() => 1_000);
    const withPreview = yield* registry.issue({
      threadId: ThreadId.make("thread-preview"),
      providerInstanceId: ProviderInstanceId.make("codex"),
      capabilities: new Set(["preview"]),
    });
    const withoutPreview = yield* registry.issue({
      threadId: ThreadId.make("thread-no-preview"),
      providerInstanceId: ProviderInstanceId.make("codex"),
      capabilities: new Set(),
    });
    const withDevice = yield* registry.issue({
      threadId: ThreadId.make("thread-device"),
      providerInstanceId: ProviderInstanceId.make("codex"),
      capabilities: new Set(["device"]),
    });
    const capabilitiesOf = (issued: typeof withPreview) =>
      registry
        .resolve(issued.config.authorizationHeader.replace(/^Bearer\s+/, ""))
        .pipe(Effect.map((scope) => [...(scope?.capabilities ?? [])].sort()));

    expect(yield* capabilitiesOf(withPreview)).toEqual([
      "issues",
      "orchestration",
      "preview",
      "pull-requests",
      "worktree",
    ]);
    expect(yield* capabilitiesOf(withoutPreview)).toEqual([
      "issues",
      "orchestration",
      "pull-requests",
      "worktree",
    ]);
    expect(yield* capabilitiesOf(withDevice)).toEqual([
      "device",
      "issues",
      "orchestration",
      "pull-requests",
      "worktree",
    ]);
  }),
);

// regression: #3114 use bound host for MCP endpoint
it.effect("builds MCP endpoints from the bound server host", () =>
  Effect.gen(function* () {
    const cases = [
      ["100.64.0.40", "http://100.64.0.40:43123/mcp"],
      ["0.0.0.0", "http://127.0.0.1:43123/mcp"],
      ["::", "http://127.0.0.1:43123/mcp"],
      ["::1", "http://[::1]:43123/mcp"],
      ["127.0.0.1", "http://127.0.0.1:43123/mcp"],
    ] as const;

    for (const [hostname, expectedEndpoint] of cases) {
      const registry = yield* makeRegistry(() => 1_000, makeFakeHttpServer(hostname));
      const issued = yield* registry.issue({
        threadId: ThreadId.make(`thread-${hostname}`),
        providerInstanceId: ProviderInstanceId.make("codex"),
        capabilities: new Set(["preview"]),
      });
      expect(issued.config.endpoint).toBe(expectedEndpoint);
    }
  }),
);

it.effect("expires credentials once their session stops showing signs of life", () =>
  Effect.gen(function* () {
    let timestamp = 1_000;
    const registry = yield* makeRegistry(() => timestamp);
    const issued = yield* registry.issue({
      threadId: ThreadId.make("thread-2"),
      providerInstanceId: ProviderInstanceId.make("claude"),
      capabilities: new Set(["preview"]),
    });
    const token = issued.config.authorizationHeader.replace(/^Bearer\s+/, "");
    timestamp += 101;
    expect(yield* registry.resolve(token)).toBeUndefined();
    // Once a request found it expired, clocks moving back don't bring it back; a provider turn does.
    timestamp = 1_000;
    expect(yield* registry.resolve(token)).toBeUndefined();
    yield* registry.touch(ThreadId.make("thread-2"));
    expect((yield* registry.resolve(token))?.thread.threadId).toBe("thread-2");
  }),
);

it.effect("a backward wall clock step neither extends nor revives credentials", () =>
  Effect.gen(function* () {
    const registry = yield* makeRegistry(undefined);
    const issueToken = (threadId: string) =>
      registry
        .issue({
          threadId: ThreadId.make(threadId),
          providerInstanceId: ProviderInstanceId.make("codex"),
          capabilities: new Set(["preview"]),
        })
        .pipe(Effect.map((issued) => issued.config.authorizationHeader.replace(/^Bearer\s+/, "")));

    yield* TestClock.setTime(10_000);
    const extended = yield* issueToken("thread-extended");
    // setTime backwards moves wall time only; adjust moves both clocks.
    yield* TestClock.setTime(1_000);
    yield* TestClock.adjust(101);
    expect(yield* registry.resolve(extended)).toBeUndefined();

    const revived = yield* issueToken("thread-revived");
    yield* TestClock.adjust(101);
    expect(yield* registry.resolve(revived)).toBeUndefined();
    const active = yield* issueToken("thread-active");
    yield* TestClock.setTime(0);
    expect(yield* registry.resolve(revived)).toBeUndefined();
    expect((yield* registry.resolve(active))?.thread.threadId).toBe("thread-active");
  }),
);

it.effect("does not keep credentials of other threads alive", () =>
  Effect.gen(function* () {
    let timestamp = 1_000;
    const registry = yield* makeRegistry(() => timestamp);
    const issued = yield* registry.issue({
      threadId: ThreadId.make("thread-4"),
      providerInstanceId: ProviderInstanceId.make("codex"),
      capabilities: new Set(["preview"]),
    });
    const token = issued.config.authorizationHeader.replace(/^Bearer\s+/, "");

    timestamp += 99;
    yield* registry.touch(ThreadId.make("thread-unrelated"));
    timestamp += 2;

    expect(yield* registry.resolve(token)).toBeUndefined();
  }),
);

it.effect("only a trusted touch restores an expired token with its original scope", () =>
  Effect.gen(function* () {
    let timestamp = 1_000;
    const registry = yield* makeRegistry(() => timestamp);
    const threadId = ThreadId.make("thread-idle");
    const issued = yield* registry.issue({
      threadId,
      providerInstanceId: ProviderInstanceId.make("claude"),
      capabilities: new Set(["preview"]),
    });
    const token = issued.config.authorizationHeader.replace(/^Bearer\s+/, "");
    const scope = yield* registry.resolve(token);
    expect(scope).toBeDefined();

    timestamp += 101;
    expect(yield* registry.resolve(token)).toBeUndefined();
    const otherThreadId = ThreadId.make("thread-active");
    const other = yield* registry.issue({
      threadId: otherThreadId,
      providerInstanceId: ProviderInstanceId.make("codex"),
      capabilities: new Set(["device"]),
    });
    yield* registry.touch(otherThreadId);
    expect(
      (yield* registry.resolve(other.config.authorizationHeader.replace(/^Bearer\s+/, "")))?.thread
        .threadId,
    ).toBe(otherThreadId);
    expect(yield* registry.resolve("unknown-token")).toBeUndefined();
    expect(yield* registry.resolve(token)).toBeUndefined();

    yield* registry.touch(threadId);
    expect(yield* registry.resolve(token)).toEqual(scope);
    timestamp += 101;
    expect(yield* registry.resolve(token)).toBeUndefined();
  }),
);

it.effect.each(["provider-session", "thread", "all"] as const)(
  "never restores an expired token after %s revocation",
  (revocation) =>
    Effect.gen(function* () {
      let timestamp = 1_000;
      const registry = yield* makeRegistry(() => timestamp);
      const threadId = ThreadId.make("thread-revoked");
      const issued = yield* registry.issue({
        threadId,
        providerInstanceId: ProviderInstanceId.make("codex"),
        capabilities: new Set(["preview"]),
      });
      const token = issued.config.authorizationHeader.replace(/^Bearer\s+/, "");

      timestamp += 101;
      yield* {
        "provider-session": registry.revokeProviderSession(issued.config.providerSessionId),
        thread: registry.revokeThread(threadId),
        all: registry.revokeAll,
      }[revocation];
      yield* registry.touch(threadId);
      expect(yield* registry.resolve(token)).toBeUndefined();
    }),
);

it.effect(
  "never revives credentials across coordinator epochs, including mode-off credentials",
  () =>
    Effect.gen(function* () {
      const policy = yield* CoordinatorPolicy.CoordinatorPolicy;
      const sql = yield* SqlClient.SqlClient;
      const registry = yield* McpSessionRegistry.__testing.make({ now: () => 1_000 });
      const threadId = ThreadId.make("epoch-thread");
      const issue = registry.issue({
        threadId,
        providerInstanceId: ProviderInstanceId.make("codex"),
      });
      const off = yield* issue;
      const externalAdmission = yield* registry.admitExternal;
      const externalEnd = yield* externalAdmission.awaitInvalidation.pipe(Effect.forkChild);
      const token = (credential: typeof off) => credential.config.authorizationHeader.slice(7);
      expect(yield* registry.resolve(token(off))).toBeDefined();
      yield* sql`INSERT INTO coordinator_activation(singleton, proposed_epoch, requested_pid, blockers_json) VALUES (1, 'proposal', 1, '[]')`;
      yield* sql`UPDATE coordinator_policy SET revision = revision + 1`;
      yield* policy.reload;
      expect((yield* Effect.exit(issue))._tag).toBe("Failure");
      expect(yield* registry.resolve(token(off))).toBeUndefined();
      expect((yield* registry.admitExternal.pipe(Effect.result))._tag).toBe("Failure");
      yield* sql`DELETE FROM coordinator_activation`;
      yield* sql`UPDATE coordinator_policy SET enabled = 1, epoch = 'epoch-one', revision = 3`;
      yield* policy.reload;
      yield* Fiber.join(externalEnd);
      expect((yield* registry.admitExternal.pipe(Effect.result))._tag).toBe("Failure");
      expect(yield* registry.resolve(token(off))).toBeUndefined();
      const active = yield* issue;
      const original = yield* registry.resolve(token(active));
      yield* policy.reload;
      yield* registry.touch(threadId);
      expect(yield* registry.resolve(token(active))).toEqual(original);
      yield* sql`UPDATE coordinator_policy SET enabled = 0, revision = 4`;
      yield* policy.reload;
      expect(yield* registry.resolve(token(active))).toBeUndefined();
      expect(yield* registry.resolve(token(off))).toBeUndefined();
      yield* sql`UPDATE coordinator_policy SET enabled = 1, epoch = 'epoch-two', revision = 5`;
      yield* policy.reload;
      yield* registry.touch(threadId);
      expect(yield* registry.resolve(token(active))).toBeUndefined();
      expect(yield* registry.resolve(token(yield* issue))).toBeDefined();
      const persistedPolicy = yield* policy.status;
      const restarted = yield* McpSessionRegistry.__testing.make({ now: () => 1_000 });
      expect(yield* policy.status).toEqual(persistedPolicy);
      expect(yield* restarted.resolve(token(active))).toBeUndefined();
      const replacement = yield* restarted.issue({
        threadId,
        providerInstanceId: ProviderInstanceId.make("codex"),
      });
      expect((yield* restarted.resolve(token(replacement)))?.thread.threadId).toBe(threadId);
    }).pipe(
      Effect.provideService(HttpServer.HttpServer, fakeHttpServer),
      Effect.provideService(ServerEnvironment.ServerEnvironment, fakeEnvironment),
      Effect.provide(
        CoordinatorPolicy.layer.pipe(
          Layer.provideMerge(Sqlite.layerMemory),
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    ),
);

it.effect.each(["provider-session", "thread", "all"] as const)(
  "invalidates a retained admission on %s revocation",
  (kind) =>
    Effect.gen(function* () {
      const registry = yield* makeRegistry(undefined);
      const threadId = ThreadId.make("admission-thread");
      const issued = yield* registry.issue({
        threadId,
        providerInstanceId: ProviderInstanceId.make("codex"),
      });
      const token = issued.config.authorizationHeader.slice(7);
      const admission = yield* registry.admit(token);
      const waiting = yield* admission.awaitInvalidation.pipe(Effect.forkChild);
      if (kind === "provider-session")
        yield* registry.revokeProviderSession(issued.config.providerSessionId);
      else if (kind === "thread") yield* registry.revokeThread(threadId);
      else yield* registry.revokeAll;
      yield* Fiber.join(waiting);
      yield* registry.touch(threadId);
      expect((yield* admission.assertCurrent.pipe(Effect.result))._tag).toBe("Failure");
    }),
);

it.effect(
  "expiry watchers do not refresh tokens, and trusted touch never reopens an old admission",
  () =>
    Effect.gen(function* () {
      const registry = yield* makeRegistry(undefined);
      const threadId = ThreadId.make("expiry-admission");
      const issued = yield* registry.issue({
        threadId,
        providerInstanceId: ProviderInstanceId.make("codex"),
      });
      const token = issued.config.authorizationHeader.slice(7);
      const admission = yield* registry.admit(token);
      const waiting = yield* admission.awaitInvalidation.pipe(Effect.forkChild);
      yield* TestClock.adjust(80);
      yield* registry.touch(threadId);
      yield* TestClock.adjust(80);
      yield* admission.assertCurrent;
      yield* TestClock.adjust(21);
      yield* Fiber.join(waiting);
      yield* registry.touch(threadId);
      expect((yield* admission.assertCurrent.pipe(Effect.result))._tag).toBe("Failure");
      yield* (yield* registry.admit(token)).assertCurrent;
    }),
);

it.effect(
  "registry shutdown terminates admissions and a replacement cannot resolve their tokens",
  () =>
    Effect.gen(function* () {
      const scope = yield* Scope.make();
      const registry = yield* makeRegistry(undefined).pipe(
        Effect.provideService(Scope.Scope, scope),
      );
      const issued = yield* registry.issue({
        threadId: ThreadId.make("shutdown"),
        providerInstanceId: ProviderInstanceId.make("codex"),
      });
      const token = issued.config.authorizationHeader.slice(7);
      const admission = yield* registry.admit(token);
      const waiting = yield* admission.awaitInvalidation.pipe(Effect.forkChild);
      yield* Scope.close(scope, Exit.void);
      yield* Fiber.join(waiting);
      expect((yield* admission.assertCurrent.pipe(Effect.result))._tag).toBe("Failure");
      const replacement = yield* makeRegistry(undefined);
      expect(yield* replacement.resolve(token)).toBeUndefined();
    }),
);

it.effect("identity admissions do not refresh liveness and cannot survive renewal", () =>
  Effect.gen(function* () {
    let now = 1000;
    const registry = yield* makeRegistry(() => now);
    const issued = yield* registry.issue({
      threadId: ThreadId.make("upload"),
      providerInstanceId: ProviderInstanceId.make("codex"),
    });
    const id = issued.config.providerSessionId;
    const first = yield* registry.admitIdentity(id);
    now += 80;
    yield* registry.admitIdentity(id);
    now += 30;
    expect((yield* registry.admitIdentity(id).pipe(Effect.flip))._tag).toBe("McpAdmissionDenied");
    now -= 50;
    expect((yield* registry.admitIdentity(id).pipe(Effect.flip))._tag).toBe("McpAdmissionDenied");
    yield* registry.touch(ThreadId.make("upload"));
    const next = yield* registry.admitIdentity(id);
    expect(next.generation).toBeGreaterThan(first.generation);
    expect((yield* first.assertCurrent.pipe(Effect.flip))._tag).toBe("McpAdmissionDenied");
  }).pipe(Effect.scoped),
);
