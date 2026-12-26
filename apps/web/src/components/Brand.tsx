interface GdoLogoProps {
  height?: number;
  className?: string;
  /** Cuando el logo va dentro de un botón o texto que ya lo nombra. */
  decorative?: boolean;
}

/**
 * Logotipo real de Galvanizadora De Occidente (GDO), extraído y limpiado como
 * PNG transparente a partir de la referencia de la empresa. Se muestra sin
 * fondo ni caja, directamente sobre la superficie donde se coloque.
 */
export function GdoLogo({ height = 26, className = '', decorative = false }: GdoLogoProps) {
  return (
    <img
      src="/brand/gdo-logo.png"
      alt={decorative ? '' : 'GDO, Galvanizadora De Occidente'}
      height={height}
      className={`gdo-logo ${className}`.trim()}
      style={{ height, width: 'auto' }}
      draggable={false}
    />
  );
}

/** Marca GDO PDF: logotipo real de la empresa + etiqueta PDF, sin caja ni fondo. */
export function Brand({ compact = false }: { compact?: boolean }) {
  return (
    <span className={`brand ${compact ? 'brand-compact' : ''}`}>
      <GdoLogo height={compact ? 20 : 27} decorative />
      <span className="brand-divider" aria-hidden="true" />
      <span className="brand-pdf-tag">PDF</span>
    </span>
  );
}
