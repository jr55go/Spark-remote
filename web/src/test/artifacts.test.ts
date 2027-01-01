import { describe, expect, it } from "vitest";
import { collectMessageArtifacts, extractArtifactPaths } from "../attachments";

describe("created file discovery", () => {
  it("finds absolute artifacts in assistant text", () => {
    expect(extractArtifactPaths("Saved the report to /tmp/opencode/report.pdf")).toEqual(["/tmp/opencode/report.pdf"]);
  });

  it("finds relative workspace files and tool output paths", () => {
    const paths = collectMessageArtifacts(
      {
        text: "Wrote outputs/summary.csv",
        parts: [
          {
            text: "",
            tool: { summary: "wrote file", detail: "created /home/spark/src/spark-remote/notes.md" },
          },
        ],
      },
      "/home/spark/src/spark-remote",
    );
    expect(paths).toEqual(
      expect.arrayContaining([
        "/home/spark/src/spark-remote/outputs/summary.csv",
        "/home/spark/src/spark-remote/notes.md",
      ]),
    );
  });
});
