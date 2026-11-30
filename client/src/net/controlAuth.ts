/**
 * Operator control token (FEAT-010 role tokens; a legacy CONTROL_TOKEN also works).
 * Adds `Authorization: Bearer <token>` to every state-changing same-origin
 * `/api/*` request. When the server answers 401, asks the operator for the
 * token once, stores it in this browser and retries the request.
 */

export const CONTROL_TOKEN_STORAGE = 'proxffic_control_token';
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export function needsControlToken(url: string, method: string, origin: string): boolean {
  if (SAFE_METHODS.has(method.toUpperCase())) return false;
  let parsed: URL;
  try {
    parsed = new URL(url, origin);
  } catch {
    return false;
  }
  return (
    parsed.origin === origin &&
    parsed.pathname.startsWith('/api/') &&
    !parsed.pathname.startsWith('/api/citizen')
  );
}

export function installControlAuth(
  win: Window & typeof globalThis = window,
  ask: (message: string) => string | null = (m) => win.prompt(m)
): void {
  const baseFetch = win.fetch.bind(win);

  win.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
    if (!needsControlToken(url, method, win.location.origin)) return baseFetch(input, init);

    const send = (token: string | null) => {
      const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
      if (token) headers.set('Authorization', `Bearer ${token}`);
      return baseFetch(input, { ...init, headers });
    };

    const res = await send(win.localStorage.getItem(CONTROL_TOKEN_STORAGE));
    if (res.status !== 401) return res;
    const entered = ask('Token de control del operador (se guarda solo en este navegador):');
    if (!entered?.trim()) return res;
    win.localStorage.setItem(CONTROL_TOKEN_STORAGE, entered.trim());
    return send(entered.trim());
  };
}
