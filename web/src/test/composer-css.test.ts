import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const css = readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../index.css"), "utf8");

describe("composer keyboard CSS", () => {
  it("keeps the composer textarea selectable and at 16px so iOS can edit it", () => {
    expect(css).toMatch(/\.composer textarea\s*\{[^}]*font-size:\s*16px/s);
    expect(css).toMatch(/\.composer,\s*\.composer textarea\s*\{[^}]*user-select:\s*text/s);
    expect(css).toMatch(/-webkit-touch-callout:\s*default/);
  });

  it("keeps the working overflow-hidden app shell from the last known-good PWA build", () => {
    expect(css).toMatch(/html, body, #root\s*\{[^}]*overflow:\s*hidden/s);
    expect(css).not.toMatch(/html\.standalone/);
    expect(css).not.toMatch(/user-select:\s*none/);
    expect(css).not.toMatch(/--app-height/);
  });

  it("parks file inputs behind the UI so iOS cannot hit-test them over the textarea", () => {
    expect(css).toMatch(/\.sr-file\s*\{[^}]*z-index:\s*-1/s);
    expect(css).not.toMatch(/\.sr-file\s*\{[^}]*pointer-events:\s*none/s);
  });

  it("keeps the terminal command field at 16px so iOS does not zoom", () => {
    expect(css).toMatch(/\.terminal-composer input\s*\{[^}]*font-size:\s*16px/s);
  });

  it("keeps the manual paste box at 16px so iOS does not zoom", () => {
    expect(css).toMatch(/\.manual-composer textarea\s*\{[^}]*font-size:\s*16px/s);
  });

  it("keeps five primary tabs readable on a phone-width tab bar", () => {
    expect(css).toMatch(/\.tabbar\s*\{[^}]*repeat\(5,/s);
    expect(css).toMatch(/\.tabbar button\s*\{[^}]*font-size:\s*11px/s);
  });
});
