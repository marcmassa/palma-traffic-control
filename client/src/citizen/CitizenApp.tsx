import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BellOff, BellRing, Navigation, Radio, TriangleAlert, X } from 'lucide-react';
import {
  buildAppleMapsUrl,
  buildGoogleMapsUrl,
  findNewAdvisories,
  isNotifiable,
  overallTrafficStatus,
  trafficLevelFromLoad,
  type TrafficLevel,
} from '../../../shared/citizen';
import type { CitizenAdvisory } from '../../../shared/types';
import { CitizenMap, loadColor, type CitizenMapScope } from './CitizenMap';
import {
  disableBackgroundPush,
  enableBackgroundPush,
  notificationSupport,
  registerServiceWorker,
  requestPermissionAfterNotice,
  showAdvisoryNotification,
} from './notifications';
import { useLiveState } from './useLiveState';
import { ConsentBanner } from './consent/ConsentBanner';
import { readConsent, saveConsent, type ConsentRecord } from './consent/store';
import { PushNoticeDialog } from './PushNoticeDialog';
import { Attributions, LegalLinks, SimulationDisclosure } from '../compliance/SimulationDisclosure';
import { ArrivalsCard } from './ArrivalsCard';
import { CITIZEN_KPI_DISCLOSURE } from '../../../shared/compliance';

const ROADS_COLLAPSED = 6;
/** Neutral dot for links whose value is withheld (FEAT-010 R12); same grey as the map. */
const NO_DATA_COLOR = '#64748b';

const LEVEL_LABEL: Record<TrafficLevel, string> = {
  fluid: 'Fluido',
  dense: 'Denso',
  congested: 'Retenciones',
};

function advisoryIdFromUrl(url: string): string | null {
  return new URL(url, window.location.origin).searchParams.get('aviso');
}

function sinceLabel(iso: string): string {
  return new Date(iso).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
}

function kindLabel(advisory: CitizenAdvisory): string {
  if (advisory.kind === 'diversion') return 'Desvío recomendado';
  // FEAT-010 R12 (decision 2026-11-29 c): the server never sends `live-jam` to the citizen page.
  if (advisory.kind === 'incident') return 'Incidencia confirmada';
  return 'Tráfico muy denso';
}

function AdvisoryCard({ advisory, highlighted }: { advisory: CitizenAdvisory; highlighted: boolean }) {
  const ref = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (highlighted) ref.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [highlighted]);

  return (
    <article
      ref={ref}
      id={`aviso-${advisory.id}`}
      className={`cz-advisory cz-advisory--${advisory.severity}${highlighted ? ' is-highlighted' : ''}`}
    >
      <p className="cz-advisory-meta">
        <span className="cz-tag">{kindLabel(advisory)}</span>
        {advisory.trigger && (
          <span>{advisory.trigger === 'operator' ? 'Centro de control' : 'Sistema automático'}</span>
        )}
        <span>desde las {sinceLabel(advisory.since)}</span>
      </p>
      <h3>{advisory.title}</h3>

      {advisory.kind === 'diversion' ? (
        <dl className="cz-facts">
          <div>
            <dt>Evita</dt>
            <dd>{advisory.affectedRoad}</dd>
          </div>
          <div>
            <dt>Ve por</dt>
            <dd>{advisory.alternativeRoad}</dd>
          </div>
          {advisory.estimatedSavingMin ? (
            <div>
              <dt>Ahorro estimado</dt>
              <dd>≈ {advisory.estimatedSavingMin} min</dd>
            </div>
          ) : null}
        </dl>
      ) : (
        <p className="cz-advisory-detail">{advisory.detail}</p>
      )}

      {advisory.panelMessage && (
        <p className="cz-pmv" lang="ca">
          <span className="visually-hidden">Mensaje en el panel de carretera: </span>
          {advisory.panelMessage}
        </p>
      )}

      {advisory.route && (
        <div className="cz-nav-actions">
          <a
            className="cz-nav-button"
            href={buildGoogleMapsUrl(advisory.route)}
            target="_blank"
            rel="noopener noreferrer"
          >
            <Navigation aria-hidden="true" size={22} />
            Google Maps
          </a>
          <a
            className="cz-nav-button"
            href={buildAppleMapsUrl(advisory.route)}
            target="_blank"
            rel="noopener noreferrer"
          >
            <Navigation aria-hidden="true" size={22} />
            Apple Maps
          </a>
        </div>
      )}
    </article>
  );
}

export function CitizenApp() {
  const { state, connected } = useLiveState();
  const [banner, setBanner] = useState<CitizenAdvisory | null>(null);
  const [highlightId, setHighlightId] = useState<string | null>(() =>
    advisoryIdFromUrl(window.location.href)
  );
  const [permission, setPermission] = useState<NotificationPermission>(() =>
    'Notification' in window ? Notification.permission : 'default'
  );
  const [backgroundPush, setBackgroundPush] = useState(false);
  const [mapScope, setMapScope] = useState<CitizenMapScope>('palma');
  const [showAllRoads, setShowAllRoads] = useState(false);
  const seenIdsRef = useRef<Set<string> | null>(null);
  const registrationRef = useRef<ServiceWorkerRegistration | null>(null);
  const support = useMemo(notificationSupport, []);
  // FEAT-010 R10/R11: consent choice, asked on the first visit and from the permanent link.
  const [consent, setConsent] = useState<ConsentRecord | null>(() => readConsent());
  const [consentOpen, setConsentOpen] = useState<boolean>(
    () => readConsent() === null || new URL(window.location.href).searchParams.has('consentimiento')
  );
  // FEAT-010 R7: the notice dialog resolves this before the browser permission prompt.
  const noticeResolveRef = useRef<((accepted: boolean) => void) | null>(null);
  const [noticeOpen, setNoticeOpen] = useState(false);

  // Renew background push only for a citizen who already turned notifications on
  // (no service worker, no storage, no prompt otherwise).
  useEffect(() => {
    let active = true;
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    void registerServiceWorker().then(async (registration) => {
      registrationRef.current = registration;
      if (registration && 'Notification' in window && Notification.permission === 'granted') {
        const enabled = await enableBackgroundPush(registration);
        if (active) setBackgroundPush(enabled);
      }
    });

    const onMessage = (event: MessageEvent) => {
      const data = event.data as { type?: string; url?: string } | null;
      if (data?.type === 'open-advisory' && data.url) setHighlightId(advisoryIdFromUrl(data.url));
    };
    navigator.serviceWorker?.addEventListener('message', onMessage);
    return () => {
      active = false;
      navigator.serviceWorker?.removeEventListener('message', onMessage);
    };
  }, []);

  // Tell new advisories from the ones already active when the page loaded.
  const advisories = state?.advisories;
  useEffect(() => {
    if (!advisories) return;
    if (!seenIdsRef.current) {
      seenIdsRef.current = new Set(advisories.map((a) => a.id));
      return;
    }
    const fresh = findNewAdvisories(seenIdsRef.current, advisories);
    for (const advisory of fresh) seenIdsRef.current.add(advisory.id);
    const toAnnounce = fresh.filter(isNotifiable);
    if (toAnnounce.length === 0) return;

    setBanner(toAnnounce[0]);
    const registration = registrationRef.current;
    if (registration && 'Notification' in window && Notification.permission === 'granted') {
      for (const advisory of toAnnounce) {
        void showAdvisoryNotification(registration, advisory).catch(() => {});
      }
    }
  }, [advisories]);

  // A deep link to an advisory that has ended shows a short note, then clears itself.
  const highlightMissing =
    highlightId !== null && advisories !== undefined && !advisories.some((a) => a.id === highlightId);
  useEffect(() => {
    if (!highlightMissing) return;
    const timer = window.setTimeout(() => setHighlightId(null), 8000);
    return () => window.clearTimeout(timer);
  }, [highlightMissing]);

  const handleEnableNotifications = useCallback(async () => {
    if (!('Notification' in window)) return;
    const result = await requestPermissionAfterNotice(
      () =>
        new Promise<boolean>((resolve) => {
          noticeResolveRef.current = resolve;
          setNoticeOpen(true);
        })
    );
    if (result === 'dismissed') return;
    setPermission(result);
    if (result !== 'granted') return;
    const registration = registrationRef.current ?? (await registerServiceWorker());
    registrationRef.current = registration;
    if (registration) setBackgroundPush(await enableBackgroundPush(registration));
  }, []);

  const closeNotice = useCallback((accepted: boolean) => {
    setNoticeOpen(false);
    noticeResolveRef.current?.(accepted);
    noticeResolveRef.current = null;
  }, []);

  const handleDisableNotifications = useCallback(async () => {
    await disableBackgroundPush(registrationRef.current);
    setBackgroundPush(false);
  }, []);

  const chooseConsent = useCallback((categories: ConsentRecord['categories']) => {
    setConsent(saveConsent(categories));
    setConsentOpen(false);
  }, []);

  const showAdvisory = useCallback((id: string) => {
    setHighlightId(id);
    setBanner(null);
  }, []);

  const compliance = (
    <>
      {consentOpen && (
        <ConsentBanner current={consent} onChoose={chooseConsent} onClose={consent ? () => setConsentOpen(false) : undefined} />
      )}
      {noticeOpen && <PushNoticeDialog onAccept={() => closeNotice(true)} onCancel={() => closeNotice(false)} />}
    </>
  );
  const footer = (
    <footer className="cz-footer">
      <p>No manipules el móvil mientras conduces.</p>
      <SimulationDisclosure className="cz-disclosure" />
      <p className="cz-disclosure" data-compliance="citizen-kpi-source">
        {CITIZEN_KPI_DISCLOSURE}
      </p>
      {state && <Attributions ids={state.attributions ?? []} className="cz-attributions" />}
      <LegalLinks onConsentSettings={() => setConsentOpen(true)} />
    </footer>
  );

  if (!state) {
    return (
      <>
        <main className="cz-shell">
          <h1 className="visually-hidden">Tráfico de Palma</h1>
          <p className="cz-loading" role="status">
            Conectando con el centro de control de tráfico…
          </p>
          {footer}
        </main>
        {compliance}
      </>
    );
  }

  const status = overallTrafficStatus(state.kpis);
  const mainAdvisories = state.advisories.filter((a) => a.kind !== 'bottleneck');
  const densePoints = state.advisories.filter((a) => a.kind === 'bottleneck');
  const diversionList = state.advisories.filter((a) => a.kind === 'diversion');
  const affectedIds = new Set(mainAdvisories.flatMap((a) => a.affectedSegmentId ?? []));
  const alternativeIds = new Set(diversionList.flatMap((a) => a.alternativeSegmentId ?? []));
  // R12: links without a value (Google-derived, withheld) go last, as "sin dato".
  const shownLoad = (s: (typeof state.segments)[number]) => (s.googleRestricted ? undefined : s.currentLoadPct) ?? -1;
  const roads = [...state.segments].sort((a, b) => shownLoad(b) - shownLoad(a));
  const visibleRoads = showAllRoads ? roads : roads.slice(0, ROADS_COLLAPSED);
  return (
    <>
    <main className="cz-shell">
      <header className="cz-header">
        <div>
          <p className="cz-brand">Proxffic</p>
          <h1>Tráfico de Palma</h1>
        </div>
        <p className={`cz-live${connected ? ' is-on' : ''}`} role="status">
          <Radio aria-hidden="true" size={16} />
          {connected ? 'En directo' : 'Reconectando…'}
        </p>
      </header>

      <div aria-live="assertive">
        {banner && (
          <div className="cz-banner">
            <BellRing aria-hidden="true" size={26} />
            <button type="button" className="cz-banner-main" onClick={() => showAdvisory(banner.id)}>
              <strong>Nuevo aviso</strong>
              <span>{banner.title}</span>
            </button>
            <button
              type="button"
              className="cz-icon-button"
              aria-label="Cerrar aviso"
              onClick={() => setBanner(null)}
            >
              <X aria-hidden="true" size={22} />
            </button>
          </div>
        )}
      </div>

      <section className={`cz-status cz-status--${status.level}`} aria-label="Estado general del tráfico">
        <p className="cz-status-label">{status.label}</p>
        <p className="cz-status-summary">{status.summary}</p>
        <p className="cz-status-source">
          {state.kpiSource !== 'simulation' && state.googleLiveSegments > 0 && state.googleTrafficSyncedAt
            ? `Con tráfico real de Google · actualizado ${state.googleTrafficSyncedAt}`
            : 'Estimación del modelo de tráfico de la red'}
        </p>
      </section>

      <section aria-labelledby="cz-avisos-title">
        <h2 id="cz-avisos-title">
          Avisos activos <span className="cz-count">{mainAdvisories.length}</span>
        </h2>
        {highlightMissing && (
          <p className="cz-note">El aviso que has abierto ya no está activo.</p>
        )}
        {mainAdvisories.length === 0 ? (
          <p className="cz-empty">Sin desvíos ni retenciones reales en este momento.</p>
        ) : (
          mainAdvisories.map((advisory) => (
            <AdvisoryCard
              key={advisory.id}
              advisory={advisory}
              highlighted={advisory.id === highlightId}
            />
          ))
        )}
        {mainAdvisories.some((a) => a.route) && (
          <p className="cz-note">
            La ruta se abre en tu app de mapas desde tu posición. Con el móvil conectado al coche,
            la navegación se ve en Android Auto o CarPlay. Configúrala antes de arrancar.
          </p>
        )}
        {densePoints.length > 0 && (
          <details className="cz-dense">
            <summary>
              <TriangleAlert aria-hidden="true" size={18} />
              Puntos con tráfico muy denso ({densePoints.length})
            </summary>
            <ul>
              {densePoints.map((advisory) => (
                <li key={advisory.id}>{advisory.affectedRoad}</li>
              ))}
            </ul>
          </details>
        )}
      </section>

      <ArrivalsCard arrivals={state.arrivals} />

      <section className="cz-card" aria-labelledby="cz-notif-title">
        <h2 id="cz-notif-title">Avisos en tu móvil</h2>
        {support === 'unsupported' && (
          <p className="cz-note">Este navegador no admite notificaciones. Los avisos aparecen aquí mientras tengas la página abierta.</p>
        )}
        {support === 'needs-install' && (
          <p className="cz-note">
            En iPhone y iPad, pulsa Compartir y «Añadir a pantalla de inicio». Abre la app desde el
            icono y podrás activar los avisos.
          </p>
        )}
        {support === 'ready' && permission === 'default' && (
          <>
            <p className="cz-note">Recibe una notificación cuando se active un desvío o haya una retención real.</p>
            <button type="button" className="cz-primary-button" onClick={handleEnableNotifications}>
              <BellRing aria-hidden="true" size={22} />
              Activar avisos
            </button>
          </>
        )}
        {support === 'ready' && permission === 'granted' && (
          <p className="cz-note cz-note--ok">
            <BellRing aria-hidden="true" size={18} />
            {backgroundPush
              ? 'Avisos activados, también con la app cerrada.'
              : 'Avisos activados mientras esta página siga abierta (puede estar en segundo plano).'}
          </p>
        )}
        {support === 'ready' && permission === 'granted' && backgroundPush && (
          <button type="button" className="cz-secondary-button" onClick={handleDisableNotifications}>
            <BellOff aria-hidden="true" size={22} />
            Desactivar avisos en segundo plano
          </button>
        )}
        {support === 'ready' && permission === 'denied' && (
          <p className="cz-note">
            <BellOff aria-hidden="true" size={18} />
            Las notificaciones están bloqueadas. Puedes permitirlas en los ajustes del navegador para este sitio.
          </p>
        )}
      </section>

      <section className="cz-card" aria-labelledby="cz-map-title">
        <div className="cz-card-head">
          <h2 id="cz-map-title">Mapa de carga</h2>
          <div className="cz-toggle" role="group" aria-label="Zona del mapa">
            {(['palma', 'mallorca'] as const).map((scope) => (
              <button
                key={scope}
                type="button"
                aria-pressed={mapScope === scope}
                onClick={() => setMapScope(scope)}
              >
                {scope === 'palma' ? 'Palma' : 'Mallorca'}
              </button>
            ))}
          </div>
        </div>
        <CitizenMap
          scope={mapScope}
          segments={state.segments}
          affectedIds={affectedIds}
          alternativeIds={alternativeIds}
        />
        <ul className="cz-legend">
          <li><span style={{ background: loadColor(0) }} />Fluido</li>
          <li><span style={{ background: loadColor(60) }} />Denso</li>
          <li><span style={{ background: loadColor(90) }} />Retenciones</li>
          <li><span className="cz-legend-alt" />Ruta recomendada</li>
        </ul>
      </section>

      <section className="cz-card" aria-labelledby="cz-roads-title">
        <h2 id="cz-roads-title">Vías más cargadas</h2>
        <ul className="cz-roads">
          {visibleRoads.map((seg) => {
            const load = seg.googleRestricted ? undefined : seg.currentLoadPct;
            const time = seg.googleRestricted ? undefined : seg.travelTimeSec;
            return (
              <li key={seg.id}>
                <span
                  className="cz-road-dot"
                  style={{ background: load === undefined ? NO_DATA_COLOR : loadColor(load) }}
                />
                <span className="cz-road-name">{seg.name}</span>
                <span className="cz-road-state">
                  {load === undefined || time === undefined
                    ? 'sin dato'
                    : `${LEVEL_LABEL[trafficLevelFromLoad(load)]} · ${Math.max(1, Math.round(time / 60))} min`}
                </span>
              </li>
            );
          })}
        </ul>
        <button
          type="button"
          className="cz-secondary-button"
          aria-expanded={showAllRoads}
          onClick={() => setShowAllRoads((value) => !value)}
        >
          {showAllRoads ? 'Ver menos' : `Ver las ${roads.length} vías`}
        </button>
      </section>

      {footer}
    </main>
    {compliance}
    </>
  );
}
