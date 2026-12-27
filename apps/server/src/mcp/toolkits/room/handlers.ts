import { OrchestratorMcpFailure } from "@linecamp/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";

import * as LiveAgentChanges from "../../../liveAgents/LiveAgentChanges.ts";
import { agentOfThread, postInRoom, readRoom } from "../../../rooms/agentRoom.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { RoomToolkit } from "./tools.ts";

const opened = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.tapError((cause) => Effect.logWarning("An agent could not open its room", cause)),
    Effect.mapError(
      () =>
        new OrchestratorMcpFailure({
          code: "orchestration_error",
          message: "LineCamp could not open the room.",
        }),
    ),
  );

const callingAgent = Effect.gen(function* () {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  const { thread } = yield* McpInvocationContext.requireThreadScope(scope, "This tool");
  const agent = yield* opened(agentOfThread(thread.threadId));
  if (!agent)
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: "No room message started this thread.",
    });
  return agent;
});

export const layer = McpToolAccess.toLayer(RoomToolkit, {
  lc_room_read: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const agent = yield* callingAgent;
      const text = yield* opened(readRoom(agent.profileId, agent.roomId, input));
      return { text };
    }),
  ),
  lc_room_post: McpToolAccess.actsAsCaller(({ text }) =>
    Effect.gen(function* () {
      const answer = yield* opened(postInRoom(yield* callingAgent, text));
      yield* (yield* LiveAgentChanges.LiveAgentChanges).notify;
      return { text: answer };
    }),
  ),
});
