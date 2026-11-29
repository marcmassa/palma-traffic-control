/** FEAT-012 T7/T16 — the comparison view shows delay inside / outside the congested area (R9) and the R8 bar. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { PlanGroup, RunMetrics } from '../../../shared/types';
import { comparisonRows, describeAction, PlanComparison } from './PlanComparison';

const m = (score: number): RunMetrics => ({ delayVehH: score, originQueueVehH: 0, score, avgWaitSec: 60, peakQueue: 50, throughputVehH: 2000 });

const group: PlanGroup = {
  bottleneckNodeId: 'pm-espanya',
  evaluatedAtIso: '2026-06-17T08:20:00+02:00',
  evaluatedAtSimSec: 300,
  horizonMin: 30,
  baseline: m(100),
  baselineArea: { areaDelayVehH: 70, outsideDelayVehH: 30 },
  areaNodeIds: ['pm-espanya', 'pm-reina'],
  areaDiversionReason: 'ok',
  candidates: [
    {
      id: 'pm-espanya:area~300',
      bottleneckNodeId: 'pm-espanya',
      label: 'Desvío alrededor del área',
      kind: 'diversion',
      actions: [{ kind: 'diversion', planId: 'plan-1', areaBottleneckId: 'pm-espanya' }],
      startIso: '2026-06-17T08:20:00+02:00',
      durationMin: 30,
      areaNodeIds: ['pm-espanya', 'pm-reina'],
    },
  ],
  results: [
    {
      planId: 'pm-espanya:area~300',
      metrics: m(90),
      improvementPct: 10,
      recommended: false,
      rank: 1,
      areaDelayVehH: 55.04,
      outsideDelayVehH: 34.96,
      vsBestNonDiversionPct: 1.2,
    },
  ],
  wallMs: 900,
  truncated: false,
};

test('T16/R9: rows carry the area and outside delay and the gain over the best non-diversion plan', () => {
  const [row] = comparisonRows(group);
  assert.equal(row.areaDelayVehH, 55.04);
  assert.equal(row.outsideDelayVehH, 34.96);
  assert.equal(row.vsBestNonDiversionPct, 1.2);
  assert.equal(describeAction(group.candidates[0].actions[0]), 'Desvío por PMV alrededor del área congestionada de pm-espanya');
  const html = renderToStaticMarkup(createElement(PlanComparison, { planner: { groups: [group], scheduled: [], active: [], recent: [] }, intersections: [] }));
  assert.match(html, /Área \/ fuera veh·h/);
  assert.match(html, /70 \/ 30/); // baseline split
  assert.match(html, /55 \/ 35/); // candidate split
  assert.match(html, /\+1.2 % vs mejor sin desvío/);
  assert.match(html, /área congestionada: 2 nodos/);
});
