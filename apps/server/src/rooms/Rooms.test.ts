import { RoomController } from "../../../../packages/client-runtime/src/roomController.ts";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as RpcTest from "effect/rpc/RpcTest";
import * as RpcAuthorization from "../auth/RpcAuthorization.ts";
import { AuthAdministrativeClientScopes } from "@linecamp/contracts/auth";
import type { RoomDetail } from "@linecamp/contracts/room";
import { WS_METHODS, WsRpcGroup } from "@linecamp/contracts/rpc";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as WorkspaceOwner from "../auth/WorkspaceOwner.ts";
import migration from "../persistence/LineCampMigrations/007_Rooms.ts";
import * as Rooms from "./Rooms.ts";
const testLayer = Rooms.layer.pipe(
  Layer.provideMerge(WorkspaceOwner.layer),
  Layer.provideMerge(SessionStore.layer),
  Layer.provideMerge(Sqlite.layerMemory),
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(ServerEnvironment.layerIdentity),
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "lc-rooms-test-" })),
  Layer.provide(NodeServices.layer),
  Layer.provide(NodeCrypto.layer),
);
it.effect("protects durable room history, replay, replies, membership and reconnect cursors", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    if (!(yield* sql`SELECT name FROM sqlite_master WHERE name='rooms'`).length) yield* migration;
    const sessions = yield* SessionStore.SessionStore;
    const owner = yield* WorkspaceOwner.WorkspaceOwner;
    const rooms = yield* Rooms.Rooms;
    const caller = yield* sessions.issue({
      audience: "client",
      scopes: AuthAdministrativeClientScopes,
    });
    const outsider = yield* sessions.issue({
      audience: "client",
      scopes: AuthAdministrativeClientScopes,
    });
    const authority = yield* owner.claim(caller);
    const create = { id: "room-a", title: "Operations" };
    expect((yield* rooms.create(outsider, create).pipe(Effect.flip)).reason).toBe("owner_required");
    const [a, b] = yield* Effect.all([rooms.create(caller, create), rooms.create(caller, create)], {
      concurrency: "unbounded",
    });
    expect(a).toEqual(b);
    expect(
      (yield* rooms.create(caller, { ...create, title: "Different" }).pipe(Effect.flip)).reason,
    ).toBe("id_conflict");
    yield* rooms.create(caller, { id: "room-b", title: "Other" });
    const post = { id: "message-1", roomId: a.id, text: "Hello", parentId: null };
    const [first, retry] = yield* Effect.all([rooms.post(caller, post), rooms.post(caller, post)], {
      concurrency: "unbounded",
    });
    expect(first).toEqual(retry);
    expect(first.authorPrincipalId).toBe(
      (yield* owner.requireOwner(caller, ["orchestration:read"])).principalId,
    );
    expect((yield* rooms.post(caller, { ...post, text: "Changed" }).pipe(Effect.flip)).reason).toBe(
      "id_conflict",
    );
    expect(
      (yield* rooms
        .post(caller, { ...post, id: "bad-reply", roomId: "room-b", parentId: first.id })
        .pipe(Effect.flip)).reason,
    ).toBe("invalid_parent");
    yield* rooms.post(caller, { ...post, id: "reply", parentId: first.id });
    expect(
      (yield* rooms
        .setMember(caller, { roomId: a.id, profileId: "missing", present: true })
        .pipe(Effect.flip)).reason,
    ).toBe("invalid_member");
    const principal = (yield* owner.requireOwner(caller, ["orchestration:read"])).principalId;
    yield* sql`INSERT INTO agent_profiles(id,owner_principal_id,revision,name,purpose,environment_id,model_selection_json,runtime_mode_ceiling,concurrency,created_at,updated_at,create_request_json,create_result_json) VALUES('agent',${principal},1,'Agent','','host','{}','approval-required',1,'now','now','{}','{}')`;
    expect(
      (yield* rooms.setMember(caller, { roomId: a.id, profileId: "agent", present: true }))
        .memberIds,
    ).toEqual(["agent"]);
    yield* rooms.setArchived(caller, { roomId: a.id, archived: true });
    expect((yield* rooms.post(caller, { ...post, id: "archived" }).pipe(Effect.flip)).reason).toBe(
      "archived",
    );
    expect(yield* rooms.post(caller, post)).toEqual(first);
    expect(
      (yield* rooms
        .setMember(caller, { roomId: a.id, profileId: "agent", present: true })
        .pipe(Effect.flip)).reason,
    ).toBe("archived");
    expect(
      (yield* rooms.setMember(caller, { roomId: a.id, profileId: "agent", present: false }))
        .memberIds,
    ).toEqual([]);
    expect(yield* rooms.create(caller, create)).toEqual(a);
    yield* rooms.setArchived(caller, { roomId: a.id, archived: false });
    for (let i = 0; i < 51; i++) yield* rooms.post(caller, { ...post, id: `page-${i}` });
    const page = yield* rooms.history(caller, { roomId: a.id, after: 0 });
    expect(page.messages).toHaveLength(50);
    expect(page.hasMore).toBe(true);
    expect(page.hasPrevious).toBe(false);
    const latest = yield* rooms.history(caller, { roomId: a.id, after: 0, latest: true });
    expect(latest.messages).toHaveLength(50);
    expect(latest.messages.map((message) => message.sequence)).toEqual(
      Array.from({ length: 50 }, (_, index) => index + 4),
    );
    expect(latest.next).toBe(53);
    expect(latest.hasMore).toBe(false);
    expect(latest.hasPrevious).toBe(true);
    const reconnected = yield* sessions.issue({
      audience: "client",
      scopes: AuthAdministrativeClientScopes,
    });
    yield* owner.bindSession(caller, reconnected.sessionId);
    const next = yield* rooms.history(reconnected, { roomId: a.id, after: page.next });
    expect(next.messages).toHaveLength(3);
    expect(next.hasMore).toBe(false);
    expect(next.hasPrevious).toBe(true);
    const firstInOtherRoom = yield* rooms.post(caller, {
      ...post,
      id: "other-first",
      roomId: "room-b",
    });
    expect(firstInOtherRoom.sequence).toBeGreaterThan(1);
    const otherLatest = yield* rooms.history(caller, { roomId: "room-b", after: 0, latest: true });
    expect(otherLatest.messages).toHaveLength(1);
    expect(otherLatest.hasPrevious).toBe(false);
    expect(
      (yield* rooms.history(caller, { roomId: "room-b", after: firstInOtherRoom.sequence - 1 }))
        .hasPrevious,
    ).toBe(false);
    expect(next.messages.every((m) => m.sequence > page.next)).toBe(true);
    expect(yield* rooms.history(reconnected, { roomId: a.id, after: page.next })).toEqual(next);
    // A client without a role reads like a viewer until an owner removes its access.
    expect(yield* rooms.history(outsider, { roomId: a.id, after: page.next })).toEqual(next);
    yield* owner.unbindSession(caller, outsider.sessionId);
    expect(
      (yield* rooms.history(outsider, { roomId: a.id, after: 0 }).pipe(Effect.flip)).reason,
    ).toBe("binding_revoked");
    expect(
      (yield* rooms.history(outsider, { roomId: a.id, after: 0, latest: true }).pipe(Effect.flip))
        .reason,
    ).toBe("binding_revoked");
    const reader = yield* sessions.issue({ audience: "client", scopes: ["orchestration:read"] });
    yield* owner.bindSession(caller, reader.sessionId);
    const tested = [WS_METHODS.roomsGet, WS_METHODS.roomsPost] as const;
    const group = WsRpcGroup.omit(
      ...[...WsRpcGroup.requests.keys()].filter(
        (
          tag,
        ): tag is Exclude<
          keyof typeof RpcAuthorization.RPC_REQUIRED_SCOPES,
          (typeof tested)[number]
        > => !(tested as ReadonlyArray<string>).includes(tag),
      ),
    );
    const client = yield* RpcTest.makeClient(group).pipe(
      Effect.provide(
        Layer.mergeAll(
          group.toLayerHandler(WS_METHODS.roomsGet, (input) => rooms.get(reader, input.id)),
          group.toLayerHandler(WS_METHODS.roomsPost, (input) => rooms.post(reader, input)),
          RpcAuthorization.layer(["orchestration:read"]),
        ),
      ),
    );
    expect((yield* client[WS_METHODS.roomsGet]({ id: a.id })).room.id).toBe(a.id);
    expect(
      yield* client[WS_METHODS.roomsPost]({ ...post, id: "reader-post" }).pipe(Effect.flip),
    ).toMatchObject({ requiredPermission: "orchestration:operate" });
    expect(
      (yield* rooms
        .post(
          { ...reader, scopes: AuthAdministrativeClientScopes },
          { ...post, id: "forged-scopes" },
        )
        .pipe(Effect.flip)).reason,
    ).toBe("owner_required");
    yield* owner.unbindSession(caller, reader.sessionId);
    expect(yield* client[WS_METHODS.roomsGet]({ id: a.id }).pipe(Effect.flip)).toMatchObject({
      reason: "binding_revoked",
    });
    yield* sessions.revoke(reconnected.sessionId);
    expect((yield* rooms.get(reconnected, a.id).pipe(Effect.flip)).reason).toBe(
      "session_unavailable",
    );
    yield* owner.bindSession(caller, outsider.sessionId, "controller");
    expect((yield* rooms.get(outsider, a.id)).room.id).toBe(a.id);
    yield* rooms.post(outsider, { ...post, id: "controller-message" });
    yield* owner.bindSession(caller, outsider.sessionId, "viewer");
    expect((yield* rooms.get(outsider, a.id)).room.id).toBe(a.id);
    expect(
      (yield* rooms.post(outsider, { ...post, id: "viewer-message" }).pipe(Effect.flip)).reason,
    ).toBe("owner_required");
    expect(
      (yield* rooms.setArchived(outsider, { roomId: a.id, archived: true }).pipe(Effect.flip))
        .reason,
    ).toBe("owner_required");
    yield* owner.unbindSession(caller, outsider.sessionId);
    expect((yield* rooms.get(outsider, a.id).pipe(Effect.flip)).reason).toBe("binding_revoked");
    expect(authority).toBeDefined();
  }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "retains uncertain writes through view remount and clears on exact owner invalidation",
  () =>
    Effect.gen(function* () {
      const rooms = yield* Rooms.Rooms,
        owner = yield* WorkspaceOwner.WorkspaceOwner,
        sessions = yield* SessionStore.SessionStore;
      const caller = yield* sessions.issue({
        audience: "client",
        scopes: AuthAdministrativeClientScopes,
      });
      const other = yield* sessions.issue({
        audience: "client",
        scopes: AuthAdministrativeClientScopes,
      });
      yield* owner.claim(caller);
      yield* owner.bindSession(caller, other.sessionId);
      const context = yield* Effect.context<never>();
      // oxlint-disable-next-line linecamp/no-manual-effect-runtime-in-tests -- Bridge the Promise-based production controller to real SQLite Effects using this test layer and clock.
      const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromiseWith(context)(effect);
      let loseCreate = true,
        losePost = true,
        ids = 0,
        profileReads = 0,
        holdRead = false;
      const delayed = Promise.withResolvers<RoomDetail>();
      const entered = Promise.withResolvers<void>();
      const createdDetail = Promise.withResolvers<RoomDetail>();
      let holdCreatedRead = false;
      const controller = new RoomController(
        {
          list: (after) => run(rooms.list(caller, { after })),
          get: (id) => {
            if (holdCreatedRead) return createdDetail.promise;
            if (holdRead) {
              entered.resolve();
              return delayed.promise;
            }
            return run(rooms.get(caller, id));
          },
          history: (roomId, after, latest) =>
            run(rooms.history(caller, { roomId, after, ...(latest ? { latest } : {}) })),
          profiles: async () => {
            profileReads++;
            return [];
          },
          create: async (input) => {
            const result = await run(rooms.create(caller, input));
            if (loseCreate) {
              loseCreate = false;
              throw new Error("lost response");
            }
            return result;
          },
          post: async (input) => {
            const result = await run(rooms.post(caller, input));
            if (losePost) {
              losePost = false;
              throw new Error("lost response");
            }
            return result;
          },
          archive: (roomId, archived) => run(rooms.setArchived(caller, { roomId, archived })),
          member: (roomId, profileId, present) =>
            run(rooms.setMember(caller, { roomId, profileId, present })),
        },
        () => `retry-${++ids}`,
      );
      const ready = yield* Deferred.make<void>();
      const watching = yield* owner.subscribeAccess(caller).pipe(
        Stream.tap((access) =>
          Effect.sync(() => controller.authorize(access)).pipe(
            Effect.andThen(Deferred.succeed(ready, undefined)),
          ),
        ),
        Stream.runCollect,
        Effect.forkScoped,
      );
      yield* Deferred.await(ready);
      controller.setTitle("Durable retry");
      yield* Effect.promise(() => controller.create());
      expect(controller.getSnapshot().error).toBe(true);
      const unmount = controller.subscribe(() => {});
      unmount();
      controller.checking();
      const authority = yield* owner.requireOwner(caller);
      controller.authorize(authority);
      expect(controller.getSnapshot().title).toBe("Durable retry");
      yield* Effect.promise(() => controller.create());
      expect((yield* rooms.list(caller, { after: null })).rooms).toHaveLength(1);
      expect(ids).toBe(1);
      controller.setText("Exactly once");
      yield* Effect.promise(() => controller.post());
      controller.checking();
      controller.authorize(authority);
      yield* Effect.promise(() => controller.post());
      const roomId = controller.getSnapshot().selected!;
      expect((yield* rooms.history(caller, { roomId, after: 0 })).messages).toHaveLength(1);
      expect(ids).toBe(2);
      yield* Effect.promise(() => controller.refresh());
      expect(profileReads).toBeGreaterThan(0);
      expect(controller.getSnapshot().detail).toMatchObject({
        _tag: "Success",
        value: { room: { id: roomId } },
      });
      holdCreatedRead = true;
      controller.setTitle("Second room");
      yield* Effect.promise(() => controller.create());
      const secondRoomId = controller.getSnapshot().selected!;
      const secondDetail = yield* rooms.get(caller, secondRoomId);
      try {
        expect(secondRoomId).not.toBe(roomId);
        expect(controller.getSnapshot()).toMatchObject({
          busy: false,
          detail: { _tag: "Initial" },
          history: { _tag: "Initial" },
        });
        yield* Effect.promise(() => controller.archive());
        expect((yield* rooms.get(caller, secondRoomId)).room.archivedAt).toBe(null);
      } finally {
        holdCreatedRead = false;
        createdDetail.resolve(secondDetail);
      }
      yield* Effect.promise(() => controller.refresh());
      expect(controller.getSnapshot().detail).toMatchObject({
        _tag: "Success",
        value: { room: { id: secondRoomId } },
      });
      controller.open(roomId);
      yield* Effect.promise(() => controller.refresh());
      controller.setText("private unsent draft");
      const oldDetail = yield* rooms.get(caller, roomId);
      holdRead = true;
      const late = controller.refresh();
      yield* Effect.promise(() => entered.promise);
      yield* owner.unbindSession(other, caller.sessionId);
      const events = yield* Fiber.join(watching);
      delayed.resolve(oldDetail);
      yield* Effect.promise(() => late);
      expect(events.at(-1)).toBe(null);
      expect(controller.getSnapshot()).toMatchObject({
        access: "denied",
        text: "",
        title: "",
        selected: null,
        history: { _tag: "Initial" },
        profiles: { _tag: "Initial" },
      });
      yield* owner.bindSession(other, caller.sessionId);
      controller.authorize(yield* owner.requireOwner(caller));
      expect(controller.getSnapshot().text).toBe("");
    }).pipe(Effect.provide(testLayer)),
);

it.effect("shows a task's result without the line that made it a task", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const sessions = yield* SessionStore.SessionStore;
    const owner = yield* WorkspaceOwner.WorkspaceOwner;
    const rooms = yield* Rooms.Rooms;
    const caller = yield* sessions.issue({
      audience: "client",
      scopes: AuthAdministrativeClientScopes,
    });
    const { principalId } = yield* owner
      .claim(caller)
      .pipe(Effect.andThen(owner.requireOwner(caller)));
    yield* rooms.create(caller, { id: "room", title: "Operations" });
    const answer = (id: string, text: string, taskTitle: string | null) => {
      const reply = JSON.stringify({
        profileId: "ava",
        profileName: "Ava",
        workflowRunId: "run",
        threadId: null,
        runId: null,
        taskTitle,
        status: "completed",
      });
      return sql`INSERT INTO room_messages(id,room_id,author_principal_id,text,created_at,request,agent_reply)
        VALUES (${id},'room',${principalId},${text},'2026-01-01T00:00:00.000Z','',${reply})`;
    };
    yield* answer("task", "TASK: Fix it\n\nFixed the build.", "TASK: Fix it");
    yield* answer("bare", "TASK: Fix it", "TASK: Fix it");
    yield* answer("quote", "TASK: is how a task starts.", null);
    const { messages } = yield* rooms.history(caller, { roomId: "room", after: 0 });
    expect(messages.map((message) => [message.text, message.agentReply?.taskTitle])).toEqual([
      ["Fixed the build.", "Fix it"],
      ["TASK: Fix it", "Fix it"],
      ["TASK: is how a task starts.", null],
    ]);
  }).pipe(Effect.provide(testLayer)),
);
