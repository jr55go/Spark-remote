import { FormEvent, useState } from "react";
import type { AutomationActionType, AutomationInfo, AutomationScheduleType, AutomationWrite } from "./types";

const EMPTY_FORM: AutomationWrite = {
  name: "",
  description: "",
  scheduleType: "cron",
  schedule: "0 9 * * 1-5",
  actionType: "prompt",
  action: "",
};

export function AutomationsView({
  automations,
  loading,
  error,
  via,
  onCreate,
  onPause,
  onResume,
  onDelete,
}: {
  automations: AutomationInfo[];
  loading: boolean;
  error: string;
  via?: "rest" | "fallback" | "demo";
  onCreate: (input: AutomationWrite) => Promise<void>;
  onPause: (id: string) => Promise<void>;
  onResume: (id: string) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<AutomationWrite>(EMPTY_FORM);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      await onCreate(form);
      setForm(EMPTY_FORM);
      setOpen(false);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel">
      <div className="panel-head">
        <div>
          <strong>Automations</strong>
          <div className="muted">
            Cron, interval, and one-off jobs
            {via === "fallback" ? " · using /automation session fallback" : ""}
          </div>
        </div>
        <button className="primary" type="button" onClick={() => setOpen(true)}>
          New Automation
        </button>
      </div>
      {error ? <div className="banner warn">{error}</div> : null}
      <div className="card-list">
        {loading ? <div className="empty">Loading automations…</div> : null}
        {!loading && automations.length === 0 ? <div className="empty">No scheduled jobs yet.</div> : null}
        {automations.map((item) => (
          <article key={item.id} className="info-card">
            <header>
              <div>
                <strong>{item.name}</strong>
                {item.description ? <div className="muted">{item.description}</div> : null}
              </div>
              <span className={`badge status-${item.status}`}>{item.status}</span>
            </header>
            <div className="badge-row">
              <span className="badge">{scheduleLabel(item)}</span>
              <span className="badge">{item.action.type === "shell" ? "Shell" : "Prompt"}</span>
              <span className="badge">{lastRunLabel(item)}</span>
            </div>
            <p>{item.action.command || item.action.prompt}</p>
            <div className="composer-row">
              {item.status === "paused" ? (
                <button className="ghost" type="button" onClick={() => void onResume(item.id)}>
                  Resume
                </button>
              ) : (
                <button className="ghost" type="button" onClick={() => void onPause(item.id)} disabled={item.status === "done"}>
                  Pause
                </button>
              )}
              <button className="danger" type="button" onClick={() => void onDelete(item.id)}>
                Delete
              </button>
            </div>
          </article>
        ))}
      </div>

      {open ? (
        <div className="sheet" onClick={() => setOpen(false)}>
          <form className="sheet-card" onClick={(event) => event.stopPropagation()} onSubmit={(event) => void submit(event)}>
            <div className="sheet-head">
              <h2>New Automation</h2>
              <button className="ghost" type="button" onClick={() => setOpen(false)}>
                Close
              </button>
            </div>
            <label className="field">
              Name
              <input
                value={form.name}
                onChange={(event) => setForm({ ...form, name: event.target.value })}
                placeholder="Nightly typecheck"
                required
              />
            </label>
            <label className="field">
              Description
              <input
                value={form.description}
                onChange={(event) => setForm({ ...form, description: event.target.value })}
                placeholder="Optional"
              />
            </label>
            <label className="field">
              Schedule type
              <select
                value={form.scheduleType}
                onChange={(event) =>
                  setForm({
                    ...form,
                    scheduleType: event.target.value as AutomationScheduleType,
                    schedule: defaultSchedule(event.target.value as AutomationScheduleType),
                  })
                }
              >
                <option value="cron">Cron expression</option>
                <option value="interval">Fixed interval</option>
                <option value="once">One-off time</option>
              </select>
            </label>
            <label className="field">
              {form.scheduleType === "cron" ? "Cron" : form.scheduleType === "interval" ? "Interval" : "When"}
              <input
                value={form.schedule}
                onChange={(event) => setForm({ ...form, schedule: event.target.value })}
                placeholder={schedulePlaceholder(form.scheduleType)}
                required
              />
            </label>
            <label className="field">
              Action type
              <select
                value={form.actionType}
                onChange={(event) => setForm({ ...form, actionType: event.target.value as AutomationActionType })}
              >
                <option value="prompt">Prompt</option>
                <option value="shell">Shell command</option>
              </select>
            </label>
            <label className="field">
              {form.actionType === "shell" ? "Command" : "Prompt"}
              <textarea
                value={form.action}
                onChange={(event) => setForm({ ...form, action: event.target.value })}
                placeholder={form.actionType === "shell" ? "npm test" : "Summarize overnight session results"}
                rows={3}
                required
              />
            </label>
            <div className="sheet-actions">
              <button className="primary" type="submit" disabled={busy}>
                Create automation
              </button>
            </div>
          </form>
        </div>
      ) : null}
    </section>
  );
}

function defaultSchedule(type: AutomationScheduleType) {
  if (type === "interval") return "1 hour";
  if (type === "once") return "in 20 minutes";
  return "0 9 * * 1-5";
}

function schedulePlaceholder(type: AutomationScheduleType) {
  if (type === "interval") return "1 hour";
  if (type === "once") return "in 20 minutes or 2026-12-27T09:00";
  return "0 9 * * 1-5";
}

function scheduleLabel(item: AutomationInfo) {
  if (item.trigger.type === "every") return `Every ${item.trigger.every}`;
  if (item.trigger.type === "at") return `Once · ${item.trigger.at}`;
  if (item.trigger.type === "event") return "Event";
  return `Cron ${item.trigger.cron}`;
}

function lastRunLabel(item: AutomationInfo) {
  if (!item.lastRunAt) return "Never run";
  return `Last run ${new Date(item.lastRunAt).toLocaleString()}`;
}
