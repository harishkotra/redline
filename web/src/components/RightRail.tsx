import { COLORS, type Finding, type Hypothesis, type ProtectedRoute, type Transcript } from '../types.ts';

const sevColor = (s: string) =>
  s === 'critical' || s === 'high' ? COLORS.confirmed : s === 'medium' ? COLORS.suspected : COLORS.protected;

const STATUS_COLOR: Record<string, string> = {
  testing: COLORS.suspected,
  pending: COLORS.suspected,
  verified: COLORS.confirmed,
  refuted: COLORS.discovered,
  protected: COLORS.protected,
  abandoned: COLORS.unknown,
};

export function FindingCard({
  finding,
  transcript,
  onReplay,
}: {
  finding: Finding;
  transcript?: Transcript;
  onReplay: (f: Finding) => void;
}) {
  return (
    <article className="card finding-card" style={{ ['--stripe' as any]: sevColor(finding.severity) }}>
      <header>
        <span className="sev">{finding.severity}</span>
        <span className="txid">{finding.transcriptId}</span>
      </header>
      <h3>{finding.title}</h3>
      <div className="route">{finding.route}</div>
      {transcript && (
        <>
          <div className="reqline">
            <span className={`status s${Math.floor(transcript.status / 100)}`}>{transcript.status}</span>
            {transcript.requestLine}
          </div>
          <pre className="body-preview">{transcript.responseBody.slice(0, 300)}</pre>
        </>
      )}
      <p className="why">{finding.why}</p>
      <button className="ghost-btn" onClick={() => onReplay(finding)}>
        Replay this finding
      </button>
    </article>
  );
}

export function ProtectedCard({ entry, transcript }: { entry: ProtectedRoute; transcript?: Transcript }) {
  return (
    <article className="card protected-card">
      <header>
        <span className="sev">protected</span>
        <span className="txid">{entry.transcriptId}</span>
      </header>
      <div className="route">{entry.route}</div>
      <div className="reqline">
        <span className={`status s${Math.floor(entry.status / 100)}`}>{entry.status}</span>
        {transcript?.requestLine ?? `${entry.status} · refused`}
      </div>
      <p className="why">{entry.reason}</p>
    </article>
  );
}

export function HypothesisCard({ h }: { h: Hypothesis }) {
  const last = h.attempts[h.attempts.length - 1];
  return (
    <article className="card hyp-card" style={{ ['--stripe' as any]: STATUS_COLOR[h.status] ?? COLORS.unknown }}>
      <header>
        <span className="method">{h.method}</span>
        <span className="hyp-status">{h.status}</span>
      </header>
      <div className="route">{h.route}</div>
      <p className="why">{h.reasoning}</p>
      <div className="hyp-meta">
        <span>
          attempts {h.attempts.length}/3
        </span>
        {last && <span className={`status s${Math.floor(last.status / 100)}`}>{last.status}</span>}
      </div>
      {h.note && <div className="hyp-note">{h.note}</div>}
    </article>
  );
}

export default function RightRail({
  findings,
  protectedRoutes,
  hypotheses,
  transcripts,
  onReplay,
}: {
  findings: Finding[];
  protectedRoutes: ProtectedRoute[];
  hypotheses: Hypothesis[];
  transcripts: Map<string, Transcript>;
  onReplay: (f: Finding) => void;
}) {
  const active = hypotheses.filter((h) => h.status === 'testing' || h.status === 'pending');
  const done = hypotheses.filter((h) => h.status !== 'testing' && h.status !== 'pending');
  return (
    <aside className="rail">
      <section>
        <div className="section-head">
          <h2>Findings</h2>
          <span className="count">{findings.length}</span>
        </div>
        {findings.length === 0 && <p className="empty">No verified findings yet. Evidence required.</p>}
        <div className="cards">
          {findings.map((f) => (
            <FindingCard key={f.id} finding={f} transcript={transcripts.get(f.transcriptId)} onReplay={onReplay} />
          ))}
        </div>
      </section>

      <section>
        <div className="section-head">
          <h2>Protected</h2>
          <span className="count green">{protectedRoutes.length}</span>
        </div>
        {protectedRoutes.length === 0 && <p className="empty">Nothing refused yet.</p>}
        <div className="cards">
          {protectedRoutes.map((p) => (
            <ProtectedCard key={p.id} entry={p} transcript={transcripts.get(p.transcriptId)} />
          ))}
        </div>
      </section>

      <section>
        <div className="section-head">
          <h2>Hypotheses</h2>
          <span className="count">{hypotheses.length}</span>
        </div>
        <div className="cards">
          {active.map((h) => (
            <HypothesisCard key={h.id} h={h} />
          ))}
          {done
            .slice()
            .reverse()
            .map((h) => (
              <HypothesisCard key={h.id} h={h} />
            ))}
        </div>
      </section>
    </aside>
  );
}
