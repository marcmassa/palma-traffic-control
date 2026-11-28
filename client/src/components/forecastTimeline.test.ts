/** FEAT-005 T25 — the client renders timeline entries and map markers for given bottlenecks (R15). */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Forecast, IntersectionNode } from '../../../shared/types';
import { ForecastTimeline, predictedBottleneckMap, timelineEntries } from './ForecastTimeline';

const node = (id: string, name: string) => ({ id, code: id.toUpperCase(), name }) as IntersectionNode;
const intersections = [node('pm-espanya', 'Plaça d’Espanya'), node('pm-arago', 'Aragó'), node('pm-reina', 'Reina')];

const forecast: Forecast = {
  createdAtIso: '2026-06-17T08:15:00+02:00',
  horizonsMin: [15, 30, 60],
  saturationByNode: {},
  bottlenecks: [
    { nodeId: 'pm-arago', onsetIso: '2026-06-17T08:42:00+02:00', onsetMin: 27, peakSaturationPct: 91, peakQueue: 64 },
    { nodeId: 'pm-espanya', onsetIso: '2026-06-17T08:20:00+02:00', onsetMin: 5, peakSaturationPct: 78.4, peakQueue: 40.2 },
  ],
  usedLiveData: false,
  wallMs: 310,
};

test('T25/R15: timeline entries are sorted by onset with names, onset time and peaks', () => {
  const entries = timelineEntries(forecast, intersections);
  assert.deepEqual(
    entries.map((e) => [e.nodeId, e.onsetLabel, e.onsetMin, e.peakSaturationPct, e.peakQueue]),
    [
      ['pm-espanya', '08:20', 5, 78, 40],
      ['pm-arago', '08:42', 27, 91, 64],
    ]
  );
  assert.equal(entries[0].name, 'Plaça d’Espanya');
  // Onset minute derived from the ISO times when onsetMin is missing.
  const derived = timelineEntries(
    { ...forecast, bottlenecks: [{ ...forecast.bottlenecks[0], onsetMin: undefined }] },
    intersections
  );
  assert.equal(derived[0].onsetMin, 27);
  assert.deepEqual(timelineEntries(undefined, intersections), []);
});

test('T25/R15: ForecastTimeline renders one entry per predicted bottleneck and the accuracy', () => {
  const html = renderToStaticMarkup(
    createElement(ForecastTimeline, {
      forecast,
      accuracy: {
        horizons: [
          { horizonMin: 15, meanAbsErrorPct: 4.2, samples: 3 },
          { horizonMin: 30, meanAbsErrorPct: null, samples: 0 },
          { horizonMin: 60, meanAbsErrorPct: null, samples: 0 },
        ],
      },
      calendar: [
        {
          id: 'c1',
          type: 'cruise',
          label: 'Tres creuers',
          startIso: '2026-06-17T09:00:00',
          endIso: '2026-06-17T13:00:00',
          originIds: ['pm-reina'],
          multiplier: 1.4,
        },
      ],
      simDateTime: '2026-06-17T08:15:30+02:00',
      dayType: 'weekday',
      intersections,
    })
  );
  assert.equal(html.match(/data-testid="forecast-entry"/g)?.length, 2);
  assert.ok(html.indexOf('Plaça d’Espanya') < html.indexOf('Aragó'), 'earliest onset first');
  assert.match(html, /08:20/);
  assert.match(html, /08:42/);
  assert.match(html, /2 cuellos de botella previstos/);
  assert.match(html, /15 min 4\.2 pp \(3\)/);
  assert.match(html, /2026-06-17 08:15/);
  assert.match(html, /Laborable/);
  assert.match(html, /Tres creuers/);

  const empty = renderToStaticMarkup(createElement(ForecastTimeline, { intersections }));
  assert.equal(empty.match(/data-testid="forecast-entry"/g), null);
  assert.match(empty, /Esperant la primera previsió/);
});

test('T25/R15: map markers map every predicted node to its onset minute', () => {
  const markers = predictedBottleneckMap(forecast);
  assert.deepEqual([...markers.entries()].sort(), [
    ['pm-arago', 27],
    ['pm-espanya', 5],
  ]);
  assert.equal(predictedBottleneckMap(undefined).size, 0);
});
