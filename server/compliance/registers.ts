import { PROVIDER_ATTRIBUTIONS, type AttributedProviderId } from '../../shared/compliance.js';
import type { Role } from './audit.js';

/**
 * FEAT-010 typed registers (R13, R18, R19, R20). They feed the CSP, the attribution
 * texts and the auth/audit rules, and the compliance tests compare them against the
 * code so drift fails `npm test`:
 *
 * - `PROVIDERS`: every external domain the code contacts or links to, with the data
 *   it carries (mirrors `docs/legal/proveedores.md`).
 * - `PROCESSING_ACTIVITIES` and `PERSONAL_DATA_FIELDS`: GDPR art. 30 record (mirrors
 *   `docs/legal/registro-actividades.md`).
 * - `CONTROL_ENDPOINTS`: every state-changing endpoint with its minimum role and
 *   audit action (the audit rule itself lives in `commands.ts`).
 */

/** CSP directives a browser-loaded provider needs. */
export interface CspSources {
  script?: string[];
  style?: string[];
  img?: string[];
  font?: string[];
  connect?: string[];
  frame?: string[];
  worker?: string[];
}

export interface ProviderEntry {
  id: string;
  /** Hosts contacted or linked (`*.` = any subdomain). */
  domains: string[];
  /** Who contacts it: the server, the operator page, the citizen page, or only a link the user follows. */
  usedBy: Array<'server' | 'operator-page' | 'citizen-page' | 'link'>;
  dataCategories: string[];
  licence: string;
  attribution: string;
  transfersOutsideEEA: boolean;
  personalData: boolean;
  /** Pages that load it need these CSP sources. */
  csp?: CspSources;
}

const attr = (id: AttributedProviderId) => PROVIDER_ATTRIBUTIONS[id];

/** Google Maps JS API allowlist CSP (Google Maps Platform "Content Security Policy guide"). */
const GOOGLE_MAPS_JS_CSP: CspSources = {
  script: ["'unsafe-eval'", 'blob:', 'https://*.googleapis.com', 'https://*.gstatic.com', 'https://*.google.com', 'https://*.ggpht.com', 'https://*.googleusercontent.com'],
  style: ['https://fonts.googleapis.com'],
  img: ['https://*.googleapis.com', 'https://*.gstatic.com', 'https://*.google.com', 'https://*.googleusercontent.com'],
  font: ['https://fonts.gstatic.com'],
  // `data:` and `blob:` are in Google's documented connect-src for Maps JS (review CSP note).
  connect: ['https://*.googleapis.com', 'https://*.google.com', 'https://*.gstatic.com', 'data:', 'blob:'],
  frame: ['https://*.google.com'],
  worker: ['blob:'],
};

export const PROVIDERS: ProviderEntry[] = [
  {
    id: 'google-maps-js',
    domains: ['maps.googleapis.com', '*.googleapis.com', '*.gstatic.com', '*.google.com', '*.ggpht.com', '*.googleusercontent.com', 'fonts.googleapis.com', 'fonts.gstatic.com'],
    usedBy: ['operator-page'],
    dataCategories: ['Dirección IP y datos técnicos del navegador del operador al cargar el mapa'],
    licence: attr('google').licence,
    attribution: attr('google').attribution,
    transfersOutsideEEA: true,
    personalData: true,
    csp: GOOGLE_MAPS_JS_CSP,
  },
  {
    id: 'google-routes',
    domains: ['routes.googleapis.com'],
    usedBy: ['server'],
    dataCategories: ['Coordenadas de los corredores de la red (sin datos personales)'],
    licence: attr('google').licence,
    attribution: attr('google').attribution,
    transfersOutsideEEA: true,
    personalData: false,
  },
  {
    id: 'tomtom',
    domains: ['api.tomtom.com'],
    usedBy: ['server'],
    dataCategories: ['Coordenadas de los corredores de la red (sin datos personales)'],
    licence: attr('tomtom').licence,
    attribution: attr('tomtom').attribution,
    transfersOutsideEEA: true,
    personalData: false,
  },
  {
    id: 'here',
    domains: ['data.traffic.hereapi.com'],
    usedBy: ['server'],
    dataCategories: ['Área de consulta de la red (sin datos personales)'],
    licence: attr('here').licence,
    attribution: attr('here').attribution,
    transfersOutsideEEA: false,
    personalData: false,
  },
  {
    id: 'dgt',
    domains: ['nap.dgt.es'],
    usedBy: ['server'],
    dataCategories: ['Descarga de incidencias publicadas (sin datos personales)'],
    licence: attr('dgt').licence,
    attribution: attr('dgt').attribution,
    transfersOutsideEEA: false,
    personalData: false,
  },
  {
    id: 'open-meteo',
    domains: ['api.open-meteo.com'],
    usedBy: ['server'],
    dataCategories: ['Coordenadas de Palma (sin datos personales)'],
    licence: attr('open-meteo').licence,
    attribution: attr('open-meteo').attribution,
    transfersOutsideEEA: false,
    personalData: false,
  },
  {
    id: 'aemet',
    domains: ['opendata.aemet.es'],
    usedBy: ['server'],
    dataCategories: ['Estación meteorológica consultada (sin datos personales)'],
    licence: attr('aemet').licence,
    attribution: attr('aemet').attribution,
    transfersOutsideEEA: false,
    personalData: false,
  },
  {
    // FEAT-009 R19: AIS stream, opened only by the server (no browser CSP entry).
    id: 'aisstream',
    domains: ['stream.aisstream.io', 'aisstream.io'],
    usedBy: ['server'],
    dataCategories: [
      'Envío: clave del servidor y caja geográfica de Mallorca',
      'Recepción: mensajes AIS públicos (MMSI, nombre, posición, rumbo y velocidad de buques; balizas AIS)',
    ],
    licence: attr('aisstream').licence,
    attribution: attr('aisstream').attribution,
    transfersOutsideEEA: true,
    personalData: true,
  },
  {
    id: 'web-push',
    domains: ['fcm.googleapis.com', '*.push.apple.com', 'updates.push.services.mozilla.com', '*.notify.windows.com'],
    usedBy: ['server'],
    dataCategories: ['URL de suscripción push (identificador seudónimo del navegador)'],
    licence: 'Condiciones del servicio push del navegador (Google, Apple, Mozilla, Microsoft)',
    attribution: '',
    transfersOutsideEEA: true,
    personalData: true,
  },
  {
    id: 'maps-handoff',
    domains: ['www.google.com', 'maps.apple.com'],
    usedBy: ['link'],
    dataCategories: ['Origen y destino de la ruta recomendada, solo si la persona abre el enlace'],
    licence: 'Condiciones de Google Maps / Apple Maps (relación directa con la persona usuaria)',
    attribution: '',
    transfersOutsideEEA: true,
    personalData: false,
  },
  {
    id: 'vercel',
    domains: [],
    usedBy: ['server'],
    dataCategories: ['Alojamiento: dirección IP y registros técnicos de las peticiones'],
    licence: 'Vercel DPA (pendiente de decisión, FEAT-010 Q3)',
    attribution: '',
    transfersOutsideEEA: true,
    personalData: true,
  },
];

/** Hosts that appear only as documentation or legal links (no data is exchanged). */
export const DOCUMENTATION_DOMAINS = [
  'developers.google.com',
  'cloud.google.com',
  'developer.tomtom.com',
  'www.here.com',
  'legal.here.com',
  'open-meteo.com',
  'www.aepd.es',
  'www.w3.org',
  'localhost',
  'example.com',
];

export interface ProcessingActivity {
  id: string;
  purpose: string;
  legalBasis: string;
  dataSubjects: string;
  dataCategories: string[];
  recipients: string[];
  retention: string;
  transfersOutsideEEA: string;
  security: string;
}

/** GDPR art. 30 record. The controller is a placeholder until FEAT-010 Q1 is answered. */
export const DATA_CONTROLLER_PLACEHOLDER = '[RESPONSABLE DEL TRATAMIENTO — pendiente (FEAT-010 Q1)]';

export const PROCESSING_ACTIVITIES: ProcessingActivity[] = [
  {
    id: 'citizen-push',
    purpose: 'Enviar avisos de tráfico (desvíos, retenciones) a la ciudadanía que los solicita',
    legalBasis: 'Consentimiento, art. 6.1.a RGPD (pendiente de confirmar, FEAT-010 Q2)',
    dataSubjects: 'Personas que activan los avisos en la vista ciudadana',
    dataCategories: ['URL de suscripción push', 'claves públicas de la suscripción', 'fecha de suscripción'],
    recipients: ['Servicio push del navegador (Google FCM, Apple, Mozilla, Microsoft)'],
    retention: 'Hasta la baja, el rechazo del servicio push (404/410) o 180 días (PUSH_RETENTION_DAYS)',
    transfersOutsideEEA: 'Posibles, a través del servicio push y del alojamiento (FEAT-010 Q3)',
    security: 'Solo se guarda el endpoint, sus claves y la hora; sin IP, agente de usuario ni ubicación (R8)',
  },
  {
    id: 'operator-audit',
    purpose: 'Rendición de cuentas de las acciones de control (ENS, operador en el bucle)',
    legalBasis: 'Cumplimiento de obligación legal y misión de interés público, art. 6.1.c y 6.1.e RGPD (ENS, RD 311/2022)',
    dataSubjects: 'Personal operador y supervisor del centro de control',
    dataCategories: ['Identificador seudónimo del operador (rol + huella del token)', 'rol', 'nombre indicado al aprobar un plan', 'acción, parámetros, valores previos y hora'],
    recipients: ['Ninguno fuera del responsable; alojamiento como encargado'],
    retention: '2 años (AUDIT_RETENTION_YEARS); después se seudonimiza el operador y se conserva la acción',
    transfersOutsideEEA: 'Según el alojamiento (FEAT-010 Q3)',
    security: 'Cadena de hashes SHA-256 verificable; acceso solo con rol supervisor',
  },
  {
    id: 'citizen-consent',
    purpose: 'Recordar la elección de consentimiento de la vista ciudadana',
    legalBasis: 'Obligación legal, art. 22.2 LSSI y art. 6.1.c RGPD',
    dataSubjects: 'Visitantes de la vista ciudadana',
    dataCategories: ['Elección por categoría, fecha y versión de la política (solo en el navegador)'],
    recipients: ['Ninguno: no sale del navegador'],
    retention: 'Hasta que la persona la cambie o borre los datos del sitio',
    transfersOutsideEEA: 'No',
    security: 'Almacenamiento local del navegador',
  },
  {
    id: 'maritime-ais',
    purpose: 'Mostrar el tráfico marítimo de Palma y Alcúdia, prever llegadas de ferris y cruceros y preparar el tráfico rodado (FEAT-009)',
    legalBasis: 'Misión de interés público, art. 6.1.e RGPD (gestión del tráfico); pendiente de confirmar con el DPD',
    dataSubjects: 'Titulares y patrones de embarcaciones de recreo y otras no comerciales identificables por su MMSI o nombre',
    dataCategories: [
      'MMSI y nombre de embarcaciones no comerciales, sustituidos al recibirlos por un seudónimo diario (HMAC con clave diaria en memoria)',
      'Posición, rumbo, velocidad, tipo y eslora AIS',
    ],
    recipients: ['Ninguno: aisstream.io es la fuente; la vista ciudadana solo recibe llegadas previstas de ferris y cruceros'],
    retention: 'Posiciones solo en memoria, borradas a los 30 min sin señal; sin trayectorias guardadas; llegadas registradas 30 días; seudónimos no enlazables entre días',
    transfersOutsideEEA: 'Recepción desde aisstream.io (posible proveedor fuera del EEE); no se envían datos personales',
    security: 'Seudonimización en la ingesta, sin MMSI ni nombre de embarcaciones no comerciales en registros, auditoría ni API (R17, R18)',
  },
  {
    id: 'hosting-logs',
    purpose: 'Prestación técnica del servicio y seguridad',
    legalBasis: 'Interés público y seguridad de la información, art. 6.1.e RGPD',
    dataSubjects: 'Visitantes y operadores',
    dataCategories: ['Dirección IP', 'fecha y ruta de la petición'],
    recipients: ['Proveedor de alojamiento (encargado del tratamiento)'],
    retention: 'Según el contrato de encargo con el alojamiento (FEAT-010 Q3)',
    transfersOutsideEEA: 'Pendiente de decisión con el DPD (FEAT-010 Q3)',
    security: 'HTTPS con HSTS, CSP, cabeceras de seguridad (R18)',
  },
];

export interface PersonalDataField {
  /** File and type the field is declared in. */
  file: string;
  type: string;
  field: string;
  activity: ProcessingActivity['id'];
}

/** Personal-data fields of the wire contract and the server stores. */
export const PERSONAL_DATA_FIELDS: PersonalDataField[] = [
  { file: 'shared/types.ts', type: 'ScheduledPlan', field: 'operator', activity: 'operator-audit' },
  { file: 'server/webPush.ts', type: 'PushSubscriptionRecord', field: 'endpoint', activity: 'citizen-push' },
  { file: 'server/webPush.ts', type: 'PushSubscriptionRecord', field: 'keys', activity: 'citizen-push' },
  { file: 'server/webPush.ts', type: 'PushSubscriptionRecord', field: 'subscribedAtMs', activity: 'citizen-push' },
  { file: 'server/compliance/audit.ts', type: 'AuditRecord', field: 'actor', activity: 'operator-audit' },
  // FEAT-009 R17: commercial MMSI, or today's pseudonym for any other vessel.
  { file: 'shared/types.ts', type: 'Vessel', field: 'mmsi', activity: 'maritime-ais' },
  // Raw AIS reports: held only until the store pseudonymises them (never stored or logged).
  { file: 'server/maritime/decode.ts', type: 'AisPositionReport', field: 'mmsi', activity: 'maritime-ais' },
  { file: 'server/maritime/decode.ts', type: 'AisStaticReport', field: 'mmsi', activity: 'maritime-ais' },
];

/** Field names that suggest personal data (R20 drift check over `shared/types.ts` and the stores). */
export const PERSONAL_FIELD_PATTERN =
  /^(e-?mail\w*|\w*phone\w*|operator\w*|actor|\w*endpoint|ip|ipaddress|useragent|mmsi|imo|callsign|vesselname|deviceid|subscriber\w*|userid|user|author|\w*plate|dni|nif|nie|password|keys|subscribedat\w*|citizenid)$/i;

export interface ControlEndpoint {
  method: 'POST' | 'DELETE' | 'GET';
  path: string;
  minRole: Role;
  /** Audit action name (the audit rule for it is in `commands.ts`). */
  action: string;
}

/**
 * Every state-changing endpoint (plus the audit read-outs). Order matters for
 * matching: literal segments before `:params` on the same prefix.
 * R17: enabling the autopilot and approving/scheduling FEAT-006 plans need `supervisor`.
 */
export const CONTROL_ENDPOINTS: ControlEndpoint[] = [
  { method: 'POST', path: '/api/intersections/:id/timing', minRole: 'operator', action: 'signal.timing' },
  { method: 'POST', path: '/api/intersections/:id/flush', minRole: 'operator', action: 'signal.flush' },
  { method: 'POST', path: '/api/mode', minRole: 'operator', action: 'signal.mode' },
  { method: 'POST', path: '/api/optimize', minRole: 'operator', action: 'signal.optimize' },
  { method: 'POST', path: '/api/panels/auto-overflow', minRole: 'operator', action: 'pmv.auto-overflow' },
  { method: 'POST', path: '/api/panels/:id', minRole: 'operator', action: 'pmv.set' },
  { method: 'POST', path: '/api/scenario', minRole: 'operator', action: 'sim.scenario' },
  { method: 'POST', path: '/api/sim/control', minRole: 'operator', action: 'sim.control' },
  { method: 'POST', path: '/api/plans', minRole: 'operator', action: 'diversion.compute' },
  { method: 'POST', path: '/api/plans/:id/apply', minRole: 'operator', action: 'diversion.apply' },
  { method: 'POST', path: '/api/plans/:id/revert', minRole: 'operator', action: 'diversion.revert' },
  { method: 'POST', path: '/api/plans/:id/approve', minRole: 'supervisor', action: 'plan.approve' },
  { method: 'POST', path: '/api/plans/:id/schedule', minRole: 'supervisor', action: 'plan.schedule' },
  { method: 'DELETE', path: '/api/plans/scheduled/:id', minRole: 'operator', action: 'plan.cancel' },
  { method: 'POST', path: '/api/incidents', minRole: 'operator', action: 'incident.create' },
  { method: 'DELETE', path: '/api/incidents/:id', minRole: 'operator', action: 'incident.remove' },
  { method: 'POST', path: '/api/incident-suggestions/:id/confirm', minRole: 'operator', action: 'incident.confirm-suggestion' },
  { method: 'POST', path: '/api/incident-suggestions/:id/dismiss', minRole: 'operator', action: 'incident.dismiss-suggestion' },
  { method: 'POST', path: '/api/autopilot', minRole: 'supervisor', action: 'autopilot.set' },
  { method: 'POST', path: '/api/google-traffic-sync', minRole: 'operator', action: 'live.google-sync' },
  { method: 'POST', path: '/api/clock', minRole: 'operator', action: 'sim.clock' },
  { method: 'POST', path: '/api/calendar', minRole: 'operator', action: 'sim.calendar-add' },
  { method: 'DELETE', path: '/api/calendar/:id', minRole: 'operator', action: 'sim.calendar-remove' },
  { method: 'POST', path: '/api/forecast', minRole: 'operator', action: 'forecast.run' },
  { method: 'GET', path: '/api/audit', minRole: 'supervisor', action: 'audit.read' },
  { method: 'GET', path: '/api/audit/verify', minRole: 'supervisor', action: 'audit.verify' },
];

/** Public endpoints that change state on purpose (citizen opt-in/opt-out). */
export const PUBLIC_STATE_ENDPOINTS: Array<{ method: 'POST' | 'DELETE'; path: string; activity: string }> = [
  { method: 'POST', path: '/api/citizen/push-subscriptions', activity: 'citizen-push' },
  { method: 'DELETE', path: '/api/citizen/push-subscriptions', activity: 'citizen-push' },
];

function compile(pattern: string): RegExp {
  const body = pattern
    .split('/')
    .map((seg) => (seg.startsWith(':') ? '[^/]+' : seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
    .join('/');
  return new RegExp(`^${body}/?$`, 'i');
}

const COMPILED = CONTROL_ENDPOINTS.map((e) => ({ e, re: compile(e.path) }));

/** Register entry for a request, matching like Express (case-insensitive, optional trailing slash). */
export function matchControlEndpoint(method: string, path: string): ControlEndpoint | undefined {
  const m = method.toUpperCase() === 'HEAD' ? 'GET' : method.toUpperCase();
  return COMPILED.find(({ e, re }) => e.method === m && re.test(path))?.e;
}

/** `:param` values of a request path for its endpoint. */
export function endpointParams(endpoint: ControlEndpoint, path: string): Record<string, string> {
  const names = endpoint.path.split('/');
  const values = path.replace(/\/$/, '').split('/');
  const out: Record<string, string> = {};
  names.forEach((n, i) => {
    if (n.startsWith(':') && values[i] !== undefined) out[n.slice(1)] = decodeURIComponent(values[i]);
  });
  return out;
}

/** True when `host` is covered by a register domain (`*.x.y` covers any subdomain of x.y). */
export function domainCovered(host: string, domains: readonly string[]): boolean {
  const h = host.toLowerCase();
  return domains.some((d) => (d.startsWith('*.') ? h.endsWith(d.slice(1)) : h === d));
}

export const ALL_REGISTERED_DOMAINS = (): string[] => [...PROVIDERS.flatMap((p) => p.domains), ...DOCUMENTATION_DOMAINS];
