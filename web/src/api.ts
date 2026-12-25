import type { EngagementConfig, RunSnapshot } from './types.ts';

async function jsonFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { error: text };
  }
  if (!res.ok) throw new Error(data?.error ?? `${res.status} ${res.statusText}`);
  return data as T;
}

export function getState() {
  return jsonFetch<{ state: RunSnapshot; running: boolean; runId?: string }>('/api/state');
}

export function startEngagement(config: EngagementConfig) {
  return jsonFetch<{ ok: true; runId: string; dir: string; model: string; budget: number }>('/api/engagement', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(config),
  });
}

export function testConnection(config: EngagementConfig) {
  return jsonFetch<{ ok: boolean; text?: string; ms?: number; error?: string; model: string; baseUrl: string }>(
    '/api/test-connection',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(config),
    },
  );
}

export function replayTranscript(transcriptId: string) {
  return jsonFetch<{ recorded: any; live: any }>('/api/replay', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ transcriptId }),
  });
}

export function exportReport() {
  return jsonFetch<{ ok: boolean; path: string }>('/api/report/export', { method: 'POST' });
}

export function getReport() {
  return fetch('/api/report').then((r) => (r.ok ? r.text() : ''));
}

export function pauseEngagement(paused: boolean) {
  return jsonFetch<{ ok: boolean; paused: boolean }>('/api/pause', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ paused }),
  });
}

export function stopEngagement() {
  return jsonFetch<{ ok: boolean; stopped: boolean }>('/api/stop', { method: 'POST' });
}

export interface RunSummary {
  runId: string;
  findings: number | null;
  protected: number | null;
  requestsUsed: number | null;
  budget: number;
  wallClockMs: number | null;
  model: string | null;
  hasReport: boolean;
}

export function listRuns() {
  return jsonFetch<{ runs: RunSummary[] }>('/api/runs');
}

export function getRun(id: string) {
  return jsonFetch<{ runId: string; report: string; meta: any; transcripts: any[] }>(`/api/runs/${encodeURIComponent(id)}`);
}
