# System Design & Architecture — Proxffic

> Macro source of truth for agents and developers. Read it before writing a
> `specs/<feature>/design.md`. A feature that must break a constraint below
> documents the exception as a discarded alternative in its own design.

---

## 1. System Overview

Proxffic is a smart-city traffic control room for Mallorca, focused on the
inner city of Palma. It simulates the road network in real time, detects
bottlenecks, regulates traffic signals, and redirects traffic onto alternative
roads with variable message panels (PMV). Live traffic from Google Maps Platform
(Maps JavaScript API and Routes API) calibrates the simulation when a key is
configured; without a key the bundled network and scenarios keep the demo
working offline.

Users: traffic operators in a control room (desktop browser), citizens who
follow diversions on a phone through the read-only citizen view (`/ciutada/`),
and hackathon demo audiences. Reading and the citizen view (`/ciutada/`) are public;
every control action needs an operator token (roles viewer/operator/supervisor,
FEAT-010) and is written to a hash-chained audit trail.

---

## 2. Architectural Principles

- **Server-authoritative simulation**: the engine runs only on the server. The
  browser renders state and sends commands; it never simulates.
- **Deterministic engine**: the same initial state, commands and seed produce
  the same trajectory. Forecasts and plan evaluation (FEAT-005/006) depend on it.
- **Vehicle conservation** (from FEAT-002): every vehicle that enters the
  network is either in it or has exited. No silent clamps.
- **Graceful degradation**: every external data source is optional. With no
  key, or with a provider down, the system keeps running on simulation alone
  and says so in the UI.
- **Secrets stay on the server**: provider keys are read from the environment
  and never returned in an API response or WebSocket message.
- **Operator in the loop**: automatic actions are visible, reversible and never
  override an operator. Auto-balance is opt-in per panel. The rule-based autopilot
  is ON by default (human decision 2026-11-28; `AUTOPILOT_ENABLED=0` disables it):
  it acts only through engine commands, rolls back plans that underperform, and
  holds off settings changed by an operator or owned by an operator-approved plan.

---

## 3. High-Level Architecture

### Pattern

Single Node.js process: an Express REST API for commands, a WebSocket for
state streaming, and an in-memory simulation engine ticking once per second.
A React SPA (Vite) consumes both.

### Component Diagram

```
           Google Maps JS API (tiles, TrafficLayer)
                       ▲
┌──────────────────────┴───────────────────────┐
│ client/ (React + Vite)                       │
│  App ── GoogleMapsView | PalmaSimulationMap  │
│      └─ IntersectionInspector (signals, PMV) │
└───────▲────────────────────────┬─────────────┘
        │ WS /ws (state)         │ REST /api/* (commands)
┌───────┴────────────────────────▼─────────────┐
│ server/index.ts (Express + ws)               │
│   ├─ PalmaTrafficEngine (trafficEngine.ts)   │
│   │    └─ network data (palmaNetwork.ts)     │
│   └─ googleRoutes.ts ──► Google Routes API   │
└──────────────────────────────────────────────┘
shared/types.ts — wire contract between server and client
```

---

## 4. Key Components & Responsibilities

| Component | Responsibility | Technology |
|-----------|----------------|------------|
| `server/trafficEngine.ts` | Signal timers, queues, corridor load, PMV diversion, KPIs, events | TypeScript |
| `server/palmaNetwork.ts` | Static network: nodes, phases, corridors, PMV panels, scenarios, green-wave presets | TypeScript data |
| `server/network/` | Road graph, conserving flow model, seeded RNG and panel diversion (FEAT-002); used by the engine | TypeScript |
| `server/planner/` | Rule-based autopilot: candidate plans simulated on an engine clone, applied and rolled back (FEAT-006, in progress) | TypeScript |
| `server/providers/`, `server/fusion/` | Traffic providers (Google, TomTom, HERE, DGT, weather) and per-segment fusion (FEAT-008, not wired to the server yet) | `fetch` |
| `server/security/` | Redaction of secrets in logs and errors | TypeScript |
| `server/googleRoutes.ts` | Routes API client: real road geometry, live speed spans, delay factors | `fetch` |
| `server/index.ts` | REST commands, WebSocket broadcast, 1 Hz ticker, Google auto-sync | Express 4, `ws` |
| `shared/types.ts` | Types shared by server and client (`SimulationState` and friends) | TypeScript |
| `client/src/App.tsx` | Layout, KPIs, toolbar, WS connection, live-sync status | React 19 |
| `client/src/components/GoogleMapsView.tsx` | Google basemap, TrafficLayer, corridors, markers with zoom LOD | Maps JS API |
| `client/src/components/PalmaSimulationMap.tsx` | Offline SVG map, island→street zoom, clustering, label collision | SVG |
| `client/src/components/IntersectionInspector.tsx` | Signal timing, PMV control, KPI history, event log | React |
| `client/src/citizen/` | Citizen view: live advisories, notifications, handoff to Google Maps and Apple Maps | React, service worker |
| `shared/citizen.ts` | Pure helpers for the citizen view: map links, new-advisory diffing, notification payloads | TypeScript |
| `server/webPush.ts` | Optional background Web Push (VAPID), in-memory subscriptions | `node:crypto` |
| `api/index.ts` | Vercel Function entry: re-exports the HTTP server for `/api/*` and `/ws` | Vercel Functions |
| `server/trafficEngine.test.ts` | Engine and Google parsing tests | `node:test` via `tsx` |

---

## 5. Data Flow & Integration

```
setInterval 1 s ─► engine.step(speedMultiplier × 1 s) ─► broadcast full state (WS)
REST command ────► engine mutation ─► broadcast ─► JSON response with state
Google sync (manual / every GOOGLE_TRAFFIC_REFRESH_SEC) ─► Routes API × corridors
   ─► engine.applyGoogleLiveData() ─► path snapped to real road + delay factor
```

- Corridor geometry: schematic paths in `palmaNetwork.ts` are the Google
  request vias; the snapped geometry replaces `path` in state.
- Citizen advisories are derived from engine state (active diversions with
  their trigger, real Google jams, bottlenecks) and travel in the same state.
- Deployment: Vercel serves `dist/client` as static files and one function for
  `/api/*` and `/ws`. State lives in that function instance, so it resets when
  the instance is recycled and is not shared between instances.
- Known limit: the full state (including snapped geometry) is broadcast every
  second (~272 KB/s per client). FEAT-007 replaces it with deltas.

---

## 6. Global Constraints

- **Validation gate**: `npm test`, `npm run typecheck` and `npm run build` pass,
  and `./check.sh` exits 0, before a feature is `done`.
- **No new runtime service**: no database, queue or second process without a
  design that justifies it; state lives in memory.
- **Wire contract**: every server↔client type lives in `shared/types.ts`.
  New fields are optional or defaulted so an older client still renders.
- **External calls only from the server** (except the Maps JS basemap), with
  a timeout and bounded concurrency, and only when a key is configured.
- **Tick budget**: one simulated second takes under 50 ms on the reference
  network, so 5× speed stays real time (target measured in FEAT-007).
- **Language**: UI text in Spanish (Catalan street and place names kept);
  code, specs and identifiers in English.
- **Spec before code** for `sdd: true` features. Up to 8 features may be
  `in_progress` at once (`feature_list.json#rules.maxConcurrent`); each sub-agent
  owns its files in the shared working tree.
