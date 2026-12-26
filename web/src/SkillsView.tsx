import { FormEvent, useState } from "react";
import type { SkillInfo } from "./types";

export function SkillsView({
  skills,
  catalogs,
  loading,
  error,
  onInsert,
  onAddCatalog,
  onRemoveCatalog,
  onInstallPack,
}: {
  skills: SkillInfo[];
  catalogs: string[];
  loading: boolean;
  error: string;
  onInsert: (skill: SkillInfo) => void;
  onAddCatalog: (url: string) => Promise<void>;
  onRemoveCatalog: (url: string) => Promise<void>;
  onInstallPack: (overwrite?: boolean) => Promise<void>;
}) {
  const [url, setUrl] = useState("https://opencodeskills.dev/catalog/");
  const [busy, setBusy] = useState(false);
  const [packBusy, setPackBusy] = useState(false);
  const [packNote, setPackNote] = useState("");

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!url.trim()) return;
    setBusy(true);
    try {
      await onAddCatalog(url.trim());
      setUrl("");
    } finally {
      setBusy(false);
    }
  }

  async function installPack(overwrite: boolean) {
    setPackBusy(true);
    setPackNote("");
    try {
      await onInstallPack(overwrite);
      setPackNote(overwrite ? "Starter skills refreshed." : "Starter skills installed.");
    } catch (err) {
      setPackNote(err instanceof Error ? err.message : "Could not install starter skills.");
    } finally {
      setPackBusy(false);
    }
  }

  return (
    <section className="panel">
      <div className="panel-head">
        <div>
          <strong>Skills</strong>
          <div className="muted">Installed Agent Skills and published catalogs</div>
        </div>
      </div>
      {error ? <div className="banner warn">{error}</div> : null}
      <div className="catalog-form">
        <div className="muted">
          Spark Remote ships a starter pack: web search, browser automation, media generation, model manager, skill
          builder, safe self-improve, and DGX diagnostics.
        </div>
        <div className="chip-row">
          <button className="primary" type="button" disabled={packBusy} onClick={() => void installPack(false)}>
            Install / refresh starter skills
          </button>
          <button className="ghost" type="button" disabled={packBusy} onClick={() => void installPack(true)}>
            Overwrite starter skills
          </button>
        </div>
        {packNote ? <div className="muted">{packNote}</div> : null}
      </div>
      <form className="catalog-form" onSubmit={(event) => void submit(event)}>
        <label className="field">
          Remote catalog URL
          <input
            value={url}
            onChange={(event) => setUrl(event.target.value)}
            placeholder="https://opencodeskills.dev/catalog/"
            aria-label="Remote catalog URL"
          />
        </label>
        <button className="primary" type="submit" disabled={busy || !url.trim()}>
          Add catalog
        </button>
      </form>
      <div className="chip-row">
        {catalogs.length === 0 ? <span className="muted">No remote catalogs yet.</span> : null}
        {catalogs.map((catalog) => (
          <span key={catalog} className="catalog-chip">
            <span>{catalog}</span>
            <button className="ghost" type="button" onClick={() => void onRemoveCatalog(catalog)}>
              Remove
            </button>
          </span>
        ))}
      </div>
      <div className="card-list">
        {loading ? <div className="empty">Loading skills…</div> : null}
        {!loading && skills.length === 0 ? <div className="empty">No skills found in the usual OpenCode folders.</div> : null}
        {skills.map((skill) => (
          <article key={`${skill.source}:${skill.id}`} className="info-card">
            <header>
              <div>
                <strong>{skill.name}</strong>
                <div className="muted">@{skill.id}</div>
              </div>
              <span className={`badge source-${skill.source}`}>{sourceLabel(skill.source)}</span>
            </header>
            <p>{skill.description || "No description provided."}</p>
            <button className="primary" type="button" onClick={() => onInsert(skill)}>
              Insert @{skill.id}
            </button>
          </article>
        ))}
      </div>
    </section>
  );
}

function sourceLabel(source: SkillInfo["source"]) {
  if (source === "project") return "Project";
  if (source === "catalog") return "Remote catalog";
  return "Global";
}
