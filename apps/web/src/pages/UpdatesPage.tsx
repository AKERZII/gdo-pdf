import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  Clock3,
  Database,
  Download,
  FileCheck2,
  LockKeyhole,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  WifiOff,
} from 'lucide-react';
import { Button } from '../components/Button';
import { useEditor } from '../context/EditorContext';
import { useUpdate } from '../context/UpdateContext';
import { useToast } from '../context/ToastContext';
import { formatBytes } from '../lib/files';

function formatDate(value: string | undefined | null): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('es-ES', { dateStyle: 'long', timeStyle: 'short' }).format(date);
}

function platformLabel(runtime: string, platform: string): string {
  if (runtime === 'web') return 'Web';
  const labels: Record<string, string> = { windows: 'Escritorio · Windows', macos: 'Escritorio · macOS', linux: 'Escritorio · Linux' };
  return labels[platform] ?? `Escritorio · ${platform}`;
}

export function UpdatesPage() {
  const navigate = useNavigate();
  const { notify } = useToast();
  const { flushIfDirty } = useEditor();
  const { data, loading, error, refresh, runtime, appVersion } = useUpdate();
  const [manualBusy, setManualBusy] = useState(false);
  const [updateBusy, setUpdateBusy] = useState(false);
  const [updateProgress, setUpdateProgress] = useState<DesktopUpdateProgress | null>(null);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const progressSubscription = useRef<number | null>(null);

  useEffect(
    () => () => {
      const desktop = window.gdoDesktop;
      if (progressSubscription.current !== null && desktop?.offUpdateProgress) {
        desktop.offUpdateProgress(progressSubscription.current);
        progressSubscription.current = null;
      }
    },
    [],
  );

  const checkNow = async () => {
    setManualBusy(true);
    await refresh();
    setManualBusy(false);
    notify({ title: 'Comprobación terminada', description: 'Se ha consultado el manifiesto firmado de actualizaciones.', variant: 'info' });
  };

  const installDesktopUpdate = async () => {
    const asset = data?.asset;
    const desktop = window.gdoDesktop;
    if (!asset) return;
    if (!desktop?.installUpdate) {
      window.open(asset.url, '_blank', 'noopener,noreferrer');
      return;
    }
    setUpdateBusy(true);
    setUpdateError(null);
    setUpdateProgress({ phase: 'downloading', received: 0, total: asset.size });
    if (desktop.onUpdateProgress) {
      progressSubscription.current = desktop.onUpdateProgress((progress) => setUpdateProgress(progress));
    }
    try {
      await desktop.installUpdate({ url: asset.url, sha256: asset.sha256, size: asset.size });
      // La app se cierra y el instalador la vuelve a abrir; se mantiene el estado «Instalando…».
    } catch (caught) {
      const raw = caught instanceof Error ? caught.message : String(caught);
      const message =
        raw
          .replace(/^Error invoking remote method '[^']+':\s*/i, '')
          .replace(/^Error:\s*/i, '')
          .trim() || 'No se pudo instalar la actualización.';
      setUpdateError(message);
      setUpdateBusy(false);
      setUpdateProgress(null);
      notify({ title: 'No se pudo actualizar', description: message, variant: 'error' });
      if (progressSubscription.current !== null && desktop.offUpdateProgress) {
        desktop.offUpdateProgress(progressSubscription.current);
        progressSubscription.current = null;
      }
    }
  };

  const hasUpdate = data?.status === 'update-available';
  const busy = loading || manualBusy;
  const currentVersion = data?.currentVersion ?? appVersion;
  const downloadPercent =
    updateProgress?.phase === 'downloading' && updateProgress.total && updateProgress.total > 0
      ? Math.min(100, Math.round(((updateProgress.received ?? 0) / updateProgress.total) * 100))
      : null;
  const phaseLabel =
    updateProgress?.phase === 'downloading'
      ? `Descargando actualización… ${formatBytes(updateProgress.received ?? 0)} de ${formatBytes(updateProgress.total ?? 0)}`
      : updateProgress?.phase === 'verifying'
        ? 'Verificando la firma SHA-256 del instalador…'
        : updateProgress?.phase === 'installing'
          ? 'Instalando la actualización y reiniciando GDO PDF…'
          : '';

  return (
    <div className="updates-page">
      <header className="updates-head">
        <span className="eyebrow">Actualizaciones</span>
        <h1>
          Siempre al día. <em>Sin sorpresas.</em>
        </h1>
        <p>
          GDO PDF consulta un manifiesto remoto firmado digitalmente. La firma se verifica antes de comparar versiones: si no es válida, la actualización se rechaza y no se descarga nada.
        </p>
      </header>

      <div className="updates-grid">
        <section className="panel update-status-card" aria-live="polite">
          <div className="update-status-top">
            <span className={`status-badge ${error ? 'is-error' : hasUpdate ? 'is-update' : loading && !data ? 'is-loading' : 'is-current'}`}>
              {error ? <AlertTriangle size={15} aria-hidden="true" /> : hasUpdate ? <Sparkles size={15} aria-hidden="true" /> : <CheckCircle2 size={15} aria-hidden="true" />}
              {error ? 'No se pudo comprobar' : hasUpdate ? 'Actualización disponible' : loading && !data ? 'Comprobando…' : 'Estás al día'}
            </span>
            <span className="runtime-pill">
              {runtime.runtime === 'web' ? <LockKeyhole size={14} aria-hidden="true" /> : <Download size={14} aria-hidden="true" />}
              {platformLabel(runtime.runtime, runtime.platform)}
            </span>
          </div>

          {error && !data ? (
            <div className="update-error">
              <span className="update-error-icon" aria-hidden="true">
                <WifiOff size={24} />
              </span>
              <h2>No hemos podido verificar la actualización</h2>
              <p>{error}</p>
              <Button variant="primary" icon={<RefreshCw size={17} />} loading={busy} onClick={() => void checkNow()}>
                Reintentar
              </Button>
              <p className="field-hint">
                Comprueba que el servidor de GDO PDF esté en marcha y que el feed configurado sea accesible. La app sigue funcionando sin conexión para editar PDF.
              </p>
            </div>
          ) : (
            <>
              <div className="version-compare">
                <div className="version-block">
                  <span className="version-label">Versión instalada</span>
                  <strong className="version-number">{currentVersion}</strong>
                  <span className="version-sub">La que está ejecutando ahora mismo</span>
                </div>
                <span className={`version-arrow ${hasUpdate ? 'is-update' : ''}`} aria-hidden="true">
                  <ArrowRight size={22} />
                </span>
                <div className={`version-block ${hasUpdate ? 'is-update' : ''}`}>
                  <span className="version-label">Última publicada</span>
                  <strong className="version-number">{data?.latestVersion ?? (loading ? '···' : '—')}</strong>
                  <span className="version-sub">
                    {data?.releasedAt ? `Publicada el ${formatDate(data.releasedAt)}` : 'Sin datos todavía'}
                  </span>
                </div>
              </div>

              {hasUpdate && data ? (
                <div className="update-available-banner">
                  <div>
                    <strong>La versión {data.latestVersion} ya está disponible.</strong>
                    <p>
                      {data.asset
                        ? runtime.runtime === 'web'
                          ? 'Recarga la página para cargar la última versión web. Tus documentos abiertos se cerrarán; descárgalos antes si lo necesitas.'
                          : `La actualización se descargará desde GitHub Releases, se verificará su SHA-256 y se instalará automáticamente. GDO PDF se reiniciará al terminar.`
                        : 'El manifiesto aún no incluye un paquete para tu plataforma. Puedes consultar las notas de la versión mientras tanto.'}
                    </p>
                  </div>
                  {data.asset ? (
                    runtime.runtime === 'web' ? (
                      <Button variant="primary" icon={<RefreshCw size={17} />} onClick={() => window.location.reload()}>
                        Recargar para actualizar
                      </Button>
                    ) : (
                      <div className="update-install-actions">
                        <Button
                          variant="primary"
                          icon={<Download size={17} />}
                          loading={updateBusy}
                          disabled={updateBusy}
                          onClick={() => void installDesktopUpdate()}
                        >
                          {updateBusy ? 'Actualizando…' : 'Actualizar ahora'}
                        </Button>
                        {!updateBusy ? (
                          <a className="update-manual-link" href={data.asset.url} target="_blank" rel="noopener noreferrer">
                            Descargar manualmente
                          </a>
                        ) : null}
                      </div>
                    )
                  ) : null}
                </div>
              ) : null}

              {runtime.runtime === 'desktop' && (updateProgress || updateError) ? (
                <div
                  className={`update-install-feedback ${updateError ? 'is-error' : ''}`}
                  role={updateError ? 'alert' : 'status'}
                  aria-live="polite"
                >
                  {updateError ? (
                    <>
                      <strong>No se pudo instalar la actualización</strong>
                      <p>{updateError}</p>
                      {data?.asset ? (
                        <a className="update-manual-link" href={data.asset.url} target="_blank" rel="noopener noreferrer">
                          Descargar el instalador manualmente
                        </a>
                      ) : null}
                    </>
                  ) : updateProgress ? (
                    <>
                      <div className="update-install-head">
                        <span>{phaseLabel}</span>
                        {downloadPercent !== null ? <strong>{downloadPercent} %</strong> : null}
                      </div>
                      <div className="update-install-bar" aria-hidden="true">
                        <span style={{ width: `${downloadPercent ?? 12}%` }} />
                      </div>
                      <p className="field-hint">La aplicación se cerrará y volverá a abrirse automáticamente al terminar.</p>
                    </>
                  ) : null}
                </div>
              ) : null}

              {data?.notes?.length ? (
                <div className="release-notes">
                  <div className="release-notes-head">
                    <span className="eyebrow">{hasUpdate ? `Novedades de la ${data.latestVersion}` : `Notas de la versión ${data.latestVersion}`}</span>
                  </div>
                  <ul>
                    {data.notes.map((note, index) => (
                      <li key={index}>
                        <CheckCircle2 size={16} aria-hidden="true" />
                        <span>{note}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}

              {data ? (
                <dl className="update-meta">
                  <div>
                    <dt>Canal</dt>
                    <dd>{data.channel}</dd>
                  </div>
                  <div>
                    <dt>Firma</dt>
                    <dd className="meta-ok">
                      <ShieldCheck size={15} aria-hidden="true" /> Ed25519 verificada
                    </dd>
                  </div>
                  <div>
                    <dt>Clave</dt>
                    <dd><code>{data.verified.keyId}</code></dd>
                  </div>
                  <div>
                    <dt>Origen</dt>
                    <dd>{data.verified.source === 'remote-feed' ? 'Feed remoto' : 'Feed local de demostración'}</dd>
                  </div>
                  <div>
                    <dt>Última comprobación</dt>
                    <dd>{formatDate(data.checkedAt)}</dd>
                  </div>
                  <div>
                    <dt>Base de datos</dt>
                    <dd className="meta-ok"><Database size={15} aria-hidden="true" /> Ninguna</dd>
                  </div>
                </dl>
              ) : null}

              {data?.verified.source === 'local-demo-feed' ? (
                <div className="info-banner">
                  <FileCheck2 size={17} aria-hidden="true" />
                  <span>
                    Estás usando el feed firmado de demostración incluido en el proyecto. Para producción, define <code>GDO_UPDATE_FEED_URL</code> y <code>GDO_UPDATE_PUBLIC_KEY</code> con tu propia clave.
                  </span>
                </div>
              ) : null}

              <div className="update-actions">
                <Button variant="secondary" icon={<RefreshCw size={16} />} loading={busy} onClick={() => void checkNow()}>
                  Comprobar ahora
                </Button>
                <span className="update-checked">
                  <Clock3 size={14} aria-hidden="true" />
                  {data ? `Comprobado el ${formatDate(data.checkedAt)}` : 'Consultando el manifiesto…'}
                </span>
              </div>
            </>
          )}
        </section>

        <aside className="updates-side">
          <div className="panel update-how-card">
            <span className="eyebrow">Cómo se actualiza</span>
            <h2>Firma primero, versión después</h2>
            <ol className="update-steps">
              <li>
                <span>1</span>
                <div>
                  <strong>La app pregunta al servidor</strong>
                  <p>Consulta <code>/api/updates/check</code> indicando su runtime y versión. No envía documentos ni datos personales.</p>
                </div>
              </li>
              <li>
                <span>2</span>
                <div>
                  <strong>El servidor verifica la firma</strong>
                  <p>Descarga el manifiesto remoto, lo canonicaliza y comprueba la firma Ed25519 con la clave pública configurada.</p>
                </div>
              </li>
              <li>
                <span>3</span>
                <div>
                  <strong>Se comparan versiones semver</strong>
                  <p>Solo si la firma es válida y la versión publicada es mayor se ofrece la actualización, con sus notas y el paquete de tu plataforma.</p>
                </div>
              </li>
              <li>
                <span>4</span>
                <div>
                  <strong>Tú decides cuándo instalar</strong>
                  <p>En web, la versión llega con el despliegue y se recarga la página. En escritorio, el instalador se descarga por HTTPS y se valida su SHA-256.</p>
                </div>
              </li>
            </ol>
          </div>

          <div className="panel update-zero-card">
            <span className="eyebrow">Sin base de datos</span>
            <div className="zero-stats">
              <div>
                <strong>0</strong>
                <span>documentos guardados</span>
              </div>
              <div>
                <strong>0</strong>
                <span>cuentas o registros</span>
              </div>
              <div>
                <strong>0</strong>
                <span>historial de uso</span>
              </div>
            </div>
            <p>La única información que se guarda en memoria es la caché temporal del manifiesto verificado (5 minutos) para no castigar al servidor remoto.</p>
          </div>

          <details className="panel config-details">
            <summary>
              <span>Publicar una actualización propia</span>
              <ChevronDown size={18} aria-hidden="true" />
            </summary>
            <div className="config-details-body">
              <p>Genera un par de claves Ed25519, firma el manifiesto y configura el servidor con tu URL y tu clave pública:</p>
              <pre>{`node scripts/sign-update.mjs keygen
node scripts/sign-update.mjs sign updates/manifest.json --out updates/feed.json`}</pre>
              <pre>{`GDO_UPDATE_FEED_URL=https://cdn.tu-dominio.example/feed.json
GDO_UPDATE_PUBLIC_KEY=<clave pública Base64 SPKI>
GDO_UPDATE_KEY_ID=mi-clave-2026`}</pre>
              <p>La clave privada nunca se sube al repositorio ni se envía al cliente. Consulta <code>docs/actualizaciones.md</code> para el contrato completo.</p>
            </div>
          </details>

          <Button
            variant="ghost"
            icon={<ArrowRight size={16} />}
            onClick={async () => {
              const ok = await flushIfDirty();
              if (ok) navigate('/');
            }}
          >
            Volver al inicio
          </Button>
        </aside>
      </div>
    </div>
  );
}
