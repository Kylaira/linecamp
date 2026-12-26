import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // How many times in a row an agent may pass work to another one. 0 means agents answer people only.
  yield* sql`ALTER TABLE rooms ADD COLUMN agent_handoffs INTEGER NOT NULL DEFAULT 0`;
  // What agents said before this was turned on must not start work now.
  yield* sql`ALTER TABLE rooms ADD COLUMN agent_handoffs_after INTEGER NOT NULL DEFAULT 0`;
  // NULL until the server has read an agent's message for the agents it names.
  yield* sql`ALTER TABLE room_messages ADD COLUMN handoff TEXT`;
  // The person's message that all of this work goes back to, and how many agents passed it on.
  yield* sql`ALTER TABLE room_messages ADD COLUMN chain_id TEXT`;
  yield* sql`ALTER TABLE room_messages ADD COLUMN chain_hop INTEGER NOT NULL DEFAULT 0`;
  // Both are kept on that first message only.
  yield* sql`ALTER TABLE room_messages ADD COLUMN chain_continued INTEGER NOT NULL DEFAULT 0`;
  yield* sql`ALTER TABLE room_messages ADD COLUMN chain_stopped_at TEXT`;
  yield* sql`CREATE INDEX room_messages_unread_handoffs ON room_messages(room_id, sequence)
    WHERE agent_reply IS NOT NULL AND handoff IS NULL`;
  yield* sql`CREATE INDEX room_messages_chain ON room_messages(chain_id) WHERE chain_id IS NOT NULL`;
  yield* sql`CREATE INDEX room_messages_answers ON room_messages(parent_id) WHERE parent_id IS NOT NULL`;

  // An answer's ID holds the ID of the message it answers. When agents answer each other that ID
  // would grow past what a client accepts, so an answer to a long one is named after its run.
  const answerId = sql.literal(
    `'room-reply:' || printf('%0128d',0) || ':' ||
      CASE WHEN length(c.message_id) <= 128 THEN c.message_id ELSE c.workflow_run_id END || ':' || p.key`,
  );
  // The same rule as parseRoomTask, as in migration 186.
  const isTask = (step: string) =>
    sql.literal(`COALESCE(json_type(${step}.result_json)='text' AND instr(
      char(10) || replace(replace(json_extract(${step}.result_json,'$'),'*',''),'\`',''),
      char(10) || 'TASK:') BETWEEN 1 AND 200, 0)`);
  yield* sql`DROP TRIGGER room_conversation_completed`;
  yield* sql`CREATE TRIGGER room_conversation_completed AFTER UPDATE OF status ON workflow_runs
    WHEN NEW.status IN ('completed','stopped','skipped','cancelled') AND NEW.ended_at IS NOT NULL
    BEGIN
      INSERT OR IGNORE INTO room_messages(id,room_id,author_principal_id,text,parent_id,created_at,request,agent_reply)
      SELECT ${answerId},
        m.room_id,m.author_principal_id,
        COALESCE(json_extract(NEW.result_json,'$[' || p.key || '].text'),
          CASE WHEN t.status='completed' AND json_type(t.result_json)='text' THEN json_extract(t.result_json,'$') END,
          CASE WHEN s.status='completed' AND json_type(s.result_json)='text' AND NOT ${isTask("s")} THEN json_extract(s.result_json,'$') END,
          NULLIF(NEW.detail,''),'Reply ' || NEW.status),
        m.id,NEW.ended_at,'',
        json_object('profileId',json_extract(p.value,'$.id'),'profileName',json_extract(p.value,'$.name'),
          'workflowRunId',NEW.run_id,
          'threadId',COALESCE(t.thread_id,s.thread_id),
          'runId',CASE WHEN t.thread_id IS NULL THEN s.turn_id ELSE t.turn_id END,
          'taskTitle',CASE WHEN ${isTask("s")} THEN json_extract(s.result_json,'$') END,
          'status',COALESCE(json_extract(NEW.result_json,'$[' || p.key || '].status'),
            CASE WHEN t.status='completed' AND json_type(t.result_json)='text' THEN 'completed' END,
            CASE WHEN s.status='completed' AND json_type(s.result_json)='text' AND NOT ${isTask("s")} THEN 'completed' END,
            NEW.status))
      FROM room_conversations c JOIN room_messages m ON m.id=c.message_id,
        json_each(c.receipt_json,'$.profiles') p
      LEFT JOIN workflow_steps s ON s.run_id=NEW.run_id AND s.name='reply/' || p.key
      LEFT JOIN workflow_steps t ON t.run_id=NEW.run_id AND t.name='task/' || p.key
      WHERE c.workflow_run_id=NEW.run_id;
    END`;
  yield* sql`DROP TRIGGER room_conversation_reply`;
  yield* sql`CREATE TRIGGER room_conversation_reply AFTER UPDATE OF status,result_json ON workflow_steps
    WHEN NEW.status='completed' AND NEW.ended_at IS NOT NULL AND json_type(NEW.result_json)='text'
      AND (NEW.name LIKE 'task/%' OR NOT ${isTask("NEW")})
    BEGIN
      INSERT OR IGNORE INTO room_messages(id,room_id,author_principal_id,text,parent_id,created_at,request,agent_reply)
      SELECT ${answerId},
        m.room_id,m.author_principal_id,json_extract(NEW.result_json,'$'),m.id,NEW.ended_at,'',
        json_object('profileId',json_extract(p.value,'$.id'),'profileName',json_extract(p.value,'$.name'),
          'workflowRunId',NEW.run_id,'threadId',NEW.thread_id,'runId',NEW.turn_id,
          'taskTitle',CASE WHEN NEW.name LIKE 'task/%' THEN (SELECT json_extract(s.result_json,'$')
            FROM workflow_steps s WHERE s.run_id=NEW.run_id AND s.name='reply/' || p.key) END,
          'status','completed')
      FROM room_conversations c JOIN room_messages m ON m.id=c.message_id,
        json_each(c.receipt_json,'$.profiles') p
      WHERE c.workflow_run_id=NEW.run_id AND NEW.name IN ('reply/' || p.key,'task/' || p.key);
    END`;
});
