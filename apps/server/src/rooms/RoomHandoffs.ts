import {
  RoomError,
  RoomHandoff,
  type RoomHandoffTarget,
  RoomAgentReply,
  RoomSetAgentHandoffs,
} from "@linecamp/contracts/room";
import { type WorkspaceOwnerError } from "@linecamp/contracts/workspaceOwner";
import { agentsAskedIn } from "@linecamp/shared/room-mentions";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

import * as WorkspaceOwner from "../auth/WorkspaceOwner.ts";
import * as LiveAgentChanges from "../liveAgents/LiveAgentChanges.ts";
import { WorkflowInputError } from "../workflows/Workflows.ts";
import { RoomConversationStarter } from "./RoomConversationAdmission.ts";
import { roomAgents, type RoomSender, writeRoomReceipt } from "./roomReceipt.ts";

type Caller = Parameters<WorkspaceOwner.WorkspaceOwner["Service"]["requireWorkspaceAccess"]>[0];
type Failure = RoomError | WorkspaceOwnerError;

/** Answers that agents may ask of each other for one message from a person. */
const MAX_ANSWERS = 12;
/** Longer than any message ID a client may choose, so no client can take a delivery's ID first. */
const DELIVERY_ID_PREFIX = `room-handoff:${"0".repeat(128)}:`;
/** Agents' answers usually wake this. This is for one that came in while something failed. */
const CHECK_EVERY = "15 seconds";

/**
 * Passes an agent's message on to the agents it names. It reads what agents wrote after it was
 * stored, so it does not matter who runs an agent, and a restart neither loses nor repeats one.
 */
export class RoomHandoffs extends Context.Service<
  RoomHandoffs,
  {
    readonly setLimit: (
      caller: Caller,
      input: RoomSetAgentHandoffs,
    ) => Effect.Effect<void, Failure>;
    /** Sends a message that reached a limit after all, and gives the work after it new limits. */
    readonly resume: (caller: Caller, input: RoomHandoffTarget) => Effect.Effect<void, Failure>;
    /** Ends everything that goes back to the same message from a person. */
    readonly stop: (caller: Caller, input: RoomHandoffTarget) => Effect.Effect<void, Failure>;
    /** Passes on everything that is waiting. */
    readonly passOn: Effect.Effect<void, RoomError>;
  }
>()("linecamp/rooms/RoomHandoffs") {}

const decodeSetLimit = Schema.decodeEffect(RoomSetAgentHandoffs);
const decodeReply = Schema.decodeUnknownEffect(Schema.fromJsonString(RoomAgentReply));
const encodeHandoff = Schema.encodeEffect(Schema.fromJsonString(RoomHandoff));
const storage = (cause: unknown) => new RoomError({ reason: "storage_failed", cause });
const now = DateTime.now.pipe(Effect.map(DateTime.formatIso));

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const owner = yield* WorkspaceOwner.WorkspaceOwner;
  const conversations = yield* RoomConversationStarter;
  const changes = yield* LiveAgentChanges.LiveAgentChanges;

  const oneAtATime = yield* Semaphore.make(1);

  const transaction = <A, E>(body: Effect.Effect<A, E | SqlError.SqlError>) =>
    sql.withTransaction(body).pipe(Effect.catchTags({ SqlError: storage }));

  /**
   * Reads one message and stores what became of it. Without a run it stores nothing yet when agents
   * have to be started, and answers "run". "failed" says that they could not be.
   */
  const settle = Effect.fn("RoomHandoffs.settle")(function* (
    messageId: string,
    run?: "failed" | { readonly id: string; readonly create: Effect.Effect<void> },
  ) {
    const [message] = yield* sql<{
      roomId: string;
      principalId: string;
      parentId: string;
      text: string;
      reply: string;
      limit: number;
      chainId: string;
      hop: number;
    }>`SELECT m.room_id AS "roomId", m.author_principal_id AS "principalId", m.parent_id AS "parentId",
        m.text, m.agent_reply AS reply, r.agent_handoffs AS "limit",
        COALESCE(parent.chain_id, parent.id) AS "chainId", parent.chain_hop + 1 AS hop
      FROM room_messages m JOIN rooms r ON r.id = m.room_id JOIN room_messages parent ON parent.id = m.parent_id
      WHERE m.id = ${messageId} AND m.handoff IS NULL`;
    if (!message) return "done" as const;
    const reply = yield* decodeReply(message.reply).pipe(Effect.mapError(storage));
    const members = yield* roomAgents(sql, message.roomId);
    const agents = members.filter((agent) => agent.id !== reply.profileId);
    // An agent can name another one while it works and again when it is done. That is one request.
    const asked = yield* sql<{ id: string }>`
      SELECT json_extract(recipient.value, '$.profileId') AS id
      FROM room_messages m, json_each(m.handoff, '$.to') recipient
      WHERE m.parent_id = ${message.parentId} AND json_extract(m.handoff, '$.status') = 'sent'
        AND json_extract(m.agent_reply, '$.profileId') = ${reply.profileId}`;
    // An agent that was removed while it worked can still finish its answer, but asks nobody anymore.
    const named =
      reply.status === "completed" && agents.length < members.length
        ? agentsAskedIn(message.text, agents).filter((id) => !asked.some((one) => one.id === id))
        : [];
    const to = named.map((id) => agents.find((agent) => agent.id === id)!);
    const [chain] = yield* sql<{
      text: string;
      stopped: string | null;
      rounds: number;
      answers: number;
    }>`SELECT text, chain_stopped_at AS stopped, chain_continued + 1 AS rounds,
        (SELECT COALESCE(SUM(json_array_length(handoff, '$.to')), 0) FROM room_messages
          WHERE chain_id = ${message.chainId} AND json_extract(handoff, '$.status') = 'sent') AS answers
      FROM room_messages WHERE id = ${message.chainId}`;
    const status =
      to.length === 0
        ? "none"
        : chain!.stopped !== null
          ? "stopped"
          : message.hop > message.limit * chain!.rounds ||
              chain!.answers + to.length > MAX_ANSWERS * chain!.rounds
            ? "limit"
            : run === "failed"
              ? "failed"
              : "sent";
    const started = status === "sent" ? to.filter((agent) => !agent.live) : [];
    const accepted = typeof run === "object" ? run : undefined;
    if (started.length > 0 && !accepted) return "run" as const;
    if (started.length === 0 && accepted) return "changed" as const;
    if (accepted) yield* accepted.create;
    const handoff = yield* encodeHandoff({
      status,
      to: to.map((agent) => ({ profileId: agent.id, profileName: agent.name })),
    }).pipe(Effect.mapError(storage));
    yield* sql`UPDATE room_messages SET handoff = ${handoff}, chain_id = ${message.chainId},
      chain_hop = ${message.hop} WHERE id = ${messageId}`;
    if (status !== "sent") return "done" as const;
    const at = yield* now;
    for (const agent of to.filter((one) => one.live))
      yield* sql`INSERT INTO live_agent_deliveries(id,message_id,room_id,profile_id,profile_name,status,created_at,updated_at)
        SELECT ${DELIVERY_ID_PREFIX} || sequence || ':' || ${agent.id}, id, room_id, ${agent.id}, ${agent.name}, 'queued', ${at}, ${at}
        FROM room_messages WHERE id = ${messageId}`;
    if (accepted) {
      const from: RoomSender = { name: reply.profileName, request: chain!.text };
      yield* writeRoomReceipt(sql, {
        messageId,
        runId: accepted.id,
        principalId: message.principalId,
        profileIds: started.map((agent) => agent.id),
        from,
      });
    }
    return "done" as const;
  });

  const start = (messageId: string) =>
    conversations.start(messageId, (id, create) =>
      transaction(settle(messageId, { id, create })).pipe(
        Effect.mapError((cause) => new WorkflowInputError({ problem: cause.message })),
        // Without a receipt the run would only fail. What changed is read again below.
        Effect.filterOrFail(
          (outcome) => outcome !== "changed",
          () => new WorkflowInputError({ problem: "The room changed. Read the message again." }),
        ),
        Effect.asVoid,
      ),
    );

  const passOnNext = Effect.gen(function* () {
    const [next] = yield* sql<{
      id: string;
    }>`SELECT m.id FROM room_messages m JOIN rooms r ON r.id = m.room_id
      WHERE r.agent_handoffs > 0 AND r.archived_at IS NULL AND m.agent_reply IS NOT NULL
        AND m.handoff IS NULL AND m.parent_id IS NOT NULL AND m.sequence > r.agent_handoffs_after
      ORDER BY m.sequence LIMIT 1`.pipe(Effect.mapError(storage));
    if (!next) return false;
    if ((yield* transaction(settle(next.id))) === "run")
      yield* start(next.id).pipe(
        Effect.catch((cause) =>
          Effect.logWarning("Could not start the agents that an agent asked for", { cause }).pipe(
            // The room says so, and Continue tries again.
            Effect.andThen(transaction(settle(next.id, "failed"))),
          ),
        ),
      );
    return true;
  });
  const passOn = Effect.gen(function* () {
    let found = false;
    while (yield* passOnNext) found = true;
    if (found) yield* changes.notify;
  }).pipe(oneAtATime.withPermits(1));

  const inRoom = Effect.fn("RoomHandoffs.inRoom")(function* (principalId: string, roomId: string) {
    const [room] = yield* sql<{ handoffs: number; archivedAt: string | null }>`
      SELECT agent_handoffs AS handoffs, archived_at AS "archivedAt" FROM rooms
      WHERE id = ${roomId} AND owner_principal_id = ${principalId}`;
    if (!room) return yield* new RoomError({ reason: "not_found" });
    return room;
  });

  const setLimit = Effect.fn("RoomHandoffs.setLimit")(function* (
    caller: Caller,
    input: RoomSetAgentHandoffs,
  ) {
    const { roomId, limit } = yield* decodeSetLimit(input).pipe(
      Effect.mapError((cause) => new RoomError({ reason: "invalid_input", cause })),
    );
    yield* transaction(
      Effect.gen(function* () {
        const { principalId } = yield* owner.requireOwner(caller, ["settings:write"]);
        const room = yield* inRoom(principalId, roomId);
        if (room.handoffs === 0)
          yield* sql`UPDATE rooms SET agent_handoffs_after =
            COALESCE((SELECT MAX(sequence) FROM room_messages WHERE room_id = ${roomId}), 0) WHERE id = ${roomId}`;
        if (limit === 0)
          yield* sql`UPDATE room_messages SET handoff = json_set(handoff, '$.status', 'stopped')
            WHERE room_id = ${roomId} AND json_extract(handoff, '$.status') IN ('limit','failed')`;
        yield* sql`UPDATE rooms SET agent_handoffs = ${limit} WHERE id = ${roomId}`;
      }),
    );
  });

  const resume = Effect.fn("RoomHandoffs.resume")(function* (
    caller: Caller,
    { roomId, messageId }: RoomHandoffTarget,
  ) {
    yield* transaction(
      Effect.gen(function* () {
        const { principalId } = yield* owner.requireWorkspaceAccess(caller, [
          "orchestration:operate",
        ]);
        const room = yield* inRoom(principalId, roomId);
        if (room.archivedAt !== null) return yield* new RoomError({ reason: "archived" });
        const [held] = yield* sql<{ chainId: string }>`
          UPDATE room_messages SET handoff = NULL
          WHERE id = ${messageId} AND room_id = ${roomId}
            AND json_extract(handoff, '$.status') IN ('limit','failed')
          RETURNING chain_id AS "chainId"`;
        // Someone else pressed it first, or stopped the work.
        if (held)
          yield* sql`UPDATE room_messages SET chain_continued = chain_continued + 1 WHERE id = ${held.chainId}`;
      }),
    );
    yield* passOn;
  });

  const stop = Effect.fn("RoomHandoffs.stop")(function* (
    caller: Caller,
    { roomId, messageId }: RoomHandoffTarget,
  ) {
    const runs = yield* transaction(
      Effect.gen(function* () {
        const { principalId } = yield* owner.requireWorkspaceAccess(caller, [
          "orchestration:operate",
        ]);
        yield* inRoom(principalId, roomId);
        const [message] = yield* sql<{ chainId: string }>`
          SELECT COALESCE(chain_id, id) AS "chainId" FROM room_messages
          WHERE id = ${messageId} AND room_id = ${roomId}`;
        if (!message) return yield* new RoomError({ reason: "not_found" });
        const { chainId } = message;
        const at = yield* now;
        yield* sql`UPDATE room_messages SET chain_stopped_at = ${at} WHERE id = ${chainId}`;
        yield* sql`UPDATE room_messages SET handoff = json_set(handoff, '$.status', 'stopped')
          WHERE chain_id = ${chainId} AND json_extract(handoff, '$.status') IN ('limit','failed')`;
        yield* sql`UPDATE live_agent_deliveries SET status = 'cancelled', updated_at = ${at}
          WHERE status IN ('queued','sent','delivered')
            AND message_id IN (SELECT id FROM room_messages WHERE id = ${chainId} OR chain_id = ${chainId})`;
        return yield* sql<{ id: string }>`SELECT w.run_id AS id FROM room_conversations c
          JOIN workflow_runs w ON w.run_id = c.workflow_run_id
          WHERE w.ended_at IS NULL
            AND c.message_id IN (SELECT id FROM room_messages WHERE id = ${chainId} OR chain_id = ${chainId})`;
      }),
    );
    // Agents outside LineCamp hear of it right away, whatever happens with the others.
    yield* changes.notify;
    yield* Effect.forEach(runs, (run) => conversations.cancel(run.id), { discard: true });
    yield* changes.notify;
  });

  return RoomHandoffs.of({ setLimit, resume, stop, passOn });
});

export const layer = Layer.effect(RoomHandoffs, make).pipe(Layer.provide(LiveAgentChanges.layer));

/** Keeps passing messages on while the server runs. */
export const layerLoop = Layer.effectDiscard(
  Effect.gen(function* () {
    const handoffs = yield* RoomHandoffs;
    const changes = yield* LiveAgentChanges.LiveAgentChanges;
    const subscription = yield* PubSub.subscribe(changes.hub);
    yield* handoffs.passOn.pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Could not pass on what agents asked of each other", cause),
      ),
      Effect.andThen(PubSub.takeAll(subscription).pipe(Effect.timeoutOption(CHECK_EVERY))),
      Effect.forever,
      Effect.forkScoped,
    );
  }),
).pipe(Layer.provide(LiveAgentChanges.layer));
