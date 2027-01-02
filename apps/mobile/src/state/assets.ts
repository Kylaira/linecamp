import * as Effect from "effect/Effect";
import { useAtomMount, useAtomSubscribe, useAtomValue } from "@effect/atom-react";
import { resolveFilesystemReadAccess } from "@linecamp/client-runtime/state/filesystem";
import {
  assetUrlStateFromResult,
  blockedAssetUrlState,
  createAssetEnvironmentAtoms,
  createProjectFaviconUrlAtomFamily,
  EMPTY_ASSET_URL_ATOM,
  makeRevisionedAssetUrlFamily,
  makeFreshAssetUrlFamily,
  type AuthorizedAssetUrl,
  type OpenAssetUrl,
  retainLoadedAssetUrl,
  retainShownAssetUrl,
  type ShownAssetUrl,
} from "@linecamp/client-runtime/state/assets";
import { executeAtomQuery, squashAtomCommandFailure } from "@linecamp/client-runtime/state/runtime";
import { useMessages } from "gt-react-native";
import { useId, useState } from "react";
import type { AssetResource } from "@linecamp/contracts/assets";
import type { EnvironmentId } from "@linecamp/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";
import * as AsyncResult from "effect/reactivity/AsyncResult";

import { environmentCatalog } from "../connection/catalog";
import { connectionAtomRuntime } from "../connection/runtime";
import { whenLaunchQuietOnScreen } from "../lib/launchSettled";
import { projectFaviconDatabaseCache } from "../lib/projectFaviconDatabaseCache";
import { type AssetUrlState, deriveAssetUrlState } from "./asset-url-state";
import { appAtomRegistry } from "./atom-registry";
import { environmentProjectCloneListAtom } from "./projectClones";
import { environmentSession, usePreparedConnection } from "./session";
import { useEnvironmentConnection } from "./presentation";
import { useEnvironmentQuery } from "./query";
import { useAtomQueryRunner } from "./use-atom-query-runner";

export type { AssetUrlFailureReason, AssetUrlState } from "./asset-url-state";

export const assetEnvironment = createAssetEnvironmentAtoms(connectionAtomRuntime);

export const projectFaviconUrlAtom = createProjectFaviconUrlAtomFamily({
  runtime: connectionAtomRuntime,
  imageCache: projectFaviconDatabaseCache,
  beforeMint: Effect.promise(whenLaunchQuietOnScreen),
  projectClones: environmentProjectCloneListAtom,
});

const revisionedAssetUrl = makeRevisionedAssetUrlFamily(assetEnvironment.createUrl);

/**
 * Pass `revision` for a host file whose bytes can change under the same path; each new
 * revision re-mints the URL so the image reloads.
 */
export function useAssetUrlState(
  environmentId: EnvironmentId | null,
  resource: AssetResource | null,
  revision?: string | null,
): AssetUrlState {
  return useDerivedAssetUrlState(environmentId, resource, revision, true);
}

/**
 * {@link useAssetUrlState} for an image or file shown in place: once resolved, the URL stays
 * through a dropped connection, so what is loaded stays on screen until the host refuses it.
 */
export function useImageAssetUrlState(
  environmentId: EnvironmentId | null,
  resource: AssetResource | null,
  revision?: string | null,
): AssetUrlState {
  const state = useDerivedAssetUrlState(environmentId, resource, revision, false);
  const key = JSON.stringify([environmentId, resource]);
  const [shown, setShown] = useState<ShownAssetUrl | null>(null);
  const next = retainShownAssetUrl(
    shown,
    key,
    state,
    state._tag === "Failure" && state.reason !== "disconnected",
  );
  if (next !== shown) setShown(next);
  return state._tag === "Success" ? state : (next?.state ?? state);
}

function useDerivedAssetUrlState(
  environmentId: EnvironmentId | null,
  resource: AssetResource | null,
  revision: string | null | undefined,
  requiresConnection: boolean,
): AssetUrlState {
  const fileAccessSession = useEnvironmentQuery(
    environmentId === null ? null : environmentSession.sessionStateAtom(environmentId),
  );
  const messages = useMessages();
  const fileEnvironment = useEnvironmentConnection(environmentId);
  const fileAccess = resolveFilesystemReadAccess(
    {
      isCatalogReady: fileEnvironment.isReady,
      connection: fileEnvironment.connection,
      session: fileAccessSession.data,
      sessionError: fileAccessSession.error,
    },
    messages,
  );
  const blocked = blockedAssetUrlState(resource, fileAccess);
  const preparedConnection = usePreparedConnection(environmentId);
  const connectionPhase = fileEnvironment.connection?.phase ?? "available";
  const result = useAtomValue(
    blocked !== null || environmentId === null || resource === null
      ? EMPTY_ASSET_URL_ATOM
      : revision === undefined
        ? assetEnvironment.createUrl({ environmentId, input: { resource } })
        : revisionedAssetUrl({ environmentId, input: { resource }, revision }),
  );
  const shared =
    blocked ??
    assetUrlStateFromResult(
      result,
      preparedConnection._tag === "Some" ? preparedConnection.value.httpBaseUrl : null,
    );
  return deriveAssetUrlState({
    connectionPhase,
    requiresConnection,
    shared: shared._tag === "Failure" && result.waiting ? { _tag: "Loading" } : shared,
  });
}

export function useAssetUrl(
  environmentId: EnvironmentId | null,
  resource: AssetResource | null,
): string | null {
  const state = useAssetUrlState(environmentId, resource);
  return state._tag === "Success" ? state.url : null;
}

/** Explicit playback and sharing must reauthorize files that may have been replaced on disk. */
export function useRefreshAssetUrl(
  environmentId: EnvironmentId | null,
  resource: AssetResource | null,
): () => Promise<string | null> {
  const refresh = useRefreshAssetUrlSuccess(environmentId, resource);
  return async () => (await refresh())?.url ?? null;
}

/** {@link useRefreshAssetUrl} that also returns the server's file revision. */
export function useRefreshAssetUrlSuccess(
  environmentId: EnvironmentId | null,
  resource: AssetResource | null,
) {
  const connection = usePreparedConnection(environmentId);
  const httpBaseUrl = connection._tag === "Some" ? connection.value.httpBaseUrl : null;
  const createUrl = useAtomQueryRunner(assetEnvironment.createUrl, {
    refresh: true,
    reportFailure: false,
  });
  return async () => {
    if (environmentId === null || resource === null || httpBaseUrl === null) return null;
    const state = assetUrlStateFromResult(
      await createUrl({ environmentId, input: { resource } }),
      httpBaseUrl,
    );
    if (state._tag === "Failure" && state.reason === "access-lost") {
      throw new Error("Asset access was denied.");
    }
    return state._tag === "Success" ? state : null;
  };
}

/**
 * {@link useRefreshAssetUrl} for async tasks that resolve several resources at once. Resolves
 * null without a connection and rejects with the server's error when it refuses the URL.
 */
export async function refreshAssetUrl(
  environmentId: EnvironmentId,
  resource: AssetResource,
  signal?: AbortSignal,
): Promise<string | null> {
  const connectionAtom = environmentSession.preparedConnectionValueAtom(environmentId);
  if (appAtomRegistry.get(connectionAtom)._tag === "None") return null;
  const atom = assetEnvironment.createUrl({ environmentId, input: { resource } });
  const result = await executeAtomQuery(appAtomRegistry, atom, {
    label: atom.label?.[0] ?? "asset url",
    refresh: true,
    reportFailure: false,
    ...(signal ? { signal } : {}),
  });
  if (result._tag === "Failure") throw squashAtomCommandFailure(result);
  // A route can change while the query runs; resolve against the connection now current.
  const connection = appAtomRegistry.get(connectionAtom);
  if (connection._tag === "None") return null;
  const state = assetUrlStateFromResult(result, connection.value.httpBaseUrl);
  return state._tag === "Success" ? state.url : null;
}

export type { AuthorizedAssetUrl } from "@linecamp/client-runtime/state/assets";

const freshAssetUrlFamily = makeFreshAssetUrlFamily(assetEnvironment.createUrl);
const noFreshAssetUrl = Atom.make(AsyncResult.initial<AuthorizedAssetUrl, unknown>());

const noSessionGeneration = Atom.make(0);

/** The URL of an open file (see `retainLoadedAssetUrl`), and whether the file has loaded. */
export function useUnloadedAssetUrl(url: string | null) {
  const [open, setOpen] = useState<OpenAssetUrl>({ url, isLoaded: false });
  const next = retainLoadedAssetUrl(open, url);
  if (next !== open) setOpen(next);
  return {
    url: next.url,
    /** Call with false when the file fails after all. */
    setLoaded: (isLoaded: boolean) =>
      setOpen((current) => (current.isLoaded === isLoaded ? current : { ...current, isLoaded })),
  };
}

/** Runs `onSession` each time the environment has connected again. */
export function useNewSession(environmentId: EnvironmentId | null, onSession: () => void) {
  const sessionGeneration =
    environmentId === null
      ? noSessionGeneration
      : environmentCatalog.sessionGenerationAtom(environmentId);
  // A listener alone does not compute the atom, so nothing would follow the connection.
  useAtomMount(sessionGeneration);
  useAtomSubscribe(sessionGeneration, onSession);
}

/** A new reader or retry mints a URL; the shared query owns its access lifetime. */
export function useFreshAssetUrl(
  environmentId: EnvironmentId | null,
  resource: AssetResource | null,
  revision: number,
): AsyncResult.AsyncResult<AuthorizedAssetUrl, unknown> {
  const mountId = useId();
  const connection = usePreparedConnection(environmentId);
  const httpBaseUrl = connection._tag === "Some" ? connection.value.httpBaseUrl : null;
  return useAtomValue(
    resource === null || environmentId === null || httpBaseUrl === null
      ? noFreshAssetUrl
      : freshAssetUrlFamily({
          environmentId,
          input: { resource },
          httpBaseUrl,
          revision: `${mountId}:${revision}`,
        }),
  );
}
