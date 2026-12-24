import {
  AGENT_ASSIGNMENT_WORKFLOW,
  AgentAssignmentReceipt,
} from "@linecamp/contracts/agentAssignment";
import { AgentProfile } from "@linecamp/contracts/agentProfile";
import { isRuntimeModeAbove } from "@linecamp/contracts/providerPolicy";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { WorkflowAgentError } from "../workflows/WorkflowAgents.ts";
import * as ProfileReadiness from "./ProfileReadiness.ts";

const isAgentError = Schema.is(WorkflowAgentError);
const decodeReceipt = Schema.decodeUnknownEffect(Schema.fromJsonString(AgentAssignmentReceipt));
const decodeProfile = Schema.decodeUnknownEffect(Schema.fromJsonString(AgentProfile));
export const assignmentForRun = Effect.fn("AgentAssignmentPolicy.assignmentForRun")(
  function* (runId: string) {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{
      receipt_json: string;
      workflow: string;
    }>`SELECT r.workflow, a.receipt_json FROM workflow_runs r LEFT JOIN agent_assignments a ON a.workflow_run_id=r.run_id WHERE r.run_id=${runId}`;
    const row = rows[0];
    if (!row || row.workflow !== AGENT_ASSIGNMENT_WORKFLOW) return undefined;
    if (!row.receipt_json)
      return yield* new WorkflowAgentError({ reason: "Assignment receipt is missing." });
    const receipt = yield* decodeReceipt(row.receipt_json);
    if (receipt.workflowRunId !== runId)
      return yield* new WorkflowAgentError({ reason: "Assignment run association is invalid." });
    return receipt;
  },
  Effect.tapError((error) => Effect.logWarning("Assignment receipt read failed", error)),
  Effect.mapError(
    (cause) => new WorkflowAgentError({ reason: "Assignment receipt could not be loaded.", cause }),
  ),
);
export const assignmentDispatch = Effect.fn("AgentAssignmentPolicy.dispatch")(
  function* (runId: string) {
    const receipt = yield* assignmentForRun(runId);
    if (!receipt) return undefined;
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{
      payload: string;
    }>`SELECT json_object('id',p.id,'revision',p.revision,'name',p.name,'purpose',p.purpose,'environmentId',p.environment_id,'modelSelection',json(p.model_selection_json),'runtimeModeCeiling',p.runtime_mode_ceiling,'concurrency',p.concurrency,'archivedAt',p.archived_at,'createdAt',p.created_at,'updatedAt',p.updated_at) AS payload FROM agent_profiles p JOIN agent_assignments a ON a.profile_id=p.id AND a.owner_principal_id=p.owner_principal_id WHERE a.workflow_run_id=${runId}`;
    if (!rows[0])
      return yield* new WorkflowAgentError({ reason: "Assignment profile is missing." });
    const current = yield* decodeProfile(rows[0].payload);
    if (current.archivedAt !== null)
      return yield* new WorkflowAgentError({ reason: "Assignment profile is archived." });
    const runtimeMode = isRuntimeModeAbove(
      receipt.profile.runtimeModeCeiling,
      current.runtimeModeCeiling,
    )
      ? current.runtimeModeCeiling
      : receipt.profile.runtimeModeCeiling;
    const readiness = yield* ProfileReadiness.ProfileReadiness;
    const ready = yield* readiness.check(
      { ...receipt.profile, runtimeModeCeiling: runtimeMode },
      receipt.task.projectId,
    );
    if (!ready.verifiedTaskReady)
      return yield* new WorkflowAgentError({
        reason: "Accepted assignment provider or policy is unavailable.",
      });
    return { receipt, runtimeMode };
  },
  Effect.mapError((error) =>
    isAgentError(error)
      ? error
      : new WorkflowAgentError({ reason: "Assignment policy could not be loaded." }),
  ),
);
