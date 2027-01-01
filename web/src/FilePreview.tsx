export interface FilePreviewState {
  name: string;
  path: string;
  size?: number;
  kind: "text" | "image" | "pdf" | "binary";
  text?: string;
  truncated?: boolean;
  src?: string;
  loading?: boolean;
  error?: string;
}

export function FilePreview({
  preview,
  onClose,
  onDownload,
}: {
  preview: FilePreviewState;
  onClose: () => void;
  onDownload: (filePath: string) => void;
}) {
  return (
    <div className="sheet preview-sheet" onClick={onClose}>
      <div className="sheet-card preview-card" onClick={(event) => event.stopPropagation()}>
        <div className="sheet-head">
          <h2>{preview.name}</h2>
          <button className="ghost" onClick={onClose}>
            Close
          </button>
        </div>
        <p className="muted">{preview.path}</p>
        {preview.loading ? <p className="muted">Loading preview…</p> : null}
        {preview.error ? <p className="banner warn">{preview.error}</p> : null}
        {!preview.loading && preview.kind === "text" ? (
          <>
            <pre className="file-preview-text">{preview.text || "(empty file)"}</pre>
            {preview.truncated ? <p className="muted">Preview truncated. Download the file to read the rest.</p> : null}
          </>
        ) : null}
        {!preview.loading && preview.kind === "image" && preview.src ? (
          <img className="file-preview-image" src={preview.src} alt={preview.name} />
        ) : null}
        {!preview.loading && preview.kind === "pdf" && preview.src ? (
          <iframe className="file-preview-pdf" title={preview.name} src={preview.src} />
        ) : null}
        {!preview.loading && preview.kind === "binary" ? (
          <p className="muted">No preview is available for this file type. Download it to open it on this device.</p>
        ) : null}
        <button type="button" className="primary" onClick={() => onDownload(preview.path)}>
          Download
        </button>
      </div>
    </div>
  );
}
