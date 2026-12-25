import type { Finding, Transcript } from '../types.ts';

export interface ReplayResult {
  recorded: Transcript;
  live: {
    status: number;
    headers: Record<string, string>;
    body: string;
    bodyPreview: string;
    ms: number;
    replayedAt: string;
  };
}

export default function ReplayPanel({
  finding,
  result,
  loading,
  error,
  onClose,
  onAgain,
}: {
  finding: Finding;
  result: ReplayResult | null;
  loading: boolean;
  error: string;
  onClose: () => void;
  onAgain: () => void;
}) {
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal replay" onClick={(e) => e.stopPropagation()}>
        <header>
          <div>
            <h2>Replay · {finding.title}</h2>
            <div className="report-meta">
              <span>{finding.route}</span>
              <span>{finding.transcriptId}</span>
            </div>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            ×
          </button>
        </header>

        {loading && <div className="replay-loading">Re-sending the exact request to 127.0.0.1:4010…</div>}
        {error && <div className="test-result bad">{error}</div>}

        {result && (
          <div className="replay-columns">
            <div>
              <h3>Recorded</h3>
              <div className="reqline">
                <span className={`status s${Math.floor(result.recorded.status / 100)}`}>{result.recorded.status}</span>
                {result.recorded.requestLine}
              </div>
              <pre className="body-preview tall">{result.recorded.responseBody.slice(0, 1200)}</pre>
            </div>
            <div>
              <h3>
                Live · {new Date(result.live.replayedAt).toLocaleTimeString()} · {result.live.ms}ms
              </h3>
              <div className="reqline">
                <span className={`status s${Math.floor(result.live.status / 100)}`}>{result.live.status}</span>
                {result.recorded.requestLine}
              </div>
              <pre className="body-preview tall">{result.live.body.slice(0, 1200)}</pre>
            </div>
          </div>
        )}

        <footer>
          <span className="hint">Same request, sent now. Nothing here is a canned capture.</span>
          <button className="primary-btn" onClick={onAgain} disabled={loading}>
            {loading ? 'Sending…' : 'Send again'}
          </button>
        </footer>
      </div>
    </div>
  );
}
