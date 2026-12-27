import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // An agent that opens its room is found by its thread. The index from migration 147 starts with the
  // run, so finding a thread would read every step.
  yield* sql`CREATE INDEX workflow_steps_by_thread ON workflow_steps(thread_id) WHERE thread_id IS NOT NULL`;
});
