# Registro de proveedores y encargados del tratamiento

> FEAT-010 R13/R19. Espejo de `server/compliance/registers.ts#PROVIDERS`; `npm test` falla si
> el código contacta o enlaza un dominio que no está aquí (R20). La CSP se genera desde el
> mismo registro (R18).

| Id | Dominios | Uso | Datos | Licencia / atribución | Fuera del EEE | Datos personales |
|----|----------|-----|-------|------------------------|---------------|------------------|
| `google-maps-js` | `maps.googleapis.com`, `*.googleapis.com`, `*.gstatic.com`, `*.google.com`, `*.ggpht.com`, `*.googleusercontent.com`, `fonts.googleapis.com`, `fonts.gstatic.com` | Mapa base de la página del operador | IP y datos técnicos del navegador del operador | Google Maps Platform Terms · «Datos de tráfico y mapa: © Google» | Sí | Sí |
| `google-routes` | `routes.googleapis.com` | Servidor: tráfico en vivo | Coordenadas de los corredores | Google Maps Platform Terms · «© Google» | Sí | No |
| `tomtom` | `api.tomtom.com` | Servidor: tráfico en vivo | Coordenadas de los corredores | TomTom Developer Terms · «© TomTom» | Sí | No |
| `here` | `data.traffic.hereapi.com` | Servidor: tráfico en vivo | Área de consulta | HERE Terms · «© HERE» | No | No |
| `dgt` | `nap.dgt.es` | Servidor: incidencias | Ninguno | Datos abiertos NAP (DGT) | No | No |
| `open-meteo` | `api.open-meteo.com` | Servidor: lluvia | Coordenadas de Palma | CC BY 4.0 · «Open-Meteo.com» | No | No |
| `aemet` | `opendata.aemet.es` | Servidor: lluvia (opcional) | Estación | AEMET OpenData | No | No |
| `aisstream` | `stream.aisstream.io`, `aisstream.io` | Servidor: tráfico marítimo AIS (FEAT-009; solo el servidor conecta) | Envía la clave y la caja de Mallorca; recibe MMSI, nombre, posición y rumbo de buques y balizas | aisstream.io Terms of Service · «Datos AIS: aisstream.io» | Sí | Sí (embarcaciones no comerciales, seudonimizadas al recibirlas) |
| `web-push` | `fcm.googleapis.com`, `*.push.apple.com`, `updates.push.services.mozilla.com`, `*.notify.windows.com` | Servidor: avisos push | URL de suscripción push | Condiciones del servicio push | Sí | Sí |
| `maps-handoff` | `www.google.com`, `maps.apple.com` | Enlace que abre la persona | Origen y destino de la ruta | Relación directa con Google / Apple | Sí | No |
| `vercel` | — | Alojamiento | IP y registros técnicos | DPA pendiente (Q3) | Sí | Sí |

Dominios solo de documentación o enlaces legales (sin intercambio de datos): ver
`DOCUMENTATION_DOMAINS` en el registro.

## Contenido de Google (R12)

La geometría ajustada por Google, sus tramos de velocidad y tiempos solo se muestran sobre el
mapa de Google (`GoogleMapsView`). El mapa vectorial y el mapa ciudadano usan la geometría
esquemática y muestran en gris, sin carga ni tiempo, los tramos cuyo valor en vivo incluye
Google. El contenido de Google se descarta a los 30 días (`GOOGLE_CONTENT_MAX_AGE_MS`).
Interpretación pendiente de confirmar por el servicio jurídico (Q5).
