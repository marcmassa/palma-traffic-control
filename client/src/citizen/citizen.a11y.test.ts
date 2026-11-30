/**
 * FEAT-010 citizen page in jsdom: T15 (R3), T19 (R7), T21 (R10), T22 (R11),
 * T24 (R13), T25 (R14), T26 (R15).
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import type { CitizenTrafficState } from '../../../shared/citizen';
import { CITIZEN_KPI_DISCLOSURE, CONSENT_POLICY_VERSION, SIMULATION_DISCLOSURE } from '../../../shared/compliance';
import { createPage, runAxe, tabbable, type PageEnv } from '../testing/jsdomEnv';

const STATE: CitizenTrafficState = {
  advisories: [],
  googleLiveSegments: 1,
  googleTrafficSyncedAt: '08:00',
  kpis: { activeBottlenecks: 1, avgWaitSeconds: 30, networkSaturationPct: 50 },
  kpiSource: 'simulation',
  segments: [
    { id: 'a', name: 'Via Cintura', scope: 'urban', path: [{ lat: 39.57, lng: 2.63 }, { lat: 39.58, lng: 2.64 }], currentLoadPct: 70, travelTimeSec: 300, googleRestricted: true },
    { id: 'b', name: 'Ma-13', scope: 'island', path: [{ lat: 39.6, lng: 2.7 }, { lat: 39.7, lng: 2.8 }], currentLoadPct: 30, travelTimeSec: 600 },
  ],
  attributions: ['google', 'open-meteo'],
};

interface Harness {
  env: PageEnv;
  act: (fn: () => void | Promise<void>) => Promise<void>;
  click: (el: Element) => Promise<void>;
  key: (el: Element, key: string, shift?: boolean) => Promise<void>;
  button: (text: RegExp) => HTMLButtonElement | undefined;
  unmount: () => Promise<void>;
}

async function renderCitizen(opts: { notifications?: { request: () => Promise<NotificationPermission> }; consent?: string } = {}): Promise<Harness> {
  const env = createPage({
    fetchJson: (url) => (url.endsWith('/api/citizen/state') ? STATE : url.endsWith('/api/citizen') ? { pushPublicKey: null } : undefined),
    beforeScripts: (win) => {
      if (opts.consent) win.localStorage.setItem('proxffic_consent', opts.consent);
      if (opts.notifications) {
        const N = { permission: 'default', requestPermission: opts.notifications.request, maxActions: 0 };
        Object.defineProperty(win, 'Notification', { value: N, configurable: true });
        Object.defineProperty(win.navigator, 'serviceWorker', {
          value: { register: async () => null, addEventListener() {}, removeEventListener() {} },
          configurable: true,
        });
      }
    },
  });
  if (opts.consent) env.storageWrites.length = 0;
  const React = await import('react');
  const { act, createElement } = React;
  // The test runner compiles JSX with the classic runtime (React.createElement).
  (globalThis as Record<string, unknown>).React = React;
  const { createRoot } = await import('react-dom/client');
  const { CitizenApp } = await import('./CitizenApp');
  const root = createRoot(env.window.document.getElementById('root')!);
  const flush = async () => {
    for (let i = 0; i < 5; i++) await act(async () => void (await new Promise((r) => setTimeout(r, 0))));
  };
  await act(async () => root.render(createElement(CitizenApp)));
  await flush();
  const doc = env.window.document;
  return {
    env,
    act: async (fn) => {
      await act(async () => void (await fn()));
      await flush();
    },
    click: async (el) => {
      await act(async () => void el.dispatchEvent(new env.window.MouseEvent('click', { bubbles: true })));
      await flush();
    },
    key: async (el, key, shift = false) => {
      await act(async () => void el.dispatchEvent(new env.window.KeyboardEvent('keydown', { key, shiftKey: shift, bubbles: true })));
    },
    button: (text) => [...doc.querySelectorAll('button')].find((b) => text.test(b.textContent ?? '')),
    unmount: async () => {
      await act(async () => root.unmount());
      env.cleanup();
    },
  };
}

const ORIGIN = 'https://proxffic.test';

test('T21/R10: before consent, no third-party request and no browser storage write', async () => {
  const h = await renderCitizen();
  try {
    const doc = h.env.window.document;
    assert.ok(doc.querySelector('[data-compliance="consent-banner"]'), 'banner shown on first visit');
    assert.ok(doc.querySelector('.cz-status'), 'the page works before any choice');
    assert.deepEqual(h.env.requests.filter((u) => !u.startsWith(ORIGIN)), []);
    assert.deepEqual(h.env.fetches.filter((u) => /^https?:/.test(u) && !u.startsWith(ORIGIN)), []);
    for (const el of doc.querySelectorAll('script[src], link[href], img[src], iframe[src]')) {
      const src = el.getAttribute('src') ?? el.getAttribute('href') ?? '';
      assert.ok(!/^https?:/.test(src) || src.startsWith(ORIGIN), `no third-party element: ${src}`);
    }
    assert.deepEqual(h.env.storageWrites, [], 'nothing stored before the choice');

    const { loadThirdPartyScript } = await import('./consent/loaders');
    assert.equal(loadThirdPartyScript('https://cdn.example.com/x.js', doc), false, 'gated loader refuses');
    assert.equal(doc.querySelector('script[src="https://cdn.example.com/x.js"]'), null);

    await h.click(h.button(/Solo imprescindibles/)!);
    assert.deepEqual(h.env.storageWrites, ['local:proxffic_consent'], 'only the consent record');
    assert.equal(loadThirdPartyScript('https://cdn.example.com/x.js', doc), false, 'essential only still refuses');
  } finally {
    await h.unmount();
  }
});

test('T22/R11: the choice is stored with time and version, changeable from a permanent link, withdrawals kept', async () => {
  const h = await renderCitizen();
  try {
    const doc = h.env.window.document;
    await h.click(h.button(/Permitir contenidos de terceros/)!);
    const rec = JSON.parse(h.env.window.localStorage.getItem('proxffic_consent')!);
    assert.equal(rec.version, CONSENT_POLICY_VERSION);
    assert.ok(Number.isFinite(Date.parse(rec.atIso)));
    assert.equal(rec.categories.thirdParty, true);
    assert.equal(doc.querySelector('[data-compliance="consent-banner"]'), null, 'banner closed');

    const link = doc.querySelector('[data-compliance="consent-settings"]');
    assert.ok(link, 'permanent settings link');
    await h.click(link!);
    assert.ok(doc.querySelector('[data-compliance="consent-banner"]'), 'settings reopen');
    await h.click(h.button(/Solo imprescindibles/)!);
    const withdrawn = JSON.parse(h.env.window.localStorage.getItem('proxffic_consent')!);
    assert.equal(withdrawn.categories.thirdParty, false);
    assert.equal(withdrawn.history.at(-1).categories.thirdParty, true, 'earlier choice kept');
  } finally {
    await h.unmount();
  }
  // Every legal page links to the settings too.
  for (const page of ['privacidad', 'accesibilidad', 'avisolegal']) {
    const html = fs.readFileSync(path.resolve(import.meta.dirname, `../../public/legal/${page}.html`), 'utf8');
    assert.match(html, /href="\/ciutada\/\?consentimiento=1"/, page);
  }
});

test('T22/R11: a stored choice for the current policy version is respected (no banner); an old version asks again', async () => {
  const stored = JSON.stringify({ version: CONSENT_POLICY_VERSION, atIso: '2026-11-28T10:00:00.000Z', categories: { thirdParty: false } });
  const h = await renderCitizen({ consent: stored });
  try {
    assert.equal(h.env.window.document.querySelector('[data-compliance="consent-banner"]'), null);
  } finally {
    await h.unmount();
  }
  const old = await renderCitizen({ consent: JSON.stringify({ version: '2020-01-01', atIso: '2020-01-01T00:00:00Z', categories: { thirdParty: true } }) });
  try {
    assert.ok(old.env.window.document.querySelector('[data-compliance="consent-banner"]'));
  } finally {
    await old.unmount();
  }
});

test('T19/R7: the browser permission is requested only after the privacy notice is acknowledged', async () => {
  let asked = 0;
  const h = await renderCitizen({
    notifications: { request: async () => (asked++, 'denied') },
    consent: JSON.stringify({ version: CONSENT_POLICY_VERSION, atIso: '2026-11-28T10:00:00.000Z', categories: { thirdParty: false } }),
  });
  try {
    const doc = h.env.window.document;
    await h.click(h.button(/Activar avisos/)!);
    const dialog = doc.querySelector('[data-compliance="push-notice"]');
    assert.ok(dialog, 'notice shown');
    assert.equal(asked, 0, 'no prompt yet');
    for (const k of ['controller', 'purpose', 'legal-basis', 'retention', 'recipients', 'rights']) {
      assert.ok(dialog!.querySelector(`[data-notice="${k}"]`)?.textContent?.trim(), `notice has ${k}`);
    }
    assert.match(dialog!.querySelector('[data-notice="recipients"]')!.textContent!, /servicio push/);
    assert.ok(dialog!.querySelector('a[href="/legal/privacidad.html"]'), 'link to the full notice');

    await h.click(h.button(/Ahora no/)!);
    assert.equal(asked, 0, 'cancel: never prompted');
    assert.equal(doc.querySelector('[data-compliance="push-notice"]'), null);

    await h.click(h.button(/Activar avisos/)!);
    await h.click(doc.querySelector('[data-compliance="push-notice-accept"]')!);
    assert.equal(asked, 1, 'prompt after acceptance');
  } finally {
    await h.unmount();
  }
  const { requestPermissionAfterNotice } = await import('./notifications');
  const order: string[] = [];
  await requestPermissionAfterNotice(
    async () => (order.push('notice'), true),
    async () => (order.push('prompt'), 'granted')
  );
  assert.deepEqual(order, ['notice', 'prompt']);
});

test('T15/R3 + T24/R13: simulation disclosure and provider attributions on the citizen page', async () => {
  const h = await renderCitizen();
  try {
    const doc = h.env.window.document;
    const disclosure = doc.querySelector('[data-compliance="simulation-disclosure"]');
    assert.ok(disclosure?.textContent?.includes(SIMULATION_DISCLOSURE.replace(/^Simulación: /, '')));
    const providers = [...doc.querySelectorAll('[data-compliance="attributions"] [data-provider]')].map((li) => li.getAttribute('data-provider'));
    assert.deepEqual(providers, ['google', 'open-meteo']);
    assert.match(doc.querySelector('[data-provider="open-meteo"]')!.textContent!, /CC BY 4\.0/);
    // R12 on the citizen map: the Google-fed link is drawn neutral.
    const strokes = [...doc.querySelectorAll('polyline.cz-map-road')].map((p) => p.getAttribute('stroke'));
    assert.ok(strokes.includes('#64748b'));
  } finally {
    await h.unmount();
  }
});

test('D10-2/R12: the road list shows no Google-derived level, colour or time for a Google-fed link ("sin dato")', async () => {
  const h = await renderCitizen();
  try {
    const doc = h.env.window.document;
    const rows = [...doc.querySelectorAll('.cz-roads li')];
    const google = rows.find((li) => li.querySelector('.cz-road-name')?.textContent === 'Via Cintura');
    assert.ok(google, 'the Google-fed link is listed');
    const text = google!.querySelector('.cz-road-state')!.textContent!;
    assert.equal(text, 'sin dato');
    assert.doesNotMatch(text, /5 min|Fluido|Denso|Retenciones/);
    const dot = google!.querySelector<HTMLElement>('.cz-road-dot')!;
    assert.match(dot.style.background, /#64748b|rgb\(100, 116, 139\)/, 'neutral colour, not the load colour');
    const other = rows.find((li) => li.querySelector('.cz-road-name')?.textContent === 'Ma-13')!;
    assert.match(other.querySelector('.cz-road-state')!.textContent!, /Fluido · 10 min/);
    assert.ok(rows.at(-1) === google, 'a link without a value is listed last, not ranked by its Google load');
  } finally {
    await h.unmount();
  }
});

test('R12 (decision 2026-11-29 b): the network figures are labelled model estimates, never "real Google traffic"', async () => {
  const h = await renderCitizen();
  try {
    const doc = h.env.window.document;
    const note = doc.querySelector('[data-compliance="citizen-kpi-source"]');
    assert.equal(note?.textContent, CITIZEN_KPI_DISCLOSURE);
    const source = doc.querySelector('.cz-status-source')!.textContent!;
    assert.equal(source, 'Estimación del modelo de tráfico de la red', 'Google live segments exist, but the KPIs are not theirs');
    assert.doesNotMatch(doc.querySelector('.cz-status')!.textContent!, /Google/);
  } finally {
    await h.unmount();
  }
});

test('T25/R14: axe-core finds 0 WCAG 2.1 AA violations (banner, page, dialog) and every control is keyboard-operable', async () => {
  let asked = 0;
  const h = await renderCitizen({ notifications: { request: async () => (asked++, 'default') } });
  try {
    const doc = h.env.window.document;
    assert.deepEqual(await runAxe(h.env), [], 'with the consent banner');
    await h.click(h.button(/Solo imprescindibles/)!);
    assert.deepEqual(await runAxe(h.env), [], 'page');

    // Keyboard: interactive elements are native, none has a positive tabindex.
    for (const el of doc.querySelectorAll('[role="button"], [onclick]')) assert.equal(el.tagName, 'BUTTON');
    for (const el of doc.querySelectorAll('[tabindex]')) assert.ok(Number(el.getAttribute('tabindex')) <= 0);
    const reachable = tabbable(doc).map((el) => el.textContent?.trim());
    for (const label of ['Activar avisos', 'Palma', 'Mallorca', 'Preferencias de privacidad', 'Privacidad', 'Accesibilidad']) {
      assert.ok(reachable.some((t) => t?.includes(label)), `${label} reachable by Tab`);
    }

    // Dialog: focus inside, Tab trapped, Escape closes without prompting.
    await h.click(h.button(/Activar avisos/)!);
    const dialog = doc.querySelector('[data-compliance="push-notice"]')!;
    assert.deepEqual(await runAxe(h.env), [], 'with the notice dialog');
    const inside = [...dialog.querySelectorAll<HTMLElement>('a[href], button')];
    assert.ok(dialog.contains(doc.activeElement), 'focus moved into the dialog');
    inside.at(-1)!.focus();
    await h.key(doc.activeElement!, 'Tab');
    assert.equal(doc.activeElement, inside[0], 'Tab wraps to the first control');
    await h.key(doc.activeElement!, 'Escape');
    await h.act(() => {});
    assert.equal(doc.querySelector('[data-compliance="push-notice"]'), null);
    assert.equal(asked, 0);

    // The check is live: an unlabeled image is reported.
    const img = doc.createElement('img');
    img.setAttribute('src', '/ciutada/icon-192.png');
    doc.body.appendChild(img);
    assert.ok((await runAxe(h.env)).some((v) => v.id === 'image-alt'));
  } finally {
    await h.unmount();
  }
});

test('T26/R15: the accessibility statement is linked and has the RD 1112/2018 sections; legal pages pass axe', async () => {
  const h = await renderCitizen();
  try {
    assert.ok(h.env.window.document.querySelector('a[href="/legal/accesibilidad.html"]'));
  } finally {
    await h.unmount();
  }
  const dir = path.resolve(import.meta.dirname, '../../public/legal');
  const statement = fs.readFileSync(path.join(dir, 'accesibilidad.html'), 'utf8');
  for (const id of ['situacion', 'contenido-no-accesible', 'preparacion', 'contacto', 'reclamacion']) {
    assert.match(statement, new RegExp(`id="${id}"`), id);
  }
  assert.match(statement, /parcialmente conforme/);
  assert.match(statement, /RD 1112\/2018|Real Decreto 1112\/2018/);
  for (const page of ['privacidad', 'accesibilidad', 'avisolegal']) {
    const html = fs.readFileSync(path.join(dir, `${page}.html`), 'utf8');
    assert.match(html, /lang="ca"/, `${page} has a Catalan section`);
    assert.match(html, /data-compliance="simulation-disclosure"/, `${page} discloses the simulation`);
    const env = createPage({ url: `https://proxffic.test/legal/${page}.html` });
    try {
      env.window.document.documentElement.innerHTML = new JSDOM(html).window.document.documentElement.innerHTML;
      env.window.document.documentElement.setAttribute('lang', 'es');
      assert.deepEqual(await runAxe(env), [], page);
    } finally {
      env.cleanup();
    }
  }
});
