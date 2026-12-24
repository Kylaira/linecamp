import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vite-plus/test";

import type { ThreadDetailScreenProps } from "./ThreadDetailScreen";
import { ThreadScreenBinding, ThreadScreenFallback, ThreadScreenHost } from "./ThreadScreenHost";

const screen = vi.hoisted(() => ({
  renders: 0,
  props: null as null | Record<string, unknown>,
}));

const access = vi.hoisted(() => ({
  value: { connection: { phase: "connected", error: null, traceId: null } } as {
    connection: import("@linecamp/client-runtime/connection").EnvironmentConnectionPresentation;
  },
  listeners: new Set<() => void>(),
}));
vi.mock("../../state/presentation", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    useEnvironmentConnection: () =>
      useSyncExternalStore(
        (listener) => {
          access.listeners.add(listener);
          return () => {
            access.listeners.delete(listener);
          };
        },
        () => access.value,
      ),
  };
});
vi.mock("../workflows/CoordinatorSetupPanel", () => ({ CoordinatorSetupPanel: () => null }));
vi.mock("../connection/useRetryEnvironment", () => ({ useRetryEnvironment: () => () => {} }));
vi.mock("gt-react-native", () => ({
  useGT: () => (parts: unknown) => (typeof parts === "string" ? parts : "Access"),
  useMessages: () => (text: string) => text,
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../components/ui/Button", () => ({
  Button: ({ label }: { label: string }) => <button>{label}</button>,
}));

vi.mock("@react-navigation/native", () => ({ useNavigation: () => ({ navigate: vi.fn() }) }));
vi.mock("react-native", () => ({
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../components/ui/ScreenContent", () => ({
  ScreenContent: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("./ThreadDetailScreen", () => ({
  ThreadDetailScreen: (props: Record<string, unknown>) => {
    screen.renders += 1;
    screen.props = props;
    return null;
  },
}));

function Controller(props: {
  readonly title: string;
  readonly feed: ReadonlyArray<string>;
  readonly onSendMessage: () => string;
  readonly threadId?: string;
}) {
  return (
    <ThreadScreenBinding
      header={<h1>{props.title}</h1>}
      {...({
        selectedThread: { environmentId: "env", id: props.threadId ?? "a" },
        selectedThreadFeed: props.feed,
        onSendMessage: props.onSendMessage,
      } as unknown as ThreadDetailScreenProps)}
    />
  );
}

describe("ThreadScreenHost", () => {
  it("re-renders the thread screen only when its data changes", () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    using _globals = { [Symbol.dispose]: () => vi.unstubAllGlobals() };
    const container = document.createElement("div");
    const root = createRoot(container);
    using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };
    const render = (title: string, feed: ReadonlyArray<string>, reply: string) =>
      act(() =>
        root.render(
          <ThreadScreenHost>
            <Controller title={title} feed={feed} onSendMessage={() => reply} />
          </ThreadScreenHost>,
        ),
      );

    render("First", ["a", "b"], "first");
    expect(screen.renders).toBe(1);
    const firstFeed = screen.props?.selectedThreadFeed;

    // A new handler and an equal feed array keep the screen as it is.
    render("First", ["a", "b"], "second");
    expect(screen.renders).toBe(1);
    const onSendMessage = screen.props?.onSendMessage as () => string;
    expect(onSendMessage()).toBe("second");

    // A header-only change updates the header without the screen.
    render("Renamed", ["a", "b"], "second");
    expect(screen.renders).toBe(1);
    expect(container.textContent).toBe("Renamed");

    render("Renamed", ["a", "b", "c"], "second");
    expect(screen.renders).toBe(2);
    expect(screen.props?.selectedThreadFeed).not.toBe(firstFeed);
    expect(screen.props?.selectedThreadFeed).toEqual(["a", "b", "c"]);
  });

  it("keeps a handler taken on one thread bound to that thread", () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    using _globals = { [Symbol.dispose]: () => vi.unstubAllGlobals() };
    const root = createRoot(document.createElement("div"));
    using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };
    const render = (threadId: string, reply: string) =>
      act(() =>
        root.render(
          <ThreadScreenHost>
            <Controller title="t" feed={[]} threadId={threadId} onSendMessage={() => reply} />
          </ThreadScreenHost>,
        ),
      );

    render("a", "from a");
    const sendOnA = screen.props!.onSendMessage as () => string;
    // A send awaiting input on thread A must not run thread B's handler once B is shown.
    render("b", "from b");
    expect(sendOnA()).toBe("from a");
    const sendOnB = screen.props!.onSendMessage as () => string;
    expect(sendOnB()).toBe("from b");
  });
});

it("hides retained thread props and header when coordinator access is revoked", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  using _globals = { [Symbol.dispose]: () => vi.unstubAllGlobals() };
  const container = document.createElement("div");
  const root = createRoot(container);
  using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };
  act(() =>
    root.render(
      <ThreadScreenHost
        environmentId={"env" as import("@linecamp/contracts/baseSchemas").EnvironmentId}
      >
        <Controller title="Protected title" feed={["private"]} onSendMessage={() => "sent"} />
        <aside>Retained inspector header and content</aside>
      </ThreadScreenHost>,
    ),
  );
  expect(container.textContent).toContain("Protected title");
  act(() => {
    access.value = {
      connection: {
        phase: "error",
        error: "Waiting",
        traceId: null,
        coordinatorAccess: { status: "blocked", sessionId: "own-session" },
      },
    };
    for (const listener of access.listeners) listener();
  });
  expect(container.textContent).not.toContain("Protected title");
  expect(container.textContent).not.toContain("Retained inspector");
  expect(container.textContent).toContain("own-session");
  act(() => {
    access.value = { connection: { phase: "connected", error: null, traceId: null } };
    for (const listener of access.listeners) listener();
  });
  expect(container.textContent).toContain("Protected title");
});

it("gates a cold direct route and its fallback without loaded thread props", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  using _globals = { [Symbol.dispose]: () => vi.unstubAllGlobals() };
  const container = document.createElement("div");
  const root = createRoot(container);
  using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };
  access.value = {
    connection: {
      phase: "error",
      error: "Waiting",
      traceId: null,
      coordinatorAccess: { status: "blocked", sessionId: "cold-own-session" },
    },
  };
  act(() =>
    root.render(
      <ThreadScreenHost
        environmentId={"env" as import("@linecamp/contracts/baseSchemas").EnvironmentId}
      >
        <ThreadScreenFallback header={<h1>Private inspector header</h1>}>
          Opening thread
        </ThreadScreenFallback>
        <aside>Private inspector content</aside>
      </ThreadScreenHost>,
    ),
  );
  expect(container.textContent).toContain("Waiting");
  expect(container.textContent).toContain("cold-own-session");
  expect(container.textContent).not.toContain("Private inspector");
  expect(container.textContent).not.toContain("Opening thread");
  expect(container.querySelector("button")).not.toBeNull();
  act(() => {
    access.value = {
      connection: {
        phase: "error",
        error: "Sign in to continue.",
        traceId: null,
        authenticationRequired: true,
        coordinatorAccess: { status: "checking" },
      },
    };
    for (const listener of access.listeners) listener();
  });
  expect(container.textContent).toContain("Sign in to continue.");
  expect(container.querySelectorAll("button")).toHaveLength(2);
  access.value = { connection: { phase: "connected", error: null, traceId: null } };
});
