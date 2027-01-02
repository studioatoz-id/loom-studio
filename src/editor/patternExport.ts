import type { PatternPiece, SewingPatternDoc } from '../types/pattern';
import { evalQuad, getPieceLocalBounds } from './patternEngine';

/** Exports SewingPatternDoc as AAMA-compatible ASCII DXF (units: mm). */
export function exportPatternToDXF(doc: SewingPatternDoc): string {
  const lines: string[] = [
    '0', 'SECTION', '2', 'HEADER',
    '9', '$INSUNITS', '70', '4', // millimeters
    '0', 'ENDSEC',
    '0', 'SECTION', '2', 'ENTITIES',
  ];

  const pushLine = (layer: string, x1: number, y1: number, x2: number, y2: number) => {
    lines.push(
      '0', 'LINE',
      '8', layer,
      '10', x1.toFixed(2), '20', (-y1).toFixed(2), '30', '0',
      '11', x2.toFixed(2), '21', (-y2).toFixed(2), '31', '0'
    );
  };

  for (const p of doc.pieces) {
    // Layer 1 = Cutting boundary
    for (const e of p.edges) {
      const steps = e.ctrl ? 16 : 1;
      let prev = { x: p.x + e.start.x, y: p.y + e.start.y };
      for (let i = 1; i <= steps; i++) {
        const lp = evalQuad(e.start, e.ctrl, e.end, i / steps);
        const cur = { x: p.x + lp.x, y: p.y + lp.y };
        pushLine('1', prev.x, prev.y, cur.x, cur.y);
        prev = cur;
      }
    }
    // Layer 8 = Internal lines
    for (const il of p.internalLines) {
      for (let i = 1; i < il.points.length; i++) {
        pushLine(
          '8',
          p.x + il.points[i - 1].x,
          p.y + il.points[i - 1].y,
          p.x + il.points[i].x,
          p.y + il.points[i].y
        );
      }
    }
    // Layer 7 = Grainline
    const b = getPieceLocalBounds(p);
    const gx = p.x + (b.minX + b.maxX) * 0.5;
    const gy1 = p.y + b.minY + b.height * 0.28;
    const gy2 = p.y + b.minY + b.height * 0.72;
    pushLine('7', gx, gy1, gx, gy2);

    // Layer 19 = Text label
    lines.push(
      '0', 'TEXT',
      '8', '19',
      '10', (gx - 20).toFixed(2), '20', (-(gy1 + gy2) * 0.5).toFixed(2), '30', '0',
      '40', '16',
      '1', p.name
    );
  }

  lines.push('0', 'ENDSEC', '0', 'EOF');
  return lines.join('\n');
}

/**
 * Generates a true-size vector PDF Blob directly in memory (zero dependencies).
 * Supports 'sheet' (single plotter sheet), 'a4' (tiled with join marks), and 'letter'.
 */
export function exportPatternToPDF(
  doc: SewingPatternDoc,
  projectName: string,
  format: 'sheet' | 'a4' | 'letter'
): Blob {
  const MM_TO_PT = 72 / 25.4;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of doc.pieces) {
    const b = getPieceLocalBounds(p);
    minX = Math.min(minX, p.x + b.minX);
    minY = Math.min(minY, p.y + b.minY);
    maxX = Math.max(maxX, p.x + b.maxX);
    maxY = Math.max(maxY, p.y + b.maxY);
  }
  const margin = 25;
  const totalW = Math.max(210, maxX - minX + margin * 2);
  const totalH = Math.max(297, maxY - minY + margin * 2);

  const pageSizeMm =
    format === 'a4' ? { w: 210, h: 297 } : format === 'letter' ? { w: 215.9, h: 279.4 } : { w: totalW, h: totalH };
  const tileMargin = format === 'sheet' ? 0 : 12;
  const printableW = pageSizeMm.w - tileMargin * 2;
  const printableH = pageSizeMm.h - tileMargin * 2;
  const cols = format === 'sheet' ? 1 : Math.ceil(totalW / printableW);
  const rows = format === 'sheet' ? 1 : Math.ceil(totalH / printableH);

  const pageWpt = (pageSizeMm.w * MM_TO_PT).toFixed(2);
  const pageHpt = (pageSizeMm.h * MM_TO_PT).toFixed(2);

  const renderPieceStream = (p: PatternPiece, offX: number, offY: number): string => {
    const s: string[] = ['0.8 w', '0.1 0.1 0.12 RG'];
    p.edges.forEach((e, idx) => {
      const steps = e.ctrl ? 12 : 1;
      for (let i = 0; i <= steps; i++) {
        const lp = evalQuad(e.start, e.ctrl, e.end, i / steps);
        const px = (p.x + lp.x - offX) * MM_TO_PT;
        const py = (pageSizeMm.h - (p.y + lp.y - offY)) * MM_TO_PT;
        s.push(`${px.toFixed(2)} ${py.toFixed(2)} ${idx === 0 && i === 0 ? 'm' : 'l'}`);
      }
    });
    s.push('S');
    const b = getPieceLocalBounds(p);
    const lx = (p.x + (b.minX + b.maxX) * 0.5 - offX) * MM_TO_PT;
    const ly = (pageSizeMm.h - (p.y + (b.minY + b.maxY) * 0.5 - offY)) * MM_TO_PT;
    const safeName = p.name.replace(/[()\\]/g, '');
    s.push(`BT /F1 11 Tf ${lx.toFixed(2)} ${ly.toFixed(2)} Td (${safeName}) Tj ET`);
    return s.join('\n');
  };

  // Build PDF object table
  const objects: string[] = [];
  const addObj = (body: string): number => {
    objects.push(body);
    return objects.length;
  };

  const catalogId = addObj(''); // placeholder 1
  const pagesId = addObj(''); // placeholder 2
  const fontId = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const pageIds: number[] = [];

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const offX = minX - margin + c * printableW - tileMargin;
      const offY = minY - margin + r * printableH - tileMargin;
      const contentParts: string[] = [];
      if (format !== 'sheet') {
        // Tile crop border & registration label
        const x0 = tileMargin * MM_TO_PT;
        const y0 = tileMargin * MM_TO_PT;
        const w = printableW * MM_TO_PT;
        const h = printableH * MM_TO_PT;
        contentParts.push(`0.4 w [4 4] 0 d 0.55 0.55 0.6 RG ${x0.toFixed(2)} ${y0.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re S [] 0 d`);
        contentParts.push(`BT /F1 8 Tf 0.35 0.35 0.4 rg ${x0.toFixed(2)} ${(y0 - 9).toFixed(2)} Td (${projectName.replace(/[()\\]/g, '')} - Page R${r + 1}C${c + 1} [${format.toUpperCase()}]) Tj ET`);
      }
      for (const p of doc.pieces) {
        contentParts.push(renderPieceStream(p, offX, offY));
      }
      const stream = contentParts.join('\n');
      const contentId = addObj(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
      const pageId = addObj(
        `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${pageWpt} ${pageHpt}] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentId} 0 R >>`
      );
      pageIds.push(pageId);
    }
  }

  objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objects[pagesId - 1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (let i = 0; i < objects.length; i++) {
    offsets.push(pdf.length);
    pdf += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
  }
  const xrefOffset = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`;
  return new Blob([pdf], { type: 'application/pdf' });
}

/** Exports simple OBJ text from pattern pieces as flat 3D garment panels (units: meters). */
export function exportPatternToOBJ(doc: SewingPatternDoc): string {
  const out: string[] = ['# LoomStudio / LiveDrape-style Pattern OBJ (units: meters)'];
  let vBase = 1;
  for (const p of doc.pieces) {
    out.push(`o ${p.name.replace(/\s+/g, '_')}`);
    const verts: Array<[number, number, number]> = [];
    for (const e of p.edges) {
      verts.push([(p.x + e.start.x) * 0.001, -(p.y + e.start.y) * 0.001 + 1.5, 0]);
    }
    for (const v of verts) {
      out.push(`v ${v[0].toFixed(4)} ${v[1].toFixed(4)} ${v[2].toFixed(4)}`);
    }
    if (verts.length >= 3) {
      out.push(`f ${verts.map((_, i) => vBase + i).join(' ')}`);
    }
    vBase += verts.length;
  }
  return out.join('\n');
}
