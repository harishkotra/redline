import { mkdirSync, appendFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

export const MAX_REQUESTS = 120;
export const MAX_HYPOTHESES = 6;
export const MAX_ATTEMPTS_PER_HYPOTHESIS = 3;

export type Severity = 'info' | 'low' | 'medium' | 'high' | 'critical';

export interface Transcript {
  transcriptId: string;
  runId: string;
  seq: number;
  kind: 'probe' | 'replay';
  method: string;
  url: string;
  path: string;
  requestLine: string;
  requestHeaders: Record<string, string>;
  requestBody: string | null;
  status: number;
  responseHeaders: Record<string, string>;
  responseBody: string;
  ms: number;
  at: string;
}

export interface Finding {
  id: string;
  title: string;
  route: string;
  severity: Severity;
  transcriptId: string;
  why: string;
  repro: string;
  proofMarker: string;
  recordedAt: string;
}

export interface Protected {
  id: string;
  route: string;
  reason: string;
  transcriptId: string;
  status: number;
  recordedAt: string;
}

export interface RunState {
  runId: string;
  startedAt: number;
  dir: string;
  requestsUsed: number;
  maxRequests: number;
  replaysUsed: number;
  transcripts: Map<string, Transcript>;
  findings: Finding[];
  protected: Protected[];
  finished: boolean;
  summary: string | null;
}

let state: RunState = newRun();

function newRun(maxRequests: number = MAX_REQUESTS): RunState {
  const cap = Math.min(MAX_REQUESTS, Math.max(1, Math.floor(maxRequests || MAX_REQUESTS)));
  const runId = new Date().toISOString().replace(/[:.]/g, '-');
  const dir = join(process.cwd(), 'runs', runId);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'transcripts.jsonl'), '');
  return {
    runId,
    startedAt: Date.now(),
    dir,
    requestsUsed: 0,
    maxRequests: cap,
    replaysUsed: 0,
    transcripts: new Map(),
    findings: [],
    protected: [],
    finished: false,
    summary: null,
  };
}

export function getRun(): RunState {
  return state;
}

export function resetRun(maxRequests: number = MAX_REQUESTS): RunState {
  state = newRun(maxRequests);
  return state;
}

export function budgetRemaining(): number {
  return Math.max(0, state.maxRequests - state.requestsUsed);
}

/** Persist one transcript to the run's jsonl, and return it. */
export function saveTranscript(t: Omit<Transcript, 'transcriptId' | 'runId' | 'seq' | 'at'>): Transcript {
  const seq = state.transcripts.size + 1;
  const transcript: Transcript = {
    ...t,
    transcriptId: `tx_${runIdShort()}_${String(seq).padStart(3, '0')}`,
    runId: state.runId,
    seq,
    at: new Date().toISOString(),
  };
  state.transcripts.set(transcript.transcriptId, transcript);
  appendFileSync(join(state.dir, 'transcripts.jsonl'), JSON.stringify(transcript) + '\n');
  return transcript;
}

function runIdShort(): string {
  return state.runId.slice(0, 19).replace(/[^0-9T-]/g, '');
}

export function getTranscript(id: string): Transcript | undefined {
  return state.transcripts.get(id);
}

export { routeMatches } from '../shared/route-match.ts';

export function transcriptSummary(t: Transcript) {
  return {
    transcriptId: t.transcriptId,
    requestLine: t.requestLine,
    status: t.status,
    ms: t.ms,
    bodyPreview: t.responseBody.slice(0, 300),
  };
}

export function newId(prefix: string): string {
  return `${prefix}_${randomUUID().slice(0, 8)}`;
}
