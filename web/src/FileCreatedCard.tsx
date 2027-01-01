import { formatBytes } from "./attachments";

export function FileCreatedCard({
  name,
  path,
  size,
  onPreview,
  onDownload,
}: {
  name: string;
  path: string;
  size?: number;
  onPreview: (filePath: string) => void;
  onDownload: (filePath: string) => void;
}) {
  return (
    <div className="file-created-card">
      <button type="button" className="file-created-main" onClick={() => onPreview(path)}>
        <span className="file-created-label">File created</span>
        <strong>{name}</strong>
        <em>
          {size ? `${formatBytes(size)} · ` : ""}
          {path}
        </em>
      </button>
      <button type="button" className="ghost" onClick={() => onDownload(path)}>
        Download
      </button>
    </div>
  );
}
