import { useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Copy,
  FlipHorizontal2,
  FlipVertical2,
  Link2,
  RotateCcw,
  RotateCw,
  Scissors,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  BODY_MEASUREMENTS,
  LIVEDRAPE_FABRICS,
} from '../types/pattern';
import type {
  FabricCustomState,
  FusingStrength,
  LiveDrapeFabricId,
  PatternPiece,
  PatternSelection,
  PatternUnit,
  SewingPatternDoc,
} from '../types/pattern';
import {
  addDartToEdge,
  addInternalOffsetLine,
  addNotchToEdge,
  computeEdgeLengthMm,
  getPieceLocalBounds,
  gradePiece,
  patId,
  splitPieceEdge,
  totalPiecePathD,
  transformPiece,
} from '../editor/patternEngine';
import type { BodyType, SceneSettings } from '../types/studio';

interface InspectorDetailsProps {
  doc: SewingPatternDoc;
  selection: PatternSelection;
  scene: SceneSettings;
  fabricState: FabricCustomState;
  unit: PatternUnit;
  onSelect: (sel: PatternSelection) => void;
  onUpdateDoc: (next: SewingPatternDoc) => void;
  onUpdateScene: (patch: Partial<SceneSettings>) => void;
  onChangeFabricState: (next: FabricCustomState) => void;
  onNotify: (msg: string) => void;
  onUploadPrint: () => void;
}

function PieceMiniSvg({ piece }: { piece: PatternPiece }) {
  const b = getPieceLocalBounds(piece);
  const pad = 16;
  const vb = `${b.minX - pad} ${b.minY - pad} ${b.width + pad * 2} ${b.height + pad * 2}`;
  return (
    <svg viewBox={vb} className="ld-piece-thumb">
      <path d={totalPiecePathD(piece)} fill="var(--ld-field)" stroke="var(--ld-muted)" strokeWidth={Math.max(b.width, b.height) * 0.045} />
    </svg>
  );
}

export function InspectorDetails({
  doc,
  selection,
  scene,
  fabricState,
  unit,
  onSelect,
  onUpdateDoc,
  onUpdateScene,
  onChangeFabricState,
  onNotify,
  onUploadPrint,
}: InspectorDetailsProps) {
  const [fabricOpen, setFabricOpen] = useState(false);
  const [seamsOpen, setSeamsOpen] = useState(true);
  const [edgesOpen, setEdgesOpen] = useState(true);
  const [gradeDist, setGradeDist] = useState(12);
  const [gradeCopy, setGradeCopy] = useState(false);
  const [offsetDist, setOffsetDist] = useState(25);
  const [dartW, setDartW] = useState(24);
  const [dartL, setDartL] = useState(90);

  const fmt = (mm: number) => (unit === 'cm' ? `${(mm / 10).toFixed(1)} cm` : `${mm.toFixed(1)} mm`);
  const body = BODY_MEASUREMENTS[scene.bodyType];
  const fabSpec = LIVEDRAPE_FABRICS.find((f) => f.id === fabricState.presetId) ?? LIVEDRAPE_FABRICS[0];

  const updatePiece = (id: string, fn: (p: PatternPiece) => PatternPiece) => {
    onUpdateDoc({ ...doc, pieces: doc.pieces.map((p) => (p.id === id ? fn(p) : p)) });
  };

  // ---- Contextual: Seam selected ----
  if (selection.kind === 'seam') {
    const seam = doc.seams.find((s) => s.id === selection.seamId);
    if (seam) {
      const pA = doc.pieces.find((p) => p.id === seam.pieceAId);
      const pB = doc.pieces.find((p) => p.id === seam.pieceBId);
      const eA = pA?.edges.find((e) => e.id === seam.edgeAId);
      const eB = pB?.edges.find((e) => e.id === seam.edgeBId);
      const lA = eA ? computeEdgeLengthMm(eA) : 0;
      const lB = eB ? computeEdgeLengthMm(eB) : 0;

      return (
        <div className="ld-inspector-scroll">
          <div className="ld-sec">
            <div className="ld-sec-head">
              <span className="ld-sec-title" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <span className="ld-seam-dot" style={{ background: seam.color }} />
                Seam
              </span>
              <button className="ld-text-link" onClick={() => onSelect({ kind: 'none' })}>
                All
              </button>
            </div>
            <div className="ld-kv-card">
              <div className="ld-kv-row">
                <span>{pA?.name} · edge {eA?.index}</span>
                <strong>{fmt(lA)}</strong>
              </div>
              <div className="ld-kv-row">
                <span>{pB?.name} · edge {eB?.index}</span>
                <strong>{fmt(lB)}</strong>
              </div>
            </div>
            <div className="ld-field">
              <div className="ld-field-label">
                <span>Ease ratio (first : second)</span>
                <span className="ld-mono">{seam.easeRatio.toFixed(2)}</span>
              </div>
              <input
                type="range"
                min={0.7}
                max={1.4}
                step={0.01}
                value={seam.easeRatio}
                onChange={(e) =>
                  onUpdateDoc({
                    ...doc,
                    seams: doc.seams.map((s) => (s.id === seam.id ? { ...s, easeRatio: Number(e.target.value) } : s)),
                  })
                }
              />
            </div>
            <p className="ld-help-note">
              Tick marks on each edge mark the matching start side. Flip direction if the seam twists during draping.
            </p>
            <div className="ld-btn-row">
              <button
                className="ld-btn"
                onClick={() =>
                  onUpdateDoc({
                    ...doc,
                    seams: doc.seams.map((s) => (s.id === seam.id ? { ...s, flipped: !s.flipped } : s)),
                  })
                }
              >
                <FlipHorizontal2 size={13} /> Flip direction
              </button>
              <button
                className="ld-btn ld-btn-danger"
                onClick={() => {
                  onUpdateDoc({ ...doc, seams: doc.seams.filter((s) => s.id !== seam.id) });
                  onSelect({ kind: 'none' });
                  onNotify('Deleted seam');
                }}
              >
                <Trash2 size={13} /> Delete
              </button>
            </div>
          </div>
        </div>
      );
    }
  }

  // ---- Contextual: Edge selected ----
  if (selection.kind === 'edge') {
    const piece = doc.pieces.find((p) => p.id === selection.pieceId);
    const edge = piece?.edges.find((e) => e.id === selection.edgeId);
    if (piece && edge) {
      const len = computeEdgeLengthMm(edge);
      const linkedSeam = doc.seams.find(
        (s) =>
          (s.pieceAId === piece.id && s.edgeAId === edge.id) ||
          (s.pieceBId === piece.id && s.edgeBId === edge.id)
      );

      return (
        <div className="ld-inspector-scroll">
          <div className="ld-sec">
            <div className="ld-sec-head">
              <span className="ld-sec-title">
                {piece.name} · Edge {edge.index}
              </span>
              <button className="ld-text-link" onClick={() => onSelect({ kind: 'piece', pieceId: piece.id })}>
                Piece
              </button>
            </div>
            <div className="ld-kv-card">
              <div className="ld-kv-row">
                <span>{edge.label}</span>
                <strong>{fmt(len)}</strong>
              </div>
            </div>

            <div className="ld-row">
              <span>Shape</span>
              <div className="ld-segments">
                <button
                  className={!edge.ctrl ? 'on' : ''}
                  onClick={() =>
                    updatePiece(piece.id, (p) => ({
                      ...p,
                      edges: p.edges.map((ed) => (ed.id === edge.id ? { ...ed, ctrl: undefined } : ed)),
                    }))
                  }
                >
                  Straight
                </button>
                <button
                  className={edge.ctrl ? 'on' : ''}
                  onClick={() =>
                    updatePiece(piece.id, (p) => ({
                      ...p,
                      edges: p.edges.map((ed) =>
                        ed.id === edge.id
                          ? {
                              ...ed,
                              ctrl: ed.ctrl ?? {
                                x: (ed.start.x + ed.end.x) * 0.5,
                                y: (ed.start.y + ed.end.y) * 0.5 - 24,
                              },
                            }
                          : ed
                      ),
                    }))
                  }
                >
                  Curved
                </button>
              </div>
            </div>

            <div className="ld-row">
              <span>Seam allowance</span>
              <div className="ld-num-unit">
                <input
                  type="number"
                  min={0}
                  max={60}
                  value={edge.seamAllowanceMm}
                  onChange={(e) =>
                    updatePiece(piece.id, (p) => ({
                      ...p,
                      edges: p.edges.map((ed) =>
                        ed.id === edge.id ? { ...ed, seamAllowanceMm: Number(e.target.value) || 0 } : ed
                      ),
                    }))
                  }
                />
                <span>mm</span>
              </div>
            </div>

            {linkedSeam && (
              <button
                className="ld-btn"
                style={{ width: '100%', justifyContent: 'space-between' }}
                onClick={() => onSelect({ kind: 'seam', seamId: linkedSeam.id })}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <Link2 size={13} style={{ color: linkedSeam.color }} /> {linkedSeam.label}
                </span>
                <span className="ld-muted">Edit seam</span>
              </button>
            )}
          </div>

          <div className="ld-sec">
            <span className="ld-sec-title">Edge tools</span>
            <div className="ld-btn-row">
              <button
                className="ld-btn"
                onClick={() => {
                  updatePiece(piece.id, (p) => addNotchToEdge(p, edge.id, 0.5));
                  onNotify('Added notch at midpoint');
                }}
              >
                Add notch
              </button>
              <button
                className="ld-btn"
                onClick={() => {
                  updatePiece(piece.id, (p) => splitPieceEdge(p, edge.id, 0.5));
                  onNotify('Split edge with new point');
                }}
              >
                Add point
              </button>
            </div>
            <div className="ld-row" style={{ marginTop: 8 }}>
              <span>Internal offset</span>
              <div className="ld-inline-act">
                <input type="number" value={offsetDist} min={4} max={120} onChange={(e) => setOffsetDist(Number(e.target.value) || 25)} />
                <button
                  className="ld-btn"
                  onClick={() => {
                    updatePiece(piece.id, (p) => addInternalOffsetLine(p, edge.id, offsetDist));
                    onNotify(`Added ${offsetDist}mm internal line`);
                  }}
                >
                  In
                </button>
              </div>
            </div>
            <div className="ld-row" style={{ marginTop: 6 }}>
              <span>Dart (W × L mm)</span>
              <div className="ld-inline-act">
                <input type="number" value={dartW} min={6} max={80} style={{ width: 46 }} onChange={(e) => setDartW(Number(e.target.value) || 24)} />
                <input type="number" value={dartL} min={25} max={240} style={{ width: 48 }} onChange={(e) => setDartL(Number(e.target.value) || 90)} />
                <button
                  className="ld-btn"
                  onClick={() => {
                    updatePiece(piece.id, (p) => addDartToEdge(p, edge.id, 0.5, dartW, dartL));
                    onNotify('Added shaping dart');
                  }}
                >
                  Add
                </button>
              </div>
            </div>
          </div>
        </div>
      );
    }
  }

  // ---- Contextual: Piece selected ----
  if (selection.kind === 'piece') {
    const piece = doc.pieces.find((p) => p.id === selection.pieceId);
    if (piece) {
      const b = getPieceLocalBounds(piece);
      return (
        <div className="ld-inspector-scroll">
          <div className="ld-sec">
            <div className="ld-sec-head">
              <input
                type="text"
                className="ld-title-input"
                value={piece.name}
                onChange={(e) => updatePiece(piece.id, (p) => ({ ...p, name: e.target.value }))}
              />
              <button className="ld-text-link" onClick={() => onSelect({ kind: 'none' })}>
                All
              </button>
            </div>

            {/* 8-button LiveDrape Transform Bar */}
            <div className="ld-piece-tools">
              <button
                className="ld-ib sm"
                title="Duplicate piece"
                onClick={() => {
                  const id = patId('piece');
                  const copy: PatternPiece = { ...piece, id, name: `${piece.name} copy`, x: piece.x + 50, y: piece.y + 40 };
                  onUpdateDoc({ ...doc, pieces: [...doc.pieces, copy] });
                  onSelect({ kind: 'piece', pieceId: id });
                }}
              >
                <Copy size={13} />
              </button>
              <button
                className="ld-ib sm"
                title="Mirrored copy"
                onClick={() => {
                  const id = patId('piece');
                  const mirrored = transformPiece({ ...piece, id, name: `${piece.name} (L/R)`, x: piece.x + b.width + 40 }, 'mirror-x');
                  onUpdateDoc({ ...doc, pieces: [...doc.pieces, mirrored] });
                  onSelect({ kind: 'piece', pieceId: id });
                }}
              >
                <Scissors size={13} />
              </button>
              <button className="ld-ib sm" title="Mirror horizontally" onClick={() => updatePiece(piece.id, (p) => transformPiece(p, 'mirror-x'))}>
                <FlipHorizontal2 size={13} />
              </button>
              <button className="ld-ib sm" title="Mirror vertically" onClick={() => updatePiece(piece.id, (p) => transformPiece(p, 'mirror-y'))}>
                <FlipVertical2 size={13} />
              </button>
              <button className="ld-ib sm" title="Rotate 90° left" onClick={() => updatePiece(piece.id, (p) => transformPiece(p, 'rot-l'))}>
                <RotateCcw size={13} />
              </button>
              <button className="ld-ib sm" title="Rotate 90° right" onClick={() => updatePiece(piece.id, (p) => transformPiece(p, 'rot-r'))}>
                <RotateCw size={13} />
              </button>
              <button className="ld-ib sm" title="Delete piece" onClick={() => {
                onUpdateDoc({
                  pieces: doc.pieces.filter((p) => p.id !== piece.id),
                  seams: doc.seams.filter((s) => s.pieceAId !== piece.id && s.pieceBId !== piece.id),
                });
                onSelect({ kind: 'none' });
                onNotify(`Deleted ${piece.name}`);
              }}>
                <Trash2 size={13} />
              </button>
            </div>

            <div className="ld-row">
              <span>Size</span>
              <span className="ld-mono">{fmt(b.width)} × {fmt(b.height)}</span>
            </div>

            <div className="ld-row">
              <span>Grain line</span>
              <div className="ld-num-unit">
                <input
                  type="number"
                  value={piece.grainAngleDeg}
                  onChange={(e) => updatePiece(piece.id, (p) => ({ ...p, grainAngleDeg: Number(e.target.value) || 0 }))}
                />
                <span>°</span>
              </div>
            </div>

            <div className="ld-row">
              <span>Seam allowance</span>
              <div className="ld-num-unit">
                <input
                  type="number"
                  min={0}
                  max={60}
                  value={piece.seamAllowanceMm}
                  onChange={(e) => updatePiece(piece.id, (p) => ({ ...p, seamAllowanceMm: Number(e.target.value) || 0 }))}
                />
                <span>mm</span>
              </div>
            </div>

            <div className="ld-row">
              <span>Fusing</span>
              <select
                value={piece.fusing}
                onChange={(e) => updatePiece(piece.id, (p) => ({ ...p, fusing: e.target.value as FusingStrength }))}
              >
                <option value="none">None</option>
                <option value="light">Light</option>
                <option value="medium">Medium</option>
                <option value="firm">Firm</option>
              </select>
            </div>

            <div className="ld-row">
              <span>Color override</span>
              <div className="ld-inline-act">
                <input
                  type="color"
                  value={piece.colorOverride ?? fabricState.color}
                  onChange={(e) => updatePiece(piece.id, (p) => ({ ...p, colorOverride: e.target.value }))}
                />
                {piece.colorOverride && (
                  <button className="ld-text-link" onClick={() => updatePiece(piece.id, (p) => ({ ...p, colorOverride: null }))}>
                    Reset
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Grading / Offsetting */}
          <div className="ld-sec">
            <span className="ld-sec-title">Larger or smaller (grading)</span>
            <div className="ld-row">
              <span>Distance</span>
              <div className="ld-num-unit">
                <input type="number" min={2} max={80} value={gradeDist} onChange={(e) => setGradeDist(Number(e.target.value) || 12)} />
                <span>mm</span>
              </div>
            </div>
            <label className="ld-check-row">
              <input type="checkbox" checked={gradeCopy} onChange={(e) => setGradeCopy(e.target.checked)} />
              <span>Make a copy, leave this piece as is</span>
            </label>
            <div className="ld-btn-row">
              <button
                className="ld-btn"
                onClick={() => {
                  if (gradeCopy) {
                    const id = patId('piece');
                    const copy = { ...gradePiece(piece, gradeDist), id, name: `${piece.name} +${gradeDist}mm`, x: piece.x + 40, y: piece.y + 40 };
                    onUpdateDoc({ ...doc, pieces: [...doc.pieces, copy] });
                    onSelect({ kind: 'piece', pieceId: id });
                  } else {
                    updatePiece(piece.id, (p) => gradePiece(p, gradeDist));
                  }
                  onNotify(`Graded ${piece.name} +${gradeDist}mm`);
                }}
              >
                Larger
              </button>
              <button
                className="ld-btn"
                onClick={() => {
                  if (gradeCopy) {
                    const id = patId('piece');
                    const copy = { ...gradePiece(piece, -gradeDist), id, name: `${piece.name} -${gradeDist}mm`, x: piece.x + 40, y: piece.y + 40 };
                    onUpdateDoc({ ...doc, pieces: [...doc.pieces, copy] });
                    onSelect({ kind: 'piece', pieceId: id });
                  } else {
                    updatePiece(piece.id, (p) => gradePiece(p, -gradeDist));
                  }
                  onNotify(`Graded ${piece.name} -${gradeDist}mm`);
                }}
              >
                Smaller
              </button>
            </div>
          </div>

          {/* Edges List */}
          <div className="ld-sec">
            <button className="ld-acc-head" onClick={() => setEdgesOpen((v) => !v)}>
              <span className="ld-sec-title">Edges ({piece.edges.length})</span>
              {edgesOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            </button>
            {edgesOpen && (
              <div className="ld-list">
                {piece.edges.map((ed) => (
                  <button
                    key={ed.id}
                    className="ld-list-item"
                    onClick={() => onSelect({ kind: 'edge', pieceId: piece.id, edgeId: ed.id })}
                  >
                    <span>
                      Edge {ed.index} · <span className="ld-muted">{ed.label}</span>
                    </span>
                    <span className="ld-mono">{fmt(computeEdgeLengthMm(ed))}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      );
    }
  }

  // ---- Garment-level overview (Exact LiveDrape Properties Layout!) ----
  return (
    <div className="ld-inspector-scroll">
      {/* Body Section */}
      <div className="ld-sec">
        <span className="ld-sec-title">Body</span>
        <select
          id="select-ld-body"
          className="ld-select"
          value={scene.bodyType}
          onChange={(e) => onUpdateScene({ bodyType: e.target.value as BodyType })}
        >
          <option value="neutral">{BODY_MEASUREMENTS.neutral.label}</option>
          <option value="male">{BODY_MEASUREMENTS.male.label}</option>
          <option value="female">{BODY_MEASUREMENTS.female.label}</option>
        </select>
        <div className="ld-measure-line">
          <span>Chest <strong>{body.chestCm}</strong></span>
          <span>Waist <strong>{body.waistCm}</strong></span>
          <span>Hip <strong>{body.hipCm}</strong> cm</span>
        </div>
      </div>

      {/* Fabric Section */}
      <div className="ld-sec">
        <button className="ld-acc-head" onClick={() => setFabricOpen((v) => !v)}>
          <span className="ld-sec-title">Fabric</span>
          <span className="ld-muted" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            {doc.pieces.length} of {doc.pieces.length} pieces
            {fabricOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          </span>
        </button>

        <div className="ld-fabric-pill" onClick={() => setFabricOpen((v) => !v)} role="button" tabIndex={0}>
          <span className="ld-fabric-swatch" style={{ background: fabricState.color }} />
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontWeight: 600 }}>{fabSpec.name}</div>
            <div className="ld-muted" style={{ fontSize: 11 }}>{fabricState.weightGsm} g/m² · {fabSpec.desc}</div>
          </div>
        </div>

        {fabricOpen && (
          <div className="ld-fabric-drawer">
            <select
              id="select-ld-fabric"
              className="ld-select"
              value={fabricState.presetId}
              onChange={(e) => {
                const nextSpec = LIVEDRAPE_FABRICS.find((f) => f.id === (e.target.value as LiveDrapeFabricId));
                if (!nextSpec) return;
                onChangeFabricState({
                  presetId: nextSpec.id,
                  weightGsm: nextSpec.weightGsm,
                  stretch: nextSpec.stretch,
                  stiffness: nextSpec.stiffness,
                  grip: nextSpec.grip,
                  thicknessMm: nextSpec.thicknessMm,
                  roughness: nextSpec.roughness,
                  metalness: nextSpec.metalness,
                  opacity: nextSpec.opacity,
                  color: fabricState.color,
                });
                onUpdateScene({
                  fabric: nextSpec.loomFabric,
                  fabricStrength: nextSpec.weaveStrength,
                });
              }}
            >
              {LIVEDRAPE_FABRICS.map((f) => (
                <option key={f.id} value={f.id}>{f.name} ({f.weightGsm} g/m²)</option>
              ))}
            </select>

            <div className="ld-subhead">How it behaves</div>
            <div className="ld-field">
              <div className="ld-field-label"><span>Weight</span><span className="ld-mono">{fabricState.weightGsm} g/m²</span></div>
              <input type="range" min={50} max={500} step={5} value={fabricState.weightGsm} onChange={(e) => onChangeFabricState({ ...fabricState, weightGsm: Number(e.target.value) })} />
            </div>
            <div className="ld-field">
              <div className="ld-field-label"><span>Stretch</span><span className="ld-mono">{fabricState.stretch}</span></div>
              <input type="range" min={0} max={100} value={fabricState.stretch} onChange={(e) => onChangeFabricState({ ...fabricState, stretch: Number(e.target.value) })} />
            </div>
            <div className="ld-field">
              <div className="ld-field-label"><span>Stiffness</span><span className="ld-mono">{fabricState.stiffness}</span></div>
              <input type="range" min={0} max={100} value={fabricState.stiffness} onChange={(e) => onChangeFabricState({ ...fabricState, stiffness: Number(e.target.value) })} />
            </div>
            <div className="ld-field">
              <div className="ld-field-label"><span>Grip (friction)</span><span className="ld-mono">{fabricState.grip}</span></div>
              <input type="range" min={0} max={100} value={fabricState.grip} onChange={(e) => onChangeFabricState({ ...fabricState, grip: Number(e.target.value) })} />
            </div>
            <div className="ld-field">
              <div className="ld-field-label"><span>Thickness</span><span className="ld-mono">{fabricState.thicknessMm.toFixed(2)} mm</span></div>
              <input type="range" min={0.2} max={3.0} step={0.05} value={fabricState.thicknessMm} onChange={(e) => onChangeFabricState({ ...fabricState, thicknessMm: Number(e.target.value) })} />
            </div>

            <div className="ld-subhead">How it looks (PBR)</div>
            <div className="ld-row">
              <span>Fabric color</span>
              <input
                type="color"
                value={fabricState.color}
                onChange={(e) => {
                  onChangeFabricState({ ...fabricState, color: e.target.value });
                  onUpdateScene({ baseColor: e.target.value });
                }}
              />
            </div>
            <div className="ld-field">
              <div className="ld-field-label"><span>Roughness</span><span className="ld-mono">{fabricState.roughness}%</span></div>
              <input type="range" min={0} max={100} value={fabricState.roughness} onChange={(e) => onChangeFabricState({ ...fabricState, roughness: Number(e.target.value) })} />
            </div>
            <div className="ld-field">
              <div className="ld-field-label"><span>Metalness</span><span className="ld-mono">{fabricState.metalness}%</span></div>
              <input type="range" min={0} max={100} value={fabricState.metalness} onChange={(e) => onChangeFabricState({ ...fabricState, metalness: Number(e.target.value) })} />
            </div>
            <div className="ld-field">
              <div className="ld-field-label"><span>Weave depth</span><span className="ld-mono">{Math.round(scene.fabricStrength * 100)}%</span></div>
              <input type="range" min={0} max={1.5} step={0.05} value={scene.fabricStrength} onChange={(e) => onUpdateScene({ fabricStrength: Number(e.target.value) })} />
            </div>

            <button className="ld-btn" style={{ width: '100%', marginTop: 4 }} onClick={onUploadPrint}>
              <Upload size={13} /> Add print / texture…
            </button>
          </div>
        )}
      </div>

      {/* Pieces List */}
      <div className="ld-sec">
        <div className="ld-sec-head">
          <span className="ld-sec-title">Pieces <span className="ld-muted">{doc.pieces.length}</span></span>
        </div>
        <div className="ld-list">
          {doc.pieces.map((p) => {
            const b = getPieceLocalBounds(p);
            const active = selection.kind === 'piece' && selection.pieceId === p.id;
            return (
              <button
                key={p.id}
                className={`ld-piece-row ${active ? 'on' : ''}`}
                onClick={() => onSelect({ kind: 'piece', pieceId: p.id })}
              >
                <PieceMiniSvg piece={p} />
                <span className="ld-piece-name">{p.name}</span>
                <span className="ld-mono ld-muted">{fmt(b.width)} × {fmt(b.height)}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Seams List */}
      <div className="ld-sec">
        <button className="ld-acc-head" onClick={() => setSeamsOpen((v) => !v)}>
          <span className="ld-sec-title">Seams <span className="ld-muted">{doc.seams.length}</span></span>
          {seamsOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        </button>
        {seamsOpen && (
          <div className="ld-list">
            {doc.seams.map((s) => {
              const pA = doc.pieces.find((p) => p.id === s.pieceAId);
              const pB = doc.pieces.find((p) => p.id === s.pieceBId);
              const eA = pA?.edges.find((e) => e.id === s.edgeAId);
              const eB = pB?.edges.find((e) => e.id === s.edgeBId);
              return (
                <button
                  key={s.id}
                  className="ld-seam-row"
                  onClick={() => onSelect({ kind: 'seam', seamId: s.id })}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <span className="ld-seam-dot" style={{ background: s.color }} />
                    <span style={{ fontWeight: 500 }}>
                      {pA?.name}, edge {eA?.index} to {pB?.name}, edge {eB?.index}
                    </span>
                  </div>
                  <span className="ld-mono ld-muted">
                    {eA ? fmt(computeEdgeLengthMm(eA)) : '-'} / {eB ? fmt(computeEdgeLengthMm(eB)) : '-'}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
