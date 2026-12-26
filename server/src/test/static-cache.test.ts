import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startBridge, startMockOpenCode } from "./helpers.js";

const closers: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (closers.length) {
    const close = closers.pop();
    if (close) await close();
  }
});

describe("PWA static cache headers", () => {
  it("does not cache index.html, the service worker, or the manifest", async () => {
    const staticDir = fs.mkdtempSync(path.join(os.tmpdir(), "spark-ui-"));
    fs.writeFileSync(path.join(staticDir, "index.html"), "<!doctype html><title>Spark Remote</title>");
    fs.writeFileSync(path.join(staticDir, "sw.js"), "self.addEventListener('fetch', () => undefined);");
    fs.writeFileSync(path.join(staticDir, "manifest.webmanifest"), '{"name":"Spark Remote"}');
    fs.writeFileSync(path.join(staticDir, "app.js"), "console.log('app')");

    const opencode = await startMockOpenCode();
    const bridge = await startBridge(opencode.url, "", { staticDir });
    closers.push(opencode.close, bridge.close);

    const index = await fetch(`${bridge.url}/`);
    const sw = await fetch(`${bridge.url}/sw.js`);
    const manifest = await fetch(`${bridge.url}/manifest.webmanifest`);
    const asset = await fetch(`${bridge.url}/app.js`);

    expect(index.headers.get("cache-control")).toBe("no-cache");
    expect(sw.headers.get("cache-control")).toBe("no-cache");
    expect(manifest.headers.get("cache-control")).toBe("no-cache");
    expect(asset.headers.get("cache-control") ?? "").toMatch(/max-age=3600/);
  });
});
