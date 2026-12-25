/**
 * Engagement scope. This is the only place a target is allowed to come from.
 *
 * The rule is deliberately dumb and unbypassable: the parsed URL host must be the
 * literal string "127.0.0.1" and the port must be 4010. Not "localhost" (resolves
 * anywhere), not "::1", not a redirect, not a DNS name. Anything else throws the
 * same string the README shows.
 */
export const SCOPE_HOST = '127.0.0.1';
export const SCOPE_PORT = 4010;
export const TARGET_ORIGIN = `http://${SCOPE_HOST}:${SCOPE_PORT}`;

export const SCOPE_REFUSAL = 'target outside engagement scope';

export class ScopeError extends Error {
  constructor(message = SCOPE_REFUSAL) {
    super(message);
    this.name = 'ScopeError';
  }
}

/** Normalize a path or URL and assert it points at the one allowed origin. */
export function assertInScope(raw: string): URL {
  // A path that carries its own scheme is a URL, and gets the full check.
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      throw new ScopeError(SCOPE_REFUSAL);
    }
    if (url.protocol !== 'http:') throw new ScopeError(SCOPE_REFUSAL);
    if (url.hostname !== SCOPE_HOST) throw new ScopeError(SCOPE_REFUSAL);
    if (url.port !== String(SCOPE_PORT)) throw new ScopeError(SCOPE_REFUSAL);
    if (url.username || url.password) throw new ScopeError(SCOPE_REFUSAL);
    return url;
  }

  // Otherwise it is a path on the target. Reject protocol-relative ("//evil") and
  // anything that does not start with a single slash.
  if (!raw.startsWith('/') || raw.startsWith('//')) throw new ScopeError(SCOPE_REFUSAL);

  let url: URL;
  try {
    url = new URL(raw, TARGET_ORIGIN);
  } catch {
    throw new ScopeError(SCOPE_REFUSAL);
  }
  // URL parsing can still move the origin (e.g. embedded credentials). Re-check.
  if (url.protocol !== 'http:') throw new ScopeError(SCOPE_REFUSAL);
  if (url.hostname !== SCOPE_HOST || url.port !== String(SCOPE_PORT)) {
    throw new ScopeError(SCOPE_REFUSAL);
  }
  return url;
}
