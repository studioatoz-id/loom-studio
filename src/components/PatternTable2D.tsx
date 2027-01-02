import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Crosshair,
  Magnet,
  Maximize2,
  Minus,
  MousePointer2,
  PenTool,
  Plus,
  Scissors,
  Slash,
  Spline,
  Square,
  Triangle,
  User,
  Link2,
} from 'lucide-react';
import type {
  PatternEdge,
  PatternPiece,
  PatternSelection,
  PatternToolId,
  PatternUnit,
  SeamLink,
  SewingPatternDoc,
  Vec2Mm,
} from '../types/pattern';
import { SEAM_PAIR_PALETTE } from '../types/pattern';
import type { BodyType } from '../types/studio';
import {
  addDartToEdge,
  addNotchToEdge,
  computeEdgeLengthMm,
  createRectPiece,
  evalQuad,
  evalQuadTangent,
  getPieceLocalBounds,
  patId,
  splitPieceEdge,
  totalPiecePathD,
} from '../editor/patternEngine';

interface PatternTable2DProps {
  doc: SewingPatternDoc;
  selection: PatternSelection;
  bodyType: BodyType;
  unit: PatternUnit;
  fabricColor: string;
  showSeams?: boolean;
  onSelect: (sel: PatternSelection) => void;
  onUpdateDoc: (next: SewingPatternDoc) => void;
  onNotify: (msg: string) => void;
}

const TOOL_ITEMS: Array<{
  id: PatternToolId;
  key: string;
  label: string;
  hint: string;
  icon: React.ReactNode;
}> = [
  { id: 'select', key: 'V', label: 'Select', hint: 'Click a piece or edge to inspect. Drag pieces to arrange.', icon: <MousePointer2 size={16} /> },
  { id: 'rect', key: 'R', label: 'Rectangle', hint: 'Drag on the table to draft a new pattern piece or pocket.', icon: <Square size={15} /> },
  { id: 'pen', key: 'P', label: 'Pen', hint: 'Click points to draft a custom piece. Click start dot to close.', icon: <PenTool size={15} /> },
  { id: 'add-point', key: 'A', label: 'Add point', hint: 'Click any edge to split it with a new corner vertex.', icon: <Plus size={16} /> },
  { id: 'curve', key: 'C', label: 'Curve', hint: 'Drag any edge midpoint to bend or reshape its seam curve.', icon: <Spline size={15} /> },
  { id: 'dart', key: 'D', label: 'Dart', hint: 'Click an edge to place a shaping dart.', icon: <Triangle size={14} /> },
  { id: 'notch', key: 'N', label: 'Notch', hint: 'Click an edge to add a matching alignment notch.', icon: <Crosshair size={15} /> },
  { id: 'internal-line', key: 'L', label: 'Internal line', hint: 'Click two points inside a piece to add a fold or pocket line.', icon: <Slash size={15} /> },
  { id: 'cut', key: 'X', label: 'Cut / slit', hint: 'Click an edge to insert a slit notch or cut marker.', icon: <Scissors size={15} /> },
  { id: 'sew', key: 'S', label: 'Sew edges', hint: 'Click the first edge, then the matching edge to stitch them together.', icon: <Link2 size={15} /> },
];

export function PatternTable2D({
  doc,
  selection,
  bodyType,
  unit,
  fabricColor,
  showSeams = true,
  onSelect,
  onUpdateDoc,
  onNotify,
}: PatternTable2DProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [tool, setTool] = useState<PatternToolId>('select');
  const [snap, setSnap] = useState(true);
  const [showBody, setShowBody] = useState(true);
  const [pan, setPan] = useState({ x: 40, y: 50 });
  const [zoom, setZoom] = useState(0.55);
  const [dartWidth, setDartWidth] = useState(24);
  const [dartLength, setDartLength] = useState(90);

  // Interactive draft states
  const [pendingSew, setPendingSew] = useState<{ pieceId: string; edgeId: string; color: string } | null>(null);
  const [penPoints, setPenPoints] = useState<Vec2Mm[]>([]);
  const [internalStart, setInternalStart] = useState<{ pieceId: string; pt: Vec2Mm } | null>(null);
  const [rectDraft, setRectDraft] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);

  const dragRef = useRef<
    | null
    | { kind: 'pan'; sx: number; sy: number; ox: number; oy: number }
    | { kind: 'piece'; pieceId: string; sx: number; sy: number; ox: number; oy: number }
    | { kind: 'curve'; pieceId: string; edgeId: string; baseStart: Vec2Mm; baseEnd: Vec2Mm; px: number; py: number }
  >(null);

  const fmtLen = useCallback(
    (mm: number) => (unit === 'cm' ? `${(mm / 10).toFixed(1)} cm` : `${mm.toFixed(1)} mm`),
    [unit]
  );

  const screenToMm = useCallback(
    (clientX: number, clientY: number): Vec2Mm => {
      const r = wrapRef.current?.getBoundingClientRect();
      if (!r) return { x: 0, y: 0 };
      const sx = clientX - r.left;
      const sy = clientY - r.top;
      return { x: (sx - pan.x) / zoom, y: (sy - pan.y) / zoom };
    },
    [pan, zoom]
  );

  const fitView = useCallback(() => {
    const el = wrapRef.current;
    if (!el || doc.pieces.length === 0) return;
    const r = el.getBoundingClientRect();
    if (r.width < 40 || r.height < 40) return;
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
    const padX = 88;
    const padY = 92;
    const pw = Math.max(200, maxX - minX);
    const ph = Math.max(200, maxY - minY);
    const z = Math.min((r.width - padX * 2) / pw, (r.height - padY * 2) / ph, 1.2);
    const nextZ = Math.max(0.14, z);
    setZoom(nextZ);
    setPan({
      x: (r.width - pw * nextZ) * 0.5 - minX * nextZ + 22,
      y: (r.height - ph * nextZ) * 0.5 - minY * nextZ + 12,
    });
  }, [doc.pieces]);

  // Fit on initial mount and garment piece count change
  const pieceSignature = doc.pieces.map((p) => p.id).join(',');
  useEffect(() => {
    const t = window.setTimeout(fitView, 60);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pieceSignature]);

  // Keyboard shortcuts aligned with LiveDrape
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement) {
        return;
      }
      const k = e.key.toLowerCase();
      if (k === 'escape') {
        setPendingSew(null);
        setPenPoints([]);
        setInternalStart(null);
        setRectDraft(null);
        setTool('select');
        return;
      }
      const found = TOOL_ITEMS.find((t) => t.key.toLowerCase() === k);
      if (found) setTool(found.id);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Build map edgeId -> SeamLink[] for fast color-coding & tick marks
  const edgeSeamMap = useMemo(() => {
    const map = new Map<string, SeamLink[]>();
    for (const s of doc.seams) {
      const kA = `${s.pieceAId}::${s.edgeAId}`;
      const kB = `${s.pieceBId}::${s.edgeBId}`;
      map.set(kA, [...(map.get(kA) ?? []), s]);
      map.set(kB, [...(map.get(kB) ?? []), s]);
    }
    return map;
  }, [doc.seams]);

  const handleWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    const r = wrapRef.current?.getBoundingClientRect();
    if (!r) return;
    const mx = e.clientX - r.left;
    const my = e.clientY - r.top;
    const factor = e.deltaY < 0 ? 1.12 : 0.89;
    const nextZ = Math.max(0.15, Math.min(2.6, zoom * factor));
    const wx = (mx - pan.x) / zoom;
    const wy = (my - pan.y) / zoom;
    setZoom(nextZ);
    setPan({ x: mx - wx * nextZ, y: my - wy * nextZ });
  };

  const handleCanvasPointerDown = (e: React.PointerEvent) => {
    if (e.button === 1 || (e.button === 0 && e.altKey)) {
      dragRef.current = { kind: 'pan', sx: e.clientX, sy: e.clientY, ox: pan.x, oy: pan.y };
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      return;
    }
    const mm = screenToMm(e.clientX, e.clientY);
    const snapped = snap ? { x: Math.round(mm.x / 10) * 10, y: Math.round(mm.y / 10) * 10 } : mm;

    if (tool === 'rect') {
      setRectDraft({ x0: snapped.x, y0: snapped.y, x1: snapped.x, y1: snapped.y });
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      return;
    }

    if (tool === 'pen') {
      if (penPoints.length >= 3) {
        const first = penPoints[0];
        if (Math.hypot(snapped.x - first.x, snapped.y - first.y) < 28 / zoom) {
          // Close custom piece
          const minX = Math.min(...penPoints.map((p) => p.x));
          const minY = Math.min(...penPoints.map((p) => p.y));
          const local = penPoints.map((p) => ({ x: p.x - minX, y: p.y - minY }));
          const id = patId('piece');
          const piece: PatternPiece = {
            id,
            name: `Custom Piece ${doc.pieces.length + 1}`,
            x: minX,
            y: minY,
            rotationDeg: 0,
            grainAngleDeg: 0,
            seamAllowanceMm: 10,
            fusing: 'none',
            fabricPreset: 'jersey',
            colorOverride: null,
            flipped: false,
            edges: local.map((pt, i) => ({
              id: `${id}_e${i + 1}`,
              index: i + 1,
              label: `Edge ${i + 1}`,
              start: pt,
              end: local[(i + 1) % local.length],
              seamAllowanceMm: 10,
            })),
            notches: [],
            darts: [],
            internalLines: [],
          };
          onUpdateDoc({ ...doc, pieces: [...doc.pieces, piece] });
          onSelect({ kind: 'piece', pieceId: id });
          setPenPoints([]);
          setTool('select');
          onNotify('Drafted custom pattern piece');
          return;
        }
      }
      setPenPoints((prev) => [...prev, snapped]);
      return;
    }

    // Empty table click pans or deselects
    if ((e.target as Element).getAttribute('data-bg') === 'true') {
      onSelect({ kind: 'none' });
      setPendingSew(null);
      dragRef.current = { kind: 'pan', sx: e.clientX, sy: e.clientY, ox: pan.x, oy: pan.y };
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    }
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    const d = dragRef.current;
    if (rectDraft) {
      const mm = screenToMm(e.clientX, e.clientY);
      const sx = snap ? Math.round(mm.x / 10) * 10 : mm.x;
      const sy = snap ? Math.round(mm.y / 10) * 10 : mm.y;
      setRectDraft({ ...rectDraft, x1: sx, y1: sy });
      return;
    }
    if (!d) return;
    if (d.kind === 'pan') {
      setPan({ x: d.ox + (e.clientX - d.sx), y: d.oy + (e.clientY - d.sy) });
    } else if (d.kind === 'piece') {
      const dx = (e.clientX - d.sx) / zoom;
      const dy = (e.clientY - d.sy) / zoom;
      const nx = snap ? Math.round((d.ox + dx) / 10) * 10 : d.ox + dx;
      const ny = snap ? Math.round((d.oy + dy) / 10) * 10 : d.oy + dy;
      onUpdateDoc({
        ...doc,
        pieces: doc.pieces.map((p) => (p.id === d.pieceId ? { ...p, x: nx, y: ny } : p)),
      });
    } else if (d.kind === 'curve') {
      const mm = screenToMm(e.clientX, e.clientY);
      const lx = mm.x - d.px;
      const ly = mm.y - d.py;
      // Reflect midpoint so quadratic curve passes right under cursor
      const midX = (d.baseStart.x + d.baseEnd.x) * 0.5;
      const midY = (d.baseStart.y + d.baseEnd.y) * 0.5;
      const ctrl = { x: midX + (lx - midX) * 2, y: midY + (ly - midY) * 2 };
      onUpdateDoc({
        ...doc,
        pieces: doc.pieces.map((p) =>
          p.id === d.pieceId
            ? {
                ...p,
                edges: p.edges.map((ed) => (ed.id === d.edgeId ? { ...ed, ctrl } : ed)),
              }
            : p
        ),
      });
    }
  };

  const handlePointerUp = () => {
    if (rectDraft) {
      const x = Math.min(rectDraft.x0, rectDraft.x1);
      const y = Math.min(rectDraft.y0, rectDraft.y1);
      const w = Math.abs(rectDraft.x1 - rectDraft.x0);
      const h = Math.abs(rectDraft.y1 - rectDraft.y0);
      setRectDraft(null);
      if (w >= 25 && h >= 25) {
        const piece = createRectPiece(x, y, Math.round(w), Math.round(h));
        onUpdateDoc({ ...doc, pieces: [...doc.pieces, piece] });
        onSelect({ kind: 'piece', pieceId: piece.id });
        setTool('select');
        onNotify(`Added ${Math.round(w)} × ${Math.round(h)} mm pattern piece`);
      }
    }
    dragRef.current = null;
  };

  const handlePiecePointerDown = (e: React.PointerEvent, piece: PatternPiece) => {
    e.stopPropagation();
    const mm = screenToMm(e.clientX, e.clientY);
    if (tool === 'internal-line') {
      const localPt = { x: mm.x - piece.x, y: mm.y - piece.y };
      if (!internalStart || internalStart.pieceId !== piece.id) {
        setInternalStart({ pieceId: piece.id, pt: localPt });
        onNotify('Click second point inside piece to finish internal line');
      } else {
        onUpdateDoc({
          ...doc,
          pieces: doc.pieces.map((p) =>
            p.id === piece.id
              ? {
                  ...p,
                  internalLines: [
                    ...p.internalLines,
                    { id: patId('il'), kind: 'line', points: [internalStart.pt, localPt], label: 'Stitch line' },
                  ],
                }
              : p
          ),
        });
        setInternalStart(null);
        onNotify('Added internal stitch/fold line');
      }
      return;
    }
    onSelect({ kind: 'piece', pieceId: piece.id });
    if (tool === 'select') {
      dragRef.current = { kind: 'piece', pieceId: piece.id, sx: e.clientX, sy: e.clientY, ox: piece.x, oy: piece.y };
    }
  };

  const handleEdgePointerDown = (e: React.PointerEvent, piece: PatternPiece, edge: PatternEdge) => {
    e.stopPropagation();
    if (tool === 'sew') {
      if (!pendingSew) {
        const color = SEAM_PAIR_PALETTE[doc.seams.length % SEAM_PAIR_PALETTE.length];
        setPendingSew({ pieceId: piece.id, edgeId: edge.id, color });
        onNotify(`Selected ${piece.name} edge ${edge.index} — click matching edge to sew`);
      } else {
        if (pendingSew.pieceId === piece.id && pendingSew.edgeId === edge.id) {
          setPendingSew(null);
          return;
        }
        const pieceA = doc.pieces.find((p) => p.id === pendingSew.pieceId);
        const edgeA = pieceA?.edges.find((ed) => ed.id === pendingSew.edgeId);
        if (pieceA && edgeA) {
          const newSeam: SeamLink = {
            id: patId('seam'),
            pieceAId: pieceA.id,
            edgeAId: edgeA.id,
            pieceBId: piece.id,
            edgeBId: edge.id,
            label: `${pieceA.name} ↔ ${piece.name}`,
            color: pendingSew.color,
            easeRatio: Number((computeEdgeLengthMm(edge) / Math.max(1, computeEdgeLengthMm(edgeA))).toFixed(2)),
            flipped: false,
            kind: 'edge',
          };
          onUpdateDoc({ ...doc, seams: [...doc.seams, newSeam] });
          onSelect({ kind: 'seam', seamId: newSeam.id });
          onNotify(`Sewed ${pieceA.name} edge ${edgeA.index} to ${piece.name} edge ${edge.index}`);
        }
        setPendingSew(null);
      }
      return;
    }

    if (tool === 'add-point') {
      onUpdateDoc({
        ...doc,
        pieces: doc.pieces.map((p) => (p.id === piece.id ? splitPieceEdge(p, edge.id, 0.5) : p)),
      });
      onNotify(`Split ${piece.name} edge ${edge.index}`);
      return;
    }

    if (tool === 'notch' || tool === 'cut') {
      onUpdateDoc({
        ...doc,
        pieces: doc.pieces.map((p) => (p.id === piece.id ? addNotchToEdge(p, edge.id, 0.5) : p)),
      });
      onNotify(`Added ${tool === 'cut' ? 'slit cut marker' : 'notch'} on ${piece.name} edge ${edge.index}`);
      return;
    }

    if (tool === 'dart') {
      onUpdateDoc({
        ...doc,
        pieces: doc.pieces.map((p) =>
          p.id === piece.id ? addDartToEdge(p, edge.id, 0.5, dartWidth, dartLength) : p
        ),
      });
      onNotify(`Added ${dartWidth}×${dartLength} mm dart on ${piece.name}`);
      return;
    }

    if (tool === 'curve') {
      onSelect({ kind: 'edge', pieceId: piece.id, edgeId: edge.id });
      dragRef.current = {
        kind: 'curve',
        pieceId: piece.id,
        edgeId: edge.id,
        baseStart: edge.start,
        baseEnd: edge.end,
        px: piece.x,
        py: piece.y,
      };
      return;
    }

    onSelect({ kind: 'edge', pieceId: piece.id, edgeId: edge.id });
  };

  const activeToolMeta = TOOL_ITEMS.find((t) => t.id === tool) ?? TOOL_ITEMS[0];

  // Silhouette anchor behind Front piece
  const frontPiece = doc.pieces.find((p) => p.id === 'front') ?? doc.pieces[0];
  const silhouetteAnchor = useMemo(() => {
    if (!frontPiece) return { cx: 280, top: 80, scale: 1 };
    const b = getPieceLocalBounds(frontPiece);
    const sx = bodyType === 'male' ? 1.05 : bodyType === 'female' ? 0.96 : 1.0;
    return {
      cx: frontPiece.x + (b.minX + b.maxX) * 0.5,
      top: frontPiece.y - 165,
      scale: sx,
    };
  }, [frontPiece, bodyType]);

  return (
    <div
      ref={wrapRef}
      className="ld-table-wrap"
      onWheel={handleWheel}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
    >
      {/* Floating Vertical Left Tool Rail (LiveDrape style) */}
      <aside className="ld-rail" aria-label="Pattern drafting tools">
        {TOOL_ITEMS.map((item) => (
          <button
            key={item.id}
            id={`pat-tool-${item.id}`}
            className={`ld-ib ${tool === item.id ? 'on' : ''}`}
            onClick={() => {
              setTool(item.id);
              setPendingSew(null);
              setPenPoints([]);
              setInternalStart(null);
            }}
            title={`${item.label} (${item.key})`}
            aria-label={item.label}
          >
            {item.icon}
          </button>
        ))}
      </aside>

      {/* Top Floating Hint / Inline Tool Param Pill */}
      <div className="ld-hint-pill">
        <span>{activeToolMeta.hint}</span>
        {tool === 'dart' && (
          <div className="ld-hint-params">
            <label>
              W <input type="number" value={dartWidth} min={6} max={80} onChange={(e) => setDartWidth(Number(e.target.value) || 24)} /> mm
            </label>
            <label>
              L <input type="number" value={dartLength} min={25} max={240} onChange={(e) => setDartLength(Number(e.target.value) || 90)} /> mm
            </label>
          </div>
        )}
        {tool === 'sew' && pendingSew && (
          <button className="ld-mini-btn" onClick={() => setPendingSew(null)}>
            Cancel stitch
          </button>
        )}
      </div>

      {/* Main Drafting SVG Canvas */}
      <svg
        className={`ld-table-svg tool-${tool}`}
        width="100%"
        height="100%"
        onPointerDown={handleCanvasPointerDown}
        data-bg="true"
      >
        <defs>
          <pattern
            id="ld-grid-minor"
            width={50 * zoom}
            height={50 * zoom}
            patternUnits="userSpaceOnUse"
            x={pan.x % (50 * zoom)}
            y={pan.y % (50 * zoom)}
          >
            <path
              d={`M ${50 * zoom} 0 L 0 0 0 ${50 * zoom}`}
              fill="none"
              stroke="var(--ld-grid)"
              strokeWidth="1"
            />
          </pattern>
          <pattern
            id="ld-grid-major"
            width={200 * zoom}
            height={200 * zoom}
            patternUnits="userSpaceOnUse"
            x={pan.x % (200 * zoom)}
            y={pan.y % (200 * zoom)}
          >
            <rect width={200 * zoom} height={200 * zoom} fill="url(#ld-grid-minor)" />
            <path
              d={`M ${200 * zoom} 0 L 0 0 0 ${200 * zoom}`}
              fill="none"
              stroke="var(--ld-grid-strong)"
              strokeWidth="1"
            />
          </pattern>
          <marker id="ld-grain-arrow" markerWidth="6" markerHeight="6" refX="3" refY="3" orient="auto-start-reverse">
            <path d="M0,1 L5,3 L0,5 Z" fill="var(--ld-muted)" />
          </marker>
        </defs>

        <rect width="100%" height="100%" fill="url(#ld-grid-major)" data-bg="true" />

        <g transform={`translate(${pan.x}, ${pan.y}) scale(${zoom})`}>
          {/* Body Silhouette Underlay */}
          {showBody && (
            <g
              transform={`translate(${silhouetteAnchor.cx}, ${silhouetteAnchor.top}) scale(${silhouetteAnchor.scale}, 1)`}
              opacity={0.1}
              pointerEvents="none"
            >
              {/* Head */}
              <ellipse cx="0" cy="40" rx="58" ry="74" fill="var(--ld-ink)" />
              {/* Neck */}
              <rect x="-32" y="106" width="64" height="58" rx="18" fill="var(--ld-ink)" />
              {/* Torso & arms silhouette */}
              <path
                d={
                  bodyType === 'female'
                    ? 'M -178 190 Q -120 154 -34 152 L 34 152 Q 120 154 178 190 L 340 530 Q 350 562 325 572 Q 302 580 288 552 L 176 340 L 146 535 Q 192 650 184 745 L 138 1190 Q 134 1230 100 1230 Q 68 1230 62 1190 L 18 790 L -18 790 L -62 1190 Q -68 1230 -100 1230 Q -134 1230 -138 1190 L -184 745 Q -192 650 -146 535 L -176 340 L -288 552 Q -302 580 -325 572 Q -350 562 -340 530 Z'
                    : 'M -205 188 Q -135 150 -36 148 L 36 148 Q 135 150 205 188 L 365 545 Q 374 574 348 584 Q 324 592 310 562 L 194 352 L 166 565 Q 178 655 162 745 L 142 1210 Q 138 1245 104 1245 Q 72 1245 66 1205 L 18 795 L -18 795 L -66 1205 Q -72 1245 -104 1245 Q -138 1245 -142 1210 L -162 745 Q -178 655 -166 565 L -194 352 L -310 562 Q -324 592 -348 584 Q -374 574 -365 545 Z'
                }
                fill="var(--ld-ink)"
              />
            </g>
          )}

          {/* Dashed Seam-Pairing Stitch Lines (between sewn edges) */}
          {showSeams &&
            doc.seams.map((s) => {
              const pA = doc.pieces.find((p) => p.id === s.pieceAId);
              const pB = doc.pieces.find((p) => p.id === s.pieceBId);
              const eA = pA?.edges.find((e) => e.id === s.edgeAId);
              const eB = pB?.edges.find((e) => e.id === s.edgeBId);
              if (!pA || !pB || !eA || !eB) return null;
              const mA = evalQuad(eA.start, eA.ctrl, eA.end, 0.5);
              const mB = evalQuad(eB.start, eB.ctrl, eB.end, 0.5);
              const ax = pA.x + mA.x;
              const ay = pA.y + mA.y;
              const bx = pB.x + mB.x;
              const by = pB.y + mB.y;
              const isSel = selection.kind === 'seam' && selection.seamId === s.id;
              return (
                <path
                  key={s.id}
                  d={`M ${ax} ${ay} C ${(ax + bx) * 0.5} ${ay - 22}, ${(ax + bx) * 0.5} ${by - 22}, ${bx} ${by}`}
                  fill="none"
                  stroke={s.color}
                  strokeWidth={isSel ? 3.5 / zoom : 1.5 / zoom}
                  strokeDasharray={`${5 / zoom} ${5 / zoom}`}
                  opacity={isSel ? 0.95 : 0.38}
                  style={{ cursor: 'pointer' }}
                  onPointerDown={(ev) => {
                    ev.stopPropagation();
                    onSelect({ kind: 'seam', seamId: s.id });
                  }}
                />
              );
            })}

          {/* Pattern Pieces */}
          {doc.pieces.map((piece) => {
            const b = getPieceLocalBounds(piece);
            const cx = (b.minX + b.maxX) * 0.5;
            const cy = (b.minY + b.maxY) * 0.5;
            const isPieceSel = selection.kind === 'piece' && selection.pieceId === piece.id;
            const fillCol = piece.colorOverride ?? fabricColor;

            // Grainline points
            const gLen = Math.max(48, Math.min(b.height * 0.42, 220));
            const rad = (piece.grainAngleDeg * Math.PI) / 180;
            const gdx = Math.sin(rad) * gLen * 0.5;
            const gdy = Math.cos(rad) * gLen * 0.5;

            return (
              <g key={piece.id} transform={`translate(${piece.x}, ${piece.y})`}>
                {/* Faint outer seam-allowance silhouette */}
                <path
                  d={totalPiecePathD(piece)}
                  fill="none"
                  stroke="var(--ld-line-strong)"
                  strokeWidth={(piece.seamAllowanceMm > 0 ? piece.seamAllowanceMm : 0) * 1.15}
                  strokeLinejoin="round"
                  opacity={0.14}
                  pointerEvents="none"
                />

                {/* Piece body fill */}
                <path
                  d={totalPiecePathD(piece)}
                  fill={fillCol}
                  fillOpacity={isPieceSel ? 0.28 : 0.16}
                  stroke={isPieceSel ? 'var(--ld-select)' : 'var(--ld-ink)'}
                  strokeWidth={isPieceSel ? 2.4 / zoom : 1.5 / zoom}
                  style={{ cursor: tool === 'select' ? 'move' : 'crosshair' }}
                  onPointerDown={(ev) => handlePiecePointerDown(ev, piece)}
                />

                {/* Grainline Arrow */}
                <line
                  x1={cx - gdx}
                  y1={cy - gdy}
                  x2={cx + gdx}
                  y2={cy + gdy}
                  stroke="var(--ld-muted)"
                  strokeWidth={1.3 / zoom}
                  markerStart="url(#ld-grain-arrow)"
                  markerEnd="url(#ld-grain-arrow)"
                  pointerEvents="none"
                />

                {/* Piece name & size label (sized cleanly to fit inside piece) */}
                {(() => {
                  const maxLabelMm = Math.max(26, Math.min(b.width * 0.145, 78));
                  const nameFs = Math.min(12.5 / zoom, maxLabelMm);
                  const dimFs = Math.min(9.5 / zoom, maxLabelMm * 0.72);
                  return (
                    <>
                      <text
                        x={cx}
                        y={cy - dimFs * 0.55}
                        textAnchor="middle"
                        fill="var(--ld-ink)"
                        fontSize={nameFs}
                        fontWeight={600}
                        pointerEvents="none"
                      >
                        {piece.name}
                      </text>
                      <text
                        x={cx}
                        y={cy + dimFs * 1.15}
                        textAnchor="middle"
                        fill="var(--ld-muted)"
                        fontSize={dimFs}
                        pointerEvents="none"
                      >
                        {fmtLen(b.width)} × {fmtLen(b.height)}
                      </text>
                    </>
                  );
                })()}

                {/* Internal stitch / pocket lines */}
                {piece.internalLines.map((il) => {
                  const d = il.points
                    .map((pt, i) => `${i === 0 ? 'M' : 'L'} ${pt.x} ${pt.y}`)
                    .join(' ') + (il.kind === 'rect' ? ' Z' : '');
                  return (
                    <path
                      key={il.id}
                      d={d}
                      fill="none"
                      stroke="var(--ld-muted)"
                      strokeWidth={1.2 / zoom}
                      strokeDasharray={`${5 / zoom} ${4 / zoom}`}
                      pointerEvents="none"
                    />
                  );
                })}

                {/* Darts */}
                {piece.darts.map((dart) => {
                  const ed = piece.edges.find((x) => x.id === dart.edgeId);
                  if (!ed) return null;
                  const p = evalQuad(ed.start, ed.ctrl, ed.end, dart.t);
                  const tan = evalQuadTangent(ed.start, ed.ctrl, ed.end, dart.t);
                  const tLen = Math.hypot(tan.x, tan.y) || 1;
                  let nx = -tan.y / tLen;
                  let ny = tan.x / tLen;
                  if (nx * (cx - p.x) + ny * (cy - p.y) < 0) {
                    nx = -nx;
                    ny = -ny;
                  }
                  const tx = tan.x / tLen;
                  const ty = tan.y / tLen;
                  const tip = { x: p.x + nx * dart.lengthMm, y: p.y + ny * dart.lengthMm };
                  const l = { x: p.x - tx * dart.widthMm * 0.5, y: p.y - ty * dart.widthMm * 0.5 };
                  const r = { x: p.x + tx * dart.widthMm * 0.5, y: p.y + ty * dart.widthMm * 0.5 };
                  return (
                    <path
                      key={dart.id}
                      d={`M ${l.x} ${l.y} L ${tip.x} ${tip.y} L ${r.x} ${r.y}`}
                      fill="var(--ld-select-soft)"
                      stroke="var(--ld-ink)"
                      strokeWidth={1.2 / zoom}
                      pointerEvents="none"
                    />
                  );
                })}

                {/* Color-Coded Seam Edges & Direction Ticks */}
                {piece.edges.map((ed) => {
                  const key = `${piece.id}::${ed.id}`;
                  const linked = edgeSeamMap.get(key) ?? [];
                  const seam = linked[0];
                  const isEdgeSel =
                    selection.kind === 'edge' && selection.pieceId === piece.id && selection.edgeId === ed.id;
                  const isPending = pendingSew?.pieceId === piece.id && pendingSew.edgeId === ed.id;
                  const isSeamSel = Boolean(seam && selection.kind === 'seam' && selection.seamId === seam.id);
                  const strokeCol = isEdgeSel || isPending
                    ? 'var(--ld-select)'
                    : seam
                    ? seam.color
                    : 'var(--ld-ink)';
                  const strokeW = (isEdgeSel || isPending || isSeamSel ? 4.2 : seam ? 3.0 : 1.5) / zoom;
                  const edPath = ed.ctrl
                    ? `M ${ed.start.x} ${ed.start.y} Q ${ed.ctrl.x} ${ed.ctrl.y} ${ed.end.x} ${ed.end.y}`
                    : `M ${ed.start.x} ${ed.start.y} L ${ed.end.x} ${ed.end.y}`;

                  // Direction tick mark at t=0.22 (single tick = start side)
                  const tickPt = evalQuad(ed.start, ed.ctrl, ed.end, 0.22);
                  const tan = evalQuadTangent(ed.start, ed.ctrl, ed.end, 0.22);
                  const tLen = Math.hypot(tan.x, tan.y) || 1;
                  const nx = -tan.y / tLen;
                  const ny = tan.x / tLen;
                  const tk = 7 / zoom;

                  return (
                    <g key={ed.id}>
                      {/* Wide invisible hit stroke */}
                      <path
                        d={edPath}
                        fill="none"
                        stroke="transparent"
                        strokeWidth={14 / zoom}
                        style={{ cursor: 'pointer' }}
                        onPointerDown={(ev) => handleEdgePointerDown(ev, piece, ed)}
                      />
                      <path
                        d={edPath}
                        fill="none"
                        stroke={strokeCol}
                        strokeWidth={strokeW}
                        strokeLinecap="round"
                        pointerEvents="none"
                      />
                      {seam && (
                        <line
                          x1={tickPt.x - nx * tk}
                          y1={tickPt.y - ny * tk}
                          x2={tickPt.x + nx * tk}
                          y2={tickPt.y + ny * tk}
                          stroke={strokeCol}
                          strokeWidth={1.6 / zoom}
                          pointerEvents="none"
                        />
                      )}
                      {isEdgeSel && (
                        <text
                          x={evalQuad(ed.start, ed.ctrl, ed.end, 0.5).x}
                          y={evalQuad(ed.start, ed.ctrl, ed.end, 0.5).y - 10 / zoom}
                          textAnchor="middle"
                          fill="var(--ld-select)"
                          fontSize={11 / zoom}
                          fontWeight={600}
                          pointerEvents="none"
                        >
                          {fmtLen(computeEdgeLengthMm(ed))}
                        </text>
                      )}
                    </g>
                  );
                })}

                {/* Notches */}
                {piece.notches.map((n) => {
                  const ed = piece.edges.find((x) => x.id === n.edgeId);
                  if (!ed) return null;
                  const p = evalQuad(ed.start, ed.ctrl, ed.end, n.t);
                  const tan = evalQuadTangent(ed.start, ed.ctrl, ed.end, n.t);
                  const tLen = Math.hypot(tan.x, tan.y) || 1;
                  const nx = -tan.y / tLen;
                  const ny = tan.x / tLen;
                  const nl = 8 / zoom;
                  return (
                    <line
                      key={n.id}
                      x1={p.x - nx * nl}
                      y1={p.y - ny * nl}
                      x2={p.x + nx * nl}
                      y2={p.y + ny * nl}
                      stroke="var(--ld-ink)"
                      strokeWidth={1.8 / zoom}
                      pointerEvents="none"
                    />
                  );
                })}

                {/* Corner Vertex Handles */}
                {piece.edges.map((ed) => (
                  <rect
                    key={`v_${ed.id}`}
                    x={ed.start.x - 3.2 / zoom}
                    y={ed.start.y - 3.2 / zoom}
                    width={6.4 / zoom}
                    height={6.4 / zoom}
                    fill={isPieceSel ? 'var(--ld-select)' : 'var(--ld-panel)'}
                    stroke="var(--ld-ink)"
                    strokeWidth={1 / zoom}
                    pointerEvents="none"
                  />
                ))}

                {/* Selection Bounding Box */}
                {isPieceSel && (
                  <rect
                    x={b.minX - 6 / zoom}
                    y={b.minY - 6 / zoom}
                    width={b.width + 12 / zoom}
                    height={b.height + 12 / zoom}
                    fill="none"
                    stroke="var(--ld-select)"
                    strokeWidth={1.2 / zoom}
                    strokeDasharray={`${4 / zoom} ${4 / zoom}`}
                    pointerEvents="none"
                  />
                )}
              </g>
            );
          })}

          {/* Draft Rectangle Preview */}
          {rectDraft && (
            <rect
              x={Math.min(rectDraft.x0, rectDraft.x1)}
              y={Math.min(rectDraft.y0, rectDraft.y1)}
              width={Math.abs(rectDraft.x1 - rectDraft.x0)}
              height={Math.abs(rectDraft.y1 - rectDraft.y0)}
              fill="var(--ld-select-soft)"
              stroke="var(--ld-select)"
              strokeWidth={1.8 / zoom}
              strokeDasharray={`${5 / zoom} ${4 / zoom}`}
            />
          )}

          {/* Draft Pen Polygon Preview */}
          {penPoints.length > 0 && (
            <g>
              <path
                d={penPoints.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' ')}
                fill="none"
                stroke="var(--ld-select)"
                strokeWidth={2 / zoom}
              />
              {penPoints.map((p, i) => (
                <circle
                  key={i}
                  cx={p.x}
                  cy={p.y}
                  r={i === 0 ? 6 / zoom : 4 / zoom}
                  fill={i === 0 ? 'var(--ld-select)' : 'var(--ld-panel)'}
                  stroke="var(--ld-select)"
                  strokeWidth={1.5 / zoom}
                />
              ))}
            </g>
          )}
        </g>
      </svg>

      {/* Bottom Floating View Controls (LiveDrape style) */}
      <div className="ld-floating-bar ld-table-bar">
        <button
          id="btn-pat-snap"
          className={`ld-ib ${snap ? 'on' : ''}`}
          onClick={() => setSnap((v) => !v)}
          title="Snap to 10mm grid"
        >
          <Magnet size={15} />
        </button>
        <button
          id="btn-pat-body"
          className={`ld-ib ${showBody ? 'on' : ''}`}
          onClick={() => setShowBody((v) => !v)}
          title="Toggle body silhouette underlay"
        >
          <User size={15} />
        </button>
        <div className="ld-bar-sep" />
        <button
          className="ld-ib"
          onClick={() => setZoom((z) => Math.max(0.15, z * 0.85))}
          title="Zoom out"
        >
          <Minus size={14} />
        </button>
        <span className="ld-zoom-readout">{Math.round(zoom * 100)}%</span>
        <button
          className="ld-ib"
          onClick={() => setZoom((z) => Math.min(2.6, z * 1.18))}
          title="Zoom in"
        >
          <Plus size={14} />
        </button>
        <button className="ld-ib" onClick={fitView} title="Fit all pieces">
          <Maximize2 size={14} />
        </button>
      </div>
    </div>
  );
}
