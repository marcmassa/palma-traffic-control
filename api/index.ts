import type { IncomingMessage, ServerResponse } from 'node:http';
import { app } from '../server/index.js';

const citizenRoutes = new Map([
  ['/api/citizen', ['GET', 'HEAD']],
  ['/api/citizen/state', ['GET', 'HEAD']],
  ['/api/citizen/push-subscriptions', ['POST', 'DELETE']],
]);

export default function citizenApi(req: IncomingMessage, res: ServerResponse): void {
  const pathname = req.url?.split('?', 1)[0] ?? '';
  const allowedMethods = citizenRoutes.get(pathname);
  if (allowedMethods?.includes(req.method ?? '')) {
    app(req, res);
    return;
  }

  if (allowedMethods) res.setHeader('Allow', allowedMethods.join(', '));
  res.writeHead(allowedMethods ? 405 : 404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: allowedMethods ? 'Método no permitido' : 'Ruta no encontrada' }));
}
