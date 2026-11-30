# Registro de actividades de tratamiento (art. 30 RGPD)

> FEAT-010 R19. Espejo de `server/compliance/registers.ts#PROCESSING_ACTIVITIES` y
> `PERSONAL_DATA_FIELDS`; `npm test` falla si divergen (R20). No sustituye al
> asesoramiento del DPD: las preguntas abiertas Q1–Q5 de `specs/legal-compliance/requirements.md`
> siguen pendientes.

**Responsable del tratamiento:** [RESPONSABLE DEL TRATAMIENTO — pendiente (FEAT-010 Q1)]
**Delegado/a de protección de datos:** [pendiente]

| Id | Finalidad | Base jurídica | Interesados | Categorías de datos | Destinatarios | Conservación | Transferencias | Medidas |
|----|-----------|---------------|-------------|---------------------|---------------|--------------|----------------|---------|
| `citizen-push` | Avisos de tráfico a la ciudadanía que los solicita | Consentimiento, art. 6.1.a (Q2) | Personas que activan los avisos | URL de suscripción push, claves públicas, fecha | Servicio push del navegador | Hasta la baja, 404/410 o 180 días (`PUSH_RETENTION_DAYS`) | Posibles (servicio push, alojamiento; Q3) | Sin IP, agente de usuario ni ubicación (R8) |
| `operator-audit` | Rendición de cuentas de las acciones de control | Art. 6.1.c y 6.1.e (ENS, RD 311/2022) | Operadores y supervisores | Id seudónimo (rol + huella del token), rol, nombre indicado al aprobar un plan, acción, parámetros, valores previos, hora | Ninguno (alojamiento como encargado) | 2 años (`AUDIT_RETENTION_YEARS`), luego seudonimización del operador | Según alojamiento (Q3) | Cadena SHA-256 verificable, acceso solo supervisor |
| `citizen-consent` | Recordar la elección de consentimiento | Art. 22.2 LSSI, art. 6.1.c | Visitantes de la vista ciudadana | Elección, fecha y versión de la política (solo en el navegador) | Ninguno | Hasta que se cambie o se borre | No | Almacenamiento local |
| `maritime-ais` | Tráfico marítimo de Palma y Alcúdia, llegadas previstas y preparación del tráfico rodado (FEAT-009) | Art. 6.1.e (gestión del tráfico; pendiente DPD) | Titulares y patrones de embarcaciones no comerciales | MMSI y nombre de embarcaciones no comerciales sustituidos al recibirlos por un seudónimo diario (HMAC, clave diaria en memoria); posición, rumbo, velocidad, tipo y eslora | Ninguno (la vista ciudadana solo recibe llegadas de ferris y cruceros) | Posiciones solo en memoria (30 min sin señal), sin trayectorias; llegadas 30 días | Recepción desde aisstream.io; no se envían datos personales | Seudonimización en la ingesta; sin identificadores en registros, auditoría ni API (R17, R18) |
| `hosting-logs` | Prestación técnica y seguridad | Art. 6.1.e | Visitantes y operadores | IP, fecha y ruta de la petición | Proveedor de alojamiento | Según contrato de encargo (Q3) | Pendiente (Q3) | HTTPS + HSTS, CSP (R18) |

## Campos de datos personales en el código

| Fichero | Tipo | Campo | Actividad |
|---------|------|-------|-----------|
| `shared/types.ts` | `ScheduledPlan` | `operator` | `operator-audit` |
| `server/webPush.ts` | `PushSubscriptionRecord` | `endpoint`, `keys`, `subscribedAtMs` | `citizen-push` |
| `server/compliance/audit.ts` | `AuditRecord` | `actor` | `operator-audit` |
| `shared/types.ts` | `Vessel` | `mmsi` (MMSI público de buques comerciales o seudónimo diario) | `maritime-ais` |
| `server/maritime/decode.ts` | `AisPositionReport`, `AisStaticReport` | `mmsi` (solo hasta la seudonimización) | `maritime-ais` |

FEAT-009: los buques comerciales (ferri, pasaje, carga, petrolero) conservan su MMSI y nombre
públicos; los demás se seudonimizan al recibirlos y su nombre se descarta (R17).
