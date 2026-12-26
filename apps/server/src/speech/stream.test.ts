import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { it } from "@effect/vitest";
import { expect } from "vite-plus/test";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Socket from "effect/socket/Socket";
import * as TestClock from "effect/testing/TestClock";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import {
  SpeechStreamEvent,
  DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
} from "@linecamp/contracts/speech";
import type { SpeechService, SpeechStream } from "./SpeechService.ts";
import { runSpeechSocket, speechStreamRouteLayer } from "./stream.ts";
import * as SpeechServiceModule from "./SpeechService.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Context from "effect/Context";
import * as Redacted from "effect/Redacted";
import { AuthAdministrativeClientScopes } from "@linecamp/contracts/auth";
import { SPEECH_STREAM_PATH } from "@linecamp/contracts/speech";
import * as CoordinatorAuthorization from "../auth/CoordinatorAuthorization.ts";
import * as CoordinatorPolicy from "../auth/CoordinatorPolicy.ts";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import * as WorkspaceOwner from "../auth/WorkspaceOwner.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import type * as NetAddress from "effect/net/NetAddress";

const decodeEvent = Schema.decodeUnknownSync(Schema.fromJsonString(SpeechStreamEvent));

function client(url: string, wire: { audioEncoding?: "pcm16"; partialText?: boolean } = {}) {
  const socket = new WebSocket(url);
  socket.addEventListener("open", () =>
    socket.send(
      JSON.stringify({ type: "start", options: DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS, ...wire }),
    ),
  );
  const events: SpeechStreamEvent[] = [];
  let waiter: ReturnType<typeof Promise.withResolvers<SpeechStreamEvent>> | undefined;
  socket.addEventListener("message", ({ data }) => {
    const event = decodeEvent(data);
    if (waiter) {
      waiter.resolve(event);
      waiter = undefined;
    } else events.push(event);
  });
  socket.addEventListener("error", () => waiter?.reject(new Error("Speech socket failed.")));
  socket.addEventListener("close", () => waiter?.reject(new Error("Speech socket closed.")));
  return {
    socket,
    next: () => {
      const event = events.shift();
      if (event) return Promise.resolve(event);
      waiter = Promise.withResolvers<SpeechStreamEvent>();
      return waiter.promise;
    },
  };
}

const withServer = Effect.fn("test.speech.withServer")(function* (
  startStream: SpeechService["Service"]["startStream"],
  run: (url: string) => Promise<void>,
) {
  const routes = HttpRouter.add(
    "GET",
    "/ws/voice",
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const socket = yield* request.upgrade;
      yield* runSpeechSocket(socket, { startStream }).pipe(Effect.scoped);
      return HttpServerResponse.empty();
    }),
  );
  yield* Layer.build(HttpRouter.serve(routes, { disableLogger: true, disableListenLog: true }));
  const server = yield* HttpServer.HttpServer;
  const address = server.address as NetAddress.InetAddress;
  const host = address._tag === "InetAddressV6" ? "[::1]" : "127.0.0.1";
  const url = `ws://${host}:${address.port}/ws/voice`;
  yield* Effect.promise(() => run(url));
});

it.live.each([
  { client: "older", sent: {}, expected: { audioEncoding: "float32", partialText: true } },
  {
    client: "PCM16",
    sent: { audioEncoding: "pcm16", partialText: false },
    expected: { audioEncoding: "pcm16", partialText: false },
  },
] as const)("passes an $client client's audio choices to the stream", ({ sent, expected }) => {
  const stream: SpeechStream = { feed: () => Effect.never, finish: Effect.never };
  let wire: unknown;
  return withServer(
    (_options, choices) =>
      Effect.sync(() => {
        wire = choices;
        return stream;
      }),
    async (url) => {
      const connection = client(url, sent);
      try {
        expect(await connection.next()).toEqual({ type: "ready" });
        expect(wire).toEqual(expected);
      } finally {
        connection.socket.close();
      }
    },
  ).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest));
});

it.live("acknowledges binary audio and returns the finalized transcript over a real socket", () => {
  const closed = Promise.withResolvers<void>();
  const received: number[] = [];
  const stream: SpeechStream = {
    feed: (bytes) =>
      Effect.sync(() => {
        received.push(
          new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getFloat32(0, true),
        );
        return { revision: received.length, text: { committed: "hello ", tentative: "world" } };
      }),
    finish: Effect.sync(() => {
      expect(received).toEqual([0.25, 0.5]);
      return "hello world";
    }),
  };
  return withServer(
    () => Effect.acquireRelease(Effect.succeed(stream), () => Effect.sync(() => closed.resolve())),
    async (url) => {
      const connection = client(url);
      try {
        expect(await connection.next()).toEqual({ type: "ready" });
        for (const value of [0.25, 0.5]) {
          connection.socket.send(new Float32Array([value]));
          expect(await connection.next()).toMatchObject({
            type: "update",
            text: { tentative: "world" },
          });
        }
        connection.socket.send(JSON.stringify({ type: "finish" }));
        expect(await connection.next()).toEqual({ type: "finished", text: "hello world" });
        await closed.promise;
      } finally {
        connection.socket.close();
      }
    },
  ).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest));
});

it.live("releases in-flight inference after disconnect", () => {
  const feeding = Promise.withResolvers<void>();
  const closed = Promise.withResolvers<void>();
  const stream: SpeechStream = {
    feed: () => Effect.sync(() => feeding.resolve()).pipe(Effect.andThen(Effect.never)),
    finish: Effect.succeed("unexpected"),
  };
  return withServer(
    () => Effect.acquireRelease(Effect.succeed(stream), () => Effect.sync(() => closed.resolve())),
    async (url) => {
      const connection = client(url);
      try {
        await connection.next();
        connection.socket.send(new Float32Array([0.25]));
        await feeding.promise;
        connection.socket.close();
        await closed.promise;
      } finally {
        connection.socket.close();
      }
    },
  ).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest));
});

it.live("processes pipelined audio before the finish command", () => {
  const firstFeed = Promise.withResolvers<void>();
  const releaseFirst = Promise.withResolvers<void>();
  const received: number[] = [];
  const stream: SpeechStream = {
    feed: (bytes) =>
      Effect.promise(async () => {
        const value = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getFloat32(
          0,
          true,
        );
        received.push(value);
        if (received.length === 1) {
          firstFeed.resolve();
          await releaseFirst.promise;
        }
        return { revision: received.length, text: null };
      }),
    finish: Effect.sync(() => {
      expect(received).toEqual([0.25, 0.5]);
      return "done";
    }),
  };
  return withServer(
    () => Effect.succeed(stream),
    async (url) => {
      const connection = client(url);
      try {
        expect(await connection.next()).toEqual({ type: "ready" });
        connection.socket.send(new Float32Array([0.25]));
        await firstFeed.promise;
        connection.socket.send(new Float32Array([0.5]));
        connection.socket.send(JSON.stringify({ type: "finish" }));
        releaseFirst.resolve();
        expect(await connection.next()).toMatchObject({ type: "update", revision: 1 });
        expect(await connection.next()).toMatchObject({ type: "update", revision: 2 });
        expect(await connection.next()).toEqual({ type: "finished", text: "done" });
      } finally {
        connection.socket.close();
      }
    },
  ).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest));
});

it.effect("releases the stream when a started client goes silent", () =>
  Effect.gen(function* () {
    const released = yield* Deferred.make<void>();
    let pulls = 0;
    const socket = Socket.make({
      reader: Effect.succeed({
        pull: Effect.suspend(() =>
          pulls++ === 0
            ? Effect.succeed([
                JSON.stringify({ type: "start", options: DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS }),
              ] as const)
            : Effect.never,
        ),
        upgrade: () => Effect.void,
      }),
      writer: Effect.succeed({ write: () => Effect.void, writeAll: () => Effect.void }),
    });
    const stream: SpeechStream = { feed: () => Effect.never, finish: Effect.never };
    yield* runSpeechSocket(socket, {
      startStream: () =>
        Effect.acquireRelease(Effect.succeed(stream), () => Deferred.succeed(released, undefined)),
    }).pipe(Effect.scoped, Effect.forkChild);

    yield* TestClock.adjust("1 minute");
    expect(yield* Deferred.isDone(released)).toBe(true);
  }),
);

it.effect("releases the stream when the engine never answers a frame", () =>
  Effect.gen(function* () {
    const released = yield* Deferred.make<void>();
    let pulls = 0;
    const socket = Socket.make({
      reader: Effect.succeed({
        pull: Effect.suspend((): Effect.Effect<readonly [string | Uint8Array]> => {
          const pull = pulls++;
          if (pull === 0)
            return Effect.succeed([
              JSON.stringify({ type: "start", options: DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS }),
            ]);
          if (pull === 1) return Effect.succeed([new Uint8Array(new Float32Array([0.25]).buffer)]);
          return Effect.never;
        }),
        upgrade: () => Effect.void,
      }),
      writer: Effect.succeed({ write: () => Effect.void, writeAll: () => Effect.void }),
    });
    const stream: SpeechStream = { feed: () => Effect.never, finish: Effect.never };
    yield* runSpeechSocket(socket, {
      startStream: () =>
        Effect.acquireRelease(Effect.succeed(stream), () => Deferred.succeed(released, undefined)),
    }).pipe(Effect.scoped, Effect.forkChild);

    yield* TestClock.adjust("1 minute");
    expect(yield* Deferred.isDone(released)).toBe(false);
    yield* TestClock.adjust("2 minutes");
    expect(yield* Deferred.isDone(released)).toBe(true);
  }),
);

/** The voice route with real sessions and roles, and an owner to pair devices with. */
const authorizedRoute = Effect.gen(function* () {
  const layerNode = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
  const layerConfig = ServerConfig.layerTest(process.cwd(), { prefix: "lc-speech-auth-" }).pipe(
    Layer.provide(layerNode),
  );
  const layerAuth = CoordinatorAuthorization.layer.pipe(
    Layer.provideMerge(CoordinatorPolicy.layer),
    Layer.provideMerge(WorkspaceOwner.layer),
    Layer.provideMerge(EnvironmentAuth.layer),
    Layer.provide(ManagedPolicy.layerTest()),
    Layer.provide(ServerSecretStore.layer.pipe(Layer.provide(layerConfig))),
    Layer.provide(ServerEnvironment.layerIdentity),
    Layer.provide(layerConfig),
    Layer.provideMerge(SqlitePersistence.layerMemory),
    Layer.provide(layerNode),
  );
  const stream: SpeechStream = { feed: () => Effect.never, finish: Effect.never };
  const services = yield* Layer.build(
    HttpRouter.serve(speechStreamRouteLayer, {
      disableLogger: true,
      disableListenLog: true,
    }).pipe(
      Layer.provide(
        Layer.succeed(SpeechServiceModule.SpeechService, {
          startStream: () => Effect.succeed(stream),
        } as unknown as SpeechService["Service"]),
      ),
      Layer.provideMerge(NodeHttpServer.layerTest),
      Layer.provideMerge(layerAuth),
    ),
  );
  const sessions = Context.get(services, SessionStore.SessionStore);
  const workspace = Context.get(services, WorkspaceOwner.WorkspaceOwner);
  const auth = Context.get(services, EnvironmentAuth.EnvironmentAuth);
  const pair = sessions.issue({ audience: "client", scopes: AuthAdministrativeClientScopes });
  const owner = yield* pair;
  yield* workspace.claim(owner);
  const address = Context.get(services, HttpServer.HttpServer).address as NetAddress.InetAddress;
  const host = address._tag === "InetAddressV6" ? "[::1]" : "127.0.0.1";
  const connect = (device: typeof owner) =>
    auth
      .issueWebSocketTicket(device, { use: "media" })
      .pipe(
        Effect.map(
          ({ ticket }) =>
            new WebSocket(
              `ws://${host}:${address.port}${SPEECH_STREAM_PATH}?wsTicket=${Redacted.value(ticket)}`,
            ),
        ),
      );
  return { sessions, workspace, owner, pair, connect };
});

it.live("refuses a device whose role may not operate", () =>
  Effect.gen(function* () {
    const { workspace, owner, pair, connect } = yield* authorizedRoute;
    const viewer = yield* pair;
    yield* workspace.bindSession(owner, viewer.sessionId, "viewer");
    const opens = (device: typeof owner) =>
      Effect.flatMap(connect(device), (socket) =>
        Effect.promise(
          () =>
            new Promise<boolean>((resolve) => {
              socket.addEventListener("open", () => (socket.close(), resolve(true)));
              socket.addEventListener("error", () => resolve(false));
            }),
        ),
      );

    expect(yield* opens(owner)).toBe(true);
    expect(yield* opens(viewer)).toBe(false);
  }).pipe(Effect.scoped),
);

it.live.each(["removed", "made a Viewer"] as const)(
  "ends the recording of a device that is %s",
  (change) =>
    Effect.gen(function* () {
      const { sessions, workspace, owner, pair, connect } = yield* authorizedRoute;
      const device = yield* pair;
      yield* workspace.bindSession(owner, device.sessionId, "controller");
      const record = Effect.fnUntraced(function* (session: typeof owner) {
        const socket = yield* connect(session);
        const ready = Promise.withResolvers<void>();
        const closed = Promise.withResolvers<"closed">();
        socket.addEventListener("open", () =>
          socket.send(
            JSON.stringify({ type: "start", options: DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS }),
          ),
        );
        socket.addEventListener("message", () => ready.resolve());
        socket.addEventListener("close", () => closed.resolve("closed"));
        yield* Effect.promise(() => ready.promise);
        return { socket, closed: Effect.promise(() => closed.promise) };
      });
      const kept = yield* record(owner);
      const cut = yield* record(device);
      expect(cut.socket.readyState).toBe(WebSocket.OPEN);

      if (change === "removed") yield* sessions.revoke(device.sessionId);
      else yield* workspace.bindSession(owner, device.sessionId, "viewer");

      expect(yield* cut.closed).toBe("closed");
      expect(kept.socket.readyState).toBe(WebSocket.OPEN);
      kept.socket.close();
    }).pipe(Effect.scoped),
);
