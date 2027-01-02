import { describe, expect, it } from "vitest";
import { previewKindFor, truncatePreviewText } from "../preview";

describe("file preview helpers", () => {
  it("classifies text, image, pdf, and binary files", () => {
    expect(previewKindFor("notes.md")).toBe("text");
    expect(previewKindFor("data.csv")).toBe("text");
    expect(previewKindFor("app.py")).toBe("text");
    expect(previewKindFor("photo.png")).toBe("image");
    expect(previewKindFor("report.pdf")).toBe("pdf");
    expect(previewKindFor("archive.zip")).toBe("binary");
  });

  it("truncates large text previews", () => {
    const result = truncatePreviewText("abcdef", 3);
    expect(result.truncated).toBe(true);
    expect(result.text.length).toBeGreaterThan(0);
  });
});
