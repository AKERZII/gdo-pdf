import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { detectRuntime, getHealth, isAbortError, checkUpdates, type RuntimeInfo } from '../lib/api';
import type { UpdateCheckResponse } from '../types';

interface UpdateContextValue {
  data: UpdateCheckResponse | null;
  runtime: RuntimeInfo;
  appVersion: string;
}

const UpdateContext = createContext<UpdateContextValue | null>(null);

const FALLBACK_VERSION = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '1.0.0';

/**
 * Comprueba en segundo plano si hay una versión nueva. No muestra nada por sí solo:
 * el único aviso visible es la barra superior de `UpdateBanner`, que solo aparece
 * cuando el manifiesto firmado anuncia una versión más reciente con paquete disponible.
 */
export function UpdateProvider({ children }: { children: ReactNode }) {
  const runtime = useMemo(() => detectRuntime(), []);
  const [state, setState] = useState<UpdateContextValue>({
    data: null,
    runtime,
    appVersion: FALLBACK_VERSION,
  });
  const requestId = useRef(0);
  const lastCheckedAt = useRef(0);

  const refresh = useCallback(async () => {
    const id = ++requestId.current;
    const controller = new AbortController();
    try {
      const [healthResult, updateResult] = await Promise.allSettled([
        getHealth(controller.signal),
        checkUpdates(runtime, 'stable', controller.signal),
      ]);
      if (id !== requestId.current) return;

      const health = healthResult.status === 'fulfilled' ? healthResult.value : null;
      lastCheckedAt.current = Date.now();
      if (updateResult.status === 'fulfilled') {
        const data = updateResult.value;
        setState({ data, runtime, appVersion: data.currentVersion });
      } else {
        const reason = updateResult.reason;
        if (isAbortError(reason)) return;
        setState((current) => ({
          data: current.data,
          runtime,
          appVersion: health?.version ?? current.appVersion,
        }));
      }
    } finally {
      controller.abort();
    }
  }, [runtime]);

  useEffect(() => {
    void refresh();
    const interval = window.setInterval(() => void refresh(), 6 * 60 * 60 * 1000);
    const onFocus = () => {
      if (document.visibilityState === 'visible' && Date.now() - lastCheckedAt.current > 30 * 60 * 1000) {
        void refresh();
      }
    };
    window.addEventListener('focus', onFocus);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener('focus', onFocus);
    };
  }, [refresh]);

  const value = useMemo<UpdateContextValue>(() => state, [state]);

  return <UpdateContext.Provider value={value}>{children}</UpdateContext.Provider>;
}

export function useUpdate(): UpdateContextValue {
  const context = useContext(UpdateContext);
  if (!context) throw new Error('useUpdate debe usarse dentro de UpdateProvider.');
  return context;
}
