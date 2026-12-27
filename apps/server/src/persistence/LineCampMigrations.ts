import * as Effect from "effect/Effect";
import * as Migrator from "effect/sql/Migrator";
import * as SqlClient from "effect/sql/SqlClient";

// LineCamp's own schema changes have their own numbers and their own history table, so upstream can
// keep adding migration ids and a merge never renumbers ours. They run after all of upstream's on a
// new database, but upstream's later migrations run after them on an existing one: a migration here
// must not depend on that order, and it must not rebuild a table upstream owns.
const entries = [
  [1, "SessionAudience", () => import("./LineCampMigrations/001_SessionAudience.ts")],
  [2, "WorkspaceOwner", () => import("./LineCampMigrations/002_WorkspaceOwner.ts")],
  [3, "AgentProfiles", () => import("./LineCampMigrations/003_AgentProfiles.ts")],
  [4, "CoordinatorPolicy", () => import("./LineCampMigrations/004_CoordinatorPolicy.ts")],
  [5, "HostLocalAdmin", () => import("./LineCampMigrations/005_HostLocalAdmin.ts")],
  [6, "CoordinatorActivation", () => import("./LineCampMigrations/006_CoordinatorActivation.ts")],
  [7, "Rooms", () => import("./LineCampMigrations/007_Rooms.ts")],
  [8, "AgentAssignments", () => import("./LineCampMigrations/008_AgentAssignments.ts")],
  [9, "RoomAssignmentResults", () => import("./LineCampMigrations/009_RoomAssignmentResults.ts")],
  [10, "WorkspaceRoles", () => import("./LineCampMigrations/010_WorkspaceRoles.ts")],
  [11, "RoomConversations", () => import("./LineCampMigrations/011_RoomConversations.ts")],
  [12, "LiveAgents", () => import("./LineCampMigrations/012_LiveAgents.ts")],
  [13, "RoomTasks", () => import("./LineCampMigrations/013_RoomTasks.ts")],
  [14, "RoomHandoffs", () => import("./LineCampMigrations/014_RoomHandoffs.ts")],
  [15, "WorkflowStepThreads", () => import("./LineCampMigrations/015_WorkflowStepThreads.ts")],
  [16, "ActionSearch", () => import("./LineCampMigrations/016_ActionSearch.ts")],
  [17, "WebPush", () => import("./LineCampMigrations/017_WebPush.ts")],
] as const;

export const manifest = entries.map(([id, name]) => [id, name] as const);
export const HEAD = Math.max(...manifest.map(([id]) => id));
export const TABLE = "linecamp_migrations";

// Releases up to 0.4.7 recorded these in upstream's table, from 174 on: 13 up to 0.4.5, then 15.
export const LEGACY_FIRST_ID = 174;
export const LEGACY_HEAD = 15;
type MigrationRow = { readonly id: number; readonly name: string };
const isLegacy = ({ id, name }: MigrationRow) =>
  id - LEGACY_FIRST_ID < LEGACY_HEAD && manifest[id - LEGACY_FIRST_ID]?.[1] === name;

/** Upstream's part of a recorded history, or null when LineCamp's old entries are mixed with others. */
export function upstreamHistory(
  recorded: ReadonlyArray<MigrationRow>,
): ReadonlyArray<MigrationRow> | null {
  if (!recorded.some(isLegacy)) return recorded;
  return recorded.every((row) => row.id < LEGACY_FIRST_ID || isLegacy(row))
    ? recorded.filter((row) => row.id < LEGACY_FIRST_ID)
    : null;
}

const migrate = Migrator.make({});

const tableExists = (sql: SqlClient.SqlClient, name: string) =>
  sql`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ${name}`.pipe(
    Effect.map((rows) => rows.length > 0),
  );

/** Moves the entries a release up to 0.4.7 recorded in upstream's table into LineCamp's own. */
export const adoptLegacyHistory = Effect.fn("LineCampMigrations.adoptLegacyHistory")(function* () {
  const sql = yield* SqlClient.SqlClient;
  if (!(yield* tableExists(sql, "effect_sql_migrations"))) return;
  const legacy = yield* sql<MigrationRow>`
    SELECT migration_id AS id, name FROM effect_sql_migrations
    WHERE migration_id >= ${LEGACY_FIRST_ID}
  `;
  // A mixed history is left alone; checkMigrationHistory refuses it.
  if (legacy.length === 0 || !legacy.every(isLegacy)) return;
  // Effect's migrator makes the table, so it is the same one a new database gets.
  yield* migrate({ table: TABLE, loader: Effect.succeed([]) });
  yield* sql.withTransaction(
    Effect.gen(function* () {
      const rows = yield* sql<MigrationRow & { readonly created_at: string }>`
        SELECT migration_id AS id, name, created_at FROM effect_sql_migrations
        WHERE migration_id >= ${LEGACY_FIRST_ID} ORDER BY migration_id
      `;
      if (rows.length === 0 || !rows.every(isLegacy)) return;
      for (const row of rows) {
        yield* sql`
          INSERT INTO ${sql(TABLE)} (migration_id, created_at, name)
          VALUES (${row.id - LEGACY_FIRST_ID + 1}, ${row.created_at}, ${row.name})
        `;
      }
      yield* sql`DELETE FROM effect_sql_migrations WHERE migration_id >= ${LEGACY_FIRST_ID}`;
    }),
  );
});

/** Whether a start has LineCamp migrations to run. Reads only, so it works on a read-only database. */
export const hasPending = Effect.fn("LineCampMigrations.hasPending")(function* () {
  const sql = yield* SqlClient.SqlClient;
  if (!(yield* tableExists(sql, TABLE))) return true;
  const [row] = yield* sql<{ readonly latest: number | null }>`
    SELECT MAX(migration_id) AS latest FROM ${sql(TABLE)}
  `;
  return (row?.latest ?? 0) < HEAD;
});

export const run = Effect.fn("LineCampMigrations.run")(function* (toMigrationInclusive = HEAD) {
  const executed = yield* migrate({
    table: TABLE,
    loader: Effect.succeed(
      entries
        .filter(([id]) => id <= toMigrationInclusive)
        .map(([id, name, load]) => [id, name, Effect.promise(load)]),
    ),
  });
  return executed;
});
