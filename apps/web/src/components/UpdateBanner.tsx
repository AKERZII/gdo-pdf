import { useEffect, useRef, useState } from 'react';
import { LoaderCircle, Sparkles } from 'lucide-react';
import { useUpdate } from '../context/UpdateContext';

function cleanErrorMessage(caught: unknown): string {
  const raw = caught instanceof Error ? caught.message : String(caught ?? '');
  return (
    raw
      .replace(/^Error invoking remote method '[^']+':\s*/i, '')
      .replace(/^Error:\s*/i, '')
      .trim() || 'No se pudo instalar la actualización.'
  );
}

/**
 * Único aviso de actualizaciones de la app: una barra en la parte superior que
 * aparece únicamente cuando hay una versión nueva disponible con instalador.
 * Al pulsar «Actualizar ahora» descarga, verifica e instala en silencio.
 */
export function UpdateBanner() {
  const { data, runtime } = useUpdate();
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<DesktopUpdateProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const progressSubscription = useRef<number | null>(null);

  const dropProgressSubscription = () => {
    const desktop = window.gdoDesktop;
    if (progressSubscription.current !== null && desktop?.offUpdateProgress) {
      desktop.offUpdateProgress(progressSubscription.current);
    }
    progressSubscription.current = null;
  };

  useEffect(() => dropProgressSubscription, []);

  const asset = data?.status === 'update-available' ? data.asset : null;

  // Si la comprobación deja de anunciar una versión nueva, se oculta todo.
  useEffect(() => {
    if (asset) return;
    dropProgressSubscription();
    setBusy(false);
    setProgress(null);
    setError(null);
  }, [asset]);

  if (!data || data.status !== 'update-available' || !asset) return null;

  const isWeb = runtime.runtime === 'web';
  const percent =
    progress?.phase === 'downloading' && progress.total && progress.total > 0
      ? Math.min(100, Math.round(((progress.received ?? 0) / progress.total) * 100))
      : null;
  const phaseLabel =
    progress?.phase === 'downloading'
      ? percent !== null
        ? `Descargando… ${percent} %`
        : 'Descargando…'
      : progress?.phase === 'verifying'
        ? 'Verificando la firma…'
        : progress?.phase === 'installing'
          ? 'Instalando y reiniciando…'
          : '';

  const update = async () => {
    if (busy) return;
    if (isWeb) {
      window.location.reload();
      return;
    }
    const desktop = window.gdoDesktop;
    if (!desktop?.installUpdate) {
      window.open(asset.url, '_blank', 'noopener,noreferrer');
      return;
    }
    setBusy(true);
    setError(null);
    setProgress({ phase: 'downloading', received: 0, total: asset.size });
    dropProgressSubscription();
    if (desktop.onUpdateProgress) {
      progressSubscription.current = desktop.onUpdateProgress((next) => setProgress(next));
    }
    try {
      await desktop.installUpdate({ url: asset.url, sha256: asset.sha256, size: asset.size });
      // La app se cierra y el instalador la vuelve a abrir; se mantiene el estado «Instalando…».
    } catch (caught) {
      const message = cleanErrorMessage(caught);
      setError(message);
      setBusy(false);
      setProgress(null);
      dropProgressSubscription();
    }
  };

  return (
    <div className={`update-banner${error ? ' is-error' : ''}`} role="status" aria-live="polite">
      <div className="update-banner-inner">
        <span className="update-banner-icon" aria-hidden="true">
          {busy ? <LoaderCircle size={15} className="spin" /> : <Sparkles size={15} />}
        </span>
        <p className="update-banner-text">
          {error ? (
            <>
              <strong>No se pudo actualizar.</strong>
              <span title={error}>{error}</span>
            </>
          ) : busy ? (
            <>
              <strong>Actualizando a la versión {data.latestVersion}…</strong>
              {phaseLabel ? <span>{phaseLabel}</span> : null}
            </>
          ) : (
            <strong>Nueva versión {data.latestVersion} disponible</strong>
          )}
        </p>
        {error ? (
          <>
            <button type="button" className="update-banner-btn" onClick={() => void update()}>
              Reintentar
            </button>
            <a className="update-banner-link" href={asset.url} target="_blank" rel="noopener noreferrer">
              Descargar
            </a>
          </>
        ) : (
          <button type="button" className="update-banner-btn" onClick={() => void update()} disabled={busy}>
            {busy ? 'Actualizando…' : 'Actualizar ahora'}
          </button>
        )}
      </div>
      {busy && percent !== null ? (
        <span className="update-banner-progress" aria-hidden="true">
          <span style={{ width: `${percent}%` }} />
        </span>
      ) : null}
    </div>
  );
}
