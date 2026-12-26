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

interface UpdateState {
  loading: boolean;
  data: UpdateCheckResponse | null;
  error: string | null;
  runtime: RuntimeInfo;
  appVersion: string;
  backendOnline: boolean;
}

interface UpdateContextValue extends UpdateState {
  refresh: () => Promise<void>;
}

const UpdateContext = createContext<UpdateContextValue | null>(null);

const FALLBACK_VERSION = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '1.0.0';

export function UpdateProvider({ children }: { children: ReactNode }) {
  const runtime = useMemo(() => detectRuntime(), []);
  const [state, setState] = useState<UpdateState>({
    loading: true,
    data: null,
    error: null,
    runtime,
    appVersion: FALLBACK_VERSION,
    backendOnline: false,
  });
  const requestId = useRef(0);
  const stateRef = useRef(state);
  stateRef.current = state;

  const refresh = useCallback(async () => {
    const id = ++requestId.current;
    setState((current) => ({ ...current, loading: true, error: null }));
    const controller = new AbortController();
    try {
      const [healthResult, updateResult] = await Promise.allSettled([
        getHealth(controller.signal),
        checkUpdates(runtime, 'stable', controller.signal),
      ]);
      if (id !== requestId.current) return;

      const health = healthResult.status === 'fulfilled' ? healthResult.value : null;
      if (updateResult.status === 'fulfilled') {
        setState((current) => ({
          ...current,
          loading: false,
          data: updateResult.value,
          error: null,
          runtime,
          appVersion: updateResult.value.currentVersion,
          backendOnline: true,
        }));
      } else {
        const reason = updateResult.reason;
        if (isAbortError(reason)) return;
        setState((current) => ({
          ...current,
          loading: false,
          data: null,
          error: reason instanceof Error ? reason.message : 'No se pudo comprobar la actualización.',
          appVersion: health?.version ?? current.appVersion,
          backendOnline: health !== null,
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
      const latest = stateRef.current;
      if (document.visibilityState === 'visible' && !latest.loading) {
        // Revalidación silenciosa al volver a la pestaña solo si los datos tienen más de 30 min.
        const checkedAt = latest.data?.checkedAt ? Date.parse(latest.data.checkedAt) : 0;
        if (Date.now() - checkedAt > 30 * 60 * 1000) void refresh();
      }
    };
    window.addEventListener('focus', onFocus);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener('focus', onFocus);
    };
  }, [refresh]);

  const value = useMemo<UpdateContextValue>(() => ({ ...state, refresh }), [state, refresh]);

  return <UpdateContext.Provider value={value}>{children}</UpdateContext.Provider>;
}

export function useUpdate(): UpdateContextValue {
  const context = useContext(UpdateContext);
  if (!context) throw new Error('useUpdate debe usarse dentro de UpdateProvider.');
  return context;
}
