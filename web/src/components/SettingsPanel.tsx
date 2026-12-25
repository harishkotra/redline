import { useState } from 'react';
import type { EngagementConfig } from '../types.ts';

const PRESETS: { name: string; baseUrl: string; model: string; note: string }[] = [
  { name: 'Particle', baseUrl: 'https://api.particle.ai/v1', model: 'deepseek-v4.1-flash', note: 'default' },
  { name: 'LM Studio', baseUrl: 'http://127.0.0.1:1234/v1', model: 'local-model', note: 'local' },
  { name: 'Ollama', baseUrl: 'http://127.0.0.1:11434/v1', model: 'llama3.1', note: 'local' },
  {
    name: 'Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/',
    model: 'gemini-2.0-flash',
    note: 'openai-compatible',
  },
  { name: 'Custom', baseUrl: '', model: '', note: 'your endpoint' },
];

export default function SettingsPanel({
  config,
  onSave,
  onClose,
  onTest,
}: {
  config: EngagementConfig;
  onSave: (c: EngagementConfig) => void;
  onClose: () => void;
  onTest: (c: EngagementConfig) => Promise<{ ok: boolean; text?: string; error?: string; ms?: number }>;
}) {
  const [draft, setDraft] = useState<EngagementConfig>({ ...config });
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [preset, setPreset] = useState('Particle');

  const set = <K extends keyof EngagementConfig>(k: K, v: EngagementConfig[K]) =>
    setDraft((d) => ({ ...d, [k]: v }));

  const applyPreset = (p: (typeof PRESETS)[number]) => {
    setPreset(p.name);
    if (p.name === 'Custom') return;
    setDraft((d) => ({ ...d, baseUrl: p.baseUrl, model: p.model }));
  };

  const runTest = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const r = await onTest(draft);
      setTestResult({ ok: r.ok, text: r.ok ? `connected in ${r.ms}ms · "${r.text}"` : r.error ?? 'unknown error' });
    } catch (err) {
      setTestResult({ ok: false, text: (err as Error).message });
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal settings" onClick={(e) => e.stopPropagation()}>
        <header>
          <h2>Model configuration</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            ×
          </button>
        </header>
        <p className="hint">
          Passed per request to the agent server. Stored in this browser only. Nothing is hardcoded and no key is
          written to the repo.
        </p>

        <label>
          Preset
          <div className="presets">
            {PRESETS.map((p) => (
              <button
                key={p.name}
                className={preset === p.name ? 'preset active' : 'preset'}
                onClick={() => applyPreset(p)}
              >
                {p.name}
                <small>{p.note}</small>
              </button>
            ))}
          </div>
        </label>

        <label>
          Base URL
          <input value={draft.baseUrl} onChange={(e) => set('baseUrl', e.target.value)} spellCheck={false} />
        </label>

        <label>
          API key
          <input
            type="password"
            value={draft.apiKey}
            onChange={(e) => set('apiKey', e.target.value)}
            placeholder="sk-… (kept in localStorage)"
            spellCheck={false}
          />
        </label>

        <label>
          Model
          <input value={draft.model} onChange={(e) => set('model', e.target.value)} spellCheck={false} />
        </label>

        <label>
          <span className="row">
            Temperature <code>{draft.temperature.toFixed(2)}</code>
          </span>
          <input
            type="range"
            min={0}
            max={1.5}
            step={0.05}
            value={draft.temperature}
            onChange={(e) => set('temperature', Number(e.target.value))}
          />
        </label>

        <label>
          <span className="row">
            Max hypotheses <code>{draft.maxHypotheses}</code>
          </span>
          <div className="stepper">
            <button onClick={() => set('maxHypotheses', Math.max(1, draft.maxHypotheses - 1))}>−</button>
            <span>{draft.maxHypotheses}</span>
            <button onClick={() => set('maxHypotheses', Math.min(6, draft.maxHypotheses + 1))}>+</button>
          </div>
        </label>

        <label>
          <span className="row">
            Request budget <code>{draft.maxRequests} / 120</code>
          </span>
          <input
            type="range"
            min={1}
            max={120}
            step={1}
            value={draft.maxRequests}
            onChange={(e) => set('maxRequests', Number(e.target.value))}
          />
        </label>

        <label>
          Focus routes <span className="optional">optional, comma separated</span>
          <textarea
            rows={2}
            placeholder="/admin/stats, /api/orders/:id"
            value={draft.focus}
            onChange={(e) => set('focus', e.target.value)}
            spellCheck={false}
          />
        </label>

        {testResult && (
          <div className={testResult.ok ? 'test-result ok' : 'test-result bad'}>{testResult.text}</div>
        )}

        <footer>
          <button className="ghost-btn" onClick={runTest} disabled={testing}>
            {testing ? 'Calling model…' : 'Test connection'}
          </button>
          <button
            className="primary-btn"
            onClick={() => {
              onSave(draft);
              onClose();
            }}
          >
            Save
          </button>
        </footer>
      </div>
    </div>
  );
}
