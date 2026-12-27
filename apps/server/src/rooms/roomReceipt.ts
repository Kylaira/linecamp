import { AgentProfile } from "@linecamp/contracts/agentProfile";
import { RoomError } from "@linecamp/contracts/room";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";

import { roomBackground } from "./roomBackground.ts";

const decodeProfile = Schema.decodeUnknownEffect(Schema.fromJsonString(AgentProfile));
const encodeReceipt = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const storage = (cause: unknown) => new RoomError({ reason: "storage_failed", cause });

/** Everyone in a room who can still answer, and whether they run outside LineCamp. */
export const roomAgents = (sql: SqlClient.SqlClient, roomId: string) =>
  sql<{ id: string; name: string; live: number }>`
    SELECT p.id, p.name, l.profile_id IS NOT NULL AS live FROM room_members m
    JOIN agent_profiles p ON p.id = m.profile_id LEFT JOIN live_agents l ON l.profile_id = p.id
    WHERE m.room_id = ${roomId} AND p.archived_at IS NULL ORDER BY p.name, p.id`;

/** Another agent's message to an agent, and the person's message that its work goes back to. */
export interface RoomSender {
  readonly name: string;
  readonly request: string;
}

/** Everything the agents that LineCamp starts are told about a room message, fixed when it is accepted. */
export const writeRoomReceipt = Effect.fn("roomReceipt.write")(function* (
  sql: SqlClient.SqlClient,
  input: {
    readonly messageId: string;
    readonly runId: string;
    readonly principalId: string;
    readonly profileIds: ReadonlyArray<string>;
    readonly from?: RoomSender;
  },
) {
  const [message] = yield* sql<{
    text: string;
    sequence: number;
    hop: number;
    roomId: string;
    title: string;
    projectId: string | null;
    handoffs: number;
  }>`SELECT m.text, m.sequence, m.chain_hop AS hop, r.id AS "roomId", r.title,
      r.task_project_id AS "projectId", r.agent_handoffs * (COALESCE(origin.chain_continued, 0) + 1) AS handoffs
    FROM room_messages m JOIN rooms r ON r.id = m.room_id
    LEFT JOIN room_messages origin ON origin.id = m.chain_id WHERE m.id = ${input.messageId}`;
  if (!message) return yield* new RoomError({ reason: "not_found" });
  const profiles = [];
  for (const profileId of input.profileIds) {
    const rows = yield* sql<{
      payload: string;
    }>`SELECT json_object('id',p.id,'revision',p.revision,'name',p.name,'purpose',p.purpose,'environmentId',p.environment_id,'modelSelection',json(p.model_selection_json),'runtimeModeCeiling',p.runtime_mode_ceiling,'concurrency',p.concurrency,'archivedAt',p.archived_at,'createdAt',p.created_at,'updatedAt',p.updated_at) AS payload FROM agent_profiles p JOIN room_members m ON m.profile_id=p.id WHERE m.room_id=${message.roomId} AND p.id=${profileId} AND p.owner_principal_id=${input.principalId} AND p.archived_at IS NULL`;
    if (!rows[0]) return yield* new RoomError({ reason: "invalid_member" });
    profiles.push(yield* decodeProfile(rows[0].payload).pipe(Effect.mapError(storage)));
  }
  const history = yield* sql<{
    author: string | null;
    connected: number;
    text: string;
  }>`SELECT COALESCE(json_extract(agent_reply,'$.profileName'),json_extract(assignment_result,'$.profileName')) AS author,COALESCE(json_extract(agent_reply,'$.workflowRunId') LIKE 'live:%',0) AS connected,text FROM room_messages WHERE room_id=${message.roomId} AND sequence<${message.sequence} ORDER BY sequence DESC LIMIT 20`;
  const projects = yield* sql<{
    id: string;
    title: string;
  }>`SELECT project_id AS id,title FROM projection_projects WHERE deleted_at IS NULL AND archived_at IS NULL ORDER BY title,project_id LIMIT 100`;
  const agents = message.hop < message.handoffs ? yield* roomAgents(sql, message.roomId) : [];
  const receipt = yield* encodeReceipt({
    profiles,
    context: roomBackground(
      history.toReversed().map((m) => ({ ...m, connected: m.connected === 1 })),
    ),
    text: message.text,
    roomTitle: message.title,
    projects,
    projectId: message.projectId,
    ...(input.from ? { from: input.from } : {}),
    ...(agents.length > 1 ? { agents: agents.map((agent) => agent.name) } : {}),
  }).pipe(Effect.mapError(storage));
  yield* sql`INSERT INTO room_conversations(message_id,workflow_run_id,receipt_json) VALUES(${input.messageId},${input.runId},${receipt})`;
});
