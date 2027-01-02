import { FormEvent, PointerEvent, useEffect, useRef, useState } from "react";
import { FileCreatedCard } from "./FileCreatedCard";
import { formatElapsed } from "./preview";
import type { ConnectionMode, WorkspaceFile } from "./types";

export function ManualView({
  mode,
  cwd,
  running,
  output,
  elapsedMs,
  createdFiles,
  onRun,
  onStop,
  onClear,
  onCopy,
  onPreview,
  onDownload,
}: {
  mode: ConnectionMode;
  cwd: string;
  running: boolean;
  output: string;
  elapsedMs: number;
  createdFiles: WorkspaceFile[];
  onRun: (command: string) => Promise<void>;
  onStop: () => void;
  onClear: () => void;
  onCopy: (value: string) => void;
  onPreview: (filePath: string) => void;
  onDownload: (filePath: string) => void;
}) {
  const [draft, setDraft] = useState("");
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const outputRef = useRef<HTMLPreElement | null>(null);

  useEffect(() => {
    if (outputRef.current) outputRef.current.scrollTop = outputRef.current.scrollHeight;
  }, [output, running]);

  function focusInput(event?: PointerEvent<HTMLElement>) {
    if (event && (event.target as HTMLElement).closest("button, a")) return;
    inputRef.current?.focus();
  }

  async function submit(event?: FormEvent) {
    event?.preventDefault();
    const command = draft.trim();
    if (!command || running) return;
    await onRun(command);
    inputRef.current?.focus();
  }

  return (
    <section className="terminal-view manual-view" onPointerDown={focusInput}>
      {mode === "demo" ? (
        <div className="banner">
          Demo Manual runs locally. Connect a live bridge to paste a command or script and run it on the Spark without the AI agent.
        </div>
      ) : (
        <div className="banner">Paste a command or whole script. It runs directly on the Spark. The AI agent is not used.</div>
      )}
      <div className="terminal-toolbar">
        <div className="terminal-cwd" title={cwd}>
          {cwd || "No working directory"}
        </div>
        <span className="muted">{formatElapsed(elapsedMs)}</span>

        <button type="button" className="ghost" onClick={() => onCopy(output)} disabled={!output}>
          Copy output
        </button>
        <button type="button" className="ghost" onClick={onClear} disabled={!output || running}>
          Clear
        </button>
      </div>
      <form className="manual-composer" onSubmit={(event) => void submit(event)}>
        <textarea
          ref={inputRef}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onPointerDown={() => inputRef.current?.focus()}
          placeholder={running ? "Running…" : "Paste a command or multi-line script"}
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          aria-label="Manual command or script"
          disabled={running}
          rows={8}
        />
        {running ? (
          <button type="button" className="danger" onClick={onStop}>
            Stop
          </button>
        ) : (
          <button className="primary" type="submit" disabled={!draft.trim()}>
            Run
          </button>
        )}
      </form>
      <pre className="terminal-output" ref={outputRef} aria-live="polite">
        {output || "Output appears here: stdout, stderr, exit code, and elapsed time."}
      </pre>
      {createdFiles.length ? (
        <div className="created-files" aria-label="Files created">
          {createdFiles.map((file) => (
            <FileCreatedCard
              key={file.path}
              name={file.name}
              path={file.path}
              size={file.size}
              onPreview={onPreview}
              onDownload={onDownload}
            />
          ))}
        </div>
      ) : null}
    </section>
  );
}
