/** FEAT-006 T14 — the comparison view renders actions, metrics and deltas against the baseline (R6). */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { IntersectionNode, PlanGroup, PlannerState, RunMetrics } from '../../../shared/types';
import { comparisonRows, describeAction, PlanComparison } from './PlanComparison';

const m = (score: number, extra: Partial<RunMetrics> = {}): RunMetrics => ({
  delayVehH: score,
  originQueueVehH: 2,
  score,
  avgWaitSec: 60,
  peakQueue: 120,
  throughputVehH: 3000,
  ...extra,
});

const group: PlanGroup = {
  bottleneckNodeId: 'pm-arago',
  evaluatedAtIso: '2026-06-17T08:20:00+02:00',
  evaluatedAtSimSec: 300,
  horizonMin: 30,
  baseline: m(100),
  candidates: [
    {
      id: 'pm-arago:meter-20~300',
      bottleneckNodeId: 'pm-arago',
      label: 'Regulación de acceso en ISL-MARRATXI',
      kind: 'metering',
      actions: [{ kind: 'metering', originId: 'local:isl-marratxi:0', maxVehPerMin: 22.4 }],
      startIso: '2026-06-17T08:20:00+02:00',
      durationMin: 30,
    },
    {
      id: 'pm-arago:wave:arago-manacor~300',
      bottleneckNodeId: 'pm-arago',
      label: 'Onda verde Aragó',
      kind: 'green-wave',
      actions: [{ kind: 'green-wave', corridorId: 'arago-manacor' }],
      startIso: '2026-06-17T08:20:00+02:00',
      durationMin: 30,
    },
  ],
  results: [
    { planId: 'pm-arago:wave:arago-manacor~300', metrics: m(103, { avgWaitSec: 66, throughputVehH: 2950 }), improvementPct: -3, recommended: false, rank: 2 },
    { planId: 'pm-arago:meter-20~300', metrics: m(88, { avgWaitSec: 51, peakQueue: 100, originQueueVehH: 6, throughputVehH: 3100 }), improvementPct: 12, recommended: true, rank: 1 },
  ],
  wallMs: 1500,
  truncated: false,
};

const intersections = [{ id: 'pm-arago', code: 'PM-ARAGO', name: 'Aragó' } as IntersectionNode];

test('T14/R6: comparison rows carry actions, metrics and deltas vs the baseline, in rank order', () => {
  const rows = comparisonRows(group, intersections);
  assert.deepEqual(
    rows.map((r) => [r.rank, r.planId, r.recommended]),
    [
      [1, 'pm-arago:meter-20~300', true],
      [2, 'pm-arago:wave:arago-manacor~300', false],
    ]
  );
  assert.deepEqual(rows[0].delta, { score: -12, delayVehH: -12, originQueueVehH: 4, avgWaitSec: -9, peakQueue: -20, throughputVehH: 100 });
  assert.deepEqual(rows[0].actions, ['Regular local:isl-marratxi:0 a 22.4 veh/min']);
  assert.equal(rows[1].delta.score, 3);
  assert.equal(
    describeAction({ kind: 'signal-plan', nodeId: 'pm-arago', greens: { 'pm-arago-p0': 40 }, flush: true }, () => 'PM-ARAGO'),
    'Descarga rápida en PM-ARAGO (p0 40s)'
  );
});

test('T14/R6: PlanComparison renders the baseline, each candidate with its actions, metrics and deltas', () => {
  const planner: PlannerState = { groups: [group], scheduled: [], active: [], recent: [] };
  const html = renderToStaticMarkup(
    createElement(PlanComparison, {
      planner,
      intersections,
      simDateTime: '2026-06-17T08:20:00+02:00',
      onApprove: () => undefined,
      onSchedule: () => undefined,
    })
  );
  assert.match(html, /No hacer nada/);
  assert.equal((html.match(/data-testid="plan-row"/g) ?? []).length, 2);
  assert.match(html, /Regulación de acceso en ISL-MARRATXI/);
  assert.match(html, /Regular local:isl-marratxi:0 a 22.4 veh\/min/);
  assert.match(html, /recomendado/);
  assert.match(html, /no recomendado/);
  assert.match(html, /-12 \(-12 %\)/); // score delta and improvement
  assert.match(html, /51s \(-9\)/); // average wait vs baseline
  assert.match(html, /Aprobar/);
  assert.match(html, /Programar/);
  assert.match(html, /Aragó/);
  const empty = renderToStaticMarkup(createElement(PlanComparison, { intersections }));
  assert.match(empty, /Sin cuellos de botella previstos/);
});
