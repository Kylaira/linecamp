import {
  bindCoordinatorRecovery,
  coordinatorRecoveryAvailable,
} from "./state/coordinatorRecovery.ts";
import {
  AVAILABLE_CONNECTION_STATE,
  PrimaryConnectionTarget,
  type PreparedConnection,
} from "./connection/model.ts";
import type { AuthSessionState } from "@linecamp/contracts/auth";
import { AuthSessionId, EnvironmentId } from "@linecamp/contracts/baseSchemas";
import type { CoordinatorSetupStatus } from "@linecamp/contracts/coordinatorSetup";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { bindRoomController, type RoomConnectionGate } from "./state/roomControllerBinding.ts";
import { expect, it } from "@effect/vitest";
import { CoordinatorSetupController } from "./coordinatorSetupController.ts";
import { coordinatorSetupConnectionAtom } from "./state/coordinatorSetup.ts";
const initial: CoordinatorSetupStatus = {
  revision: 1,
  enforcement: "off",
  state: "setup",
  supervised: true,
  blockers: [],
};
const owner = { sessionId: AuthSessionId.make("owner"), bindingRevision: "1" };
it("reconciles a lost activation response without repeating the transition", async () => {
  let status = initial;
  let activations = 0;
  const controller = new CoordinatorSetupController({
    status: async () => status,
    activate: async () => {
      activations++;
      status = { ...initial, revision: 2, enforcement: "pending", state: "restarting" };
      throw new Error("response lost");
    },
    reverse: async () => initial,
  });
  for (const role of ["viewer", "controller"] as const) {
    controller.authorize({ ...owner, role });
    await controller.change(false);
    expect(controller.getSnapshot().access).toBe("denied");
    expect(activations).toBe(0);
  }
  controller.authorize(owner);
  await controller.refresh();
  await controller.change(false);
  expect(controller.getSnapshot().status).toEqual(status);
  await controller.change(false);
  expect(activations).toBe(1);
});
it("fences late detail reads after authority loss and replacement binding", async () => {
  let resolve!: (value: CoordinatorSetupStatus) => void;
  const waiting = new Promise<CoordinatorSetupStatus>((done) => {
    resolve = done;
  });
  const controller = new CoordinatorSetupController({
    status: () => waiting,
    activate: async () => initial,
    reverse: async () => initial,
  });
  controller.authorize(owner);
  const refresh = controller.refresh();
  controller.clear();
  resolve({ ...initial, blockers: ["provider_work"] });
  await refresh;
  expect(controller.getSnapshot().status).toBeNull();
  expect(controller.getSnapshot().access).toBe("denied");
});

it("clears details through the shared AtomRegistry binding and fences old reads on reconnect", async () => {
  const registry = AtomRegistry.make();
  const access = Atom.make(AsyncResult.success(owner));
  const connection = Atom.make<RoomConnectionGate>("allowed");
  const controller = new CoordinatorSetupController({
    status: async () => initial,
    activate: async () => initial,
    reverse: async () => initial,
  });
  const stop = bindRoomController(registry, controller, access, connection);
  try {
    registry.set(access, AsyncResult.success(owner));
    await controller.refresh();
    expect(controller.getSnapshot().status).toEqual(initial);
    registry.set(connection, "checking");
    expect(controller.getSnapshot().access).toBe("checking");
    registry.set(connection, "ended");
    expect(controller.getSnapshot().status).toBeNull();
    registry.set(access, AsyncResult.success(owner));
    expect(controller.getSnapshot().access).toBe("denied");
  } finally {
    stop();
    registry.dispose();
  }
});

it.each(["access:write", "orchestration:operate"] as const)(
  "clears details and late reads on live loss of %s without refreshing",
  async (lostScope) => {
    const registry = AtomRegistry.make();
    const sessionState = {
      authenticated: true,
      auth: {
        policy: "remote-reachable",
        bootstrapMethods: [],
        sessionMethods: [],
        sessionCookieName: "lc_session",
      },
      scopes: ["orchestration:read", "access:write", "orchestration:operate"],
    } satisfies AuthSessionState;
    const session = Atom.make(AsyncResult.success(sessionState));
    const access = Atom.make(AsyncResult.success(owner));
    const connection = Atom.make<RoomConnectionGate>("allowed");
    const delayed = Promise.withResolvers<CoordinatorSetupStatus>();
    let hold = false;
    const controller = new CoordinatorSetupController({
      status: async () => (hold ? delayed.promise : initial),
      activate: async () => initial,
      reverse: async () => initial,
    });
    const stop = bindRoomController(
      registry,
      controller,
      access,
      coordinatorSetupConnectionAtom(connection, session),
    );
    try {
      registry.set(access, AsyncResult.success(owner));
      await controller.refresh();
      expect(controller.getSnapshot().status).toEqual(initial);
      hold = true;
      const late = controller.refresh();
      registry.set(
        session,
        AsyncResult.success({
          ...sessionState,
          scopes: sessionState.scopes.filter((scope) => scope !== lostScope),
        }),
      );
      expect(controller.getSnapshot().access).toBe("denied");
      expect(controller.getSnapshot().status).toBeNull();
      registry.set(access, AsyncResult.success(owner));
      delayed.resolve({ ...initial, blockers: ["provider_work"] });
      await late;
      expect(controller.getSnapshot().access).toBe("denied");
      expect(controller.getSnapshot().status).toBeNull();
    } finally {
      delayed.resolve(initial);
      stop();
      registry.dispose();
    }
  },
);

it.each(["access:write", "orchestration:operate"] as const)(
  "fences parked HTTP replies on observed loss of %s and hides older hosts",
  async (lostScope) => {
    const registry = AtomRegistry.make();
    const target = new PrimaryConnectionTarget({
      environmentId: EnvironmentId.make("parked"),
      label: "Parked",
      httpBaseUrl: "https://example.test",
      wsBaseUrl: "wss://example.test",
    });
    const prepared: PreparedConnection = {
      target,
      environmentId: target.environmentId,
      label: target.label,
      httpBaseUrl: target.httpBaseUrl,
      socketUrl: "wss://example.test/ws",
      httpAuthorization: null,
      descriptor: {
        environmentId: target.environmentId,
        label: target.label,
        serverVersion: "1.0.0",
        platform: { os: "linux", arch: "x64" },
        capabilities: { coordinatorSetup: true, repositoryIdentity: false },
      },
    };
    const state = {
      ...AVAILABLE_CONNECTION_STATE,
      desired: true,
      coordinatorAccess: { status: "blocked", enforcement: "pending" },
    } as const;
    const sessionState: AuthSessionState = {
      authenticated: true,
      auth: {
        policy: "remote-reachable",
        bootstrapMethods: [],
        sessionMethods: [],
        sessionCookieName: "lc_session",
      },
      scopes: ["access:write", "orchestration:operate"],
    };
    const session = Atom.make(AsyncResult.success(sessionState));
    const available = Atom.make((get) =>
      coordinatorRecoveryAvailable(prepared, state, get(session)),
    );
    const delayed = Promise.withResolvers<CoordinatorSetupStatus>();
    let hold = false;
    const controller = new CoordinatorSetupController(
      {
        status: async () => (hold ? delayed.promise : initial),
        reverse: async () => initial,
        activate: async () => initial,
      },
      true,
    );
    const stop = bindCoordinatorRecovery(registry, controller, available);
    try {
      await controller.refresh();
      expect(controller.getSnapshot().status).toEqual(initial);
      const { descriptor: _descriptor, ...older } = prepared;
      expect(
        coordinatorRecoveryAvailable(older, state, AsyncResult.success(sessionState)),
      ).toBeNull();
      hold = true;
      const late = controller.refresh();
      registry.set(
        session,
        AsyncResult.success({
          ...sessionState,
          scopes: (sessionState.scopes ?? []).filter((scope) => scope !== lostScope),
        }),
      );
      expect(controller.getSnapshot().access).toBe("denied");
      delayed.resolve({ ...initial, blockers: ["private"] });
      await late;
      expect(controller.getSnapshot().status).toBeNull();
    } finally {
      delayed.resolve(initial);
      stop();
      registry.dispose();
    }
  },
);
