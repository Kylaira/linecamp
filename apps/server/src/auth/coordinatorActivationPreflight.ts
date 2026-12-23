import { heldHooksActivationBlocker } from "../relay/heldHooksActivationBlocker.ts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { ServerOwnershipLease } from "../serverOwnership.ts";
import * as CoordinatorPolicy from "./CoordinatorPolicy.ts";

const encodeBlockers = Schema.encodeEffect(Schema.fromJsonString(Schema.Array(Schema.String)));

// This runs before recovery; SQL reads describe work that recovery would otherwise mutate.
export const coordinatorActivationPreflight = Effect.fn("CoordinatorActivation.preflight")(
  function* () {
    const policy = yield* CoordinatorPolicy.CoordinatorPolicy;
    const sql = yield* SqlClient.SqlClient;
    const initial = yield* policy.status;
    const lease = yield* ServerOwnershipLease;
    const firstInspection = lease ? yield* lease.beginStartupInspection : false;
    if (!initial.pending)
      return yield* policy.requireNewWorkAllowed.pipe(
        Effect.as(true),
        Effect.catchTags({ AutomaticRootDisabled: () => Effect.succeed(false) }),
      );
    const inspect = Effect.gen(function* () {
      if (!lease) return ["ownership_required"];
      if (!firstInspection) return ["restart_required"];
      yield* lease.assertHeld;
      return yield* sql.withTransaction(
        Effect.gen(function* () {
          const [pending] = yield* sql<{
            requested_pid: string;
            inspected_pid: string | null;
            proposed_epoch: string;
          }>`SELECT CAST(requested_pid AS TEXT) AS requested_pid, CAST(inspected_pid AS TEXT) AS inspected_pid, proposed_epoch FROM coordinator_activation WHERE singleton = 1`;
          // PID reuse conservatively requires reversal and a fresh request; it never enables in-process.
          if (
            !pending ||
            Number(pending.requested_pid) === lease.pid ||
            Number(pending.inspected_pid) === lease.pid
          )
            return ["restart_required"];
          yield* sql`UPDATE coordinator_activation SET inspected_pid = ${lease.pid} WHERE singleton = 1`;
          const blockers = yield* sql<{ category: string }>`
        SELECT 'workflows' AS category WHERE EXISTS (SELECT 1 FROM workflow_runs WHERE ended_at IS NULL)
        UNION ALL SELECT 'workflow_cancellation' WHERE EXISTS (
          SELECT 1 FROM workflow_steps s JOIN workflow_runs r ON r.run_id = s.run_id
          WHERE r.status = 'cancelled' AND s.status = 'running')
        UNION ALL SELECT 'provider_work' WHERE EXISTS (SELECT 1 FROM orchestration_v2_projection_runs WHERE status IN ('preparing', 'queued', 'starting', 'running', 'waiting'))
        UNION ALL SELECT 'provider_sessions' WHERE EXISTS (SELECT 1 FROM orchestration_v2_projection_provider_sessions WHERE status NOT IN ('stopped', 'error'))
        UNION ALL SELECT 'provider_threads' WHERE EXISTS (SELECT 1 FROM orchestration_v2_projection_provider_threads WHERE status = 'active')
        UNION ALL SELECT 'provider_turns' WHERE EXISTS (SELECT 1 FROM orchestration_v2_projection_provider_turns WHERE status IN ('pending', 'running', 'waiting'))
        UNION ALL SELECT 'runtime_requests' WHERE EXISTS (SELECT 1 FROM orchestration_v2_projection_runtime_requests WHERE status = 'pending')
        UNION ALL SELECT 'delegated_tasks' WHERE EXISTS (SELECT 1 FROM orchestration_v2_projection_subagents WHERE status IN ('pending', 'preparing', 'queued', 'starting', 'running', 'waiting'))
        UNION ALL SELECT 'delegated_results' WHERE EXISTS (SELECT 1 FROM orchestration_v2_projection_subagents WHERE origin = 'app_owned' AND (completion_delivery_state IN ('pending', 'claimed') OR (child_thread_id IS NOT NULL AND json_extract(payload_json, '$.result') IS NULL)))
        UNION ALL SELECT 'delegated_delivery' WHERE EXISTS (SELECT 1 FROM orchestration_v2_projection_runs WHERE json_extract(payload_json, '$.delegatedCompletion.disposition') = 'open' AND json_type(payload_json, '$.delegatedCompletion.delivery') = 'object')
        UNION ALL SELECT 'unread_steers' WHERE EXISTS (SELECT 1 FROM orchestration_v2_projection_turn_items WHERE status = 'pending' AND ((type = 'user_message' AND json_extract(payload_json, '$.inputIntent') IN ('steer', 'promoted_queued_to_steer')) OR (type = 'notification' AND json_extract(payload_json, '$.source.kind') = 'system' AND json_extract(payload_json, '$.source.launchedThreadId') IS NOT NULL)))
        UNION ALL SELECT 'background_items' WHERE EXISTS (SELECT 1 FROM orchestration_v2_projection_turn_items WHERE type IN ('command_execution', 'dynamic_tool', 'subagent', 'compaction') AND status IN ('pending', 'running', 'waiting'))
        UNION ALL SELECT 'provider_background_work' WHERE EXISTS (
          SELECT 1 FROM orchestration_v2_projection_provider_threads p
          WHERE json_array_length(p.payload_json, '$.pendingBackgroundTasks') > 0)
        UNION ALL SELECT 'execution_outbox' WHERE EXISTS (SELECT 1 FROM orchestration_v2_effect_outbox WHERE status IN ('pending', 'running'))
        UNION ALL SELECT 'webhook_dispatch' WHERE EXISTS (SELECT 1 FROM scheduled_task_webhook_pending WHERE state NOT IN ('completed', 'failed'))
        UNION ALL SELECT 'scheduled_occurrence' WHERE EXISTS (SELECT 1 FROM scheduled_tasks WHERE last_run_status = 'running' OR pending_outcome_message_id IS NOT NULL)
        UNION ALL SELECT 'settle_scripts' WHERE EXISTS (SELECT 1 FROM pending_settle_scripts)
      `;
          const runtime = [...(yield* policy.inspectStartupBlockers)];
          if (!(yield* policy.hasStartupBlocker("workflow_cleanup"))) {
            const unknownCleanup =
              yield* sql`SELECT 1 FROM workflow_runs r WHERE r.status = 'cancelled'
              AND NOT EXISTS (SELECT 1 FROM workflow_steps s WHERE s.run_id = r.run_id AND s.name = 'onEnd' AND (s.status = 'completed' OR s.attempts >= 5)) LIMIT 1`;
            if (unknownCleanup.length > 0) runtime.push("workflow_cleanup_unverified");
          }
          const categories = [
            ...blockers.map((row) => row.category),
            ...runtime,
            ...(yield* heldHooksActivationBlocker),
          ];
          if (categories.length > 0) return categories;
          yield* lease.assertHeld;
          const changed =
            yield* sql`UPDATE coordinator_policy SET enabled = 1, epoch = ${pending.proposed_epoch}, revision = revision + 1, changed_at = ${DateTime.formatIso(yield* DateTime.now)} WHERE singleton = 1 AND enabled = 0 AND revision = ${initial.revision} RETURNING singleton`;
          if (changed.length !== 1) return ["stale_revision"];
          yield* sql`DELETE FROM coordinator_activation WHERE singleton = 1`;
          return [];
        }),
      );
    });
    const blockers = yield* inspect.pipe(
      Effect.catchCause(() => Effect.succeed(["inspection_failed"])),
    );
    if (blockers.length > 0) {
      yield* policy.sealForRestart;
      yield* sql`UPDATE coordinator_activation SET inspected_pid = ${lease?.pid ?? null}, blockers_json = ${yield* encodeBlockers(blockers).pipe(Effect.orDie)} WHERE singleton = 1`.pipe(
        Effect.ignore,
      );
      return false;
    }
    yield* policy.reload;
    return true;
  },
);
