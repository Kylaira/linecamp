import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { AuthAdministrativeClientScopes } from "@linecamp/contracts/auth";
import * as HostProcess from "@linecamp/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Console from "effect/Console";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { RELAY_URL_SECRET, RELAY_ENVIRONMENT_CREDENTIAL_SECRET } from "../src/cloud/config.ts";
import * as CoordinatorActivation from "../src/auth/CoordinatorActivation.ts";
import * as CoordinatorPolicy from "../src/auth/CoordinatorPolicy.ts";
import { coordinatorActivationPreflight } from "../src/auth/coordinatorActivationPreflight.ts";
import * as HostLocalAdmin from "../src/auth/HostLocalAdmin.ts";
import * as SessionStore from "../src/auth/SessionStore.ts";
import * as WorkspaceOwner from "../src/auth/WorkspaceOwner.ts";
import * as ServerSecretStore from "../src/auth/ServerSecretStore.ts";
import * as ServerEnvironment from "../src/environment/ServerEnvironment.ts";
import * as ServerConfig from "../src/config.ts";
import * as Sqlite from "../src/persistence/Sqlite.ts";
import * as ProcessRunner from "../src/processRunner.ts";
import { acquireServerOwnership, ServerOwnershipLease } from "../src/serverOwnership.ts";

const [baseDir, operation] = process.argv.slice(2);
if (!baseDir || !operation) throw new Error("Disposable fixture directory and operation required");

const dependencies = CoordinatorActivation.layer.pipe(
  Layer.provideMerge(WorkspaceOwner.layer),
  Layer.provideMerge(CoordinatorPolicy.layer),
  Layer.provideMerge(SessionStore.layer),
  Layer.provideMerge(Sqlite.layerConfig),
  Layer.provideMerge(ServerSecretStore.layer),
  Layer.provide(ServerEnvironment.layerIdentity),
);
const encodeResult = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const program = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const ownership = yield* acquireServerOwnership(config.serverRuntimeStatePath);
  yield* Effect.gen(function* () {
    const policy = yield* CoordinatorPolicy.CoordinatorPolicy;
    if (operation.startsWith("request")) {
      const secrets = yield* ServerSecretStore.ServerSecretStore;
      if (operation.startsWith("request-relay")) {
        yield* secrets.set(
          RELAY_URL_SECRET,
          new TextEncoder().encode(
            operation === "request-relay-empty-value" ? "" : "https://synthetic-relay.invalid",
          ),
        );
        if (operation === "request-relay-linked")
          yield* secrets.set(
            RELAY_ENVIRONMENT_CREDENTIAL_SECRET,
            new TextEncoder().encode("synthetic-fixture-not-a-credential"),
          );
        if (operation === "request-relay-unreadable") {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          yield* secrets.remove(RELAY_URL_SECRET);
          yield* fs.makeDirectory(path.join(config.secretsDir, `${RELAY_URL_SECRET}.bin`));
        }
      }
      const sessions = yield* SessionStore.SessionStore;
      const owner = yield* WorkspaceOwner.WorkspaceOwner;
      const client = yield* sessions.issue({
        audience: "client",
        scopes: AuthAdministrativeClientScopes,
      });
      if ((yield* owner.status(client)).claimed) {
        const admin = yield* (yield* HostLocalAdmin.HostLocalAdmin).issue(
          AuthAdministrativeClientScopes,
        );
        yield* owner.recoverSession(admin, client.sessionId);
      } else {
        yield* owner.claim(client);
      }
      yield* (yield* CoordinatorActivation.CoordinatorActivation).request(
        client,
        (yield* policy.status).revision,
      );
    }
    if (operation === "reverse") {
      const admin = yield* (yield* HostLocalAdmin.HostLocalAdmin).issue(
        AuthAdministrativeClientScopes,
      );
      yield* (yield* CoordinatorActivation.CoordinatorActivation).reverse(
        admin,
        (yield* policy.status).revision,
      );
    }
    const allowed = yield* coordinatorActivationPreflight();
    yield* Console.log(yield* encodeResult({ allowed, policy: yield* policy.status }));
  }).pipe(
    Effect.provide(dependencies),
    Effect.provideService(ServerOwnershipLease, ownership.lease),
  );
}).pipe(
  Effect.provideService(HostProcess.HomeDirectory, baseDir),
  Effect.provide(
    Layer.mergeAll(ServerConfig.layerTest(baseDir, baseDir), ProcessRunner.layer).pipe(
      Layer.provideMerge(NodeServices.layer),
      Layer.provideMerge(NodeCrypto.layer),
    ),
  ),
  Effect.scoped,
);
await Effect.runPromise(program);
