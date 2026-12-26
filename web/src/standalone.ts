type StandaloneNavigator = Navigator & { standalone?: boolean };

export function isStandaloneDisplay(
  nav: StandaloneNavigator = navigator,
  mediaWindow: Pick<Window, "matchMedia"> | undefined = typeof window === "undefined" ? undefined : window,
): boolean {
  if (nav.standalone) return true;
  try {
    return Boolean(mediaWindow?.matchMedia?.("(display-mode: standalone)")?.matches);
  } catch {
    return false;
  }
}

export function applyStandaloneClass(
  doc: Document = document,
  nav: StandaloneNavigator = navigator,
  mediaWindow: Pick<Window, "matchMedia"> | undefined = typeof window === "undefined" ? undefined : window,
): boolean {
  const standalone = isStandaloneDisplay(nav, mediaWindow);
  doc.documentElement.classList.toggle("standalone", standalone);
  return standalone;
}
