/**
 * FEAT-010 test harness (not bundled): a jsdom page with a request spy and a
 * storage spy, where client components render with React and axe-core runs.
 */
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { JSDOM, requestInterceptor } from 'jsdom';

export interface PageEnv {
  dom: JSDOM;
  window: Window & typeof globalThis;
  /** Every subresource the page tried to load (scripts, styles, images, frames). */
  requests: string[];
  /** Every fetch() the page made. */
  fetches: string[];
  /** Every browser storage write: `local:<key>`, `session:<key>`, `cookie:<value>`. */
  storageWrites: string[];
  cleanup(): void;
}

const GLOBAL_KEYS = [
  'window', 'document', 'navigator', 'localStorage', 'sessionStorage', 'HTMLElement', 'Element', 'Node',
  'Event', 'KeyboardEvent', 'MouseEvent', 'MutationObserver', 'getComputedStyle', 'requestAnimationFrame',
  'cancelAnimationFrame', 'DOMParser', 'SVGElement', 'NodeFilter', 'fetch', 'location', 'HTMLButtonElement',
  'HTMLAnchorElement', 'HTMLInputElement', 'IS_REACT_ACT_ENVIRONMENT', 'Notification', 'DOMPoint',
] as const;

export function createPage(opts: {
  url?: string;
  fetchJson?: (url: string) => unknown;
  beforeScripts?: (win: Window & typeof globalThis) => void;
} = {}): PageEnv {
  const requests: string[] = [];
  const fetches: string[] = [];
  const storageWrites: string[] = [];
  const dom = new JSDOM('<!doctype html><html lang="es"><head><title>Proxffic</title></head><body><div id="root"></div></body></html>', {
    url: opts.url ?? 'https://proxffic.test/ciutada/',
    pretendToBeVisual: true,
    // Request spy: every subresource is recorded and answered locally (never reaches the network).
    resources: {
      interceptors: [
        requestInterceptor((request) => {
          requests.push(request.url);
          return Promise.resolve(new Response('', { status: 204 }));
        }),
      ],
    },
    runScripts: 'outside-only',
  });
  const win = dom.window as unknown as Window & typeof globalThis;

  const proto = win.Storage.prototype;
  const setItem = proto.setItem;
  proto.setItem = function (this: Storage, key: string, value: string) {
    storageWrites.push(`${this === win.localStorage ? 'local' : 'session'}:${key}`);
    setItem.call(this, key, value);
  };
  const cookieDesc = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Object.getPrototypeOf(win.document)), 'cookie');
  Object.defineProperty(win.document, 'cookie', {
    get: () => cookieDesc?.get?.call(win.document) ?? '',
    set: (v: string) => {
      storageWrites.push(`cookie:${v}`);
      cookieDesc?.set?.call(win.document, v);
    },
  });

  const fakeFetch = async (input: RequestInfo | URL, _init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    fetches.push(url);
    const body = opts.fetchJson?.(url);
    return new Response(body === undefined ? '{}' : JSON.stringify(body), {
      status: body === undefined ? 404 : 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };
  (win as unknown as { fetch: typeof fetch }).fetch = fakeFetch as typeof fetch;
  opts.beforeScripts?.(win);

  const previous = new Map<string, PropertyDescriptor | undefined>();
  const domClasses = Object.getOwnPropertyNames(win).filter((k) => /^(HTML|SVG)\w*Element$|^(ResizeObserver|IntersectionObserver|DOMRect)$/.test(k));
  const g = globalThis as Record<string, unknown>;
  for (const key of [...GLOBAL_KEYS, ...domClasses.filter((k) => !(GLOBAL_KEYS as readonly string[]).includes(k))]) {
    previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    const value = key === 'window' ? win : key === 'IS_REACT_ACT_ENVIRONMENT' ? true : (win as unknown as Record<string, unknown>)[key];
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  void g;

  return {
    dom,
    window: win,
    requests,
    fetches,
    storageWrites,
    cleanup() {
      for (const [key, desc] of previous) {
        if (desc) Object.defineProperty(globalThis, key, desc);
        else delete (globalThis as Record<string, unknown>)[key];
      }
      dom.window.close();
    },
  };
}

/** Runs axe-core inside the page; returns the WCAG 2.1 A/AA violations. */
export async function runAxe(env: PageEnv): Promise<Array<{ id: string; nodes: number; help: string }>> {
  const require = createRequire(import.meta.url);
  const source = fs.readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');
  env.window.eval(source);
  const axe = (env.window as unknown as { axe: { run: (ctx: unknown, opts: unknown) => Promise<{ violations: Array<{ id: string; help: string; nodes: unknown[] }> }> } }).axe;
  const result = await axe.run(env.window.document, {
    runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] },
    // jsdom has no layout: contrast is computed from CSS in a real browser only.
    rules: { 'color-contrast': { enabled: false } },
  });
  // Array.from: a Node-realm array (the page's arrays have another prototype).
  return Array.from(result.violations, (v) => ({ id: v.id, nodes: v.nodes.length, help: v.help }));
}

/** Elements a keyboard user can reach with Tab, in document order. */
export function tabbable(doc: Document): HTMLElement[] {
  const sel = 'a[href], button:not([disabled]), input:not([disabled]), select, textarea, summary, [tabindex]';
  return [...doc.querySelectorAll<HTMLElement>(sel)].filter((el) => el.getAttribute('tabindex') !== '-1');
}
