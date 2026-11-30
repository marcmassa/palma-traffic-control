import { linkAttribution } from './DataSourcesPanel';
import { useEffect, useRef, useState } from 'react';
import type {
  CorridorSegment,
  DynamicMessagePanel,
  IntersectionNode,
  LatLng,
  LiveSpeed,
  MapScope,
  MaritimeState,
} from '../../../shared/types';
import { clusterNodes, type NodeCluster } from '../mapClustering';
import { googleMaritimeLabels, lodForZoom, maritimeLayer } from '../maritimeLayout';
import type { RouteOverlayLine } from './RouteOverlay';

/* Minimal typings for the subset of the Maps JavaScript API we use. */
interface GoogleMapsSymbol {
  path: number;
  scale: number;
  fillColor: string;
  fillOpacity: number;
  strokeColor: string;
  strokeWeight: number;
  rotation?: number;
}

interface MarkerLabel {
  text: string;
  color: string;
  fontSize: string;
  fontWeight: string;
}

interface MapsEventListener {
  remove: () => void;
}

interface GoogleLatLngBounds {
  extend: (p: LatLng) => GoogleLatLngBounds;
}

interface GoogleMapsMap {
  setCenter: (latLng: LatLng) => void;
  setZoom: (zoom: number) => void;
  getZoom: () => number | undefined;
  fitBounds: (bounds: GoogleLatLngBounds | BoundsLiteral, padding?: number) => void;
  addListener: (event: string, handler: () => void) => MapsEventListener;
}

interface GoogleMapsTrafficLayer {
  setMap: (map: GoogleMapsMap | null) => void;
}

interface GoogleMapsMarker {
  setMap: (map: GoogleMapsMap | null) => void;
  setIcon: (icon: GoogleMapsSymbol) => void;
  setLabel: (label: MarkerLabel | null) => void;
  setPosition: (p: LatLng) => void;
  setTitle: (title: string) => void;
  setZIndex: (z: number) => void;
  addListener: (event: string, handler: () => void) => MapsEventListener;
}

interface GoogleMapsPolyline {
  setMap: (map: GoogleMapsMap | null) => void;
  setPath: (path: LatLng[]) => void;
  setOptions: (opts: Record<string, unknown>) => void;
  addListener?: (event: string, handler: () => void) => MapsEventListener;
}

interface GoogleMapsPolygon {
  setMap: (map: GoogleMapsMap | null) => void;
  setOptions: (opts: Record<string, unknown>) => void;
}

interface GoogleMapsNamespace {
  maps: {
    Map: new (el: HTMLElement, opts: Record<string, unknown>) => GoogleMapsMap;
    TrafficLayer: new () => GoogleMapsTrafficLayer;
    Marker: new (opts: Record<string, unknown>) => GoogleMapsMarker;
    Polyline: new (opts: Record<string, unknown>) => GoogleMapsPolyline;
    Polygon: new (opts: Record<string, unknown>) => GoogleMapsPolygon;
    LatLngBounds: new () => GoogleLatLngBounds;
    SymbolPath: { CIRCLE: number; FORWARD_CLOSED_ARROW: number };
  };
}

declare global {
  interface Window {
    google?: GoogleMapsNamespace;
    gm_authFailure?: () => void;
  }
}

interface BoundsLiteral {
  north: number;
  south: number;
  east: number;
  west: number;
}

interface GoogleMapsViewProps {
  apiKey: string;
  scope: MapScope;
  intersections: IntersectionNode[];
  segments: CorridorSegment[];
  panels: DynamicMessagePanel[];
  selectedId: string;
  selectedPanelId: string | null;
  showGoogleTraffic: boolean;
  showCorridors: boolean;
  onSelectIntersection: (id: string) => void;
  onSelectPanel: (panelId: string) => void;
  onFallbackToVectorMap: () => void;
  /** FEAT-004 R14: selected primary and alternative routes. */
  routeOverlay?: readonly RouteOverlayLine[];
  /** FEAT-005 R15: predicted bottlenecks, node id → onset minute. */
  predictedBottlenecks?: ReadonlyMap<string, number>;
  /** FEAT-009 R5: vessels, AtoN beacons and port zones. */
  maritime?: MaritimeState;
}

/**
 * Centre and zoom that fit `b` in a `widthPx × heightPx` container (Web Mercator).
 * Used instead of `fitBounds`, which could leave the longitude of the previous
 * view when called while the map was still settling.
 */
export function frameFor(
  b: BoundsLiteral,
  widthPx: number,
  heightPx: number,
  paddingPx = 24
): { center: { lat: number; lng: number }; zoom: number } {
  const w = Math.max(64, widthPx - 2 * paddingPx);
  const h = Math.max(64, heightPx - 2 * paddingPx);
  const mercY = (lat: number) => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
  const lngFrac = (b.east - b.west) / 360;
  const latFrac = (mercY(b.north) - mercY(b.south)) / (2 * Math.PI);
  const zoomX = Math.log2(w / 256 / lngFrac);
  const zoomY = Math.log2(h / 256 / latFrac);
  return {
    center: { lat: (b.north + b.south) / 2, lng: (b.east + b.west) / 2 },
    zoom: Math.max(9, Math.min(20, Math.floor(Math.min(zoomX, zoomY)))),
  };
}

const SCOPE_BOUNDS: Record<MapScope, BoundsLiteral> = {
  mallorca: { north: 39.97, south: 39.26, east: 3.48, west: 2.33 },
  palma: { north: 39.598, south: 39.548, east: 2.695, west: 2.612 },
};
/** Pan limits: the island plus a margin of sea. */
const MALLORCA_RESTRICTION: BoundsLiteral = { north: 40.2, south: 39.05, east: 3.75, west: 2.05 };

/** Zoom thresholds for level of detail. */
const ZOOM_URBAN_NODES = 12; // below: Palma signals collapse into clusters
const ZOOM_URBAN_SEGMENTS = 12; // below: urban corridors are hidden
const ZOOM_FULL_LABELS = 15; // from here: every node shows its countdown

const DARK_MAP_STYLES = [
  { elementType: 'geometry', stylers: [{ color: '#0b1220' }] },
  { elementType: 'labels.text.stroke', stylers: [{ color: '#0b1220' }] },
  { elementType: 'labels.text.fill', stylers: [{ color: '#8ea1b8' }] },
  { featureType: 'road', elementType: 'geometry', stylers: [{ color: '#1e293b' }] },
  { featureType: 'road', elementType: 'labels.text.fill', stylers: [{ color: '#9fb0c6' }] },
  { featureType: 'road.local', elementType: 'geometry', stylers: [{ color: '#172234' }] },
  { featureType: 'road.arterial', elementType: 'geometry', stylers: [{ color: '#273549' }] },
  { featureType: 'road.highway', elementType: 'geometry', stylers: [{ color: '#334155' }] },
  { featureType: 'water', elementType: 'geometry', stylers: [{ color: '#061527' }] },
  { featureType: 'poi', stylers: [{ visibility: 'off' }] },
  { featureType: 'transit.station', stylers: [{ visibility: 'simplified' }] },
];

function loadColor(loadPct: number): string {
  if (loadPct >= 75) return '#ef4444';
  if (loadPct >= 55) return '#f59e0b';
  return '#22c55e';
}

function liveSpeedColor(speed: LiveSpeed): string {
  if (speed === 'TRAFFIC_JAM') return '#b91c1c';
  if (speed === 'SLOW') return '#f97316';
  return '#4ade80';
}

function signalHex(color: IntersectionNode['signalColor']): string {
  if (color === 'GREEN') return '#22c55e';
  if (color === 'AMBER') return '#f59e0b';
  return '#ef4444';
}

function loadGoogleMapsScript(apiKey: string): Promise<void> {
  return new Promise((resolve, reject) => {
    if (window.google?.maps) {
      resolve();
      return;
    }

    const existing = document.querySelector<HTMLScriptElement>('script[data-gmaps-loader="true"]');
    if (existing) {
      existing.addEventListener('load', () => resolve(), { once: true });
      existing.addEventListener('error', () => reject(new Error('Error cargando Google Maps')), {
        once: true,
      });
      return;
    }

    const script = document.createElement('script');
    script.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(apiKey)}&language=es&region=ES`;
    script.async = true;
    script.defer = true;
    script.dataset.gmapsLoader = 'true';
    script.onload = () => resolve();
    script.onerror = () => reject(new Error('No se pudo cargar Google Maps JavaScript API'));
    document.head.appendChild(script);
  });
}

export interface ForecastMarkerSpec {
  nodeId: string;
  position: LatLng;
  title: string;
  visible: boolean;
}

/**
 * FEAT-005 R15: one ring marker per predicted bottleneck, with its onset in the
 * title. Same level of detail as the node markers: urban nodes only from
 * ZOOM_URBAN_NODES (below they are clustered), gateways and the selected node always.
 */
export function forecastMarkerSpecs(
  intersections: readonly IntersectionNode[],
  predicted: ReadonlyMap<string, number> | undefined,
  zoom: number,
  selectedId?: string
): ForecastMarkerSpec[] {
  if (!predicted || predicted.size === 0) return [];
  const specs: ForecastMarkerSpec[] = [];
  for (const node of intersections) {
    const onset = predicted.get(node.id);
    if (onset === undefined) continue;
    specs.push({
      nodeId: node.id,
      position: { lat: node.lat, lng: node.lng },
      title: `${node.code} ${node.name} · cuello de botella previsto en +${onset} min`,
      visible: node.kind === 'island-gateway' || node.id === selectedId || zoom >= ZOOM_URBAN_NODES,
    });
  }
  return specs;
}

function isPalmaPanel(panel: DynamicMessagePanel, nodesById: Map<string, IntersectionNode>): boolean {
  return nodesById.get(panel.sourceNodeId)?.kind === 'urban-signal';
}

export function GoogleMapsView({
  apiKey,
  scope,
  intersections,
  segments,
  panels,
  selectedId,
  selectedPanelId,
  showGoogleTraffic,
  showCorridors,
  onSelectIntersection,
  onSelectPanel,
  onFallbackToVectorMap,
  routeOverlay,
  predictedBottlenecks,
  maritime,
}: GoogleMapsViewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<GoogleMapsMap | null>(null);
  const trafficLayerRef = useRef<GoogleMapsTrafficLayer | null>(null);
  const markersRef = useRef<Map<string, GoogleMapsMarker>>(new Map());
  const clusterMarkersRef = useRef<Map<string, GoogleMapsMarker>>(new Map());
  const panelMarkersRef = useRef<Map<string, GoogleMapsMarker>>(new Map());
  const forecastMarkersRef = useRef<Map<string, GoogleMapsMarker>>(new Map());
  const polylinesRef = useRef<Map<string, GoogleMapsPolyline>>(new Map());
  /** FEAT-009 R5: port zones and vessel / beacon / port markers. */
  const seaPolygonsRef = useRef<Map<string, GoogleMapsPolygon>>(new Map());
  const seaMarkersRef = useRef<Map<string, GoogleMapsMarker>>(new Map());
  /** FEAT-008 R16: hover text per corridor (name, load and live-data attribution). */
  const hoverTextRef = useRef<Map<string, string>>(new Map());
  const livePolylinesRef = useRef<Map<string, GoogleMapsPolyline[]>>(new Map());
  const pathSignatureRef = useRef<Map<string, string>>(new Map());
  const clusterTargetsRef = useRef<Map<string, NodeCluster<IntersectionNode>>>(new Map());
  const selectHandlersRef = useRef({ onSelectIntersection, onSelectPanel });
  selectHandlersRef.current = { onSelectIntersection, onSelectPanel };

  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [mapReady, setMapReady] = useState(false);
  const [zoom, setZoom] = useState(scope === 'mallorca' ? 10 : 14);

  useEffect(() => {
    let cancelled = false;
    let zoomListener: MapsEventListener | null = null;
    setErrorMsg(null);

    window.gm_authFailure = () => {
      if (!cancelled) {
        setErrorMsg(
          'Google Maps rechazó la API Key (verifica facturación o restricciones de dominio en Google Cloud).'
        );
      }
    };

    loadGoogleMapsScript(apiKey)
      .then(() => {
        if (cancelled || !containerRef.current || !window.google?.maps) return;

        const map = new window.google.maps.Map(containerRef.current, {
          center: { lat: 39.635, lng: 2.86 },
          zoom: 10,
          minZoom: 9,
          maxZoom: 20,
          restriction: { latLngBounds: MALLORCA_RESTRICTION, strictBounds: false },
          gestureHandling: 'greedy',
          clickableIcons: false,
          styles: DARK_MAP_STYLES,
          mapTypeControl: false,
          streetViewControl: false,
          fullscreenControl: true,
        });
        {
          const f = frameFor(SCOPE_BOUNDS[scope], containerRef.current.clientWidth, containerRef.current.clientHeight);
          map.setCenter(f.center);
          map.setZoom(f.zoom);
        }

        const trafficLayer = new window.google.maps.TrafficLayer();
        if (showGoogleTraffic) trafficLayer.setMap(map);

        zoomListener = map.addListener('zoom_changed', () => {
          const z = map.getZoom();
          if (typeof z === 'number') setZoom(Math.round(z));
        });

        mapRef.current = map;
        trafficLayerRef.current = trafficLayer;
        setMapReady(true);
      })
      .catch((err: Error) => {
        if (!cancelled) setErrorMsg(err.message);
      });

    return () => {
      cancelled = true;
      zoomListener?.remove();
      for (const m of markersRef.current.values()) m.setMap(null);
      markersRef.current.clear();
      for (const m of clusterMarkersRef.current.values()) m.setMap(null);
      clusterMarkersRef.current.clear();
      for (const pm of panelMarkersRef.current.values()) pm.setMap(null);
      panelMarkersRef.current.clear();
      for (const fm of forecastMarkersRef.current.values()) fm.setMap(null);
      forecastMarkersRef.current.clear();
      for (const p of polylinesRef.current.values()) p.setMap(null);
      polylinesRef.current.clear();
      for (const list of livePolylinesRef.current.values()) for (const p of list) p.setMap(null);
      livePolylinesRef.current.clear();
      pathSignatureRef.current.clear();
      for (const p of seaPolygonsRef.current.values()) p.setMap(null);
      seaPolygonsRef.current.clear();
      for (const m of seaMarkersRef.current.values()) m.setMap(null);
      seaMarkersRef.current.clear();
      trafficLayerRef.current?.setMap(null);
      mapRef.current = null;
      setMapReady(false);
    };
    // The map is created once per key; scope/traffic changes are applied by the effects below.
  }, [apiKey]);

  // Frame the island or the city when the scope toggles
  useEffect(() => {
    const map = mapRef.current;
    const el = containerRef.current;
    if (!map || !el) return;
    const f = frameFor(SCOPE_BOUNDS[scope], el.clientWidth, el.clientHeight);
    map.setCenter(f.center);
    map.setZoom(f.zoom);
  }, [scope, mapReady]);

  useEffect(() => {
    if (!trafficLayerRef.current || !mapRef.current) return;
    trafficLayerRef.current.setMap(showGoogleTraffic ? mapRef.current : null);
  }, [showGoogleTraffic, mapReady]);

  // Corridors: real road geometry once Google snapped them, plus live speed stretches
  useEffect(() => {
    const map = mapRef.current;
    const gmaps = window.google?.maps;
    if (!map || !gmaps) return;

    const activeAltSet = new Set<string>();
    for (const p of panels) if (p.diversionPct > 0) activeAltSet.add(p.alternativeSegmentId);
    const weightScale = zoom >= 16 ? 1.8 : zoom >= 14 ? 1.4 : zoom >= 12 ? 1.1 : 0.8;

    for (const seg of segments) {
      const visible =
        showCorridors && (seg.scope === 'island' || zoom >= ZOOM_URBAN_SEGMENTS);
      const isAltActive = activeAltSet.has(seg.id);
      const color = isAltActive ? '#22d3ee' : loadColor(seg.currentLoadPct);
      const baseWeight = isAltActive ? 7 : seg.currentLoadPct >= 75 ? 6 : 5;
      const signature = `${seg.path.length}:${seg.path[0]?.lat}:${seg.path[seg.path.length - 1]?.lng}`;
      const pathChanged = pathSignatureRef.current.get(seg.id) !== signature;
      pathSignatureRef.current.set(seg.id, signature);

      const attribution = linkAttribution(seg);
      hoverTextRef.current.set(seg.id, `${seg.name} · carga ${seg.currentLoadPct}%${attribution ? ` · ${attribution}` : ''}`);
      let poly = polylinesRef.current.get(seg.id);
      if (!poly) {
        poly = new gmaps.Polyline({ path: seg.path, geodesic: false, clickable: true });
        const segId = seg.id;
        poly.addListener?.('mouseover', () => {
          if (containerRef.current) containerRef.current.title = hoverTextRef.current.get(segId) ?? '';
        });
        poly.addListener?.('mouseout', () => {
          if (containerRef.current) containerRef.current.title = '';
        });
        polylinesRef.current.set(seg.id, poly);
      } else if (pathChanged) {
        poly.setPath(seg.path);
      }
      poly.setOptions({
        strokeColor: color,
        // With live spans the band is a translucent halo around Google's own colours
        strokeOpacity: seg.liveSpans ? 0.35 : 0.85,
        strokeWeight: Math.round((seg.liveSpans ? baseWeight + 5 : baseWeight) * weightScale),
        zIndex: isAltActive ? 30 : 20,
        map: visible ? map : null,
      });

      const oldLive = livePolylinesRef.current.get(seg.id) ?? [];
      if (pathChanged || oldLive.length !== (seg.liveSpans?.length ?? 0)) {
        for (const p of oldLive) p.setMap(null);
        livePolylinesRef.current.set(
          seg.id,
          (seg.liveSpans ?? []).map(
            (span) =>
              new gmaps.Polyline({
                path: span.path,
                strokeColor: liveSpeedColor(span.speed),
                strokeOpacity: 0.95,
                clickable: false,
              })
          )
        );
      }
      for (const p of livePolylinesRef.current.get(seg.id) ?? []) {
        p.setOptions({
          strokeWeight: Math.max(2, Math.round(3 * weightScale)),
          zIndex: 40,
          map: visible ? map : null,
        });
      }
    }
  }, [segments, panels, showCorridors, zoom, mapReady]);

  // Selected routes (FEAT-004 R14): primary solid, alternatives dashed, each labelled with times
  useEffect(() => {
    const map = mapRef.current;
    const gmaps = window.google?.maps;
    if (!map || !gmaps || !routeOverlay || routeOverlay.length === 0) return;
    const drawn: Array<{ setMap: (m: GoogleMapsMap | null) => void }> = [];
    for (const line of routeOverlay) {
      if (line.path.length < 2) continue;
      const dashed = line.kind === 'alternative';
      drawn.push(
        new gmaps.Polyline({
          map,
          path: line.path,
          clickable: false,
          strokeColor: line.color,
          strokeOpacity: dashed ? 0 : 0.95,
          strokeWeight: line.width + 1,
          zIndex: dashed ? 60 : 70,
          ...(dashed
            ? {
                icons: [
                  {
                    icon: { path: 'M 0,-1 0,1', strokeOpacity: 1, strokeColor: line.color, scale: 3 },
                    offset: '0',
                    repeat: '14px',
                  },
                ],
              }
            : {}),
        })
      );
      const label = new gmaps.Marker({
        map,
        position: line.path[Math.floor(line.path.length / 2)],
        clickable: false,
        icon: { path: gmaps.SymbolPath.CIRCLE, scale: 0, fillColor: line.color, fillOpacity: 0, strokeColor: line.color, strokeWeight: 0 },
        label: { text: line.label, color: line.color, fontSize: '11px', fontWeight: '700' },
      });
      label.setZIndex(80);
      drawn.push(label);
    }
    return () => {
      for (const item of drawn) item.setMap(null);
    };
  }, [routeOverlay, mapReady]);

  // Intersections with level of detail and clustering
  useEffect(() => {
    const map = mapRef.current;
    const gmaps = window.google?.maps;
    if (!map || !gmaps) return;

    const urban = intersections.filter((n) => n.kind === 'urban-signal');
    const gateways = intersections.filter((n) => n.kind === 'island-gateway');
    const clusters =
      zoom < ZOOM_URBAN_NODES
        ? clusterNodes(urban, (360 / (256 * 2 ** zoom)) * 70) // ~70 px cells
        : urban.map((n) => ({ id: n.id, members: [n], lat: n.lat, lng: n.lng }));

    const shownSingles = new Set<string>();
    const shownClusters = new Set<string>();
    for (const c of clusters) {
      if (c.members.length === 1) shownSingles.add(c.members[0].id);
      else shownClusters.add(c.id);
    }
    for (const g of gateways) shownSingles.add(g.id);

    for (const node of intersections) {
      const visible = shownSingles.has(node.id);
      const isSelected = node.id === selectedId;
      const isGateway = node.kind === 'island-gateway';
      const showLabel = isSelected || isGateway || zoom >= ZOOM_FULL_LABELS || node.isBottleneck;
      const small = !isGateway && zoom < ZOOM_FULL_LABELS && !showLabel;
      const icon: GoogleMapsSymbol = {
        path: gmaps.SymbolPath.CIRCLE,
        scale: isSelected ? 13 : small ? 6 : node.isBottleneck ? 11 : 10,
        fillColor: signalHex(node.signalColor),
        fillOpacity: 0.95,
        strokeColor: isSelected ? '#22d3ee' : node.isBottleneck ? '#ef4444' : '#0f172a',
        strokeWeight: isSelected ? 3.5 : 2.5,
      };
      const label: MarkerLabel | null = showLabel
        ? { text: `${node.remainingSeconds}s`, color: '#041019', fontSize: '10px', fontWeight: '700' }
        : null;

      let marker = markersRef.current.get(node.id);
      if (!marker) {
        marker = new gmaps.Marker({ position: { lat: node.lat, lng: node.lng }, icon, label });
        marker.addListener('click', () => selectHandlersRef.current.onSelectIntersection(node.id));
        markersRef.current.set(node.id, marker);
      } else {
        marker.setIcon(icon);
        marker.setLabel(label);
      }
      marker.setTitle(
        `${node.code} ${node.name} · ${node.saturationPct}% saturación · ${node.avgWaitSeconds}s espera`
      );
      marker.setZIndex(isSelected ? 1000 : node.isBottleneck ? 500 : 100);
      marker.setMap(visible ? map : null);
    }

    clusterTargetsRef.current = new Map(clusters.filter((c) => c.members.length > 1).map((c) => [c.id, c]));
    for (const [id, marker] of clusterMarkersRef.current) {
      if (!shownClusters.has(id)) marker.setMap(null);
    }
    for (const c of clusters) {
      if (c.members.length < 2) continue;
      const worst = Math.max(...c.members.map((m) => m.saturationPct));
      const critical = c.members.filter((m) => m.isBottleneck).length;
      const icon: GoogleMapsSymbol = {
        path: gmaps.SymbolPath.CIRCLE,
        scale: 14 + Math.min(10, c.members.length),
        fillColor: loadColor(worst),
        fillOpacity: 0.88,
        strokeColor: '#e2e8f0',
        strokeWeight: 2,
      };
      const label: MarkerLabel = {
        text: String(c.members.length),
        color: '#041019',
        fontSize: '12px',
        fontWeight: '800',
      };
      let marker = clusterMarkersRef.current.get(c.id);
      if (!marker) {
        marker = new gmaps.Marker({ position: { lat: c.lat, lng: c.lng }, icon, label });
        marker.addListener('click', () => {
          const target = clusterTargetsRef.current.get(c.id);
          const m = mapRef.current;
          if (!target || !m) return;
          const bounds = new gmaps.LatLngBounds();
          for (const n of target.members) bounds.extend({ lat: n.lat, lng: n.lng });
          m.fitBounds(bounds, 80);
        });
        clusterMarkersRef.current.set(c.id, marker);
      } else {
        marker.setIcon(icon);
        marker.setLabel(label);
        marker.setPosition({ lat: c.lat, lng: c.lng });
      }
      marker.setTitle(
        `${c.members.length} semáforos (${critical} críticos) — clic para ampliar: ${c.members
          .map((m) => m.code)
          .join(', ')}`
      );
      marker.setZIndex(800);
      marker.setMap(map);
    }
  }, [intersections, selectedId, zoom, mapReady]);

  // Predicted bottlenecks (FEAT-005 R15): hollow violet ring around the node, onset in the title
  useEffect(() => {
    const map = mapRef.current;
    const gmaps = window.google?.maps;
    if (!map || !gmaps) return;
    const specs = forecastMarkerSpecs(intersections, predictedBottlenecks, zoom, selectedId);
    const shown = new Set(specs.map((s) => s.nodeId));
    for (const [id, marker] of forecastMarkersRef.current) {
      if (!shown.has(id)) {
        marker.setMap(null);
        forecastMarkersRef.current.delete(id);
      }
    }
    const icon: GoogleMapsSymbol = {
      path: gmaps.SymbolPath.CIRCLE,
      scale: zoom >= ZOOM_FULL_LABELS ? 19 : 17,
      fillColor: '#a78bfa',
      fillOpacity: 0,
      strokeColor: '#a78bfa',
      strokeWeight: 2,
    };
    for (const spec of specs) {
      let marker = forecastMarkersRef.current.get(spec.nodeId);
      if (!marker) {
        marker = new gmaps.Marker({ position: spec.position, icon });
        const nodeId = spec.nodeId;
        marker.addListener('click', () => selectHandlersRef.current.onSelectIntersection(nodeId));
        forecastMarkersRef.current.set(spec.nodeId, marker);
      } else {
        marker.setIcon(icon);
        marker.setPosition(spec.position);
      }
      marker.setTitle(spec.title);
      // Below the node marker, so clicks on the node itself still select it.
      marker.setZIndex(90);
      marker.setMap(spec.visible ? map : null);
    }
  }, [intersections, predictedBottlenecks, selectedId, zoom, mapReady]);

  // FEAT-009 R5: maritime layer with the same zoom LOD and greedy label placement as the vector map.
  useEffect(() => {
    const map = mapRef.current;
    const gmaps = window.google?.maps;
    if (!map || !gmaps) return;
    const layer = maritimeLayer(maritime, lodForZoom(zoom));
    const labels = googleMaritimeLabels(layer, zoom);

    const zoneIds = new Set(layer.zones.map((z) => z.id));
    for (const [id, poly] of seaPolygonsRef.current) {
      if (!zoneIds.has(id)) {
        poly.setMap(null);
        seaPolygonsRef.current.delete(id);
      }
    }
    for (const z of layer.zones) {
      const opts = {
        paths: z.path,
        strokeColor: z.color,
        strokeOpacity: 0.7,
        strokeWeight: 1.2,
        fillColor: z.color,
        fillOpacity: z.kind === 'berths' ? 0.14 : 0.07,
        clickable: false,
        zIndex: 5,
      };
      const poly = seaPolygonsRef.current.get(z.id);
      if (poly) poly.setOptions(opts);
      else {
        const created = new gmaps.Polygon(opts);
        created.setMap(map);
        seaPolygonsRef.current.set(z.id, created);
      }
    }

    const wanted = new Map<string, { position: LatLng; icon: GoogleMapsSymbol; title: string; label: MarkerLabel | null; z: number }>();
    for (const p of layer.ports) {
      wanted.set(`port:${p.id}`, {
        position: p.position,
        icon: { path: gmaps.SymbolPath.CIRCLE, scale: 7, fillColor: '#0b1322', fillOpacity: 1, strokeColor: p.alerts > 0 ? '#ef4444' : '#38bdf8', strokeWeight: 2 },
        title: p.title,
        label: { text: '⚓', color: '#e2e8f0', fontSize: '10px', fontWeight: '700' },
        z: 300,
      });
    }
    for (const a of layer.atons) {
      wanted.set(`aton:${a.id}`, {
        position: a.position,
        icon: { path: gmaps.SymbolPath.CIRCLE, scale: 4, fillColor: a.color, fillOpacity: 1, strokeColor: '#05070b', strokeWeight: 1 },
        title: a.title,
        label: labels.has(`aton:${a.id}`) ? { text: a.label, color: '#cbd5e1', fontSize: '9px', fontWeight: '600' } : null,
        z: 310,
      });
    }
    for (const v of layer.vessels) {
      wanted.set(`vessel:${v.id}`, {
        position: v.position,
        icon: {
          path: gmaps.SymbolPath.FORWARD_CLOSED_ARROW,
          scale: v.small ? 2.5 : 3.5,
          rotation: v.rotationDeg,
          fillColor: v.color,
          fillOpacity: 0.95,
          strokeColor: '#05070b',
          strokeWeight: 1,
        },
        title: v.title,
        label: labels.has(`vessel:${v.id}`) ? { text: v.label, color: '#e2e8f0', fontSize: '9px', fontWeight: '600' } : null,
        z: 320,
      });
    }
    for (const [id, marker] of seaMarkersRef.current) {
      if (!wanted.has(id)) {
        marker.setMap(null);
        seaMarkersRef.current.delete(id);
      }
    }
    for (const [id, w] of wanted) {
      let marker = seaMarkersRef.current.get(id);
      if (!marker) {
        marker = new gmaps.Marker({ position: w.position, icon: w.icon, label: w.label, clickable: false });
        seaMarkersRef.current.set(id, marker);
        marker.setMap(map);
      } else {
        marker.setPosition(w.position);
        marker.setIcon(w.icon);
        marker.setLabel(w.label);
      }
      marker.setTitle(w.title);
      marker.setZIndex(w.z);
    }
  }, [maritime, zoom, mapReady]);

  // PMV panels: urban ones only when the city is legible
  useEffect(() => {
    const map = mapRef.current;
    const gmaps = window.google?.maps;
    if (!map || !gmaps) return;
    const nodesById = new Map(intersections.map((n) => [n.id, n]));

    for (const panel of panels) {
      const isSelected = panel.id === selectedPanelId;
      const active = panel.diversionPct > 0;
      const visible = isSelected || !isPalmaPanel(panel, nodesById) || zoom >= ZOOM_URBAN_NODES;
      const icon: GoogleMapsSymbol = {
        path: gmaps.SymbolPath.CIRCLE,
        scale: isSelected ? 12 : 10,
        fillColor: active ? '#f59e0b' : '#334155',
        fillOpacity: 0.96,
        strokeColor: isSelected ? '#22d3ee' : '#05070b',
        strokeWeight: isSelected ? 3 : 2,
      };
      const label: MarkerLabel = {
        text: active ? `${panel.diversionPct}%` : 'PMV',
        color: active ? '#041019' : '#e2e8f0',
        fontSize: '9px',
        fontWeight: '700',
      };

      let marker = panelMarkersRef.current.get(panel.id);
      if (!marker) {
        marker = new gmaps.Marker({ position: { lat: panel.lat, lng: panel.lng }, icon, label });
        marker.addListener('click', () => selectHandlersRef.current.onSelectPanel(panel.id));
        panelMarkersRef.current.set(panel.id, marker);
      } else {
        marker.setIcon(icon);
        marker.setLabel(label);
      }
      marker.setTitle(`${panel.code} · ${panel.name} — ${panel.activeMessage}`);
      marker.setZIndex(isSelected ? 1100 : 700);
      marker.setMap(visible ? map : null);
    }
  }, [panels, intersections, selectedPanelId, zoom, mapReady]);

  if (errorMsg) {
    return (
      <div className="dialog-body" style={{ margin: '2rem auto', maxWidth: 480 }}>
        <div className="alert-banner" role="alert">
          <span>{errorMsg}</span>
        </div>
        <button type="button" className="btn btn-primary" onClick={onFallbackToVectorMap}>
          Cambiar al Mapa Vectorial Integrado de Mallorca
        </button>
      </div>
    );
  }

  return (
    <div className="google-map-wrap">
      <div
        ref={containerRef}
        className="google-map-canvas"
        aria-label="Mapa de Google Maps de Mallorca y accesos a Palma"
      />
      <div className="map-zoom-hint">
        {zoom < ZOOM_URBAN_NODES
          ? 'Vista insular · pulsa un grupo para ampliar Palma'
          : zoom < ZOOM_FULL_LABELS
            ? 'Vista urbana · acerca más para ver todos los tiempos de semáforo'
            : 'Vista de detalle · calles y fases en tiempo real'}
      </div>
    </div>
  );
}
