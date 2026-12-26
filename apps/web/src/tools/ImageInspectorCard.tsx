import { useEffect, useState } from 'react';
import {
  BringToFront,
  Copy,
  RotateCcw,
  RotateCw,
  SendToBack,
  Trash2,
} from 'lucide-react';
import { Button } from '../components/Button';
import {
  MIN_IMAGE_PT,
  imageSizePt,
  type ImageLayer,
  type InsertedImage,
} from './imageObject';

interface DimensionInputProps {
  id: string;
  label: string;
  value: number;
  min: number;
  max: number;
  onCommit: (value: number) => void;
}

/** Campo numérico en puntos que confirma al perder el foco o con Enter. */
function DimensionInput({ id, label, value, min, max, onCommit }: DimensionInputProps) {
  const rounded = Math.round(value * 10) / 10;
  const [draft, setDraft] = useState(String(rounded));

  useEffect(() => {
    setDraft(String(rounded));
  }, [rounded]);

  const commit = () => {
    const parsed = Number(draft.replace(',', '.'));
    if (draft.trim() !== '' && Number.isFinite(parsed)) {
      const clamped = Math.max(min, Math.min(max, Math.round(parsed * 10) / 10));
      setDraft(String(clamped));
      if (Math.abs(clamped - value) > 0.05) onCommit(clamped);
    } else {
      setDraft(String(rounded));
    }
  };

  return (
    <div className="dimension-input">
      <input
        id={id}
        type="number"
        className="input"
        min={Math.round(min)}
        max={Math.round(max)}
        step={1}
        inputMode="decimal"
        value={draft}
        aria-label={`${label} de la imagen en puntos`}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            event.currentTarget.blur();
          }
        }}
      />
      <span aria-hidden="true">pt</span>
    </div>
  );
}

export interface ImageInspectorCardProps {
  image: InsertedImage;
  pageWidthPt: number;
  pageHeightPt: number;
  onDelete: () => void;
  onDuplicate: () => void;
  onDone: () => void;
  onRotate: (delta: 90 | -90) => void;
  onLayerChange: (layer: ImageLayer) => void;
  onOpacityPreview: (opacity: number) => void;
  onOpacityCommit: () => void;
  onResizeWidth: (widthPt: number) => void;
  onResizeHeight: (heightPt: number) => void;
  onReset: () => void;
}

/**
 * Inspector contextual de una imagen insertada. Sustituye a las herramientas
 * de texto mientras la imagen está seleccionada, con las mismas tarjetas y
 * proporciones del resto del panel.
 */
export function ImageInspectorCard({
  image,
  pageWidthPt,
  pageHeightPt,
  onDelete,
  onDuplicate,
  onDone,
  onRotate,
  onLayerChange,
  onOpacityPreview,
  onOpacityCommit,
  onResizeWidth,
  onResizeHeight,
  onReset,
}: ImageInspectorCardProps) {
  const size = imageSizePt(image, pageWidthPt, pageHeightPt);
  const opacityPercent = Math.round(image.opacity * 100);
  const activeLayer: ImageLayer = image.layer;

  return (
    <div className="panel tool-side-card text-format-card image-format-card">
      <div className="inspector-head">
        <div>
          <span className="eyebrow">Imagen seleccionada</span>
          <h3>Editar imagen</h3>
        </div>
        <button
          type="button"
          className="icon-btn icon-btn-danger"
          onClick={onDelete}
          aria-label="Eliminar imagen seleccionada"
          title="Eliminar imagen"
        >
          <Trash2 size={17} />
        </button>
      </div>

      <div className="image-target">
        <span className="image-target-thumb" aria-hidden="true">
          <img src={image.url} alt="" draggable={false} />
        </span>
        <div>
          <strong title={image.name}>{image.name}</strong>
          <span>
            {image.naturalWidth} × {image.naturalHeight} px · página {image.pageIndex + 1}
          </span>
        </div>
      </div>

      <div className="field">
        <span className="field-label">Capa</span>
        <div className="image-layer-group" role="group" aria-label="Capa de la imagen respecto al contenido de la página">
          <button
            type="button"
            className={`image-layer-btn ${activeLayer === 'front' ? 'is-active' : ''}`}
            onClick={() => onLayerChange('front')}
            aria-pressed={activeLayer === 'front'}
            title="La imagen se dibuja encima del contenido original de la página"
          >
            <BringToFront size={15} aria-hidden="true" />
            <span>Delante del texto</span>
          </button>
          <button
            type="button"
            className={`image-layer-btn ${activeLayer === 'back' ? 'is-active' : ''}`}
            onClick={() => onLayerChange('back')}
            aria-pressed={activeLayer === 'back'}
            title="La imagen se dibuja debajo del contenido original de la página"
          >
            <SendToBack size={15} aria-hidden="true" />
            <span>Detrás del texto</span>
          </button>
        </div>
        <p className="field-hint">
          {activeLayer === 'back'
            ? 'Debajo del contenido original: el texto y los gráficos del PDF quedan por encima.'
            : 'Encima del contenido original: tapa lo que quede debajo.'}
        </p>
      </div>

      <div className="field-row image-size-row">
        <div className="field">
          <label className="field-label" htmlFor="image-width">Ancho</label>
          <DimensionInput
            id="image-width"
            label="Ancho"
            value={size.width}
            min={MIN_IMAGE_PT}
            max={pageWidthPt}
            onCommit={onResizeWidth}
          />
        </div>
        <div className="field">
          <label className="field-label" htmlFor="image-height">Alto</label>
          <DimensionInput
            id="image-height"
            label="Alto"
            value={size.height}
            min={MIN_IMAGE_PT}
            max={pageHeightPt}
            onCommit={onResizeHeight}
          />
        </div>
      </div>

      <div className="field">
        <label className="field-label" htmlFor="image-opacity">
          Opacidad <span className="field-value">{opacityPercent} %</span>
        </label>
        <input
          id="image-opacity"
          type="range"
          className="range image-opacity-range"
          min={10}
          max={100}
          step={5}
          value={opacityPercent}
          aria-label="Opacidad de la imagen"
          onChange={(event) => onOpacityPreview(Number(event.target.value) / 100)}
          onPointerUp={onOpacityCommit}
          onPointerCancel={onOpacityCommit}
          onKeyUp={onOpacityCommit}
          onBlur={onOpacityCommit}
        />
      </div>

      <div className="field">
        <span className="field-label" id="image-rotation-label">
          Rotación
        </span>
        <div className="size-stepper" role="group" aria-labelledby="image-rotation-label">
          <button
            type="button"
            className="size-btn"
            onClick={() => onRotate(-90)}
            aria-label="Girar 90 grados a la izquierda"
            title="Girar a la izquierda"
          >
            <RotateCcw size={15} />
          </button>
          <span className="size-value" aria-live="polite">
            {image.rotation}°
          </span>
          <button
            type="button"
            className="size-btn"
            onClick={() => onRotate(90)}
            aria-label="Girar 90 grados a la derecha"
            title="Girar a la derecha"
          >
            <RotateCw size={15} />
          </button>
        </div>
      </div>

      <p className="field-hint image-edit-hint">
        Arrastra la imagen en la página para moverla y usa las esquinas para cambiar su tamaño (con <kbd>Mayús</kbd>, libre). <kbd>Supr</kbd> la elimina.
      </p>

      <div className="format-actions">
        <Button variant="ghost" size="sm" icon={<Copy size={15} />} onClick={onDuplicate}>
          Duplicar
        </Button>
        <div className="format-actions-end">
          <Button variant="ghost" size="sm" icon={<RotateCcw size={14} />} onClick={onReset} title="Volver a la posición, tamaño y giro iniciales">
            Restablecer
          </Button>
          <Button variant="ghost" size="sm" onClick={onDone}>
            Terminar
          </Button>
        </div>
      </div>
    </div>
  );
}
