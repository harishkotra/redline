import { useState } from 'react';
import type { Finding, ProtectedRoute, RunSnapshot, Transcript } from '../types.ts';

export default function ReportPane({
  snapshot,
  transcripts,
  onClose,
  onExport,
}: {
  snapshot: RunSnapshot;
  transcripts: Map<string, Transcript>;
  onClose: () => void;
  onExport: () => Promise<string>;
}) {
  const [exported, setExported] = useState('');
  const [exporting, setExporting] = useState(false);

  const exportIt = async () => {
    setExporting(true);
    try {
      const path = await onExport();
      setExported(path);
    } catch (err) {
      setExported((err as Error).message);
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal report" onClick={(e) => e.stopPropagation()}>
        <header>
          <div>
            <h2>Engagement report</h2>
            <div className="report-meta">
              <span>{snapshot.runId}</span>
              <span>{(snapshot.wallClockMs / 1000).toFixed(1)}s wall clock</span>
              <span>
                {snapshot.requestsUsed}/{snapshot.budget} requests
              </span>
            </div>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            ×
          </button>
        </header>

        <div className="report-body">
          <div className="report-counts">
            <div>
              <b>{snapshot.findings.length}</b>
              <span>findings</span>
            </div>
            <div>
              <b>{snapshot.protectedRoutes.length}</b>
              <span>protected</span>
            </div>
            <div>
              <b>{snapshot.hypotheses.length}</b>
              <span>hypotheses</span>
            </div>
            <div>
              <b>{snapshot.routes.length}</b>
              <span>routes</span>
            </div>
          </div>

          <h3>Findings</h3>
          {snapshot.findings.length === 0 && <p className="empty">No finding survived verification.</p>}
          {snapshot.findings.map((f: Finding) => {
            const t = transcripts.get(f.transcriptId);
            return (
              <article key={f.id} className="report-finding">
                <div className="report-finding-head">
                  <span className={`sev-chip ${f.severity}`}>{f.severity}</span>
                  <strong>{f.title}</strong>
                </div>
                <div className="report-grid">
                  <span>route</span>
                  <code>{f.route}</code>
                  <span>transcript</span>
                  <code>{f.transcriptId}</code>
                  {t && (
                    <>
                      <span>request</span>
                      <code>{t.requestLine}</code>
                      <span>status</span>
                      <code>
                        {t.status} · {t.ms}ms
                      </code>
                    </>
                  )}
                </div>
                {t && <pre className="body-preview">{t.responseBody.slice(0, 300)}</pre>}
                <p className="why">{f.why}</p>
                <code className="repro">{f.repro}</code>
              </article>
            );
          })}

          <h3>Protected</h3>
          {snapshot.protectedRoutes.length === 0 && <p className="empty">None.</p>}
          {snapshot.protectedRoutes.map((p: ProtectedRoute) => {
            const t = transcripts.get(p.transcriptId);
            return (
              <article key={p.id} className="report-protected">
                <div className="report-finding-head">
                  <span className="sev-chip protected">protected</span>
                  <code>{p.route}</code>
                </div>
                <p className="why">{p.reason}</p>
                <div className="report-grid">
                  <span>request</span>
                  <code>{t?.requestLine ?? p.route}</code>
                  <span>status</span>
                  <code>{p.status}</code>
                </div>
              </article>
            );
          })}
        </div>

        <footer>
          {exported && <span className="exported">{exported}</span>}
          <button className="primary-btn" onClick={exportIt} disabled={exporting}>
            {exporting ? 'Writing…' : 'Export report.md'}
          </button>
        </footer>
      </div>
    </div>
  );
}
