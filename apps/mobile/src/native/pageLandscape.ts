import { useFocusEffect } from "@react-navigation/native";
import { requireOptionalNativeModule } from "expo";
import { useCallback } from "react";
import { Platform } from "react-native";

interface NativePageLandscape {
  readonly setPageAllowsLandscape?: (allowed: boolean) => Promise<void>;
}

function setPageAllowsLandscape(allowed: boolean): void {
  if (Platform.OS !== "ios") return;
  void requireOptionalNativeModule<NativePageLandscape>(
    "LCNativeControls",
  )?.setPageAllowsLandscape?.(allowed);
}

/**
 * Lets an iPhone turn on its side while this page has focus. Phones are upright everywhere else,
 * and iPads and folding phones turn anyway.
 */
export function useLandscapeWhileFocused(): void {
  useFocusEffect(
    useCallback(() => {
      setPageAllowsLandscape(true);
      return () => setPageAllowsLandscape(false);
    }, []),
  );
}
