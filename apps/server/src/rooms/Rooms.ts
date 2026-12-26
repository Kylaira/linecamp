import { AgentProfile } from "@linecamp/contracts/agentProfile";
import { roomBackground } from "./roomBackground.ts";
import {
  Room,
  RoomCreate,
  type RoomDetail,
  RoomError,
  type RoomHistory,
  RoomHistoryInput,
  type RoomList,
  RoomListInput,
  RoomMessage,
  RoomPost,
  RoomSetArchived,
  RoomSetMember,
  RoomSetTaskProject,
} from "@linecamp/contracts/room";
import type { WorkspaceOwnerError } from "@linecamp/contracts/workspaceOwner";
import { isRoomTaskSql, parseRoomTask, withoutRoomTask } from "./roomTask.ts";
import { WorkflowInputError } from "../workflows/Workflows.ts";
import { RoomConversationStarter } from "./RoomConversationAdmission.ts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as DateTime from "effect/DateTime";
import * as SqlClient from "effect/sql/SqlClient";
import * as WorkspaceOwner from "../auth/WorkspaceOwner.ts";
import * as LiveAgentChanges from "../liveAgents/LiveAgentChanges.ts";
type Caller = Parameters<WorkspaceOwner.WorkspaceOwner["Service"]["requireWorkspaceAccess"]>[0];
type Failure = RoomError | WorkspaceOwnerError;
export class Rooms extends Context.Service<
  Rooms,
  {
    readonly create: (caller: Caller, input: RoomCreate) => Effect.Effect<Room, Failure>;
    readonly list: (caller: Caller, input: RoomListInput) => Effect.Effect<RoomList, Failure>;
    readonly get: (caller: Caller, id: string) => Effect.Effect<RoomDetail, Failure>;
    readonly post: (caller: Caller, input: RoomPost) => Effect.Effect<RoomMessage, Failure>;
    readonly history: (
      caller: Caller,
      input: RoomHistoryInput,
    ) => Effect.Effect<RoomHistory, Failure>;
    readonly setArchived: (caller: Caller, input: RoomSetArchived) => Effect.Effect<Room, Failure>;
    readonly setTaskProject: (
      caller: Caller,
      input: RoomSetTaskProject,
    ) => Effect.Effect<Room, Failure>;
    readonly setMember: (
      caller: Caller,
      input: RoomSetMember,
    ) => Effect.Effect<RoomDetail, Failure>;
  }
>()("linecamp/rooms/Rooms") {}
const decodeRoomCreate = Schema.decodeEffect(RoomCreate);
const decodeRoomPost = Schema.decodeEffect(RoomPost);
const decodeRoomListInput = Schema.decodeEffect(RoomListInput);
const decodeRoomHistoryInput = Schema.decodeEffect(RoomHistoryInput);
const decodeRoomSetArchived = Schema.decodeEffect(RoomSetArchived);
const decodeRoomSetMember = Schema.decodeEffect(RoomSetMember);
const decodeRoomSetTaskProject = Schema.decodeEffect(RoomSetTaskProject);
const encodeRoom = Schema.encodeEffect(Schema.fromJsonString(Room));
const encodeCreate = Schema.encodeEffect(Schema.fromJsonString(RoomCreate));
const encodePost = Schema.encodeEffect(Schema.fromJsonString(RoomPost));
/** A task is stored as the agent's own words, so its title is read from them here. */
const taskTitle = (answer: string) => parseRoomTask(answer)?.title ?? answer;
const withTaskTitles = (message: RoomMessage): RoomMessage => ({
  ...message,
  ...(message.agentReply?.taskTitle
    ? {
        // An agent can repeat the line that made this a task in its last message.
        text: withoutRoomTask(message.text) || message.text,
        agentReply: { ...message.agentReply, taskTitle: taskTitle(message.agentReply.taskTitle) },
      }
    : {}),
  ...(message.agentRequest
    ? {
        agentRequest: {
          ...message.agentRequest,
          recipients: message.agentRequest.recipients.map((recipient) =>
            recipient.task
              ? {
                  ...recipient,
                  task: { ...recipient.task, title: taskTitle(recipient.task.title) },
                }
              : recipient,
          ),
        },
      }
    : {}),
});
const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const conversations = yield* RoomConversationStarter;
  const liveAgentChanges = yield* LiveAgentChanges.LiveAgentChanges;
  const encodeReceipt = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
  const decodeProfile = Schema.decodeUnknownEffect(Schema.fromJsonString(AgentProfile));
  const owner = yield* WorkspaceOwner.WorkspaceOwner;
  const storage = (cause: unknown) => new RoomError({ reason: "storage_failed", cause });
  const invalid = (cause: unknown) => new RoomError({ reason: "invalid_input", cause });
  const decodeRoom = Schema.decodeUnknownEffect(Schema.fromJsonString(Room));
  const decodeStoredMessage = Schema.decodeUnknownEffect(Schema.fromJsonString(RoomMessage));
  const decodeMessage = (payload: string) =>
    decodeStoredMessage(payload).pipe(Effect.map(withTaskTitles));
  const roomSelect = sql`SELECT json_object('id',id,'title',title,'archivedAt',archived_at,'createdAt',created_at,'taskProjectId',task_project_id) AS payload FROM rooms`;
  const isTask = sql.literal(isRoomTaskSql("s"));
  const messageSelect = sql`SELECT json_object('id',id,'roomId',room_id,'sequence',sequence,'authorPrincipalId',author_principal_id,'text',text,'parentId',parent_id,'createdAt',created_at,'assignment',json(assignment_result),'agentReply',json(CASE WHEN agent_reply IS NULL THEN NULL ELSE json_set(agent_reply,'$.environmentId',(SELECT s.environment_id FROM workflow_steps s WHERE s.run_id=json_extract(agent_reply,'$.workflowRunId') AND s.thread_id=json_extract(agent_reply,'$.threadId') AND s.turn_id=json_extract(agent_reply,'$.runId') LIMIT 1)) END),'agentRequest',json((SELECT json_object('workflowRunId',c.workflow_run_id,'status',w.status,'recipients',json((SELECT json_group_array(json_object('profileId',json_extract(p.value,'$.id'),'profileName',json_extract(p.value,'$.name'),'environmentId',s.environment_id,'threadId',s.thread_id,'runId',s.turn_id,'task',json(CASE WHEN t.run_id IS NOT NULL OR ${isTask} THEN json_object('title',json_extract(s.result_json,'$'),'status',CASE WHEN t.status='completed' THEN 'done' WHEN t.status='failed' THEN 'failed' WHEN w.ended_at IS NOT NULL THEN 'cancelled' WHEN t.run_id IS NULL THEN 'queued' ELSE 'working' END,'environmentId',t.environment_id,'threadId',t.thread_id) END))) FROM json_each(c.receipt_json,'$.profiles') p LEFT JOIN workflow_steps s ON s.run_id=c.workflow_run_id AND s.name='reply/' || p.key LEFT JOIN workflow_steps t ON t.run_id=c.workflow_run_id AND t.name='task/' || p.key))) FROM room_conversations c JOIN workflow_runs w ON w.run_id=c.workflow_run_id WHERE c.message_id=room_messages.id)),'liveRequests',json((SELECT json_group_array(json_object('profileId',d.profile_id,'profileName',d.profile_name,'status',d.status,'task',json(CASE WHEN d.thread_id IS NOT NULL THEN json_object('title',d.task_title,'status',CASE d.status WHEN 'queued' THEN 'queued' WHEN 'sent' THEN 'queued' WHEN 'delivered' THEN 'working' WHEN 'replied' THEN 'done' WHEN 'cancelled' THEN 'cancelled' ELSE 'failed' END,'threadId',CASE WHEN d.run_id IS NOT NULL THEN d.thread_id END) END))) FROM (SELECT * FROM live_agent_deliveries WHERE message_id=room_messages.id ORDER BY profile_id) d))) AS payload FROM room_messages`;
  const read = Effect.fn("Rooms.read")(function* (principal: string, id: string) {
    const rows = yield* sql<{
      payload: string;
    }>`${roomSelect} WHERE id=${id} AND owner_principal_id=${principal}`;
    if (!rows[0]) return yield* new RoomError({ reason: "not_found" });
    return yield* decodeRoom(rows[0].payload).pipe(Effect.mapError(storage));
  });
  const detail = Effect.fn("Rooms.detail")(function* (principal: string, id: string) {
    const room = yield* read(principal, id);
    const members = yield* sql<{
      profile_id: string;
    }>`SELECT profile_id FROM room_members WHERE room_id=${id} ORDER BY profile_id`;
    return { room, memberIds: members.map((m) => m.profile_id) };
  });
  // Recheck live authority inside the transaction before commit/return. No caller-controlled author.
  const guarded = <A>(
    caller: Caller,
    write: boolean,
    body: (principal: string) => Effect.Effect<A, Failure | import("effect/sql/SqlError").SqlError>,
  ) =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          const scopes = write
            ? ["orchestration:operate" as const]
            : ["orchestration:read" as const];
          const authority = yield* owner.requireWorkspaceAccess(caller, scopes);
          const result = yield* body(authority.principalId);
          const current = yield* owner.requireWorkspaceAccess(caller, scopes);
          if (current.principalId !== authority.principalId)
            return yield* new RoomError({ reason: "not_found" });
          return result;
        }),
      )
      .pipe(Effect.catchTags({ SqlError: storage }));
  return Rooms.of({
    create: Effect.fn("Rooms.create")((caller, input) =>
      guarded(caller, true, (principal) =>
        Effect.gen(function* () {
          const value = yield* decodeRoomCreate(input).pipe(Effect.mapError(invalid));
          const request = yield* encodeCreate(value).pipe(Effect.mapError(storage));
          const previous = yield* sql<{
            create_request: string;
            create_result: string;
          }>`SELECT create_request,create_result FROM rooms WHERE id=${value.id} AND owner_principal_id=${principal}`;
          if (previous[0]) {
            if (previous[0].create_request !== request)
              return yield* new RoomError({ reason: "id_conflict" });
            return yield* decodeRoom(previous[0].create_result).pipe(Effect.mapError(storage));
          }
          const result = {
            ...value,
            archivedAt: null,
            createdAt: DateTime.formatIso(yield* DateTime.now),
          };
          yield* sql`INSERT INTO rooms(id,owner_principal_id,title,created_at,create_request,create_result) VALUES(${value.id},${principal},${value.title},${result.createdAt},${request},${yield* encodeRoom(result).pipe(Effect.mapError(storage))})`;
          return result;
        }),
      ),
    ),
    list: Effect.fn("Rooms.list")((caller, input) =>
      guarded(caller, false, (principal) =>
        Effect.gen(function* () {
          const value = yield* decodeRoomListInput(input).pipe(Effect.mapError(invalid));
          const rows = yield* sql<{
            payload: string;
          }>`${roomSelect} WHERE owner_principal_id=${principal} AND (${value.after} IS NULL OR id>${value.after}) ORDER BY id LIMIT 101`;
          const rooms = yield* Effect.forEach(rows.slice(0, 100), (r) =>
            decodeRoom(r.payload).pipe(Effect.mapError(storage)),
          );
          return { rooms, next: rows.length > 100 ? rooms.at(-1)!.id : null };
        }),
      ),
    ),
    get: Effect.fn("Rooms.get")((caller, id) =>
      guarded(caller, false, (principal) => detail(principal, id)),
    ),
    history: Effect.fn("Rooms.history")((caller, input) =>
      guarded(caller, false, (principal) =>
        Effect.gen(function* () {
          const value = yield* decodeRoomHistoryInput(input).pipe(Effect.mapError(invalid));
          yield* read(principal, value.roomId);
          const rows = value.latest
            ? yield* sql<{
                payload: string;
              }>`${messageSelect} WHERE room_id=${value.roomId} ORDER BY sequence DESC LIMIT 51`
            : yield* sql<{
                payload: string;
              }>`${messageSelect} WHERE room_id=${value.roomId} AND sequence>${value.after} ORDER BY sequence LIMIT 51`;
          const page = value.latest ? rows.slice(0, 50).reverse() : rows.slice(0, 50);
          const hasPrevious = value.latest
            ? rows.length > 50
            : (yield* sql`SELECT 1 FROM room_messages WHERE room_id=${value.roomId} AND sequence<=${value.after} LIMIT 1`)
                .length > 0;
          const messages = yield* Effect.forEach(page, (r) =>
            decodeMessage(r.payload).pipe(Effect.mapError(storage)),
          );
          return {
            messages,
            next: messages.at(-1)?.sequence ?? value.after,
            hasMore: !value.latest && rows.length > 50,
            hasPrevious,
          };
        }),
      ),
    ),
    post: Effect.fn("Rooms.post")(function* (caller, input) {
      const decoded = yield* decodeRoomPost(input).pipe(Effect.mapError(invalid));
      const mentionProfileIds = [...new Set(decoded.mentionProfileIds ?? [])].sort();
      const { mentionProfileIds: _mentions, ...plain } = decoded;
      const value = mentionProfileIds.length ? { ...plain, mentionProfileIds } : plain;
      const request = yield* encodePost(value).pipe(Effect.mapError(storage));
      const replay = () =>
        guarded(caller, true, (principal) =>
          Effect.gen(function* () {
            yield* read(principal, value.roomId);
            const previous = yield* sql<{
              request: string;
              room_id: string;
            }>`SELECT request,room_id FROM room_messages WHERE id=${value.id}`;
            if (!previous[0]) return undefined;
            if (previous[0].request !== request || previous[0].room_id !== value.roomId)
              return yield* new RoomError({ reason: "id_conflict" });
            const rows = yield* sql<{ payload: string }>`${messageSelect} WHERE id=${value.id}`;
            return yield* decodeMessage(rows[0]!.payload).pipe(Effect.mapError(storage));
          }),
        );
      const previous = yield* replay();
      if (previous) return previous;
      const commit = (runId?: string, createRun: Effect.Effect<void> = Effect.void) =>
        guarded(caller, true, (principal) =>
          Effect.gen(function* () {
            const existing = yield* replay();
            if (existing) return false;
            const room = yield* read(principal, value.roomId);
            if (room.archivedAt !== null) return yield* new RoomError({ reason: "archived" });
            if (value.parentId !== null) {
              const parents =
                yield* sql`SELECT id FROM room_messages WHERE id=${value.parentId} AND room_id=${room.id}`;
              if (!parents.length) return yield* new RoomError({ reason: "invalid_parent" });
            }
            // Resolve broadcast recipients under the same authority/transaction as the receipt.
            // Keep the caller's request unchanged so a replay cannot target new room members.
            const recipientIds = mentionProfileIds.length
              ? mentionProfileIds
              : (yield* sql<{
                  id: string;
                }>`SELECT p.id FROM agent_profiles p JOIN room_members m ON m.profile_id=p.id WHERE m.room_id=${room.id} AND p.owner_principal_id=${principal} AND p.archived_at IS NULL ORDER BY p.id`).map(
                  (p) => p.id,
                );
            const live = new Map(
              (yield* sql<{
                id: string;
                name: string;
              }>`SELECT p.id,p.name FROM live_agents l JOIN agent_profiles p ON p.id=l.profile_id JOIN room_members m ON m.profile_id=p.id WHERE m.room_id=${room.id} AND p.owner_principal_id=${principal} AND p.archived_at IS NULL`).map(
                (profile) => [profile.id, profile.name],
              ),
            );
            const liveIds = recipientIds.filter((id) => live.has(id));
            const startedIds = recipientIds.filter((id) => !live.has(id));
            // Only agents that LineCamp starts itself need a workflow run.
            if (runId === undefined && startedIds.length) return true;
            const profiles = [];
            for (const profileId of startedIds) {
              const rows = yield* sql<{
                payload: string;
              }>`SELECT json_object('id',p.id,'revision',p.revision,'name',p.name,'purpose',p.purpose,'environmentId',p.environment_id,'modelSelection',json(p.model_selection_json),'runtimeModeCeiling',p.runtime_mode_ceiling,'concurrency',p.concurrency,'archivedAt',p.archived_at,'createdAt',p.created_at,'updatedAt',p.updated_at) AS payload FROM agent_profiles p JOIN room_members m ON m.profile_id=p.id WHERE m.room_id=${room.id} AND p.id=${profileId} AND p.owner_principal_id=${principal} AND p.archived_at IS NULL`;
              if (!rows[0]) return yield* new RoomError({ reason: "invalid_member" });
              const profile = yield* decodeProfile(rows[0].payload).pipe(Effect.mapError(storage));
              profiles.push(profile);
            }
            const history = yield* sql<{
              author: string | null;
              connected: number;
              text: string;
            }>`SELECT COALESCE(json_extract(agent_reply,'$.profileName'),json_extract(assignment_result,'$.profileName')) AS author,COALESCE(json_extract(agent_reply,'$.workflowRunId') LIKE 'live:%',0) AS connected,text FROM room_messages WHERE room_id=${room.id} ORDER BY sequence DESC LIMIT 20`;
            const projects =
              runId === undefined
                ? []
                : yield* sql<{
                    id: string;
                    title: string;
                  }>`SELECT project_id AS id,title FROM projection_projects WHERE deleted_at IS NULL AND archived_at IS NULL ORDER BY title,project_id LIMIT 100`;
            yield* createRun;
            const now = DateTime.formatIso(yield* DateTime.now);
            yield* sql`INSERT INTO room_messages(id,room_id,author_principal_id,text,parent_id,created_at,request) VALUES(${value.id},${room.id},${principal},${value.text},${value.parentId},${now},${request})`;
            for (const profileId of liveIds)
              yield* sql`INSERT INTO live_agent_deliveries(id,message_id,room_id,profile_id,profile_name,status,created_at,updated_at) VALUES(${`${value.id}:${profileId}`},${value.id},${room.id},${profileId},${live.get(profileId)!},'queued',${now},${now})`;
            if (runId !== undefined)
              yield* sql`INSERT INTO room_conversations(message_id,workflow_run_id,receipt_json) VALUES(${value.id},${runId},${yield* encodeReceipt(
                {
                  profiles,
                  context: roomBackground(
                    history.toReversed().map((m) => ({ ...m, connected: m.connected === 1 })),
                  ),
                  text: value.text,
                  roomTitle: room.title,
                  projects,
                  projectId: room.taskProjectId ?? null,
                },
              ).pipe(Effect.mapError(storage))})`;
            return false;
          }),
        );
      if (yield* commit())
        yield* conversations.start(value.id, (runId, createRun) =>
          commit(runId, createRun).pipe(
            Effect.mapError((cause) => new WorkflowInputError({ problem: cause.message })),
            Effect.asVoid,
          ),
        );
      const posted = yield* replay();
      if (!posted) return yield* new RoomError({ reason: "storage_failed" });
      if (posted.liveRequests?.length) yield* liveAgentChanges.notify;
      return posted;
    }),
    setArchived: Effect.fn("Rooms.setArchived")((caller, input) =>
      guarded(caller, true, (principal) =>
        Effect.gen(function* () {
          const value = yield* decodeRoomSetArchived(input).pipe(Effect.mapError(invalid));
          const room = yield* read(principal, value.roomId);
          yield* sql`UPDATE rooms SET archived_at=${value.archived ? (room.archivedAt ?? DateTime.formatIso(yield* DateTime.now)) : null} WHERE id=${room.id}`;
          return yield* read(principal, room.id);
        }),
      ),
    ),
    setTaskProject: Effect.fn("Rooms.setTaskProject")((caller, input) =>
      guarded(caller, true, (principal) =>
        Effect.gen(function* () {
          const value = yield* decodeRoomSetTaskProject(input).pipe(Effect.mapError(invalid));
          const room = yield* read(principal, value.roomId);
          if (value.projectId !== null) {
            const projects =
              yield* sql`SELECT 1 FROM projection_projects WHERE project_id=${value.projectId} AND deleted_at IS NULL`;
            if (!projects.length) return yield* new RoomError({ reason: "invalid_project" });
          }
          yield* sql`UPDATE rooms SET task_project_id=${value.projectId} WHERE id=${room.id}`;
          return yield* read(principal, room.id);
        }),
      ),
    ),
    setMember: Effect.fn("Rooms.setMember")((caller, input) =>
      guarded(caller, true, (principal) =>
        Effect.gen(function* () {
          const value = yield* decodeRoomSetMember(input).pipe(Effect.mapError(invalid));
          const room = yield* read(principal, value.roomId);
          if (value.present) {
            if (room.archivedAt !== null) return yield* new RoomError({ reason: "archived" });
            const profiles =
              yield* sql`SELECT id FROM agent_profiles WHERE id=${value.profileId} AND owner_principal_id=${principal} AND archived_at IS NULL`;
            if (!profiles.length) return yield* new RoomError({ reason: "invalid_member" });
            const members =
              yield* sql`SELECT profile_id FROM room_members WHERE room_id=${room.id}`;
            if (members.length >= 100 && !members.some((m) => m.profile_id === value.profileId))
              return yield* new RoomError({ reason: "member_limit" });
            yield* sql`INSERT OR IGNORE INTO room_members(room_id,profile_id) VALUES(${room.id},${value.profileId})`;
          } else {
            yield* sql`DELETE FROM room_members WHERE room_id=${room.id} AND profile_id=${value.profileId}`;
            yield* sql`UPDATE live_agent_deliveries SET status='cancelled',updated_at=${DateTime.formatIso(yield* DateTime.now)} WHERE room_id=${room.id} AND profile_id=${value.profileId} AND status IN ('queued','sent','delivered')`;
          }
          return yield* detail(principal, room.id);
        }),
      ).pipe(Effect.tap(() => (input.present ? Effect.void : liveAgentChanges.notify))),
    ),
  });
});
export const layer = Layer.effect(Rooms, make).pipe(Layer.provide(LiveAgentChanges.layer));
