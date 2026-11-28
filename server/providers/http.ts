import { type FetchLike, ProviderError } from './types.js';

/** Turns a non-OK response into a typed ProviderError without echoing the URL. */
function errorFor(response: Response): ProviderError {
  const status = response.status;
  if (status === 401 || status === 403) {
    return new ProviderError('auth', 'credenciales rechazadas', status);
  }
  if (status === 429) {
    const retry = Number.parseFloat(response.headers.get('retry-after') ?? '');
    return new ProviderError(
      'quota',
      'cuota del proveedor agotada',
      status,
      Number.isFinite(retry) ? retry * 1000 : undefined
    );
  }
  return new ProviderError('http', `HTTP ${status}`, status);
}

async function request(fetchFn: FetchLike, url: string, init: RequestInit): Promise<Response> {
  let response: Response;
  try {
    response = await fetchFn(url, init);
  } catch (err) {
    if ((err as Error).name === 'AbortError' || init.signal?.aborted) {
      throw new ProviderError('timeout', 'tiempo de espera agotado');
    }
    // Network errors from undici may quote the URL: keep only a generic message.
    throw new ProviderError('http', 'error de red');
  }
  if (!response.ok) throw errorFor(response);
  return response;
}

export async function fetchJson<T>(fetchFn: FetchLike, url: string, init: RequestInit): Promise<T> {
  const response = await request(fetchFn, url, init);
  try {
    return (await response.json()) as T;
  } catch {
    throw new ProviderError('malformed', 'respuesta JSON no válida');
  }
}

export async function fetchText(fetchFn: FetchLike, url: string, init: RequestInit): Promise<string> {
  const response = await request(fetchFn, url, init);
  return response.text();
}

export function defaultFetch(): FetchLike {
  return (input, init) => globalThis.fetch(input, init);
}

export const clampRatio = (x: number): number => Math.max(0, Math.min(1.5, x));

/** Bounding box of every link (with padding in degrees) as [west, south, east, north]. */
export function linksBbox(
  paths: Array<{ path: Array<{ lat: number; lng: number }> }>,
  padDeg = 0.002
): [number, number, number, number] | null {
  let w = Infinity;
  let s = Infinity;
  let e = -Infinity;
  let n = -Infinity;
  for (const { path } of paths) {
    for (const p of path) {
      w = Math.min(w, p.lng);
      e = Math.max(e, p.lng);
      s = Math.min(s, p.lat);
      n = Math.max(n, p.lat);
    }
  }
  if (!Number.isFinite(w)) return null;
  return [w - padDeg, s - padDeg, e + padDeg, n + padDeg];
}
