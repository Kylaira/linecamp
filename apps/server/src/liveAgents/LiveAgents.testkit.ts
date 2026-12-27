import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { AuthAdministrativeClientScopes } from "@linecamp/contracts/auth";
import type { RoomMessage } from "@linecamp/contracts/room";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as SqlClient from "effect/sql/SqlClient";

import * as CoordinatorPolicy from "../auth/CoordinatorPolicy.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import * as WorkspaceOwner from "../auth/WorkspaceOwner.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as RoomConversationAdmission from "../rooms/RoomConversationAdmission.ts";
import * as RoomHandoffs from "../rooms/RoomHandoffs.ts";
import * as Rooms from "../rooms/Rooms.ts";
import * as Workflows from "../workflows/Workflows.ts";
import * as LiveAgentsHttp from "./http.ts";
import * as LiveAgentChanges from "./LiveAgentChanges.ts";
import * as LiveAgents from "./LiveAgents.ts";
import * as LiveAgentTurns from "./LiveAgentTurns.ts";

const layerRooms = Layer.mergeAll(
  Rooms.layer,
  RoomHandoffs.layer,
  LiveAgents.layer,
  LiveAgentTurns.layer,
  LiveAgentChanges.layer,
);
const layerBase = WorkspaceOwner.layer.pipe(
  Layer.merge(CoordinatorPolicy.layer),
  Layer.provideMerge(SessionStore.layer),
  Layer.provideMerge(Sqlite.layerMemory),
  Layer.provide(ServerSecretStore.layer),
  Layer.provideMerge(ServerEnvironment.layerIdentity),
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "lc-live-agents-test-" })),
  Layer.provideMerge(NodeServices.layer),
  Layer.provideMerge(NodeCrypto.layer),
);
export const layerServices = layerRooms.pipe(Layer.provideMerge(layerBase));
/** The same with `engine`, so that rooms can also start agents themselves. */
export const layerWithEngine = <E>(
  engine: Layer.Layer<
    Workflows.Workflows,
    E,
    Layer.Success<typeof layerBase> | LiveAgentChanges.LiveAgentChanges
  >,
) =>
  layerRooms.pipe(
    Layer.provide(RoomConversationAdmission.layer),
    Layer.provideMerge(engine),
    Layer.provideMerge(LiveAgentChanges.layer),
    Layer.provideMerge(layerBase),
  );
/** An owner with one room that agents can be added to. */
export const setup = Effect.gen(function* () {
  const sessions = yield* SessionStore.SessionStore;
  const workspace = yield* WorkspaceOwner.WorkspaceOwner;
  const rooms = yield* Rooms.Rooms;
  const live = yield* LiveAgents.LiveAgents;
  const caller = yield* sessions.issue({
    audience: "client",
    scopes: AuthAdministrativeClientScopes,
  });
  yield* workspace.claim(caller);
  yield* rooms.create(caller, { id: "room", title: "Operations" });
  const add = Effect.fn(function* (id: string, name: string) {
    const code = yield* live.create(caller, { id, name });
    yield* rooms.setMember(caller, { roomId: "room", profileId: id, present: true });
    return code.code;
  });
  const post = (id: string, text: string, mentionProfileIds?: string[]) =>
    rooms.post(caller, {
      id,
      roomId: "room",
      text,
      parentId: null,
      ...(mentionProfileIds ? { mentionProfileIds } : {}),
    });
  const messages = rooms
    .history(caller, { roomId: "room", after: 0 })
    .pipe(Effect.map((history) => history.messages));
  const sql = yield* SqlClient.SqlClient;
  /** The thread a message's task belongs to, also before it opened. */
  const taskThread = (messageId: string) =>
    sql<{ threadId: string }>`SELECT thread_id AS "threadId" FROM live_agent_deliveries
      WHERE message_id = ${messageId} AND thread_id IS NOT NULL`.pipe(
      Effect.map((rows) => rows[0]?.threadId ?? null),
    );
  const statuses = messages.pipe(
    Effect.map((list) =>
      Object.fromEntries(
        list
          .filter((message) => message.liveRequests?.length)
          .map((message) => [message.id, message.liveRequests?.map((request) => request.status)]),
      ),
    ),
  );
  return { sessions, workspace, caller, rooms, live, add, post, messages, statuses, taskThread };
});

export const layerHttp = HttpRouter.serve(LiveAgentsHttp.layer, {
  disableListenLog: true,
  disableLogger: true,
}).pipe(Layer.provideMerge(layerServices), Layer.provideMerge(NodeHttpServer.layerTest));

export const address = HttpServer.HttpServer.pipe(
  Effect.map((server) => `http://127.0.0.1:${(server.address as { readonly port: number }).port}`),
);
/** Rechecks a room each time the server says a live agent or one of its messages moved on. */
export const until = <A, E, R>(
  { live, caller }: Effect.Success<typeof setup>,
  effect: Effect.Effect<A, E, R>,
  done: (value: A) => boolean,
) =>
  live.subscribe(caller).pipe(
    Stream.mapEffect(() => effect),
    Stream.filter(done),
    Stream.runHead,
    Effect.flatMap(Effect.fromOption),
    Effect.timeout("20 seconds"),
  );
export const replyTo = (id: string) => (messages: readonly RoomMessage[]) =>
  messages.some((message) => message.parentId === id && message.agentReply);
/** What the server shows of an agent's work once `ready` accepts it. */
export const workOn = Effect.fn(function* (
  id: string,
  ready: (turn: LiveAgentTurns.LiveAgentTurn) => boolean,
) {
  const turns = yield* LiveAgentTurns.LiveAgentTurns;
  const turn = yield* turns
    .watch(id)
    .pipe(Stream.filter(ready), Stream.runHead, Effect.flatMap(Effect.fromOption));
  return turn.items.map(({ key: _key, ...item }) => item);
}, Effect.timeout("10 seconds"));
