#!/usr/bin/env node
/**
 * Genera el PDF de ejemplo que usa la portada y el botón «Probar con un ejemplo».
 * Uso: node scripts/make-demo.mjs
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument, StandardFonts, degrees, rgb } from 'pdf-lib';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const outDir = resolve(root, 'apps/web/public/demo');
mkdirSync(outDir, { recursive: true });

const C = {
  // Grises neutros como base
  paper: rgb(0.953, 0.957, 0.965),
  white: rgb(1, 1, 1),
  ink: rgb(0.094, 0.098, 0.106),
  inkSoft: rgb(0.247, 0.251, 0.271),
  muted: rgb(0.443, 0.451, 0.471),
  line: rgb(0.831, 0.835, 0.847),
  // Azul y rojo exactos del logotipo de Galvanizadora De Occidente
  accent: rgb(0.933, 0.11, 0.235),
  accentSoft: rgb(0.992, 0.906, 0.918),
  teal: rgb(0, 0.388, 0.702),
  tealSoft: rgb(0.89, 0.945, 0.984),
  gold: rgb(0.278, 0.333, 0.412),
  goldSoft: rgb(0.898, 0.91, 0.925),
  blue: rgb(0, 0.388, 0.702),
  blueSoft: rgb(0.89, 0.945, 0.984),
};

const W = 595.28;
const H = 841.89;
const M = 52;

function wrap(text, font, size, maxWidth) {
  const words = text.split(/\s+/);
  const lines = [];
  let line = '';
  for (const word of words) {
    const test = line ? `${line} ${word}` : word;
    if (font.widthOfTextAtSize(test, size) > maxWidth && line) {
      lines.push(line);
      line = word;
    } else {
      line = test;
    }
  }
  if (line) lines.push(line);
  return lines;
}

function paragraph(page, text, { x, y, width, font, size = 11, color = C.inkSoft, lineHeight = 1.55 }) {
  const lines = wrap(text, font, size, width);
  lines.forEach((line, index) => {
    page.drawText(line, { x, y: y - index * size * lineHeight, size, font, color });
  });
  return y - lines.length * size * lineHeight;
}

function header(page, fonts, label, number) {
  page.drawRectangle({ x: 0, y: 0, width: W, height: H, color: C.paper });
  page.drawRectangle({ x: M, y: H - 64, width: 18, height: 6, color: C.accent });
  page.drawText('GDO PDF · GALVANIZADORA DE OCCIDENTE', { x: M + 28, y: H - 68, size: 8.5, font: fonts.bold, color: C.muted });
  page.drawText(label, { x: M, y: H - 112, size: 30, font: fonts.displayBold, color: C.ink });
  page.drawText(String(number).padStart(2, '0'), { x: W - M - 34, y: H - 116, size: 34, font: fonts.serif, color: C.accent });
  page.drawLine({ start: { x: M, y: H - 132 }, end: { x: W - M, y: H - 132 }, thickness: 0.8, color: C.line });
}

function footer(page, fonts, number) {
  page.drawLine({ start: { x: M, y: 52 }, end: { x: W - M, y: 52 }, thickness: 0.8, color: C.line });
  page.drawText('Documento de ejemplo · GDO PDF · Galvanizadora De Occidente', { x: M, y: 36, size: 8, font: fonts.body, color: C.muted });
  page.drawText(`${number} / 4`, { x: W - M - 30, y: 36, size: 8, font: fonts.body, color: C.muted });
}

const pdf = await PDFDocument.create();
pdf.setTitle('Informe trimestral — Documento de ejemplo');
pdf.setAuthor('Galvanizadora De Occidente');
pdf.setSubject('Documento de ejemplo para probar el editor GDO PDF');
pdf.setKeywords(['ejemplo', 'informe', 'GDO PDF']);
pdf.setCreator('GDO PDF');
pdf.setProducer('GDO PDF 1.0.0');

const fonts = {
  displayBold: await pdf.embedFont(StandardFonts.HelveticaBold),
  bold: await pdf.embedFont(StandardFonts.HelveticaBold),
  body: await pdf.embedFont(StandardFonts.Helvetica),
  serif: await pdf.embedFont(StandardFonts.TimesRomanItalic),
};

/* Portada */
{
  const page = pdf.addPage([W, H]);
  page.drawRectangle({ x: 0, y: 0, width: W, height: H, color: C.paper });
  page.drawRectangle({ x: 0, y: 0, width: 20, height: H, color: C.ink });
  page.drawRectangle({ x: 0, y: H - 180, width: 20, height: 180, color: C.accent });

  // Composición abstracta de la derecha: círculos y una hoja de papel.
  page.drawCircle({ x: W - 110, y: H - 170, size: 118, color: C.accentSoft });
  page.drawCircle({ x: W - 70, y: H - 120, size: 62, color: C.accent });
  page.drawRectangle({ x: W - 208, y: H - 276, width: 152, height: 204, color: C.white, borderColor: C.line, borderWidth: 1 });
  page.drawRectangle({ x: W - 194, y: H - 132, width: 84, height: 8, color: C.ink });
  page.drawRectangle({ x: W - 194, y: H - 149, width: 124, height: 5, color: C.line });
  page.drawRectangle({ x: W - 194, y: H - 167, width: 104, height: 5, color: C.line });
  page.drawRectangle({ x: W - 194, y: H - 240, width: 124, height: 44, color: C.tealSoft });
  page.drawRectangle({ x: W - 182, y: H - 252, width: 46, height: 34, color: C.teal });
  page.drawRectangle({ x: W - 128, y: H - 226, width: 34, height: 18, color: C.accent });
  page.drawCircle({ x: W - 68, y: H - 294, size: 30, color: C.ink });

  page.drawText('GDO PDF · DOCUMENTO DE EJEMPLO', { x: 68, y: H - 94, size: 9, font: fonts.bold, color: C.muted });
  page.drawText('Informe', { x: 66, y: H - 300, size: 82, font: fonts.displayBold, color: C.ink });
  page.drawText('trimestral', { x: 66, y: H - 378, size: 82, font: fonts.displayBold, color: C.ink });
  page.drawRectangle({ x: 68, y: H - 418, width: 74, height: 6, color: C.accent });
  page.drawText('Área de operaciones · Cuarto trimestre de 2026', { x: 68, y: H - 454, size: 16, font: fonts.serif, color: C.inkSoft });
  paragraph(page, 'Un documento de cuatro páginas para probar el editor: portada, resumen con gráfico, tabla de detalle y una página de próximos pasos. Puedes reordenar, rotar, firmar o estampar una marca de agua sobre él.', {
    x: 68, y: H - 506, width: 320, font: fonts.body, size: 11, color: C.inkSoft,
  });

  page.drawLine({ start: { x: 68, y: 104 }, end: { x: W - 68, y: 104 }, thickness: 0.8, color: C.line });
  page.drawText('Preparado para revisión interna', { x: 68, y: 82, size: 9.5, font: fonts.body, color: C.muted });
  page.drawText('Diciembre de 2026', { x: W - 178, y: 82, size: 9.5, font: fonts.body, color: C.muted });
}

/* Página 2: resumen */
{
  const page = pdf.addPage([W, H]);
  header(page, fonts, 'Resumen ejecutivo', 2);
  let y = paragraph(
    page,
    'El trimestre cierra con un crecimiento sostenido en las tres líneas de servicio y una mejora clara en los tiempos de respuesta. La demanda de documentos digitales firmados fue el principal motor del periodo.',
    { x: M, y: H - 170, width: W - M * 2, font: fonts.body, size: 11.5 },
  );

  const cards = [
    { label: 'Ingresos (MXN)', value: '$1.84 M', delta: '+12.4 %', color: C.teal, soft: C.tealSoft },
    { label: 'Clientes activos', value: '4,210', delta: '+8.1 %', color: C.accent, soft: C.accentSoft },
    { label: 'Satisfacción', value: '4.7 / 5', delta: '+0.3 pts', color: C.gold, soft: C.goldSoft },
  ];
  const cardW = (W - M * 2 - 24) / 3;
  cards.forEach((card, index) => {
    const x = M + index * (cardW + 12);
    page.drawRectangle({ x, y: y - 128, width: cardW, height: 108, color: C.white, borderColor: C.line, borderWidth: 1 });
    page.drawRectangle({ x, y: y - 128, width: 5, height: 108, color: card.color });
    page.drawText(card.label.toUpperCase(), { x: x + 18, y: y - 42, size: 7.5, font: fonts.bold, color: C.muted });
    page.drawText(card.value, { x: x + 18, y: y - 78, size: 23, font: fonts.displayBold, color: C.ink });
    page.drawText(card.delta + ' intertrimestral', { x: x + 18, y: y - 104, size: 8.5, font: fonts.body, color: card.color });
  });
  y -= 162;

  page.drawText('Evolución mensual de ingresos', { x: M, y, size: 13, font: fonts.bold, color: C.ink });
  y -= 12;
  // Gráfico de barras simple.
  const chartX = M;
  const chartY = y - 190;
  const chartW = W - M * 2 - 150;
  const chartH = 168;
  const bars = [0.42, 0.5, 0.47, 0.6, 0.66, 0.72, 0.68, 0.78, 0.84, 0.8, 0.9, 0.96];
  const barGap = 7;
  const barW = (chartW - barGap * (bars.length - 1)) / bars.length;
  page.drawLine({ start: { x: chartX, y: chartY }, end: { x: chartX + chartW, y: chartY }, thickness: 0.8, color: C.line });
  bars.forEach((value, index) => {
    const h = chartH * value * 0.86;
    const bx = chartX + index * (barW + barGap);
    page.drawRectangle({ x: bx, y: chartY + 1, width: barW, height: h, color: index === bars.length - 1 ? C.accent : index >= 8 ? C.ink : C.tealSoft });
    if (index >= 8) page.drawRectangle({ x: bx, y: chartY + 1, width: barW, height: 8, color: index === bars.length - 1 ? C.accent : C.teal });
  });
  page.drawText('ENE', { x: chartX, y: chartY - 14, size: 6.5, font: fonts.bold, color: C.muted });
  page.drawText('JUN', { x: chartX + (chartW / 12) * 5, y: chartY - 14, size: 6.5, font: fonts.bold, color: C.muted });
  page.drawText('DIC', { x: chartX + chartW - 18, y: chartY - 14, size: 6.5, font: fonts.bold, color: C.muted });

  // Panel lateral de conclusiones.
  const sideX = chartX + chartW + 28;
  page.drawRectangle({ x: sideX, y: chartY - 4, width: W - M - sideX, height: chartH + 44, color: C.ink });
  page.drawText('Lo esencial', { x: sideX + 18, y: chartY + chartH + 18, size: 12, font: fonts.displayBold, color: C.white });
  paragraph(page, '• Nueve meses consecutivos al alza.\n• Menos incidencias por pedido.\n• Renovaciones al 94 %.', {
    x: sideX + 18, y: chartY + chartH - 12, width: W - M - sideX - 36, font: fonts.body, size: 9.5, color: rgb(0.86, 0.89, 0.93), lineHeight: 1.75,
  });
  footer(page, fonts, 2);
}

/* Página 3: tabla */
{
  const page = pdf.addPage([W, H]);
  header(page, fonts, 'Detalle por área', 3);
  let y = paragraph(page, 'Cifras auditadas a cierre del 31 de diciembre. Los importes están expresados en miles de pesos mexicanos (MXN).', {
    x: M, y: H - 166, width: W - M * 2, font: fonts.body, size: 10.5, color: C.muted,
  });
  y -= 22;

  const columns = [
    { label: 'Área', x: M + 14, w: 170 },
    { label: 'Proyectos', x: M + 200, w: 80 },
    { label: 'Ingresos', x: M + 292, w: 90 },
    { label: 'Variación', x: M + 386, w: 100 },
  ];
  const rows = [
    ['Firma electrónica', '148', '612', '+18.2 %'],
    ['Gestión documental', '96', '438', '+9.6 %'],
    ['Automatización', '37', '291', '+14.0 %'],
    ['Consultoría aplicada', '22', '167', '+3.1 %'],
    ['Soporte y formación', '—', '128', '-2.4 %'],
    ['Archivo y custodia', '18', '204', '+6.8 %'],
    ['Total', '321', '1,840', '+12.4 %'],
  ];
  page.drawRectangle({ x: M, y: y - 30, width: W - M * 2, height: 34, color: C.ink });
  columns.forEach((col) => page.drawText(col.label.toUpperCase(), { x: col.x, y: y - 19, size: 7.5, font: fonts.bold, color: C.white }));
  y -= 30;

  rows.forEach((row, index) => {
    const isTotal = index === rows.length - 1;
    const rowH = 38;
    if (isTotal) page.drawRectangle({ x: M, y: y - rowH, width: W - M * 2, height: rowH, color: C.tealSoft });
    else if (index % 2 === 1) page.drawRectangle({ x: M, y: y - rowH, width: W - M * 2, height: rowH, color: rgb(0.99, 0.98, 0.96) });
    page.drawLine({ start: { x: M, y: y - rowH }, end: { x: W - M, y: y - rowH }, thickness: 0.6, color: C.line });
    page.drawText(row[0], { x: columns[0].x, y: y - 23, size: 10.5, font: isTotal ? fonts.bold : fonts.body, color: C.ink });
    page.drawText(row[1], { x: columns[1].x, y: y - 23, size: 10.5, font: isTotal ? fonts.bold : fonts.body, color: C.ink });
    page.drawText(row[2], { x: columns[2].x, y: y - 23, size: 10.5, font: isTotal ? fonts.bold : fonts.body, color: C.ink });
    const negative = row[3].startsWith('-');
    page.drawText(row[3], { x: columns[3].x, y: y - 23, size: 10.5, font: isTotal ? fonts.bold : fonts.body, color: negative ? C.accent : C.teal });
    y -= rowH;
  });

  const noteY = y - 38;
  page.drawRectangle({ x: M, y: noteY - 70, width: W - M * 2, height: 82, color: C.goldSoft });
  page.drawText('Nota metodológica', { x: M + 18, y: noteY - 16, size: 10.5, font: fonts.bold, color: C.ink });
  paragraph(page, 'Los ingresos incluyen contratos recurrentes y servicios puntuales. La variación se calcula frente al mismo periodo del año anterior. Las cifras de proyectos no incluyen renovaciones automáticas.', {
    x: M + 18, y: noteY - 34, width: W - M * 2 - 36, font: fonts.body, size: 9.5, color: C.inkSoft, lineHeight: 1.5,
  });
  footer(page, fonts, 3);
}

/* Página 4: próximos pasos */
{
  const page = pdf.addPage([W, H]);
  header(page, fonts, 'Próximos pasos', 4);
  let y = paragraph(page, 'El plan del primer trimestre se centra en tres frentes: consolidar la firma electrónica, simplificar la experiencia de carga de documentos y medir mejor los tiempos de respuesta.', {
    x: M, y: H - 170, width: W - M * 2, font: fonts.body, size: 11.5,
  });
  y -= 26;

  const items = [
    ['Lanzar la firma en lote', 'Permitir firmar varios documentos con una sola acción y un registro claro de quién firmó y cuándo.', 'Enero', C.accentSoft, C.accent],
    ['Revisar los flujos de carga', 'Reducir a la mitad los pasos necesarios para preparar un documento antes de enviarlo.', 'Febrero', C.tealSoft, C.teal],
    ['Panel de tiempos de respuesta', 'Medir la espera real desde la subida hasta la descarga, separando por tipo de archivo.', 'Marzo', C.blueSoft, C.blue],
  ];
  items.forEach(([title, text, month, soft, color], index) => {
    page.drawRectangle({ x: M, y: y - 100, width: W - M * 2, height: 88, color: C.white, borderColor: C.line, borderWidth: 1 });
    page.drawRectangle({ x: M, y: y - 100, width: 46, height: 88, color: soft });
    page.drawText(String(index + 1).padStart(2, '0'), { x: M + 14, y: y - 48, size: 17, font: fonts.displayBold, color });
    page.drawText(title, { x: M + 64, y: y - 34, size: 13, font: fonts.bold, color: C.ink });
    paragraph(page, text, { x: M + 64, y: y - 52, width: W - M * 2 - 150, font: fonts.body, size: 10, color: C.inkSoft, lineHeight: 1.45 });
    page.drawText(month.toUpperCase(), { x: W - M - 68, y: y - 34, size: 8, font: fonts.bold, color });
    y -= 102;
  });

  page.drawRectangle({ x: M, y: 92, width: W - M * 2, height: 118, color: C.ink });
  page.drawText('¿Listo para probar GDO PDF?', { x: M + 24, y: 168, size: 19, font: fonts.displayBold, color: C.white });
  paragraph(page, 'Vuelve al editor, sube este mismo documento y pruébalo: organiza sus páginas, añade una marca de agua o coloca tu firma en la última hoja.', {
    x: M + 24, y: 142, width: W - M * 2 - 140, font: fonts.body, size: 10, color: rgb(0.86, 0.89, 0.93), lineHeight: 1.5,
  });
  page.drawCircle({ x: W - M - 52, y: 150, size: 26, color: C.accent });
  page.drawText('GDO', { x: W - M - 70, y: 146, size: 11, font: fonts.displayBold, color: C.ink });
  footer(page, fonts, 4);
}

const bytes = await pdf.save({ useObjectStreams: true });
const output = resolve(outDir, 'ejemplo-informe.pdf');
writeFileSync(output, bytes);
console.log(`Ejemplo generado: ${output} (${bytes.byteLength} bytes, 4 páginas)`);
