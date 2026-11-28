import { useEffect, useState } from 'react';
import type { CitizenTrafficState } from '../../../shared/citizen';

const REFRESH_MS = 15_000;

export function useLiveState(): { state: CitizenTrafficState | null; connected: boolean } {
  const [state, setState] = useState<CitizenTrafficState | null>(null);
  const [connected, setConnected] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    let timer: number | undefined;

    async function refresh() {
      try {
        const response = await fetch('/api/citizen/state', { signal: controller.signal });
        if (!response.ok) throw new Error('No se pudo actualizar el estado del tráfico');
        const snapshot: CitizenTrafficState = await response.json();
        if (!controller.signal.aborted) {
          setState(snapshot);
          setConnected(true);
        }
      } catch {
        if (!controller.signal.aborted) setConnected(false);
      } finally {
        if (!controller.signal.aborted) timer = window.setTimeout(refresh, REFRESH_MS);
      }
    }

    void refresh();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, []);

  return { state, connected };
}
