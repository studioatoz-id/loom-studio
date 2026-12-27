import { useEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Brush,
  Combine,
  Copy,
  Eye,
  EyeOff,
  FileCode2,
  FlipHorizontal2,
  Image as ImageIcon,
  Contrast,
  Lock,
  PaintBucket,
  PenTool,
  Plus,
  Scissors,
  Shapes,
  Trash2,
  Type,
  Unlock,
} from 'lucide-react';
import { BLEND_MODE_OPTIONS } from '../types/studio';
import type { BlendMode, GarmentSlot, GarmentUVSpec, Layer, MirrorMode } from '../types/studio';
import { renderLayerThumbnail } from '../editor/compositor';
import type { RasterBufferStore } from '../editor/brush';

interface LayersPanelProps {
  layers: Layer[];
  selectedLayerId: string | null;
  editingMask: boolean;
  store: RasterBufferStore;
  uvSpec: GarmentUVSpec;
  textureVersion: number;
  activeSlot: GarmentSlot;
  hasBottom: boolean;
  mirrorEditMode: MirrorMode;
  onSwitchSlot: (slot: GarmentSlot) => void;
  onSelectLayer: (id: string, editMask?: boolean) => void;
  onUpdateLayer: (id: string, patch: Partial<Layer>, recordHistory?: boolean) => void;
  onAddPaintLayer: () => void;
  onAddFillLayer: () => void;
  onToggleMask: (id: string) => void;
  onInvertMask: (id: string) => void;
  onDeleteMask: (id: string) => void;
  onToggleLayerMirror: (id: string) => void;
  onMirrorCloneLayer: (id: string) => void;
  onDuplicateLayer: (id: string) => void;
  onDeleteLayer: (id: string) => void;
  onMergeDown: (id: string) => void;
  onReorderLayer: (fromIndex: number, toIndex: number) => void;
}

function LayerThumb({
  layer,
  store,
  uvSpec,
  version,
}: {
  layer: Layer;
  store: RasterBufferStore;
  uvSpec: GarmentUVSpec;
  version: number;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (!ref.current) return;
    renderLayerThumbnail(ref.current, layer, store, uvSpec);
  }, [layer, store, uvSpec, version]);
  return <canvas ref={ref} width={48} height={48} style={{ width: '100%', height: '100%' }} />;
}

function MaskThumb({
  bufferKey,
  inverted,
  store,
  version,
  active,
  onClick,
}: {
  bufferKey: string;
  inverted: boolean;
  store: RasterBufferStore;
  version: number;
  active: boolean;
  onClick: (e: React.MouseEvent) => void;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = inverted ? '#f0f0f0' : '#141416';
    ctx.fillRect(0, 0, c.width, c.height);
    const buf = store.get(bufferKey);
    if (buf) {
      if (inverted) {
        ctx.globalCompositeOperation = 'destination-out';
        ctx.drawImage(buf, 0, 0, c.width, c.height);
        ctx.globalCompositeOperation = 'source-over';
      } else {
        ctx.drawImage(buf, 0, 0, c.width, c.height);
      }
    }
  }, [bufferKey, inverted, store, version]);

  return (
    <div
      className={`layer-mask-thumb ${inverted ? 'inverted' : ''} ${active ? 'active-target' : ''}`}
      onClick={onClick}
      title={active ? 'Editing Layer Mask (click content thumbnail to switch back)' : 'Click to paint on Layer Mask'}
    >
      <canvas ref={ref} width={32} height={32} style={{ width: '100%', height: '100%', borderRadius: 2 }} />
    </div>
  );
}

function layerTypeIcon(type: Layer['type']) {
  switch (type) {
    case 'fill': return <PaintBucket size={10} />;
    case 'paint': return <Brush size={10} />;
    case 'path': return <PenTool size={10} />;
    case 'shape': return <Shapes size={10} />;
    case 'text': return <Type size={10} />;
    case 'svg': return <FileCode2 size={10} />;
    case 'image': return <ImageIcon size={10} />;
  }
}

export function LayersPanel({
  layers,
  selectedLayerId,
  editingMask,
  store,
  uvSpec,
  textureVersion,
  activeSlot,
  hasBottom,
  mirrorEditMode,
  onSwitchSlot,
  onSelectLayer,
  onUpdateLayer,
  onAddPaintLayer,
  onAddFillLayer,
  onToggleMask,
  onInvertMask,
  onDeleteMask,
  onToggleLayerMirror,
  onMirrorCloneLayer,
  onDuplicateLayer,
  onDeleteLayer,
  onMergeDown,
  onReorderLayer,
}: LayersPanelProps) {
  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const [overIdx, setOverIdx] = useState<number | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  void mirrorEditMode;

  const selectedLayer = layers.find((l) => l.id === selectedLayerId) || null;
  const selectedArrayIndex = selectedLayer ? layers.findIndex((l) => l.id === selectedLayer.id) : -1;

  // Display top-most layer first (Photoshop / Substance order!)
  const reversed = layers.map((layer, realIdx) => ({ layer, realIdx })).reverse();

  const finishPill = (layer: Layer) => {
    const p = layer.finish.preset;
    if (p === 'metallic-foil') return <span className="finish-pill foil">Foil</span>;
    if (p === 'vinyl-gloss') return <span className="finish-pill vinyl">Vinyl</span>;
    if (p === 'embroidery') return <span className="finish-pill">Puff</span>;
    if (p === 'screen-print') return <span className="finish-pill">Print</span>;
    return null;
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}>
      {/* Garment Slot Switcher */}
      <div style={{ padding: '6px 8px 0', display: 'flex', alignItems: 'center', gap: 6 }}>
        <div className="segmented" style={{ width: '100%' }}>
          <button
            id="layers-slot-top"
            className={`segmented-btn ${activeSlot === 'top' ? 'active' : ''}`}
            style={{ flex: 1 }}
            onClick={() => onSwitchSlot('top')}
          >
            Top
          </button>
          <button
            id="layers-slot-bottom"
            className={`segmented-btn ${activeSlot === 'bottom' ? 'active' : ''}`}
            style={{ flex: 1 }}
            disabled={!hasBottom}
            title={hasBottom ? 'Edit lower-body garment layers' : 'Select a pants style in Scene first'}
            onClick={() => onSwitchSlot('bottom')}
          >
            Pants
          </button>
        </div>
      </div>

      {/* Blend Mode & Opacity Controls */}
      <div className="layers-controls">
        <div className="layer-blend-row">
          <select
            id="select-layer-blend"
            value={selectedLayer?.blendMode ?? 'normal'}
            disabled={!selectedLayer}
            onChange={(e) =>
              selectedLayer && onUpdateLayer(selectedLayer.id, { blendMode: e.target.value as BlendMode }, true)
            }
            aria-label="Layer blend mode"
          >
            {BLEND_MODE_OPTIONS.map((b) => (
              <option key={b.value} value={b.value}>
                {b.label}
              </option>
            ))}
          </select>
          <span className="prop-label" style={{ fontSize: 10 }}>
            Opacity
          </span>
          <span className="prop-val" style={{ textAlign: 'right' }}>
            {selectedLayer ? `${Math.round(selectedLayer.opacity * 100)}%` : '—'}
          </span>
        </div>

        <input
          type="range"
          min={0}
          max={1}
          step={0.01}
          disabled={!selectedLayer}
          value={selectedLayer?.opacity ?? 1}
          onChange={(e) =>
            selectedLayer && onUpdateLayer(selectedLayer.id, { opacity: parseFloat(e.target.value) }, false)
          }
          aria-label="Layer opacity"
        />
      </div>

      {/* Action Toolbar */}
      <div className="layer-toolbar">
        <div style={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <button
            id="btn-add-paint-layer"
            className="btn-icon"
            style={{ width: 26, height: 24 }}
            onClick={onAddPaintLayer}
            title="New Paint Layer (Raster Brush)"
          >
            <Plus size={13} />
          </button>
          <button
            id="btn-add-fill-layer"
            className="btn-icon"
            style={{ width: 26, height: 24 }}
            onClick={onAddFillLayer}
            title="New Fill Layer"
          >
            <PaintBucket size={12} />
          </button>
          <button
            id="btn-toggle-mask"
            className={`btn-icon ${selectedLayer?.mask ? 'active' : ''}`}
            style={{ width: 26, height: 24 }}
            disabled={!selectedLayer}
            onClick={() => selectedLayer && onToggleMask(selectedLayer.id)}
            title="Add / Toggle non-destructive Layer Mask"
          >
            <Contrast size={13} />
          </button>
          <button
            id="btn-toggle-clip"
            className={`btn-icon ${selectedLayer?.clipToBelow ? 'active' : ''}`}
            style={{ width: 26, height: 24 }}
            disabled={!selectedLayer || selectedArrayIndex <= 0}
            onClick={() =>
              selectedLayer &&
              onUpdateLayer(selectedLayer.id, { clipToBelow: !selectedLayer.clipToBelow }, true)
            }
            title="Clip layer to silhouette below"
          >
            <Scissors size={12} />
          </button>
          <button
            id="btn-layer-mirror"
            className={`btn-icon ${selectedLayer?.mirror && selectedLayer.mirror !== 'off' ? 'active' : ''}`}
            style={{
              width: 26,
              height: 24,
              color: selectedLayer?.mirror && selectedLayer.mirror !== 'off' ? '#7dd3fc' : undefined,
            }}
            disabled={!selectedLayer}
            onClick={() => selectedLayer && onToggleLayerMirror(selectedLayer.id)}
            title="Toggle live 2D Mirror on selected layer"
          >
            <FlipHorizontal2 size={12} />
          </button>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <button
            className="btn-icon"
            style={{ width: 22, height: 24 }}
            disabled={!selectedLayer || selectedArrayIndex >= layers.length - 1}
            onClick={() => onReorderLayer(selectedArrayIndex, selectedArrayIndex + 1)}
            title="Move Layer Up"
          >
            <ArrowUp size={12} />
          </button>
          <button
            className="btn-icon"
            style={{ width: 22, height: 24 }}
            disabled={!selectedLayer || selectedArrayIndex <= 0}
            onClick={() => onReorderLayer(selectedArrayIndex, selectedArrayIndex - 1)}
            title="Move Layer Down"
          >
            <ArrowDown size={12} />
          </button>
          <button
            id="btn-layer-mirror-clone"
            className="btn-icon"
            style={{ width: 22, height: 24 }}
            disabled={!selectedLayer}
            onClick={() => selectedLayer && onMirrorCloneLayer(selectedLayer.id)}
            title="Create mirrored clone layer"
          >
            <FlipHorizontal2 size={11} />
          </button>
          <button
            id="btn-dup-layer"
            className="btn-icon"
            style={{ width: 24, height: 24 }}
            disabled={!selectedLayer}
            onClick={() => selectedLayer && onDuplicateLayer(selectedLayer.id)}
            title="Duplicate Layer"
          >
            <Copy size={12} />
          </button>
          <button
            className="btn-icon"
            style={{ width: 24, height: 24 }}
            disabled={!selectedLayer || selectedArrayIndex <= 0}
            onClick={() => selectedLayer && onMergeDown(selectedLayer.id)}
            title="Merge Down"
          >
            <Combine size={12} />
          </button>
          <button
            id="btn-del-layer"
            className="btn-icon btn-danger"
            style={{ width: 24, height: 24 }}
            disabled={!selectedLayer || layers.length <= 1}
            onClick={() => selectedLayer && onDeleteLayer(selectedLayer.id)}
            title="Delete Layer"
          >
            <Trash2 size={12} />
          </button>
        </div>
      </div>

      {/* Layer Stack */}
      <div className="layer-list" role="list" aria-label="Layer stack">
        {reversed.map(({ layer, realIdx }) => {
          const isSelected = layer.id === selectedLayerId;
          const isDragOver = overIdx === realIdx && dragIdx !== realIdx;

          return (
            <div
              key={layer.id}
              role="listitem"
              className={`layer-item ${isSelected ? 'selected' : ''} ${layer.clipToBelow ? 'clipped' : ''} ${
                isDragOver ? (dragIdx !== null && dragIdx < realIdx ? 'drag-over-top' : 'drag-over-bottom') : ''
              }`}
              draggable={renamingId !== layer.id}
              onDragStart={() => setDragIdx(realIdx)}
              onDragOver={(e) => {
                e.preventDefault();
                setOverIdx(realIdx);
              }}
              onDragLeave={() => setOverIdx(null)}
              onDrop={(e) => {
                e.preventDefault();
                if (dragIdx !== null && dragIdx !== realIdx) {
                  onReorderLayer(dragIdx, realIdx);
                }
                setDragIdx(null);
                setOverIdx(null);
              }}
              onDragEnd={() => {
                setDragIdx(null);
                setOverIdx(null);
              }}
              onClick={() => onSelectLayer(layer.id, false)}
            >
              <button
                className={`layer-eye ${layer.visible ? '' : 'hidden'}`}
                onClick={(e) => {
                  e.stopPropagation();
                  onUpdateLayer(layer.id, { visible: !layer.visible }, true);
                }}
                title={layer.visible ? 'Hide layer' : 'Show layer'}
              >
                {layer.visible ? <Eye size={13} /> : <EyeOff size={13} />}
              </button>

              <div
                className={`layer-thumb ${isSelected && !editingMask ? 'active-target' : ''}`}
                onClick={(e) => {
                  e.stopPropagation();
                  onSelectLayer(layer.id, false);
                }}
              >
                <LayerThumb layer={layer} store={store} uvSpec={uvSpec} version={textureVersion} />
              </div>

              <div className="layer-info">
                {renamingId === layer.id ? (
                  <input
                    type="text"
                    autoFocus
                    defaultValue={layer.name}
                    onClick={(e) => e.stopPropagation()}
                    onBlur={(e) => {
                      const val = e.target.value.trim();
                      if (val) onUpdateLayer(layer.id, { name: val }, true);
                      setRenamingId(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                      if (e.key === 'Escape') setRenamingId(null);
                    }}
                    style={{ padding: '1px 4px', fontSize: 11 }}
                  />
                ) : (
                  <div
                    className="layer-name"
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      setRenamingId(layer.id);
                    }}
                    title="Double-click to rename"
                  >
                    {layer.name}
                  </div>
                )}
                <div className="layer-meta">
                  {layerTypeIcon(layer.type)}
                  <span>{layer.type}</span>
                  {layer.blendMode !== 'normal' && <span>· {layer.blendMode}</span>}
                  {finishPill(layer)}
                  {layer.mirror && layer.mirror !== 'off' && (
                    <span className="finish-pill mirror">Mirror</span>
                  )}
                </div>
              </div>

              <div className="layer-badges">
                {layer.mask && (
                  <MaskThumb
                    bufferKey={layer.mask.bufferKey}
                    inverted={layer.mask.inverted}
                    store={store}
                    version={textureVersion}
                    active={isSelected && editingMask}
                    onClick={(e) => {
                      e.stopPropagation();
                      onSelectLayer(layer.id, true);
                    }}
                  />
                )}
                <button
                  className="layer-eye"
                  style={{ width: 18 }}
                  onClick={(e) => {
                    e.stopPropagation();
                    onUpdateLayer(layer.id, { locked: !layer.locked }, true);
                  }}
                  title={layer.locked ? 'Unlock layer' : 'Lock layer'}
                >
                  {layer.locked ? <Lock size={11} /> : <Unlock size={11} style={{ opacity: 0.25 }} />}
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {/* Mask quick bar when selected layer has a mask */}
      {selectedLayer?.mask && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '6px 10px',
            borderTop: '1px solid var(--border-subtle)',
            background: 'var(--bg-panel-elevated)',
            gap: 6,
          }}
        >
          <span className="prop-label" style={{ fontSize: 10 }}>
            Layer Mask
          </span>
          <div style={{ display: 'flex', gap: 4 }}>
            <button
              className={`toggle-chip ${editingMask ? 'active' : ''}`}
              onClick={() => onSelectLayer(selectedLayer.id, !editingMask)}
            >
              {editingMask ? 'Painting Mask' : 'Edit Mask'}
            </button>
            <button
              className="toggle-chip"
              onClick={() => onInvertMask(selectedLayer.id)}
              title="Invert mask reveal/hide"
            >
              Invert
            </button>
            <button
              className="toggle-chip"
              onClick={() => onDeleteMask(selectedLayer.id)}
              title="Remove mask"
            >
              Drop
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
