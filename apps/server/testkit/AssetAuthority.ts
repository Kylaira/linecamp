import * as AuthSessions from "../src/persistence/AuthSessions.ts";
import * as Deferred from "effect/Deferred";
import * as Context from "effect/Context";
import { EnvironmentId } from "@linecamp/contracts/baseSchemas";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpServer from "effect/http/HttpServer";
import * as NetAddress from "effect/net/NetAddress";
import * as CoordinatorPolicy from "../src/auth/CoordinatorPolicy.ts";
import * as WorkspaceOwner from "../src/auth/WorkspaceOwner.ts";
import * as SessionStore from "../src/auth/SessionStore.ts";
import * as ServerSecretStore from "../src/auth/ServerSecretStore.ts";
import * as ServerEnvironment from "../src/environment/ServerEnvironment.ts";
import * as ServerConfig from "../src/config.ts";
import * as Sqlite from "../src/persistence/Sqlite.ts";
import * as McpSessionRegistry from "../src/mcp/McpSessionRegistry.ts";

const host = Layer.succeed(
  HttpServer.HttpServer,
  HttpServer.HttpServer.of({
    address: NetAddress.inetAddressFromIpStringUnsafe("127.0.0.1", 43123),
    serve: () => Effect.void,
  }),
);
export const layer = Layer.mergeAll(
  WorkspaceOwner.layer,
  McpSessionRegistry.layer.pipe(
    Layer.provide(
      Layer.succeed(ServerEnvironment.ServerEnvironment, {
        getEnvironmentId: Effect.succeed(EnvironmentId.make("asset-test")),
        getDescriptor: Effect.die("unused descriptor"),
      }),
    ),
  ),
).pipe(
  Layer.provideMerge(CoordinatorPolicy.layer),
  Layer.provideMerge(SessionStore.layer),
  Layer.provideMerge(Sqlite.layerMemory),
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(ServerEnvironment.layerIdentity),
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "lc-asset-authority-" })),
  Layer.provide(host),
  Layer.provide(NodeServices.layer),
  Layer.provide(NodeCrypto.layer),
);

// Delay one real persistence read after a test reaches its I/O boundary. Authorization
// still runs against the actual session rows and owner bindings.
export const sessionReadGate = Effect.fn("TestAssetAuthority.sessionReadGate")(function* () {
  const rows = yield* AuthSessions.AuthSessionRepository;
  const entered = yield* Deferred.make<void>();
  const release = yield* Deferred.make<void>();
  let armed = false;
  const context = yield* Layer.build(
    // Avoid reusing the owner service built before the repository gate was installed.
    Layer.fresh(WorkspaceOwner.layer).pipe(
      Layer.provide(
        Layer.succeed(AuthSessions.AuthSessionRepository, {
          ...rows,
          getById: (input) =>
            Effect.gen(function* () {
              const row = yield* rows.getById(input);
              if (armed) {
                armed = false;
                yield* Deferred.succeed(entered, undefined);
                yield* Deferred.await(release);
              }
              return row;
            }),
        }),
      ),
    ),
  );
  return {
    owner: Context.get(context, WorkspaceOwner.WorkspaceOwner),
    arm: Effect.sync(() => {
      armed = true;
    }),
    entered: Deferred.await(entered),
    release: Deferred.succeed(release, undefined),
  };
});
