import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // The same rule as parseRoomTask: a TASK line of its own near the start of the answer.
  const isTask = (step: string) =>
    sql.literal(`COALESCE(json_type(${step}.result_json)='text' AND instr(
      char(10) || replace(replace(json_extract(${step}.result_json,'$'),'*',''),'\`',''),
      char(10) || 'TASK:') BETWEEN 1 AND 200, 0)`);

  yield* sql`ALTER TABLE rooms ADD COLUMN task_project_id TEXT`;

  // A connected agent can also get messages from a thread, which have no room message.
  yield* sql`CREATE TABLE live_agent_deliveries_next (
    id TEXT PRIMARY KEY,
    message_id TEXT REFERENCES room_messages(id),
    room_id TEXT REFERENCES rooms(id),
    profile_id TEXT NOT NULL REFERENCES live_agents(profile_id),
    profile_name TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('queued','sent','delivered','replied','failed','expired','cancelled')),
    created_at TEXT NOT NULL,
    claimed_at TEXT,
    updated_at TEXT NOT NULL,
    prompt TEXT,
    task_title TEXT,
    thread_id TEXT,
    run_id TEXT,
    answer TEXT,
    UNIQUE(message_id, profile_id),
    CHECK((message_id IS NULL) = (room_id IS NULL)),
    CHECK(message_id IS NOT NULL OR (prompt IS NOT NULL AND thread_id IS NOT NULL))
  )`;
  yield* sql`INSERT INTO live_agent_deliveries_next(id,message_id,room_id,profile_id,profile_name,status,created_at,claimed_at,updated_at)
    SELECT id,message_id,room_id,profile_id,profile_name,status,created_at,claimed_at,updated_at FROM live_agent_deliveries`;
  yield* sql`DROP TABLE live_agent_deliveries`;
  yield* sql`ALTER TABLE live_agent_deliveries_next RENAME TO live_agent_deliveries`;
  yield* sql`CREATE INDEX live_agent_deliveries_open ON live_agent_deliveries(profile_id, status, created_at)`;
  yield* sql`CREATE INDEX live_agent_deliveries_thread ON live_agent_deliveries(thread_id) WHERE thread_id IS NOT NULL`;

  yield* sql`DROP TRIGGER room_conversation_completed`;
  yield* sql`CREATE TRIGGER room_conversation_completed AFTER UPDATE OF status ON workflow_runs
    WHEN NEW.status IN ('completed','stopped','skipped','cancelled') AND NEW.ended_at IS NOT NULL
    BEGIN
      INSERT OR IGNORE INTO room_messages(id,room_id,author_principal_id,text,parent_id,created_at,request,agent_reply)
      SELECT 'room-reply:' || printf('%0128d',0) || ':' || c.message_id || ':' || p.key,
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
      SELECT 'room-reply:' || printf('%0128d',0) || ':' || c.message_id || ':' || p.key,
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
