import {
  AlignCenterHorizontal,
  CopyPlus,
  FlipHorizontal2,
  FlipVertical2,
  Layers as LayersIcon,
  RotateCcw,
  Spline,
  Trash2,
} from 'lucide-react';
import {
  FONT_OPTIONS,
  STUDIO_SWATCHES,
  SURFACE_FINISH_PRESETS,
} from '../types/studio';
import type {
  BrushSettings,
  FillStyle,
  GarmentUVSpec,
  Layer,
  MirrorMode,
  PanelId,
  PathLayer,
  StrokeStyle,
  SurfaceFinishPreset,
  SvgLayer,
  TextLayer,
  ToolId,
  ImageLayer,
} from '../types/studio';
import { getPathBounds, transformNodes } from '../editor/bezier';
import { MIRROR_MODE_OPTIONS } from '../editor/mirror';

interface PropertiesPanelProps {
  tool: ToolId;
  brush: BrushSettings;
  editingMask: boolean;
  layer: Layer | null;
  selectedNodeId: string | null;
  uvSpec: GarmentUVSpec;
  mirrorEditMode: MirrorMode;
  onUpdateMirrorEditMode: (mode: MirrorMode) => void;
  onMirrorCloneLayer: (id: string) => void;
  onBakeLayerMirror: (id: string) => void;
  onUpdateBrush: (patch: Partial<BrushSettings>) => void;
  onUpdateLayer: (id: string, patch: Partial<Layer>, recordHistory?: boolean) => void;
  onConvertShapeToPath: (id: string) => void;
  onConvertSvgToPaths: (id: string) => void;
  onClearPaintLayer: (id: string) => void;
  onAlignLayerToPanel: (id: string, panel: PanelId) => void;
  onSelectNode: (nodeId: string | null) => void;
  compact?: boolean;
}

function FillEditor({
  fill,
  onChange,
}: {
  fill: FillStyle;
  onChange: (next: FillStyle, record?: boolean) => void;
}) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div className="segmented" style={{ width: '100%' }}>
        {(['none', 'solid', 'linear', 'radial'] as const).map((t) => (
          <button
            key={t}
            className={`segmented-btn ${fill.type === t ? 'active' : ''}`}
            style={{ flex: 1, textTransform: 'capitalize' }}
            onClick={() => onChange({ ...fill, type: t }, true)}
          >
            {t}
          </button>
        ))}
      </div>

      {fill.type === 'solid' && (
        <>
          <div className="color-row">
            <input
              type="color"
              value={fill.color}
              onChange={(e) => onChange({ ...fill, color: e.target.value }, false)}
            />
            <input
              type="text"
              value={fill.color}
              onChange={(e) => onChange({ ...fill, color: e.target.value }, true)}
            />
          </div>
          <div className="swatch-grid">
            {STUDIO_SWATCHES.map((hex) => (
              <button
                key={hex}
                className="swatch-dot"
                style={{ background: hex }}
                onClick={() => onChange({ ...fill, color: hex }, true)}
                title={hex}
              />
            ))}
          </div>
        </>
      )}

      {(fill.type === 'linear' || fill.type === 'radial') && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div className="prop-grid-2">
            <div className="prop-field">
              <span className="prop-field-label">Start</span>
              <div className="color-row">
                <input
                  type="color"
                  value={fill.stops[0]?.color ?? '#ffffff'}
                  onChange={(e) => {
                    const stops = [...fill.stops];
                    stops[0] = { offset: 0, color: e.target.value };
                    onChange({ ...fill, stops }, false);
                  }}
                />
                <input
                  type="text"
                  value={fill.stops[0]?.color ?? '#ffffff'}
                  onChange={(e) => {
                    const stops = [...fill.stops];
                    stops[0] = { offset: 0, color: e.target.value };
                    onChange({ ...fill, stops }, true);
                  }}
                />
              </div>
            </div>
            <div className="prop-field">
              <span className="prop-field-label">End</span>
              <div className="color-row">
                <input
                  type="color"
                  value={fill.stops[1]?.color ?? '#000000'}
                  onChange={(e) => {
                    const stops = [...fill.stops];
                    stops[1] = { offset: 1, color: e.target.value };
                    onChange({ ...fill, stops }, false);
                  }}
                />
                <input
                  type="text"
                  value={fill.stops[1]?.color ?? '#000000'}
                  onChange={(e) => {
                    const stops = [...fill.stops];
                    stops[1] = { offset: 1, color: e.target.value };
                    onChange({ ...fill, stops }, true);
                  }}
                />
              </div>
            </div>
          </div>
          {fill.type === 'linear' && (
            <div className="prop-field">
              <div className="prop-field-label">
                <span>Angle</span>
                <span className="prop-val">{fill.angle}°</span>
              </div>
              <input
                type="range"
                min={0}
                max={360}
                value={fill.angle}
                onChange={(e) => onChange({ ...fill, angle: Number(e.target.value) }, false)}
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function StrokeEditor({
  stroke,
  onChange,
}: {
  stroke: StrokeStyle;
  onChange: (next: StrokeStyle, record?: boolean) => void;
}) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div className="prop-row">
        <span className="prop-label">Enable Stroke</span>
        <button
          className={`toggle-chip ${stroke.enabled ? 'active' : ''}`}
          onClick={() => onChange({ ...stroke, enabled: !stroke.enabled }, true)}
        >
          {stroke.enabled ? 'ON' : 'OFF'}
        </button>
      </div>
      {stroke.enabled && (
        <>
          <div className="prop-grid-2">
            <div className="color-row">
              <input
                type="color"
                value={stroke.color}
                onChange={(e) => onChange({ ...stroke, color: e.target.value }, false)}
              />
              <input
                type="text"
                value={stroke.color}
                onChange={(e) => onChange({ ...stroke, color: e.target.value }, true)}
              />
            </div>
            <div className="prop-field">
              <div className="prop-field-label">
                <span>Width</span>
                <span className="prop-val">{Math.round(stroke.width)}px</span>
              </div>
              <input
                type="range"
                min={1}
                max={80}
                value={stroke.width}
                onChange={(e) => onChange({ ...stroke, width: Number(e.target.value) }, false)}
              />
            </div>
          </div>
          <div className="prop-grid-2">
            <select
              value={stroke.dash.length ? 'dash' : 'solid'}
              onChange={(e) =>
                onChange(
                  { ...stroke, dash: e.target.value === 'dash' ? [stroke.width * 2, stroke.width * 1.6] : [] },
                  true
                )
              }
            >
              <option value="solid">Solid Line</option>
              <option value="dash">Dashed</option>
            </select>
            <select
              value={stroke.lineCap}
              onChange={(e) => onChange({ ...stroke, lineCap: e.target.value as CanvasLineCap }, true)}
            >
              <option value="round">Round Cap</option>
              <option value="square">Square Cap</option>
              <option value="butt">Butt Cap</option>
            </select>
          </div>
        </>
      )}
    </div>
  );
}

export function PropertiesPanel({
  tool,
  brush,
  editingMask,
  layer,
  selectedNodeId,
  uvSpec,
  mirrorEditMode,
  onUpdateMirrorEditMode,
  onMirrorCloneLayer,
  onBakeLayerMirror,
  onUpdateBrush,
  onUpdateLayer,
  onConvertShapeToPath,
  onConvertSvgToPaths,
  onClearPaintLayer,
  onAlignLayerToPanel,
  onSelectNode,
  compact = false,
}: PropertiesPanelProps) {
  const showBrush = tool === 'brush' || tool === 'eraser';
  const activeBrushMirror = mirrorEditMode !== 'off' ? mirrorEditMode : brush.symmetryX ? 'panel-x' : 'off';

  return (
    <div>
      {/* Brush / Eraser Settings */}
      {showBrush && (
        <div className="inspector-section">
          <div className="section-header">
            <span className="section-title">
              {editingMask ? 'Mask Brush' : tool === 'eraser' ? 'Eraser' : 'Paint Brush'}
            </span>
            <button
              id="btn-symmetry-x"
              className={`toggle-chip ${activeBrushMirror !== 'off' ? 'active' : ''}`}
              onClick={() => {
                const next = activeBrushMirror !== 'off' ? 'off' : 'panel-x';
                onUpdateMirrorEditMode(next);
                onUpdateBrush({ symmetryX: next !== 'off' });
              }}
              title="Toggle mirrored brush strokes (syncs with 2D Mirror Edit mode)"
            >
              <FlipHorizontal2 size={11} />{' '}
              {activeBrushMirror === 'paired'
                ? 'L↔R'
                : activeBrushMirror === 'panel-xy'
                ? 'Quad XY'
                : activeBrushMirror === 'panel-y'
                ? 'Sym Y'
                : activeBrushMirror === 'canvas-x'
                ? 'Canvas X'
                : 'Sym X'}
            </button>
          </div>

          {editingMask ? (
            <div className="prop-row">
              <span className="prop-label">Mask Action</span>
              <div className="segmented">
                <button
                  className={`segmented-btn ${brush.maskPaintValue === 'white' ? 'active' : ''}`}
                  onClick={() => onUpdateBrush({ maskPaintValue: 'white' })}
                >
                  Reveal
                </button>
                <button
                  className={`segmented-btn ${brush.maskPaintValue === 'black' ? 'active' : ''}`}
                  onClick={() => onUpdateBrush({ maskPaintValue: 'black' })}
                >
                  Hide
                </button>
              </div>
            </div>
          ) : (
            tool === 'brush' && (
              <div style={{ marginBottom: 8 }}>
                <div className="color-row">
                  <input
                    type="color"
                    value={brush.color}
                    onChange={(e) => onUpdateBrush({ color: e.target.value })}
                  />
                  <input
                    type="text"
                    value={brush.color}
                    onChange={(e) => onUpdateBrush({ color: e.target.value })}
                  />
                </div>
                <div className="swatch-grid">
                  {STUDIO_SWATCHES.slice(0, 9).map((hex) => (
                    <button
                      key={hex}
                      className="swatch-dot"
                      style={{ background: hex }}
                      onClick={() => onUpdateBrush({ color: hex })}
                    />
                  ))}
                </div>
              </div>
            )
          )}

          <div className="prop-grid-2" style={{ gap: 8 }}>
            <div className="prop-field">
              <div className="prop-field-label">
                <span>Size</span>
                <span className="prop-val">{brush.size}px</span>
              </div>
              <input
                type="range"
                min={4}
                max={240}
                value={brush.size}
                onChange={(e) => onUpdateBrush({ size: Number(e.target.value) })}
              />
            </div>
            <div className="prop-field">
              <div className="prop-field-label">
                <span>Hardness</span>
                <span className="prop-val">{Math.round(brush.hardness * 100)}%</span>
              </div>
              <input
                type="range"
                min={0}
                max={1}
                step={0.02}
                value={brush.hardness}
                onChange={(e) => onUpdateBrush({ hardness: Number(e.target.value) })}
              />
            </div>
            <div className="prop-field">
              <div className="prop-field-label">
                <span>Opacity</span>
                <span className="prop-val">{Math.round(brush.opacity * 100)}%</span>
              </div>
              <input
                type="range"
                min={0.05}
                max={1}
                step={0.02}
                value={brush.opacity}
                onChange={(e) => onUpdateBrush({ opacity: Number(e.target.value) })}
              />
            </div>
            <div className="prop-field">
              <div className="prop-field-label">
                <span>Flow</span>
                <span className="prop-val">{Math.round(brush.flow * 100)}%</span>
              </div>
              <input
                type="range"
                min={0.05}
                max={1}
                step={0.02}
                value={brush.flow}
                onChange={(e) => onUpdateBrush({ flow: Number(e.target.value) })}
              />
            </div>
            {!compact && (
              <>
                <div className="prop-field">
                  <div className="prop-field-label">
                    <span>Spacing</span>
                    <span className="prop-val">{Math.round(brush.spacing * 100)}%</span>
                  </div>
                  <input
                    type="range"
                    min={0.05}
                    max={0.8}
                    step={0.02}
                    value={brush.spacing}
                    onChange={(e) => onUpdateBrush({ spacing: Number(e.target.value) })}
                  />
                </div>
                <div className="prop-field">
                  <div className="prop-field-label">
                    <span>Scatter</span>
                    <span className="prop-val">{Math.round(brush.scatter * 100)}%</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.02}
                    value={brush.scatter}
                    onChange={(e) => onUpdateBrush({ scatter: Number(e.target.value) })}
                  />
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {!layer && (
        <div className="inspector-section" style={{ color: 'var(--text-muted)', fontSize: 11 }}>
          Select a layer to edit its fill, vector nodes, typography, SVG markup, or PBR finish.
        </div>
      )}

      {/* 2D Layer Mirror Edit */}
      {layer && (
        <div className="inspector-section">
          <div className="section-header">
            <span className="section-title" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <FlipHorizontal2 size={11} style={{ color: '#38bdf8' }} /> 2D Mirror Edit
            </span>
            <span className="prop-val" style={{ color: layer.mirror && layer.mirror !== 'off' ? '#7dd3fc' : undefined }}>
              {layer.mirror && layer.mirror !== 'off' ? layer.mirror : 'off'}
            </span>
          </div>
          <div style={{ display: 'flex', gap: 6, marginBottom: 6 }}>
            <select
              id="select-layer-mirror-mode"
              style={{ flex: 1 }}
              value={layer.mirror ?? 'off'}
              onChange={(e) => {
                const m = e.target.value as MirrorMode;
                onUpdateLayer(layer.id, { mirror: m }, true);
              }}
            >
              {MIRROR_MODE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
          <div className="prop-grid-2">
            <button
              id="btn-prop-mirror-clone"
              className="btn btn-sm"
              style={{ height: 24, fontSize: 10 }}
              onClick={() => onMirrorCloneLayer(layer.id)}
              title="Create an independent mirrored copy of this layer"
            >
              <CopyPlus size={11} /> Mirror Clone
            </button>
            <button
              id="btn-prop-bake-mirror"
              className="btn btn-sm"
              style={{ height: 24, fontSize: 10 }}
              disabled={!layer.mirror || layer.mirror === 'off'}
              onClick={() => onBakeLayerMirror(layer.id)}
              title="Convert live mirror into permanent editable layer(s)"
            >
              <LayersIcon size={11} /> Bake Mirror
            </button>
          </div>
        </div>
      )}

      {/* Surface Finish / PBR Material Channel (Substance Painter magic!) */}
      {layer && (
        <div className="inspector-section">
          <div className="section-header">
            <span className="section-title">Surface Finish (PBR)</span>
            <span className="prop-val">{layer.finish.preset}</span>
          </div>
          <select
            id="select-surface-finish"
            style={{ width: '100%', marginBottom: 8 }}
            value={layer.finish.preset}
            onChange={(e) => {
              const preset = e.target.value as SurfaceFinishPreset;
              onUpdateLayer(layer.id, { finish: { ...SURFACE_FINISH_PRESETS[preset] } }, true);
            }}
          >
            <option value="fabric">Sublimated Fabric (Matte)</option>
            <option value="screen-print">Screen Print Ink</option>
            <option value="vinyl-gloss">Glossy Heat-Press Vinyl</option>
            <option value="metallic-foil">Metallic Gold/Chrome Foil</option>
            <option value="embroidery">Raised Puff Embroidery</option>
          </select>

          <div className="prop-grid-3">
            <div className="prop-field">
              <div className="prop-field-label">
                <span>Rough</span>
                <span className="prop-val">{layer.finish.roughness.toFixed(2)}</span>
              </div>
              <input
                type="range"
                min={0.04}
                max={1}
                step={0.02}
                value={layer.finish.roughness}
                onChange={(e) =>
                  onUpdateLayer(
                    layer.id,
                    { finish: { ...layer.finish, roughness: Number(e.target.value) } },
                    false
                  )
                }
              />
            </div>
            <div className="prop-field">
              <div className="prop-field-label">
                <span>Metal</span>
                <span className="prop-val">{layer.finish.metallic.toFixed(2)}</span>
              </div>
              <input
                type="range"
                min={0}
                max={1}
                step={0.02}
                value={layer.finish.metallic}
                onChange={(e) =>
                  onUpdateLayer(
                    layer.id,
                    { finish: { ...layer.finish, metallic: Number(e.target.value) } },
                    false
                  )
                }
              />
            </div>
            <div className="prop-field">
              <div className="prop-field-label">
                <span>Bump</span>
                <span className="prop-val">{layer.finish.bump.toFixed(2)}</span>
              </div>
              <input
                type="range"
                min={0}
                max={1}
                step={0.02}
                value={layer.finish.bump}
                onChange={(e) =>
                  onUpdateLayer(
                    layer.id,
                    { finish: { ...layer.finish, bump: Number(e.target.value) } },
                    false
                  )
                }
              />
            </div>
          </div>
        </div>
      )}

      {/* Transform & Align to Garment Panel */}
      {layer && 'transform' in layer && (
        <div className="inspector-section">
          <div className="section-header">
            <span className="section-title">Transform &amp; Align</span>
            <div style={{ display: 'flex', gap: 3 }}>
              <button
                className="btn-icon"
                style={{ width: 22, height: 20 }}
                onClick={() =>
                  onUpdateLayer(
                    layer.id,
                    { transform: { ...layer.transform, flipX: !layer.transform.flipX } },
                    true
                  )
                }
                title="Flip Horizontal"
              >
                <FlipHorizontal2 size={11} />
              </button>
              <button
                className="btn-icon"
                style={{ width: 22, height: 20 }}
                onClick={() =>
                  onUpdateLayer(
                    layer.id,
                    { transform: { ...layer.transform, flipY: !layer.transform.flipY } },
                    true
                  )
                }
                title="Flip Vertical"
              >
                <FlipVertical2 size={11} />
              </button>
              <button
                className="btn-icon"
                style={{ width: 22, height: 20 }}
                onClick={() =>
                  onUpdateLayer(layer.id, { transform: { ...layer.transform, rotation: 0 } }, true)
                }
                title="Reset Rotation"
              >
                <RotateCcw size={11} />
              </button>
            </div>
          </div>

          <div className="prop-grid-4" style={{ marginBottom: 7 }}>
            {uvSpec.panelOrder
              .filter((pid) => {
                const p = uvSpec.panels[pid];
                return p && p.outline.length > 0 && pid !== 'collar' && pid !== 'cuffs' && pid !== 'waistband' && pid !== 'legCuffs';
              })
              .slice(0, 4)
              .map((pid) => {
                const p = uvSpec.panels[pid]!;
                return (
                  <button
                    key={pid}
                    className="toggle-chip"
                    style={{ justifyContent: 'center', fontSize: 9.5, padding: '0 4px' }}
                    onClick={() => onAlignLayerToPanel(layer.id, pid)}
                    title={`Center layer on ${p.label}`}
                  >
                    <AlignCenterHorizontal size={10} />
                    {p.shortLabel}
                  </button>
                );
              })}
          </div>

          {!compact && (
            <div className="prop-grid-3">
              <div className="prop-field">
                <span className="prop-field-label">X</span>
                <input
                  type="number"
                  value={Math.round(layer.transform.x)}
                  onChange={(e) =>
                    onUpdateLayer(layer.id, { transform: { ...layer.transform, x: Number(e.target.value) } }, true)
                  }
                />
              </div>
              <div className="prop-field">
                <span className="prop-field-label">Y</span>
                <input
                  type="number"
                  value={Math.round(layer.transform.y)}
                  onChange={(e) =>
                    onUpdateLayer(layer.id, { transform: { ...layer.transform, y: Number(e.target.value) } }, true)
                  }
                />
              </div>
              <div className="prop-field">
                <span className="prop-field-label">Rot°</span>
                <input
                  type="number"
                  value={Math.round((layer.transform.rotation * 180) / Math.PI)}
                  onChange={(e) =>
                    onUpdateLayer(
                      layer.id,
                      { transform: { ...layer.transform, rotation: (Number(e.target.value) * Math.PI) / 180 } },
                      true
                    )
                  }
                />
              </div>
              <div className="prop-field">
                <span className="prop-field-label">W</span>
                <input
                  type="number"
                  value={Math.round(layer.transform.width)}
                  onChange={(e) =>
                    onUpdateLayer(
                      layer.id,
                      { transform: { ...layer.transform, width: Math.max(10, Number(e.target.value)) } },
                      true
                    )
                  }
                />
              </div>
              <div className="prop-field">
                <span className="prop-field-label">H</span>
                <input
                  type="number"
                  value={Math.round(layer.transform.height)}
                  onChange={(e) =>
                    onUpdateLayer(
                      layer.id,
                      { transform: { ...layer.transform, height: Math.max(10, Number(e.target.value)) } },
                      true
                    )
                  }
                />
              </div>
            </div>
          )}
        </div>
      )}

      {/* Fill Layer Panel Scope & Color */}
      {layer?.type === 'fill' && (
        <div className="inspector-section">
          <div className="section-header">
            <span className="section-title">Fill Layer</span>
          </div>
          <div className="prop-row">
            <span className="prop-label">Target Panel</span>
            <select
              value={layer.targetPanel}
              onChange={(e) =>
                onUpdateLayer(layer.id, { targetPanel: e.target.value as PanelId | 'all' }, true)
              }
            >
              <option value="all">Full Garment (All)</option>
              {uvSpec.panelOrder.map((pid) => {
                const p = uvSpec.panels[pid];
                if (!p) return null;
                return (
                  <option key={pid} value={pid}>
                    {p.label}
                  </option>
                );
              })}
            </select>
          </div>
          <FillEditor
            fill={layer.fill}
            onChange={(fill, rec) => onUpdateLayer(layer.id, { fill }, rec)}
          />
        </div>
      )}

      {/* Paint Layer Actions */}
      {layer?.type === 'paint' && (
        <div className="inspector-section">
          <div className="section-header">
            <span className="section-title">Paint Layer</span>
          </div>
          <button
            className="btn btn-danger"
            style={{ width: '100%' }}
            onClick={() => onClearPaintLayer(layer.id)}
          >
            <Trash2 size={12} /> Clear Paint Pixels
          </button>
        </div>
      )}

      {/* Vector Shape Controls */}
      {layer?.type === 'shape' && !compact && (
        <>
          <div className="inspector-section">
            <div className="section-header">
              <span className="section-title">Shape Geometry ({layer.shape})</span>
              <button
                id="btn-convert-to-path"
                className="btn btn-sm"
                onClick={() => onConvertShapeToPath(layer.id)}
                title="Convert parametric shape into editable Bézier path nodes"
              >
                <Spline size={11} /> To Path
              </button>
            </div>
            {layer.shape === 'rect' && (
              <div className="prop-field">
                <div className="prop-field-label">
                  <span>Corner Radius</span>
                  <span className="prop-val">{Math.round(layer.cornerRadius)}px</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={240}
                  value={layer.cornerRadius}
                  onChange={(e) => onUpdateLayer(layer.id, { cornerRadius: Number(e.target.value) }, false)}
                />
              </div>
            )}
            {(layer.shape === 'polygon' || layer.shape === 'star') && (
              <div className="prop-grid-2">
                <div className="prop-field">
                  <div className="prop-field-label">
                    <span>Points</span>
                    <span className="prop-val">{layer.sides}</span>
                  </div>
                  <input
                    type="range"
                    min={3}
                    max={14}
                    step={1}
                    value={layer.sides}
                    onChange={(e) => onUpdateLayer(layer.id, { sides: Number(e.target.value) }, false)}
                  />
                </div>
                {layer.shape === 'star' && (
                  <div className="prop-field">
                    <div className="prop-field-label">
                      <span>Inner</span>
                      <span className="prop-val">{Math.round(layer.innerRadiusRatio * 100)}%</span>
                    </div>
                    <input
                      type="range"
                      min={0.15}
                      max={0.85}
                      step={0.02}
                      value={layer.innerRadiusRatio}
                      onChange={(e) =>
                        onUpdateLayer(layer.id, { innerRadiusRatio: Number(e.target.value) }, false)
                      }
                    />
                  </div>
                )}
              </div>
            )}
            {layer.shape === 'chevron' && (
              <div className="prop-field">
                <div className="prop-field-label">
                  <span>Notch Depth</span>
                  <span className="prop-val">{Math.round(layer.chevronDepth * 100)}%</span>
                </div>
                <input
                  type="range"
                  min={0.1}
                  max={0.85}
                  step={0.02}
                  value={layer.chevronDepth}
                  onChange={(e) => onUpdateLayer(layer.id, { chevronDepth: Number(e.target.value) }, false)}
                />
              </div>
            )}
          </div>
          <div className="inspector-section">
            <div className="section-header">
              <span className="section-title">Fill</span>
            </div>
            <FillEditor
              fill={layer.fill}
              onChange={(fill, rec) => onUpdateLayer(layer.id, { fill }, rec)}
            />
          </div>
          <div className="inspector-section">
            <div className="section-header">
              <span className="section-title">Stroke</span>
            </div>
            <StrokeEditor
              stroke={layer.stroke}
              onChange={(stroke, rec) => onUpdateLayer(layer.id, { stroke }, rec)}
            />
          </div>
        </>
      )}

      {/* Vector Path Controls */}
      {layer?.type === 'path' && (
        <>
          <div className="inspector-section">
            <div className="section-header">
              <span className="section-title">Bézier Path ({layer.nodes.length} nodes)</span>
              <button
                className={`toggle-chip ${layer.closed ? 'active' : ''}`}
                onClick={() => onUpdateLayer(layer.id, { closed: !layer.closed }, true)}
              >
                {layer.closed ? 'Closed' : 'Open'}
              </button>
            </div>
            <div className="prop-grid-2" style={{ marginBottom: 6 }}>
              {uvSpec.panelOrder
                .filter((pid) => {
                  const p = uvSpec.panels[pid];
                  return p && p.outline.length > 0;
                })
                .slice(0, 2)
                .map((pid) => {
                  const p = uvSpec.panels[pid]!;
                  return (
                    <button
                      key={pid}
                      className="btn btn-sm"
                      onClick={() => {
                        const b = getPathBounds(layer.nodes, layer.closed);
                        const dx = p.centerX - b.cx;
                        const dy = p.centerY - b.cy;
                        onUpdateLayer(
                          layer.id,
                          { nodes: transformNodes(layer.nodes, (x, y) => ({ x: x + dx, y: y + dy })) },
                          true
                        );
                      }}
                    >
                      Center {p.shortLabel}
                    </button>
                  );
                })}
            </div>
            {selectedNodeId && (
              <div className="prop-grid-3">
                <button
                  className="btn btn-sm"
                  onClick={() => {
                    const next = layer.nodes.map((n) =>
                      n.id === selectedNodeId ? { ...n, inX: n.x, inY: n.y, outX: n.x, outY: n.y, type: 'corner' as const } : n
                    );
                    onUpdateLayer(layer.id, { nodes: next }, true);
                  }}
                >
                  Corner
                </button>
                <button
                  className="btn btn-sm"
                  onClick={() => {
                    const next = layer.nodes.map((n) =>
                      n.id === selectedNodeId ? { ...n, inX: n.x - 45, inY: n.y, outX: n.x + 45, outY: n.y, type: 'smooth' as const } : n
                    );
                    onUpdateLayer(layer.id, { nodes: next }, true);
                  }}
                >
                  Smooth
                </button>
                <button
                  className="btn btn-sm btn-danger"
                  disabled={layer.nodes.length <= 2}
                  onClick={() => {
                    onUpdateLayer(
                      layer.id,
                      { nodes: (layer as PathLayer).nodes.filter((n) => n.id !== selectedNodeId) },
                      true
                    );
                    onSelectNode(null);
                  }}
                >
                  Del Node
                </button>
              </div>
            )}
          </div>
          {!compact && (
            <>
              <div className="inspector-section">
                <div className="section-header">
                  <span className="section-title">Fill</span>
                </div>
                <FillEditor
                  fill={layer.fill}
                  onChange={(fill, rec) => onUpdateLayer(layer.id, { fill }, rec)}
                />
              </div>
              <div className="inspector-section">
                <div className="section-header">
                  <span className="section-title">Stroke</span>
                </div>
                <StrokeEditor
                  stroke={layer.stroke}
                  onChange={(stroke, rec) => onUpdateLayer(layer.id, { stroke }, rec)}
                />
              </div>
            </>
          )}
        </>
      )}

      {/* Text Layer Controls */}
      {layer?.type === 'text' && (
        <>
          <div className="inspector-section">
            <div className="section-header">
              <span className="section-title">Typography</span>
              <button
                className={`toggle-chip ${layer.uppercase ? 'active' : ''}`}
                onClick={() => onUpdateLayer(layer.id, { uppercase: !layer.uppercase }, true)}
              >
                AA
              </button>
            </div>
            <input
              id="input-text-content"
              type="text"
              style={{ width: '100%', marginBottom: 7 }}
              value={layer.text}
              onChange={(e) => onUpdateLayer(layer.id, { text: e.target.value }, false)}
            />
            <div className="prop-grid-2" style={{ marginBottom: 7 }}>
              <select
                value={layer.fontFamily}
                onChange={(e) => onUpdateLayer(layer.id, { fontFamily: e.target.value }, true)}
              >
                {FONT_OPTIONS.map((f) => (
                  <option key={f.value} value={f.value}>
                    {f.label}
                  </option>
                ))}
              </select>
              <select
                value={layer.fontWeight}
                onChange={(e) => onUpdateLayer(layer.id, { fontWeight: Number(e.target.value) }, true)}
              >
                <option value={500}>Medium</option>
                <option value={600}>SemiBold</option>
                <option value={700}>Bold</option>
                <option value={800}>ExtraBold</option>
              </select>
            </div>
            <div className="prop-grid-3">
              <div className="prop-field">
                <div className="prop-field-label">
                  <span>Size</span>
                  <span className="prop-val">{layer.fontSize}</span>
                </div>
                <input
                  type="range"
                  min={24}
                  max={560}
                  value={layer.fontSize}
                  onChange={(e) => onUpdateLayer(layer.id, { fontSize: Number(e.target.value) }, false)}
                />
              </div>
              <div className="prop-field">
                <div className="prop-field-label">
                  <span>Track</span>
                  <span className="prop-val">{layer.letterSpacing}</span>
                </div>
                <input
                  type="range"
                  min={-6}
                  max={48}
                  value={layer.letterSpacing}
                  onChange={(e) => onUpdateLayer(layer.id, { letterSpacing: Number(e.target.value) }, false)}
                />
              </div>
              <div className="prop-field">
                <div className="prop-field-label">
                  <span>Arc</span>
                  <span className="prop-val">{layer.arcCurve}</span>
                </div>
                <input
                  type="range"
                  min={-80}
                  max={80}
                  value={layer.arcCurve}
                  onChange={(e) => onUpdateLayer(layer.id, { arcCurve: Number(e.target.value) }, false)}
                />
              </div>
            </div>
          </div>
          {!compact && (
            <>
              <div className="inspector-section">
                <div className="section-header">
                  <span className="section-title">Text Fill</span>
                </div>
                <FillEditor
                  fill={(layer as TextLayer).fill}
                  onChange={(fill, rec) => onUpdateLayer(layer.id, { fill }, rec)}
                />
              </div>
              <div className="inspector-section">
                <div className="section-header">
                  <span className="section-title">Outline Stroke</span>
                </div>
                <StrokeEditor
                  stroke={(layer as TextLayer).stroke}
                  onChange={(stroke, rec) => onUpdateLayer(layer.id, { stroke }, rec)}
                />
              </div>
            </>
          )}
        </>
      )}

      {/* SVG Vector Controls + Live XML Editor */}
      {layer?.type === 'svg' && (
        <div className="inspector-section">
          <div className="section-header">
            <span className="section-title">SVG Vector Graphic</span>
            <button
              id="btn-svg-to-paths"
              className="btn btn-sm"
              onClick={() => onConvertSvgToPaths(layer.id)}
              title="Convert SVG shapes/paths into editable Bézier path layers"
            >
              <Spline size={11} /> Split Paths
            </button>
          </div>

          <div className="prop-row">
            <span className="prop-label">Tint / Recolor</span>
            <button
              className={`toggle-chip ${layer.tintEnabled ? 'active' : ''}`}
              onClick={() => onUpdateLayer(layer.id, { tintEnabled: !layer.tintEnabled }, true)}
            >
              {layer.tintEnabled ? 'ON' : 'Original'}
            </button>
          </div>

          {layer.tintEnabled && (
            <div className="color-row" style={{ marginBottom: 8 }}>
              <input
                type="color"
                value={layer.tintColor}
                onChange={(e) => onUpdateLayer(layer.id, { tintColor: e.target.value }, false)}
              />
              <input
                type="text"
                value={layer.tintColor}
                onChange={(e) => onUpdateLayer(layer.id, { tintColor: e.target.value }, true)}
              />
            </div>
          )}

          {!compact && (
            <div className="prop-field">
              <span className="prop-field-label">Inline SVG Markup (Live)</span>
              <textarea
                className="code-editor"
                value={(layer as SvgLayer).markup}
                onChange={(e) => onUpdateLayer(layer.id, { markup: e.target.value }, false)}
                spellCheck={false}
              />
            </div>
          )}
        </div>
      )}

      {/* Uploaded Image Info */}
      {layer?.type === 'image' && !compact && (
        <div className="inspector-section">
          <div className="section-header">
            <span className="section-title">Bitmap Image</span>
          </div>
          <div style={{ fontSize: 11, color: 'var(--text-secondary)', fontFamily: 'var(--font-mono)' }}>
            {(layer as ImageLayer).naturalWidth} × {(layer as ImageLayer).naturalHeight} px
          </div>
        </div>
      )}

    </div>
  );
}
