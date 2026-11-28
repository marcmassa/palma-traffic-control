/**
 * Request validation (FEAT-007 R7, R8): zod schemas per endpoint → 400 with
 * the failing field paths before any state change; oversized or malformed JSON
 * bodies → 413 / 400 from the body parser, answered here as JSON.
 */
import type { ErrorRequestHandler, NextFunction, Request, RequestHandler, Response } from 'express';
import type { RequestSchema } from './schemas.js';

/** Maximum JSON body size (R8). */
export const BODY_LIMIT = '16kb';

export interface FieldIssue {
  /** Dotted path with its request part: `body.mode`, `params.id`, `body.phaseDurations.p1`. */
  path: string;
  message: string;
}

const PARTS = ['params', 'query', 'headers', 'body'] as const;

/** Answers 400 `{ error, issues }`. */
export function sendIssues(res: Response, issues: FieldIssue[], error = 'Petición inválida'): void {
  res.status(400).json({ error, issues });
}

/**
 * Validates `req` against `schema`. On success the parsed body replaces
 * `req.body` (unknown keys stripped) and true is returned; otherwise it answers
 * 400 and returns false.
 */
export function checkRequest(schema: RequestSchema, req: Request, res: Response, error?: string): boolean {
  const issues: FieldIssue[] = [];
  let parsedBody: unknown;
  for (const part of PARTS) {
    const partSchema = schema[part];
    if (!partSchema) continue;
    const value = part === 'body' ? (req.body ?? {}) : req[part];
    const result = partSchema.safeParse(value);
    if (result.success) {
      if (part === 'body') parsedBody = result.data;
    } else {
      for (const issue of result.error.issues) {
        issues.push({ path: [part, ...issue.path.map(String)].join('.'), message: issue.message });
      }
    }
  }
  if (issues.length > 0) {
    sendIssues(res, issues, error);
    return false;
  }
  if (schema.body) req.body = parsedBody;
  return true;
}

/** Route middleware form of `checkRequest`. */
// biome-ignore lint/suspicious/noExplicitAny: generic over every route's params, like express's own handlers.
export function validate(schema: RequestSchema, error?: string): RequestHandler<any> {
  return (req: Request, res: Response, next: NextFunction) => {
    if (checkRequest(schema, req, res, error)) next();
  };
}

/** Body-parser errors as JSON: 413 for bodies over the limit, 400 for malformed JSON. */
export const bodyErrorHandler: ErrorRequestHandler = (err, _req, res, next) => {
  const type = (err as { type?: string }).type;
  if (type === 'entity.too.large') {
    res.status(413).json({ error: `Cuerpo de la petición demasiado grande (máximo ${BODY_LIMIT})` });
    return;
  }
  if (type === 'entity.parse.failed' || type === 'encoding.unsupported' || type === 'charset.unsupported') {
    sendIssues(res, [{ path: 'body', message: 'JSON inválido' }], 'Cuerpo de la petición inválido');
    return;
  }
  next(err);
};
