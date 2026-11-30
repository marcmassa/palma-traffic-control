# Proxffic

Centro de control de tráfico en tiempo real para Palma y el resto de Mallorca. Simula la red viaria, detecta cuellos de botella, regula semáforos y desvía tráfico con paneles de mensaje variable (PMV), calibrado con tráfico real de Google. Incluye una vista para la ciudadanía que avisa de cada desvío y abre la ruta alternativa en Google Maps o Apple Maps.

Proyecto abierto, nacido en el hackathon de GDG Mallorca. Licencia [MIT](LICENSE).

| | |
|---|---|
| Panel de control | <https://proxffic.vercel.app> |
| Vista ciudadana | <https://proxffic.vercel.app/ciutada/> |

La demo es abierta: no pide registro y cualquiera puede manejar el panel. Lee [Límites conocidos](#límites-conocidos) antes de usarla para algo más que una demostración.

## Qué hace

**Panel de control** (operador, escritorio)

- Mapa de Mallorca y de Palma con zoom continuo de isla a calle, en dos motores: Google Maps con capa de tráfico, o un mapa vectorial propio que funciona sin clave.
- Semáforos en cuatro modos: manual, descarga rápida de un cruce saturado, adaptativo por presión de colas y onda verde por corredor.
- Paneles PMV que reparten el tráfico entre una vía principal y su alternativa, a mano o con balanceo automático.
- Indicadores de red (espera media, saturación, vehículos en cola, tráfico desviado) y registro de eventos.
- Cinco escenarios: hora punta de mañana, cruceros y aeropuerto, lluvia con retención en la Ma-20, operación playas y sierra, y noche.

**Vista ciudadana** (móvil, instalable)

- Estado del tráfico y lista de avisos en vivo, sin controles.
- Cada desvío indica quién lo ordenó (centro de control o sistema automático) y ofrece la ruta alternativa en Google Maps y Apple Maps. Así llega al coche: la navegación iniciada en el móvil se proyecta en Android Auto o CarPlay.
- Notificación del sistema cuando aparece un aviso nuevo, tras activarlas con un botón.

**Tráfico real**

- Con una clave de Google, cada corredor se ajusta a la geometría real de la calle (Routes API) con tramos normales, lentos y atascados, y el retraso medido alimenta la simulación.
- Sin clave, la red y los escenarios incluidos mantienen la demo funcionando.

## La red

25 nodos, 40 corredores y 7 paneles PMV.

- **15 cruces semafóricos en Palma**: Plaça d'Espanya, Porta des Camp, Ma-20 Aragó, Ma-20 Valldemossa, Auditòrium, Porto Pi, Plaça del Progrés, Carrer de Manacor, Joan Miró, Passeig de Mallorca, Plaça de la Reina, Ma-20 Camí dels Reis, Ma-20 Gran Via Asima, Gabriel Alomar y Coll d'en Rabassa.
- **10 accesos insulares**: Ma-1 (Andratx, Calvià), Ma-1110 y Ma-10 (Tramuntana), Ma-11 (Sóller), Ma-13 (Alcúdia, Inca, Marratxí), Ma-15 (Manacor, Algaida), Ma-19 (Llucmajor, aeropuerto) y el anillo Ma-30.
- **7 paneles PMV** en Marratxí, aeropuerto, Son Ferriol, Bendinat, Son Sardina, Ma-20 Aragó y Passeig Marítim, cada uno con su ruta alternativa (sobre todo Ma-30 y Ma-20).

Los datos están en [`server/palmaNetwork.ts`](server/palmaNetwork.ts).

## Puesta en marcha

Requiere Node.js 22 o superior.

```bash
npm install
cp .env.example .env   # opcional: añade tus claves
npm run dev
```

| Qué | Dónde |
|---|---|
| Panel de control | <http://localhost:5173> |
| Vista ciudadana | <http://localhost:5173/ciutada/> |
| API y WebSocket | <http://localhost:3001> |

Otros comandos:

| Comando | Qué hace |
|---|---|
| `npm test` | Tests del servidor y del cliente |
| `npm run typecheck` | Comprobación de tipos |
| `npm run build` | Compila cliente y servidor en `dist/` |
| `npm start` | Sirve la compilación de producción |
| `./check.sh` | Validación completa que exige el flujo de trabajo |

## Configuración

Todo es opcional y se define en `.env`. La lista completa, con los límites de cada proveedor, está en [`.env.example`](.env.example).

| Variable | Para qué |
|---|---|
| `GOOGLE_MAPS_API_KEY` | Clave de servidor para Routes API: tráfico real por corredor |
| `VITE_GOOGLE_MAPS_API_KEY` | Clave de navegador para Maps JavaScript API: vista Google Maps. También se puede introducir desde el panel |
| `GOOGLE_TRAFFIC_REFRESH_SEC` | Segundos entre sincronizaciones automáticas (300 por defecto, 0 las desactiva) |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | Notificaciones con la vista ciudadana cerrada |
| `AUTOPILOT_ENABLED` | `0` arranca con el piloto automático apagado (en desarrollo) |
| `PORT` | Puerto del servidor (3001 por defecto) |

Sobre las claves de Google:

- Usa dos claves distintas. La de navegador queda visible en el código de la página, así que limítala a Maps JavaScript API y a tus dominios. La de servidor, solo a Routes API.
- Cada sincronización hace una petición a Routes API por corredor (40). Con el refresco de 5 minutos son unas 11.500 al día.

## Arquitectura

Un único proceso de Node.js con el motor de simulación en memoria, que avanza un segundo simulado por tick. El navegador solo pinta el estado y envía órdenes.

```
client/   React + Vite     panel de control y vista ciudadana (client/src/citizen)
server/   Express + ws     motor (trafficEngine.ts), red (palmaNetwork.ts), Google (googleRoutes.ts)
shared/   tipos comunes    contrato entre servidor y cliente
api/      entrada para la función de Vercel
```

- El servidor emite el estado completo por WebSocket (`/ws`) una vez por segundo.
- Las órdenes entran por REST (`/api/*`) y provocan una emisión inmediata.

El diseño completo y sus restricciones están en [DESIGN.md](DESIGN.md).

## API

| Método y ruta | Uso |
|---|---|
| `GET /api/health` | Estado del servicio |
| `GET /api/state` | Estado completo de la simulación |
| `WS /ws` | Flujo del estado, un mensaje por segundo |
| `POST /api/mode` | Modo de control: `manual`, `adaptive` o `green-wave` |
| `POST /api/scenario` | Cambio de escenario |
| `POST /api/sim/control` | Pausa y velocidad (1×, 2×, 5×) |
| `POST /api/intersections/:id/timing` | Tiempos de verde, desfase y fase activa de un cruce |
| `POST /api/intersections/:id/flush` | Descarga rápida de un cruce |
| `POST /api/panels/:id` | Porcentaje de desvío, balanceo automático y mensaje de un panel |
| `POST /api/panels/auto-overflow` | Activa el desvío recomendado en todos los paneles |
| `POST /api/optimize` | Optimización global de semáforos y paneles |
| `POST /api/google-traffic-sync` | Sincroniza con Google (una vez por minuto como máximo) |
| `GET`, `POST /api/autopilot` | Estado y encendido del piloto automático (en desarrollo, aún no desplegado) |
| `GET /api/citizen`, `GET /api/citizen/state` | Avisos y estado resumido para la vista ciudadana |
| `POST`, `DELETE /api/citizen/push-subscriptions` | Alta y baja de notificaciones push |

## Despliegue

El proyecto se despliega en Vercel: el cliente como estático y el servidor como una función que atiende `/api/*` y `/ws` ([`vercel.json`](vercel.json), [`api/index.ts`](api/index.ts)).

```bash
vercel link
vercel env add GOOGLE_MAPS_API_KEY production
vercel deploy --prod
```

`vercel deploy` sube el directorio de trabajo tal como está, incluidos los cambios sin confirmar. [`.vercelignore`](.vercelignore) excluye `.env`.

## Límites conocidos

- **Panel sin autenticación.** Cualquiera con la URL puede cambiar semáforos, paneles y escenarios. Es una decisión de la demo abierta; un uso real necesita control de acceso para el operador.
- **Estado en memoria.** En Vercel la simulación se reinicia cuando no hay nadie conectado, y dos visitantes pueden caer en instancias con estados distintos.
- **Estado completo cada segundo.** Con los corredores ajustados a la calle son unos 272 KB por segundo y cliente.
- **Notificaciones.** En iPhone solo funcionan con la vista instalada en la pantalla de inicio. Con la vista cerrada dependen de las claves VAPID y de suscripciones guardadas en memoria, así que no son fiables.
- **Coche.** No hay app nativa de Android Auto ni de CarPlay; el desvío llega al coche cuando el conductor abre la ruta desde el móvil.
- **Funciones en desarrollo.** El modelo de flujo ya mueve el motor, pero ninguna función de la hoja de ruta ha pasado todavía la revisión final. La fusión de fuentes (TomTom, HERE, DGT, meteorología) tiene su código en el repositorio sin estar conectada al servidor.

## Hoja de ruta

Cada función tiene su especificación en [`specs/`](specs/) y su estado en [`feature_list.json`](feature_list.json). Ninguna está cerrada: la revisión final de todas se hará al terminar la aplicación.

| Función | Qué aporta | Estado |
|---|---|---|
| Modelo de flujo | Grafo viario con conservación de vehículos y retención hacia atrás | En desarrollo; ya integrado en el motor |
| Semáforos actuados | No detener una vía despejada: saltar fases sin demanda | En desarrollo |
| Desvío dinámico | Rutas alternativas entre cualquier par de puntos, incidentes y cortes | En desarrollo |
| Previsión de afluencia | Reloj de 24 horas, calendario de puntas y previsión a 15, 30 y 60 minutos | En desarrollo |
| Planificador de acciones | Planes simulados antes de aplicarse, con piloto automático opcional | Especificación pendiente de aprobación; piloto automático por reglas en curso |
| Pruebas de estrés | Demanda multiplicada, incidentes simultáneos y robustez del servidor | En desarrollo |
| Fusión de fuentes | Contraste de Google con TomTom, HERE, DGT y meteorología | En desarrollo; proveedores escritos, sin conectar |
| Tráfico marítimo | Barcos y balizas por AIS, y llegadas de ferris y cruceros como previsión de tráfico | Especificación pendiente de aprobación |

## Contribuir

El repositorio sigue un flujo guiado por especificaciones: especificación, aprobación de una persona, implementación y revisión. [AGENTS.md](AGENTS.md) es el punto de entrada, tanto para personas como para agentes de IA, y [`docs/sdd.md`](docs/sdd.md) explica el flujo.

Antes de proponer un cambio:

```bash
./check.sh
```

Para avisar de un problema de seguridad, consulta [SECURITY.md](SECURITY.md).
