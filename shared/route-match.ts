/** Route-pattern matching shared by the MCP guardrail and the agent graph. */
export function routeMatches(routePattern: string, actualPath: string): boolean {
  const pat = routePattern.split('?')[0].replace(/\/+$/, '') || '/';
  const act = actualPath.split('?')[0].replace(/\/+$/, '') || '/';
  const a = pat.split('/');
  const b = act.split('/');
  if (a.length !== b.length) return false;
  return a.every((seg, i) => seg.startsWith(':') || seg === b[i]);
}

/** Collapse parameter segments so /api/notes and /api/notes/:id share a family. */
export function routeFamily(path: string): string {
  return (path.split('?')[0].replace(/\/:[^/]+/g, '') || '/').replace(/\/+$/, '') || '/';
}
