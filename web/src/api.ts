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
