export type Phase = 'idle' | 'recon' | 'testing' | 'complete' | 'budget_exhausted' | 'stopped' | 'error';

export interface RouteInfo {
  method: string;
  path: string;
  file: string;
  line: number;
}

export type Severity = 'info' | 'low' | 'medium' | 'high' | 'critical';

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
  status: 'pending' | 'testing' | 'verified' | 'refuted' | 'protected' | 'abandoned';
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
  payload: any;
  t: number;
}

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

export interface Transcript {
  transcriptId: string;
  method: string;
  path: string;
  requestLine: string;
  status: number;
  responseBody: string;
  ms: number;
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

export const COLORS = {
  unknown: '#4A4F57',
  discovered: '#2DD4BF',
  suspected: '#FFB020',
  confirmed: '#FF5470',
  protected: '#6FE3A8',
};

export function nodeColor(
  route: string,
  findings: Finding[],
  protectedRoutes: ProtectedRoute[],
  hypotheses: Hypothesis[],
): { color: string; state: string } {
  const finding = findings.find((f) => f.route === route);
  if (finding) {
    return {
      color: finding.severity === 'critical' || finding.severity === 'high' ? COLORS.confirmed : COLORS.suspected,
      state: `confirmed ${finding.severity}`,
    };
  }
  const prot = protectedRoutes.find((p) => p.route === route);
  if (prot) return { color: COLORS.protected, state: 'protected' };
  const hyp = hypotheses.find((h) => h.route === route && (h.status === 'testing' || h.status === 'pending'));
  if (hyp) return { color: COLORS.suspected, state: 'suspected' };
  if (hypotheses.some((h) => h.route === route && h.status === 'refuted')) {
    return { color: COLORS.discovered, state: 'tested, clean' };
  }
  return { color: COLORS.discovered, state: 'discovered' };
}
