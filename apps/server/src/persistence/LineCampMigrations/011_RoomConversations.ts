import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE room_conversations (
    message_id TEXT PRIMARY KEY REFERENCES room_messages(id),
    workflow_run_id TEXT NOT NULL UNIQUE REFERENCES workflow_runs(run_id),
    receipt_json TEXT NOT NULL
  )`;
  yield* sql`ALTER TABLE room_messages ADD COLUMN agent_reply TEXT`;
  yield* sql`CREATE TRIGGER room_conversation_completed AFTER UPDATE OF status ON workflow_runs
    WHEN NEW.status IN ('completed','stopped','skipped','cancelled') AND NEW.ended_at IS NOT NULL
    BEGIN
      INSERT OR IGNORE INTO room_messages(id,room_id,author_principal_id,text,parent_id,created_at,request,agent_reply)
      SELECT 'room-reply:' || printf('%0128d',0) || ':' || c.message_id || ':' || p.key,
        m.room_id,m.author_principal_id,
        COALESCE(json_extract(NEW.result_json,'$[' || p.key || '].text'),CASE WHEN s.status='completed' AND json_type(s.result_json)='text' THEN json_extract(s.result_json,'$') END,NULLIF(NEW.detail,''),'Reply ' || NEW.status),
        m.id,NEW.ended_at,'',
        json_object('profileId',json_extract(p.value,'$.id'),'profileName',json_extract(p.value,'$.name'),
          'workflowRunId',NEW.run_id,'threadId',s.thread_id,'runId',s.turn_id,
          'status',COALESCE(json_extract(NEW.result_json,'$[' || p.key || '].status'),CASE WHEN s.status='completed' AND json_type(s.result_json)='text' THEN 'completed' END,NEW.status))
      FROM room_conversations c JOIN room_messages m ON m.id=c.message_id,
        json_each(c.receipt_json,'$.profiles') p
      LEFT JOIN workflow_steps s ON s.run_id=NEW.run_id AND s.name='reply/' || p.key
      WHERE c.workflow_run_id=NEW.run_id;
    END`;
  yield* sql`CREATE TRIGGER room_conversation_reply AFTER UPDATE OF status,result_json ON workflow_steps
    WHEN NEW.status='completed' AND NEW.ended_at IS NOT NULL AND json_type(NEW.result_json)='text'
    BEGIN
      INSERT OR IGNORE INTO room_messages(id,room_id,author_principal_id,text,parent_id,created_at,request,agent_reply)
      SELECT 'room-reply:' || printf('%0128d',0) || ':' || c.message_id || ':' || p.key,
        m.room_id,m.author_principal_id,json_extract(NEW.result_json,'$'),m.id,NEW.ended_at,'',
        json_object('profileId',json_extract(p.value,'$.id'),'profileName',json_extract(p.value,'$.name'),
          'workflowRunId',NEW.run_id,'threadId',NEW.thread_id,'runId',NEW.turn_id,'status','completed')
      FROM room_conversations c JOIN room_messages m ON m.id=c.message_id,
        json_each(c.receipt_json,'$.profiles') p
      WHERE c.workflow_run_id=NEW.run_id AND NEW.name='reply/' || p.key;
    END`;
});
