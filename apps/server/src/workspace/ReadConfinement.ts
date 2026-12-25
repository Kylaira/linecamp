// oxlint-disable effecttsgo/node-builtin-import -- services that hold no FileSystem requirement resolve links here
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { expandHomePath } from "@linecamp/provider-core/server/pathExpansion";
import * as HostProcess from "@linecamp/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

/**
 * Read confinement for a connection: `confine` takes a symlink-resolved path and holds a
 * read-only principal to known workspaces. It is null when reads may span the whole account.
 */
export const ReadConfinement = Context.Reference<{
  readonly confine: ((realPath: string) => Effect.Effect<boolean>) | null;
}>("linecamp/workspace/ReadConfinement", { defaultValue: () => ({ confine: null }) });

/** Whether this connection may not read `candidate`. A missing path is judged by its spelling. */
export const isOutsideReach = Effect.fn("ReadConfinement.isOutsideReach")(function* (
  candidate: string,
) {
  const { confine } = yield* ReadConfinement;
  if (confine === null) return false;
  const expanded = expandHomePath(candidate, yield* HostProcess.HomeDirectory);
  const realPath = yield* Effect.promise(() =>
    NodeFSP.realpath(expanded).catch(() =>
      NodePath.isAbsolute(expanded) ? NodePath.resolve(expanded) : null,
    ),
  );
  return realPath === null || !(yield* confine(realPath));
});
