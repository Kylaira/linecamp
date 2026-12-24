import type { AuthEnvironmentScope } from "@linecamp/contracts/auth";
import type { AuthSessionId } from "@linecamp/contracts/baseSchemas";
import type { CoordinatorBootstrap } from "@linecamp/contracts/coordinatorAuthorization";
import {
  type WorkspaceOwnerError,
  type WorkspaceRole,
  workspaceRoleAllowsScope,
} from "@linecamp/contracts/workspaceOwner";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as AuthSessions from "../persistence/AuthSessions.ts";
import * as CoordinatorPolicy from "./CoordinatorPolicy.ts";
import * as HostLocalAdmin from "./HostLocalAdmin.ts";
import * as SessionStore from "./SessionStore.ts";
import * as WorkspaceOwner from "./WorkspaceOwner.ts";

export class CoordinatorAccessDenied extends Schema.TaggedError<CoordinatorAccessDenied>()(
  "CoordinatorAccessDenied",
  {},
) {
  override get message(): string {
    return "Coordinator access is not allowed for this session.";
  }
}
export class CoordinatorAuthorizationStorageError extends Schema.TaggedError<CoordinatorAuthorizationStorageError>()(
  "CoordinatorAuthorizationStorageError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "Coordinator authorization storage failed.";
  }
}

type Caller = {
  readonly sessionId: AuthSessionId;
  readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
};
const admissionBrand: unique symbol = Symbol("CoordinatorAdmission");
type Admission = {
  readonly [admissionBrand]: true;
  readonly sessionId: AuthSessionId;
  readonly epoch: string;
  readonly revision: number;
  readonly enforced: boolean;
  readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
} & (
  | { readonly kind: "off" }
  | { readonly kind: "owner"; readonly bindingRevision: string; readonly role: WorkspaceRole }
  | { readonly kind: "host-admin" }
);
type AuthorizationError =
  | CoordinatorAccessDenied
  | CoordinatorPolicy.CoordinatorPolicyUnavailable
  | WorkspaceOwnerError
  | HostLocalAdmin.HostLocalAdminStorageError
  | CoordinatorAuthorizationStorageError;

export class CoordinatorAuthorization extends Context.Service<
  CoordinatorAuthorization,
  {
    readonly effectiveScopes: (
      caller: Caller,
    ) => Effect.Effect<ReadonlyArray<AuthEnvironmentScope>, AuthorizationError>;
    readonly bootstrap: (caller: Caller) => Effect.Effect<CoordinatorBootstrap, AuthorizationError>;
    readonly requireSession: (
      caller: Caller,
      requiredScopes?: ReadonlyArray<AuthEnvironmentScope>,
    ) => Effect.Effect<Admission, AuthorizationError>;
    readonly validateAdmission: (
      caller: Caller,
      admission: Admission,
      requiredScopes: ReadonlyArray<AuthEnvironmentScope>,
    ) => Effect.Effect<void, AuthorizationError>;
    readonly awaitInvalidation: (
      caller: Caller,
      admission: Admission,
    ) => Effect.Effect<void, AuthorizationError>;
  }
>()("linecamp/auth/CoordinatorAuthorization") {}

const make = Effect.gen(function* () {
  const policy = yield* CoordinatorPolicy.CoordinatorPolicy;
  const owner = yield* WorkspaceOwner.WorkspaceOwner;
  const admin = yield* HostLocalAdmin.HostLocalAdmin;
  const sessions = yield* SessionStore.SessionStore;
  const rows = yield* AuthSessions.AuthSessionRepository;
  const requireSession: CoordinatorAuthorization["Service"]["requireSession"] = Effect.fn(
    "CoordinatorAuthorization.requireSession",
  )(function* (caller: Caller, requiredScopes: ReadonlyArray<AuthEnvironmentScope> = []) {
    const before = yield* policy.status;
    if (!requiredScopes.every((scope) => caller.scopes.includes(scope)))
      return yield* new CoordinatorAccessDenied({});
    const enforced = Boolean(before.enabled || before.pending);
    const binding = yield* owner.requireWorkspaceAccess(caller).pipe(
      // Private mode admits only clients an owner has given a role.
      Effect.map((value) => (enforced && !value.assigned ? Option.none() : Option.some(value))),
      Effect.catchTags({
        WorkspaceOwnerError: (error) =>
          error.reason === "storage_failed"
            ? Effect.fail(error)
            : error.reason === "binding_revoked"
              ? Effect.fail(new CoordinatorAccessDenied({}))
              : Effect.succeedNone,
      }),
    );
    if (
      Option.isSome(binding) &&
      !requiredScopes.every((scope) => workspaceRoleAllowsScope(binding.value.role, scope))
    )
      return yield* new CoordinatorAccessDenied({});
    const authority = Option.isSome(binding)
      ? yield* owner.requireWorkspaceAccess(caller, requiredScopes).pipe(
          Effect.map((value) => ({
            kind: "owner" as const,
            bindingRevision: value.bindingRevision,
            role: value.role,
          })),
        )
      : enforced
        ? yield* admin.requireHostLocalAdmin(caller, requiredScopes).pipe(
            Effect.as({ kind: "host-admin" as const }),
            Effect.catchTags({
              HostLocalAdminRequiredError: () => new CoordinatorAccessDenied({}),
            }),
          )
        : { kind: "off" as const };
    const after = yield* policy.status;
    if (
      before.epoch !== after.epoch ||
      before.revision !== after.revision ||
      before.enabled !== after.enabled
    )
      return yield* new CoordinatorAccessDenied({});
    return {
      ...authority,
      [admissionBrand]: true as const,
      sessionId: caller.sessionId,
      epoch: before.epoch,
      revision: before.revision,
      enforced,
      scopes: [...requiredScopes],
    };
  });
  const effectiveScopes = Effect.fn("CoordinatorAuthorization.effectiveScopes")(function* (
    caller: Caller,
  ) {
    const admission = yield* requireSession(caller).pipe(
      Effect.asSome,
      Effect.catchTags({ CoordinatorAccessDenied: () => Effect.succeedNone }),
    );
    if (Option.isNone(admission)) return [];
    const row = yield* rows
      .getById({ sessionId: caller.sessionId })
      .pipe(Effect.mapError((cause) => new CoordinatorAuthorizationStorageError({ cause })));
    if (Option.isNone(row)) return [];
    const authority = admission.value;
    return caller.scopes.filter(
      (scope) =>
        row.value.scopes.includes(scope) &&
        (authority.kind !== "owner" || workspaceRoleAllowsScope(authority.role, scope)),
    );
  });
  const bootstrap = Effect.fn("CoordinatorAuthorization.bootstrap")(function* (caller: Caller) {
    const before = yield* policy.status;
    const admission = yield* requireSession(caller).pipe(
      Effect.asSome,
      Effect.catchTags({ CoordinatorAccessDenied: () => Effect.succeed(Option.none<Admission>()) }),
    );
    const status = yield* owner.status(caller);
    const row = yield* rows
      .getById({ sessionId: caller.sessionId })
      .pipe(Effect.mapError((cause) => new CoordinatorAuthorizationStorageError({ cause })));
    const hostAdmin =
      Option.isSome(admission) && admission.value.kind === "host-admin"
        ? true
        : !before.enabled &&
            !before.pending &&
            (Option.isNone(row) || row.value.audience !== "client")
          ? yield* admin
              .requireHostLocalAdmin(caller, [])
              .pipe(
                Effect.as(true),
                Effect.catchTags({ HostLocalAdminRequiredError: () => Effect.succeed(false) }),
              )
          : false;
    const after = yield* policy.status;
    if (
      before.epoch !== after.epoch ||
      before.revision !== after.revision ||
      before.enabled !== after.enabled
    )
      return yield* new CoordinatorAccessDenied({});
    return {
      enforcement: before.pending
        ? ("pending" as const)
        : before.enabled
          ? ("enabled" as const)
          : ("off" as const),
      policyRevision: before.revision,
      ...(before.pending || (yield* policy.executionParked)
        ? { restartRequired: true as const }
        : {}),
      accessAllowed: Option.isSome(admission),
      ownerClaimed: status.claimed,
      currentSessionIsOwner: status.currentSessionIsOwner,
      requiresFreshPairing: !hostAdmin && (Option.isNone(row) || row.value.audience !== "client"),
    };
  });
  const awaitInvalidation = Effect.fn("CoordinatorAuthorization.awaitInvalidation")(function* (
    caller: Caller,
    admission: Admission,
  ) {
    if (
      caller.sessionId !== admission.sessionId ||
      !admission.scopes.every((scope) => caller.scopes.includes(scope))
    )
      return;
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const changes = yield* policy.subscribeChanges;
        const policyInvalidation = Effect.gen(function* () {
          while (true) {
            const current = yield* policy.status;
            if (
              current.epoch !== admission.epoch ||
              current.revision !== admission.revision ||
              Boolean(current.enabled || current.pending) !== admission.enforced
            )
              return;
            yield* PubSub.take(changes);
          }
        });
        const authorityInvalidation: Effect.Effect<void, AuthorizationError> =
          admission.kind === "owner"
            ? owner.awaitWorkspaceInvalidation(caller, admission.bindingRevision, admission.scopes)
            : admission.kind === "host-admin"
              ? admin.awaitInvalidation(caller, admission.scopes)
              : Effect.raceFirst(
                  sessions
                    .awaitInvalidation(caller.sessionId)
                    .pipe(
                      Effect.mapError(
                        (cause) => new CoordinatorAuthorizationStorageError({ cause }),
                      ),
                    ),
                  owner.awaitWorkspaceBinding(caller),
                );
        yield* Effect.raceFirst(policyInvalidation, authorityInvalidation);
      }),
    );
  });
  const validateAdmission = Effect.fn("CoordinatorAuthorization.validateAdmission")(function* (
    caller: Caller,
    admission: Admission,
    requiredScopes: ReadonlyArray<AuthEnvironmentScope>,
  ) {
    const current = yield* requireSession(caller, requiredScopes);
    if (
      current.sessionId !== admission.sessionId ||
      current.kind !== admission.kind ||
      current.epoch !== admission.epoch ||
      current.revision !== admission.revision ||
      (current.kind === "owner" &&
        admission.kind === "owner" &&
        current.bindingRevision !== admission.bindingRevision)
    )
      return yield* new CoordinatorAccessDenied({});
  });
  return CoordinatorAuthorization.of({
    bootstrap,
    effectiveScopes,
    requireSession,
    validateAdmission,
    awaitInvalidation,
  });
});
export const layer = Layer.effect(CoordinatorAuthorization, make);
