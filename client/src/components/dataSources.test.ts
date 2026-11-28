/** FEAT-008 T28 — the client shows per link the sources used, the confidence and the disputed flag (R16). */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { CorridorSegment, ProviderStatus, SuggestedIncident } from '../../../shared/types';
import { DataSourcesPanel, hasLiveData, linkAttribution } from './DataSourcesPanel';

const seg = (id: string, extra: Partial<CorridorSegment>) => ({ id, name: `Vía ${id}`, path: [], currentLoadPct: 40, ...extra }) as unknown as CorridorSegment;

test('T28/R16 attribution text lists sources, confidence and disputed flag', () => {
  assert.equal(
    linkAttribution({ liveSource: 'fused', liveSources: ['google', 'tomtom'], liveConfidence: 0.7, liveDisputed: false }),
    'En vivo: Google Routes + TomTom · confianza 70%'
  );
  assert.equal(
    linkAttribution({ liveSource: 'fused', liveSources: ['here', 'tomtom'], liveConfidence: 0.4, liveDisputed: true }),
    'En vivo: HERE + TomTom · confianza 40% · fuentes en desacuerdo'
  );
  assert.equal(linkAttribution({ liveSource: 'simulation', liveSources: [] }), 'Simulación');
  assert.equal(linkAttribution({}), '');
});

test('T28/R16/R13/R14 DataSourcesPanel renders providers, per-link attribution and suggestions', () => {
  const providers: ProviderStatus[] = [
    { id: 'google', status: 'ok', requestsToday: 40, dailyLimit: 4000, lastSuccessIso: '2026-11-28T10:00:00Z' },
    { id: 'tomtom', status: 'disabled', requestsToday: 0, dailyLimit: 0 },
  ];
  const segments = [
    seg('a', { liveSource: 'fused', liveSources: ['google', 'here'], liveConfidence: 0.38, liveDisputed: true }),
    seg('b', { liveSource: 'simulation', liveSources: [] }),
  ];
  const suggestedIncidents: SuggestedIncident[] = [
    { id: 'sug-1', source: 'dgt', externalId: '1', linkId: 'a', type: 'closure', capacityFactor: 0, description: 'Calzada cortada en Ma-15', observedAtIso: '2026-11-28T10:00:00Z' },
  ];
  const html = renderToStaticMarkup(createElement(DataSourcesPanel, { providers, segments, suggestedIncidents }));
  assert.match(html, /Google Routes/);
  assert.match(html, /Desactivado/);
  assert.match(html, /Vía a/);
  assert.match(html, /confianza 38%/);
  assert.match(html, /fuentes en desacuerdo/);
  assert.match(html, /1 en desacuerdo/);
  assert.ok(!html.includes('data-link="b"'), 'simulation links are not listed as live');
  assert.match(html, /Calzada cortada en Ma-15/);
  assert.match(html, /Confirmar/);
  assert.ok(!html.includes('Sin datos en vivo'));

  const offline = renderToStaticMarkup(createElement(DataSourcesPanel, { segments: [segments[1]] }));
  assert.match(offline, /Sin datos en vivo/);
  assert.equal(hasLiveData([segments[1]]), false);
});
