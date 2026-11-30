import type express from 'express';
import type { RequestSchema } from '../http/schemas.js';
import { validate } from '../http/validate.js';
import { PlanError } from './applier.js';
import type { ActionPlanner } from './planner.js';

export interface PlannerRoutesOptions {
  planner: ActionPlanner;
  schemas: { planApprove: RequestSchema; planSchedule: RequestSchema; planCancel: RequestSchema };
  broadcast(): void;
  /** Extra payload of the candidates listing (autopilot status). */
  extra?: () => Record<string, unknown>;
}

function operatorOf(req: express.Request): string | undefined {
  const body = (req.body ?? {}) as { operator?: unknown };
  if (typeof body.operator === 'string' && body.operator.trim()) return body.operator.trim();
  const header = req.header('x-operator');
  return header?.trim() ? header.trim().slice(0, 60) : undefined;
}

function sendPlanError(res: express.Response, err: unknown): void {
  if (err instanceof PlanError) {
    res.status(err.status).json({ error: err.message });
    return;
  }
  throw err;
}

/** `/api/plans/*` (FEAT-006 R6–R8): candidates, approve, schedule, cancel. */
export function registerPlannerRoutes(app: express.Express, opts: PlannerRoutesOptions): void {
  const { planner, schemas, broadcast } = opts;

  app.get('/api/plans/candidates', (_req, res) => {
    res.json({ ...planner.getState(), ...(opts.extra?.() ?? {}) });
  });

  app.post('/api/plans/:id/approve', validate(schemas.planApprove), (req, res) => {
    try {
      const plan = planner.approve(req.params.id, operatorOf(req));
      broadcast();
      res.json({ plan });
    } catch (err) {
      sendPlanError(res, err);
    }
  });

  app.post('/api/plans/:id/schedule', validate(schemas.planSchedule), (req, res) => {
    try {
      const { startIso } = req.body as { startIso: string };
      const plan = planner.schedule(req.params.id, startIso, operatorOf(req));
      broadcast();
      res.status(201).json({ plan });
    } catch (err) {
      sendPlanError(res, err);
    }
  });

  app.delete('/api/plans/scheduled/:id', validate(schemas.planCancel), (req, res) => {
    try {
      const plan = planner.cancel(req.params.id);
      broadcast();
      res.json({ plan });
    } catch (err) {
      sendPlanError(res, err);
    }
  });
}
