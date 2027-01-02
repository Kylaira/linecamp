import { AssetGrantDenied } from "@linecamp/contracts/assets";
import { AuthFilesystemReadScope, type AuthSessionState } from "@linecamp/contracts/auth";
import { EnvironmentId, ThreadId } from "@linecamp/contracts/baseSchemas";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { beforeEach, expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({
  session: null as Pick<AuthSessionState, "authenticated" | "scopes"> | null,
  phase: "connected" as "connected" | "offline",
  assetAtom: {},
  mint: vi.fn(),
  fetch: vi.fn(),
  share: vi.fn(),
  assetQuery: vi.fn(),
  executeQuery: vi.fn(),
  preparedConnectionAtom: null as unknown,
  textAtom: null as Atom.Atom<AsyncResult.AsyncResult<unknown, unknown>> | null,
  registry: null as AtomRegistry.AtomRegistry | null,
}));

vi.mock("react", () => ({
  useCallback: <A>(callback: A) => callback,
  useId: () => "reader",
  useState: <A>(value: A) => [value, () => {}],
  useRef: <A>(value: A) => ({ current: value }),
  useEffect: () => {},
}));
vi.mock("@effect/atom-react", () => ({
  useAtomRefresh: () => () => {},
  useAtomMount: () => undefined,
  useAtomSubscribe: () => undefined,
  useAtomValue: (atom: unknown) => {
    const value = atom as Atom.Atom<AsyncResult.AsyncResult<unknown, unknown>>;
    if (value.label?.[0] === "attachment-text") state.textAtom = value;
    if (state.registry) {
      state.registry.mount(value);
      return state.registry.get(value);
    }
    return atom === state.assetAtom
      ? AsyncResult.success({ relativeUrl: "/api/assets/image.png", expiresAt: 1 })
      : AsyncResult.initial(false);
  },
}));
vi.mock("./session", () => ({
  environmentSession: {
    sessionStateAtom: () => ({}),
    preparedConnectionValueAtom: () => state.preparedConnectionAtom,
  },
  usePreparedConnection: () => ({ _tag: "Some", value: { httpBaseUrl: "https://host.test" } }),
}));
vi.mock("./presentation", () => ({
  useEnvironmentConnection: () => ({
    isReady: true,
    connection: { phase: state.phase, error: null },
  }),
}));
vi.mock("./query", () => ({
  useEnvironmentQuery: () => ({ data: state.session, error: null }),
}));
vi.mock("../lib/launchSettled", () => ({ whenLaunchQuietOnScreen: () => Promise.resolve() }));
vi.mock("./projectClones", () => ({ environmentProjectCloneListAtom: () => null }));
vi.mock("../connection/runtime", () => ({ connectionAtomRuntime: {} }));
vi.mock("../connection/catalog", () => ({
  environmentCatalog: { sessionGenerationAtom: () => null },
}));
vi.mock("@linecamp/client-runtime/state/assets", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@linecamp/client-runtime/state/assets")>()),
  createAssetEnvironmentAtoms: () => ({ createUrl: state.assetQuery }),
}));
vi.mock("@linecamp/client-runtime/state/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@linecamp/client-runtime/state/runtime")>()),
  executeAtomQuery: state.executeQuery,
}));
vi.mock("./use-atom-query-runner", () => ({ useAtomQueryRunner: () => state.mint }));
vi.mock("gt-react-native", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react-native")>();
  return { ...gt, useMessages: () => gt.mSource };
});

vi.mock("expo/fetch", () => ({ fetch: state.fetch }));
vi.mock("expo-file-system", () => ({ File: vi.fn() }));
vi.mock("../components/ui/Dialog", () => ({ alert: () => {} }));
vi.mock("../lib/attachmentDownload", () => ({
  downloadAndShareAttachment: state.share,
  shareLocalAttachment: state.share,
}));
vi.mock("../lib/localAttachmentPreview", () => ({
  localAttachmentPreviewAtom: () => Atom.make(null),
  localAttachmentPreviewState: () => ({ uri: null, error: null }),
}));
import { useAttachmentDocument } from "../lib/attachmentDocument";

import { useAssetUrlState, useFreshAssetUrl } from "./assets";

const environmentId = EnvironmentId.make("asset-environment");
const threadId = ThreadId.make("asset-thread");
const resource = { _tag: "media-file", threadId, path: "/repo/image.png" } as const;

beforeEach(() => {
  state.registry = null;
  state.session = null;
  state.phase = "connected";
  state.assetQuery.mockReset().mockReturnValue(state.assetAtom);
  state.mint
    .mockReset()
    .mockResolvedValue(AsyncResult.success({ relativeUrl: "/api/assets/image.png", expiresAt: 1 }));
});

it.each(["workspace-file"] as const)("keeps %s loading until its file grant resolves", (_tag) => {
  expect(useAssetUrlState(environmentId, { ...resource, _tag })).toEqual({ _tag: "Loading" });
  expect(state.assetQuery).not.toHaveBeenCalled();

  state.session = { authenticated: true, scopes: [AuthFilesystemReadScope] };
  expect(useAssetUrlState(environmentId, { ...resource, _tag })).toEqual({
    _tag: "Success",
    expiresAt: 1,
    url: "https://host.test/api/assets/image.png",
  });
});

it("hides host assets with a denied grant while preserving attachments", () => {
  state.session = { authenticated: true, scopes: [] };
  expect(useAssetUrlState(environmentId, resource)).toEqual({
    _tag: "Failure",
    reason: "missing-file-access",
  });
  expect(state.assetQuery).not.toHaveBeenCalled();
  expect(useAssetUrlState(environmentId, { _tag: "attachment", attachmentId: "upload" })).toEqual({
    _tag: "Success",
    expiresAt: 1,
    url: "https://host.test/api/assets/image.png",
  });
});

it("fresh readers clear same-origin cached success after denial and wait for remint", async () => {
  const registry = AtomRegistry.make();
  state.registry = registry;
  state.preparedConnectionAtom = Atom.make(Option.some({ httpBaseUrl: "https://host.test" }));
  state.executeQuery.mockResolvedValue(
    AsyncResult.success({ relativeUrl: "/api/assets/document", expiresAt: 100 }),
  );
  const server = Atom.make<
    AsyncResult.AsyncResult<{ relativeUrl: string; expiresAt: number }, unknown>
  >(AsyncResult.success({ relativeUrl: "/api/assets/document", expiresAt: 100 }));
  let refreshes = 0;
  const query = Atom.readable(
    (get) => get(server),
    () => {
      refreshes++;
      registry.set(server, AsyncResult.waiting(registry.get(server)));
    },
  );
  state.assetQuery.mockReturnValue(query);
  const document = { _tag: "attachment", attachmentId: "fresh-document" } as const;
  expect(AsyncResult.isSuccess(useFreshAssetUrl(environmentId, document, 0))).toBe(false);
  registry.set(
    server,
    AsyncResult.success({ relativeUrl: "/api/assets/document", expiresAt: 100 }),
  );
  await vi.waitFor(() =>
    expect(AsyncResult.isSuccess(useFreshAssetUrl(environmentId, document, 0))).toBe(true),
  );
  registry.set(server, AsyncResult.failure(Cause.fail(new AssetGrantDenied({ cause: "revoked" }))));
  expect(AsyncResult.isSuccess(useFreshAssetUrl(environmentId, document, 0))).toBe(false);
  registry.set(server, AsyncResult.waiting(registry.get(server)));
  expect(AsyncResult.isSuccess(useFreshAssetUrl(environmentId, document, 0))).toBe(false);
  registry.set(
    server,
    AsyncResult.success({ relativeUrl: "/api/assets/new-document", expiresAt: 200 }),
  );
  expect(AsyncResult.isSuccess(useFreshAssetUrl(environmentId, document, 0))).toBe(true);
  expect(refreshes).toBe(1);
  registry.dispose();
});

it("document rendering clears cached and late text on denial; sharing cannot reuse the old URL", async () => {
  const registry = AtomRegistry.make();
  state.registry = registry;
  const server = Atom.make<
    AsyncResult.AsyncResult<{ relativeUrl: string; expiresAt: number }, unknown>
  >(AsyncResult.initial());
  state.assetQuery.mockReturnValue(server);
  state.fetch.mockResolvedValue(new Response("private document"));
  const input = {
    name: "note.txt",
    mimeType: "text/plain",
    sizeBytes: 16,
    attachmentId: "rendered-doc",
    environmentId,
    attachment: null,
  };
  const render = () => useAttachmentDocument(input);
  render();
  registry.set(server, AsyncResult.success({ relativeUrl: "/api/assets/doc", expiresAt: 4e12 }));
  await vi.waitFor(() => expect(render().content?.text).toBe("private document"));
  const shown = render();
  // A transient failure keeps the already loaded document visible.
  registry.set(server, AsyncResult.failure(Cause.fail(new Error("offline"))));
  expect(render().content?.text).toBe("private document");
  registry.set(server, AsyncResult.failure(Cause.fail(new AssetGrantDenied({ cause: "revoked" }))));
  expect(render().uri).toBeNull();
  expect(render().content).toBeNull();
  state.mint.mockResolvedValue(
    AsyncResult.failure(Cause.fail(new AssetGrantDenied({ cause: "revoked" }))),
  );
  state.share.mockClear();
  await shown.share();
  expect(state.share).not.toHaveBeenCalled();
  registry.set(server, AsyncResult.waiting(registry.get(server)));
  expect(render().uri).toBeNull();
  let release!: (response: Response) => void;
  state.fetch.mockImplementation(
    () =>
      new Promise<Response>((resolve) => {
        release = resolve;
      }),
  );
  registry.set(server, AsyncResult.success({ relativeUrl: "/api/assets/doc", expiresAt: 4e12 }));
  expect(render().content).toBeNull();
  await vi.waitFor(() => expect(release).toBeDefined());
  registry.set(
    server,
    AsyncResult.failure(Cause.fail(new AssetGrantDenied({ cause: "revoked again" }))),
  );
  expect(render().content).toBeNull();
  const lateTextAtom = state.textAtom!;
  release(new Response("late private text"));
  await vi.waitFor(() => expect(AsyncResult.isSuccess(registry.get(lateTextAtom))).toBe(true));
  expect(render().uri).toBeNull();
  expect(render().content).toBeNull();
  registry.dispose();
});
