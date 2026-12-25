export type Phase =
  | 'idle'
  | 'recon'
  | 'testing'
  | 'complete'
  | 'budget_exhausted'
  | 'stopped'
  | 'error';

export interface RouteInfo {
  method: string;
  path: string;
  file: string;
  line: number;
}

export type Severity = 'info' | 'low' | 'medium' | 'high' | 'critical';

export type HypothesisStatus =
  | 'pending'
  | 'testing'
  | 'verified'
  | 'refuted'
  | 'protected'
  | 'abandoned';

export interface Attempt {
  method: string;
  path: string;
  status: number;
  transcriptId: string;
  ms: number;
  bodyPreview: string;
}

export interface Hypothesis {
  id: string;
  route: string;
  method: string;
  reasoning: string;
  status: HypothesisStatus;
  attempts: Attempt[];
  note?: string;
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

export interface ProtectedRoute {
  id: string;
  route: string;
  reason: string;
  transcriptId: string;
  status: number;
  recordedAt: string;
}

export interface EngagementEvent {
  node: string;
  phase: string;
  payload: Record<string, unknown>;
  t: number;
}

export interface EngagementConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  temperature: number;
  maxHypotheses: number;
  maxRequests: number;
  focus: string;
}

export const DEFAULT_CONFIG: EngagementConfig = {
  baseUrl: 'https://api.particle.ai/v1',
  apiKey: '',
  model: 'deepseek-v4.1-flash',
  temperature: 0.2,
  maxHypotheses: 6,
  maxRequests: 120,
  focus: '',
};

export interface RunSnapshot {
  runId: string;
  status: Phase;
  node: string;
  routes: RouteInfo[];
  hypotheses: Hypothesis[];
  findings: Finding[];
  protectedRoutes: ProtectedRoute[];
  requestsUsed: number;
  budget: number;
  events: EngagementEvent[];
  summary: string;
  wallClockMs: number;
  paused?: boolean;
  error?: string;
}
