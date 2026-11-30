import crypto from 'node:crypto';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { Actor, Role } from './audit.js';
import { matchControlEndpoint, type ControlEndpoint } from './registers.js';

/**
 * FEAT-010 R16, R17 (ENS basic): bearer tokens per role on control endpoints.
 * Replaces the interim `CONTROL_TOKEN` guard.
 *
 * - `OPERATOR_TOKENS`: comma-separated `role:sha256hex(token)` entries (the server
 *   never stores the tokens themselves). Roles: `viewer`, `operator`, `supervisor`.
 * - Backward compatibility: while `OPERATOR_TOKENS` is empty, a single
 *   `CONTROL_TOKEN` is accepted as a supervisor token.
 * - With no token configured and `required` off (local development, tests), control
 *   is open and the actor is the local supervisor. In production (`required`), no
 *   token configured means every control request is refused (fail closed).
 */

export type { Role };

export const ROLE_RANK: Record<Role, number> = { viewer: 0, operator: 1, supervisor: 2 };
export const ROLES = Object.keys(ROLE_RANK) as Role[];

export interface TokenEntry {
  role: Role;
  /** sha256 hex of the bearer token. */
  hash: string;
  /** Pseudonymous operator id for the audit trail (derived from the hash). */
  id: string;
}

export interface AuthConfig {
  tokens: TokenEntry[];
  /** Refuse control requests when no token is configured (production). */
  required: boolean;
  /** Where the tokens came from, for the startup log. */
  source: 'OPERATOR_TOKENS' | 'CONTROL_TOKEN' | 'none';
}

export const sha256Hex = (value: string): string => crypto.createHash('sha256').update(value).digest('hex');

const operatorIdOf = (role: Role, hash: string) => `${role}-${hash.slice(0, 8)}`;

/** Parses `OPERATOR_TOKENS`; malformed entries are reported and skipped. */
export function parseOperatorTokens(raw: string | undefined): { tokens: TokenEntry[]; errors: string[] } {
  const tokens: TokenEntry[] = [];
  const errors: string[] = [];
  const parts = (raw ?? '').split(',');
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i].trim();
    if (!entry) continue;
    const sep = entry.indexOf(':');
    const role = entry.slice(0, sep).trim().toLowerCase() as Role;
    const hash = entry.slice(sep + 1).trim().toLowerCase();
    // Never log any part of the value: an administrator may have pasted a raw token (D10-3).
    const reason =
      sep < 0
        ? 'falta el separador «:»'
        : !(role in ROLE_RANK)
          ? 'rol desconocido'
          : !/^[0-9a-f]{64}$/.test(hash)
            ? 'el hash no es un SHA-256 hexadecimal de 64 caracteres'
            : '';
    if (reason) {
      errors.push(`Entrada ${i + 1} de OPERATOR_TOKENS inválida (formato rol:sha256): ${reason}`);
      continue;
    }
    tokens.push({ role, hash, id: operatorIdOf(role, hash) });
  }
  return { tokens, errors };
}

export interface AuthConfigInput {
  operatorTokens?: string;
  controlToken?: string;
  required?: boolean;
}

export function buildAuthConfig(input: AuthConfigInput, log: (m: string) => void = () => {}): AuthConfig {
  const { tokens, errors } = parseOperatorTokens(input.operatorTokens);
  for (const e of errors) log(e);
  if (tokens.length > 0) {
    if (input.controlToken) log('CONTROL_TOKEN ignorado: OPERATOR_TOKENS está configurado.');
    return { tokens, required: true, source: 'OPERATOR_TOKENS' };
  }
  if (input.controlToken) {
    const hash = sha256Hex(input.controlToken);
    return { tokens: [{ role: 'supervisor', hash, id: operatorIdOf('supervisor', hash) }], required: true, source: 'CONTROL_TOKEN' };
  }
  return { tokens: [], required: Boolean(input.required), source: 'none' };
}

export type Authentication =
  | { ok: true; actor: Extract<Actor, { kind: 'operator' }> }
  | { ok: false; status: 401 };

const LOCAL_ACTOR: Extract<Actor, { kind: 'operator' }> = { kind: 'operator', id: 'local', role: 'supervisor' };

function bearerOf(req: Request): string {
  const header = req.header('authorization') ?? '';
  return /^bearer /i.test(header) ? header.slice(7).trim() : '';
}

/** Resolves the request's credential to an operator actor (constant-time compare on hashes). */
export function authenticate(config: AuthConfig, req: Request): Authentication {
  if (config.tokens.length === 0) return config.required ? { ok: false, status: 401 } : { ok: true, actor: LOCAL_ACTOR };
  const given = bearerOf(req);
  if (!given) return { ok: false, status: 401 };
  const digest = Buffer.from(sha256Hex(given), 'hex');
  let found: TokenEntry | undefined;
  for (const t of config.tokens) {
    if (crypto.timingSafeEqual(digest, Buffer.from(t.hash, 'hex'))) found = t;
  }
  return found ? { ok: true, actor: { kind: 'operator', id: found.id, role: found.role } } : { ok: false, status: 401 };
}

export const hasRole = (actor: { role: Role }, min: Role): boolean => ROLE_RANK[actor.role] >= ROLE_RANK[min];

export interface DeniedInfo {
  status: 401 | 403;
  endpoint: ControlEndpoint | undefined;
  actor: Actor;
  method: string;
  path: string;
}

/** Actor resolved by the guard for this request (read by the audit middleware). */
export function requestActor(res: Response): Extract<Actor, { kind: 'operator' }> | undefined {
  return res.locals.complianceActor as Extract<Actor, { kind: 'operator' }> | undefined;
}

function deny(res: Response, status: 401 | 403, min: Role): void {
  if (status === 401) {
    res.setHeader('WWW-Authenticate', 'Bearer realm="proxffic-control"');
    res.status(401).json({ error: 'Se requiere una credencial de operador válida' });
  } else {
    res.status(403).json({ error: `Esta acción requiere el rol ${min}` });
  }
}

/** `requireRole(min)`: 401 without a valid token, 403 when the role is below `min`. */
export function requireRole(config: AuthConfig, min: Role, onDenied?: (d: DeniedInfo) => void): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    const auth = authenticate(config, req);
    if (!auth.ok) {
      onDenied?.({ status: 401, endpoint: undefined, actor: { kind: 'anonymous' }, method: req.method, path: req.path });
      deny(res, 401, min);
      return;
    }
    if (!hasRole(auth.actor, min)) {
      onDenied?.({ status: 403, endpoint: undefined, actor: auth.actor, method: req.method, path: req.path });
      deny(res, 403, min);
      return;
    }
    res.locals.complianceActor = auth.actor;
    next();
  };
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * App-level guard, before body parsing: every control endpoint of the register gets
 * `requireRole(endpoint.minRole)`. A state-changing `/api` call that is not in the
 * register (and not a public citizen endpoint) needs at least `operator`.
 */
export function controlAuthGuard(config: AuthConfig, onDenied?: (d: DeniedInfo) => void): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    const endpoint = matchControlEndpoint(req.method, req.path);
    let min: Role | undefined = endpoint?.minRole;
    if (!endpoint) {
      const path = req.path.toLowerCase();
      const citizen = /^\/api\/citizen(\/|$)/.test(path);
      if (SAFE_METHODS.has(req.method) || !path.startsWith('/api/') || citizen) return next();
      min = 'operator';
    }
    if (!min) return next();
    return requireRole(config, min, (d) => onDenied?.({ ...d, endpoint }))(req, res, next);
  };
}
