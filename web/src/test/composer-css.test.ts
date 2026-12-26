import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const css = readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../index.css"), "utf8");

describe("composer and standalone keyboard CSS", () => {
  it("keeps the composer textarea selectable and at 16px so iOS can edit it", () => {
    expect(css).toMatch(/\.composer textarea\s*\{[^}]*font-size:\s*16px/s);
    expect(css).toMatch(/\.composer,\s*\.composer textarea\s*\{[^}]*user-select:\s*text/s);
    expect(css).toMatch(/-webkit-touch-callout:\s*default/);
  });

  it("unlocks document scrolling in standalone mode so iOS will present the keyboard", () => {
    expect(css).toMatch(/html\.standalone[\s\S]*overflow-y:\s*auto/);
    expect(css).toMatch(/@media \(display-mode: standalone\)[\s\S]*overflow-y:\s*auto/);
    expect(css).toMatch(/html\.standalone body::after[\s\S]*height:\s*1px/);
  });

  it("does not leave html/body locked in a way that hides the standalone shell contract", () => {
    expect(css).toMatch(/html, body, #root\s*\{[^}]*overflow:\s*hidden/s);
    expect(css).not.toMatch(/user-select:\s*none/);
    expect(css).not.toMatch(/--app-height/);
  });

  it("keeps hidden file inputs from intercepting taps meant for the textarea", () => {
    expect(css).toMatch(/\.sr-file\s*\{[^}]*pointer-events:\s*none/s);
  });
});
