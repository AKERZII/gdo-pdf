import { useRef, useState, type DragEvent } from 'react';
import { FileUp, LoaderCircle, Sparkles, UploadCloud } from 'lucide-react';

interface FileDropzoneProps {
  onFiles: (files: File[]) => void;
  accept?: string;
  multiple?: boolean;
  variant?: 'hero' | 'compact';
  title?: string;
  hint?: string;
  buttonLabel?: string;
  disabled?: boolean;
  showDemo?: boolean;
  className?: string;
}

export function FileDropzone({
  onFiles,
  accept = '.pdf,application/pdf',
  multiple = false,
  variant = 'hero',
  title,
  hint,
  buttonLabel = 'Elegir PDF',
  disabled = false,
  showDemo = false,
  className = '',
}: FileDropzoneProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [loadingDemo, setLoadingDemo] = useState(false);
  const dragDepth = useRef(0);

  const openPicker = () => {
    if (!disabled) inputRef.current?.click();
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    dragDepth.current = 0;
    setDragging(false);
    if (disabled) return;
    const files = Array.from(event.dataTransfer.files ?? []);
    if (files.length > 0) onFiles(files);
  };

  const loadDemo = async () => {
    setLoadingDemo(true);
    try {
      const response = await fetch('/demo/ejemplo-informe.pdf');
      if (!response.ok) throw new Error('No se pudo cargar el ejemplo.');
      const blob = await response.blob();
      const file = new File([blob], 'informe-trimestral-ejemplo.pdf', { type: 'application/pdf' });
      onFiles([file]);
    } catch {
      // Si el ejemplo no está disponible, el usuario siempre puede elegir su propio archivo.
      window.alert('No se pudo cargar el documento de ejemplo. Elige un PDF de tu equipo.');
    } finally {
      setLoadingDemo(false);
    }
  };

  return (
    <div
      className={`dropzone dropzone-${variant} ${dragging ? 'is-dragging' : ''} ${disabled ? 'is-disabled' : ''} ${className}`}
      onDragEnter={(event) => {
        event.preventDefault();
        dragDepth.current += 1;
        if (!disabled) setDragging(true);
      }}
      onDragOver={(event) => {
        event.preventDefault();
        event.dataTransfer.dropEffect = disabled ? 'none' : 'copy';
      }}
      onDragLeave={(event) => {
        event.preventDefault();
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (dragDepth.current === 0) setDragging(false);
      }}
      onDrop={handleDrop}
    >
      <input
        ref={inputRef}
        type="file"
        accept={accept}
        multiple={multiple}
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(event) => {
          const files = Array.from(event.target.files ?? []);
          if (files.length > 0) onFiles(files);
          event.target.value = '';
        }}
      />

      {variant === 'hero' ? (
        <>
          <div className="dropzone-icon" aria-hidden="true">
            <UploadCloud size={26} strokeWidth={1.9} />
          </div>
          <div className="dropzone-copy">
            <strong>{title ?? 'Arrastra tu PDF aquí'}</strong>
            <span>{hint ?? 'También puedes elegirlo desde tu equipo. Hasta 150 MB, sin subirlo a ningún servidor.'}</span>
            <div className="dropzone-actions">
              <button type="button" className="btn btn-primary btn-md" onClick={openPicker} disabled={disabled}>
                <FileUp size={18} aria-hidden="true" />
                <span>{buttonLabel}</span>
              </button>
              {showDemo ? (
                <button type="button" className="btn btn-ghost btn-md dropzone-demo" onClick={loadDemo} disabled={disabled || loadingDemo}>
                  {loadingDemo ? <LoaderCircle size={17} className="spin" aria-hidden="true" /> : <Sparkles size={17} aria-hidden="true" />}
                  <span>{loadingDemo ? 'Preparando ejemplo…' : 'Probar con un ejemplo'}</span>
                </button>
              ) : null}
            </div>
          </div>
          <span className="dropzone-badge" aria-hidden="true">
            PDF
          </span>
        </>
      ) : (
        <>
          <div className="dropzone-icon dropzone-icon-sm" aria-hidden="true">
            {dragging ? <FileUp size={20} /> : <UploadCloud size={20} />}
          </div>
          <div className="dropzone-copy">
            <strong>{title ?? 'Arrastra un PDF o elige un archivo'}</strong>
            <span>{hint ?? 'El archivo se queda en este dispositivo.'}</span>
          </div>
          <button type="button" className="btn btn-secondary btn-sm" onClick={openPicker} disabled={disabled}>
            {buttonLabel}
          </button>
        </>
      )}
    </div>
  );
}
