import type { SettingsState } from "./types";

const KEY = "spark-remote.settings.v1";

export const defaultSettings: SettingsState = {
  bridgeUrl: "",
  token: "",
  notifications: false,
  forceDemo: false,
};

export function loadSettings(): SettingsState {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { ...defaultSettings };
    return { ...defaultSettings, ...JSON.parse(raw) };
  } catch {
    return { ...defaultSettings };
  }
}

export function saveSettings(settings: SettingsState) {
  localStorage.setItem(KEY, JSON.stringify(settings));
}
