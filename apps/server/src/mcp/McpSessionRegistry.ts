import { ThreadId } from "@linecamp/contracts/baseSchemas";
import { ProviderInstanceId } from "@linecamp/contracts/providerInstance";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as SynchronizedRef from "effect/SynchronizedRef";
import * as HttpServer from "effect/http/HttpServer";
import * as NetAddress from "effect/net/NetAddress";

import * as CoordinatorPolicy from "../auth/CoordinatorPolicy.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";
import * as McpProviderSession from "@linecamp/provider-core/server/mcpSession";
import { routineSpan } from "@linecamp/shared/observability";

export interface McpCredentialRequest {
  readonly threadId: ThreadId;
  readonly providerInstanceId: ProviderInstanceId;
  /** False omits the preview capability wherever the token is honored. Defaults to full access. */
  readonly browserToolsAvailable?: boolean;
  readonly capabilities?: ReadonlySet<McpInvocationContext.McpCapability>;
  readonly subagent?: boolean;
  /** Revoke the thread's other credentials in the same step, and only if this one is issued. */
  readonly replaceThread?: boolean;
}

export interface McpIssuedCredential {
  readonly config: McpProviderSession.McpProviderSessionConfig;
}

export class McpAdmissionDenied extends Schema.TaggedError<McpAdmissionDenied>()(
  "McpAdmissionDenied",
  { cause: Schema.optional(Schema.Defect()) },
) {}

export interface McpAdmissionLifetime {
  readonly assertCurrent: Effect.Effect<void, McpAdmissionDenied>;
  readonly awaitInvalidation: Effect.Effect<void>;
}

export interface McpProviderAdmission extends McpAdmissionLifetime {
  readonly scope: McpInvocationContext.McpThreadInvocationScope;
}

export interface McpSessionRegistryShape {
  readonly issue: (request: McpCredentialRequest) => Effect.Effect<McpIssuedCredential>;
  readonly resolve: (
    rawToken: string,
  ) => Effect.Effect<McpInvocationContext.McpThreadInvocationScope | undefined>;
  readonly admit: (rawToken: string) => Effect.Effect<McpProviderAdmission, McpAdmissionDenied>;
  readonly admitIdentity: (
    providerSessionId: string,
  ) => Effect.Effect<McpProviderAdmission & { readonly generation: number }, McpAdmissionDenied>;
  readonly admitExternal: Effect.Effect<McpAdmissionLifetime, McpAdmissionDenied>;
  readonly touch: (threadId: ThreadId) => Effect.Effect<void>;
  readonly revokeProviderSession: (providerSessionId: string) => Effect.Effect<void>;
  readonly revokeThread: (threadId: ThreadId) => Effect.Effect<void>;
  readonly revokeAll: Effect.Effect<void>;
}

export class McpSessionRegistry extends Context.Service<
  McpSessionRegistry,
  McpSessionRegistryShape
>()("linecamp/mcp/McpSessionRegistry") {}

interface AliveMark {
  readonly wallMs: number;
  readonly monotonicMs: number;
}

interface CredentialRecord {
  readonly policyEpoch: string;
  readonly policyRevision: number;
  readonly tokenHash: string;
  readonly scope: McpInvocationContext.McpThreadInvocationScope;
  readonly lastAlive: AliveMark;
  /** Set when a request finds the token idle; only `touch` clears it, whatever the clocks do. */
  readonly expired: boolean;
  readonly generation: number;
}

interface RegistryState {
  readonly records: ReadonlyMap<string, CredentialRecord>;
}

export interface McpSessionRegistryOptions {
  readonly livenessWindowMs?: number;
  /** Drives both the wall and monotonic readings. */
  readonly now?: () => number;
}

/**
 * `/mcp` is outside environment auth, so idle tokens stop authenticating.
 * Keep expired records until explicit revocation: a trusted provider turn can
 * refresh the token its subprocess still holds; MCP requests cannot.
 */
const DEFAULT_LIVENESS_WINDOW_MS = 24 * 60 * 60 * 1_000;

const bytesToHex = (bytes: Uint8Array): string =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

const tokenFromBytes = (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64url");

// The larger elapsed reading wins: stepping the wall clock back cannot extend a token,
// and wall time that passes while the host sleeps still counts.
const idleMs = (since: AliveMark, now: AliveMark): number =>
  Math.max(now.wallMs - since.wallMs, now.monotonicMs - since.monotonicMs);

const latestAliveMark = (previous: AliveMark, next: AliveMark): AliveMark => ({
  wallMs: next.wallMs,
  monotonicMs: Math.max(previous.monotonicMs, next.monotonicMs),
});

const getHttpMcpEndpointHost = (address: NetAddress.IpAddress): string =>
  NetAddress.isUnspecified(address)
    ? "127.0.0.1"
    : NetAddress.formatUrlHostString(NetAddress.formatIp(address));

const makeWithOptions = Effect.fn("McpSessionRegistry.make")(function* (
  options: McpSessionRegistryOptions = {},
) {
  const policy = yield* CoordinatorPolicy.CoordinatorPolicy;
  const random = yield* SecureRandom.SecureRandom;
  const digest = yield* Digest.Digest;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const environmentId = yield* environment.getEnvironmentId;
  const httpServer = yield* HttpServer.HttpServer;
  const state = yield* SynchronizedRef.make<RegistryState>({ records: new Map() });
  const changes = yield* PubSub.unbounded<void>();
  let closed = false;
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      closed = true;
    }).pipe(Effect.andThen(PubSub.publish(changes, undefined))),
  );
  const { now } = options;
  const currentAliveMark: Effect.Effect<AliveMark> = now
    ? Effect.sync(() => {
        const timestamp = now();
        return { wallMs: timestamp, monotonicMs: timestamp };
      })
    : Effect.all({
        wallMs: Clock.currentTimeMillis,
        monotonicMs: Clock.monotonicTimeNanos.pipe(
          Effect.map((nanos) => Number(nanos / 1_000_000n)),
        ),
      });
  const livenessWindowMs = options.livenessWindowMs ?? DEFAULT_LIVENESS_WINDOW_MS;
  const endpoint = NetAddress.isInetAddress(httpServer.address)
    ? `http://${getHttpMcpEndpointHost(httpServer.address.address)}:${httpServer.address.port}/mcp`
    : "http://127.0.0.1/mcp";

  const hashToken = (token: string) =>
    digest
      .digest(Digest.sha256, new TextEncoder().encode(token))
      .pipe(Effect.map(bytesToHex), Effect.orDie);

  const issue: McpSessionRegistryShape["issue"] = Effect.fn("McpSessionRegistry.issue")(
    function* (request) {
      yield* policy.requireNewWorkAllowed.pipe(Effect.orDie);
      const currentPolicy = yield* policy.status.pipe(Effect.orDie);
      const issuedAlive = yield* currentAliveMark;
      const providerSessionId = yield* random.uuidV4();
      const rawToken = yield* random.randomBytes(32).pipe(Effect.map(tokenFromBytes), Effect.orDie);
      const tokenHash = yield* hashToken(rawToken);
      const browserToolsAvailable = request.browserToolsAvailable ?? true;
      const scope: McpInvocationContext.McpThreadInvocationScope = {
        environmentId,
        requestNamespace: providerSessionId,
        thread: {
          threadId: ThreadId.make(request.threadId),
          providerSessionId,
          providerInstanceId: ProviderInstanceId.make(request.providerInstanceId),
          subagent: request.subagent === true,
        },
        client: undefined,
        capabilities: new Set<McpInvocationContext.McpCapability>([
          "orchestration",
          "worktree",
          "pull-requests",
          "issues",
          ...(request.capabilities ?? (browserToolsAvailable ? (["preview"] as const) : [])),
        ]),
        issuedAt: issuedAlive.wallMs,
      };
      yield* policy.requireNewWorkAllowed.pipe(Effect.orDie);
      yield* SynchronizedRef.update(state, ({ records }) => {
        const next = new Map(
          request.replaceThread
            ? Array.from(records).filter(
                ([, record]) => record.scope.thread.threadId !== request.threadId,
              )
            : records,
        );
        next.set(tokenHash, {
          tokenHash,
          scope,
          policyEpoch: currentPolicy.epoch,
          policyRevision: currentPolicy.revision,
          lastAlive: issuedAlive,
          expired: false,
          generation: 0,
        });
        return { records: next };
      });
      if (request.replaceThread) yield* PubSub.publish(changes, undefined);
      return {
        config: {
          environmentId,
          threadId: scope.thread.threadId,
          providerSessionId,
          providerInstanceId: scope.thread.providerInstanceId,
          endpoint,
          authorizationHeader: `Bearer ${rawToken}`,
          browserToolsAvailable: scope.capabilities.has("preview"),
          capabilities: scope.capabilities,
        },
      };
    },
  );

  const resolve: McpSessionRegistryShape["resolve"] = Effect.fn("McpSessionRegistry.resolve", {
    attributes: routineSpan,
  })(function* (rawToken) {
    if (rawToken.length === 0) return undefined;
    const tokenHash = yield* hashToken(rawToken);
    return yield* SynchronizedRef.modifyEffect(state, ({ records }) =>
      Effect.gen(function* () {
        const loaded = yield* policy.status.pipe(Effect.result);
        if (closed || Result.isFailure(loaded)) return [undefined, { records }] as const;
        const currentPolicy = loaded.success;
        const record = records.get(tokenHash);
        if (
          !record ||
          record.expired ||
          record.policyEpoch !== currentPolicy.epoch ||
          record.policyRevision !== currentPolicy.revision
        )
          return [undefined, { records }] as const;
        const alive = yield* currentAliveMark;
        if (idleMs(record.lastAlive, alive) > livenessWindowMs) {
          const next = new Map(records);
          next.set(tokenHash, { ...record, expired: true });
          return [undefined, { records: next }] as const;
        }
        const next = new Map(records);
        next.set(tokenHash, { ...record, lastAlive: latestAliveMark(record.lastAlive, alive) });
        return [record.scope, { records: next }] as const;
      }),
    ).pipe(Effect.tap(() => PubSub.publish(changes, undefined)));
  });

  const touch: McpSessionRegistryShape["touch"] = Effect.fn("McpSessionRegistry.touch")(
    function* (threadId) {
      yield* SynchronizedRef.updateEffect(state, ({ records }) =>
        Effect.gen(function* () {
          const currentPolicy = yield* policy.status.pipe(Effect.orDie);
          const alive = yield* currentAliveMark;
          const next = new Map(records);
          for (const [tokenHash, record] of records) {
            if (
              record.scope.thread.threadId === threadId &&
              record.policyEpoch === currentPolicy.epoch &&
              record.policyRevision === currentPolicy.revision
            ) {
              next.set(tokenHash, {
                ...record,
                lastAlive: latestAliveMark(record.lastAlive, alive),
                expired: false,
                generation:
                  record.generation +
                  (record.expired || idleMs(record.lastAlive, alive) > livenessWindowMs ? 1 : 0),
              });
            }
          }
          return { records: next };
        }),
      );
      yield* PubSub.publish(changes, undefined);
    },
  );

  const revokeWhere = (predicate: (record: CredentialRecord) => boolean) =>
    SynchronizedRef.update(state, ({ records }) => ({
      records: new Map(Array.from(records).filter(([, record]) => !predicate(record))),
    })).pipe(
      Effect.andThen(PubSub.publish(changes, undefined)),
      Effect.asVoid,
      Effect.uninterruptible,
    );

  const admission = Effect.fn("McpSessionRegistry.admission")(function* (
    token?: string,
    identityHash?: string,
  ) {
    // Subscribe before the first read; the retained lifetime never refreshes liveness.
    return yield* Effect.scoped(
      Effect.gen(function* () {
        yield* PubSub.subscribe(changes);
        yield* policy.subscribeChanges;
        if (token !== undefined && !(yield* resolve(token)))
          return yield* new McpAdmissionDenied({});
        const initial = yield* policy.status.pipe(
          Effect.mapError((cause) => new McpAdmissionDenied({ cause })),
        );
        const tokenHash =
          identityHash ?? (token === undefined ? undefined : yield* hashToken(token));
        const record =
          tokenHash === undefined
            ? undefined
            : (yield* SynchronizedRef.get(state)).records.get(tokenHash);
        if ((token !== undefined || identityHash !== undefined) && !record)
          return yield* new McpAdmissionDenied({});
        if (tokenHash === undefined && (initial.enabled || initial.pending))
          return yield* new McpAdmissionDenied({});
        let invalid = false;
        const inspect = Effect.gen(function* () {
          if (closed || invalid) return yield* new McpAdmissionDenied({});
          const current = yield* policy.status.pipe(
            Effect.mapError((cause) => new McpAdmissionDenied({ cause })),
          );
          if (
            current.epoch !== initial.epoch ||
            current.revision !== initial.revision ||
            current.enabled !== initial.enabled
          )
            return yield* new McpAdmissionDenied({});
          if (tokenHash === undefined) return Infinity;
          const live = (yield* SynchronizedRef.get(state)).records.get(tokenHash);
          const alive = yield* currentAliveMark;
          if (
            !live ||
            live.expired ||
            live.generation !== record?.generation ||
            live.policyEpoch !== current.epoch ||
            live.policyRevision !== current.revision
          )
            return yield* new McpAdmissionDenied({});
          const remaining = livenessWindowMs - idleMs(live.lastAlive, alive);
          if (remaining < 0) {
            yield* SynchronizedRef.update(state, ({ records }) => {
              if (records.get(tokenHash) !== live) return { records };
              const next = new Map(records);
              next.set(tokenHash, { ...live, expired: true });
              return { records: next };
            });
            yield* PubSub.publish(changes, undefined);
            return yield* new McpAdmissionDenied({});
          }
          return remaining + 1;
        }).pipe(
          Effect.tapError(() =>
            Effect.sync(() => {
              invalid = true;
            }),
          ),
        );
        yield* inspect;
        const awaitInvalidation = Effect.scoped(
          Effect.gen(function* () {
            const updates = yield* PubSub.subscribe(changes);
            const policyUpdates = yield* policy.subscribeChanges;
            while (true) {
              const remaining = yield* inspect;
              yield* Effect.raceFirst(
                Effect.raceFirst(PubSub.take(updates), PubSub.take(policyUpdates)),
                Number.isFinite(remaining) ? Effect.sleep(remaining) : Effect.never,
              );
            }
          }),
        ).pipe(Effect.catchTags({ McpAdmissionDenied: () => Effect.void }));
        return {
          generation: record?.generation ?? 0,
          scope: record?.scope,
          assertCurrent: Effect.asVoid(inspect),
          awaitInvalidation,
        };
      }),
    );
  });

  return McpSessionRegistry.of({
    issue,
    resolve,
    admit: Effect.fn("McpSessionRegistry.admit")(function* (token) {
      const admitted = yield* admission(token);
      if (!admitted.scope) return yield* new McpAdmissionDenied({});
      return { ...admitted, scope: admitted.scope };
    }),
    admitIdentity: Effect.fn("McpSessionRegistry.admitIdentity")(function* (providerSessionId) {
      const record = Array.from((yield* SynchronizedRef.get(state)).records.values()).find(
        (record) => record.scope.thread.providerSessionId === providerSessionId,
      );
      if (!record) return yield* new McpAdmissionDenied({});
      const admitted = yield* admission(undefined, record.tokenHash);
      if (!admitted.scope) return yield* new McpAdmissionDenied({});
      return { ...admitted, scope: admitted.scope };
    }),
    admitExternal: admission(),
    touch,
    revokeProviderSession: Effect.fn("McpSessionRegistry.revokeProviderSession")(
      function* (providerSessionId) {
        yield* revokeWhere((record) => record.scope.thread.providerSessionId === providerSessionId);
      },
    ),
    revokeThread: Effect.fn("McpSessionRegistry.revokeThread")(function* (threadId) {
      yield* revokeWhere((record) => record.scope.thread.threadId === threadId);
    }),
    revokeAll: SynchronizedRef.set(state, { records: new Map() }).pipe(
      Effect.andThen(PubSub.publish(changes, undefined)),
      Effect.asVoid,
      Effect.uninterruptible,
    ),
  });
});

let activeMcpSessionRegistry: McpSessionRegistryShape | undefined;

const make = Effect.acquireRelease(
  makeWithOptions().pipe(
    Effect.tap((registry) =>
      Effect.sync(() => {
        activeMcpSessionRegistry = registry;
      }),
    ),
  ),
  (registry) =>
    Effect.sync(() => {
      if (activeMcpSessionRegistry === registry) {
        activeMcpSessionRegistry = undefined;
      }
    }),
);

export const layer = Layer.effect(McpSessionRegistry, make);

export const touchActiveMcpThread = (threadId: ThreadId): Effect.Effect<void> =>
  activeMcpSessionRegistry ? activeMcpSessionRegistry.touch(threadId) : Effect.void;

export const __testing = {
  make: makeWithOptions,
};
