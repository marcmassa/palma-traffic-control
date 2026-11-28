import { useEffect, useRef, useState } from 'react';
import type { CorridorSegment, IntersectionNode } from '../../../shared/types';

interface GoogleMapsSymbol {
  path: number;
  scale: number;
  fillColor: string;
  fillOpacity: number;
  strokeColor: string;
  strokeWeight: number;
}

interface GoogleMapsMap {
  setCenter?: (latLng: { lat: number; lng: number }) => void;
}

interface GoogleMapsTrafficLayer {
  setMap: (map: GoogleMapsMap | null) => void;
}

interface GoogleMapsMarker {
  setMap: (map: GoogleMapsMap | null) => void;
  setIcon: (icon: GoogleMapsSymbol) => void;
  setLabel: (label: { text: string; color: string; fontSize: string; fontWeight: string }) => void;
  addListener: (event: string, handler: () => void) => void;
}

interface GoogleMapsPolyline {
  setMap: (map: GoogleMapsMap | null) => void;
  setOptions: (opts: {
    strokeColor?: string;
    strokeWeight?: number;
    map?: GoogleMapsMap | null;
  }) => void;
}

interface GoogleMapsNamespace {
  maps: {
    Map: new (el: HTMLElement, opts: Record<string, unknown>) => GoogleMapsMap;
    TrafficLayer: new () => GoogleMapsTrafficLayer;
    Marker: new (opts: Record<string, unknown>) => GoogleMapsMarker;
    Polyline: new (opts: Record<string, unknown>) => GoogleMapsPolyline;
    SymbolPath: { CIRCLE: number };
  };
}

declare global {
  interface Window {
    google?: GoogleMapsNamespace;
    gm_authFailure?: () => void;
  }
}

interface GoogleMapsViewProps {
  apiKey: string;
  intersections: IntersectionNode[];
  segments: CorridorSegment[];
  selectedId: string;
  showGoogleTraffic: boolean;
  showCorridors: boolean;
  onSelectIntersection: (id: string) => void;
  onFallbackToVectorMap: () => void;
}

const DARK_MAP_STYLES = [
  { elementType: 'geometry', stylers: [{ color: '#0b1220' }] },
  { elementType: 'labels.text.stroke', stylers: [{ color: '#0b1220' }] },
  { elementType: 'labels.text.fill', stylers: [{ color: '#8ea1b8' }] },
  { featureType: 'road', elementType: 'geometry', stylers: [{ color: '#1e293b' }] },
  { featureType: 'road.arterial', elementType: 'geometry', stylers: [{ color: '#273549' }] },
  { featureType: 'road.highway', elementType: 'geometry', stylers: [{ color: '#334155' }] },
  { featureType: 'water', elementType: 'geometry', stylers: [{ color: '#061527' }] },
  { featureType: 'poi', stylers: [{ visibility: 'off' }] },
];

function loadColor(loadPct: number): string {
  if (loadPct >= 75) return '#ef4444';
  if (loadPct >= 55) return '#f59e0b';
  return '#22c55e';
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

export function GoogleMapsView({
  apiKey,
  intersections,
  segments,
  selectedId,
  showGoogleTraffic,
  showCorridors,
  onSelectIntersection,
  onFallbackToVectorMap,
}: GoogleMapsViewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<GoogleMapsMap | null>(null);
  const trafficLayerRef = useRef<GoogleMapsTrafficLayer | null>(null);
  const markersRef = useRef<Map<string, GoogleMapsMarker>>(new Map());
  const polylinesRef = useRef<Map<string, GoogleMapsPolyline>>(new Map());
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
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
          center: { lat: 39.5738, lng: 2.6485 },
          zoom: 14,
          styles: DARK_MAP_STYLES,
          mapTypeControl: false,
          streetViewControl: false,
          fullscreenControl: false,
        });

        const trafficLayer = new window.google.maps.TrafficLayer();
        if (showGoogleTraffic) {
          trafficLayer.setMap(map);
        }

        mapRef.current = map;
        trafficLayerRef.current = trafficLayer;
      })
      .catch((err: Error) => {
        if (!cancelled) {
          setErrorMsg(err.message);
        }
      });

    return () => {
      cancelled = true;
      for (const m of markersRef.current.values()) m.setMap(null);
      markersRef.current.clear();
      for (const p of polylinesRef.current.values()) p.setMap(null);
      polylinesRef.current.clear();
      trafficLayerRef.current?.setMap(null);
      mapRef.current = null;
    };
  }, [apiKey]);

  // Toggle TrafficLayer
  useEffect(() => {
    if (!trafficLayerRef.current || !mapRef.current) return;
    trafficLayerRef.current.setMap(showGoogleTraffic ? mapRef.current : null);
  }, [showGoogleTraffic]);

  // Sync corridors and signal markers
  useEffect(() => {
    const map = mapRef.current;
    const gmaps = window.google?.maps;
    if (!map || !gmaps) return;

    for (const seg of segments) {
      let poly = polylinesRef.current.get(seg.id);
      if (!poly) {
        poly = new gmaps.Polyline({
          path: seg.path,
          geodesic: true,
          strokeOpacity: 0.82,
          strokeWeight: 5,
          map: showCorridors ? map : null,
        });
        polylinesRef.current.set(seg.id, poly);
      } else {
        poly.setOptions({
          strokeColor: loadColor(seg.currentLoadPct),
          strokeWeight: seg.currentLoadPct >= 75 ? 6 : 4,
          map: showCorridors ? map : null,
        });
      }
    }

    for (const node of intersections) {
      const isSelected = node.id === selectedId;
      const color = signalHex(node.signalColor);
      let marker = markersRef.current.get(node.id);
      const icon: GoogleMapsSymbol = {
        path: gmaps.SymbolPath.CIRCLE,
        scale: isSelected ? 13 : node.isBottleneck ? 11 : 9,
        fillColor: color,
        fillOpacity: 0.95,
        strokeColor: isSelected ? '#22d3ee' : node.isBottleneck ? '#ef4444' : '#0f172a',
        strokeWeight: isSelected ? 3.5 : 2.5,
      };

      if (!marker) {
        marker = new gmaps.Marker({
          position: { lat: node.lat, lng: node.lng },
          map,
          title: `${node.code} ${node.name}`,
          label: {
            text: `${node.remainingSeconds}s`,
            color: '#041019',
            fontSize: '10px',
            fontWeight: '700',
          },
          icon,
        });
        marker.addListener('click', () => onSelectIntersection(node.id));
        markersRef.current.set(node.id, marker);
      } else {
        marker.setIcon(icon);
        marker.setLabel({
          text: `${node.remainingSeconds}s`,
          color: '#041019',
          fontSize: '10px',
          fontWeight: '700',
        });
      }
    }
  }, [intersections, segments, selectedId, showCorridors, onSelectIntersection]);

  if (errorMsg) {
    return (
      <div className="dialog-body" style={{ margin: '2rem auto', maxWidth: 480 }}>
        <div className="alert-banner" role="alert">
          <span>{errorMsg}</span>
        </div>
        <button type="button" className="btn btn-primary" onClick={onFallbackToVectorMap}>
          Cambiar al Mapa Vectorial Integrado de Palma
        </button>
      </div>
    );
  }

  return <div ref={containerRef} className="google-map-canvas" aria-label="Mapa de Google Maps de Palma de Mallorca" />;
}
