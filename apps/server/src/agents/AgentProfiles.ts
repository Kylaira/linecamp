import * as WorkflowPoolChanges from "../workflows/WorkflowPoolChanges.ts";
import * as PubSub from "effect/PubSub";
import {
  AgentProfile,
  AgentProfileCreate,
  AgentProfileError,
  type AgentProfileReadiness,
  type AgentProfileReadinessInput,
  type AgentProfileRemoteCatalogInput,
  type AgentProfileRemoteProjects,
  type AgentProfileRemoteProjectsInput,
  AgentProfileSetArchived,
  AgentProfileUpdate,
} from "@linecamp/contracts/agentProfile";
import { ModelSelection } from "@linecamp/contracts/modelSelection";
import type { OrchestratorMcpCapabilitiesResult } from "@linecamp/contracts/orchestratorMcp";
import type { WorkspaceOwnerError } from "@linecamp/contracts/workspaceOwner";
import { stableStringify } from "@linecamp/shared/relaySigning";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as WorkspaceOwner from "../auth/WorkspaceOwner.ts";
import * as LiveAgentChanges from "../liveAgents/LiveAgentChanges.ts";
import * as ProfileReadiness from "./ProfileReadiness.ts";

type Caller = Parameters<WorkspaceOwner.WorkspaceOwner["Service"]["requireOwner"]>[0];
type Failure = AgentProfileError | WorkspaceOwnerError;
export class AgentProfiles extends Context.Service<
  AgentProfiles,
  {
    readonly list: (
      caller: Caller,
      includeArchived?: boolean,
    ) => Effect.Effect<ReadonlyArray<AgentProfile>, Failure>;
    readonly get: (caller: Caller, id: string) => Effect.Effect<AgentProfile, Failure>;
    readonly create: (
      caller: Caller,
      input: AgentProfileCreate,
    ) => Effect.Effect<AgentProfile, Failure>;
    readonly update: (
      caller: Caller,
      input: AgentProfileUpdate,
    ) => Effect.Effect<AgentProfile, Failure>;
    readonly setArchived: (
      caller: Caller,
      input: AgentProfileSetArchived,
    ) => Effect.Effect<AgentProfile, Failure>;
    readonly remoteProjects: (
      caller: Caller,
      input: AgentProfileRemoteProjectsInput,
    ) => Effect.Effect<AgentProfileRemoteProjects, Failure>;
    readonly remoteCatalog: (
      caller: Caller,
      input: AgentProfileRemoteCatalogInput,
    ) => Effect.Effect<OrchestratorMcpCapabilitiesResult, Failure>;
    readonly readiness: (
      caller: Caller,
      input: AgentProfileReadinessInput,
    ) => Effect.Effect<AgentProfileReadiness, Failure>;
  }
>()("linecamp/agents/AgentProfiles") {}

const decodeCreate = Schema.decodeEffect(Schema.toType(AgentProfileCreate));
const decodeUpdate = Schema.decodeEffect(Schema.toType(AgentProfileUpdate));
const decodeArchived = Schema.decodeEffect(AgentProfileSetArchived);
const encodeModel = Schema.encodeEffect(Schema.fromJsonString(ModelSelection));
const encodeProfile = Schema.encodeEffect(Schema.fromJsonString(AgentProfile));

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const poolChanges = yield* WorkflowPoolChanges.WorkflowPoolChanges;
  const liveChanges = yield* LiveAgentChanges.LiveAgentChanges;
  const owner = yield* WorkspaceOwner.WorkspaceOwner;
  const readiness = yield* ProfileReadiness.ProfileReadiness;
  const storageError = (cause: unknown) =>
    new AgentProfileError({ reason: "storage_failed", cause });
  const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(AgentProfile));
  const select = sql`SELECT json_object('id', id, 'revision', revision, 'name', name, 'purpose', purpose,
    'environmentId', environment_id, 'modelSelection', json(model_selection_json),
    'runtimeModeCeiling', runtime_mode_ceiling, 'concurrency', concurrency, 'archivedAt', archived_at,
    'createdAt', created_at, 'updatedAt', updated_at) AS payload,
    EXISTS(SELECT 1 FROM live_agents WHERE profile_id = agent_profiles.id) AS live FROM agent_profiles`;
  const decodeRow = (row: { readonly payload: string; readonly live: number }) =>
    decode(row.payload).pipe(
      Effect.map((profile): AgentProfile => (row.live ? { ...profile, live: true } : profile)),
      Effect.mapError(storageError),
    );
  const read = Effect.fn("AgentProfiles.read")(function* (principalId: string, id: string) {
    const rows = yield* sql<{
      readonly payload: string;
      readonly live: number;
    }>` ${select} WHERE owner_principal_id = ${principalId} AND id = ${id}`.pipe(
      Effect.mapError(storageError),
    );
    if (!rows[0]) return yield* new AgentProfileError({ reason: "not_found" });
    return yield* decodeRow(rows[0]);
  });
  const get = Effect.fn("AgentProfiles.get")(function* (caller: Caller, id: string) {
    const authority = yield* owner.requireWorkspaceAccess(caller, ["orchestration:read"]);
    const result = yield* read(authority.principalId, id);
    yield* owner.requireWorkspaceAccess(caller, ["orchestration:read"]);
    return result;
  });
  const list = Effect.fn("AgentProfiles.list")(function* (caller: Caller, includeArchived = false) {
    const authority = yield* owner.requireWorkspaceAccess(caller, ["orchestration:read"]);
    const rows = yield* sql<{
      readonly payload: string;
      readonly live: number;
    }>` ${select} WHERE owner_principal_id = ${authority.principalId}
      AND (${includeArchived ? 1 : 0} = 1 OR archived_at IS NULL) ORDER BY created_at, id`.pipe(
      Effect.mapError(storageError),
    );
    const result = yield* Effect.forEach(rows, decodeRow);
    yield* owner.requireWorkspaceAccess(caller, ["orchestration:read"]);
    return result;
  });
  const create = Effect.fn("AgentProfiles.create")(function* (
    caller: Caller,
    input: AgentProfileCreate,
  ) {
    const decoded = yield* decodeCreate(input).pipe(
      Effect.mapError((cause) => new AgentProfileError({ reason: "invalid_profile", cause })),
    );
    const values = { ...decoded, concurrency: decoded.concurrency ?? 1 };
    return yield* sql
      .withTransaction(
        Effect.gen(function* () {
          const authority = yield* owner.requireOwner(caller, ["settings:write"]);
          const request = stableStringify(values);
          const previous = yield* sql<{
            readonly request: string;
            readonly result: string;
          }>`SELECT create_request_json AS request, create_result_json AS result
        FROM agent_profiles WHERE id = ${values.id} AND owner_principal_id = ${authority.principalId}`;
          if (previous[0]) {
            if (previous[0].request !== request)
              return yield* new AgentProfileError({ reason: "id_conflict" });
            return yield* decode(previous[0].result).pipe(Effect.mapError(storageError));
          }
          const now = DateTime.formatIso(yield* DateTime.now);
          const result: AgentProfile = {
            ...values,
            revision: 1,
            archivedAt: null,
            createdAt: now,
            updatedAt: now,
          };
          yield* sql`INSERT INTO agent_profiles (id, owner_principal_id, revision, name, purpose, environment_id, model_selection_json,
        runtime_mode_ceiling, concurrency, archived_at, created_at, updated_at, create_request_json, create_result_json)
        VALUES (${result.id}, ${authority.principalId}, 1, ${result.name}, ${result.purpose}, ${result.environmentId},
          ${yield* encodeModel(result.modelSelection).pipe(Effect.mapError(storageError))}, ${result.runtimeModeCeiling}, ${result.concurrency}, NULL, ${now}, ${now}, ${request}, ${yield* encodeProfile(result).pipe(Effect.mapError(storageError))})`;
          yield* sql`INSERT INTO workflow_pool_caps(pool, cap) VALUES (${`agent-profile:${result.id}`}, ${result.concurrency})`;
          return result;
        }),
      )
      .pipe(
        Effect.catchTags({ SqlError: storageError }),
        Effect.tap(() => PubSub.publish(poolChanges, undefined)),
      );
  });
  const update = Effect.fn("AgentProfiles.update")(function* (
    caller: Caller,
    input: AgentProfileUpdate,
  ) {
    const requested = yield* decodeUpdate(input).pipe(
      Effect.mapError((cause) => new AgentProfileError({ reason: "invalid_profile", cause })),
    );
    return yield* sql
      .withTransaction(
        Effect.gen(function* () {
          const authority = yield* owner.requireOwner(caller, ["settings:write"]);
          const current = yield* read(authority.principalId, requested.id);
          // A model here would let LineCamp start a session for an agent that already has one.
          const values = current.live
            ? { ...current, name: requested.name, expectedRevision: requested.expectedRevision }
            : requested;
          if (current.revision !== values.expectedRevision)
            return yield* new AgentProfileError({ reason: "revision_conflict" });
          const now = DateTime.formatIso(yield* DateTime.now);
          yield* sql`UPDATE agent_profiles SET revision = revision + 1, name = ${values.name}, purpose = ${values.purpose},
        environment_id = ${values.environmentId}, model_selection_json = ${yield* encodeModel(values.modelSelection).pipe(Effect.mapError(storageError))},
        runtime_mode_ceiling = ${values.runtimeModeCeiling}, concurrency = ${values.concurrency}, updated_at = ${now}
        WHERE id = ${values.id} AND owner_principal_id = ${authority.principalId} AND revision = ${values.expectedRevision}`;
          yield* sql`UPDATE workflow_pool_caps SET cap = ${current.archivedAt === null ? values.concurrency : 0} WHERE pool = ${`agent-profile:${values.id}`}`;
          return yield* read(authority.principalId, values.id);
        }),
      )
      .pipe(
        Effect.catchTags({ SqlError: storageError }),
        Effect.tap(() => PubSub.publish(poolChanges, undefined)),
      );
  });
  const setArchived = Effect.fn("AgentProfiles.setArchived")(function* (
    caller: Caller,
    input: AgentProfileSetArchived,
  ) {
    const values = yield* decodeArchived(input).pipe(
      Effect.mapError((cause) => new AgentProfileError({ reason: "invalid_profile", cause })),
    );
    return yield* sql
      .withTransaction(
        Effect.gen(function* () {
          const authority = yield* owner.requireOwner(caller, ["settings:write"]);
          const current = yield* read(authority.principalId, values.id);
          if (current.revision !== values.expectedRevision)
            return yield* new AgentProfileError({ reason: "revision_conflict" });
          const now = DateTime.formatIso(yield* DateTime.now);
          yield* sql`UPDATE agent_profiles SET revision = revision + 1, archived_at = ${values.archived ? now : null}, updated_at = ${now}
        WHERE id = ${values.id} AND owner_principal_id = ${authority.principalId} AND revision = ${values.expectedRevision}`;
          yield* sql`UPDATE workflow_pool_caps SET cap = ${values.archived ? 0 : current.concurrency} WHERE pool = ${`agent-profile:${values.id}`}`;
          if (values.archived) {
            // An archived agent has to be connected again, or its session would answer once it is back.
            yield* sql`UPDATE live_agents SET token_hash = NULL, code_hash = NULL, code_expires_at = NULL WHERE profile_id = ${values.id}`;
            yield* sql`UPDATE live_agent_deliveries SET status = 'cancelled', updated_at = ${now}
              WHERE profile_id = ${values.id} AND status IN ('queued','sent','delivered')`;
          }
          return yield* read(authority.principalId, values.id);
        }),
      )
      .pipe(
        Effect.catchTags({ SqlError: storageError }),
        Effect.tap(() => PubSub.publish(poolChanges, undefined)),
        Effect.tap(() => liveChanges.notify),
      );
  });
  return AgentProfiles.of({
    remoteProjects: Effect.fn("AgentProfiles.remoteProjects")(function* (caller, input) {
      yield* owner.requireWorkspaceAccess(caller, ["orchestration:read"]);
      const result = yield* readiness.remoteProjects(input);
      yield* owner.requireWorkspaceAccess(caller, ["orchestration:read"]);
      return result;
    }),
    remoteCatalog: Effect.fn("AgentProfiles.remoteCatalog")(function* (caller, input) {
      yield* owner.requireWorkspaceAccess(caller, ["orchestration:read"]);
      const result = yield* readiness.remoteCatalog(input);
      yield* owner.requireWorkspaceAccess(caller, ["orchestration:read"]);
      return result;
    }),
    list,
    get,
    create,
    update,
    setArchived,
    readiness: Effect.fn("AgentProfiles.readiness")(function* (caller, input) {
      const profile = yield* get(caller, input.id);
      const result = yield* readiness.check(profile, input.projectId);
      yield* owner.requireWorkspaceAccess(caller, ["orchestration:read"]);
      return result;
    }),
  });
});
export const layer = Layer.effect(AgentProfiles, make).pipe(
  Layer.provide([WorkflowPoolChanges.layer, LiveAgentChanges.layer]),
);
