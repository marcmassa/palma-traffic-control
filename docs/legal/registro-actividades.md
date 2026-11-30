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
| `hosting-logs` | Prestación técnica y seguridad | Art. 6.1.e | Visitantes y operadores | IP, fecha y ruta de la petición | Proveedor de alojamiento | Según contrato de encargo (Q3) | Pendiente (Q3) | HTTPS + HSTS, CSP (R18) |

## Campos de datos personales en el código

| Fichero | Tipo | Campo | Actividad |
|---------|------|-------|-----------|
| `shared/types.ts` | `ScheduledPlan` | `operator` | `operator-audit` |
| `server/webPush.ts` | `PushSubscriptionRecord` | `endpoint`, `keys`, `subscribedAtMs` | `citizen-push` |
| `server/compliance/audit.ts` | `AuditRecord` | `actor` | `operator-audit` |

FEAT-009 (AIS, identificadores de buques) no está aprobada ni implementada: si se aprueba,
añadirá su actividad aquí antes de guardar ningún MMSI.
