import {
  LIVE_AGENT_MODEL_SELECTION,
  type LiveAgent,
  type LiveAgentActivity,
  type LiveAgentCode,
  LiveAgentCreate,
  LiveAgentError,
  type LiveAgentInvite,
  type LiveAgentInviteCreate,
  type LiveAgentJoinRequest,
  type LiveAgentJoinResult,
  type LiveAgentPermissionRequest,
  type LiveAgentPermissionResult,
  type LiveAgentPollResult,
  type LiveAgentReport,
  type LiveAgentsSnapshot,
  LiveAgentTool,
} from "@linecamp/contracts/liveAgent";
import { ModelSelection } from "@linecamp/contracts/modelSelection";
import { RoomAgentReply } from "@linecamp/contracts/room";
import type { WorkspaceOwnerError } from "@linecamp/contracts/workspaceOwner";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

import * as WorkspaceOwner from "../auth/WorkspaceOwner.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import {
  type AgentInRoom,
  NOT_WORKING,
  postInRoom,
  readRoom,
  type RoomRead,
} from "../rooms/agentRoom.ts";
import { roomAgents } from "../rooms/roomReceipt.ts";
import { parseRoomTask, withoutRoomTask } from "../rooms/roomTask.ts";
import * as LiveAgentChanges from "./LiveAgentChanges.ts";
import { freeName, invitedName, makeLiveAgentInvites } from "./liveAgentInvites.ts";
import { liveAgentPrompt, liveAgentThreadPrompt } from "./liveAgentPrompt.ts";
import * as LiveAgentTurns from "./LiveAgentTurns.ts";
import { taskTitleFromMessage } from "./taskTitle.ts";

type Caller = Parameters<WorkspaceOwner.WorkspaceOwner["Service"]["requireOwner"]>[0];
type Failure = LiveAgentError | WorkspaceOwnerError;

const CODE_TTL = Duration.minutes(15);
const INVITE_TTL = Duration.hours(1);
const MAX_ROOM_MEMBERS = 100;
/** A claimed message goes out again when its add-on never confirmed it, such as after a crash. */
const CLAIM_LEASE = Duration.minutes(2);
/** A question from yesterday should not start work when an agent comes back. */
const DELIVERY_TTL = Duration.hours(24);
const EXPIRY_CHECK = Duration.minutes(10);
const POLL_WAIT = Duration.seconds(25);
const STATUS_REFRESH = Duration.seconds(20);
const CONTEXT_MESSAGES = 20;
/** No character that could end the quotes around it, or its line. */
const ROOM_FILE = /^[^\p{Cc}'"]+$/u;
/** Longer than any message ID a client may choose, so no client can take a reply's ID first. */
const REPLY_ID_PREFIX = `room-reply:${"0".repeat(128)}:live:`;

export class LiveAgents extends Context.Service<
  LiveAgents,
  {
    /** Adds the agent, or replaces its unused code when the same request is sent again. */
    readonly create: (
      caller: Caller,
      input: LiveAgentCreate,
    ) => Effect.Effect<LiveAgentCode, Failure>;
    readonly renewCode: (
      caller: Caller,
      profileId: string,
    ) => Effect.Effect<LiveAgentCode, Failure>;
    /** A code that lets agents join a room by themselves, each under its own name. */
    readonly invite: (
      caller: Caller,
      input: LiveAgentInviteCreate,
    ) => Effect.Effect<LiveAgentInvite, Failure>;
    readonly endInvite: (caller: Caller, inviteId: string) => Effect.Effect<void, Failure>;
    /** Fails when nobody can join with this code anymore. */
    readonly checkInvite: (code: string) => Effect.Effect<void, LiveAgentError>;
    readonly disconnect: (caller: Caller, profileId: string) => Effect.Effect<void, Failure>;
    readonly subscribe: (caller: Caller) => Stream.Stream<LiveAgentsSnapshot, Failure>;
    readonly join: (
      input: LiveAgentJoinRequest,
      /** What the session already connects with, if it is connected. An invite keeps it. */
      connected?: string,
    ) => Effect.Effect<LiveAgentJoinResult, LiveAgentError>;
    /** The next message for this agent, waiting a while for one to arrive. */
    readonly poll: (
      token: string,
      busy: boolean,
      /** With `busy`, the message whose stop the agent waits for. */
      working?: string,
      /** What curl on the agent's computer opens its rooms with. */
      roomFile?: string,
      /** With `busy`, also answer once another message waits. */
      next?: boolean,
    ) => Effect.Effect<LiveAgentPollResult, LiveAgentError>;
    /** What the agent did so far on its message. Answers whether someone stopped it. */
    readonly activity: (
      token: string,
      input: LiveAgentActivity,
    ) => Effect.Effect<{ readonly stop: boolean }, LiveAgentError>;
    /** What the agent's own tool asks a person, waiting a while for the answer. */
    readonly permission: (
      token: string,
      input: LiveAgentPermissionRequest,
    ) => Effect.Effect<LiveAgentPermissionResult, LiveAgentError>;
    /** What the agent reads or writes in a room by itself, as text. */
    readonly room: (
      token: string,
      input: RoomRead & { readonly post?: string },
    ) => Effect.Effect<string, LiveAgentError>;
    readonly report: (token: string, input: LiveAgentReport) => Effect.Effect<void, LiveAgentError>;
  }
>()("linecamp/liveAgents/LiveAgents") {}

const decodeCreate = Schema.decodeEffect(LiveAgentCreate);
const decodeTool = Schema.decodeUnknownOption(LiveAgentTool);
const encodeReply = Schema.encodeEffect(Schema.fromJsonString(RoomAgentReply));
const encodeModel = Schema.encodeEffect(Schema.fromJsonString(ModelSelection));

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const owner = yield* WorkspaceOwner.WorkspaceOwner;
  const identity = yield* ServerEnvironment.ServerEnvironmentIdentity;
  const changes = yield* LiveAgentChanges.LiveAgentChanges;
  const turns = yield* LiveAgentTurns.LiveAgentTurns;
  const random = yield* SecureRandom.SecureRandom;
  const digest = yield* Digest.Digest;
  const invites = makeLiveAgentInvites<Caller>();
  /** The last request for a message, by token. An earlier one can belong to a session that is gone. */
  const asking = new Map<string, object>();

  const storage = (cause: unknown) => new LiveAgentError({ reason: "storage_failed", cause });
  const secret = random.randomBytes(24).pipe(
    Effect.map((bytes) => Buffer.from(bytes).toString("base64url")),
    Effect.orDie,
  );
  const hash = (value: string) =>
    digest.digest(Digest.sha256, new TextEncoder().encode(value)).pipe(
      Effect.map((bytes) => Buffer.from(bytes).toString("hex")),
      Effect.orDie,
    );
  const isoIn = (offset: Duration.Duration) =>
    DateTime.now.pipe(Effect.map((now) => DateTime.formatIso(DateTime.addDuration(now, offset))));
  const isoAgo = (offset: Duration.Duration) =>
    DateTime.now.pipe(
      Effect.map((now) => DateTime.formatIso(DateTime.subtractDuration(now, offset))),
    );
  const isoNow = DateTime.now.pipe(Effect.map(DateTime.formatIso));

  const transaction = <A, E>(body: Effect.Effect<A, E | SqlError.SqlError>) =>
    sql.withTransaction(body).pipe(Effect.catchTags({ SqlError: storage }));
  const online = DateTime.now.pipe(
    Effect.map((now) =>
      DateTime.formatIso(DateTime.subtractDuration(now, LiveAgentTurns.ONLINE_WINDOW)),
    ),
  );

  const issueCode = Effect.fn("LiveAgents.issueCode")(function* (profileId: string) {
    const code = yield* secret;
    const expiresAt = yield* isoIn(CODE_TTL);
    yield* sql`UPDATE live_agents SET code_hash = ${yield* hash(code)}, code_expires_at = ${expiresAt} WHERE profile_id = ${profileId}`;
    return { profileId, code, expiresAt };
  });
  const requireLive = Effect.fn("LiveAgents.requireLive")(function* (
    principalId: string,
    profileId: string,
  ) {
    const rows = yield* sql`SELECT l.profile_id FROM live_agents l
      JOIN agent_profiles p ON p.id = l.profile_id
      WHERE l.profile_id = ${profileId} AND p.owner_principal_id = ${principalId} AND p.archived_at IS NULL`;
    if (!rows.length) return yield* new LiveAgentError({ reason: "not_found" });
  });

  const insertAgent = Effect.fn("LiveAgents.insertAgent")(function* (
    principalId: string,
    id: string,
    name: string,
  ) {
    const environmentId = yield* identity.getEnvironmentId;
    const model = yield* encodeModel(LIVE_AGENT_MODEL_SELECTION).pipe(Effect.mapError(storage));
    const now = yield* isoNow;
    yield* sql`INSERT INTO agent_profiles (id, owner_principal_id, revision, name, purpose, environment_id,
      model_selection_json, runtime_mode_ceiling, concurrency, archived_at, created_at, updated_at,
      create_request_json, create_result_json)
      VALUES (${id}, ${principalId}, 1, ${name}, '', ${environmentId}, ${model},
        'approval-required', 1, NULL, ${now}, ${now}, '', '')`;
    yield* sql`INSERT INTO live_agents (profile_id) VALUES (${id})`;
  });

  const create = Effect.fn("LiveAgents.create")(function* (caller: Caller, input: LiveAgentCreate) {
    const value = yield* decodeCreate(input).pipe(
      Effect.mapError((cause) => new LiveAgentError({ reason: "invalid_input", cause })),
    );
    const result = yield* transaction(
      Effect.gen(function* () {
        const authority = yield* owner.requireOwner(caller, ["settings:write"]);
        const existing = yield* sql<{ name: string; live: number; token: string | null }>`
          SELECT p.name, l.profile_id IS NOT NULL AS live, l.token_hash AS token FROM agent_profiles p
          LEFT JOIN live_agents l ON l.profile_id = p.id WHERE p.id = ${value.id}`;
        if (existing[0]) {
          if (!existing[0].live || existing[0].token !== null || existing[0].name !== value.name)
            return yield* new LiveAgentError({ reason: "id_conflict" });
          yield* requireLive(authority.principalId, value.id);
          return yield* issueCode(value.id);
        }
        yield* insertAgent(authority.principalId, value.id, value.name);
        return yield* issueCode(value.id);
      }),
    );
    yield* changes.notify;
    return result;
  });

  const renewCode = Effect.fn("LiveAgents.renewCode")((caller: Caller, profileId: string) =>
    transaction(
      Effect.gen(function* () {
        const authority = yield* owner.requireOwner(caller, ["settings:write"]);
        yield* requireLive(authority.principalId, profileId);
        return yield* issueCode(profileId);
      }),
    ),
  );

  const invite = Effect.fn("LiveAgents.invite")(function* (
    caller: Caller,
    { roomId }: LiveAgentInviteCreate,
  ) {
    yield* transaction(
      Effect.gen(function* () {
        const authority = yield* owner.requireOwner(caller, ["settings:write"]);
        yield* requireRoom(authority.principalId, roomId);
      }),
    );
    const [id, code, now, expiresAt] = yield* Effect.all([
      secret,
      secret,
      isoNow,
      isoIn(INVITE_TTL),
    ]);
    invites.add(yield* hash(code), { id, caller, roomId, expiresAt }, now);
    return { id, code, expiresAt };
  });
  const endInvite = Effect.fn("LiveAgents.endInvite")(function* (caller: Caller, inviteId: string) {
    yield* transaction(owner.requireOwner(caller, ["settings:write"]));
    invites.end(inviteId);
  });
  const requireRoom = Effect.fn("LiveAgents.requireRoom")(function* (
    principalId: string,
    roomId: string,
  ) {
    const rows = yield* sql`SELECT id FROM rooms
      WHERE id = ${roomId} AND owner_principal_id = ${principalId} AND archived_at IS NULL`;
    if (!rows.length) return yield* new LiveAgentError({ reason: "not_found" });
  });

  const disconnect = Effect.fn("LiveAgents.disconnect")(function* (
    caller: Caller,
    profileId: string,
  ) {
    yield* transaction(
      Effect.gen(function* () {
        const authority = yield* owner.requireOwner(caller, ["settings:write"]);
        yield* requireLive(authority.principalId, profileId);
        yield* sql`UPDATE live_agents SET token_hash = NULL, code_hash = NULL, code_expires_at = NULL WHERE profile_id = ${profileId}`;
        yield* sql`UPDATE live_agent_deliveries SET status = 'cancelled', updated_at = ${yield* isoNow}
          WHERE profile_id = ${profileId} AND status IN ('queued','sent','delivered')`;
      }),
    );
    invites.endUsedBy(profileId);
    yield* changes.notify;
  });

  const snapshot = Effect.fn("LiveAgents.snapshot")(function* (caller: Caller) {
    const authority = yield* owner.requireWorkspaceAccess(caller, ["orchestration:read"]);
    const onlineSince = yield* online;
    const rows = yield* sql<{
      profileId: string;
      name: string;
      token: string | null;
      tool: string | null;
      host: string | null;
      session: string | null;
      connectedAt: string | null;
      lastSeenAt: string | null;
    }>`SELECT l.profile_id AS "profileId", p.name, l.token_hash AS token, l.tool, l.host, l.session,
        l.connected_at AS "connectedAt", l.last_seen_at AS "lastSeenAt"
      FROM live_agents l JOIN agent_profiles p ON p.id = l.profile_id
      WHERE p.owner_principal_id = ${authority.principalId} AND p.archived_at IS NULL
      ORDER BY p.created_at, p.id`.pipe(Effect.mapError(storage));
    const agents = rows.map((row): LiveAgent => {
      const tool = Option.getOrNull(decodeTool(row.tool));
      const inviteId = invites.usedBy(row.profileId);
      return {
        ...(inviteId === undefined ? {} : { inviteId }),
        profileId: row.profileId,
        name: row.name,
        status:
          row.token !== null
            ? row.lastSeenAt !== null && row.lastSeenAt >= onlineSince
              ? "online"
              : "offline"
            : row.connectedAt === null
              ? "waiting"
              : "disconnected",
        ...(tool === "antigravity" ? { tool: "other", toolName: "Antigravity" } : { tool }),
        host: row.host,
        session: row.session,
        lastSeenAt: row.lastSeenAt,
      };
    });
    return { agents, revision: yield* changes.revision };
  });
  const subscribe = (caller: Caller) =>
    Stream.unwrap(
      Effect.gen(function* () {
        // Subscribed before the first read, so a change in between is not missed.
        const subscription = yield* PubSub.subscribe(changes.hub);
        const next = PubSub.take(subscription).pipe(Effect.timeoutOption(STATUS_REFRESH));
        return Stream.concat(
          Stream.fromEffect(snapshot(caller)),
          Stream.fromEffectRepeat(next.pipe(Effect.andThen(snapshot(caller)))),
        ).pipe(Stream.changesWith((a, b) => JSON.stringify(a) === JSON.stringify(b)));
      }),
    );

  /**
   * The agent an invited session becomes: the one it already is, one that comes back, or a new one.
   * Only the token proves which agent a session is. What it says about itself does not, so without a
   * token it can only come back as an agent of this one room.
   */
  const invitedAgent = Effect.fn("LiveAgents.invitedAgent")(function* (
    { principalId, roomId }: { readonly principalId: string; readonly roomId: string },
    input: LiveAgentJoinRequest,
    connected: string | undefined,
  ) {
    if (connected !== undefined) {
      const current = yield* sql<{ profileId: string; name: string }>`
        SELECT l.profile_id AS "profileId", p.name FROM live_agents l
        JOIN agent_profiles p ON p.id = l.profile_id
        WHERE l.token_hash = ${yield* hash(connected)} AND p.owner_principal_id = ${principalId}
          AND p.archived_at IS NULL`;
      if (current[0]) return { ...current[0], token: connected };
    }
    const agents = yield* sql<{ profileId: string; name: string; away: number }>`
      SELECT p.id AS "profileId", p.name, COALESCE(l.last_seen_at < ${yield* online}
          AND l.tool = ${input.tool} AND l.host = ${input.host}, 0)
        AND (SELECT group_concat(room_id) FROM room_members WHERE profile_id = p.id) IS ${roomId} AS away
      FROM agent_profiles p LEFT JOIN live_agents l ON l.profile_id = p.id
      WHERE p.owner_principal_id = ${principalId} AND p.archived_at IS NULL`;
    const name = invitedName(input.name, input.host);
    const same = agents.find(
      (agent) => agent.away && agent.name.toLowerCase() === name.toLowerCase(),
    );
    if (same) return { profileId: same.profileId, name: same.name, token: null };
    const profileId = yield* secret;
    const free = freeName(
      name,
      agents.map((agent) => agent.name),
    );
    yield* insertAgent(principalId, profileId, free);
    return { profileId, name: free, token: null };
  });
  const openInvite = Effect.fn("LiveAgents.openInvite")(function* (codeHash: string) {
    const invite = invites.find(codeHash, yield* isoNow);
    if (!invite) return yield* new LiveAgentError({ reason: "invalid_code" });
    const { principalId } = yield* owner
      .requireOwner(invite.caller, ["settings:write"])
      .pipe(
        Effect.mapError((error) =>
          error.reason === "storage_failed"
            ? storage(error)
            : new LiveAgentError({ reason: "invalid_code" }),
        ),
      );
    yield* requireRoom(principalId, invite.roomId);
    const members = yield* sql<{ profileId: string }>`
      SELECT m.profile_id AS "profileId" FROM room_members m JOIN agent_profiles p ON p.id = m.profile_id
      WHERE m.room_id = ${invite.roomId} AND p.archived_at IS NULL`;
    const present = new Set(members.map((member) => member.profileId));
    // Someone took out an agent that came in with this invite, so it must not bring it back.
    if ([...invite.joined].some((profileId) => !present.has(profileId))) {
      invites.end(invite.id);
      return yield* new LiveAgentError({ reason: "invalid_code" });
    }
    return { ...invite, principalId };
  });
  const checkInvite = Effect.fn("LiveAgents.checkInvite")(function* (code: string) {
    yield* transaction(Effect.flatMap(hash(code), openInvite));
  });
  const joinByInvite = Effect.fn("LiveAgents.joinByInvite")(function* (
    codeHash: string,
    input: LiveAgentJoinRequest,
    connected: string | undefined,
  ) {
    const used = yield* openInvite(codeHash);
    const agent = yield* invitedAgent(used, input, connected);
    const members = yield* sql<{ profileId: string }>`
      SELECT profile_id AS "profileId" FROM room_members WHERE room_id = ${used.roomId}`;
    const full =
      members.length >= MAX_ROOM_MEMBERS &&
      !members.some((member) => member.profileId === agent.profileId);
    if (full || !invites.accepts(used, agent.profileId))
      return yield* new LiveAgentError({ reason: "room_full" });
    yield* sql`INSERT OR IGNORE INTO room_members (room_id, profile_id) VALUES (${used.roomId}, ${agent.profileId})`;
    return { agent, used };
  });

  const join = Effect.fn("LiveAgents.join")(function* (
    input: LiveAgentJoinRequest,
    connected?: string,
  ) {
    const token = yield* secret;
    const { used, ...result } = yield* transaction(
      Effect.gen(function* () {
        const now = yield* isoNow;
        const codeHash = yield* hash(input.code);
        const rows = yield* sql<{ profileId: string; name: string }>`
          SELECT l.profile_id AS "profileId", p.name FROM live_agents l
          JOIN agent_profiles p ON p.id = l.profile_id
          WHERE l.code_hash = ${codeHash} AND l.code_expires_at > ${now} AND p.archived_at IS NULL`;
        const invited = rows[0] ? undefined : yield* joinByInvite(codeHash, input, connected);
        if (invited && invited.agent.token !== null)
          return { ...invited.agent, token: invited.agent.token, used: invited.used };
        const agent = rows[0] ?? invited!.agent;
        // An invited session may still have to load the add-on, so it counts as here once it asks.
        const seen = invited ? null : now;
        yield* sql`UPDATE live_agents SET code_hash = NULL, code_expires_at = NULL, token_hash = ${yield* hash(token)},
          tool = ${input.tool}, host = ${input.host}, session = ${input.session}, connected_at = ${now}, last_seen_at = ${seen}
          WHERE profile_id = ${agent.profileId}`;
        // The new session never saw what the old one was working on.
        yield* sql`UPDATE live_agent_deliveries SET status = 'failed', updated_at = ${now}
          WHERE profile_id = ${agent.profileId} AND status = 'delivered'`;
        return { ...agent, token, used: invited?.used };
      }),
    );
    used?.joined.add(result.profileId);
    yield* changes.notify;
    return result;
  });

  const authenticate = Effect.fn("LiveAgents.authenticate")(function* (token: string) {
    const rows = yield* sql<{ profileId: string; name: string }>`
      SELECT l.profile_id AS "profileId", p.name FROM live_agents l
      JOIN agent_profiles p ON p.id = l.profile_id
      WHERE l.token_hash = ${yield* hash(token)} AND p.archived_at IS NULL`.pipe(
      Effect.mapError(storage),
    );
    if (!rows[0]) return yield* new LiveAgentError({ reason: "unauthorized" });
    return rows[0];
  });

  const expireOld = Effect.gen(function* () {
    const cutoff = yield* isoAgo(DELIVERY_TTL);
    // Work can take longer than a day, as long as the agent keeps in touch.
    return yield* sql`UPDATE live_agent_deliveries SET status = 'expired', updated_at = ${yield* isoNow}
      WHERE created_at < ${cutoff} AND (status IN ('queued','sent') OR (status = 'delivered'
        AND profile_id IN (SELECT profile_id FROM live_agents WHERE COALESCE(last_seen_at,'') < ${cutoff})))
      RETURNING id`;
  });
  // An agent that never comes back would otherwise leave its messages waiting forever.
  yield* expireOld.pipe(
    Effect.tap((expired) => (expired.length ? changes.notify : Effect.void)),
    Effect.ignore({ log: true }),
    Effect.repeat(Schedule.spaced(EXPIRY_CHECK)),
    Effect.forkScoped,
  );

  const claim = Effect.fn("LiveAgents.claim")(function* (
    token: string,
    busy: boolean,
    again: boolean,
    roomFile?: string,
  ) {
    return yield* transaction(
      Effect.gen(function* () {
        const agent = yield* authenticate(token);
        const now = yield* isoNow;
        const seen = yield* sql<{ lastSeenAt: string | null }>`
          SELECT last_seen_at AS "lastSeenAt" FROM live_agents WHERE profile_id = ${agent.profileId}`;
        const wasOnline = (seen[0]?.lastSeenAt ?? "") >= (yield* online);
        yield* sql`UPDATE live_agents SET last_seen_at = ${now} WHERE profile_id = ${agent.profileId}`;
        const expired = yield* expireOld;
        const moved = !wasOnline || expired.length > 0;
        if (busy) return { delivery: null, changed: moved, profileId: agent.profileId };
        // An agent takes one message at a time, so asking for the next means it lost this one.
        const lost =
          yield* sql`UPDATE live_agent_deliveries SET status = 'failed', updated_at = ${now}
          WHERE profile_id = ${agent.profileId} AND status = 'delivered' RETURNING id`;
        const changed = moved || lost.length > 0;
        // An agent confirms a message before it asks again, so one that it did not confirm never came.
        const claimedBefore = again ? now : yield* isoAgo(CLAIM_LEASE);
        const rows = yield* sql<{
          id: string;
          roomId: string | null;
          title: string;
          text: string;
          sequence: number;
          parentText: string | null;
          from: string | null;
          request: string | null;
          passes: number;
        }>`SELECT d.id, d.room_id AS "roomId", COALESCE(r.title, d.task_title) AS title,
            COALESCE(m.text, d.prompt) AS text, m.sequence, parent.text AS "parentText",
            json_extract(m.agent_reply, '$.profileName') AS "from", origin.text AS request,
            COALESCE(m.chain_hop < r.agent_handoffs * (COALESCE(origin.chain_continued, 0) + 1), 0) AS passes
          FROM live_agent_deliveries d LEFT JOIN room_messages m ON m.id = d.message_id
          LEFT JOIN rooms r ON r.id = d.room_id
          LEFT JOIN room_messages parent ON parent.id = m.parent_id
          LEFT JOIN room_messages origin ON origin.id = m.chain_id
          WHERE d.profile_id = ${agent.profileId}
            AND (d.status = 'queued' OR (d.status = 'sent' AND d.claimed_at <= ${claimedBefore}))
          ORDER BY d.created_at, m.sequence LIMIT 1`;
        const next = rows[0];
        if (!next) return { delivery: null, changed, profileId: agent.profileId };
        yield* sql`UPDATE live_agent_deliveries SET status = 'sent', claimed_at = ${now}, updated_at = ${now} WHERE id = ${next.id}`;
        // Whoever writes in a room picks the message's id. The token keeps them from working out the
        // reference and planting it in the session ahead of time.
        const reference = (yield* hash(`${token}:${next.id}`)).slice(0, 8);
        const delivery = (prompt: string) => ({
          delivery: { id: next.id, roomTitle: next.title, prompt },
          changed: true,
          profileId: agent.profileId,
        });
        if (next.roomId === null)
          return delivery(
            liveAgentThreadPrompt({ reference, threadTitle: next.title, text: next.text }),
          );
        // The session remembers its own turns, so it only needs what the room said since then.
        const recent = yield* sql<{ author: string | null; connected: number; text: string }>`
          SELECT COALESCE(json_extract(m.agent_reply, '$.profileName'),
            json_extract(m.assignment_result, '$.profileName')) AS author,
            COALESCE(json_extract(m.agent_reply, '$.workflowRunId') LIKE 'live:%', 0) AS connected,
            m.text FROM room_messages m
          WHERE m.room_id = ${next.roomId} AND m.sequence < ${next.sequence}
            AND m.sequence > COALESCE((SELECT MAX(seen.sequence) FROM live_agent_deliveries d
              JOIN room_messages seen ON seen.id = d.message_id
              WHERE d.profile_id = ${agent.profileId} AND d.room_id = ${next.roomId}
                AND d.status IN ('delivered','replied','failed') AND d.id <> ${next.id}), 0)
            AND COALESCE(json_extract(m.agent_reply, '$.profileId'), '') <> ${agent.profileId}
          ORDER BY m.sequence DESC LIMIT ${CONTEXT_MESSAGES}`;
        const agents = next.passes ? yield* roomAgents(sql, next.roomId) : [];
        return delivery(
          liveAgentPrompt({
            reference,
            roomTitle: next.title,
            name: agent.name,
            text: next.text,
            replyingTo: next.parentText,
            from: next.from === null ? undefined : { name: next.from, request: next.request ?? "" },
            agents: agents.map((other) => other.name),
            // The prompt puts it in a command.
            roomFile: roomFile && ROOM_FILE.test(roomFile) ? roomFile : undefined,
            recent: recent
              .toReversed()
              .map((message) => ({ ...message, connected: message.connected === 1 })),
          }),
        );
      }),
    ).pipe(Effect.tap((result) => (result.changed ? changes.notify : Effect.void)));
  });

  const stopped = Effect.fn("LiveAgents.stopped")(function* (profileId: string, id: string) {
    const rows = yield* sql<{ status: string }>`
      SELECT status FROM live_agent_deliveries WHERE id = ${id} AND profile_id = ${profileId}`.pipe(
      Effect.mapError(storage),
    );
    return rows[0]?.status === "cancelled";
  });

  const hasQueued = Effect.fn("LiveAgents.hasQueued")(function* (profileId: string) {
    const rows = yield* sql`SELECT id FROM live_agent_deliveries
      WHERE profile_id = ${profileId} AND status = 'queued' LIMIT 1`.pipe(Effect.mapError(storage));
    return rows.length > 0;
  });
  const waitForStop = Effect.fnUntraced(function* (
    subscription: PubSub.Subscription<void>,
    profileId: string,
    id: string,
  ) {
    while (!(yield* stopped(profileId, id))) yield* PubSub.take(subscription);
  });

  const poll = Effect.fn("LiveAgents.poll")(function* (
    token: string,
    busy: boolean,
    working?: string,
    roomFile?: string,
    next?: boolean,
  ) {
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const subscription = yield* PubSub.subscribe(changes.hub);
        const request = {};
        if (!busy)
          yield* Effect.acquireRelease(
            Effect.sync(() => asking.set(token, request)),
            () =>
              Effect.sync(() => {
                if (asking.get(token) === request) asking.delete(token);
              }),
          );
        const first = yield* claim(token, busy, true, roomFile);
        if (busy && working !== undefined) {
          const waitForNext = Effect.gen(function* () {
            // The other waiter needs every wake too.
            const wakes = yield* PubSub.subscribe(changes.hub);
            while (!(yield* hasQueued(first.profileId))) yield* PubSub.take(wakes);
            return { delivery: null, next: true };
          });
          const waitStop = waitForStop(subscription, first.profileId, working).pipe(
            Effect.as({ delivery: null, stop: true }),
          );
          return yield* (next ? Effect.raceFirst(waitStop, waitForNext) : waitStop).pipe(
            Effect.timeoutOrElse({
              duration: POLL_WAIT,
              orElse: () => Effect.succeed({ delivery: null }),
            }),
          );
        }
        if (first.delivery || busy) return { delivery: first.delivery };
        const waiting = Effect.gen(function* () {
          while (true) {
            yield* PubSub.take(subscription);
            if (asking.get(token) !== request) continue;
            // Every wake rechecks the token, so a disconnect also ends a waiting request.
            const result = yield* claim(token, false, false, roomFile);
            if (result.delivery) return { delivery: result.delivery };
          }
        });
        return yield* waiting.pipe(
          Effect.timeoutOrElse({
            duration: POLL_WAIT,
            orElse: () => Effect.succeed({ delivery: null }),
          }),
        );
      }),
    );
  });

  const activity = Effect.fn("LiveAgents.activity")(function* (
    token: string,
    input: LiveAgentActivity,
  ) {
    const agent = yield* authenticate(token);
    const rows = yield* sql<{ status: string; threadId: string | null }>`
      SELECT status, thread_id AS "threadId" FROM live_agent_deliveries
      WHERE id = ${input.id} AND profile_id = ${agent.profileId}`.pipe(Effect.mapError(storage));
    const delivery = rows[0];
    if (!delivery) return yield* new LiveAgentError({ reason: "not_found" });
    if (delivery.status !== "delivered") return { stop: delivery.status === "cancelled" };
    // An add-on from 0.4.5 or before also sends what the agent only thought, which stays private.
    yield* turns.record(
      input.id,
      input.items.filter((item) => item.kind !== "reasoning"),
    );
    if (delivery.threadId === null)
      for (const item of input.items) {
        const task =
          item.kind === "text" && item.status === "completed"
            ? parseRoomTask(item.text ?? "")
            : null;
        if (task === null) continue;
        yield* turns.asTask(input.id, task.title).pipe(Effect.mapError(storage));
        yield* changes.notify;
        break;
      }
    return { stop: false };
  });

  const permission = Effect.fn("LiveAgents.permission")(function* (
    token: string,
    input: LiveAgentPermissionRequest,
  ) {
    const agent = yield* authenticate(token);
    return yield* Effect.scoped(
      Effect.gen(function* () {
        // Subscribed before the first read, so a stop in between is not missed.
        const subscription = yield* PubSub.subscribe(changes.hub);
        const rows = yield* sql<{ status: string; threadId: string | null; text: string | null }>`
          SELECT d.status, d.thread_id AS "threadId", m.text FROM live_agent_deliveries d
          LEFT JOIN room_messages m ON m.id = d.message_id
          WHERE d.id = ${input.id} AND d.profile_id = ${agent.profileId}`.pipe(
          Effect.mapError(storage),
        );
        const delivery = rows[0];
        if (!delivery) return yield* new LiveAgentError({ reason: "not_found" });
        if (delivery.status !== "delivered")
          return { decision: null, stop: delivery.status === "cancelled" };
        // Only a thread can show the question, so a room message gets one right away.
        if (delivery.threadId === null) {
          yield* turns
            .asTask(input.id, taskTitleFromMessage(delivery.text ?? "", agent.name))
            .pipe(Effect.mapError(storage));
          yield* changes.notify;
        }
        return yield* Effect.raceFirst(
          turns.ask(input.id, input.permission).pipe(Effect.map((decision) => ({ decision }))),
          waitForStop(subscription, agent.profileId, input.id).pipe(
            Effect.as({ decision: null, stop: true }),
          ),
        ).pipe(
          Effect.timeoutOrElse({
            duration: POLL_WAIT,
            orElse: () => Effect.succeed({ decision: null }),
          }),
        );
      }),
    );
  });

  const report = Effect.fn("LiveAgents.report")(function* (token: string, input: LiveAgentReport) {
    yield* transaction(
      Effect.gen(function* () {
        const agent = yield* authenticate(token);
        const read = sql<{
          status: string;
          messageId: string | null;
          threadId: string | null;
          runId: string | null;
          taskTitle: string | null;
        }>`SELECT status, message_id AS "messageId", thread_id AS "threadId", run_id AS "runId", task_title AS "taskTitle"
          FROM live_agent_deliveries WHERE id = ${input.id} AND profile_id = ${agent.profileId}`;
        let delivery = (yield* read)[0];
        if (!delivery) return yield* new LiveAgentError({ reason: "not_found" });
        // A repeated report, or one for a message an owner already cancelled, changes nothing.
        if (["replied", "cancelled"].includes(delivery.status)) return;
        const now = yield* isoNow;
        if (input.status === "delivered") {
          yield* sql`UPDATE live_agent_deliveries SET status = 'delivered', updated_at = ${now}
            WHERE id = ${input.id} AND status IN ('queued','sent')`;
          return;
        }
        const text = input.text?.trim() ?? "";
        const status = input.status === "replied" && text !== "" ? "replied" : "failed";
        const task = parseRoomTask(text);
        if (task !== null && delivery.threadId === null) {
          yield* turns.asTask(input.id, task.title).pipe(Effect.mapError(storage));
          delivery = (yield* read)[0]!;
        }
        const answer = withoutRoomTask(text) || text;
        if (delivery.threadId === null) yield* turns.forget(input.id);
        yield* sql`UPDATE live_agent_deliveries SET status = ${status}, updated_at = ${now},
          answer = ${delivery.threadId === null ? null : answer} WHERE id = ${input.id}`;
        if (text === "" || delivery.messageId === null) return;
        const reply = yield* encodeReply({
          profileId: agent.profileId,
          profileName: agent.name,
          workflowRunId: `live:${input.id}`,
          threadId: delivery.threadId,
          runId: delivery.runId,
          ...(delivery.taskTitle === null ? {} : { taskTitle: delivery.taskTitle }),
          status: status === "replied" ? "completed" : "failed",
        }).pipe(Effect.mapError(storage));
        yield* sql`INSERT OR IGNORE INTO room_messages(id, room_id, author_principal_id, text, parent_id, created_at, request, agent_reply)
          SELECT ${REPLY_ID_PREFIX + input.id}, m.room_id, m.author_principal_id, ${answer}, m.id, ${now}, '', ${reply}
          FROM room_messages m WHERE m.id = ${delivery.messageId}`;
      }),
    );
    yield* changes.notify;
  });

  const room: LiveAgents["Service"]["room"] = Effect.fn("LiveAgents.room")(
    function* (token, { post, ...input }) {
      const { profileId, name: profileName } = yield* authenticate(token);
      const [current] = yield* sql<Omit<AgentInRoom, "profileId" | "profileName">>`
        SELECT message_id AS "messageId", room_id AS "roomId", 'live:' || id AS "workflowRunId",
          thread_id AS "threadId", run_id AS "runId", status = 'delivered' AS working
        FROM live_agent_deliveries WHERE profile_id = ${profileId} AND room_id IS NOT NULL
        ORDER BY status = 'delivered' DESC, updated_at DESC LIMIT 1`;
      if (post === undefined) return yield* readRoom(profileId, current?.roomId, input);
      if (!current) return NOT_WORKING;
      const answer = yield* postInRoom({ ...current, profileId, profileName }, post);
      yield* changes.notify;
      return answer;
    },
    Effect.provideService(SqlClient.SqlClient, sql),
    Effect.provideService(SecureRandom.SecureRandom, random),
    Effect.catchTags({ SqlError: storage, SchemaError: storage }),
  );

  return LiveAgents.of({
    room,
    create,
    renewCode,
    invite,
    endInvite,
    checkInvite,
    disconnect,
    subscribe,
    join,
    poll,
    permission,
    activity,
    report,
  });
});

export const layer = Layer.effect(LiveAgents, make).pipe(
  Layer.provide(LiveAgentTurns.layer),
  Layer.provide(LiveAgentChanges.layer),
);
