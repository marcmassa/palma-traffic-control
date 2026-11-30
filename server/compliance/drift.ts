import fs from 'node:fs';
import path from 'node:path';
import type { Express } from 'express';
import { AUDIT_RULES } from './commands.js';
import {
  ALL_REGISTERED_DOMAINS,
  CONTROL_ENDPOINTS,
  domainCovered,
  PERSONAL_DATA_FIELDS,
  PERSONAL_FIELD_PATTERN,
  PUBLIC_STATE_ENDPOINTS,
  type ControlEndpoint,
  type PersonalDataField,
} from './registers.js';

/**
 * FEAT-010 R20 drift checks, run by `npm test` (compliance.test.ts): a new external
 * domain, a new personal-data field or a new control endpoint must come with its
 * register entry (provider register, record of processing, auth + audit rules).
 */

const URL_RE = /\bhttps?:\/\/([a-z0-9*.-]+\.[a-z]{2,}|localhost)(?=[:/'"`\s)?#]|$)/gi;

export function externalHosts(text: string): string[] {
  const hosts = new Set<string>();
  for (const m of text.matchAll(URL_RE)) hosts.add(m[1].toLowerCase());
  return [...hosts];
}

export function unregisteredDomains(
  files: Array<{ file: string; text: string }>,
  domains: readonly string[] = ALL_REGISTERED_DOMAINS()
): Array<{ file: string; host: string }> {
  const out: Array<{ file: string; host: string }> = [];
  for (const { file, text } of files) {
    for (const host of externalHosts(text)) if (!domainCovered(host, domains)) out.push({ file, host });
  }
  return out;
}

/** Top-level fields of interfaces/object types in a TypeScript source whose names look like personal data. */
export function personalFields(file: string, text: string): Array<{ file: string; type: string; field: string }> {
  const out: Array<{ file: string; type: string; field: string }> = [];
  let current: string | undefined;
  let depth = 0;
  for (const line of text.split('\n')) {
    const decl = /^\s*(?:export\s+)?(?:interface|type)\s+(\w+)/.exec(line);
    if (decl && depth === 0) current = decl[1];
    const field = /^\s*(?:readonly\s+|private\s+|public\s+)*([A-Za-z_]\w*)\??\s*:/.exec(line);
    if (field && depth === 1 && current && PERSONAL_FIELD_PATTERN.test(field[1])) {
      out.push({ file, type: current, field: field[1] });
    }
    for (const ch of line) {
      if (ch === '{') depth++;
      else if (ch === '}') depth = Math.max(0, depth - 1);
    }
    if (depth === 0 && !decl) current = undefined;
  }
  return out;
}

export function unregisteredPersonalFields(
  found: Array<{ file: string; type: string; field: string }>,
  register: readonly PersonalDataField[] = PERSONAL_DATA_FIELDS
): Array<{ file: string; type: string; field: string }> {
  return found.filter(
    (f) => !register.some((r) => r.file === f.file && r.type === f.type && r.field === f.field)
  );
}

/** Method + path of every route registered on an Express app. */
export function appRoutes(app: Express): Array<{ method: string; path: string }> {
  const stack = (app as unknown as { _router: { stack: Array<{ route?: { path: string; methods: Record<string, boolean> } }> } })._router.stack;
  const out: Array<{ method: string; path: string }> = [];
  for (const layer of stack) {
    if (!layer.route || typeof layer.route.path !== 'string') continue;
    for (const [m, on] of Object.entries(layer.route.methods)) if (on) out.push({ method: m.toUpperCase(), path: layer.route.path });
  }
  return out;
}

/** State-changing routes (and register GETs) lacking a register entry or an audit rule, and stale entries. */
export function controlEndpointDrift(
  routes: Array<{ method: string; path: string }>,
  register: readonly ControlEndpoint[] = CONTROL_ENDPOINTS,
  rules: Record<string, unknown> = AUDIT_RULES
): string[] {
  const problems: string[] = [];
  const key = (m: string, p: string) => `${m} ${p.toLowerCase()}`;
  const registered = new Map(register.map((e) => [key(e.method, e.path), e]));
  const publicOnes = new Set(PUBLIC_STATE_ENDPOINTS.map((e) => key(e.method, e.path)));
  const present = new Set(routes.map((r) => key(r.method, r.path)));
  for (const r of routes) {
    if (r.method === 'GET' || r.method === 'HEAD' || r.path === '*') continue;
    const k = key(r.method, r.path);
    if (publicOnes.has(k)) continue;
    const entry = registered.get(k);
    if (!entry) {
      problems.push(`${k}: endpoint de control sin entrada en CONTROL_ENDPOINTS (rol + auditoría)`);
      continue;
    }
    if (!(entry.action in rules)) problems.push(`${k}: acción ${entry.action} sin regla de auditoría`);
  }
  for (const e of register) {
    if (!present.has(key(e.method, e.path))) problems.push(`${key(e.method, e.path)}: entrada del registro sin ruta`);
  }
  return problems;
}

/** Source files whose external domains must be registered (tests and fixtures excluded). */
export function sourceFiles(root: string): Array<{ file: string; text: string }> {
  const out: Array<{ file: string; text: string }> = [];
  const walk = (dir: string) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!['node_modules', 'fixtures', 'dist', 'testing'].includes(entry.name)) walk(full); // testing/: test-only harness
        continue;
      }
      if (/\.test\.ts$/.test(entry.name)) continue;
      if (!/\.(ts|tsx|js|html|webmanifest|css)$/.test(entry.name)) continue;
      out.push({ file: path.relative(root, full).split(path.sep).join('/'), text: fs.readFileSync(full, 'utf8') });
    }
  };
  for (const dir of ['client/src', 'client/public', 'client/ciutada', 'server', 'shared', 'api']) walk(path.join(root, dir));
  const indexHtml = path.join(root, 'client/index.html');
  if (fs.existsSync(indexHtml)) out.push({ file: 'client/index.html', text: fs.readFileSync(indexHtml, 'utf8') });
  return out;
}

/** Files scanned for personal-data fields: the wire contract and the server stores. */
export const PERSONAL_DATA_SOURCES = [
  'shared/types.ts',
  'shared/citizen.ts',
  'server/webPush.ts',
  'server/compliance/audit.ts',
  // FEAT-009 R19: AIS decoding and the in-memory vessel store.
  'server/maritime/decode.ts',
  'server/maritime/store.ts',
];
