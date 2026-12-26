import { describe, expect, it } from "vitest";
import { applyStandaloneClass, isStandaloneDisplay } from "../standalone";

describe("standalone PWA detection", () => {
  it("treats iOS navigator.standalone as a Home Screen web app", () => {
    expect(isStandaloneDisplay({ standalone: true } as Navigator & { standalone?: boolean }, undefined)).toBe(true);
  });

  it("treats display-mode: standalone as installed", () => {
    const mediaWindow = {
      matchMedia: (query: string) => ({ matches: query === "(display-mode: standalone)" }),
    } as unknown as Window;
    expect(isStandaloneDisplay({} as Navigator, mediaWindow)).toBe(true);
  });

  it("leaves a normal Safari tab unmarked", () => {
    const mediaWindow = {
      matchMedia: () => ({ matches: false }),
    } as unknown as Window;
    expect(isStandaloneDisplay({ standalone: false } as Navigator & { standalone?: boolean }, mediaWindow)).toBe(false);
  });

  it("toggles the standalone class used by the iOS keyboard CSS", () => {
    const doc = document.implementation.createHTMLDocument("spark");
    applyStandaloneClass(doc, { standalone: true } as Navigator & { standalone?: boolean }, undefined);
    expect(doc.documentElement.classList.contains("standalone")).toBe(true);
    applyStandaloneClass(
      doc,
      { standalone: false } as Navigator & { standalone?: boolean },
      { matchMedia: () => ({ matches: false }) } as unknown as Window,
    );
    expect(doc.documentElement.classList.contains("standalone")).toBe(false);
  });
});
