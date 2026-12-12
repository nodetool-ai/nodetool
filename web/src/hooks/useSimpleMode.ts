import { useSettingsStore } from "../stores/SettingsStore";

/**
 * Simple mode: a media Home with one prompt bar, four nouns on the rail and
 * Use/Edit on tools. Picked under Settings > General > Appearance, and left
 * from the "Full workspace" button on Home. Everything it hides stays under
 * More on the rail and under + New.
 */
export const useSimpleMode = (): boolean =>
  useSettingsStore((state) => state.settings.simpleMode);

/** Simple mode outside React, for code that runs on demand. */
export const isSimpleMode = (): boolean =>
  useSettingsStore.getState().settings.simpleMode;

export const setSimpleMode = (simpleMode: boolean): void => {
  useSettingsStore.getState().updateSettings({ simpleMode });
};
