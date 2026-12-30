import { requireNativeView, requireOptionalNativeModule } from "expo";
import type { ViewProps } from "react-native";

function resolveTitleMenuTapArea() {
  try {
    const module = requireOptionalNativeModule<{
      readonly ViewPrototypes?: { readonly LCNativeControls_TitleMenuTapArea?: unknown };
    }>("LCNativeControls");
    if (!module?.ViewPrototypes?.LCNativeControls_TitleMenuTapArea) return null;
    return requireNativeView<ViewProps>("LCNativeControls", "TitleMenuTapArea");
  } catch {
    return null;
  }
}
const NativeTitleMenuTapArea = resolveTitleMenuTapArea();

/** Lets the whole title block of this screen's navigation bar open its title menu. */
export function TitleMenuTapArea() {
  return NativeTitleMenuTapArea ? (
    <NativeTitleMenuTapArea pointerEvents="none" style={{ position: "absolute" }} />
  ) : null;
}
