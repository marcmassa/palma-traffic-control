# Design — Maritime traffic layer from AIS

> Technical decisions for FEAT-009. Reuses the FEAT-008 provider pattern
> (server-side keys, quotas, redaction, backoff) and the FEAT-005 calendar.

## Summary

An `AisProvider` (first implementation: aisstream.io WebSocket stream filtered by
a bounding box) feeds a `MaritimeStore` keyed by MMSI and AtoN id. A
`PortMonitor` evaluates port zones each 10 s: arrivals, ETAs, approach and
anchorage counts, CPA/TCPA between moving vessels, and AtoN health. A
`ArrivalBridge` turns ETAs of ferries and cruise ships into FEAT-005 surges on
the road origins next to each port and asks for a new forecast, so the FEAT-006
planner prepares signal/diversion plans before docking. Without AIS, a bundled
schedule of port calls drives the same bridge. Nothing is ever transmitted to
ships or beacons.

## Affected Files

| File | Action | Reason |
|------|--------|--------|
| `server/maritime/aisProvider.ts` | create | Adapter interface + aisstream.io client, bbox, reconnect, backoff (R1, R2) |
| `server/maritime/decode.ts` | create | Normalise provider messages, validation rules (R3, R4) |
| `server/maritime/store.ts` | create | Vessel/AtoN state, 30-min expiry (R3) |
| `server/maritime/ports.ts` | create | Port zones (Palma, Alcúdia), capacities, AtoN registry, road origins (R6–R12) |
| `server/maritime/monitor.ts` | create | Arrivals, ETA, alerts, CPA/TCPA (R6–R12) |
| `server/maritime/bridge.ts` | create | Surges into FEAT-005 calendar, forecast trigger, scheduled fallback (R13–R15) |
| `server/maritime/schedule.ts` | create | Bundled sample port calls (R15) |
| `server/index.ts` | modify | Wire provider, include maritime state and alerts |
| `shared/types.ts` | modify | `Vessel`, `AtoN`, `PortZone`, `MaritimeAlert`, `maritime?` in state |
| `client/src/components/*Map*.tsx` | modify | Maritime layer with LOD and label placement (R5) |
| `server/maritime/*.test.ts` | create | Fixture-based tests per R |
| `.env.example` | modify | `AIS_PROVIDER`, `AISSTREAM_API_KEY` |
| `server/maritime/privacy.ts` | create | Per-day pseudonyms for non-commercial vessels, retention (R17, R18) |
| `server/compliance/registers.ts`, `docs/legal/*` | modify | aisstream.io in provider register and record of processing (R19) |
| `server/planner/generators.ts` | modify | Arrival-triggered signal-plan candidates for port exits (R21) |
| `client/src/citizen/**` | modify | Expected ferry/cruise arrivals and road impact only (R20) |

## Signatures and Structures

```ts
interface Vessel { mmsi: string; name?: string; type: 'ferry'|'passenger'|'cargo'|'tanker'|'pleasure'|'other';
  lat: number; lng: number; cogDeg: number; sogKn: number; headingDeg?: number; lengthM?: number;
  destination?: string; lastSeen: number; navStatus?: 'underway'|'anchored'|'moored'|'other';
  etaByPort?: Record<string, string /* ISO */> }
interface AtoN { id: string; name: string; lat: number; lng: number; chartedLat: number; chartedLng: number;
  toleranceM: number; expectedIntervalSec: number; offPosition: boolean; lastSeen: number }
interface PortZone { id: 'palma'|'alcudia'; approach: LatLng[]; anchorage: LatLng[]; berths: LatLng[];
  approachCapacity: number; anchorageCapacity: number; roadOriginIds: string[] }
type MaritimeAlert = { id: string; kind: 'approach-congestion'|'anchorage-occupancy'|'close-quarters'
  |'beacon-silent'|'beacon-off-position'; portId?: string; subjectIds: string[]; raisedAtIso: string };

function cpa(a: Vessel, b: Vessel): { cpaNm: number; tcpaMin: number };   // flat-earth local ENU
function etaSeconds(v: Vessel, port: PortZone): number | null;
function surgeForArrival(v: Vessel, port: PortZone, etaIso: string): Surge;   // FEAT-005 type
```

## Algorithm / Flow

```
ingest: provider msg → decode/validate (R4) → store.upsert; expire > 30 min
every 10 s (monitor):
  per port: count approach/anchorage vessels (point-in-polygon) → alerts R8/R9 with 10-min persistence
  pairs of moving vessels in port zones (sog > 2 kn): cpa/tcpa → R10
  AtoN: now − lastSeen > 3 × interval → R11; offPosition or distance > tolerance → R12
  ferries/passenger: arrival when in berth polygon and sog < 1 kn for 3 min (R6); ETA (R7)
bridge: ETA < 90 min → upsert surge(id = mmsi+port) on port road origins (R13)
        size: ferry vehicles = table(lengthM), cruise passengers = table(lengthM) × 0.25 drive share
        shape: triangular over 60 min after docking; ETA shift > 10 min → re-forecast (R14)
fallback: no data 10 min → scheduled calls drive the bridge; maritime.source = 'scheduled' (R15)
```

## Error Handling

| Condition | Response |
|-----------|----------|
| Provider disconnect | Reconnect with backoff 1→30 min; status `degraded/down` like FEAT-008 |
| Invalid report | Discarded and counted (R4) |
| Unknown destination text | ETA only by course rule; no surge if no port matches |
| Key rejected | Status `down`, event without key text (R2) |

## Compliance amendment (2026-11-30)

Pseudonyms are HMAC-SHA256(daily key, MMSI) truncated, with the daily key held
in memory only and rotated at local midnight, so identifiers cannot be linked
across days (R17). Commercial vessels (ferry, passenger, cargo, tanker) keep
their public name and MMSI because they are not personal data. Maritime actions
go through the FEAT-010 actuation gateway as actor `maritime` (R22). The citizen
page receives a dedicated `arrivals` list computed server-side (R20).

## Discarded Alternative

**Polling a commercial vessel-positions REST API (MarineTraffic/Kpler).** Gives
curated data but is expensive, rate-limited (minutes between positions) and too
slow for close-quarters detection. A streaming AIS feed gives seconds-level
updates at low or no cost; a commercial adapter can be added behind the same
interface.

## Risks and Edge Cases

- AIS gaps and spoofing: validation (R4) and the 30-min expiry bound the impact;
  advisory-only status (R16) keeps safety decisions with the port authority.
- Surge sizing is a rough table (Q2); visible in the calendar so operators can
  correct it.
- Pleasure craft flood in summer: CPA only among vessels > 2 kn inside port
  zones and class A (or length > 20 m) to keep pairs manageable.
- Data licensing of the AIS provider: in-memory only, attribution shown.
