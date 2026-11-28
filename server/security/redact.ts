/**
 * R3 — keys never leave the server. A redactor removes every configured secret
 * and any credential-looking URL parameter from text before it reaches an HTTP
 * response, a WebSocket message, an event or a client-visible error.
 */

const MIN_SECRET_LENGTH = 6;
const SECRET_ENV = /(_API_KEY|_KEY|_TOKEN|_SECRET)$/;
/** `key=…`, `apiKey=…`, `api_key=…`, `access_token=…`, `token=…` in URLs or text. */
const CREDENTIAL_PARAM = /([?&;\s]|^)(key|apikey|api_key|access_token|token|subscription-key)=([^&\s"'<>]+)/gi;
/** `X-Goog-Api-Key: …` style headers quoted in error dumps. */
const CREDENTIAL_HEADER = /(x-goog-api-key|api_key|apikey|authorization)(["']?\s*[:=]\s*["']?)([^\s"',}]+)/gi;

export const REDACTED = '[redacted]';

/** Secret values from the environment (provider keys, tokens). */
export function secretsFromEnv(env: NodeJS.ProcessEnv | Record<string, string | undefined>): string[] {
  const out: string[] = [];
  for (const [name, value] of Object.entries(env)) {
    if (!value || !SECRET_ENV.test(name)) continue;
    const v = value.trim();
    if (v.length >= MIN_SECRET_LENGTH) out.push(v);
  }
  return out;
}

export type Redactor = (text: string) => string;

export function createRedactor(secrets: Iterable<string>): Redactor {
  const list = [...new Set([...secrets].filter((s) => s && s.length >= MIN_SECRET_LENGTH))]
    // Longest first so a key that contains another is fully removed.
    .sort((a, b) => b.length - a.length);
  const encoded = list.map((s) => encodeURIComponent(s)).filter((s, i) => s !== list[i]);
  return (text: string): string => {
    let out = String(text);
    for (const s of [...list, ...encoded]) out = out.split(s).join(REDACTED);
    out = out.replace(CREDENTIAL_PARAM, (_m, pre: string, name: string) => `${pre}${name}=${REDACTED}`);
    out = out.replace(CREDENTIAL_HEADER, (_m, name: string, sep: string) => `${name}${sep}${REDACTED}`);
    return out;
  };
}

/** Deep-redacts every string in a JSON-like value (for state payloads and responses). */
export function redactDeep<T>(value: T, redact: Redactor): T {
  if (typeof value === 'string') return redact(value) as T;
  if (Array.isArray(value)) return value.map((v) => redactDeep(v, redact)) as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = redactDeep(v, redact);
    return out as T;
  }
  return value;
}

/** Message of an unknown thrown value, redacted. */
export function redactError(err: unknown, redact: Redactor): string {
  const message = err instanceof Error ? err.message : String(err);
  return redact(message);
}
