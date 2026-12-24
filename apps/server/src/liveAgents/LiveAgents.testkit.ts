import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { AuthAdministrativeClientScopes } from "@linecamp/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import * as WorkspaceOwner from "../auth/WorkspaceOwner.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as Rooms from "../rooms/Rooms.ts";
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
