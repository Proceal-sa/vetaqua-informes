import { jsPDF } from 'jspdf';
import type { NecropsyDraft, PhotoItem } from '../types';

interface ParsedSection {
  type: 'preamble' | 'finding' | 'conclusion';
  numero?: number;
  heading?: string;
  body: string;
}

function stripMarkdown(text: string): string {
  return text
    .replace(/\r\n/g, '\n')
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/__(.*?)__/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .trim();
}

const CONCLUSION_HEADING_RE =
  /^(CONCLUSI[ÓO]N(?:ES)?|DIAGN[ÓO]STICO(?:\s+PRESUNTIVO)?|RECOMENDACIONES?|OBSERVACIONES?(?:\s+FINALES)?|RESUMEN(?:\s+CL[ÍI]NICO)?|INTERPRETACI[ÓO]N)\s*:?\s*(.*)$/i;

const NUMBERED_FINDING_RE =
  /^(?:HALLAZGO\s*#?\s*)?(\d+)\s*[\.\)\-:]\s*(.*)$/i;

function parsePolishedText(rawText: string): ParsedSection[] {
  const cleaned = stripMarkdown(rawText);
  if (!cleaned) return [];

  const lines = cleaned.split('\n');
  const sections: ParsedSection[] = [];
  let current: ParsedSection | null = null;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      if (current && current.body) {
        current.body += '\n';
      }
      continue;
    }

    const conclusionMatch = line.match(CONCLUSION_HEADING_RE);
    if (conclusionMatch && sections.some((s) => s.type === 'finding')) {
      if (current) sections.push(current);
      current = {
        type: 'conclusion',
        heading: conclusionMatch[1].toUpperCase(),
        body: conclusionMatch[2]?.trim() ?? '',
      };
      continue;
    }

    const findingMatch = line.match(NUMBERED_FINDING_RE);
    if (findingMatch && (!current || current.type !== 'conclusion')) {
      const numero = Number.parseInt(findingMatch[1], 10);
      if (Number.isFinite(numero) && numero > 0) {
        if (current) sections.push(current);
        current = {
          type: 'finding',
          numero,
          body: findingMatch[2]?.trim() ?? '',
        };
        continue;
      }
    }

    if (!current) {
      current = { type: 'preamble', body: line };
    } else {
      current.body = current.body ? `${current.body}\n${line}` : line;
    }
  }

  if (current) sections.push(current);

  return sections.map((s) => ({
    ...s,
    body: s.body.replace(/\n{3,}/g, '\n\n').trim(),
  }));
}

function formatSpanishDate(date: Date): string {
  return date.toLocaleDateString('es-CO', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });
}

function sanitizeFileName(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
}

/**
 * Generates and automatically downloads the clinical necropsy report PDF.
 *
 * STRICT DESIGN RULES:
 * - Pure white background (#FFFFFF)
 * - Zero logos, zero colors, zero gradients
 * - 100% pure black text (#000000) and thin black horizontal divider lines
 * - Titles & sections distinguished ONLY via bold, UPPERCASE, and thin black lines
 * - Each photograph embedded immediately below its corresponding finding with a black caption
 * - Signature line at the end
 */
export function generateAndDownloadNecropsyPdf(
  draft: NecropsyDraft,
  textoPulido: string,
  photos: PhotoItem[],
): string {
  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'letter',
  });

  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const marginX = 20;
  const marginTop = 20;
  const marginBottom = 22;
  const contentWidth = pageWidth - marginX * 2;
  const usableBottom = pageHeight - marginBottom;

  let cursorY = marginTop;

  const paintPureWhiteBackground = () => {
    doc.setFillColor(255, 255, 255);
    doc.rect(0, 0, pageWidth, pageHeight, 'F');
    doc.setTextColor(0, 0, 0);
    doc.setDrawColor(0, 0, 0);
  };

  const startNewPage = () => {
    doc.addPage();
    paintPureWhiteBackground();
    cursorY = marginTop;
  };

  const ensureSpace = (requiredHeightMm: number) => {
    if (cursorY + requiredHeightMm > usableBottom) {
      startNewPage();
    }
  };

  const drawThinBlackRule = (lineWidth = 0.3) => {
    doc.setDrawColor(0, 0, 0);
    doc.setLineWidth(lineWidth);
    doc.line(marginX, cursorY, pageWidth - marginX, cursorY);
  };

  const writeWrappedParagraph = (
    text: string,
    options?: {
      fontSize?: number;
      fontStyle?: 'normal' | 'bold';
      lineHeight?: number;
      indent?: number;
    },
  ) => {
    const fontSize = options?.fontSize ?? 10.5;
    const fontStyle = options?.fontStyle ?? 'normal';
    const lineHeight = options?.lineHeight ?? 5.2;
    const indent = options?.indent ?? 0;

    doc.setFont('helvetica', fontStyle);
    doc.setFontSize(fontSize);
    doc.setTextColor(0, 0, 0);

    const paragraphs = text.split('\n');
    for (let pIdx = 0; pIdx < paragraphs.length; pIdx++) {
      const para = paragraphs[pIdx].trim();
      if (!para) {
        cursorY += lineHeight * 0.5;
        continue;
      }
      const wrapped = doc.splitTextToSize(para, contentWidth - indent) as string[];
      for (const line of wrapped) {
        ensureSpace(lineHeight + 1);
        doc.text(line, marginX + indent, cursorY);
        cursorY += lineHeight;
      }
      if (pIdx < paragraphs.length - 1) {
        cursorY += 1.5;
      }
    }
  };

  const renderPhotosForFinding = (findingNumber: number, findingPhotos: PhotoItem[]) => {
    if (findingPhotos.length === 0) return;

    const maxImgWidth = Math.min(130, contentWidth);
    const maxImgHeight = 82;

    findingPhotos.forEach((photo, idx) => {
      const ratio = photo.width > 0 && photo.height > 0 ? photo.width / photo.height : 4 / 3;
      let drawW = maxImgWidth;
      let drawH = drawW / ratio;
      if (drawH > maxImgHeight) {
        drawH = maxImgHeight;
        drawW = drawH * ratio;
      }

      const captionHeight = 7;
      const blockHeight = drawH + captionHeight + 6;
      ensureSpace(blockHeight);

      cursorY += 2;
      const imgX = marginX + (contentWidth - drawW) / 2;

      try {
        const format = photo.dataUrl.startsWith('data:image/png') ? 'PNG' : 'JPEG';
        doc.addImage(photo.dataUrl, format, imgX, cursorY, drawW, drawH, undefined, 'MEDIUM');
        // Thin black hairline border around clinical photograph
        doc.setDrawColor(0, 0, 0);
        doc.setLineWidth(0.2);
        doc.rect(imgX, cursorY, drawW, drawH);
      } catch {
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(9);
        doc.setTextColor(0, 0, 0);
        doc.text('[Imagen no disponible]', marginX, cursorY + 6);
        drawH = 10;
      }

      cursorY += drawH + 4.2;

      const caption =
        findingPhotos.length > 1
          ? `Figura ${findingNumber}.${idx + 1}. Evidencia fotográfica correspondiente al Hallazgo ${findingNumber}.`
          : `Figura ${findingNumber}. Evidencia fotográfica correspondiente al Hallazgo ${findingNumber}.`;

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(9);
      doc.setTextColor(0, 0, 0);
      const captionLines = doc.splitTextToSize(caption, contentWidth) as string[];
      for (const cLine of captionLines) {
        doc.text(cLine, pageWidth / 2, cursorY, { align: 'center' });
        cursorY += 4.2;
      }
      cursorY += 3;
    });
  };

  // Initialize first page strictly pure white + pure black
  paintPureWhiteBackground();

  // HEADER: Pure black bold uppercase, zero logos, thin black divider
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14);
  doc.setTextColor(0, 0, 0);
  doc.text('INFORME TÉCNICO DE NECROPSIA ICTIOPATOLÓGICA', pageWidth / 2, cursorY, {
    align: 'center',
  });
  cursorY += 4.5;
  drawThinBlackRule(0.6);
  cursorY += 7;

  // METADATA SECTION
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.text('DATOS GENERALES DEL CASO', marginX, cursorY);
  cursorY += 2.5;
  drawThinBlackRule(0.25);
  cursorY += 5.5;

  const fechaTexto = formatSpanishDate(new Date());
  const metaRows: Array<[string, string]> = [
    ['FECHA DE EMISIÓN:', fechaTexto],
    ['MÉDICO VETERINARIO:', draft.veterinario.trim() || 'No especificado'],
    ['EMPRESA / PISCÍCOLA:', draft.empresa.trim() || 'No especificada'],
  ];

  if (draft.estanque.trim()) {
    metaRows.push(['ESTANQUE / LOTE:', draft.estanque.trim()]);
  }
  if (draft.especie.trim()) {
    metaRows.push(['ESPECIE:', draft.especie.trim()]);
  }

  for (const [label, value] of metaRows) {
    ensureSpace(6);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.setTextColor(0, 0, 0);
    doc.text(label, marginX, cursorY);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9.5);
    const labelOffset = 48;
    const wrappedVal = doc.splitTextToSize(value, contentWidth - labelOffset) as string[];
    wrappedVal.forEach((line, idx) => {
      if (idx > 0) {
        cursorY += 4.6;
        ensureSpace(5);
      }
      doc.text(line, marginX + labelOffset, cursorY);
    });
    cursorY += 5.5;
  }

  cursorY += 2;
  drawThinBlackRule(0.4);
  cursorY += 8;

  // Map finding number (1-based) -> photos from IndexedDB
  const photosByFindingNumber = new Map<number, PhotoItem[]>();
  draft.hallazgos.forEach((finding, index) => {
    const findingNumber = index + 1;
    const linked = photos.filter((p) => p.findingId === finding.id);
    if (linked.length > 0) {
      photosByFindingNumber.set(findingNumber, linked);
    }
  });
  const renderedPhotoFindingNumbers = new Set<number>();

  // FINDINGS SECTION HEADER
  ensureSpace(14);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(0, 0, 0);
  doc.text('HALLAZGOS DE NECROPSIA', marginX, cursorY);
  cursorY += 2.5;
  drawThinBlackRule(0.25);
  cursorY += 6;

  const sections = parsePolishedText(textoPulido);

  if (sections.length === 0) {
    writeWrappedParagraph(stripMarkdown(textoPulido) || 'Sin hallazgos registrados.');
    cursorY += 4;
  } else {
    for (const section of sections) {
      if (section.type === 'preamble') {
        writeWrappedParagraph(section.body);
        cursorY += 4;
      } else if (section.type === 'finding' && section.numero !== undefined) {
        ensureSpace(14);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(10.5);
        doc.setTextColor(0, 0, 0);
        doc.text(`HALLAZGO ${section.numero}`, marginX, cursorY);
        cursorY += 5.2;

        if (section.body) {
          writeWrappedParagraph(section.body, { fontSize: 10, lineHeight: 5 });
        }

        const linkedPhotos = photosByFindingNumber.get(section.numero) ?? [];
        if (linkedPhotos.length > 0) {
          renderPhotosForFinding(section.numero, linkedPhotos);
          renderedPhotoFindingNumbers.add(section.numero);
        }

        cursorY += 2;
        ensureSpace(4);
        drawThinBlackRule(0.18);
        cursorY += 6;
      } else if (section.type === 'conclusion') {
        ensureSpace(16);
        cursorY += 2;
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(11);
        doc.setTextColor(0, 0, 0);
        doc.text(section.heading || 'CONCLUSIONES', marginX, cursorY);
        cursorY += 2.5;
        drawThinBlackRule(0.25);
        cursorY += 5.5;
        if (section.body) {
          writeWrappedParagraph(section.body, { fontSize: 10, lineHeight: 5 });
        }
        cursorY += 4;
      }
    }
  }

  // Fallback: ensure any photos whose finding number was not matched in texto_pulido are still included
  const remainingPhotoEntries = Array.from(photosByFindingNumber.entries())
    .filter(([num]) => !renderedPhotoFindingNumbers.has(num))
    .sort((a, b) => a[0] - b[0]);

  if (remainingPhotoEntries.length > 0) {
    ensureSpace(20);
    cursorY += 2;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.setTextColor(0, 0, 0);
    doc.text('REGISTRO FOTOGRÁFICO', marginX, cursorY);
    cursorY += 2.5;
    drawThinBlackRule(0.25);
    cursorY += 6;

    for (const [findingNum, findingPhotos] of remainingPhotoEntries) {
      renderPhotosForFinding(findingNum, findingPhotos);
    }
  }

  // SIGNATURE BLOCK AT THE END
  ensureSpace(34);
  cursorY += 14;
  const sigLineWidth = 76;
  const sigX = marginX;
  doc.setDrawColor(0, 0, 0);
  doc.setLineWidth(0.35);
  doc.line(sigX, cursorY, sigX + sigLineWidth, cursorY);
  cursorY += 5;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.setTextColor(0, 0, 0);
  doc.text((draft.veterinario.trim() || 'MÉDICO VETERINARIO').toUpperCase(), sigX, cursorY);
  cursorY += 4.6;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.text('MÉDICO VETERINARIO ESPECIALISTA EN ACUICULTURA', sigX, cursorY);
  cursorY += 4.2;
  doc.text(`FECHA: ${fechaTexto.toUpperCase()}`, sigX, cursorY);

  // PAGE NUMBERS IN PURE BLACK ON EVERY PAGE
  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p);
    doc.setDrawColor(0, 0, 0);
    doc.setLineWidth(0.2);
    doc.line(marginX, pageHeight - 14, pageWidth - marginX, pageHeight - 14);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(0, 0, 0);
    doc.text(`PÁGINA ${p} DE ${totalPages}`, pageWidth - marginX, pageHeight - 9.5, {
      align: 'right',
    });
    doc.text('INFORME TÉCNICO DE NECROPSIA', marginX, pageHeight - 9.5);
  }

  const dateStamp = new Date().toISOString().slice(0, 10);
  const empresaSlug = sanitizeFileName(draft.empresa || 'Piscicola');
  const fileName = `Informe_Necropsia_${empresaSlug}_${dateStamp}.pdf`;
  doc.save(fileName);
  return fileName;
}
