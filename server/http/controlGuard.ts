import type { NextFunction, Request, RequestHandler, Response } from 'express';

/**
 * Manual Google Routes syncs are limited to one per `cooldownSec` across all
 * callers, because each sync bills one Routes request per corridor.
 *
 * The interim `CONTROL_TOKEN` guard that lived here was replaced by FEAT-010
 * role-based auth (`server/compliance/auth.ts`); `CONTROL_TOKEN` still works
 * there as a supervisor token while `OPERATOR_TOKENS` is not configured.
 */

/** Allows one call per `cooldownSec` (shared by all clients); otherwise 429 with Retry-After. */
export function cooldownGuard(cooldownSec: number, now: () => number = Date.now): RequestHandler {
  let lastAt = Number.NEGATIVE_INFINITY;
  return (_req: Request, res: Response, next: NextFunction) => {
    const t = now();
    const waitMs = lastAt + cooldownSec * 1000 - t;
    if (waitMs > 0) {
      res.setHeader('Retry-After', String(Math.ceil(waitMs / 1000)));
      res.status(429).json({
        error: `Sincronización con Google limitada: espera ${Math.ceil(waitMs / 1000)} s`,
      });
      return;
    }
    lastAt = t;
    next();
  };
}
