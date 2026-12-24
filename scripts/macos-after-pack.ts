import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeModule from "node:module";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { rewriteMachOUuids } from "./lib/mach-o-uuid.ts";

interface AfterPackContext {
  readonly appOutDir: string;
  readonly packager: {
    readonly appInfo: { readonly id: string; readonly productFilename: string };
  };
}

const prepareServerCompileCache: (context: AfterPackContext) => Promise<void> =
  NodeModule.createRequire(import.meta.url)("./prepare-server-compile-cache.cjs");

// A fixed mtime keeps an unchanged loose asset's ZIP entry byte-identical across builds,
// so the Mac updater can reuse it instead of downloading it again.
// Seconds since the epoch, as `utimes` takes them.
const assetModifiedTime = Date.UTC(2000, 0, 1, 12) / 1000;

class UnpackedAssetsSymlinkError extends Schema.TaggedError<UnpackedAssetsSymlinkError>()(
  "UnpackedAssetsSymlinkError",
  { path: Schema.String },
) {
  override get message() {
    return `Unexpected symlink in unpacked client assets: ${this.path}`;
  }
}

class ServerCompileCacheError extends Schema.TaggedError<ServerCompileCacheError>()(
  "ServerCompileCacheError",
  { cause: Schema.Defect() },
) {
  override get message() {
    return "Preparing the server compile cache failed";
  }
}

class MissingExecutableUuidError extends Schema.TaggedError<MissingExecutableUuidError>()(
  "MissingExecutableUuidError",
  { path: Schema.String },
) {
  override get message() {
    return `No Mach-O UUID to replace in ${this.path}`;
  }
}

// macOS keys Local Network access by the executable's UUID. Electron apps ship Electron's own, so
// LineCamp would share its permission with every other app built on the same Electron version.
const giveExecutablesOwnUuids = Effect.fn("giveExecutablesOwnUuids")(function* (
  context: AfterPackContext,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { id, productFilename } = context.packager.appInfo;
  const contents = path.join(context.appOutDir, `${productFilename}.app`, "Contents");
  const frameworks = path.join(contents, "Frameworks");
  const helpers = (yield* fs.readDirectory(frameworks))
    .filter((name) => name.endsWith(".app"))
    .map((name) => path.basename(name, ".app"));
  const executables = [
    path.join(contents, "MacOS", productFilename),
    ...helpers.map((name) => path.join(frameworks, `${name}.app`, "Contents/MacOS", name)),
  ];
  for (const executable of executables) {
    const bytes = yield* fs.readFile(executable);
    if (rewriteMachOUuids(bytes, `${id}/${path.basename(executable)}`) === 0) {
      return yield* new MissingExecutableUuidError({ path: executable });
    }
    yield* fs.writeFile(executable, bytes);
  }
});

const pinUnpackedAssetTimes = Effect.fn("pinUnpackedAssetTimes")(function* (
  context: AfterPackContext,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const assets = path.join(
    context.appOutDir,
    `${context.packager.appInfo.productFilename}.app`,
    "Contents/Resources/app.asar.unpacked/apps/server/dist/client/assets",
  );
  const actual = yield* fs
    .realPath(assets)
    .pipe(Effect.catchReason("PlatformError", "NotFound", () => Effect.undefined));
  if (actual === undefined) return;
  const expected = path.join(
    yield* fs.realPath(context.appOutDir),
    path.relative(context.appOutDir, assets),
  );
  // Never follow a staged link out of the build tree.
  if (actual !== expected) return yield* new UnpackedAssetsSymlinkError({ path: assets });
  for (const entry of yield* fs.readDirectoryEntries(actual)) {
    // Directory entries report symlinks as their own type, so `utimes` only touches regular files.
    if (entry.type === "File") {
      yield* fs.utimes(path.join(actual, entry.name), assetModifiedTime, assetModifiedTime);
    }
  }
});

const afterPackEffect = Effect.fn("macosAfterPack")(function* (context: AfterPackContext) {
  yield* pinUnpackedAssetTimes(context);
  yield* Effect.tryPromise({
    try: () => prepareServerCompileCache(context),
    catch: (cause) => new ServerCompileCacheError({ cause }),
  });
  // Last, because the compile cache step runs the packed app, and this voids its signature.
  yield* giveExecutablesOwnUuids(context);
});

export default function afterPack(context: AfterPackContext): Promise<void> {
  return afterPackEffect(context).pipe(Effect.provide(NodeServices.layer), Effect.runPromise);
}
