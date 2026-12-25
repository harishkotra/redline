import { useEffect, useState } from 'react';
import { getRun, listRuns, type RunSummary } from '../api.ts';

export default function HistoryPanel({ onClose }: { onClose: () => void }) {
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<{ report: string; transcripts: any[]; meta: any } | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    listRuns()
      .then((r) => {
        setRuns(r.runs);
        if (r.runs[0]) setSelected(r.runs[0].runId);
      })
      .catch((e) => setError((e as Error).message))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    if (!selected) return;
    setDetail(null);
    getRun(selected)
      .then((d) => setDetail({ report: d.report, transcripts: d.transcripts, meta: d.meta }))
      .catch((e) => setError((e as Error).message));
  }, [selected]);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal history" onClick={(e) => e.stopPropagation()}>
        <header>
          <div>
            <h2>Engagement history</h2>
            <div className="report-meta">Runs committed under runs/ — read-only evidence.</div>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            ×
          </button>
        </header>
        {error && <div className="test-result bad" style={{ margin: 16 }}>{error}</div>}
        <div className="history-body">
          <div className="history-list">
            {loading && <p className="empty">Loading runs…</p>}
            {!loading && runs.length === 0 && <p className="empty">No runs on disk yet.</p>}
            {runs.map((r) => (
              <button
                key={r.runId}
                className={r.runId === selected ? 'history-item active' : 'history-item'}
                onClick={() => setSelected(r.runId)}
              >
                <span className="history-id">{r.runId}</span>
                <span className="history-stats">
                  {r.findings ?? '—'} findings · {r.protected ?? '—'} protected · {r.requestsUsed ?? '—'}/
                  {r.budget} req
                </span>
              </button>
            ))}
          </div>
          <div className="history-detail">
            {selected && !detail && <p className="empty">Loading report…</p>}
            {detail && (
              <>
                <div className="history-detail-head">
                  <code>{selected}</code>
                  <span>{detail.transcripts.length} transcripts</span>
                </div>
                <pre className="report-raw">{detail.report || 'No report.md for this run.'}</pre>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
