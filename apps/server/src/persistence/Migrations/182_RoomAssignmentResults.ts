import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE room_messages ADD COLUMN assignment_id TEXT REFERENCES agent_assignments(id)`;
  yield* sql`ALTER TABLE room_messages ADD COLUMN assignment_result TEXT`;
  yield* sql`CREATE UNIQUE INDEX room_assignment_result ON room_messages(assignment_id)`;
  // Event IDs exceed the 128-character RoomPost ID limit, including for pre-migration posts.
  // The fixed namespace padding is opaque and prevents a caller from preclaiming an event ID.
  // The workflow terminal write and its room event commit together. No caller or provider
  // can supply a result; the accepted assignment and durable workflow row are the sources.
  yield* sql`CREATE TRIGGER room_assignment_completed AFTER UPDATE OF status ON workflow_runs
    WHEN NEW.status IN ('completed','stopped','skipped','cancelled') AND NEW.ended_at IS NOT NULL
    BEGIN
      INSERT INTO room_messages(id,room_id,author_principal_id,text,parent_id,created_at,request,assignment_id,assignment_result)
      SELECT 'assignment-result:' || printf('%0128d',0) || ':' || a.id,a.room_id,a.owner_principal_id,
        json_extract(a.receipt_json,'$.task.outcome'),NULL,NEW.ended_at,'',a.id,
        json_object('assignmentId',a.id,'workflowRunId',a.workflow_run_id,
          'profileName',json_extract(a.receipt_json,'$.profile.name'),'status',NEW.status,'verdict',CASE WHEN NEW.status='completed' AND json_extract(NEW.result_json,'$.verdict') IN ('passed','failed') THEN json_extract(NEW.result_json,'$.verdict') ELSE NULL END)
      FROM agent_assignments a WHERE a.workflow_run_id=NEW.run_id AND a.room_id IS NOT NULL
      ON CONFLICT(assignment_id) DO NOTHING;
    END`;
  yield* sql`INSERT INTO room_messages(id,room_id,author_principal_id,text,parent_id,created_at,request,assignment_id,assignment_result)
    SELECT 'assignment-result:' || printf('%0128d',0) || ':' || a.id,a.room_id,a.owner_principal_id,
      json_extract(a.receipt_json,'$.task.outcome'),NULL,w.ended_at,'',a.id,
      json_object('assignmentId',a.id,'workflowRunId',a.workflow_run_id,
        'profileName',json_extract(a.receipt_json,'$.profile.name'),'status',w.status,'verdict',CASE WHEN w.status='completed' AND json_extract(w.result_json,'$.verdict') IN ('passed','failed') THEN json_extract(w.result_json,'$.verdict') ELSE NULL END)
    FROM agent_assignments a JOIN workflow_runs w ON w.run_id=a.workflow_run_id
    WHERE a.room_id IS NOT NULL AND w.ended_at IS NOT NULL
      AND w.status IN ('completed','stopped','skipped','cancelled')
    ORDER BY w.ended_at,a.id`;
});
