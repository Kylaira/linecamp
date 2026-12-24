import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { AuthAdministrativeClientScopes, type RoomMessage } from "@linecamp/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { HttpRouter, HttpServer } from "effect/http";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import * as WorkspaceOwner from "../auth/WorkspaceOwner.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as Rooms from "../rooms/Rooms.ts";
import * as LiveAgentsHttp from "./http.ts";
import * as LiveAgents from "./LiveAgents.ts";

export const layerServices = Layer.mergeAll(Rooms.layer, LiveAgents.layer).pipe(
  Layer.provideMerge(WorkspaceOwner.layer),
  Layer.provideMerge(SessionStore.layer),
  Layer.provideMerge(Sqlite.layerMemory),
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(ServerEnvironment.layerIdentity),
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "lc-live-agents-test-" })),
  Layer.provideMerge(NodeServices.layer),
  Layer.provideMerge(NodeCrypto.layer),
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
  const statuses = messages.pipe(
    Effect.map((list) =>
      Object.fromEntries(
        list
          .filter((message) => message.liveRequests?.length)
          .map((message) => [message.id, message.liveRequests?.map((request) => request.status)]),
      ),
    ),
  );
  return { sessions, caller, rooms, live, add, post, messages, statuses };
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
    Effect.timeout("10 seconds"),
  );
export const replyTo = (id: string) => (messages: readonly RoomMessage[]) =>
  messages.some((message) => message.parentId === id && message.agentReply);
