import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

/** Retains the preload migration interface without importing upstream profiles. */
export class DesktopLegacyLocalStorage extends Context.Service<
  DesktopLegacyLocalStorage,
  {
    readonly load: (userDataPath: string) => Effect.Effect<void>;
    readonly take: Effect.Effect<Option.Option<Readonly<Record<string, string>>>>;
    readonly complete: Effect.Effect<void>;
  }
>()("@linecamp/desktop/app/DesktopLegacyLocalStorage") {}

// LineCamp starts with its own profile. Never import another application's credentials or drafts.
export const layer = Layer.succeed(DesktopLegacyLocalStorage, {
  load: Effect.fn("DesktopLegacyLocalStorage.load")(() => Effect.void),
  take: Effect.succeedNone,
  complete: Effect.void,
});
