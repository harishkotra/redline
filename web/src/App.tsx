import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import AttackGraph, { type Pulse } from './components/AttackGraph.tsx';
import RightRail from './components/RightRail.tsx';
import SettingsPanel from './components/SettingsPanel.tsx';
import BudgetGauge from './components/BudgetGauge.tsx';
import ReportPane from './components/ReportPane.tsx';
import ReplayPanel, { type ReplayResult } from './components/ReplayPanel.tsx';
import HistoryPanel from './components/HistoryPanel.tsx';
import {
  exportReport,
  getState,
  pauseEngagement,
  replayTranscript,
  startEngagement,
  stopEngagement,
  testConnection,
} from './api.ts';
import {
  DEFAULT_CONFIG,
  type EngagementConfig,
  type EngagementEvent,
  type Finding,
  type Hypothesis,
  type ProtectedRoute,
  type RunSnapshot,
  type Transcript,
} from './types.ts';

const STORAGE_KEY = 'redline.config.v1';

function loadConfig(): EngagementConfig {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_CONFIG };
    return { ...DEFAULT_CONFIG, ...JSON.parse(raw) };
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

function emptySnapshot(): RunSnapshot {
  return {
    runId: '',
    status: 'idle',
    node: 'idle',
    routes: [],
    hypotheses: [],
    findings: [],
    protectedRoutes: [],
    requestsUsed: 0,
    budget: 120,
    events: [],
    summary: '',
    wallClockMs: 0,
  };
}

function collectTranscripts(events: EngagementEvent[], into: Map<string, Transcript>): Map<string, Transcript> {
  const next = new Map(into);
  for (const e of events) {
    if (e.phase === 'transcript' && e.payload?.transcriptId) {
      const p = e.payload;
      next.set(p.transcriptId, {
        transcriptId: p.transcriptId,
        method: p.method,
        path: p.path,
        requestLine: `${p.method} ${p.path} HTTP/1.1`,
        status: p.status,
        responseBody: p.bodyPreview ?? '',
        ms: p.ms ?? 0,
      });
    }
    if (e.phase === 'finding' && e.payload?.finding) {
      const f = e.payload.finding;
      if (!next.has(f.transcriptId) && e.payload.requestLine) {
        next.set(f.transcriptId, {
          transcriptId: f.transcriptId,
          method: '',
          path: f.route,
          requestLine: e.payload.requestLine,
          status: e.payload.status,
          responseBody: e.payload.bodyPreview ?? '',
          ms: 0,
        });
      }
    }
  }
  return next;
}

function applyEvent(snap: RunSnapshot, e: EngagementEvent): RunSnapshot {
  const p = e.payload ?? {};
  const next = { ...snap, node: e.node };
  if (e.phase === 'hypothesis_created' && p.hypothesis) {
    if (!next.hypotheses.some((h: Hypothesis) => h.id === p.hypothesis.id)) {
      next.hypotheses = [...next.hypotheses, p.hypothesis];
    }
  }
  if (e.phase === 'hypothesis_selected' && p.hypothesis) {
    next.hypotheses = next.hypotheses.map((h: Hypothesis) =>
      h.id === p.hypothesis.id ? { ...h, status: 'testing' } : h,
    );
  }
  if (e.phase === 'transcript') {
    next.requestsUsed = Math.max(next.requestsUsed, p.requestsUsed ?? next.requestsUsed);
    next.hypotheses = next.hypotheses.map((h: Hypothesis) => {
      if (h.id !== p.hypothesisId) return h;
      if (h.attempts.some((a) => a.transcriptId === p.transcriptId)) return h;
      return {
        ...h,
        attempts: [
          ...h.attempts,
          {
            method: p.method,
            path: p.path,
            status: p.status,
            transcriptId: p.transcriptId,
            ms: p.ms,
            bodyPreview: p.bodyPreview ?? '',
          },
        ],
      };
    });
  }
  if (e.phase === 'finding' && p.finding) {
    if (!next.findings.some((f: Finding) => f.id === p.finding.id)) {
      next.findings = [...next.findings, p.finding];
    }
    next.hypotheses = next.hypotheses.map((h: Hypothesis) =>
      h.route === p.finding.route ? { ...h, status: 'verified' } : h,
    );
  }
  if (e.phase === 'finding_rejected' && p.route) {
    next.hypotheses = next.hypotheses.map((h: Hypothesis) =>
      h.route === p.route ? { ...h, note: p.message } : h,
    );
  }
  if (e.phase === 'protected' && p.route) {
    if (!next.protectedRoutes.some((x: ProtectedRoute) => x.route === p.route)) {
      next.protectedRoutes = [
        ...next.protectedRoutes,
        {
          id: `prt_${p.transcriptId}`,
          route: p.route,
          reason: p.reason,
          transcriptId: p.transcriptId,
          status: p.status,
          recordedAt: new Date().toISOString(),
        },
      ];
    }
    next.hypotheses = next.hypotheses.map((h: Hypothesis) =>
      h.route === p.route ? { ...h, status: 'protected' } : h,
    );
  }
  if (e.phase === 'request' || e.phase === 'transcript') {
    next.status = next.status === 'recon' ? 'testing' : next.status;
  }
  if (e.phase === 'engagement_complete') {
    next.status = p.status === 'budget_exhausted' ? 'budget_exhausted' : 'complete';
    next.requestsUsed = p.requestsUsed ?? next.requestsUsed;
    next.wallClockMs = p.wallClockMs ?? next.wallClockMs;
    next.summary = p.summary ?? next.summary;
  }
  return next;
}

const STATUS_LABEL: Record<string, string> = {
  idle: 'idle',
  recon: 'recon',
  testing: 'testing',
  complete: 'complete',
  budget_exhausted: 'budget exhausted',
  stopped: 'stopped',
  error: 'error',
};

export default function App() {
  const [config, setConfig] = useState<EngagementConfig>(loadConfig);
  const [snapshot, setSnapshot] = useState<RunSnapshot>(emptySnapshot);
  const [transcripts, setTranscripts] = useState<Map<string, Transcript>>(new Map());
  const [pulse, setPulse] = useState<Pulse | null>(null);
  const [lastEvent, setLastEvent] = useState<string>('');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [replay, setReplay] = useState<{
    finding: Finding | null;
    result: ReplayResult | null;
    loading: boolean;
    error: string;
  }>({ finding: null, result: null, loading: false, error: '' });
  const [banner, setBanner] = useState('');
  const [connected, setConnected] = useState(false);
  const [busy, setBusy] = useState(false);
  const esRef = useRef<EventSource | null>(null);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
  }, [config]);

  useEffect(() => {
    let cancelled = false;
    getState()
      .then((s) => {
        if (cancelled) return;
        setSnapshot(s.state);
        setTranscripts(collectTranscripts(s.state.events ?? [], new Map()));
      })
      .catch(() => {});

    const es = new EventSource('/api/stream');
    esRef.current = es;
    es.onopen = () => setConnected(true);
    es.onerror = () => setConnected(false);
    es.onmessage = (msg) => {
      let data: any;
      try {
        data = JSON.parse(msg.data);
      } catch {
        return;
      }
      if (data.type === 'state') {
        setSnapshot(data.state);
        setTranscripts((prev) => collectTranscripts(data.state.events ?? [], prev));
      } else if (data.type === 'event') {
        const e: EngagementEvent = data.event;
        setSnapshot((s) => applyEvent(s, e));
        setLastEvent(`${e.node}/${e.phase}`);
        if (e.phase === 'request') setPulse({ route: e.payload.route, t: Date.now() });
        if (e.phase === 'transcript') {
          const p = e.payload;
          setTranscripts((prev) => {
            const next = new Map(prev);
            next.set(p.transcriptId, {
              transcriptId: p.transcriptId,
              method: p.method,
              path: p.path,
              requestLine: `${p.method} ${p.path} HTTP/1.1`,
              status: p.status,
              responseBody: p.bodyPreview ?? '',
              ms: p.ms ?? 0,
            });
            return next;
          });
        }
        if (e.phase === 'paused') setSnapshot((sn) => ({ ...sn, paused: true }));
        if (e.phase === 'resumed') setSnapshot((sn) => ({ ...sn, paused: false }));
        if (e.phase === 'stopped') setSnapshot((sn) => ({ ...sn, status: 'stopped', paused: false }));
        if (e.phase === 'finding' && e.payload?.finding) {
          const f = e.payload.finding;
          setTranscripts((prev) => {
            const next = new Map(prev);
            if (!next.has(f.transcriptId) && e.payload.requestLine) {
              next.set(f.transcriptId, {
                transcriptId: f.transcriptId,
                method: '',
                path: f.route,
                requestLine: e.payload.requestLine,
                status: e.payload.status,
                responseBody: e.payload.bodyPreview ?? '',
                ms: 0,
              });
            }
            return next;
          });
        }
      } else if (data.type === 'done') {
        setSnapshot((s) => ({ ...s, ...data.snapshot }));
      } else if (data.type === 'error') {
        setBanner(data.error);
      }
    };

    return () => {
      cancelled = true;
      es.close();
    };
  }, []);

  const begin = useCallback(async () => {
    setBanner('');
    if (!config.apiKey) {
      setSettingsOpen(true);
      setBanner('Add an API key first — the agent runs on a real model.');
      return;
    }
    setBusy(true);
    try {
      setSnapshot({ ...emptySnapshot(), status: 'recon' });
      setTranscripts(new Map());
      setPulse(null);
      setLastEvent('');
      await startEngagement(config);
    } catch (err) {
      setBanner((err as Error).message);
      setSnapshot((s) => ({ ...s, status: 'error' }));
    } finally {
      setBusy(false);
    }
  }, [config]);

  const doReplay = useCallback(async (finding: Finding) => {
    setReplay({ finding, result: null, loading: true, error: '' });
    try {
      const r = await replayTranscript(finding.transcriptId);
      setReplay({ finding, result: r as ReplayResult, loading: false, error: '' });
    } catch (err) {
      setReplay({ finding, result: null, loading: false, error: (err as Error).message });
    }
  }, []);

  const again = useCallback(() => {
    if (replay.finding) void doReplay(replay.finding);
  }, [replay.finding, doReplay]);

  const status = snapshot.status;
  const isRunning = status === 'recon' || status === 'testing';
  const done = status === 'complete' || status === 'budget_exhausted' || status === 'stopped';

  const togglePause = async () => {
    try {
      const r = await pauseEngagement(!snapshot.paused);
      setSnapshot((s) => ({ ...s, paused: r.paused }));
    } catch (err) {
      setBanner((err as Error).message);
    }
  };

  const stopRun = async () => {
    if (!window.confirm('Stop the engagement? Verified findings so far are kept in the report.')) return;
    try {
      await stopEngagement();
      setSnapshot((s) => ({ ...s, status: 'stopped', paused: false }));
    } catch (err) {
      setBanner((err as Error).message);
    }
  };

  const stageStatus = useMemo(() => {
    if (status === 'idle') return 'Awaiting engagement';
    if (status === 'recon') return 'Parsing the route table';
    if (status === 'testing') return lastEvent || 'Testing hypotheses';
    if (status === 'complete') return 'Engagement complete';
    if (status === 'budget_exhausted') return 'Request budget exhausted';
    if (status === 'stopped') return 'Stopped by operator';
    return 'Error';
  }, [status, lastEvent]);

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="logo-mark" />
          <div>
            <h1>REDLINE</h1>
            <p>attack surface, made legible</p>
          </div>
        </div>

        <div className="scope">
          <span className="scope-dot" />
          target <code>127.0.0.1:4010</code>
          <span className="scope-rule">scope enforced in code</span>
        </div>

        <div className="topbar-right">
          <span className={`status-pill ${status}`}>
            <i /> {STATUS_LABEL[status] ?? status}
          </span>
          <BudgetGauge used={snapshot.requestsUsed} budget={snapshot.budget} />
          {isRunning && (
            <div className="run-controls">
              <button className="ghost-btn" onClick={togglePause}>
                {snapshot.paused ? 'Resume' : 'Pause'}
              </button>
              <button className="ghost-btn danger" onClick={stopRun}>
                Stop
              </button>
            </div>
          )}
          <button className="ghost-btn" onClick={() => setHistoryOpen(true)}>
            History
          </button>
          {done && (
            <button className="ghost-btn" onClick={() => setReportOpen(true)}>
              Report
            </button>
          )}
          <button className="icon-btn" onClick={() => setSettingsOpen(true)} title="Model settings">
            ⚙
          </button>
        </div>
      </header>

      {banner && (
        <div className="banner">
          {banner}
          <button onClick={() => setBanner('')}>dismiss</button>
        </div>
      )}

      <main>
        <section className="stage">
          <AttackGraph
            routes={snapshot.routes}
            findings={snapshot.findings}
            protectedRoutes={snapshot.protectedRoutes}
            hypotheses={snapshot.hypotheses}
            pulse={pulse}
            onSelect={() => {}}
          />

          <div className="stage-head">
            <div className="stage-title">
              <span className={`live-dot ${isRunning ? 'on' : ''}`} />
              {stageStatus}
            </div>
            {snapshot.runId && <div className="stage-run">run {snapshot.runId}</div>}
          </div>

          {snapshot.paused && isRunning && (
            <div className="paused-flag">paused · the agent will hold before its next request</div>
          )}

          {status === 'idle' && (
            <div className="begin-wrap">
              <div className="begin-card">
                <h2>A real local target. Real requests. Real evidence.</h2>
                <p>
                  The agent parses the route table of the deliberately vulnerable app in <code>target/</code>, forms
                  hypotheses, and fires real HTTP requests. A vulnerability only becomes a finding when a transcript
                  proves it.
                </p>
                <button className="primary-btn big" onClick={begin} disabled={busy}>
                  {busy ? 'Starting…' : 'Begin engagement'}
                </button>
                <span className="begin-note">max 120 requests · 127.0.0.1:4010 only</span>
              </div>
            </div>
          )}

          {done && !reportOpen && (
            <div className="done-strip">
              <span>
                {snapshot.findings.length} findings · {snapshot.protectedRoutes.length} protected ·{' '}
                {snapshot.requestsUsed}/{snapshot.budget} requests · {(snapshot.wallClockMs / 1000).toFixed(1)}s
              </span>
              <button className="ghost-btn" onClick={() => setReportOpen(true)}>
                Open report
              </button>
            </div>
          )}

          <div className="stage-foot">
            <span className="connection">
              <i className={connected ? 'up' : 'down'} /> {connected ? 'stream live' : 'stream offline'}
            </span>
            <span className="last-event">{lastEvent || '—'}</span>
          </div>
        </section>

        <RightRail
          findings={snapshot.findings}
          protectedRoutes={snapshot.protectedRoutes}
          hypotheses={snapshot.hypotheses}
          transcripts={transcripts}
          onReplay={doReplay}
        />
      </main>

      {settingsOpen && (
        <SettingsPanel
          config={config}
          onSave={setConfig}
          onClose={() => setSettingsOpen(false)}
          onTest={testConnection}
        />
      )}

      {historyOpen && <HistoryPanel onClose={() => setHistoryOpen(false)} />}

      {reportOpen && done && (
        <ReportPane
          snapshot={snapshot}
          transcripts={transcripts}
          onClose={() => setReportOpen(false)}
          onExport={async () => (await exportReport()).path}
        />
      )}

      {replay.finding && (
        <ReplayPanel
          finding={replay.finding}
          result={replay.result}
          loading={replay.loading}
          error={replay.error}
          onClose={() => setReplay({ finding: null, result: null, loading: false, error: '' })}
          onAgain={again}
        />
      )}
    </div>
  );
}
