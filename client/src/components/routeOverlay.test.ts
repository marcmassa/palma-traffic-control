/** FEAT-004 T19 — both maps draw the primary route and each alternative with times and savings (R14). */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { CorridorSegment, Route } from '../../../shared/types';
import {
  ALTERNATIVE_ROUTE_COLORS,
  buildRouteOverlay,
  PRIMARY_ROUTE_COLOR,
  RouteOverlayLegend,
  RouteOverlaySvg,
  routePath,
} from './RouteOverlay';

const seg = (id: string, a: [number, number], b: [number, number]) =>
  ({ id, path: [{ lat: a[0], lng: a[1] }, { lat: b[0], lng: b[1] }] }) as CorridorSegment;
const segments = [
  seg('s-x', [39.5, 2.6], [39.5, 2.7]),
  seg('x-t', [39.5, 2.7], [39.5, 2.8]),
  seg('s-b', [39.5, 2.6], [39.6, 2.7]),
  seg('b-t', [39.6, 2.7], [39.5, 2.8]),
  seg('s-c', [39.5, 2.6], [39.4, 2.7]),
  seg('c-t', [39.4, 2.7], [39.5, 2.8]),
];
const route = (id: string, linkIds: string[], liveSec: number, name: string): Route => ({
  id,
  linkIds,
  liveSec,
  freeFlowSec: liveSec / 2,
  lengthM: 1000,
  name,
});
const selection = {
  title: 'Plan plan-1',
  primary: route('r-primary', ['s-x', 'x-t'], 900, 'Via X'),
  alternatives: [route('r-b', ['s-b', 'b-t'], 600, 'Ronda B'), route('r-c', ['s-c', 'c-t'], 780, 'Camí C')],
};

test('T19/R14: overlay lines: primary solid, alternatives dashed in distinct colours with times and savings', () => {
  const lines = buildRouteOverlay(selection, segments);
  assert.deepEqual(
    lines.map((l) => [l.routeId, l.kind, l.liveMin, l.savedMin, l.label]),
    [
      ['r-primary', 'primary', 15, 0, 'Principal · 15 min'],
      ['r-b', 'alternative', 10, 5, 'Ronda B · 10 min · ahorra 5 min'],
      ['r-c', 'alternative', 13, 2, 'Camí C · 13 min · ahorra 2 min'],
    ]
  );
  assert.equal(lines[0].color, PRIMARY_ROUTE_COLOR);
  assert.equal(lines[0].dash, '');
  assert.deepEqual(
    lines.slice(1).map((l) => l.color),
    ALTERNATIVE_ROUTE_COLORS.slice(0, 2)
  );
  assert.ok(lines.slice(1).every((l) => l.dash !== ''));
  assert.equal(new Set(lines.map((l) => l.color)).size, 3);
  // Joined geometry without repeating the shared corner point.
  assert.equal(routePath(selection.primary, segments).length, 3);
  assert.deepEqual(buildRouteOverlay(null, segments), []);
});

test('T19/R14: the vector-map layer and the shared legend render every route with its time and saving', () => {
  const lines = buildRouteOverlay(selection, segments);
  const svg = renderToStaticMarkup(
    createElement('svg', null, createElement(RouteOverlaySvg, { lines, toPoint: (p) => ({ x: p.lng * 100, y: p.lat * 100 }) }))
  );
  assert.equal((svg.match(/data-route-kind="primary"/g) ?? []).length, 1);
  assert.equal((svg.match(/data-route-kind="alternative"/g) ?? []).length, 2);
  assert.ok(svg.includes('Principal · 15 min'));
  assert.ok(svg.includes('Ronda B · 10 min · ahorra 5 min'));
  assert.ok(svg.includes('Camí C · 13 min · ahorra 2 min'));
  assert.ok(svg.includes(`stroke="${PRIMARY_ROUTE_COLOR}"`));
  assert.ok(svg.includes('stroke-dasharray="10 6"'));

  const legend = renderToStaticMarkup(createElement(RouteOverlayLegend, { title: selection.title, lines }));
  assert.ok(legend.includes('Plan plan-1'));
  for (const l of lines) assert.ok(legend.includes(l.label));
  assert.equal(renderToStaticMarkup(createElement(RouteOverlaySvg, { lines: [], toPoint: () => ({ x: 0, y: 0 }) })), '');
});
