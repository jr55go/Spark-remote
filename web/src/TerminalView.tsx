import { FormEvent, KeyboardEvent, PointerEvent, useEffect, useRef, useState } from "react";
import { formatBytes } from "./attachments";
import { FileCreatedCard } from "./FileCreatedCard";
import type { ConnectionMode, WorkspaceFile } from "./types";

export function TerminalView({
  mode,
  cwd,
  running,
  output,
  files,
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
  files: WorkspaceFile[];
  createdFiles: WorkspaceFile[];
  onRun: (command: string) => Promise<void>;
  onStop: () => void;
  onClear: () => void;
  onCopy: (value: string) => void;
  onPreview: (filePath: string) => void;
  onDownload: (filePath: string) => void;
}) {
  const [draft, setDraft] = useState("");
  const [history, setHistory] = useState<string[]>([]);
  const [historyIndex, setHistoryIndex] = useState(-1);
  const inputRef = useRef<HTMLInputElement | null>(null);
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
    setHistory((current) => [command, ...current.filter((item) => item !== command)].slice(0, 40));
    setHistoryIndex(-1);
    setDraft("");
    await onRun(command);
    inputRef.current?.focus();
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowUp") {
      event.preventDefault();
      const next = Math.min(history.length - 1, historyIndex + 1);
      if (next >= 0 && history[next]) {
        setHistoryIndex(next);
        setDraft(history[next] ?? "");
      }
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      const next = historyIndex - 1;
      setHistoryIndex(next);
      setDraft(next >= 0 ? history[next] ?? "" : "");
    }
  }

  return (
    <section className="terminal-view" onPointerDown={focusInput}>
      {mode === "demo" ? (
        <div className="banner">
          Demo Terminal is local. Connect a live bridge to run real commands on the Spark without calling the agent.
        </div>
      ) : (
        <div className="banner">Commands run directly on the Spark. The AI agent is not used.</div>
      )}
      <div className="terminal-toolbar">
        <div className="terminal-cwd" title={cwd}>
          {cwd || "No working directory"}
        </div>
        <button type="button" className="ghost" onClick={() => onCopy(output)} disabled={!output}>
          Copy
        </button>
        <button type="button" className="ghost" onClick={onClear} disabled={!output || running}>
          Clear
        </button>
      </div>
      <pre className="terminal-output" ref={outputRef} aria-live="polite">
        {output || "Type a command and tap Run. Use cd to move around; the folder stays put between commands."}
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
      {history.length ? (
        <div className="terminal-history" aria-label="Recent commands">
          {history.slice(0, 6).map((item) => (
            <button
              key={item}
              type="button"
              className="chip"
              disabled={running}
              onClick={() => {
                setDraft(item);
                inputRef.current?.focus();
              }}
            >
              {item}
            </button>
          ))}
        </div>
      ) : null}
      <form className="terminal-composer" onSubmit={(event) => void submit(event)}>
        <input
          ref={inputRef}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={onKeyDown}
          onPointerDown={() => inputRef.current?.focus()}
          placeholder={running ? "Command running…" : "Run a command on Spark"}
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          enterKeyHint="send"
          inputMode="text"
          aria-label="Terminal command"
          disabled={running}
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
      <div className="terminal-files">
        <strong>Files in this workspace</strong>
        {files.length ? (
          <div className="files-list">
            {files.slice(0, 12).map((file) => (
              <div key={file.path} className="artifact-card">
                <button type="button" className="file-open-main" onClick={() => onPreview(file.path)}>
                  <span className="attach-ext">{file.name.split(".").at(-1)?.toUpperCase()}</span>
                  <span>
                    <strong>{file.name}</strong>
                    <em>
                      {file.path}
                      {file.size ? ` · ${formatBytes(file.size)}` : ""}
                    </em>
                  </span>
                </button>
                <button type="button" className="ghost" onClick={() => onDownload(file.path)}>
                  Download
                </button>
              </div>
            ))}
          </div>
        ) : (
          <p className="muted">No downloadable files yet. Create one with a command, then download it here.</p>
        )}
      </div>
    </section>
  );
}
