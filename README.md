# PalmaFlow · Gestor Inteligente de Tráfico y Semáforos (Palma de Mallorca)

Panel web en tiempo real para monitorizar la congestión viaria en **Palma de Mallorca**, detectar **cuellos de botella** y operar la regulación semafórica de los principales corredores arteriales con soporte para **Google Maps API (capa de tráfico en vivo)** y un **simulador cartográfico integrado**.

## Características principales

- **Red viaria real de Palma de Mallorca (8 nodos críticos y 12 corredores conectados)**:
  - `PM-01` Plaça d’Espanya — Avingudes
  - `PM-02` Porta des Camp — Gabriel Alomar (Ma-19)
  - `PM-03` Ma-20 Sortida 5B — Carrer d’Aragó
  - `PM-04` Ma-20 Sortida 3A — Ctra. Valldemossa
  - `PM-05` Passeig Marítim — Auditòrium
  - `PM-06` Porto Pi — Dic de l’Oest
  - `PM-07` Plaça del Progrés — Av. Argentina
  - `PM-08` Carrer de Manacor — Miquel Dolç
- **Modos de control semafórico**:
  - **Manual**: ajuste individual de tiempos de verde por fase, desfase de ciclo y prioridad instantánea.
  - **Descarga Rápida (+14s)**: alivia un cuello de botella extendiendo la fase más cargada y aumentando la evacuación del corredor.
  - **Adaptativo IA**: algoritmo tipo Webster / *Max-Pressure* que redistribuye los tiempos de verde dinámicamente según la presión de colas.
  - **Onda Verda**: sincronización coordinada para *Corredor Marítim — Llevant*, *Anella d’Avingudes* y *Entrada Est (Aragó / Manacor)*.
- **Doble motor de mapa**:
  - **Google Maps API**: mapa centrado en Palma con `google.maps.TrafficLayer()` en vivo, marcadores de estado semafórico en tiempo real y sincronización opcional con **Google Routes API (`TRAFFIC_AWARE`)**.
  - **Mapa Vectorial Simulador**: funciona de forma inmediata sin API key, mostrando la Bahía de Palma, la Via de Cintura Ma-20, velocidad media por tramo y partículas de flujo.
- **Escenarios de tráfico simulados**: Hora Punta Matinal (`08:15`), Llegada de Cruceros y Passeig Marítim (`11:30`), Lluvia e Incidente en Ma-20 (`18:10`) y Fluidez Nocturna (`22:45`).

## Arquitectura

- **Backend**: Node.js + Express + WebSockets (`ws`) + TypeScript (`server/`)
- **Frontend**: React 19 + TypeScript + Vite (`client/`)
- **Tipos compartidos**: `shared/types.ts`

## Puesta en marcha

1. Instalar dependencias:
   ```bash
   npm install
   ```

2. (Opcional) Configurar clave de Google Maps API:
   ```bash
   cp .env.example .env
   # Añade tu clave en VITE_GOOGLE_MAPS_API_KEY y/o GOOGLE_MAPS_API_KEY
   ```
   > También puedes introducir la API Key directamente desde el botón **Google Maps API** dentro del panel web.

3. Iniciar en modo desarrollo (API + Frontend con recarga en caliente):
   ```bash
   npm run dev
   ```
   - Panel web: `http://localhost:5173`
   - API / WebSocket: `http://localhost:3001`

4. Ejecutar tests y compilación de producción:
   ```bash
   npm test
   npm run typecheck
   npm run build
   npm start
   ```
