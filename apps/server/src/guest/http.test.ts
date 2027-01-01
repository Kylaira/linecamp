import * as NodeStream from "@effect/platform-node/NodeStream";
import * as SqlClient from "effect/sql/SqlClient";
import * as Exit from "effect/Exit";
import * as Stream from "effect/Stream";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { protectedResponse } from "../auth/http.ts";
import * as CoordinatorPolicy from "../auth/CoordinatorPolicy.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpPlatform from "@effect/platform-node/NodeHttpPlatform";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  CommandId,
  EventId,
  MessageId,
  ProjectId,
  ThreadId,
  TurnItemId,
} from "@linecamp/contracts/baseSchemas";
import {
  GUEST_HISTORY_ROUTE,
  GUEST_ROUTE_PREFIX,
  GUEST_SHARE_PARAM,
  guestSessionCookieName,
} from "@linecamp/contracts/guestShare";
import { GuestStreamEvent } from "@linecamp/contracts/guestStream";
import {
  OrchestrationV2ThreadHistoryPage,
  type OrchestrationV2TurnItem,
} from "@linecamp/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@linecamp/contracts/providerInstance";
import type * as ProviderAdapter from "@linecamp/provider-core/server/ProviderAdapter";
import * as RelayClient from "@linecamp/shared/relayClient";
import { assert, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as HttpRouter from "effect/http/HttpRouter";

import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ManagedEndpointRuntime from "../cloud/ManagedEndpointRuntime.ts";
import * as RelayClientLedger from "../cloud/RelayClientLedger.ts";
import * as ServerConfig from "../config.ts";
import { CodexProviderCapabilities } from "../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as CommandOutputHub from "../orchestration-v2/CommandOutputHub.ts";
import * as EffectOutbox from "../orchestration-v2/EffectOutbox.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as DocumentText from "../provider/DocumentText.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as AnalyticsService from "../telemetry/AnalyticsService.ts";
import * as GuestShareService from "./GuestShareService.ts";
import * as GuestHttp from "./http.ts";

const decodeGuestStreamEvent = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.toCodecJson(GuestStreamEvent)),
);
const decodeHistoryPage = Schema.decodeUnknownSync(
  Schema.toCodecJson(OrchestrationV2ThreadHistoryPage),
);

const instanceId = ProviderInstanceId.make("codex");
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("No provider process needed for guest HTTP wire tests"),
} satisfies ProviderAdapter.ProviderAdapter["Service"];

const makeLayerGuest = () => {
  const layerDatabase = SqlitePersistence.layerMemory;
  const layerConfig = ServerConfig.layerTest(process.cwd(), { prefix: "lc-guest-http-" });
  const layerPolicy = ManagedPolicy.layerTest({
    schemaVersion: 1,
    organization: "Test",
    limits: { telemetry: false },
  });
  const layerOrchestration = Layer.mergeAll(
    layerDatabase,
    ProjectionStore.layer.pipe(Layer.provide(layerDatabase)),
    EffectOutbox.layer.pipe(Layer.provide(layerDatabase)),
    ProviderReplayHarness.layerWithRegistry(
      { name: "guest-http" },
      ProviderAdapterRegistry.layerFromAdapters([adapter]),
      { databaseLayer: layerDatabase, runEffectWorker: false },
    ),
  );
  const layerRelayClient = Layer.unwrap(
    Effect.map(ServerConfig.ServerConfig, (config) =>
      RelayClient.layerCloudflared({ baseDir: config.baseDir }),
    ),
  );
  const layerConnect = Layer.effect(
    ManagedEndpointRuntime.CloudManagedEndpointRuntime,
    Effect.map(ManagedEndpointRuntime.CloudManagedEndpointRuntime, (real) =>
      ManagedEndpointRuntime.CloudManagedEndpointRuntime.of({
        ...real,
        inspectConnector: Effect.succeed({
          pid: 1,
          readyConnections: 1,
          hostname: "env.lc.test",
          origin: null,
          protocol: "http2",
          connectedOrConfiguredAt: Effect.succeed(0),
          tunnelChanged: Effect.succeed(false),
        }),
      }),
    ),
  ).pipe(
    Layer.provide(ManagedEndpointRuntime.layer),
    Layer.provide(layerRelayClient),
    Layer.provide(RelayClientLedger.layerTest),
    Layer.provide(layerPolicy),
    Layer.provide(FetchHttpClient.layer),
  );
  const layerAnalytics = AnalyticsService.layer.pipe(
    Layer.provide(layerPolicy),
    Layer.provide(FetchHttpClient.layer),
  );
  return GuestShareService.layer.pipe(
    Layer.provideMerge(CoordinatorPolicy.layer.pipe(Layer.provideMerge(layerDatabase))),
    Layer.provideMerge(CommandOutputHub.layer.pipe(Layer.provideMerge(layerOrchestration))),
    Layer.provide(ProviderRegistry.layerEmpty),
    Layer.provideMerge(ServerSettings.layerTest({ guestSharingEnabled: true })),
    Layer.provide(layerConnect),
    Layer.provide(layerAnalytics),
    Layer.provide(ServerSecretStore.layer),
    Layer.provide(DocumentText.layer),
    Layer.provideMerge(layerConfig),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
};

const decodeGuestSseDiscriminator = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      type: Schema.optional(Schema.String),
    }),
  ),
);
const decodeRawGuestSnapshotEvent = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      item: Schema.Struct({
        ids: Schema.optional(Schema.Array(Schema.String)),
      }),
    }),
  ),
);

async function readFirstThreadSseEventJson(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  assert.isDefined(reader);
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const { value, done } = await reader!.read();
      if (value) buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.startsWith("data: ")) continue;
        const json = line.slice("data: ".length);
        const parsed = decodeGuestSseDiscriminator(json);
        if (parsed.type === "thread") return json;
      }
      if (done) break;
    }
  } finally {
    await reader!.cancel();
  }
  return assert.fail("Expected a thread SSE event.");
}

it.live("negotiates compact guest SSE snapshots and history pages on the wire", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const threadId = ThreadId.make("thread:guest-compact");
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const realGuestShares = yield* GuestShareService.GuestShareService;

      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("create:guest-compact"),
        threadId,
        projectId: ProjectId.make("project:guest-compact"),
        title: "Compact guest wire check",
        modelSelection: { instanceId, model: "gpt-5.1-codex" },
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("message:guest-compact"),
        threadId,
        messageId: MessageId.make("msg:guest-seed"),
        text: "Seed run",
        attachments: [],
        dispatchMode: { type: "defer_start" },
        createdBy: "user",
        creationSource: "web",
      });
      const runId = (yield* orchestrator.getThreadSnapshotWindow(threadId, { rowLimit: 10 }))
        .projection.runs[0]!.id;
      const now = yield* DateTime.now;
      const olderItemId = TurnItemId.make("item:guest-old");
      const latestItemId = TurnItemId.make("item:guest-latest");
      const turnItem = (id: TurnItemId, ordinal: number, payload: object) => ({
        id: EventId.make(`event:${id}`),
        type: "turn-item.updated" as const,
        threadId,
        driver: ProviderDriverKind.make("codex"),
        providerInstanceId: instanceId,
        occurredAt: now,
        payload: {
          id,
          threadId,
          runId,
          nodeId: null,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal,
          title: null,
          status: "completed" as const,
          startedAt: now,
          completedAt: now,
          updatedAt: now,
          messageId: MessageId.make(id),
          ...payload,
        } as OrchestrationV2TurnItem,
      });
      yield* eventSink.write({
        events: [
          turnItem(olderItemId, 1, {
            type: "assistant_message",
            text: "Older guest history check",
            streaming: false,
          }),
          ...Array.from({ length: 24 }, (_, index) =>
            turnItem(TurnItemId.make(`item:guest-ask-${index}`), index + 2, {
              type: "user_message",
              text: `Ask ${index}`,
              createdBy: "user",
              creationSource: "web",
              inputIntent: "turn_start",
              attachments: [],
            }),
          ),
          turnItem(latestItemId, 26, {
            type: "assistant_message",
            text: "Compact guest wire check",
            streaming: false,
          }),
        ],
      });

      const { url } = yield* realGuestShares.create({ threadId });
      const credential = url.slice(url.indexOf("#") + 1);
      const { token, shareId } = yield* realGuestShares.redeem({ credential, name: "Sam" });

      const seenStreamOptions: Array<
        Parameters<GuestShareService.GuestShareService["Service"]["stream"]>[1]
      > = [];
      const layerApp = GuestHttp.layer.pipe(
        Layer.provideMerge(
          Layer.succeed(
            CoordinatorPolicy.CoordinatorPolicy,
            yield* CoordinatorPolicy.CoordinatorPolicy,
          ),
        ),
        Layer.provideMerge(
          Layer.succeed(
            GuestShareService.GuestShareService,
            GuestShareService.GuestShareService.of({
              ...realGuestShares,
              stream: (session, options) => {
                seenStreamOptions.push(options);
                return realGuestShares.stream(session, options);
              },
            }),
          ),
        ),
        Layer.provideMerge(
          Layer.mergeAll(NodeHttpPlatform.layer, NodeServices.layer, NodeCrypto.layerDigest),
        ),
      );
      const { handler, dispose } = HttpRouter.toWebHandler(layerApp, { disableLogger: true });
      yield* Effect.addFinalizer(() => Effect.promise(dispose));
      const cookie = `${guestSessionCookieName(shareId)}=${token}`;

      // Default requests without opt-in flags stay uncompacted for older guest pages.
      const defaultStreamResponse = yield* Effect.promise(() =>
        handler(
          new Request(
            `http://localhost${GUEST_ROUTE_PREFIX}/stream?${GUEST_SHARE_PARAM}=${shareId}`,
            { headers: { cookie } },
          ),
        ),
      );
      assert.strictEqual(defaultStreamResponse.status, 200);
      assert.strictEqual(
        defaultStreamResponse.headers.get("cache-control"),
        "no-store, no-transform",
      );
      const defaultRawEventJson = yield* Effect.promise(() =>
        readFirstThreadSseEventJson(defaultStreamResponse),
      );
      const defaultRawEvent = decodeRawGuestSnapshotEvent(defaultRawEventJson);
      assert.isUndefined(defaultRawEvent.item.ids);
      const defaultDecodedEvent = decodeGuestStreamEvent(defaultRawEventJson);
      if (defaultDecodedEvent.type !== "thread" || defaultDecodedEvent.item.kind !== "snapshot") {
        return assert.fail("Expected a thread snapshot event.");
      }
      assert.isUndefined(defaultDecodedEvent.item.turnItemsOmitLocalVisible);
      assert.isAbove(defaultDecodedEvent.item.projection.turnItems.length, 0);
      const historyCursor = defaultDecodedEvent.item.historyCursor ?? null;
      assert.isNotNull(historyCursor);

      const streamResponse = yield* Effect.promise(() =>
        handler(
          new Request(
            `http://localhost${GUEST_ROUTE_PREFIX}/stream?${GUEST_SHARE_PARAM}=${shareId}&compactTurnItems=1&dedupeBodies=1&compactIds=1&textDeltas=1&compactItemBodies=1&pruneOffWindowMessages=1`,
            {
              headers: { cookie },
            },
          ),
        ),
      );
      assert.strictEqual(streamResponse.status, 200);
      assert.strictEqual(streamResponse.headers.get("cache-control"), "no-store, no-transform");
      const rawEventJson = yield* Effect.promise(() => readFirstThreadSseEventJson(streamResponse));
      const rawEvent = JSON.parse(rawEventJson) as {
        readonly item: { readonly ids?: ReadonlyArray<string> };
      };
      assert.isArray(rawEvent.item.ids);
      const decodedEvent = decodeGuestStreamEvent(rawEventJson);
      if (decodedEvent.type !== "thread" || decodedEvent.item.kind !== "snapshot") {
        return assert.fail("Expected a thread snapshot event.");
      }
      assert.strictEqual(decodedEvent.item.turnItemsOmitLocalVisible, true);
      assert.strictEqual(decodedEvent.item.projection.turnItems.length, 0);
      assert.isTrue(
        decodedEvent.item.projection.visibleTurnItems.some((row) => row.item.id === latestItemId),
      );
      assert.deepStrictEqual(seenStreamOptions, [
        {
          compactTurnItems: false,
          dedupeBodies: false,
          compactIds: false,
          textDeltas: false,
          compactItemBodies: false,
          pruneOffWindowMessages: false,
        },
        {
          compactTurnItems: true,
          dedupeBodies: true,
          compactIds: true,
          textDeltas: true,
          compactItemBodies: true,
          pruneOffWindowMessages: true,
        },
      ]);

      const defaultHistoryResponse = yield* Effect.promise(() =>
        handler(
          new Request(
            `http://localhost${GUEST_HISTORY_ROUTE}?${GUEST_SHARE_PARAM}=${shareId}&cursor=${encodeURIComponent(historyCursor!)}`,
            { headers: { cookie } },
          ),
        ),
      );
      assert.strictEqual(defaultHistoryResponse.status, 200);
      const defaultRawHistory = (yield* Effect.promise(() => defaultHistoryResponse.json())) as {
        readonly ids?: ReadonlyArray<string>;
      };
      assert.isUndefined(defaultRawHistory.ids);

      const historyResponse = yield* Effect.promise(() =>
        handler(
          new Request(
            `http://localhost${GUEST_HISTORY_ROUTE}?${GUEST_SHARE_PARAM}=${shareId}&cursor=${encodeURIComponent(historyCursor!)}&compactIds=1&compactItemBodies=1`,
            { headers: { cookie } },
          ),
        ),
      );
      assert.strictEqual(historyResponse.status, 200);
      const rawHistory = (yield* Effect.promise(() => historyResponse.json())) as {
        readonly ids?: ReadonlyArray<string>;
      };
      assert.isArray(rawHistory.ids);
      const decodedHistory = decodeHistoryPage(rawHistory);
      assert.isTrue(decodedHistory.items.some((row) => row.item.id === olderItemId));
      const sql = yield* SqlClient.SqlClient;
      const policy = yield* CoordinatorPolicy.CoordinatorPolicy;
      yield* sql`UPDATE coordinator_policy SET enabled = 1, revision = revision + 1`;
      yield* policy.reload;
      for (const endpoint of [
        "redeem",
        "messages",
        "session",
        "stream",
        "render",
        "item",
        "history",
        "command-output",
        "attachment",
        "media",
      ]) {
        let reads = 0;
        const post = endpoint === "redeem" || endpoint === "messages";
        const request = new Request(
          `http://localhost${GUEST_ROUTE_PREFIX}/${endpoint}?share=${shareId}&item=x&id=x&path=x&cursor=x`,
          {
            method: post ? "POST" : "GET",
            headers: { cookie, "content-type": "application/json" },
            ...(post
              ? {
                  body: new ReadableStream(
                    {
                      pull(controller) {
                        reads++;
                        controller.close();
                      },
                    },
                    { highWaterMark: 0 },
                  ),
                  duplex: "half",
                }
              : {}),
          },
        );
        const denied = yield* Effect.promise(() => handler(request));
        assert.equal(denied.status, 403, endpoint);
        assert.equal(reads, 0, endpoint);
      }
    }),
  ).pipe(Effect.provide(makeLayerGuest())),
);

it.effect.each(["buffered", "stream", "nativeRaw"] as const)(
  "guest %s response cannot release protected bytes after policy invalidation",
  (kind) =>
    Effect.gen(function* () {
      const policy = yield* CoordinatorPolicy.CoordinatorPolicy;
      const sql = yield* SqlClient.SqlClient;
      const admission = yield* CoordinatorPolicy.externalAdmission;
      const native = yield* NodeStream.toReadable(Stream.make(new Uint8Array([1, 2, 3])));
      const response =
        kind === "nativeRaw"
          ? HttpServerResponse.raw(native)
          : kind === "buffered"
            ? HttpServerResponse.uint8Array(new Uint8Array([1, 2, 3]))
            : HttpServerResponse.stream(Stream.make(new Uint8Array([1, 2, 3])));
      const guarded = yield* protectedResponse(admission.check, admission.invalidated, {
        privateCache: false,
        rejectUnsupported: true,
      })(Effect.succeed(response));
      yield* sql`UPDATE coordinator_policy SET enabled = 1, revision = revision + 1`;
      yield* policy.reload;
      yield* sql`UPDATE coordinator_policy SET enabled = 0, revision = revision + 1`;
      yield* policy.reload;
      if (guarded.body._tag !== "Stream") return assert.fail("Expected guarded stream");
      let bytes = 0;
      yield* guarded.body.stream.pipe(
        Stream.tap((chunk) =>
          Effect.sync(() => {
            bytes += chunk.length;
          }),
        ),
        Stream.runDrain,
        Effect.exit,
      );
      assert.equal(bytes, 0);
      if (kind === "nativeRaw") assert.isTrue(native.destroyed);
      native.destroy();
    }).pipe(
      Effect.scoped,
      Effect.provide(
        CoordinatorPolicy.layer.pipe(
          Layer.provideMerge(SqlitePersistence.layerMemory),
          Layer.provide(NodeServices.layer),
        ),
      ),
    ),
);

it.effect("guest setup and final response checks cancel held work and clean native bodies", () =>
  Effect.gen(function* () {
    const policy = yield* CoordinatorPolicy.CoordinatorPolicy;
    const sql = yield* SqlClient.SqlClient;
    const admission = yield* CoordinatorPolicy.externalAdmission;
    const entered = yield* Deferred.make<void>();
    const held = yield* Deferred.make<void>();
    const native = yield* NodeStream.toReadable(Stream.make(new Uint8Array([1])));
    let checks = 0;
    const check = Effect.suspend(() =>
      ++checks === 2
        ? Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(held)))
        : admission.check,
    );
    const pending = yield* protectedResponse(check, admission.invalidated, {
      privateCache: false,
      rejectUnsupported: true,
    })(Effect.succeed(HttpServerResponse.raw(native))).pipe(Effect.scoped, Effect.forkScoped);
    yield* Deferred.await(entered);
    yield* sql`UPDATE coordinator_policy SET enabled = 1, revision = revision + 1`;
    yield* policy.reload;
    assert.isTrue(Exit.isFailure(yield* Fiber.await(pending)));
    assert.isTrue(native.destroyed);
  }).pipe(
    Effect.scoped,
    Effect.provide(
      CoordinatorPolicy.layer.pipe(
        Layer.provideMerge(SqlitePersistence.layerMemory),
        Layer.provide(NodeServices.layer),
      ),
    ),
  ),
);
