import { AuthSessionId, EnvironmentId, ThreadId } from "@linecamp/contracts/baseSchemas";
import { ProviderInstanceId } from "@linecamp/contracts/providerInstance";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as CoordinatorPolicy from "../auth/CoordinatorPolicy.ts";
import * as WorkspaceOwner from "../auth/WorkspaceOwner.ts";
import type * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as McpRequestAuthorization from "../mcp/McpRequestAuthorization.ts";
import * as McpSessionRegistry from "../mcp/McpSessionRegistry.ts";

export const OwnerAuthority = Schema.Struct({
  kind: Schema.Literal("owner"),
  sessionId: AuthSessionId,
  bindingRevision: Schema.String,
  enforced: Schema.optionalKey(Schema.Boolean),
  epoch: Schema.String,
  revision: Schema.Number,
});
export const Authority = Schema.Union([
  OwnerAuthority,
  Schema.Struct({
    kind: Schema.Literal("provider"),
    providerSessionId: Schema.String,
    providerInstanceId: ProviderInstanceId,
    threadId: ThreadId,
    environmentId: EnvironmentId,
    generation: Schema.Number,
    epoch: Schema.String,
    revision: Schema.Number,
  }),
]);
export type Authority = typeof Authority.Type;
export class GrantDenied extends Schema.TaggedError<GrantDenied>()("GrantDenied", {
  cause: Schema.optional(Schema.Defect()),
}) {}

export const ownerMint = Effect.fn("GrantAuthority.ownerMint")(function* (
  caller?: Pick<EnvironmentAuth.AuthenticatedSession, "sessionId" | "scopes">,
) {
  const policy = yield* CoordinatorPolicy.CoordinatorPolicy;
  yield* policy.requireNewWorkAllowed.pipe(Effect.mapError((cause) => new GrantDenied({ cause })));
  const before = yield* policy.status;
  if (before.pending) return yield* new GrantDenied({});
  if (!caller) {
    if (!before.enabled) return undefined;
    return yield* new GrantDenied({});
  }
  const owner = yield* WorkspaceOwner.WorkspaceOwner;
  const binding = yield* owner.requireWorkspaceAccess(caller).pipe(
    Effect.asSome,
    Effect.catchIf(
      (error) => !before.enabled && error.reason === "owner_required",
      () => Effect.succeedNone,
    ),
  );
  if (Option.isNone(binding)) return undefined;
  if (before.enabled && !binding.value.assigned) return yield* new GrantDenied({});
  const authority: Authority = {
    kind: "owner",
    sessionId: binding.value.sessionId,
    bindingRevision: binding.value.bindingRevision,
    enforced: before.enabled,
    epoch: before.epoch,
    revision: before.revision,
  };
  yield* assertCurrent(authority);
  return authority;
});

export const providerMint = Effect.fn("GrantAuthority.providerMint")(function* () {
  const policy = yield* CoordinatorPolicy.CoordinatorPolicy;
  yield* policy.requireNewWorkAllowed.pipe(Effect.mapError((cause) => new GrantDenied({ cause })));
  const before = yield* policy.status;
  if (before.pending) return yield* new GrantDenied({});
  if (!before.enabled) return undefined;
  const request = yield* Effect.serviceOption(McpRequestAuthorization.McpRequestAuthorization);
  if (Option.isNone(request)) return yield* new GrantDenied({});
  const admission = request.value;
  yield* admission.assertCurrent;
  const identity = admission.providerIdentity;
  if (!identity) return yield* new GrantDenied({});
  const registry = yield* McpSessionRegistry.McpSessionRegistry;
  const current = yield* registry.admitIdentity(identity.thread.providerSessionId);
  const authority: Authority = {
    kind: "provider",
    providerSessionId: identity.thread.providerSessionId,
    providerInstanceId: identity.thread.providerInstanceId,
    threadId: identity.thread.threadId,
    environmentId: identity.environmentId,
    generation: current.generation,
    epoch: before.epoch,
    revision: before.revision,
  };
  yield* assertCurrent(authority);
  yield* admission.assertCurrent;
  return authority;
});

export const assertCurrent = Effect.fn("GrantAuthority.assertCurrent")(function* (
  authority: Authority | undefined,
  expiresAt = Infinity,
) {
  const policy = yield* CoordinatorPolicy.CoordinatorPolicy;
  yield* policy.requireNewWorkAllowed.pipe(Effect.mapError((cause) => new GrantDenied({ cause })));
  const before = yield* policy.status;
  if (expiresAt <= (yield* Clock.currentTimeMillis)) return yield* new GrantDenied({});
  if (!authority) {
    if (before.enabled || before.pending) return yield* new GrantDenied({});
    return;
  }
  const enforced = authority.kind === "owner" ? (authority.enforced ?? true) : true;
  if (
    before.enabled !== enforced ||
    before.epoch !== authority.epoch ||
    before.revision !== authority.revision
  )
    return yield* new GrantDenied({});
  if (authority.kind === "owner") {
    const owner = yield* WorkspaceOwner.WorkspaceOwner;
    const binding = yield* owner.requireWorkspaceAccess({
      sessionId: authority.sessionId,
      scopes: [],
    });
    if (binding.bindingRevision !== authority.bindingRevision) return yield* new GrantDenied({});
  } else {
    const registry = yield* McpSessionRegistry.McpSessionRegistry;
    const current = yield* registry.admitIdentity(authority.providerSessionId);
    const scope = current.scope;
    if (
      current.generation !== authority.generation ||
      scope.environmentId !== authority.environmentId ||
      scope.thread.threadId !== authority.threadId ||
      scope.thread.providerInstanceId !== authority.providerInstanceId
    )
      return yield* new GrantDenied({});
    yield* current.assertCurrent;
  }
  const after = yield* policy.status;
  if (
    after.enabled !== before.enabled ||
    after.epoch !== before.epoch ||
    after.revision !== before.revision ||
    expiresAt <= (yield* Clock.currentTimeMillis)
  )
    return yield* new GrantDenied({});
});

export const awaitInvalidation = Effect.fn("GrantAuthority.awaitInvalidation")(function* (
  authority: Authority | undefined,
  expiresAt: number,
) {
  const policy = yield* CoordinatorPolicy.CoordinatorPolicy;
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const updates = yield* policy.subscribeChanges;
      const policyEnd = Effect.gen(function* () {
        while (true) {
          const current = yield* policy.status;
          if (
            authority
              ? current.enabled !==
                  (authority.kind === "owner" ? (authority.enforced ?? true) : true) ||
                current.epoch !== authority.epoch ||
                current.revision !== authority.revision
              : current.enabled || current.pending
          )
            return;
          yield* PubSub.take(updates);
        }
      });
      const remaining = expiresAt - (yield* Clock.currentTimeMillis);
      const authorityEnd: Effect.Effect<
        void,
        | import("@linecamp/contracts/workspaceOwner").WorkspaceOwnerError
        | McpSessionRegistry.McpAdmissionDenied,
        WorkspaceOwner.WorkspaceOwner | McpSessionRegistry.McpSessionRegistry
      > =
        authority?.kind === "owner"
          ? Effect.flatMap(WorkspaceOwner.WorkspaceOwner, (owner) =>
              owner.awaitWorkspaceInvalidation(
                { sessionId: authority.sessionId, scopes: [] },
                authority.bindingRevision,
              ),
            )
          : authority?.kind === "provider"
            ? Effect.flatMap(McpSessionRegistry.McpSessionRegistry, (registry) =>
                registry.admitIdentity(authority.providerSessionId),
              ).pipe(
                Effect.flatMap((admitted) =>
                  admitted.generation === authority.generation
                    ? admitted.awaitInvalidation
                    : Effect.void,
                ),
              )
            : Effect.never;
      yield* Effect.raceFirst(policyEnd, authorityEnd).pipe(
        Effect.timeoutOption(Math.max(0, remaining)),
      );
    }),
  ).pipe(Effect.ignore);
});

export const protect = Effect.fn("GrantAuthority.protect")(function* <A, E, R>(
  authority: Authority | undefined,
  expiresAt: number,
  work: Effect.Effect<A, E, R>,
) {
  return yield* Effect.gen(function* () {
    yield* assertCurrent(authority, expiresAt);
    const result = yield* work;
    yield* assertCurrent(authority, expiresAt);
    return result;
  }).pipe(
    Effect.raceFirst(
      awaitInvalidation(authority, expiresAt).pipe(Effect.andThen(new GrantDenied({}))),
    ),
  );
});

export const mint = Effect.fn("GrantAuthority.mint")(function* <A, E, R>(
  work: Effect.Effect<A, E, R>,
) {
  const policy = yield* CoordinatorPolicy.CoordinatorPolicy;
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const updates = yield* policy.subscribeChanges;
      yield* policy.requireNewWorkAllowed.pipe(
        Effect.mapError((cause) => new GrantDenied({ cause })),
      );
      const before = yield* policy.status;
      const request = yield* Effect.serviceOption(McpRequestAuthorization.McpRequestAuthorization);
      const requestEnd = Option.isSome(request)
        ? request.value.awaitInvalidation.pipe(Effect.andThen(new GrantDenied({})))
        : Effect.never;
      const check = Effect.gen(function* () {
        const after = yield* policy.status;
        if (
          after.enabled !== before.enabled ||
          after.epoch !== before.epoch ||
          after.revision !== before.revision
        )
          return yield* new GrantDenied({});
      });
      const ended = Effect.gen(function* () {
        while (true) {
          yield* check;
          yield* PubSub.take(updates);
        }
      });
      return yield* Effect.gen(function* () {
        const result = yield* work;
        yield* check;
        if (Option.isSome(request))
          yield* request.value.assertCurrent.pipe(
            Effect.mapError((cause) => new GrantDenied({ cause })),
          );
        return result;
      }).pipe(Effect.raceFirst(Effect.raceFirst(ended, requestEnd)));
    }),
  );
});
