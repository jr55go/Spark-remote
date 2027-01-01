import { afterEach, describe, expect, it, vi } from "vitest";
import { downloadBlob, downloadFromUrl } from "../download";

describe("device download", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("uses the iOS share sheet when canShare supports files", async () => {
    vi.stubGlobal("navigator", {
      ...navigator,
      userAgent: "iPhone",
      canShare: vi.fn(() => true),
      share: vi.fn(async () => undefined),
    });
    const result = await downloadBlob(new Blob(["hello"], { type: "text/plain" }), "notes.txt");
    expect(navigator.share).toHaveBeenCalled();
    expect(result.outcome).toBe("shared");
    expect(result.message).toMatch(/Save to Files/);
  });

  it("falls back to an object-URL download on desktop", async () => {
    const click = vi.fn();
    const create = vi.spyOn(document, "createElement").mockImplementation((tag: string) => {
      const element = document.createElementNS("http://www.w3.org/1999/xhtml", tag) as HTMLAnchorElement;
      if (tag === "a") element.click = click;
      return element;
    });
    vi.stubGlobal("navigator", {
      ...navigator,
      userAgent: "Mozilla/5.0",
      canShare: undefined,
      share: undefined,
    });
    const result = await downloadBlob(new Blob(["hello"], { type: "text/plain" }), "notes.txt");
    expect(click).toHaveBeenCalled();
    expect(result.outcome).toBe("downloaded");
    create.mockRestore();
  });

  it("fetches with auth and credentials before saving", async () => {
    const fetchMock = vi.fn(async () => new Response("hello", { status: 200, headers: { "content-type": "text/plain" } }));
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("navigator", {
      ...navigator,
      userAgent: "Mozilla/5.0",
    });
    await downloadFromUrl("http://spark.local/api/files?path=/tmp/opencode/notes.txt&download=1", "notes.txt", "secret");
    expect(fetchMock).toHaveBeenCalledWith(
      "http://spark.local/api/files?path=/tmp/opencode/notes.txt&download=1",
      expect.objectContaining({
        credentials: "include",
        headers: expect.objectContaining({ authorization: "Bearer secret" }),
      }),
    );
  });
});
