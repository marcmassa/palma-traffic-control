/**
 * REST endpoints of route guidance (FEAT-004): routes, diversion plans and
 * incidents. Validation follows the FEAT-007 zod helpers (400 with field paths).
 */
import type { Express } from 'express';
import { z } from 'zod';
import { checkRequest } from '../http/validate.js';
import type { PalmaTrafficEngine } from '../trafficEngine.js';

export interface RoutingRoutesOptions {
  engine: PalmaTrafficEngine;
  /** Called after every state change (broadcast, autopilot cooldown). */
  onChange: () => void;
}

const id = z.string().min(1).max(120);

export const ROUTING_SCHEMAS = {
  routes: {
    query: z.object({
      from: id,
      to: id,
      k: z.coerce.number().int().min(1).max(5).default(3),
    }),
  },
  createPlan: { body: z.object({ targetLinkId: id }) },
  planAction: { params: z.object({ id }) },
  createIncident: {
    body: z.object({
      linkId: id,
      type: z.enum(['closure', 'capacity']),
      capacityFactor: z.number().min(0).max(1).optional(),
      durationMin: z.number().min(0).max(7 * 24 * 60).optional(),
    }),
  },
  incidentAction: { params: z.object({ id }) },
};

export function registerRoutingRoutes(app: Express, { engine, onChange }: RoutingRoutesOptions): void {
  app.get('/api/routes', (req, res) => {
    if (!checkRequest(ROUTING_SCHEMAS.routes, req, res, 'Consulta de rutas inválida')) return;
    const query = ROUTING_SCHEMAS.routes.query.parse(req.query);
    if (!engine.hasNode(query.from) || !engine.hasNode(query.to)) {
      res.status(404).json({ error: 'Nodo de origen o destino no encontrado' });
      return;
    }
    res.json(engine.getRoutes(query.from, query.to, query.k));
  });

  app.post('/api/plans', (req, res) => {
    if (!checkRequest(ROUTING_SCHEMAS.createPlan, req, res, 'Petición de plan inválida')) return;
    const { targetLinkId } = req.body as { targetLinkId: string };
    if (!engine.hasLink(targetLinkId)) {
      res.status(404).json({ error: 'Corredor no encontrado' });
      return;
    }
    res.json(engine.createPlan(targetLinkId));
  });

  app.post('/api/plans/:id/apply', (req, res) => {
    if (!checkRequest(ROUTING_SCHEMAS.planAction, req, res)) return;
    const result = engine.applyPlan(req.params.id);
    if (result === 'not-found') {
      res.status(404).json({ error: 'Plan de desvío no encontrado' });
      return;
    }
    if (result === 'stale') {
      res.status(409).json({ error: 'plan-stale' });
      return;
    }
    onChange();
    res.json(engine.getState());
  });

  app.post('/api/plans/:id/revert', (req, res) => {
    if (!checkRequest(ROUTING_SCHEMAS.planAction, req, res)) return;
    const result = engine.revertPlan(req.params.id);
    if (result === 'not-found') {
      res.status(404).json({ error: 'Plan de desvío no encontrado' });
      return;
    }
    if (result === 'not-applied') {
      res.status(409).json({ error: 'plan-not-applied' });
      return;
    }
    onChange();
    res.json(engine.getState());
  });

  app.get('/api/incidents', (_req, res) => {
    res.json(engine.getIncidents());
  });

  app.post('/api/incidents', (req, res) => {
    if (!checkRequest(ROUTING_SCHEMAS.createIncident, req, res, 'Incidencia inválida')) return;
    const body = req.body as z.infer<typeof ROUTING_SCHEMAS.createIncident.body>;
    if (body.type === 'capacity' && body.capacityFactor === undefined) {
      res.status(400).json({
        error: 'Incidencia inválida',
        issues: [{ path: 'body.capacityFactor', message: 'Required for type capacity' }],
      });
      return;
    }
    if (!engine.hasLink(body.linkId)) {
      res.status(404).json({ error: 'Corredor no encontrado' });
      return;
    }
    const incident = engine.createIncident({
      linkId: body.linkId,
      type: body.type,
      capacityFactor: body.capacityFactor ?? 0,
      durationMin: body.durationMin,
      source: 'operator',
    });
    onChange();
    res.status(201).json(incident);
  });

  app.delete('/api/incidents/:id', (req, res) => {
    if (!checkRequest(ROUTING_SCHEMAS.incidentAction, req, res)) return;
    if (!engine.removeIncident(req.params.id)) {
      res.status(404).json({ error: 'Incidencia no encontrada' });
      return;
    }
    onChange();
    res.json(engine.getState());
  });
}
