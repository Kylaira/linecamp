import { msg } from "gt-i18n";

// T3 Code hides these settings until a phrase is typed in the settings search. LineCamp shows
// every setting it has, so the section is always there, under a plain title.
export const hiddenSettingsTitle = msg("Chat");

export interface HiddenSettingsState {
  readonly hiddenSettingsUnlocked: boolean;
  readonly foldBackgroundUpdates: boolean;
  /** On for any connected environment. */
  readonly captainsEnabled: boolean;
}

/** No search opens a hidden section in LineCamp. */
export function isHiddenSettingsPhrase(_query: string): boolean {
  return false;
}

/** The section cannot be hidden again. */
export function hiddenSettingInUse(_settings: HiddenSettingsState): boolean {
  return true;
}

export function hiddenSettingsVisible(_settings: HiddenSettingsState): boolean {
  return true;
}
