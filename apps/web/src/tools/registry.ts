import type { ToolCategory, ToolDefinition, ToolId } from '../types';

export const CATEGORY_LABELS: Record<ToolCategory, string> = {
  organizar: 'Organizar',
  editar: 'Editar',
  firmar: 'Firmar',
  convertir: 'Convertir',
};

export const CATEGORY_DESCRIPTIONS: Record<ToolCategory, string> = {
  organizar: 'Ordena, une, divide y aligera tus documentos.',
  editar: 'Añade contenido y corrige lo que falta sin salir del navegador.',
  firmar: 'Estampa tu firma en la página exacta.',
  convertir: 'Lleva tus documentos a imágenes, texto o de vuelta a PDF.',
};

export const TOOLS: ToolDefinition[] = [
  {
    id: 'editor',
    name: 'Organizar páginas',
    shortName: 'Organizar',
    description: 'Reordena, rota, duplica y elimina hojas con vista previa real y deshacer.',
    category: 'organizar',
    icon: 'LayoutGrid',
    tint: 'orange',
    route: '/editor',
  },
  {
    id: 'merge',
    name: 'Unir PDF',
    shortName: 'Unir',
    description: 'Combina varios documentos en un solo archivo, en el orden que tú elijas.',
    category: 'organizar',
    icon: 'Combine',
    tint: 'teal',
    route: '/herramientas/merge',
  },
  {
    id: 'split',
    name: 'Dividir PDF',
    shortName: 'Dividir',
    description: 'Extrae rangos concretos, separa cada página o corta en bloques de N hojas.',
    category: 'organizar',
    icon: 'Scissors',
    tint: 'gold',
    route: '/herramientas/split',
  },
  {
    id: 'compress',
    name: 'Comprimir PDF',
    shortName: 'Comprimir',
    description: 'Reduce el peso para correo o formularios, sin pérdida o rasterizando páginas.',
    category: 'organizar',
    icon: 'Minimize2',
    tint: 'blue',
    route: '/herramientas/compress',
  },
  {
    id: 'rotate',
    name: 'Rotar PDF',
    shortName: 'Rotar',
    description: 'Gira todas las páginas o solo las que indiques, en saltos de 90 grados.',
    category: 'organizar',
    icon: 'RotateCw',
    tint: 'teal',
    route: '/herramientas/rotate',
  },
  {
    id: 'remove-pages',
    name: 'Eliminar páginas',
    shortName: 'Eliminar',
    description: 'Borra las hojas que sobran escribiendo rangos como 2, 5-7.',
    category: 'organizar',
    icon: 'Trash2',
    tint: 'orange',
    route: '/herramientas/remove-pages',
  },
  {
    id: 'edit-text',
    name: 'Editar texto',
    shortName: 'Editar texto',
    description: 'Haz clic sobre un texto del PDF para reescribirlo con formato, como en un procesador de textos.',
    category: 'editar',
    icon: 'FilePenLine',
    tint: 'blue',
    route: '/herramientas/edit-text',
  },
  {
    id: 'watermark',
    name: 'Marca de agua',
    shortName: 'Marca de agua',
    description: 'Estampa un texto con opacidad, ángulo, color y mosaico repetido.',
    category: 'editar',
    icon: 'Stamp',
    tint: 'orange',
    route: '/herramientas/watermark',
  },
  {
    id: 'page-numbers',
    name: 'Numerar páginas',
    shortName: 'Numerar',
    description: 'Añade folios con el formato, la posición y el tamaño que necesites.',
    category: 'editar',
    icon: 'ListOrdered',
    tint: 'gold',
    route: '/herramientas/page-numbers',
  },
  {
    id: 'add-text',
    name: 'Añadir texto',
    shortName: 'Texto',
    description: 'Coloca textos encima de cualquier página y colócalos arrastrando.',
    category: 'editar',
    icon: 'Type',
    tint: 'blue',
    route: '/herramientas/add-text',
  },
  {
    id: 'metadata',
    name: 'Metadatos',
    shortName: 'Metadatos',
    description: 'Corrige título, autor, asunto, palabras clave y programa creador.',
    category: 'editar',
    icon: 'FileText',
    tint: 'teal',
    route: '/herramientas/metadata',
  },
  {
    id: 'sign',
    name: 'Firmar PDF',
    shortName: 'Firmar',
    description: 'Dibuja, escribe o sube tu firma y colócala donde corresponda.',
    category: 'firmar',
    icon: 'PenTool',
    tint: 'orange',
    route: '/herramientas/sign',
  },
  {
    id: 'pdf-to-images',
    name: 'PDF a imágenes',
    shortName: 'A imágenes',
    description: 'Exporta cada página como PNG o JPG en la resolución que elijas.',
    category: 'convertir',
    icon: 'Images',
    tint: 'blue',
    route: '/herramientas/pdf-to-images',
  },
  {
    id: 'images-to-pdf',
    name: 'Imágenes a PDF',
    shortName: 'A PDF',
    description: 'Monta un PDF con tus JPG, PNG o WebP en A4, Carta o tamaño original.',
    category: 'convertir',
    icon: 'ImagePlus',
    tint: 'teal',
    route: '/herramientas/images-to-pdf',
  },
  {
    id: 'pdf-to-text',
    name: 'PDF a texto',
    shortName: 'A texto',
    description: 'Extrae el texto seleccionable a un archivo .txt limpio y ordenado.',
    category: 'convertir',
    icon: 'ClipboardType',
    tint: 'gold',
    route: '/herramientas/pdf-to-text',
  },
];

export const CATEGORIES: { id: ToolCategory | 'todas'; label: string }[] = [
  { id: 'todas', label: 'Todas' },
  { id: 'organizar', label: 'Organizar' },
  { id: 'editar', label: 'Editar' },
  { id: 'firmar', label: 'Firmar' },
  { id: 'convertir', label: 'Convertir' },
];

export function getTool(id: string | undefined): ToolDefinition | undefined {
  return TOOLS.find((tool) => tool.id === (id as ToolId));
}

export function findTool(id: string | undefined): ToolDefinition | undefined {
  return TOOLS.find((tool) => tool.id === id);
}

export function toolsByCategory(category: ToolCategory): ToolDefinition[] {
  return TOOLS.filter((tool) => tool.category === category);
}
