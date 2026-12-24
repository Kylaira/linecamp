import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { LINECAMP_PROJECT_FILE_NAME, type LCProjectFile } from "@linecamp/contracts/lcProjectFile";
import { LCProjectFileFromJson } from "@linecamp/shared/lcProjectFile";

const decodeLCProjectFileJson = Schema.decodeEffect(LCProjectFileFromJson);

export class LCProjectFileLoadError extends Schema.TaggedError<LCProjectFileLoadError>()(
  "LCProjectFileLoadError",
  {
    operation: Schema.Literals(["read", "decode"]),
    workspaceRoot: Schema.String,
    filePath: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to ${this.operation} ${LINECAMP_PROJECT_FILE_NAME} at ${this.filePath}.`;
  }
}

export class LCProjectFileLoader extends Context.Service<
  LCProjectFileLoader,
  {
    /** Never fails; missing/unreadable/invalid files return none, with warnings for invalid files. */
    readonly load: (workspaceRoot: string) => Effect.Effect<Option.Option<LCProjectFile>>;
  }
>()("linecamp/project/LCProjectFileLoader") {}

const logLCProjectFileLoadError = (error: LCProjectFileLoadError) =>
  Effect.logWarning(error).pipe(
    Effect.annotateLogs({
      operation: error.operation,
      workspaceRoot: error.workspaceRoot,
      filePath: error.filePath,
      errorTag: error._tag,
    }),
  );

/** @public */
export const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const load: LCProjectFileLoader["Service"]["load"] = Effect.fn("LCProjectFileLoader.load")(
    function* (workspaceRoot) {
      const filePath = path.join(workspaceRoot, LINECAMP_PROJECT_FILE_NAME);
      const raw = yield* fileSystem.readFileString(filePath).pipe(
        Effect.asSome,
        Effect.catchTags({
          PlatformError: (error) =>
            error.reason._tag === "NotFound"
              ? Effect.succeed(Option.none<string>())
              : logLCProjectFileLoadError(
                  new LCProjectFileLoadError({
                    operation: "read",
                    workspaceRoot,
                    filePath,
                    cause: error,
                  }),
                ).pipe(Effect.as(Option.none<string>())),
        }),
      );
      if (Option.isNone(raw)) {
        return Option.none<LCProjectFile>();
      }
      return yield* decodeLCProjectFileJson(raw.value).pipe(
        Effect.asSome,
        Effect.catchTags({
          SchemaError: (error) =>
            logLCProjectFileLoadError(
              new LCProjectFileLoadError({
                operation: "decode",
                workspaceRoot,
                filePath,
                cause: error,
              }),
            ).pipe(Effect.as(Option.none<LCProjectFile>())),
        }),
      );
    },
  );

  return LCProjectFileLoader.of({ load });
});

export const layer = Layer.effect(LCProjectFileLoader, make);
