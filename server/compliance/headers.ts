import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { PROVIDERS, type CspSources } from './registers.js';

/**
 * FEAT-010 R18: HTTPS with HSTS, a Content-Security-Policy built from the provider
 * register, `X-Content-Type-Options: nosniff`. The same values are declared in
 * `vercel.json` for the static pages (a compliance test keeps them equal).
 *
 * Two policies: the operator page may load Google Maps JS; the citizen page
 * (`/ciutada/`) loads nothing third-party (R10) and gets a self-only policy.
 */

export const HSTS_VALUE = 'max-age=63072000; includeSubDomains';

type PageKind = 'operator' | 'citizen';

const DIRECTIVES: Array<[keyof CspSources | 'default' | 'base' | 'object' | 'frame-ancestors' | 'form', string]> = [
  ['default', 'default-src'],
  ['script', 'script-src'],
  ['style', 'style-src'],
  ['img', 'img-src'],
  ['font', 'font-src'],
  ['connect', 'connect-src'],
  ['frame', 'frame-src'],
  ['worker', 'worker-src'],
  ['object', 'object-src'],
  ['base', 'base-uri'],
  ['form', 'form-action'],
  ['frame-ancestors', 'frame-ancestors'],
];

/** Own-origin baseline: the app's bundles, its API/WebSocket, inline styles React and Maps set. */
const BASE: Record<string, string[]> = {
  default: ["'self'"],
  script: ["'self'"],
  style: ["'self'", "'unsafe-inline'"],
  img: ["'self'", 'data:'],
  font: ["'self'"],
  connect: ["'self'"],
  frame: ["'none'"],
  worker: ["'self'"],
  object: ["'none'"],
  base: ["'self'"],
  form: ["'self'"],
  'frame-ancestors': ["'none'"],
};

/** CSP for a page kind: baseline plus the register's sources for providers that page loads. */
export function buildCsp(kind: PageKind): string {
  const sources: Record<string, string[]> = structuredClone(BASE);
  const usedBy = kind === 'operator' ? 'operator-page' : 'citizen-page';
  for (const p of PROVIDERS) {
    if (!p.csp || !p.usedBy.includes(usedBy)) continue;
    for (const [key, values] of Object.entries(p.csp) as Array<[keyof CspSources, string[]]>) {
      const list = sources[key].filter((v) => v !== "'none'");
      for (const v of values) if (!list.includes(v)) list.push(v);
      sources[key] = list;
    }
  }
  return DIRECTIVES.map(([key, name]) => `${name} ${sources[key].join(' ')}`).join('; ');
}

/** External hosts a CSP allows (for the register comparison test). */
export function cspHosts(csp: string): string[] {
  const hosts = new Set<string>();
  for (const token of csp.split(/[;\s]+/)) {
    const m = /^https:\/\/([^/]+)$/.exec(token);
    if (m) hosts.add(m[1]);
  }
  return [...hosts];
}

export function securityHeaders(path: string): Record<string, string> {
  const citizen = /^\/ciutada(\/|$)/i.test(path);
  return {
    'Strict-Transport-Security': HSTS_VALUE,
    'Content-Security-Policy': buildCsp(citizen ? 'citizen' : 'operator'),
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'X-Frame-Options': 'DENY',
  };
}

/**
 * Express middleware. In production it redirects plain HTTP (behind a proxy:
 * `X-Forwarded-Proto: http`) to HTTPS and sets the headers on every response.
 * Outside production it only sets `nosniff` (local http://localhost development).
 */
export function securityHeadersMiddleware(opts: { production: boolean }): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (!opts.production) return next();
    const proto = (req.header('x-forwarded-proto') ?? '').split(',')[0].trim();
    if (proto === 'http') {
      res.redirect(308, `https://${req.header('host') ?? 'localhost'}${req.originalUrl}`);
      return;
    }
    for (const [k, v] of Object.entries(securityHeaders(req.path))) res.setHeader(k, v);
    next();
  };
}
