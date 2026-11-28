# Proxffic · Control Insular de Tráfico, Semáforos y Paneles PMV (Palma de Mallorca)

Panel web en tiempo real para monitorizar la congestión viaria en **toda la isla de Mallorca y todos los puntos de entrada a Palma**, detectar **cuellos de botella**, regular **semáforos** y **desbordar carga de tráfico mediante paneles de mensajería variable (PMV)** hacia rutas alternativas (como el **Segon Cinturó Ma-30** y **Via de Cintura Ma-20**), con soporte para **Google Maps API (capa de tráfico en vivo)** y un **simulador cartográfico integrado**.

## Características principales

- **Cobertura insular completa (18 nodos, 27 corredores)**:
  - **8 cruces semafóricos críticos dentro de Palma (`PM-01`–`PM-08`)**: Plaça d’Espanya, Porta des Camp, Ma-20 Sortida 5B Aragó, Ma-20 Sortida 3A Valldemossa, Auditòrium, Porto Pi, Plaça del Progrés y Carrer de Manacor.
  - **10 nodos y accesos insulares (`GW-*`)**:
    - **Ma-1 Ponent**: Andratx / Calvià / Bendinat
    - **Ma-1110 / Ma-10**: Serra de Tramuntana (Valldemossa / Esporles)
    - **Ma-11**: Túnel de Sóller / Bunyola / Son Sardina
    - **Ma-13**: Alcúdia / Sa Pobla → Inca → Marratxí (Pont d’Inca)
    - **Ma-15**: Manacor / Vilafranca → Algaida / Son Ferriol
    - **Ma-19**: Campos / Llucmajor → Aeroport Son Sant Joan
    - **Ma-30 Segon Cinturó**: anillo orbital conectando Aeroport ↔ Algaida/Son Ferriol ↔ Marratxí ↔ Sóller.
- **6 Paneles de Tráfico (PMV) para desbordar carga hacia rutas alternativas**:
  - `PMV-01` Ma-13 Marratxí (desvía entrada de Aragó hacia **Ma-30 Segon Cinturó → Llevant**)
  - `PMV-02` Ma-19 Aeroport (desvía entrada de Porta des Camp hacia **Ma-30 Nord → Marratxí**)
  - `PMV-03` Ma-15 Algaida / Son Ferriol (desvía C/ Manacor hacia **Ma-30 / Ma-19 Aeroport**)
  - `PMV-04` Ma-1 Bendinat (desvía Porto Pi hacia **Ma-20 Via de Cintura Oest**)
  - `PMV-05` Ma-11 Son Sardina (desvía Ctra. Valldemossa hacia **Ma-30 Nord → Marratxí**)
  - `PMV-06` Ma-20 Sortida 5B Aragó (distribuye carga entre C/ Aragó y Ronda Llevant)
  - `PMV-07` Passeig Marítim — Porto Pi (desvía hacia **Av. Joan Miró / Gomila**)
  - Control manual (`0%–75%`), **Auto-balanceo IA** y botón global **Desbordar Carga (PMV)** con vista previa LED en tiempo real.
- **Modos de control semafórico**:
  - **Manual**, **Descarga Rápida (+14s)**, **Adaptativo IA** (*Max-Pressure*) y **Onda Verda** (*Corredor Marítim — Llevant*, *Anella d’Avingudes*, *Entrada Est*).
- **Doble vista y doble motor de mapa**:
  - Alterna en un clic entre **Tota Mallorca** y **Palma Ciutat**, tanto en **Google Maps + `TrafficLayer()`** como en el **Mapa Simulador Vectorial**.
  - **Zoom continuo isla → calle** con nivel de detalle: los semáforos de Palma se agrupan en la vista insular (clic para ampliar), las etiquetas se colocan sin solaparse y a nivel de calle aparecen los nombres de vía.
- **Tráfico real con Google Maps Platform**:
  - **Maps JavaScript API** (`TrafficLayer`) como mapa principal cuando hay clave: todas las calles de Mallorca con tráfico en vivo.
  - **Routes API** (`computeRoutes`, `TRAFFIC_AWARE_OPTIMAL` + `TRAFFIC_ON_POLYLINE`): cada corredor se ajusta a la **geometría real de la calle**, con tramos *normal / lento / atasco* y tiempo real vs. tiempo libre, que alimentan el modelo de carga y las recomendaciones PMV.
  - Con `GOOGLE_MAPS_API_KEY` en `.env` el servidor refresca solo cada `GOOGLE_TRAFFIC_REFRESH_SEC` (300 s por defecto, `0` = manual). Con clave solo en el navegador, el panel sincroniza cada 5 min mientras la vista Google está activa. Cada sincronización = 1 petición Routes por corredor (40).
- **Red urbana de Palma ampliada (15 cruces semaforizados, 25 corredores urbanos)**: Joan Miró / Gomila, Passeig de Mallorca / Jaume III, Plaça de la Reina / Antoni Maura, Ma-20 Son Rapinya y Son Castelló, Gabriel Alomar / Nou Llevant y Ma-19 Coll d’en Rabassa.

## Puesta en marcha

```bash
npm install
npm run dev
```
- Panel web: `http://localhost:5173`
- API y WebSocket: `http://localhost:3001`

### Validación
```bash
npm test
npm run typecheck
npm run build
npm start
```
