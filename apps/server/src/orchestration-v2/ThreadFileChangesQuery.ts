import {
  OrchestrationV2FileChangeDetail,
  OrchestrationV2FileOperation,
  OrchestrationV2GetThreadFileChangesError,
  type OrchestrationV2AgentFileChange,
  type OrchestrationV2FolderFileChange,
  type OrchestrationV2GetThreadFileChangesInput,
  type OrchestrationV2ThreadFileChanges,
} from "@linecamp/contracts/orchestrationV2";
import { ThreadId } from "@linecamp/contracts/baseSchemas";
import { ModelSelection } from "@linecamp/contracts/modelSelection";
import * as NodeSqliteClient from "@linecamp/shared/nodeSqliteClient";
import { fileChangeDetailOperation } from "@linecamp/shared/toolActivity";
import * as NodeOS from "node:os";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { shellFileWrites } from "./shellFileWrites.ts";

/** Which files a thread and the subagents below it changed, read on demand. */
export class ThreadFileChangesQuery extends Context.Service<
  ThreadFileChangesQuery,
  {
    readonly getThreadFileChanges: (
      input: OrchestrationV2GetThreadFileChangesInput,
    ) => Effect.Effect<OrchestrationV2ThreadFileChanges, OrchestrationV2GetThreadFileChangesError>;
  }
>()("linecamp/orchestration-v2/ThreadFileChangesQuery") {}

// A list nobody reads to the end; the counts still cover everything that was read.
const FILES_SHOWN = 500;
// Bounds what one read of a very long family can cost; the newest changes win.
const EDITS_READ = 20_000;
const COMMANDS_READ = 5_000;
const FOLDER_FILES_READ = 5_000;

const FileChangeRow = Schema.Struct({
  thread_id: Schema.String,
  updated_at: Schema.String,
  file_name: Schema.String,
  operation: Schema.NullOr(OrchestrationV2FileOperation),
  changes: Schema.NullOr(Schema.fromJsonString(Schema.Array(OrchestrationV2FileChangeDetail))),
});
const decodeFileChangeRows = Schema.decodeUnknownEffect(Schema.Array(FileChangeRow));

const CommandRow = Schema.Struct({
  thread_id: Schema.String,
  updated_at: Schema.String,
  status: Schema.String,
  input: Schema.String,
  keeps_folder: Schema.Number,
});
const decodeCommandRows = Schema.decodeUnknownEffect(Schema.Array(CommandRow));

const FolderFileRow = Schema.Struct({
  folder: Schema.String,
  file_path: Schema.NonEmptyString,
  changed_at: Schema.String,
  thread_ids: Schema.fromJsonString(Schema.Array(ThreadId)),
});
const decodeFolderFileRows = Schema.decodeUnknownEffect(Schema.Array(FolderFileRow));

// A model saved in a shape this version cannot read is left out rather than failing the list.
const decodeModelSelection = Schema.decodeUnknownOption(Schema.fromJsonString(ModelSelection));

const SCRATCH_FOLDERS = ["/dev", "/proc", "/tmp", "/private/tmp", "/var/tmp", NodeOS.tmpdir()];
const isScratch = (file: string) => SCRATCH_FOLDERS.some((folder) => file.startsWith(`${folder}/`));

interface FamilyRow {
  readonly thread_id: string;
  readonly title: string;
  readonly parent_id: string | null;
  readonly relationship: string | null;
  readonly folder: string | null;
  readonly model_selection: string | null;
}

/** The asked-for thread, then everything it started, each parent before its children. */
function descendants(rows: ReadonlyArray<FamilyRow>, rootId: string) {
  const root = rows.find((row) => row.thread_id === rootId);
  if (root === undefined) return [];
  const byParent = new Map<string, FamilyRow[]>();
  for (const row of rows) {
    // A fork is its own conversation, on the map too.
    if (row.parent_id === null || row.relationship === "fork") continue;
    const siblings = byParent.get(row.parent_id);
    if (siblings) siblings.push(row);
    else byParent.set(row.parent_id, [row]);
  }
  const found: Array<{ readonly row: FamilyRow; readonly depth: number }> = [];
  const seen = new Set<string>();
  const visit = (row: FamilyRow, depth: number) => {
    if (seen.has(row.thread_id)) return;
    seen.add(row.thread_id);
    found.push({ row, depth });
    for (const child of byParent.get(row.thread_id) ?? []) visit(child, depth + 1);
  };
  visit(root, 0);
  return found;
}

/** What two changes of one file, oldest first, add up to. */
function combineOperations(
  earlier: OrchestrationV2FileOperation | undefined,
  later: OrchestrationV2FileOperation | undefined,
) {
  return earlier === "create" && (later === "edit" || later === undefined)
    ? earlier
    : (later ?? earlier);
}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const path = yield* Path.Path;

  const readFamily = (threadId: ThreadId) => sql<FamilyRow>`
    SELECT
      t.thread_id,
      t.title,
      json_extract(t.payload_json, '$.lineage.parentThreadId') AS parent_id,
      json_extract(t.payload_json, '$.lineage.relationshipToParent') AS relationship,
      COALESCE(json_extract(t.payload_json, '$.worktreePath'), p.workspace_root) AS folder,
      json_extract(t.payload_json, '$.modelSelection') AS model_selection
    FROM orchestration_v2_projection_threads t
    LEFT JOIN projection_projects p ON p.project_id = t.project_id
    WHERE CASE WHEN json_valid(t.payload_json)
        THEN json_extract(t.payload_json, '$.lineage.rootThreadId') END = (
          SELECT json_extract(payload_json, '$.lineage.rootThreadId')
          FROM orchestration_v2_projection_threads
          WHERE thread_id = ${threadId}
        )
      AND t.deleted_at IS NULL
    ORDER BY t.created_at, t.thread_id
  `;

  // Diffs stay in the database: only the paths are read.
  const readEdits = (threadIds: ReadonlyArray<string>) => sql`
    SELECT
      i.thread_id,
      i.updated_at,
      json_extract(i.payload_json, '$.fileName') AS file_name,
      json_extract(i.payload_json, '$.operation') AS operation,
      json_extract(i.payload_json, '$.changes') AS changes
    FROM orchestration_v2_projection_turn_items i
    LEFT JOIN orchestration_v2_projection_runs r ON r.run_id = i.run_id
    WHERE i.thread_id IN ${sql.in(threadIds)}
      AND i.type = 'file_change'
      AND i.status = 'completed'
      AND r.status IS NOT 'rolled_back'
    ORDER BY i.updated_at DESC, i.ordinal DESC
    LIMIT ${EDITS_READ}
  `;

  // A failed command still wrote what its earlier steps wrote.
  const readCommands = (threadIds: ReadonlyArray<string>) => sql`
    SELECT
      i.thread_id,
      i.updated_at,
      i.status,
      json_extract(i.payload_json, '$.input') AS input,
      -- Claude's own shell stays where the last command left it; its subagents' shells, which
      -- have no run, and the other agents' start over each time.
      i.run_id IS NOT NULL
        AND json_extract(i.payload_json, '$.nativeItemRef.driver') IS 'claudeAgent' AS keeps_folder
    FROM orchestration_v2_projection_turn_items i
    LEFT JOIN orchestration_v2_projection_runs r ON r.run_id = i.run_id
    WHERE i.thread_id IN ${sql.in(threadIds)}
      AND i.type = 'command_execution'
      AND i.status IN ('completed', 'failed')
      AND r.status IS NOT 'rolled_back'
    ORDER BY i.updated_at DESC, i.ordinal DESC
    LIMIT ${COMMANDS_READ}
  `;

  const readFolderFiles = (threadIds: ReadonlyArray<string>) => sql`
    SELECT
      json_extract(s.payload_json, '$.cwd') AS folder,
      json_extract(f.value, '$.path') AS file_path,
      MAX(c.captured_at) AS changed_at,
      json_group_array(DISTINCT c.thread_id) AS thread_ids
    FROM orchestration_v2_projection_checkpoints c
    JOIN orchestration_v2_projection_checkpoint_scopes s ON s.scope_id = c.scope_id
    LEFT JOIN orchestration_v2_projection_runs r ON r.run_id = c.run_id
    JOIN json_each(c.payload_json, '$.files') f
    WHERE c.thread_id IN ${sql.in(threadIds)}
      AND c.status = 'ready'
      AND r.status IS NOT 'rolled_back'
    GROUP BY folder, file_path
    ORDER BY changed_at DESC, file_path
    LIMIT ${FOLDER_FILES_READ}
  `;

  const getThreadFileChanges = Effect.fn("ThreadFileChangesQuery.getThreadFileChanges")(
    function* (input: OrchestrationV2GetThreadFileChangesInput) {
      const family = descendants(yield* readFamily(input.threadId), input.threadId);
      if (family.length === 0) return { agents: [], folderFiles: [], folderFileCount: 0 };
      const threadIds = family.map(({ row }) => row.thread_id);
      const edits = yield* decodeFileChangeRows(yield* readEdits(threadIds));
      // Only POSIX shell text is understood.
      const commands =
        path.sep === "/" ? yield* decodeCommandRows(yield* readCommands(threadIds)) : [];
      const folderRows = yield* decodeFolderFileRows(yield* readFolderFiles(threadIds));

      const folders = new Map(family.map(({ row }) => [row.thread_id, row.folder]));
      const byThread = new Map<string, Map<string, OrchestrationV2AgentFileChange>>();
      const reported = new Set<string>();
      const absolute = (threadId: string, file: string) => {
        const folder = folders.get(threadId) ?? null;
        return folder === null ? file : path.resolve(folder, file);
      };
      const record = (
        source: { readonly thread_id: string; readonly updated_at: string },
        file: string,
        change: { readonly operation?: OrchestrationV2FileOperation; readonly byCommand: boolean },
      ) => {
        reported.add(file);
        let files = byThread.get(source.thread_id);
        if (files === undefined) byThread.set(source.thread_id, (files = new Map()));
        const earlier = files.get(file);
        const operation = combineOperations(earlier?.operation, change.operation);
        const byCommand = change.byCommand && (earlier === undefined || earlier.byCommand === true);
        files.set(file, {
          path: file,
          ...(operation === undefined ? {} : { operation }),
          ...(byCommand ? { byCommand } : {}),
          edits: (earlier?.edits ?? 0) + 1,
          changedAt: source.updated_at,
        });
      };
      const recordEdit = (edit: (typeof edits)[number]) => {
        if (!edit.changes?.length) {
          return record(edit, absolute(edit.thread_id, edit.file_name), {
            ...(edit.operation === null ? {} : { operation: edit.operation }),
            byCommand: false,
          });
        }
        for (const change of edit.changes) {
          if (change.oldPath) reported.add(absolute(edit.thread_id, change.oldPath));
          const operation = fileChangeDetailOperation(change);
          record(edit, absolute(edit.thread_id, change.path), {
            ...(operation === undefined ? {} : { operation }),
            byCommand: false,
          });
        }
      };
      const shellFolders = new Map<string, string | null>();
      const recordCommand = (command: (typeof commands)[number]) => {
        const folder = folders.get(command.thread_id) ?? null;
        const start = shellFolders.has(command.thread_id)
          ? shellFolders.get(command.thread_id)!
          : folder;
        const inShell = (file: string) =>
          path.isAbsolute(file) ? path.normalize(file) : start && path.resolve(start, file);
        const shell = shellFileWrites(command.input);
        if (command.keeps_folder === 1 && command.status === "completed") {
          const end = shell.folder === null ? null : inShell(shell.folder);
          // Claude goes back to the start when a command ends outside the agent's folder.
          const outside = end && folder !== null && end !== folder && !end.startsWith(`${folder}/`);
          shellFolders.set(command.thread_id, outside ? folder : end);
        }
        const files = new Map<string, boolean>();
        for (const write of shell.writes) {
          const file = inShell(write.path);
          if (file === null || file === "") continue;
          // Logs and scratch files, unless the agent's own folder is there.
          if (isScratch(file) && !(folder !== null && file.startsWith(`${folder}/`))) continue;
          files.set(file, (files.get(file) ?? true) && write.inPlace);
        }
        for (const [file, inPlace] of files) {
          record(command, file, { ...(inPlace ? { operation: "edit" } : {}), byCommand: true });
        }
      };
      const oldestFirst = [
        ...edits.map((edit) => ({ at: edit.updated_at, record: () => recordEdit(edit) })),
        ...commands.map((command) => ({
          at: command.updated_at,
          record: () => recordCommand(command),
        })),
      ].toSorted((left, right) => (left.at < right.at ? -1 : left.at > right.at ? 1 : 0));
      for (const change of oldestFirst) change.record();

      // Git names files from the repository's top, which can be above the folder it ran in.
      const isReported = (folder: string, file: string) => {
        for (let top = folder; ; top = path.dirname(top)) {
          if (reported.has(path.join(top, file))) return true;
          if (path.dirname(top) === top) return false;
        }
      };
      const folderFiles = folderRows
        .filter((row) => !isReported(row.folder, row.file_path))
        .map((row): OrchestrationV2FolderFileChange => ({
          path: row.file_path,
          folder: row.folder,
          changedAt: row.changed_at,
          duringThreadIds: row.thread_ids,
        }));

      return {
        agents: family.map(({ row, depth }) => {
          const files = [...(byThread.get(row.thread_id)?.values() ?? [])];
          const modelSelection = Option.getOrUndefined(decodeModelSelection(row.model_selection));
          return {
            threadId: ThreadId.make(row.thread_id),
            title: row.title,
            depth,
            folder: row.folder,
            ...(modelSelection === undefined ? {} : { modelSelection }),
            // The newest are kept, then shown by path so a refresh does not shuffle them.
            files: files
              .toSorted((left, right) => (left.changedAt < right.changedAt ? 1 : -1))
              .slice(0, FILES_SHOWN)
              .toSorted((left, right) => (left.path < right.path ? -1 : 1)),
            fileCount: files.length,
          };
        }),
        folderFiles: folderFiles
          .slice(0, FILES_SHOWN)
          .toSorted((left, right) => (left.path < right.path ? -1 : 1)),
        folderFileCount: folderFiles.length,
      } satisfies OrchestrationV2ThreadFileChanges;
    },
    NodeSqliteClient.readOnly,
    (effect, input) =>
      effect.pipe(
        Effect.mapError(
          (cause) =>
            new OrchestrationV2GetThreadFileChangesError({ threadId: input.threadId, cause }),
        ),
      ),
  );

  return ThreadFileChangesQuery.of({ getThreadFileChanges });
});

export const layer = Layer.effect(ThreadFileChangesQuery, make);
