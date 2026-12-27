import { OrchestratorMcpFailure } from "@linecamp/contracts/orchestratorMcp";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as SqlClient from "effect/sql/SqlClient";

import * as LiveAgentChanges from "../../../liveAgents/LiveAgentChanges.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import { RoomRead } from "../../../rooms/agentRoom.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    SqlClient.SqlClient,
  ],
};

const RoomReadTool = Tool.make("lc_room_read", {
  ...shared,
  description:
    "Read the room that this thread was started from: who is in it and its last 30 messages. `before` gives earlier ones, `search` finds words, `message` shows one in full, and `room` names another room you are in.",
  parameters: RoomRead,
  success: Schema.Struct({ text: Schema.String }),
})
  .annotate(Tool.Title, "Read room")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

// The agent's answer is posted there anyway, so read-only sandboxes and plan mode may use it.
const RoomPostTool = Tool.make("lc_room_post", {
  ...shared,
  dependencies: [
    ...shared.dependencies,
    LiveAgentChanges.LiveAgentChanges,
    SecureRandom.SecureRandom,
  ],
  description:
    "Write in the room that this thread was started from, while you work on its message. Your final answer is posted there by itself.",
  parameters: Schema.Struct({ text: Schema.String }),
  success: Schema.Struct({ text: Schema.String }),
})
  .annotate(Tool.Title, "Write in room")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const RoomToolkit = Toolkit.make(RoomReadTool, RoomPostTool);
