import type express from 'express';
import { SurgeValidationError } from '../demand/calendar.js';
import { parseSimIso } from '../time/simClock.js';
import type { PalmaTrafficEngine } from '../trafficEngine.js';
import type { ForecastScheduler } from './scheduler.js';

/** Commands that do not change demand, signals, panels or incidents (R10). */
const NOT_DIRTY_PREFIXES = ['/api/forecast', '/api/sim/control', '/api/citizen', '/api/autopilot'];

/**
 * Marks the forecast dirty after every successful operator command (R10).
 * Install before the command routes so it sees every request.
 */
export function forecastDirtyMiddleware(scheduler: () => ForecastScheduler | undefined): express.RequestHandler {
  return (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS') {
      const path = req.path;
      if (path.startsWith('/api/') && !NOT_DIRTY_PREFIXES.some((p) => path.startsWith(p))) {
        res.on('finish', () => {
          if (res.statusCode < 400) scheduler()?.markDirty();
        });
      }
    }
    next();
  };
}

export interface ForecastRoutesOptions {
  engine: PalmaTrafficEngine;
  scheduler: ForecastScheduler;
  broadcast(): void;
}

/** `/api/clock`, `/api/calendar`, `/api/forecast` (R6, R7, R9, R10). */
export function registerForecastRoutes(app: express.Express, opts: ForecastRoutesOptions): void {
  const { engine, scheduler, broadcast } = opts;
  const clockBody = () => ({
    iso: engine.getSimDateTime(),
    dayType: engine.getState().dayType,
  });

  app.get('/api/clock', (_req, res) => {
    res.json(clockBody());
  });

  app.post('/api/clock', (req, res) => {
    const iso = (req.body ?? {}).iso;
    const target = parseSimIso(iso);
    if (!Number.isFinite(target)) {
      res.status(400).json({ error: 'iso debe ser una fecha ISO-8601 válida' });
      return;
    }
    // Any jump (backwards or forwards) breaks the forecast/measurement alignment:
    // pending forecasts would be scored against the wrong moment (D5-2), so reset.
    const before = engine.getSimMs();
    engine.setClock(iso as string);
    if (engine.getSimMs() !== before) scheduler.resetAccuracy();
    broadcast();
    res.json(clockBody());
  });

  app.get('/api/calendar', (_req, res) => {
    res.json({ calendar: engine.getCalendar() });
  });

  app.post('/api/calendar', (req, res) => {
    try {
      const surge = engine.addSurge(req.body);
      broadcast();
      res.status(201).json({ surge, calendar: engine.getCalendar() });
    } catch (err) {
      if (err instanceof SurgeValidationError) {
        res.status(400).json({ error: err.message });
      } else if (err instanceof RangeError) {
        res.status(409).json({ error: err.message });
      } else {
        throw err;
      }
    }
  });

  app.delete('/api/calendar/:id', (req, res) => {
    if (!engine.removeSurge(req.params.id)) {
      res.status(404).json({ error: 'Evento no encontrado' });
      return;
    }
    broadcast();
    res.json({ calendar: engine.getCalendar() });
  });

  app.get('/api/forecast', (_req, res) => {
    const forecast = scheduler.latest;
    if (!forecast) {
      res.status(404).json({ error: 'Todavía no hay previsión' });
      return;
    }
    res.json({ forecast, accuracy: scheduler.accuracy.summary() });
  });

  app.post('/api/forecast', (_req, res) => {
    const forecast = scheduler.runNow();
    broadcast();
    res.json({ forecast, accuracy: scheduler.accuracy.summary() });
  });
}
