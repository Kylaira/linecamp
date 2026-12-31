import * as Clock from "effect/Clock";
import * as TestClock from "effect/testing/TestClock";
import * as Deferred from "effect/Deferred";
import * as Stream from "effect/Stream";
import * as Option from "effect/Option";
import { presentConnectionState } from "../src/connection/presentation.ts";
import { EnvironmentServers } from "../src/state/environmentServers.ts";
import { ORCHESTRATION_PROTOCOL_VERSION } from "@linecamp/contracts/environment";
import { WS_METHODS } from "@linecamp/contracts/rpc";
import { describe, expect, it } from "@effect/vitest";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";

import { setBackgroundUse } from "../src/connection/backgroundUse.ts";
import * as ClientCapabilities from "../src/platform/capabilities.ts";
import * as Story from "../testkit/story/Story.ts";

const { Auth, Connection, Onboarding, Shell } = Story;

describe("Spec: Connection Lifecycle, Routing, Wakeups, and Registry", () => {
  it.effect(
    "ignores offline for primary, gates relay while offline, honors retryNow, and prioritizes disconnect over wakeups",
    () => {
      const primary = Story.Host.define("env-primary", {
        label: "Local Mac",
        httpBaseUrl: "http://127.0.0.1:3773",
      });
      const remote = Story.Host.define("env-remote", {
        label: "Remote Box",
        httpBaseUrl: "https://remote.example.test",
      });

      return Story.make({
        name: "startup-offline-gating-and-disconnect-priority",
        initialNetworkStatus: "offline",
        initialCloudAccount: { accountId: "account-1" },
        hosts: [primary, remote],
      })(
        Story.Relay.linkHost(remote),
        Story.Client.setPlatformPrimary(primary),
        Story.Client.registerRelay(remote),

        Story.Client.awaitConnected(primary, { minGeneration: 1 }),
        Story.Client.awaitPhase(remote, "offline"),
        Connection.expectTransport(remote, { relayConnectCalls: 0, socketCount: 0 }),

        Story.Client.retryNow(remote),
        Story.Client.awaitConnected(remote, { minGeneration: 1 }),

        // Explicit disconnect beats concurrent wakeups and closes socket.
        Story.Network.wakeup("application-active"),
        Story.Network.wakeup("credentials-changed"),
        Story.Client.setEnabled(remote, false),
        Story.Client.awaitPhase(remote, "available"),
        Connection.expectStorage(remote, { disabled: true }),
        Connection.expectTransport(remote, { allSocketsClosed: true }),
      );
    },
  );

  it.effect(
    "self-heals crashed connectivity stream on online and presents involuntary close as reconnecting while keeping cached config",
    () => {
      const remote = Story.Host.define("env-remote-heal", {
        label: "Remote Box",
        httpBaseUrl: "https://remote-heal.example.test",
      });

      return Story.make({
        name: "self-healing-connectivity-and-involuntary-close",
        initialNetworkStatus: "offline",
        initialCloudAccount: { accountId: "account-1" },
        hosts: [remote],
      })(
        Story.Relay.linkHost(remote),
        Story.Client.registerRelay(remote),
        Story.Client.awaitPhase(remote, "offline"),

        Story.Network.crashConnectivityStream(),
        Story.advance("2 seconds"),
        Story.Network.setStatus("online"),
        Story.Client.awaitConnected(remote, { minGeneration: 1 }),

        Connection.seedServerConfigCache(remote),
        Connection.setEndpoint(remote, { socketOpenDelay: "50 millis" }),
        Story.Host.dropSockets(remote, { code: 1012 }),
        Story.Client.awaitPhase(remote, "backoff"),
        Connection.expectState(remote, {
          phase: "backoff",
          presented: { phase: "reconnecting" },
        }),
        Story.Network.wakeup("application-active"),
        Story.Client.awaitPhase(remote, "connecting"),
        Connection.expectState(remote, {
          phase: "connecting",
          presented: {
            phase: ["connecting", "reconnecting"],
            error: null,
            traceId: null,
          },
        }),
        Connection.setEndpoint(remote, { socketOpenDelay: null }),
        Story.advance("1 second"),
        Story.Client.awaitConnected(remote, { minGeneration: 2 }),
        Connection.expectStorage(remote, { hasServerConfigCache: true }),
      );
    },
  );

  it.effect(
    "opens a paired DPoP socket without waiting for its ticket, and uses tickets once a header upgrade is refused",
    () => {
      const paired = Story.Host.define("env-dpop-headers", {
        label: "Paired Box",
        httpBaseUrl: "http://192.168.1.70:3773",
        dpopEnabled: true,
      });
      const bearer = Story.Host.define("env-bearer-tickets", {
        label: "Bearer Box",
        httpBaseUrl: "https://bearer.example.test",
      });
      const tickets = (count: number) => ({
        httpRequests: { pathname: "/api/auth/websocket-ticket/rpc", count },
      });

      return Story.make({
        name: "direct-dpop-header-upgrade-and-ticket-fallback",
        connection: { directWebSocketHeaders: "dpop" },
        hosts: [paired, bearer],
      })(
        // DPoP-only headers leave a Bearer pairing on tickets, which a proxy that drops
        // upgrade headers lets through.
        Connection.setEndpoint(bearer, { headerSockets: "refused" }),
        Story.Client.registerBearer(bearer),
        Story.Client.awaitConnected(bearer, { minGeneration: 1 }),
        Connection.expectTransport(bearer, { socketCount: 1, ...tickets(1) }),

        // The ticket is requested beside the socket with headers, which does not wait for it: the
        // clock stands still here, so the ticket never arrives.
        Auth.setHostFault(paired, { wsTicket: { status: "slow", delay: "4 seconds" } }),
        Story.Client.pair(paired),
        Story.Client.awaitConnected(paired, { minGeneration: 1 }),
        Connection.expectTransport(paired, { socketCount: 1, ...tickets(1) }),

        Connection.setEndpoint(paired, { headerSockets: "refused", httpDelay: "20 millis" }),
        Auth.setHostFault(paired, { wsTicket: { status: 503, once: true } }),
        Story.Host.dropSockets(paired, { code: 1012 }),
        Story.Client.awaitPhase(paired, "backoff"),
        Story.Client.retryNow(paired),
        Connection.stepUntil(paired, { step: "10 millis", maxSteps: 10, phase: "connecting" }),
        Connection.stepUntil(paired, { step: "10 millis", maxSteps: 10, phase: "backoff" }),
        Connection.expectTransport(paired, { socketCount: 2, ...tickets(2) }),
        Connection.setEndpoint(paired, { httpDelay: null }),

        // The address is remembered even though the ticket failed too, so the next connects do
        // not repeat the refused upgrade.
        Story.Client.retryNow(paired),
        Story.Client.awaitConnected(paired, { minGeneration: 2 }),
        Connection.expectTransport(paired, { socketCount: 3, ...tickets(3) }),

        // An hour later the reason may have passed, so headers are tried again.
        Connection.setEndpoint(paired, { headerSockets: "ok" }),
        Story.advance("1 hour"),
        Story.Host.dropSockets(paired, { code: 1012 }),
        Story.Client.awaitPhase(paired, "backoff"),
        Story.Client.retryNow(paired),
        Story.Client.awaitConnected(paired, { minGeneration: 3 }),
        Connection.expectTransport(paired, { socketCount: 4, ...tickets(4) }),
      );
    },
  );

  // Whatever a host does with header sockets, they may only cost a connect two seconds. The token
  // for the ticket goes out at once, while the address has just shown that it is the host's.
  for (const headerSockets of ["ignored", "closed", "silent"] as const) {
    it.effect(
      `a host with ${headerSockets} header sockets connects with a ticket soon after`,
      () => {
        const box = Story.Host.define(`env-${headerSockets}-headers`, {
          label: "No Headers",
          httpBaseUrl: "http://192.168.1.61:3773",
          dpopEnabled: true,
        });
        return Story.make({
          name: `header-sockets-${headerSockets}`,
          connection: { directWebSocketHeaders: "dpop" },
          hosts: [box],
        })(
          Story.Client.pair(box),
          Story.Client.awaitConnected(box, { minGeneration: 1 }),
          Connection.setEndpoint(box, { headerSockets }),
          Story.Host.dropSockets(box, { code: 1012 }),
          Story.Client.awaitPhase(box, "backoff"),
          Story.advance("400 millis"),
          Connection.expectTransport(box, {
            httpRequests: { pathname: "/api/auth/websocket-ticket/rpc", count: 2 },
          }),
          Connection.stepUntil(box, { step: "100 millis", maxSteps: 30, connected: true }),
          Connection.expectState(box, { phase: "connected" }),

          // Android stops the timers of a closed app, so nothing waits for one there.
          Story.advance("1 hour"),
          Story.do("the app is left", (state) => state.platform.appState.set("background")),
          Story.Host.dropSockets(box, { code: 1012 }),
          Story.Client.awaitPhase(box, "backoff"),
          Story.advance("400 millis"),
          Story.Client.awaitConnected(box, { minGeneration: 3 }),
        );
      },
    );
  }

  it.effect("a slow host that ignores header sockets connects within the setup time", () => {
    const box = Story.Host.define("env-slow-setup", {
      label: "Slow Setup",
      httpBaseUrl: "http://100.64.1.62:3773",
      dpopEnabled: true,
    });
    return Story.make({
      name: "ignored-header-upgrade-slow-setup",
      connection: { directWebSocketHeaders: "dpop" },
      hosts: [box],
    })(
      Story.Client.pair(box),
      Story.Client.awaitConnected(box, { minGeneration: 1 }),
      Connection.setEndpoint(box, { httpSilent: true }),
      Story.Host.dropSockets(box, { code: 1012 }),
      Story.advance("65 minutes"),
      Connection.setEndpoint(box, {
        httpSilent: false,
        httpDelay: "9 seconds",
        headerSockets: "ignored",
      }),
      Story.Network.setStatus("offline"),
      Story.Network.setStatus("online"),
      Story.Client.awaitPhase(box, "connecting"),

      // The descriptor, a new token and a ticket take 14.9 of the 15 s for setup. The ticket is in
      // time, so its socket may open later than that.
      Story.advance("5 seconds"),
      Connection.setEndpoint(box, { httpDelay: "5400 millis" }),
      Story.advance("4 seconds"),
      Connection.setEndpoint(box, { httpDelay: "500 millis" }),
      Story.advance("5400 millis"),
      Connection.stepUntil(box, { step: "100 millis", maxSteps: 14, connected: true }),
      Connection.expectState(box, { phase: "connected" }),
    );
  });

  // A token sent later than the address check can reach another machine.
  it.effect("a socket carries no token while the device id still loads from storage", () => {
    const box = Story.Host.define("env-ticket-only", {
      label: "Ticket Only",
      httpBaseUrl: "http://192.168.1.63:3773",
      dpopEnabled: true,
    });
    return Story.make({
      name: "header-upgrade-not-offered",
      connection: { directWebSocketHeaders: "dpop" },
      hosts: [box],
    })(
      Story.Client.pair(box),
      Connection.stepUntil(box, { step: "50 millis", maxSteps: 20, connected: true }),
      Connection.expectState(box, { phase: "connected" }),
      Story.do("the only socket used a ticket", (state) => {
        expect(state.host(box).sockets.map((socket) => socket.headers)).toEqual([undefined]);
      }),
    ).pipe(
      Effect.provideService(ClientCapabilities.AnalyticsDevice, {
        id: Effect.delay(Effect.succeedNone, "200 millis"),
      }),
    );
  });

  it.effect("a socket that is not open yet keeps its token when the network changes", () => {
    const box = Story.Host.define("env-moved-network", {
      label: "Moved Network",
      httpBaseUrl: "http://192.168.1.64:3773",
      dpopEnabled: true,
    });
    return Story.make({
      name: "header-upgrade-network-change",
      connection: { directWebSocketHeaders: "dpop" },
      hosts: [box],
    })(
      Story.Client.pair(box),
      Story.Client.awaitConnected(box, { minGeneration: 1 }),
      Story.do("signing takes a while", (state) => {
        state.dpopSigner.socketProofDelay = "500 millis";
      }),
      Story.Host.dropSockets(box, { code: 1012 }),
      Story.Client.awaitPhase(box, "backoff"),
      Connection.stepUntil(box, { step: "50 millis", maxSteps: 20, phase: "connecting" }),
      Connection.expectTransport(box, {
        httpRequests: { pathname: "/api/auth/websocket-ticket/rpc", count: 2 },
      }),

      // The address may be another machine's now, and only the old one has shown who it is.
      Story.Network.wakeup("network-changed"),
      Connection.stepUntil(box, { step: "50 millis", maxSteps: 40, connected: true }),
      Connection.expectState(box, { phase: "connected" }),

      // The same while an expired token is renewed, which can take longer than the check.
      Connection.setEndpoint(box, { httpSilent: true }),
      Story.Host.dropSockets(box, { code: 1012 }),
      Story.advance("65 minutes"),
      Connection.setEndpoint(box, { httpSilent: false, httpDelay: "400 millis" }),
      Story.Network.setStatus("offline"),
      Story.Network.setStatus("online"),
      Story.Client.awaitPhase(box, "connecting"),
      Story.advance("600 millis"),
      Connection.expectTransport(box, { httpRequests: { pathname: "/oauth/token", count: 2 } }),
      Story.Network.wakeup("network-changed"),
      Connection.stepUntil(box, { step: "50 millis", maxSteps: 60, connected: true }),
      Connection.expectState(box, { phase: "connected" }),

      // A retry the user asked for goes on while the device is offline between two networks.
      Connection.setEndpoint(box, { httpDelay: null }),
      Story.advance("1 minute"),
      Story.Host.dropSockets(box, { code: 1012 }),
      Story.Client.awaitPhase(box, "backoff"),
      Story.Client.retryNow(box),
      Connection.stepUntil(box, { step: "50 millis", maxSteps: 20, phase: "connecting" }),
      Story.Network.setStatus("offline"),
      Connection.stepUntil(box, { step: "50 millis", maxSteps: 60, connected: true }),
      Connection.expectState(box, { phase: "connected" }),
      Story.do("every later socket used a ticket", (state) => {
        const [, ...later] = state.host(box).sockets;
        expect(later.map((socket) => socket.headers)).toEqual([undefined, undefined, undefined]);
      }),
    );
  });

  // A ticket for a new token has 10 s, one for a cached token 3 s. The header socket mints the
  // token, and its ticket must not count that as cached.
  it.effect(
    "the ticket after an ignored header upgrade keeps the time a new token gives it",
    () => {
      const relay = "https://slow-ticket.example.test";
      const lan = "http://192.168.1.62:3773";
      const box = Story.Host.define("env-slow-ticket", {
        label: "Slow Ticket",
        httpBaseUrl: relay,
        aliasOrigins: [lan],
        dpopEnabled: true,
      });
      return Story.make({
        name: "ignored-header-upgrade-new-token-slow-ticket",
        connection: { directWebSocketHeaders: "dpop" },
        initialCloudAccount: { accountId: "account-1" },
        hosts: [box],
      })(
        Story.Relay.linkHost(box, { httpBaseUrl: relay }),
        Story.Client.registerRelay(box),
        Story.Client.awaitConnected(box, { minGeneration: 1 }),
        Connection.pushDiscovery(box, { directEndpoints: [{ httpBaseUrl: lan, kind: "lan" }] }),
        Connection.stepUntil(box, { step: "100 millis", maxSteps: 20, preparedUrl: lan }),
        Story.advance("31 seconds"),
        Auth.setRelayDpop(box, null),
        Auth.setHostFault(box, { wsTicket: { status: "slow", delay: "4 seconds" } }),
        Connection.setEndpoint(box, { origin: relay, failSocketOpen: true }),
        Connection.setEndpoint(box, { origin: lan, headerSockets: "ignored" }),
        Story.Host.dropSockets(box, { code: 1012 }),
        Story.Client.awaitPhase(box, "backoff"),
        Connection.stepUntil(box, { step: "100 millis", maxSteps: 70, connected: true }),
        Connection.expectState(box, { phase: "connected", prepared: { httpBaseUrlContains: lan } }),
      );
    },
  );

  it.effect(
    "a route that answers no upgrade makes way for LineCamp Connect after its ticket socket",
    () => {
      const relay = "https://two-routes.example.test";
      const direct = "http://192.168.1.60:3773";
      const box = Story.Host.define("env-two-routes", {
        label: "Two Routes",
        httpBaseUrl: direct,
        aliasOrigins: [relay],
        dpopEnabled: true,
      });
      return Story.make({
        name: "unanswered-upgrades-relay-fallback",
        connection: { directWebSocketHeaders: "dpop" },
        initialCloudAccount: { accountId: "account-1" },
        hosts: [box],
      })(
        Story.Relay.linkHost(box, { httpBaseUrl: relay }),
        Story.Client.pair(box),
        Story.Client.registerRelay(box),
        Story.Client.awaitConnected(box, { minGeneration: 1 }),
        Connection.setEndpoint(box, { origin: direct, socketOpenSilent: true }),
        Story.Host.dropSockets(box, { code: 1012 }),
        Story.Client.awaitPhase(box, "backoff"),
        // 15 s for the ticket socket, as without headers.
        Connection.stepUntil(box, {
          step: "100 millis",
          maxSteps: 175,
          connected: true,
          preparedUrl: relay,
        }),
        Connection.expectState(box, { phase: "connected", prepared: { httpBaseUrl: relay } }),
      );
    },
  );

  it.effect(
    "diagnoses direct-header WebSocket handshake failures via ws-ticket probe, stays idle while blocked, and recovers on network-changed",
    () => {
      const direct = Story.Host.define("env-direct", {
        label: "Direct Box",
        httpBaseUrl: "https://direct.example.test",
      });

      return Story.make({
        name: "direct-header-diagnosis-and-backoff",
        connection: { directWebSocketHeaders: true },
        hosts: [direct],
      })(
        Connection.setEndpoint(direct, { failSocketOpen: true }),
        Auth.setHostFault(direct, {
          wsTicket: {
            status: 401,
            credentialFailureReason: "session_revoked",
            traceId: "trace-revoked-1",
          },
        }),
        Story.Client.registerBearer(direct),
        Story.Client.awaitPhase(direct, "blocked"),
        Connection.expectState(direct, {
          phase: "blocked",
          failure: {
            tag: "ConnectionBlockedError",
            reason: "authentication",
            failureCause: "session_revoked",
            traceId: "trace-revoked-1",
          },
        }),
        Connection.expectTransport(direct, {
          httpRequests: { pathname: "/api/auth/websocket-ticket/rpc", count: 1 },
        }),

        // Blocked stays idle across 1 hour with zero retries.
        Story.advance("1 hour"),
        Connection.expectTransport(direct, { socketCount: 1 }),

        // 200 probe confirms valid auth so handshake failure stays transient in backoff.
        Auth.setHostFault(direct, { wsTicket: null }),
        Story.Client.retryNow(direct),
        Story.Client.awaitPhase(direct, "backoff"),
        Connection.expectState(direct, {
          phase: "backoff",
          failure: { tag: "ConnectionTransientError" },
        }),

        // Recover handshake and trigger network-changed to reconnect within 2s.
        Connection.setEndpoint(direct, { failSocketOpen: false }),
        Story.Network.wakeup("network-changed"),
        Story.advance("2 seconds"),
        Story.Client.awaitConnected(direct, { minGeneration: 1 }),
      );
    },
  );

  it.effect(
    "probes on foreground wakeups, reconnects on failed probe, and seamlessly swaps on slow mobile resume",
    () => {
      const box = Story.Host.define("env-wakeups", {
        label: "Workstation",
        httpBaseUrl: "http://192.168.1.20:3773",
      });

      return Story.make({ name: "foreground-wakeups-and-mobile-resume-swap", hosts: [box] })(
        Story.Client.registerBearer(box),
        Story.Client.awaitConnected(box, { minGeneration: 1 }),

        // application-active probes live session without reconnecting; long wake increments confirmedResumes.
        Story.Network.wakeup("application-active"),
        Story.settle(),
        Story.Client.expectConnected(box, { generation: 1 }),

        Story.Network.wakeup("application-active-long"),
        Story.settle(),
        Connection.expectState(box, {
          phase: "connected",
          generation: 1,
          minConfirmedResumes: 1,
        }),

        // Failed probe triggers immediate reconnect to generation 2.
        Story.Host.setProbeBehavior(box, { mode: "fail", message: "probe died" }),
        Story.Network.wakeup("application-active"),
        Story.settle(),
        Story.Host.setProbeBehavior(box, { mode: "ok" }),
        Story.advance("1 second"),
        Story.Client.awaitConnected(box, { minGeneration: 2 }),

        // Mobile resume races slow live probe against speculative replacement and swaps seamlessly.
        Connection.remember(box),
        Connection.watchPhases(box),
        Story.Host.setProbeBehavior(box, { mode: "ok", delay: "5 seconds" }),
        Story.Network.wakeup("application-active-probe"),
        Story.advance("200 millis"),
        Story.Client.awaitConnected(box, { minGeneration: 3 }),
        Connection.expectWatchedPhases(box, { all: "connected", previousSocketClosed: true }),
      );
    },
  );

  it.effect(
    "switches from silent LAN HTTP origin to answering tailnet route on checkHttpOrigin",
    () => {
      const box = Story.Host.define("env-http-switch", {
        label: "Workstation",
        httpBaseUrl: "http://192.168.1.20:3773",
        aliasOrigins: ["http://100.101.102.20:3773"],
      });

      return Story.make({ name: "silent-http-origin-route-switch", hosts: [box] })(
        Story.Client.registerBearer(box, {
          httpBaseUrl: "http://192.168.1.20:3773",
          connectionId: "bearer:lan",
        }),
        Story.Client.registerBearer(box, {
          httpBaseUrl: "http://100.101.102.20:3773",
          connectionId: "bearer:tailnet",
        }),
        Story.Client.awaitConnected(box, { minGeneration: 1 }),

        Connection.setEndpoint(box, { origin: "http://192.168.1.20:3773", httpSilent: true }),
        Story.Client.expectConnected(box),
        Connection.checkHttpOrigin(box),
        Story.settle(),
        Story.advance("2600 millis"),
        Story.advance("2600 millis"),
        Story.advance("500 millis"),
        Story.Client.awaitConnected(box, { minGeneration: 2 }),
        Connection.expectState(box, { prepared: { httpBaseUrl: "http://100.101.102.20:3773" } }),
      );
    },
  );

  it.effect(
    "races LAN vs relay, tracks refused preferred routes, restores on auth recovery, and saves learned tailnet endpoints",
    () => {
      const box = Story.Host.define("env-routes", {
        label: "Multi-route Box",
        httpBaseUrl: "http://192.168.1.50:3773",
        aliasOrigins: ["https://tunnel-routes.example.test", "http://100.101.102.50:3773"],
      });

      return Story.make({
        name: "multi-route-racing-refusal-and-learning",
        initialCloudAccount: { accountId: "account-1" },
        hosts: [box],
      })(
        Story.Relay.linkHost(box, { httpBaseUrl: "https://tunnel-routes.example.test" }),

        // Slow LAN (>500ms head-start) yields to Relay.
        Connection.setEndpoint(box, {
          origin: "http://192.168.1.50:3773",
          httpDelay: "2500 millis",
        }),
        Story.Client.registerBearer(box, {
          httpBaseUrl: "http://192.168.1.50:3773",
          connectionId: "bearer:lan-routes",
        }),
        Story.Client.registerRelay(box),
        Story.advance("600 millis"),
        Story.Client.awaitConnected(box, { minGeneration: 1 }),
        Connection.expectState(box, { prepared: { targetTag: "RelayConnectionTarget" } }),

        // Fast LAN refusing auth keeps Relay active and records refusedRouteIds.
        Connection.setEndpoint(box, { origin: "http://192.168.1.50:3773", httpDelay: null }),
        Auth.setHostFault(box, {
          wsTicket: {
            status: 401,
            credentialFailureReason: "session_revoked",
            traceId: "trace-lan-refused",
          },
        }),
        Story.Network.wakeup("network-changed"),
        Story.advance("1 second"),
        Connection.expectState(box, {
          phase: "connected",
          generation: 1,
          hasRefusedRoutes: true,
          prepared: { targetTag: "RelayConnectionTarget" },
        }),

        // Restored LAN auth switches back to preferred LAN and clears refusedRouteIds.
        Auth.setHostFault(box, { wsTicket: null }),
        Story.Network.wakeup("network-changed"),
        Story.advance("1 second"),
        Story.Client.awaitConnected(box, { minGeneration: 2 }),
        Connection.expectState(box, {
          hasRefusedRoutes: false,
          prepared: { targetTag: "BearerConnectionTarget" },
        }),

        // Learned tailnet endpoint from discoveryUpdated is saved without churning active session.
        Connection.pushDiscovery(box, {
          directEndpoints: [{ httpBaseUrl: "http://100.101.102.50:3773", kind: "tailnet" }],
        }),
        Story.settle(12),
        Connection.expectStorage(box, {
          learnedProfile: {
            httpBaseUrlPrefix: "http://100.101.102.50:3773",
            network: "tailscale",
          },
        }),
        Story.Client.expectConnected(box, { generation: 2 }),
      );
    },
  );

  it.effect(
    "blocks publish-only relay alone but backs off transiently alongside silent LAN",
    () => {
      const publishOnly = Story.Host.define("env-publish-only", {
        label: "Publish Only Box",
        httpBaseUrl: "http://192.168.1.51:3773",
        aliasOrigins: ["https://tunnel-publish-only.example.test"],
      });

      return Story.make({
        name: "publish-only-relay-vs-silent-lan",
        initialCloudAccount: { accountId: "account-1" },
        hosts: [publishOnly],
      })(
        Story.Relay.linkHost(publishOnly, {
          httpBaseUrl: "https://tunnel-publish-only.example.test",
        }),
        Auth.setRelay(publishOnly, { connectFault: { kind: "tunnel_not_enabled" } }),
        Story.Client.registerRelay(publishOnly),
        Story.Client.awaitPhase(publishOnly, "blocked"),
        Connection.expectState(publishOnly, {
          failure: { tag: "ConnectionBlockedError", failureCause: "tunnel_not_enabled" },
        }),

        Connection.setEndpoint(publishOnly, {
          origin: "http://192.168.1.51:3773",
          httpSilent: true,
        }),
        Story.Client.registerBearer(publishOnly, {
          httpBaseUrl: "http://192.168.1.51:3773",
          connectionId: "bearer:publish-only-lan",
        }),
        Story.advance("1 second"),
        Story.advance("5 seconds"),
        Story.Client.awaitPhase(publishOnly, "backoff"),
        Connection.expectState(publishOnly, {
          failure: { tag: "ConnectionTransientError" },
        }),
      );
    },
  );

  it.effect(
    "honors routeOrder: saved across restarts instead of racing to relay after 500ms",
    () => {
      const box = Story.Host.define("env-route-order", {
        label: "Route Order Box",
        httpBaseUrl: "http://192.168.1.50:3773",
        aliasOrigins: ["https://tunnel-routes.example.test"],
      });

      return Story.make({
        name: "saved-route-order-across-restart",
        connection: { routeOrder: "saved" },
        initialCloudAccount: { accountId: "account-1" },
        hosts: [box],
      })(
        Story.Relay.linkHost(box, { httpBaseUrl: "https://tunnel-routes.example.test" }),
        Story.Client.registerBearer(box, {
          httpBaseUrl: "http://192.168.1.50:3773",
          connectionId: "bearer:lan-routes",
        }),
        Story.Client.registerRelay(box),
        Story.Client.awaitConnected(box, { minGeneration: 1 }),

        Connection.setEndpoint(box, {
          origin: "http://192.168.1.50:3773",
          httpDelay: "600 millis",
        }),
        Story.Client.restart(),
        Story.advance("700 millis"),
        Story.advance("700 millis"),
        Story.advance("700 millis"),
        Story.Client.awaitConnected(box, { minGeneration: 1 }),
        Connection.expectState(box, { prepared: { targetTag: "BearerConnectionTarget" } }),
      );
    },
  );

  it.effect(
    "tracks unsupported protocol recovery, in-place pinning/rename, and credential re-pair rotation",
    () => {
      const box = Story.Host.define("env-reg-1", {
        label: "Alpha",
        httpBaseUrl: "https://alpha.example.test",
        acceptedBearerTokens: ["token-v1", "token-v2"],
      });
      const outdated = Story.Host.define("env-reg-2", {
        label: "Outdated Box",
        httpBaseUrl: "https://outdated.example.test",
        orchestrationProtocolVersion: ORCHESTRATION_PROTOCOL_VERSION + 1,
      });

      return Story.make({
        name: "registry-compatibility-pinning-and-repair",
        hosts: [box, outdated],
        seedStorage: (storage) => {
          storage.pinnedEnvs.add(box.environmentId);
        },
      })(
        // Outdated host is marked unsupported without persisting disabled or stalling Alpha.
        Story.Client.registerBearer(outdated, { bearerToken: "token-outdated" }),
        Story.Client.registerBearer(box, { bearerToken: "token-v1" }),
        Story.Client.awaitConnected(box, { minGeneration: 1 }),
        Story.Client.awaitPhase(outdated, "available"),
        Connection.expectEntry(outdated, { unsupported: true }),
        Connection.expectStorage(outdated, { disabled: false }),
        Connection.expectEntry(box, { pinned: true }),

        // Upgrading protocol version and re-enabling clears unsupportedReason and connects.
        Connection.upgradeProtocol(outdated),
        Story.Client.setEnabled(outdated, true),
        Story.Client.awaitConnected(outdated, { minGeneration: 1 }),

        // In-place pinning and server rename keep active supervisor generation intact.
        Connection.setPinned(box, false),
        Connection.setPinned(box, true),
        Story.Host.configure(box, 'rename host to "Alpha Renamed"', (host) => {
          const renamed = {
            ...host.serverConfig,
            environment: { ...host.descriptor, label: "Alpha Renamed" },
          };
          host.serverConfig = renamed;
          host.pushServerConfig({ version: 1, type: "snapshot", config: renamed });
        }),
        Story.settle(2),
        Story.Client.expectConnected(box, { generation: 1 }),
        Connection.expectEntry(box, { label: "Alpha Renamed" }),

        // Credential re-pair replaces the supervisor so the rotated token takes effect.
        Story.Client.registerBearer(box, { bearerToken: "token-v2", label: "Alpha Renamed" }),
        Story.Client.awaitConnected(box, { minGeneration: 1 }),
        Connection.expectTransport(box, { minSocketCount: 2 }),
        Connection.expectStorage(box, {
          bearerCredential: {
            connectionId: `bearer:${box.environmentId}:https://alpha.example.test`,
            token: "token-v2",
          },
        }),
      );
    },
  );

  it.effect(
    "shadows persisted entry on platform primary takeover, rejects platform removal, and clears owned data on removal",
    () => {
      const box = Story.Host.define("env-reg-primary", {
        label: "Alpha",
        httpBaseUrl: "https://alpha.example.test",
      });
      const removable = Story.Host.define("env-reg-remove", {
        label: "Removable Box",
        httpBaseUrl: "https://removable.example.test",
      });

      return Story.make({
        name: "platform-primary-takeover-and-removal-cleanup",
        hosts: [box, removable],
        seedStorage: (storage) => {
          storage.pinnedEnvs.add(box.environmentId);
        },
      })(
        Story.Client.registerBearer(box),
        Story.Client.registerBearer(removable),
        Story.Client.awaitConnected(box, { minGeneration: 1 }),
        Story.Client.awaitConnected(removable, { minGeneration: 1 }),

        // Platform primary takeover shadows persisted entry, preserves pin, revokes PR consent, and rejects removal.
        Connection.setPrRoutingPermission(box, "read-write"),
        Connection.expectEntry(box, { prRoutingPermission: "read-write" }),
        Connection.injectStorageFault({
          hook: "registrationRemove",
          times: 1,
          message: "transient disk lock",
        }),
        Story.Client.setPlatformPrimary(box),
        Story.settle(2),
        Story.Client.awaitConnected(box),
        Connection.expectEntry(box, {
          targetTag: "PrimaryConnectionTarget",
          pinned: true,
          prRoutingPermission: "off",
        }),
        Connection.expectRemoveRejected(box, "PlatformEnvironmentRemovalError"),

        // Explicit removal of non-platform entry clears targets, cache, and owned data.
        Connection.seedServerConfigCache(removable),
        Story.Client.remove(removable),
        Connection.expectStorage(removable, {
          hasTargets: false,
          hasServerConfigCache: false,
          ownedDataCleared: true,
        }),
      );
    },
  );

  it.effect(
    "surfaces answered direct auth refusal over silent alternate route and removes environment only on last route",
    () => {
      const dualDirect = Story.Host.define("env-dual-direct", {
        label: "Dual Direct",
        httpBaseUrl: "http://192.168.1.51:3773",
        aliasOrigins: ["http://192.168.1.52:3773"],
      });
      const dualRoute1 = `bearer:${dualDirect.environmentId}:1`;
      const dualRoute2 = `bearer:${dualDirect.environmentId}:2`;

      return Story.make({ name: "direct-refusal-priority-and-route-removal", hosts: [dualDirect] })(
        Auth.setHostFault(dualDirect, {
          wsTicket: { status: 401, credentialFailureReason: "session_revoked" },
        }),
        Connection.setEndpoint(dualDirect, {
          origin: "http://192.168.1.52:3773",
          httpSilent: true,
        }),
        Story.Client.registerBearer(dualDirect, {
          connectionId: dualRoute1,
          httpBaseUrl: "http://192.168.1.51:3773",
          bearerToken: "revoked",
        }),
        Story.Client.registerBearer(dualDirect, {
          connectionId: dualRoute2,
          httpBaseUrl: "http://192.168.1.52:3773",
          bearerToken: "revoked",
        }),
        Connection.stepUntil(dualDirect, { step: "1 second", maxSteps: 6, phase: "blocked" }),
        Story.Client.awaitPhase(dualDirect, "blocked"),
        Connection.expectState(dualDirect, {
          failure: { tag: "ConnectionBlockedError", reason: "authentication" },
        }),

        Connection.seedServerConfigCache(dualDirect),
        Connection.removeRoute(dualDirect, dualRoute2),
        Connection.expectEntry(dualDirect, { present: true }),
        Connection.expectStorage(dualDirect, { hasServerConfigCache: true }),
        Connection.removeRoute(dualDirect, dualRoute1),
        Connection.expectEntry(dualDirect, { present: false }),
        Connection.expectStorage(dualDirect, { hasServerConfigCache: false }),
      );
    },
  );

  it.effect(
    "recovers upgraded relay compatibility via discovery, wakes backed-off relays on fresh online status, and leaves manual bearer unadopted",
    () => {
      const relayWatch = Story.Host.define("env-relay-watch", {
        label: "Watched Relay",
        httpBaseUrl: "https://watched-relay.example.test",
        dpopEnabled: true,
        orchestrationProtocolVersion: ORCHESTRATION_PROTOCOL_VERSION + 1,
      });
      const relayWake = Story.Host.define("env-relay-wake", {
        label: "Wake Relay",
        httpBaseUrl: "https://wake-relay.example.test",
        dpopEnabled: true,
      });
      const manualNoAdopt = Story.Host.define("env-manual-no-adopt", {
        label: "Manual Saved",
        httpBaseUrl: "https://manual-saved.example.test",
        dpopEnabled: true,
      });

      return Story.make({
        name: "discovery-watchers-compatibility-and-wake",
        initialCloudAccount: { accountId: "account-1" },
        hosts: [relayWatch, relayWake, manualNoAdopt],
      })(
        Story.Client.registerBearer(manualNoAdopt, { bearerToken: "manual-only" }),
        Story.Client.awaitConnected(manualNoAdopt, { minGeneration: 1 }),
        Story.Relay.linkHost(manualNoAdopt, {
          status: "online",
          checkedAt: "2026-06-06T00:00:00Z",
        }),
        Story.Relay.linkHost(relayWatch, { status: "online", checkedAt: "2026-06-06T00:00:00Z" }),
        Story.Relay.linkHost(relayWake, { status: "offline", checkedAt: "2026-06-06T00:00:00Z" }),
        Connection.setEndpoint(relayWake, { failSocketOpen: true }),
        Story.Client.registerRelay(relayWatch),
        Story.Client.registerRelay(relayWake),
        Story.advance("10 seconds"),
        Story.Relay.refreshDiscovery(),

        Connection.expectEntry(manualNoAdopt, {
          targetTag: "BearerConnectionTarget",
          alternateRouteCount: 0,
        }),
        Connection.expectEntry(relayWatch, { unsupported: true }),

        Connection.upgradeProtocol(relayWatch, {
          serverVersion: "0.0.1-upgraded",
          syncRelayCheckedAt: "2026-06-06T00:05:00Z",
        }),
        Story.Relay.refreshDiscovery(),
        Story.Client.awaitConnected(relayWatch, { minGeneration: 1 }),

        // Disabled plus unsupported stays disabled when compatibility clears.
        Story.Client.setEnabled(relayWatch, false),
        Connection.setCompatibility(relayWatch, {
          reason: "unsupported",
          detail: "Update server",
          serverUpdateRequired: true,
        }),
        Connection.setCompatibility(relayWatch, null),
        Connection.expectEntry(relayWatch, { enabled: false }),

        // Backed-off relay stays backed off on stale offline refresh, then wakes on fresh online check.
        Story.Client.awaitPhase(relayWake, "backoff"),
        Story.Relay.refreshDiscovery(),
        Story.settle(1),
        Story.Client.expectPhase(relayWake, "backoff"),
        Connection.setEndpoint(relayWake, { failSocketOpen: false }),
        Story.Relay.setStatus(relayWake, { status: "online", checkedAt: "2026-06-06T00:10:00Z" }),
        Story.Relay.refreshDiscovery(),
        Story.Client.awaitConnected(relayWake, { minGeneration: 1 }),
      );
    },
  );

  it.effect(
    "keeps followStream alive across in-place updates and route replacement while preserving PR consent on reorder",
    () => {
      const followBox = Story.Host.define("env-follow", {
        label: "Follow Box",
        httpBaseUrl: "https://follow-1.example.test",
        aliasOrigins: ["https://follow-2.example.test"],
      });
      const followRoute1 = `bearer:${followBox.environmentId}:first`;
      const followRoute2 = `bearer:${followBox.environmentId}:second`;

      return Story.make({ name: "followstream-and-route-reorder-pr-consent", hosts: [followBox] })(
        Story.Client.registerBearer(followBox, {
          connectionId: followRoute1,
          bearerToken: "tok-1",
        }),
        Story.Client.awaitConnected(followBox, { minGeneration: 1 }),
        Connection.startFollowStream(followBox, {
          expectInitialUrl: "https://follow-1.example.test",
        }),
        Connection.setPinned(followBox, true),
        Story.Client.expectConnected(followBox, { generation: 1 }),

        Connection.setPrRoutingPermission(followBox, "read"),
        Connection.expectEntry(followBox, { prRoutingPermission: "read" }),
        Story.Client.registerBearer(followBox, {
          connectionId: followRoute2,
          httpBaseUrl: "https://follow-2.example.test",
          bearerToken: "tok-2",
        }),
        Connection.expectEntry(followBox, { prRoutingPermission: "off" }),

        Connection.setPrRoutingPermission(followBox, "read"),
        Connection.reverseRoutes(followBox),
        Connection.expectEntry(followBox, { prRoutingPermission: "read" }),

        Connection.removeRoute(followBox, followRoute1),
        Story.Client.awaitConnected(followBox),
        Connection.expectFollowStreamObserved(followBox, "https://follow-2.example.test"),
      );
    },
  );

  it.effect(
    "rotates platform-managed bearer tokens live without dropping WS and rolls back failed storage writes",
    () => {
      const platformBearer = Story.Host.define("env-plat-bearer", {
        label: "Platform Bearer",
        httpBaseUrl: "https://plat-bearer.example.test",
        aliasOrigins: ["https://plat-bearer-2.example.test"],
        acceptedBearerTokens: ["plat-tok-1"],
      });

      return Story.make({
        name: "platform-bearer-live-rotation-and-rollback",
        hosts: [platformBearer],
      })(
        Connection.setPlatformBearer(platformBearer, { token: "wrong-tok" }),
        Story.Client.awaitPhase(platformBearer, "blocked"),
        Connection.setPlatformBearer(platformBearer, { token: "plat-tok-1" }),
        Story.Client.awaitConnected(platformBearer, { minGeneration: 1 }),

        Connection.remember(platformBearer),
        Story.Host.configure(platformBearer, "accept rotated bearer tokens", (h) =>
          h.setAcceptedBearerTokens(["plat-tok-1", "plat-tok-2"]),
        ),
        Connection.setPlatformBearer(platformBearer, { token: "plat-tok-2" }),
        Connection.expectState(platformBearer, {
          phase: "connected",
          generation: 1,
          prepared: { bearerToken: "plat-tok-2" },
        }),
        Connection.expectTransport(platformBearer, { socketCountUnchanged: true }),

        Connection.injectStorageFault({ hook: "credentialPut", message: "keychain locked" }),
        Connection.setPlatformBearer(platformBearer, { token: "plat-tok-3" }),
        Connection.expectStorage(platformBearer, {
          bearerCredential: {
            connectionId: `platform:${platformBearer.environmentId}`,
            token: "plat-tok-2",
          },
        }),
        Connection.injectStorageFault({ hook: "credentialPut", clear: true }),

        Connection.setPrRoutingPermission(platformBearer, "read"),
        Connection.injectStorageFault({
          hook: "prPermissionWrite",
          message: "pr store write failed",
        }),
        Connection.setPlatformBearer(platformBearer, {
          token: "plat-tok-2",
          httpBaseUrl: "https://plat-bearer-2.example.test",
        }),
        Connection.expectEntry(platformBearer, {
          profileHttpBaseUrl: "https://plat-bearer.example.test",
          prRoutingPermission: "read",
        }),
        Connection.injectStorageFault({ hook: "prPermissionWrite", clear: true }),
      );
    },
  );

  it.effect(
    "keeps gen 1 when live probe beats mobile replacement, skips direct on credentials-changed, rescues timed-out probe, and detects silent-socket stalls",
    () => {
      const mobileBox = Story.Host.define("env-mobile-deep", {
        label: "Mobile Deep",
        httpBaseUrl: "http://192.168.1.60:3773",
      });

      return Story.make({ name: "supervisor-liveness-probe-and-stall", hosts: [mobileBox] })(
        Story.Client.registerBearer(mobileBox, { bearerToken: "mob-tok" }),
        Story.Client.awaitConnected(mobileBox, { minGeneration: 1 }),

        // Mobile resume where live probe answers before speculative replacement stays gen 1 and increments confirmedResumes.
        Story.Host.setProbeBehavior(mobileBox, { mode: "ok", delay: "300 millis" }),
        Connection.setEndpoint(mobileBox, { httpDelay: "800 millis" }),
        Story.Network.wakeup("application-active-long"),
        Story.settle(2),
        Story.advance("400 millis"),
        Connection.expectState(mobileBox, {
          phase: "connected",
          generation: 1,
          minConfirmedResumes: 1,
        }),
        Story.Host.setProbeBehavior(mobileBox, { mode: "ok" }),
        Connection.setEndpoint(mobileBox, { httpDelay: null }),

        // credentials-changed skips healthy direct; timed-out foreground probe is rescued by follow-up probe at 15s.
        Connection.remember(mobileBox),
        Story.Network.wakeup("credentials-changed"),
        Story.advance("100 millis"),
        Connection.expectTransport(mobileBox, { socketCountUnchanged: true }),
        Story.Client.expectConnected(mobileBox, { generation: 1 }),

        Story.Host.setProbeBehavior(mobileBox, { mode: "silent" }),
        Story.Network.wakeup("application-active"),
        Story.settle(1),
        Story.advance("14 seconds"),
        Story.Host.setProbeBehavior(mobileBox, { mode: "ok" }),
        Story.advance("2 seconds"),
        Story.Client.expectConnected(mobileBox, { generation: 1 }),

        // Foreground silent-socket stall detection replaces socket under 15s on an unanswered RPC without restoring pongs/probes.
        Connection.setEndpoint(mobileBox, { suppressPong: true }),
        Story.Host.setProbeBehavior(mobileBox, { mode: "silent" }),
        Connection.sendPendingRpc(mobileBox),
        Story.advance("4 seconds"),
        Story.Client.awaitConnected(mobileBox, { minGeneration: 2 }),
        Story.Client.expectConnected(mobileBox, { generation: 2 }),
      );
    },
  );

  it.effect(
    "reconnects relay on credentials-changed, upgrades to learned LAN, switches back on dead LAN, and manages learned routes from discovery",
    () => {
      const relayLanBox = Story.Host.define("env-relay-lan-deep", {
        label: "Relay LAN Deep",
        httpBaseUrl: "https://relay-lan-deep.example.test",
        aliasOrigins: ["http://192.168.1.61:3773"],
        dpopEnabled: true,
      });

      return Story.make({
        name: "relay-lan-upgrade-fallback-and-learned-routes",
        initialCloudAccount: { accountId: "account-1" },
        hosts: [relayLanBox],
      })(
        Story.Relay.linkHost(relayLanBox, { httpBaseUrl: "https://relay-lan-deep.example.test" }),
        Story.Client.registerRelay(relayLanBox),
        Story.Client.awaitConnected(relayLanBox, { minGeneration: 1 }),

        Story.Network.wakeup("credentials-changed"),
        Story.settle(1),
        Story.advance("2 seconds"),
        Story.Client.awaitConnected(relayLanBox, { minGeneration: 2 }),

        Connection.pushDiscovery(relayLanBox, {
          directEndpoints: [{ httpBaseUrl: "http://192.168.1.61:3773", kind: "lan" }],
        }),
        Connection.stepUntil(relayLanBox, {
          step: "100 millis",
          maxSteps: 10,
          preparedUrlIncludes: "http://192.168.1.61:3773",
        }),
        Connection.expectState(relayLanBox, {
          prepared: { httpBaseUrlContains: "http://192.168.1.61:3773" },
        }),

        // Omitted directEndpoints preserves learned route.
        Connection.pushDiscovery(relayLanBox, { availableEditors: ["zed"] }),
        Story.settle(2),
        Connection.expectEntry(relayLanBox, { hasLearnedBearerRoute: true }),

        // Silent LAN switches back to Relay.
        Connection.setEndpoint(relayLanBox, {
          origin: "http://192.168.1.61:3773",
          httpSilent: true,
          socketSilent: true,
        }),
        Story.Network.wakeup("network-changed"),
        Connection.stepUntil(relayLanBox, {
          step: "1 second",
          maxSteps: 6,
          preparedUrl: "https://relay-lan-deep.example.test",
          connected: true,
        }),
        Connection.expectState(relayLanBox, {
          phase: "connected",
          prepared: { httpBaseUrl: "https://relay-lan-deep.example.test" },
        }),

        // Explicit empty directEndpoints clears learned route.
        Connection.pushDiscovery(relayLanBox, { directEndpoints: [] }),
        Story.settle(2),
        Connection.expectEntry(relayLanBox, { hasLearnedBearerRoute: false }),
      );
    },
  );

  it.effect(
    "keeps the relay session until a better LAN has connected, and reconnects over the last route",
    () => {
      const lan = "http://192.168.1.62:3773";
      const relay = "https://relay-upgrade.example.test";
      const box = Story.Host.define("env-relay-upgrade", {
        label: "Relay Upgrade",
        httpBaseUrl: relay,
        aliasOrigins: [lan],
        dpopEnabled: true,
      });

      return Story.make({
        name: "relay-keeps-session-until-lan-connects",
        initialCloudAccount: { accountId: "account-1" },
        hosts: [box],
      })(
        Story.Relay.linkHost(box, { httpBaseUrl: relay }),
        Story.Client.registerRelay(box),
        Story.Client.awaitConnected(box, { minGeneration: 1 }),

        Story.do("the app is left", (state) => state.platform.appState.set("background")),
        Story.advance("31 seconds"),
        // The LAN answers its check, but its socket never opens.
        Connection.setEndpoint(box, { origin: lan, failSocketOpen: true }),
        Connection.watchPhases(box),
        Connection.pushDiscovery(box, { directEndpoints: [{ httpBaseUrl: lan, kind: "lan" }] }),
        Connection.stepUntil(box, { step: "100 millis", maxSteps: 20, preparedUrl: lan }),
        Connection.expectEntry(box, { hasLearnedBearerRoute: true }),
        Connection.expectState(box, { generation: 1, prepared: { httpBaseUrl: relay } }),

        // Once it opens, the session moves without passing through a reconnect, even while the
        // app is closed.
        Connection.setEndpoint(box, { origin: lan, failSocketOpen: false }),
        Connection.stepUntil(box, { step: "30 seconds", maxSteps: 20, preparedUrlIncludes: lan }),
        Connection.expectState(box, { generation: 2, prepared: { httpBaseUrlContains: lan } }),
        Connection.expectWatchedPhases(box, { all: "connected" }),
        Story.do("the app is opened", (state) => state.platform.appState.set("active")),

        // Away from home, only the first reconnect waits for the LAN to answer.
        Connection.setEndpoint(box, { origin: lan, httpSilent: true, socketSilent: true }),
        Story.Host.dropSockets(box),
        Story.Client.awaitPhase(box, "backoff"),
        Connection.stepUntil(box, {
          step: "100 millis",
          maxSteps: 20,
          preparedUrl: relay,
          connected: true,
        }),
        Connection.expectState(box, { generation: 3, prepared: { httpBaseUrl: relay } }),
        Story.advance("31 seconds"),
        Story.Host.dropSockets(box),
        Story.Client.awaitPhase(box, "backoff"),
        Connection.stepUntil(box, {
          step: "100 millis",
          maxSteps: 3,
          preparedUrl: relay,
          connected: true,
        }),
        Connection.expectState(box, { generation: 4, prepared: { httpBaseUrl: relay } }),
      );
    },
  );

  it.effect(
    "ignores in-flight wakeups during hung setup, times out at 15s, and cancels cleanly on offline",
    () => {
      const setupTimeoutBox = Story.Host.define("env-setup-timeout", {
        label: "Setup Timeout",
        httpBaseUrl: "https://setup-timeout.example.test",
        dpopEnabled: true,
      });

      return Story.make({
        name: "hung-setup-timeout-and-offline-cancel",
        initialCloudAccount: { accountId: "account-1" },
        hosts: [setupTimeoutBox],
      })(
        Story.Relay.linkHost(setupTimeoutBox),
        Connection.setOAuthTokenBehavior(setupTimeoutBox, "hang"),
        Story.Client.registerRelay(setupTimeoutBox),
        Story.Client.awaitPhase(setupTimeoutBox, "connecting"),
        Story.settle(12),
        Connection.expectTransport(setupTimeoutBox, {
          httpRequests: { pathname: "/oauth/token", count: 1 },
        }),
        Connection.remember(setupTimeoutBox),

        Story.Network.wakeup("application-active"),
        Story.advance("5 seconds"),
        Connection.expectTransport(setupTimeoutBox, {
          httpRequests: { pathname: "/oauth/token", count: 1 },
        }),
        Connection.expectState(setupTimeoutBox, { phase: "connecting", failure: null }),

        Story.advance("10 seconds"),
        Connection.expectState(setupTimeoutBox, { failure: { reason: "timeout" } }),
        Story.advance("1 second"),
        Connection.expectTransport(setupTimeoutBox, {
          httpRequests: { pathname: "/oauth/token", increased: true },
        }),

        Story.Network.setStatus("offline"),
        Story.Client.awaitPhase(setupTimeoutBox, "offline"),
        Connection.setOAuthTokenBehavior(setupTimeoutBox, "ok"),
        Story.Network.setStatus("online"),
      );
    },
  );

  it.effect("polls approval-pending at a fixed 4s cadence without advancing backoff", () => {
    const approvalBox = Story.Host.define("env-approval-poll", {
      label: "Approval Box",
      httpBaseUrl: "https://approval-poll.example.test",
      dpopEnabled: true,
    });

    return Story.make({
      name: "approval-pending-4s-cadence",
      initialCloudAccount: { accountId: "account-1" },
      hosts: [approvalBox],
    })(
      Story.Relay.linkHost(approvalBox),
      Connection.setOAuthTokenBehavior(approvalBox, {
        kind: "approval-pending",
        traceId: "trace-approval-pending",
      }),
      Story.Client.registerRelay(approvalBox),
      Connection.stepUntil(approvalBox, {
        step: "200 millis",
        maxSteps: 6,
        phase: ["backoff", "blocked"],
      }),
      Connection.expectState(approvalBox, {
        phase: "backoff",
        failure: { reason: "approval-pending" },
      }),
      Connection.remember(approvalBox),
      Story.advance("4 seconds"),
      Story.Client.awaitPhase(approvalBox, "backoff"),
      Story.advance("4 seconds"),
      Story.Client.awaitPhase(approvalBox, "backoff"),
      Story.advance("4 seconds"),
      Story.Client.awaitPhase(approvalBox, "backoff"),
      Connection.expectTransport(approvalBox, {
        httpRequests: { pathname: "/oauth/token", minIncrease: 3 },
      }),
      Connection.expectState(approvalBox, { minAttempt: 4 }),
    );
  });

  it.effect(
    "redials at once on a long wake while the interrupted retry's socket is opening",
    () => {
      const box = Story.Host.define("env-wake-socket-opening", {
        label: "Workstation",
        httpBaseUrl: "https://wake-socket-opening.example.test",
        dpopEnabled: true,
      });
      const holdSocketOpen = (hold: boolean) =>
        Story.Host.configure(box, `hold socket open: ${hold}`, (host) => {
          host.endpointBehavior().socketOpenSilent = hold;
        });
      let socketsSoonAfterWake = 0;

      return Story.make({
        name: "long-wake-while-socket-opening",
        initialCloudAccount: { accountId: "account-1" },
        hosts: [box],
      })(
        Story.Relay.linkHost(box),
        Story.Client.registerRelay(box),
        Story.Client.awaitConnected(box, { minGeneration: 1 }),
        Auth.setRelayDpop(box, { expiresInMs: 3_000_000 }),

        Auth.rememberCounts(box),
        holdSocketOpen(true),
        Story.Host.dropSockets(box),
        Story.Client.awaitPhase(box, "backoff"),
        // A retry this app began less than two seconds before the wake is kept: it is not stuck.
        Story.advance("2300 millis"),
        Auth.expectCounts(box, { socketsDelta: 1 }),

        holdSocketOpen(false),
        Story.Network.wakeup("application-active-long"),
        Story.advance("100 millis"),
        Story.Host.configure(box, "record sockets 100 ms after the wake", (host) => {
          socketsSoonAfterWake = host.sockets.length;
        }),
        // Asserting while the old attempt still closes would hang teardown on the paused clock.
        Story.advance("1 second"),
        Story.Client.awaitConnected(box, { minGeneration: 2 }),
        Story.do("the wake redialed within 100 ms", () => {
          expect(socketsSoonAfterWake).toBe(3);
        }),
      );
    },
  );

  it.effect("connects for 30 s after the app is used, then not until it is opened again", () => {
    const box = Story.Host.define("env-left-app", {
      label: "Workstation",
      httpBaseUrl: "https://left-app.example.test",
    });
    const other = Story.Host.define("env-left-app-other", {
      label: "Laptop",
      httpBaseUrl: "https://left-app-other.example.test",
    });
    const setAppState = (appState: string) =>
      Story.do(`the app becomes ${appState}`, (state) => state.platform.appState.set(appState));
    const readAloudFrom = (...hosts: ReadonlyArray<typeof box>) =>
      Story.do(`${hosts.length} hosts read aloud`, () =>
        setBackgroundUse(
          "read-aloud",
          hosts.map((host) => host.environmentId),
        ),
      );
    const dropAndWait = (duration: Duration.Input) => [
      Story.Host.dropSockets(box),
      Story.Host.dropSockets(other),
      Story.advance(duration),
    ];

    return Story.make({
      name: "left-app-rests",
      initialCloudAccount: { accountId: "account-1" },
      hosts: [box, other],
    })(
      Story.Relay.linkHost(box),
      Story.Relay.linkHost(other),
      Story.Client.registerRelay(box),
      Story.Client.registerRelay(other),
      Story.Client.awaitConnected(box, { minGeneration: 1 }),
      Story.Client.awaitConnected(other, { minGeneration: 1 }),

      // Control Center leaves the app on screen.
      setAppState("inactive"),
      Story.advance("1 minute"),
      ...dropAndWait("2 seconds"),
      Story.Client.awaitConnected(box, { minGeneration: 2 }),

      Story.advance("1 minute"),
      setAppState("background"),
      Story.advance("20 seconds"),
      ...dropAndWait("2 seconds"),
      Story.Client.awaitConnected(box, { minGeneration: 3 }),
      Story.Client.awaitConnected(other, { minGeneration: 3 }),

      Story.advance("20 seconds"),
      Connection.remember(box),
      Connection.remember(other),
      ...dropAndWait("5 minutes"),
      Story.Network.setStatus("offline"),
      Story.Network.setStatus("online"),
      Story.advance("5 minutes"),
      // A server update retries on its own while the server restarts.
      Story.Client.retryNow(box),
      Story.advance("1 minute"),
      Connection.expectTransport(box, { socketCountUnchanged: true }),

      // Reading aloud goes on behind the lock screen, and its environment makes each part.
      readAloudFrom(box),
      Story.advance("100 millis"),
      Story.Client.awaitConnected(box, { minGeneration: 4 }),
      Story.advance("1 minute"),
      ...dropAndWait("2 seconds"),
      Story.Client.awaitConnected(box, { minGeneration: 5 }),
      Connection.expectTransport(other, { socketCountUnchanged: true }),

      // The 30 s start over when that work ends, with quick retries whatever failed before.
      Connection.setEndpoint(box, { failSocketOpen: true }),
      ...dropAndWait("10 minutes"),
      readAloudFrom(),
      Story.advance("5 seconds"),
      Connection.setEndpoint(box, { failSocketOpen: false }),
      Story.advance("20 seconds"),
      Story.Client.awaitConnected(box, { minGeneration: 6 }),
      Story.advance("40 seconds"),
      Connection.remember(box),
      ...dropAndWait("5 minutes"),
      Connection.expectTransport(box, { socketCountUnchanged: true }),
      Connection.expectTransport(other, { socketCountUnchanged: true }),

      setAppState("active"),
      Story.Network.wakeup("application-active-long"),
      Story.advance("100 millis"),
      Story.Client.awaitConnected(box, { minGeneration: 7 }),
      Story.Client.awaitConnected(other, { minGeneration: 4 }),
    );
  });

  it.effect(
    "an adopted SSH replacement may prepare for minutes, then times out if it stalls",
    () => {
      const oldOrigin = "http://127.0.0.1:4201";
      const nextOrigin = "http://127.0.0.1:4202";
      const sshHost = Story.Host.define("env-ssh-resume-timeout", {
        label: "SSH Devbox",
        httpBaseUrl: oldOrigin,
        aliasOrigins: [nextOrigin],
        acceptedBearerTokens: ["ssh-token-1"],
      });
      const configGate = Deferred.makeUnsafe<void>();
      const prepareAt = (origin: string, delay: Duration.Input) =>
        Story.do("configure SSH prepare", (state) =>
          Effect.sync(() =>
            state.platform.ssh.setPrepareHandler((input) =>
              Effect.succeed({
                bearerToken: input.bearerToken ?? "ssh-token-1",
                bootstrap: {
                  httpBaseUrl: origin,
                  wsBaseUrl: origin.replace(/^http/, "ws"),
                  pairingToken: null,
                  target: {
                    alias: "devbox",
                    hostname: "devbox.internal",
                    username: "julius",
                    port: 22,
                  },
                },
              }).pipe(Effect.delay(delay)),
            ),
          ),
        );
      const expectStage = (stage: "preparing" | "synchronizing") =>
        Story.do(`replacement is ${stage}`, (state) =>
          Effect.gen(function* () {
            expect(yield* state.currentState(sshHost.environmentId)).toMatchObject({
              phase: "connecting",
              stage,
              lastFailure: null,
            });
          }),
        );

      return Story.make({ name: "ssh-resume-adopted-replacement-timeout", hosts: [sshHost] })(
        Onboarding.configureSsh(sshHost, {
          provision: { label: "SSH Devbox", bearerToken: "ssh-token-1" },
        }),
        prepareAt(oldOrigin, 0),
        Onboarding.registerSsh(),
        Story.Client.awaitConnected(sshHost, { minGeneration: 1 }),

        Story.Host.setProbeBehavior(sshHost, { mode: "silent" }),
        Connection.setEndpoint(sshHost, {
          origin: oldOrigin,
          httpSilent: true,
          socketSilent: true,
        }),
        Story.do("hold the initial config", (state) =>
          Effect.sync(() => state.host(sshHost).setDeferInitialConfig(configGate)),
        ),
        prepareAt(nextOrigin, "4 minutes"),
        Story.Network.wakeup("application-active-long"),
        Story.advance("3 minutes"),
        expectStage("preparing"),
        Story.advance("62 seconds"),
        expectStage("synchronizing"),
        prepareAt(nextOrigin, 0),
        Story.advance("91 seconds"),
        Connection.expectState(sshHost, { failure: { reason: "timeout" } }),

        Story.do("release the initial config", (state) =>
          Effect.sync(() => state.host(sshHost).setDeferInitialConfig(null)).pipe(
            Effect.andThen(Deferred.succeed(configGate, undefined)),
          ),
        ),
        Story.Host.setProbeBehavior(sshHost, { mode: "ok" }),
        // Exactly the retry delay: more would also run out the new handshake's timeouts.
        Story.advance("1 second"),
        Story.Client.awaitConnected(sshHost, { minGeneration: 2 }),
        Connection.expectState(sshHost, { phase: "connected", generation: 2 }),
      );
    },
  );

  it.effect("an adopted replacement syncs the shell before its initial config arrives", () => {
    const box = Shell.familyBox("env-resume-adopted-shell");

    return Story.make({ name: "adopted-replacement-shell-sync", hosts: [box] })(
      Shell.open(box),
      Shell.acceptSub(box),
      Shell.push(box, Shell.snapshot(1), Shell.synced()),
      Shell.expectLive(box, { sequence: 1 }),

      Shell.holdConfig(box),
      Story.Host.setProbeBehavior(box, { mode: "silent" }),
      Story.Network.wakeup("application-active-long"),
      Story.advance("1600 millis"),
      // The replacement reached synchronizing before adoption, so this needs the replay.
      Shell.acceptSub(box),
      Shell.push(box, Shell.snapshot(2), Shell.synced()),
      Shell.releaseConfig(box),
      Story.Host.setProbeBehavior(box, { mode: "ok" }),
      Story.Client.awaitConnected(box, { minGeneration: 2 }),
      Shell.expectLive(box, { sequence: 2 }),
    );
  });
});

describe("Coordinator bootstrap", () => {
  const protectedHost = (id: string) =>
    Story.Host.define(id, {
      label: "Coordinator",
      httpBaseUrl: "https://coordinator.test",
      capabilities: { repositoryIdentity: true, coordinatorBootstrap: true },
    });
  const sessionResponse = (auth: unknown, enforcement: "off" | "enabled", allowed = true) =>
    Response.json({
      authenticated: true,
      auth,
      sessionId: "own-session",
      coordinatorBootstrap: {
        enforcement,
        policyRevision: 1,
        accessAllowed: allowed,
        ownerClaimed: enforcement === "enabled",
        currentSessionIsOwner: false,
        requiresFreshPairing: false,
      },
    });

  for (const failure of ["open", "config"] as const) {
    it.effect(
      `preserves authenticated off proof after ${failure} failure and offline restart`,
      () => {
        const host = protectedHost("off-failed-transport");
        return Story.make({ name: `off-${failure}-failure`, hosts: [host] })(
          Connection.seedServerConfigCache(host),
          Story.do("allow off mode but fail transport", (state) => {
            const fake = state.host(host);
            fake.setHttpHandler("/api/auth/session", () =>
              Effect.succeed(sessionResponse(fake.serverConfig.auth, "off")),
            );
            if (failure === "config")
              fake.setRpcHandler(WS_METHODS.subscribeServerConfig, ({ socket }) =>
                Effect.sync(() => socket.serverClose(1012)),
              );
          }),
          ...(failure === "open" ? [Connection.setEndpoint(host, { failSocketOpen: true })] : []),
          Story.Client.registerBearer(host),
          Story.Client.awaitPhase(host, "backoff"),
          Story.do("fresh off proof survives setup failure", (state) =>
            Effect.gen(function* () {
              expect(
                (yield* state.currentState(host.environmentId))?.coordinatorAccess,
              ).toBeUndefined();
              expect(
                state.storage.queryCache.get(`${host.environmentId}::coordinator-protected`),
              ).toBe("false");
            }),
          ),
          Story.Network.setStatus("offline"),
          Story.Client.awaitPhase(host, "offline"),
          Story.Client.restart(),
          Story.Client.awaitPhase(host, "offline"),
          Story.do("cached config remains readable", (state) =>
            Effect.gen(function* () {
              expect(
                (yield* state.currentState(host.environmentId))?.coordinatorAccess,
              ).toBeUndefined();
              const servers = yield* EnvironmentServers.pipe(
                Effect.provide(state.runtimeContext()),
              );
              expect(
                yield* Stream.runHead(
                  servers
                    .config(host.environmentId)
                    .pipe(Stream.filter((config) => config !== null)),
                ),
              ).toEqual(Option.some(state.host(host).serverConfig));
            }),
          ),
        );
      },
    );
  }

  for (const previouslyProtected of [false, true]) {
    it.effect(
      `preserves offline caches after authenticated off mode (previously protected: ${previouslyProtected})`,
      () => {
        const host = protectedHost("coordinator-off");
        return Story.make({ name: "coordinator-off-offline", hosts: [host] })(
          Story.do("set initial enforcement", (state) => {
            const fake = state.host(host);
            fake.setHttpHandler("/api/auth/session", () =>
              Effect.succeed(
                sessionResponse(fake.serverConfig.auth, previouslyProtected ? "enabled" : "off"),
              ),
            );
          }),
          Story.Client.registerBearer(host),
          Story.Client.awaitConnected(host),
          ...(previouslyProtected
            ? [
                Story.Client.setEnabled(host, false),
                Story.Client.awaitPhase(host, "available"),
                Story.do("turn enforcement off explicitly", (state) => {
                  const fake = state.host(host);
                  fake.setHttpHandler("/api/auth/session", () =>
                    Effect.succeed(sessionResponse(fake.serverConfig.auth, "off")),
                  );
                }),
                Story.Client.setEnabled(host, true),
                Story.Client.awaitConnected(host, { minGeneration: 2 }),
              ]
            : []),
          Connection.seedServerConfigCache(host),
          Story.Network.setStatus("offline"),
          Story.Host.dropSockets(host, { code: 1012 }),
          Story.Client.awaitPhase(host, "offline"),
          Story.Client.restart(),
          Story.Client.awaitPhase(host, "offline"),
          Story.do("read ordinary offline projection after restart", (state) =>
            Effect.gen(function* () {
              expect(
                (yield* state.currentState(host.environmentId))?.coordinatorAccess,
              ).toBeUndefined();
              expect(
                state.storage.queryCache.get(`${host.environmentId}::coordinator-protected`),
              ).toBe("false");
              const servers = yield* EnvironmentServers.pipe(
                Effect.provide(state.runtimeContext()),
              );
              expect(
                yield* Stream.runHead(
                  servers
                    .config(host.environmentId)
                    .pipe(Stream.filter((config) => config !== null)),
                ),
              ).toEqual(Option.some(state.host(host).serverConfig));
            }),
          ),
        );
      },
    );
  }

  const openSockets = (host: {
    readonly sockets: ReadonlyArray<{ readonly readyState: number }>;
  }) => host.sockets.flatMap(({ readyState }, index) => (readyState <= 1 ? [index] : []));

  // A phone on cellular: each trip to the server takes 118 ms, and iOS closed its socket.
  const comeBack = Effect.fnUntraced(function* (options: {
    readonly allowed?: boolean;
    readonly silent?: boolean;
    readonly watchMs?: number;
    /** An iPhone signs the upgrade itself. `stripped` is a proxy that drops the signature. */
    readonly signs?: "taken" | "stripped";
    /** Paired before phones had keys of their own, so it sends its saved token. */
    readonly olderPairing?: boolean;
    /** iOS often kills a suspended app's socket without a close event. */
    readonly noCloseEvent?: boolean;
    readonly enforcement?: "enabled" | "off";
    readonly signedOut?: boolean;
    /** The app was fully closed. Only the phone app remembers that it was let in. */
    readonly restarted?: "remembers" | "forgets";
    /** How long after noticing the closed socket the app is told it is active again. */
    readonly wakesAfterMs?: number;
  }) {
    const host = protectedHost("coordinator-resume");
    const seen: Array<{ readonly access: string; readonly atMs: number }> = [];
    const ticketCount = (requests: ReadonlyArray<{ readonly pathname: string }>) =>
      requests.filter(({ pathname }) => pathname.startsWith("/api/auth/websocket-ticket")).length;
    const descriptorCount = (requests: ReadonlyArray<{ readonly pathname: string }>) =>
      requests.filter(({ pathname }) => pathname.startsWith("/.well-known/")).length;
    let descriptorsBefore = 0;
    let descriptors = 0;
    let ticketsBefore = 0;
    let tickets = 0;
    let connectedAfterMs: number | undefined;
    let allowed = true;
    let back = false;
    yield* Story.make({
      name: "coordinator-resume",
      hosts: [host],
      connection: {
        ...(options.signs === undefined ? {} : { directWebSocketHeaders: "dpop" as const }),
        ...(options.restarted === undefined
          ? {}
          : { remembersAccess: options.restarted === "remembers" }),
      },
    })(
      Story.do("let this device in", (state) => {
        const fake = state.host(host);
        fake.setHttpHandler("/api/auth/session", () =>
          Effect.succeed(
            back && options.signedOut === true
              ? Response.json({ authenticated: false, auth: fake.serverConfig.auth })
              : sessionResponse(fake.serverConfig.auth, options.enforcement ?? "enabled", allowed),
          ),
        );
      }),
      Story.Client.registerBearer(host),
      Story.Client.awaitConnected(host),
      ...(options.signs === undefined || options.olderPairing === true
        ? []
        : [Auth.seedDirectDpop(host, { accessToken: "phone-token", expiresInMs: 3_600_000 })]),
      Story.do("change what it comes back to", (state) => {
        allowed = options.allowed ?? true;
        back = true;
        ticketsBefore = ticketCount(state.host(host).httpRequests);
        descriptorsBefore = descriptorCount(state.host(host).httpRequests);
      }),
      Connection.setEndpoint(host, {
        httpDelay: "118 millis",
        socketOpenDelay: "236 millis",
        httpSilent: options.silent ?? false,
        headerSockets: options.signs === "stripped" ? "refused" : "ok",
      }),
      ...(options.restarted !== undefined
        ? [Story.Client.restart()]
        : [
            options.noCloseEvent === true
              ? Story.Host.setProbeBehavior(host, { mode: "silent" })
              : Story.Host.dropSockets(host, { code: 1006 }),
            ...(options.wakesAfterMs === undefined
              ? [Story.Network.wakeup("application-active-long")]
              : [
                  Story.advance(`${options.wakesAfterMs} millis`),
                  Story.Network.wakeup("application-active-long"),
                ]),
          ]),
      Story.do("watch what the screen is told", (state) =>
        Effect.gen(function* () {
          const startedAt = yield* Clock.currentTimeMillis;
          for (let atMs = 0; atMs < (options.watchMs ?? 2_000); atMs += 10) {
            const now = yield* state.currentState(host.environmentId);
            const access = now?.coordinatorAccess?.status ?? "open";
            if (seen.at(-1)?.access !== access) seen.push({ access, atMs });
            if (
              now?.phase === "connected" &&
              now.generation === (options.restarted === undefined ? 2 : 1)
            )
              connectedAfterMs ??= (yield* Clock.currentTimeMillis) - startedAt;
            yield* TestClock.adjust("10 millis");
          }
          descriptors = descriptorCount(state.host(host).httpRequests) - descriptorsBefore;
          tickets = ticketCount(state.host(host).httpRequests) - ticketsBefore;
        }),
      ),
    );
    return { seen, connectedAfterMs, tickets, descriptors };
  });

  it.effect(
    "keeps threads on screen while a device it let in comes back, and is quick about it",
    () =>
      Effect.gen(function* () {
        const back = yield* comeBack({});
        expect(back.seen.map(({ access }) => access)).toEqual(["allowed"]);
        expect(back.connectedAfterMs).toBeLessThan(500);
      }),
  );

  // A ticket is fetched beside the signed upgrade, in case it fails. Waiting for it takes longer
  // than the limits below.
  it.effect(
    "comes back without waiting for a ticket when the upgrade can carry the signature",
    () =>
      Effect.gen(function* () {
        const back = yield* comeBack({ signs: "taken" });
        expect(back.seen.map(({ access }) => access)).toEqual(["allowed"]);
        expect(back.connectedAfterMs).toBeLessThan(380);
      }),
  );

  it.effect("is as direct when the old socket died without saying so", () =>
    Effect.gen(function* () {
      const back = yield* comeBack({ signs: "taken", noCloseEvent: true });
      expect(back.seen.map(({ access }) => access)).toEqual(["allowed"]);
      expect(back.connectedAfterMs).toBeLessThan(420);
    }),
  );

  it.effect("keeps a reconnect that had just begun when the app became active", () =>
    Effect.gen(function* () {
      const back = yield* comeBack({ signs: "taken", wakesAfterMs: 400 });
      expect(back.descriptors).toBe(1);
      expect(back.connectedAfterMs).toBeLessThan(420);
    }),
  );

  it.effect("is as direct on a server that keeps nobody out", () =>
    Effect.gen(function* () {
      for (const noCloseEvent of [false, true]) {
        const back = yield* comeBack({ signs: "taken", enforcement: "off", noCloseEvent });
        expect(back.seen.map(({ access }) => access)).toEqual(["open"]);
        expect(back.connectedAfterMs).toBeLessThan(420);
      }
    }),
  );

  it.effect.each(["enabled", "off"] as const)(
    "hides them at once when it comes back signed out, with protection %s",
    (enforcement) =>
      Effect.gen(function* () {
        const { seen } = yield* comeBack({ signs: "taken", enforcement, signedOut: true });
        expect(seen.at(-1)?.access).toBe("checking");
        expect(seen).toHaveLength(2);
        expect(seen[1]!.atMs).toBeLessThan(900);
      }),
  );

  it.effect.each([
    [
      "shows threads at once after the phone app was closed",
      { restarted: "remembers" },
      ["allowed"],
    ],
    ["asks first after a restart elsewhere", { restarted: "forgets" }, ["checking", "allowed"]],
    [
      "hides them once a closed phone app is refused",
      { restarted: "remembers", allowed: false },
      ["allowed", "blocked"],
    ],
    [
      "hides them once a closed phone app is signed out",
      { restarted: "remembers", signedOut: true },
      ["allowed", "checking"],
    ],
    [
      "hides them ten seconds after a closed phone app reaches nobody",
      { restarted: "remembers", silent: true, watchMs: 12_000 },
      ["allowed", "checking"],
    ],
  ] as const)("%s", ([, options, expected]) =>
    Effect.gen(function* () {
      const { seen } = yield* comeBack(options);
      expect(seen.map(({ access }) => access)).toEqual(expected);
      if ("allowed" in options || "signedOut" in options) expect(seen[1]!.atMs).toBeLessThan(900);
    }),
  );

  it.effect("asks first at the next start of a phone app that was refused", () => {
    const host = protectedHost("coordinator-refused-restart");
    let allowed = true;
    return Story.make({
      name: "coordinator-refused-restart",
      hosts: [host],
      connection: { remembersAccess: true },
    })(
      Story.do("let this device in", (state) => {
        const fake = state.host(host);
        fake.setHttpHandler("/api/auth/session", () =>
          Effect.succeed(sessionResponse(fake.serverConfig.auth, "enabled", allowed)),
        );
      }),
      Story.Client.registerBearer(host),
      Story.Client.awaitConnected(host),
      Story.do("refuse it", () => {
        allowed = false;
      }),
      Story.Host.dropSockets(host, { code: 1006 }),
      Story.Client.retryNow(host),
      Story.Client.awaitPhase(host, "blocked"),
      Story.Network.setStatus("offline"),
      Story.Client.restart(),
      Story.Client.awaitPhase(host, "offline"),
      Story.do("nothing is shown", (state) =>
        Effect.gen(function* () {
          expect((yield* state.currentState(host.environmentId))?.coordinatorAccess?.status).toBe(
            "checking",
          );
        }),
      ),
    );
  });

  it.effect.each([false, true])(
    "fetches a ticket after all when something on the way drops the signature, older pairing %s",
    (olderPairing) =>
      Effect.gen(function* () {
        const back = yield* comeBack({ signs: "stripped", olderPairing });
        expect(back.seen.map(({ access }) => access)).toEqual(["allowed"]);
        expect(back.tickets).toBe(1);
        expect(back.connectedAfterMs).toBeDefined();
      }),
  );

  it.effect("hides them as soon as a device that comes back is refused", () =>
    Effect.gen(function* () {
      const { seen } = yield* comeBack({ allowed: false });
      expect(seen.map(({ access }) => access)).toEqual(["allowed", "blocked"]);
      expect(seen[1]!.atMs).toBeLessThan(900);
    }),
  );

  it.effect("hides them when nobody has answered for ten seconds", () =>
    Effect.gen(function* () {
      const { seen, connectedAfterMs } = yield* comeBack({ silent: true, watchMs: 12_000 });
      expect(connectedAfterMs).toBeUndefined();
      expect(seen.map(({ access }) => access)).toEqual(["allowed", "checking"]);
      expect(seen[1]!.atMs).toBeGreaterThanOrEqual(9_900);
      expect(seen[1]!.atMs).toBeLessThan(10_200);
    }),
  );

  it.effect(
    "carries an advertised bootstrap requirement into metadata-absent fallback routes",
    () =>
      Effect.gen(function* () {
        const firstPreflight = yield* Deferred.make<void>();
        const host = Story.Host.define("coordinator-fallback", {
          label: "Coordinator",
          httpBaseUrl: "http://192.168.1.51:3773",
          aliasOrigins: ["http://192.168.1.52:3773"],
          capabilities: { repositoryIdentity: true, coordinatorBootstrap: true },
        });
        return yield* Story.make({
          name: "coordinator-sticky-route-requirement",
          initialNetworkStatus: "offline",
          hosts: [host],
        })(
          Story.do("first advertised refusal precedes a metadata-absent fallback", (state) => {
            const fake = state.host(host);
            fake.setHttpHandler("/.well-known/linecamp/environment", ({ url }) =>
              url.hostname.endsWith(".51")
                ? Effect.succeed(Response.json(fake.descriptor))
                : Deferred.await(firstPreflight).pipe(
                    Effect.as(
                      Response.json({
                        ...fake.descriptor,
                        capabilities: { repositoryIdentity: true },
                      }),
                    ),
                  ),
            );
            fake.setHttpHandler("/api/auth/session", ({ url }) =>
              url.hostname.endsWith(".51")
                ? Deferred.succeed(firstPreflight, undefined).pipe(
                    Effect.as(sessionResponse(fake.serverConfig.auth, "enabled", false)),
                  )
                : Effect.succeed(
                    Response.json({ authenticated: true, auth: fake.serverConfig.auth }),
                  ),
            );
          }),
          Story.Client.registerBearer(host, {
            connectionId: "first",
            httpBaseUrl: "http://192.168.1.51:3773",
          }),
          Story.Client.registerBearer(host, {
            connectionId: "second",
            httpBaseUrl: "http://192.168.1.52:3773",
          }),
          Story.Client.awaitPhase(host, "offline"),
          Story.Client.retryNow(host),
          Story.Client.awaitPhase(host, "blocked"),
          Connection.expectTransport(host, {
            socketCount: 0,
            httpRequests: { pathname: "/api/auth/session", count: 2 },
          }),
        );
      }),
  );

  it.effect(
    "asks again on a wake with threads still on screen, and a denial hides them though the old socket is healthy",
    () =>
      Effect.gen(function* () {
        const started = yield* Deferred.make<void>();
        const answer = yield* Deferred.make<void>();
        const host = protectedHost("coordinator-wake");
        return yield* Story.make({ name: "coordinator-replacement-ownership", hosts: [host] })(
          Story.do("allow initial connection", (state) => {
            const fake = state.host(host);
            fake.setHttpHandler("/api/auth/session", () =>
              Effect.succeed(sessionResponse(fake.serverConfig.auth, "enabled")),
            );
          }),
          Story.Client.registerBearer(host),
          Story.Client.awaitConnected(host),
          Story.do("withhold replacement answer and remove advertised metadata", (state) => {
            const fake = state.host(host);
            fake.descriptor = { ...fake.descriptor, capabilities: { repositoryIdentity: true } };
            fake.setHttpHandler("/api/auth/session", () =>
              Deferred.succeed(started, undefined).pipe(
                Effect.andThen(Deferred.await(answer)),
                Effect.as(sessionResponse(fake.serverConfig.auth, "enabled", false)),
              ),
            );
          }),
          Story.Host.setProbeBehavior(host, { mode: "ok", delay: "1 second" }),
          Story.Network.wakeup("application-active-probe"),
          Story.advance("200 millis"),
          Story.do(
            "a device that was let in keeps its projection while it is asked about",
            (state) =>
              Effect.gen(function* () {
                yield* Deferred.await(started);
                expect(
                  (yield* state.currentState(host.environmentId))?.coordinatorAccess?.status,
                ).toBe("allowed");
                yield* Deferred.succeed(answer, undefined);
              }),
          ),
          Story.settle(),
          Story.do("replacement denial remains masked while old lease is live", (state) =>
            Effect.gen(function* () {
              const current = (yield* state.currentState(host.environmentId))!;
              expect(current.phase).toBe("connected");
              expect(presentConnectionState(current).coordinatorAccess).toMatchObject({
                status: "blocked",
                sessionId: "own-session",
              });
              const servers = yield* EnvironmentServers.pipe(
                Effect.provide(state.runtimeContext()),
              );
              expect(yield* Stream.runHead(servers.config(host.environmentId))).toEqual(
                Option.some(null),
              );
              expect(openSockets(state.host(host))).toEqual([0]);
            }),
          ),
          Story.advance("1 second"),
          Story.Client.awaitPhase(host, "blocked"),
          Story.do("allow a fresh retry", (state) => {
            const fake = state.host(host);
            fake.setHttpHandler("/api/auth/session", () =>
              Effect.succeed(sessionResponse(fake.serverConfig.auth, "enabled")),
            );
          }),
          Story.Client.retryNow(host),
          Story.Client.awaitConnected(host, { minGeneration: 2 }),
          Story.Host.setProbeBehavior(host, { mode: "ok", delay: "5 seconds" }),
          Story.Network.wakeup("application-active-probe"),
          Story.advance("200 millis"),
          Story.Client.awaitConnected(host, { minGeneration: 3 }),
          Story.do("only adopted allowed replacement restores access", (state) =>
            Effect.gen(function* () {
              expect(
                (yield* state.currentState(host.environmentId))?.coordinatorAccess?.status,
              ).toBe("allowed");
              // The refused one was already opening, and the server would have closed it.
              expect(state.host(host).sockets).toHaveLength(4);
              expect(openSockets(state.host(host))).not.toContain(1);
            }),
          ),
        );
      }),
  );

  it.effect.each(["old", "replacement"] as const)(
    "revocation on %s supersedes an off proof from a replacement still synchronizing",
    (revoked) =>
      Effect.gen(function* () {
        const config = yield* Deferred.make<void>();
        const offSeen = yield* Deferred.make<void>();
        const host = protectedHost("off-proof-revoked");
        return yield* Story.make({ name: "off-proof-revoked", hosts: [host] })(
          Story.do("allow protected initial lease", (state) => {
            const fake = state.host(host);
            fake.setHttpHandler("/api/auth/session", () =>
              Effect.succeed(sessionResponse(fake.serverConfig.auth, "enabled")),
            );
          }),
          Story.Client.registerBearer(host),
          Story.Client.awaitConnected(host),
          Story.do("replacement receives off proof before config", (state) => {
            const fake = state.host(host);
            fake.setDeferInitialConfig(config);
            fake.setHttpHandler("/api/auth/session", () =>
              Deferred.succeed(offSeen, undefined).pipe(
                Effect.as(sessionResponse(fake.serverConfig.auth, "off")),
              ),
            );
          }),
          Story.Host.setProbeBehavior(host, { mode: "ok", delay: "5 seconds" }),
          Story.Network.wakeup("application-active-probe"),
          Story.advance("200 millis"),
          Story.do("await off response", () => Deferred.await(offSeen)),
          Story.settle(),
          Story.do(
            "off proof is authoritative before transport success then gets revoked",
            (state) =>
              Effect.gen(function* () {
                expect(
                  (yield* state.currentState(host.environmentId))?.coordinatorAccess,
                ).toBeUndefined();
                expect(
                  state.storage.queryCache.get(`${host.environmentId}::coordinator-protected`),
                ).toBe("false");
                const sockets = state.host(host).sockets;
                const socket = (revoked === "old" ? sockets[0] : sockets.at(-1))!;
                socket.sendExitFail(socket.sentRequests(WS_METHODS.subscribeServerConfig)[0]!.id, {
                  _tag: "CoordinatorTransportError",
                  reason: "access_denied",
                });
              }),
          ),
          Story.settle(),
          Story.do("denial masks content", (state) =>
            Effect.gen(function* () {
              expect(
                (yield* state.currentState(host.environmentId))?.coordinatorAccess?.status,
              ).toBe("blocked");
              expect(
                state.storage.queryCache.get(`${host.environmentId}::coordinator-protected`),
              ).toBe("true");
            }),
          ),
          Story.do("release obsolete config", () => Deferred.succeed(config, undefined)),
          Story.settle(),
          Story.do("newer revocation wins", (state) =>
            Effect.gen(function* () {
              expect(
                (yield* state.currentState(host.environmentId))?.coordinatorAccess?.status,
              ).toBe("blocked");
              expect(
                state.storage.queryCache.get(`${host.environmentId}::coordinator-protected`),
              ).toBe("true");
            }),
          ),
          Story.Network.setStatus("offline"),
          Story.Client.restart(),
          Story.Client.awaitPhase(host, "offline"),
          Story.do("restart retains the access mask", (state) =>
            Effect.gen(function* () {
              expect(
                (yield* state.currentState(host.environmentId))?.coordinatorAccess?.status,
              ).toBe("checking");
              expect(
                state.storage.queryCache.get(`${host.environmentId}::coordinator-protected`),
              ).toBe("true");
            }),
          ),
        );
      }),
  );

  for (const end of ["healthy-probe", "revocation"] as const) {
    it.effect(`discards an obsolete off-mode replacement after ${end}`, () =>
      Effect.gen(function* () {
        const started = yield* Deferred.make<void>();
        const staleResponse = yield* Deferred.make<void>();
        const cancelled = yield* Deferred.make<void>();
        const host = protectedHost("coordinator-obsolete");
        return yield* Story.make({ name: `coordinator-obsolete-${end}`, hosts: [host] })(
          Story.do("allow initial lease", (state) => {
            const fake = state.host(host);
            fake.setHttpHandler("/api/auth/session", () =>
              Effect.succeed(sessionResponse(fake.serverConfig.auth, "enabled")),
            );
          }),
          Story.Client.registerBearer(host),
          Story.Client.awaitConnected(host),
          Story.do("hold a now obsolete off response", (state) => {
            const fake = state.host(host);
            let first = true;
            fake.setHttpHandler("/api/auth/session", () => {
              if (!first)
                return Effect.succeed(sessionResponse(fake.serverConfig.auth, "enabled", false));
              first = false;
              return Deferred.succeed(started, undefined).pipe(
                Effect.andThen(Deferred.await(staleResponse)),
                Effect.as(sessionResponse(fake.serverConfig.auth, "off")),
                Effect.onInterrupt(() => Deferred.succeed(cancelled, undefined)),
              );
            });
          }),
          Story.Host.setProbeBehavior(host, { mode: "ok", delay: "500 millis" }),
          Story.Network.wakeup("application-active-probe"),
          Story.advance("200 millis"),
          Story.do("await held replacement", () => Deferred.await(started)),
          ...(end === "healthy-probe"
            ? [Story.advance("500 millis")]
            : [
                Story.do("revoke old lease", (state) => {
                  const socket = state.host(host).sockets[0]!;
                  socket.sendExitFail(
                    socket.sentRequests(WS_METHODS.subscribeServerConfig)[0]!.id,
                    {
                      _tag: "CoordinatorTransportError",
                      reason: "access_denied",
                    },
                  );
                }),
              ]),
          // A socket the server still answers on is one it still lets in: it closes the others.
          end === "healthy-probe"
            ? Story.Client.expectConnected(host, { generation: 1 })
            : Story.Client.awaitPhase(host, "blocked"),
          Story.do("a late off result changes nothing", (state) =>
            Effect.gen(function* () {
              yield* Deferred.await(cancelled);
              yield* Deferred.succeed(staleResponse, undefined);
              expect(
                (yield* state.currentState(host.environmentId))?.coordinatorAccess?.status,
              ).toBe(end === "healthy-probe" ? "allowed" : "blocked");
              expect(
                state.storage.queryCache.get(`${host.environmentId}::coordinator-protected`),
              ).toBe("true");
              // Only the first can still be open: the obsolete replacement is closed.
              expect(openSockets(state.host(host)).filter((index) => index > 0)).toEqual([]);
              if (end === "healthy-probe") return;
              const servers = yield* EnvironmentServers.pipe(
                Effect.provide(state.runtimeContext()),
              );
              expect(yield* Stream.runHead(servers.config(host.environmentId))).toEqual(
                Option.some(null),
              );
            }),
          ),
        );
      }),
    );
  }

  it.effect("opens no protected transport until an explicit retry receives access", () => {
    const host = Story.Host.define("env-coordinator", {
      label: "Coordinator",
      httpBaseUrl: "https://coordinator.test",
      capabilities: { repositoryIdentity: true, coordinatorBootstrap: true },
    });
    return Story.make({ name: "coordinator-bootstrap-retry", hosts: [host] })(
      Story.do("deny the authenticated session", (state) => {
        const fake = state.host(host);
        fake.setHttpHandler("/api/auth/session", () =>
          Effect.succeed(
            Response.json({
              authenticated: true,
              auth: fake.serverConfig.auth,
              sessionId: "own-session",
              coordinatorBootstrap: {
                enforcement: "enabled",
                policyRevision: 1,
                accessAllowed: false,
                ownerClaimed: true,
                currentSessionIsOwner: false,
                requiresFreshPairing: false,
              },
            }),
          ),
        );
      }),
      Connection.seedServerConfigCache(host),
      Story.Client.registerBearer(host),
      Story.Client.awaitPhase(host, "blocked"),
      Story.do("denial opens no socket and retains own session", (state) =>
        Effect.gen(function* () {
          expect(state.host(host).sockets).toHaveLength(0);
          const servers = yield* EnvironmentServers.pipe(Effect.provide(state.runtimeContext()));
          expect(yield* Stream.runHead(servers.config(host.environmentId))).toEqual(
            Option.some(null),
          );
          expect(yield* Stream.runHead(servers.workspaceSnapshots(host.environmentId))).toEqual(
            Option.some([]),
          );

          expect((yield* state.currentState(host.environmentId))?.coordinatorAccess).toEqual({
            status: "blocked",
            enforcement: "enabled",
            sessionId: "own-session",
          });
          const fake = state.host(host);
          fake.setHttpHandler("/api/auth/session", () =>
            Effect.sync(() => {
              expect(fake.sockets).toHaveLength(0);
              return Response.json({
                authenticated: true,
                auth: fake.serverConfig.auth,
                sessionId: "own-session",
                coordinatorBootstrap: {
                  enforcement: "enabled",
                  policyRevision: 2,
                  accessAllowed: true,
                  ownerClaimed: true,
                  currentSessionIsOwner: true,
                  requiresFreshPairing: false,
                },
              });
            }),
          );
        }),
      ),
      Story.Client.retryNow(host),
      Story.Client.awaitConnected(host),
      Connection.expectTransport(host, { socketCount: 1 }),
      Story.do("replace the device session", (state) => {
        const fake = state.host(host);
        fake.setHttpHandler("/api/auth/session", () =>
          Effect.succeed(
            Response.json({
              authenticated: true,
              auth: fake.serverConfig.auth,
              sessionId: "new-unbound-session",
              coordinatorBootstrap: {
                enforcement: "enabled",
                policyRevision: 3,
                accessAllowed: false,
                ownerClaimed: true,
                currentSessionIsOwner: false,
                requiresFreshPairing: false,
              },
            }),
          ),
        );
      }),
      Story.do("revoke the established coordinator transport", (state) => {
        const socket = state.host(host).sockets[0]!;
        const config = socket.sentRequests(WS_METHODS.subscribeServerConfig)[0]!;
        socket.sendExitFail(config.id, {
          _tag: "CoordinatorTransportError",
          reason: "access_denied",
        });
      }),
      Story.Client.awaitPhase(host, "blocked"),
      Story.do("revocation masks cached config", (state) =>
        Effect.gen(function* () {
          expect((yield* state.currentState(host.environmentId))?.coordinatorAccess?.status).toBe(
            "blocked",
          );
          const servers = yield* EnvironmentServers.pipe(Effect.provide(state.runtimeContext()));
          expect(yield* Stream.runHead(servers.config(host.environmentId))).toEqual(
            Option.some(null),
          );
        }),
      ),
      Story.Client.retryNow(host),
      Story.Client.awaitPhase(host, "blocked"),
      Connection.expectTransport(host, { socketCount: 1 }),
      Story.do("remember protection across restart", (state) => {
        expect(state.storage.queryCache.get(`${host.environmentId}::coordinator-protected`)).toBe(
          "true",
        );
      }),
      Story.Client.restart(),
      Story.Client.awaitPhase(host, "blocked"),
      Story.do("new session must obtain its own grant", (state) =>
        Effect.gen(function* () {
          expect((yield* state.currentState(host.environmentId))?.coordinatorAccess).toEqual({
            status: "blocked",
            enforcement: "enabled",
            sessionId: "new-unbound-session",
          });
          expect(state.host(host).sockets).toHaveLength(1);
        }),
      ),
    );
  });

  it.effect("keeps asking, and shows nothing, while nobody answers the bootstrap", () => {
    const host = protectedHost("coordinator-timeout");
    let answers = false;
    return Story.make({ name: "coordinator-timeout", hosts: [host] })(
      Story.do("never answer", (state) => {
        const fake = state.host(host);
        fake.setHttpHandler("/api/auth/session", () =>
          answers
            ? Effect.succeed(sessionResponse(fake.serverConfig.auth, "enabled"))
            : Effect.never,
        );
      }),
      Story.Client.registerBearer(host),
      Story.settle(),
      Story.advance("6 seconds"),
      Story.Client.awaitPhase(host, "backoff"),
      Connection.expectTransport(host, { socketCount: 0 }),
      Story.do("nothing is shown yet", (state) =>
        Effect.gen(function* () {
          expect((yield* state.currentState(host.environmentId))?.coordinatorAccess?.status).toBe(
            "checking",
          );
          answers = true;
        }),
      ),
      Story.advance("5 seconds"),
      Story.Client.awaitConnected(host),
    );
  });

  it.effect("tries again when the server refuses a proof the browser sent twice", () => {
    const host = protectedHost("coordinator-replay");
    const replay = { status: 401, dpopFailureReason: "replay", once: true } as const;
    return Story.make({ name: "coordinator-replay", hosts: [host] })(
      Story.do("let this device in", (state) => {
        const fake = state.host(host);
        fake.setHttpHandler("/api/auth/session", () =>
          Effect.succeed(sessionResponse(fake.serverConfig.auth, "enabled")),
        );
      }),
      Story.Client.registerBearer(host),
      Story.Client.awaitConnected(host),
      Auth.seedDirectDpop(host, { accessToken: "desktop-token", expiresInMs: 3_600_000 }),
      Auth.setHostFault(host, { wsTicket: replay }),
      Story.Host.dropSockets(host, { code: 1006 }),
      Story.advance("1 second"),
      Story.Client.awaitConnected(host, { minGeneration: 2 }),
      Auth.setHostFault(host, { wsTicket: { ...replay, once: false } }),
      Story.advance("31 seconds"),
      Story.Host.dropSockets(host, { code: 1006 }),
      Story.advance("1 second"),
      Story.Client.awaitPhase(host, "backoff"),
      Auth.setHostFault(host, { wsTicket: null }),
      Story.advance("20 seconds"),
      Story.Client.awaitConnected(host, { minGeneration: 3 }),
    );
  });

  for (const response of ["missing", "malformed", "forbidden"] as const) {
    it.effect(`fails closed for ${response} bootstrap`, () =>
      Effect.gen(function* () {
        const host = Story.Host.define(`env-coordinator-${response}`, {
          label: "Coordinator",
          httpBaseUrl: "https://coordinator.test",
          capabilities: { repositoryIdentity: true, coordinatorBootstrap: true },
        });
        return yield* Story.make({ name: `coordinator-${response}`, hosts: [host] })(
          Story.do("configure invalid response", (state) => {
            const fake = state.host(host);
            fake.setHttpHandler("/api/auth/session", () =>
              Effect.succeed(
                Response.json(
                  {
                    authenticated: true,
                    auth: fake.serverConfig.auth,
                    ...(response === "malformed"
                      ? { coordinatorBootstrap: { accessAllowed: true } }
                      : {}),
                  },
                  { status: response === "forbidden" ? 403 : 200 },
                ),
              ),
            );
          }),
          Story.Client.registerBearer(host),
          Story.Client.awaitPhase(host, "blocked"),
          Connection.expectTransport(host, { socketCount: 0 }),
        );
      }),
    );
  }
});

for (const credential of ["cookie", "dpop"] as const) {
  it.effect(`preflights coordinator access with ${credential} credentials`, () => {
    const host = Story.Host.define(`coordinator-${credential}`, {
      label: "Coordinator",
      httpBaseUrl: "https://coordinator.test",
      capabilities: { repositoryIdentity: true, coordinatorBootstrap: true },
    });
    return Story.make({
      name: `coordinator-${credential}`,
      hosts: [host],
      initialCloudAccount: { accountId: "test-account" },
    })(
      Story.do("check authenticated request precedes socket", (state) => {
        const fake = state.host(host);
        fake.setHttpHandler("/api/auth/session", ({ headers }) =>
          Effect.sync(() => {
            expect(fake.sockets).toHaveLength(0);
            if (credential === "dpop") {
              expect(headers.get("authorization")?.startsWith("DPoP ")).toBe(true);
              expect(headers.has("dpop")).toBe(true);
            } else expect(headers.has("authorization")).toBe(false);
            return Response.json({
              authenticated: true,
              auth: fake.serverConfig.auth,
              coordinatorBootstrap: {
                enforcement: "off",
                policyRevision: 1,
                accessAllowed: true,
                ownerClaimed: false,
                currentSessionIsOwner: false,
                requiresFreshPairing: false,
              },
            });
          }),
        );
      }),
      ...(credential === "cookie"
        ? [Story.Client.setPlatformPrimary(host)]
        : [Story.Relay.linkHost(host), Story.Client.registerRelay(host)]),
      Story.Client.awaitConnected(host),
      Connection.expectTransport(host, { socketCount: 1 }),
      Story.do("expire the authenticated session", (state) => {
        const fake = state.host(host);
        fake.setHttpHandler("/api/auth/session", () =>
          Effect.succeed(Response.json({ authenticated: false, auth: fake.serverConfig.auth })),
        );
      }),
      Story.Host.dropSockets(host, { code: 1012 }),
      Story.Client.retryNow(host),
      Story.Client.awaitPhase(host, "blocked"),
      Story.do("use the ordinary sign-in-required path", (state) =>
        Effect.gen(function* () {
          const current = (yield* state.currentState(host.environmentId))!;
          expect(current.lastFailure?.reason).toBe("authentication");
          expect(presentConnectionState(current)).toMatchObject({
            error: "Sign in to continue.",
            authenticationRequired: true,
            coordinatorAccess: { status: "checking" },
          });
        }),
      ),
    );
  });
}
