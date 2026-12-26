import { useState } from 'react';
import {
  ArrowLeftRight,
  Brush,
  ChevronDown,
  Circle,
  Eraser,
  Hand,
  Hexagon,
  ImagePlus,
  Minus,
  MousePointer2,
  PaintBucket,
  PenTool,
  Pipette,
  Shapes,
  Sparkles,
  SplinePointer,
  Square,
  Star,
  Type,
} from 'lucide-react';
import type { ToolId } from '../types/studio';

interface ToolRailProps {
  activeTool: ToolId;
  fgColor: string;
  bgColor: string;
  onSelectTool: (tool: ToolId) => void;
  onChangeFg: (hex: string) => void;
  onChangeBg: (hex: string) => void;
  onSwapColors: () => void;
  onOpenSvgLibrary: () => void;
  onTriggerUpload: () => void;
  mobileHidden?: boolean;
}

const SHAPE_OPTIONS: Array<{ id: ToolId; label: string; icon: React.ReactNode }> = [
  { id: 'rect', label: 'Rectangle (U)', icon: <Square size={14} /> },
  { id: 'ellipse', label: 'Ellipse', icon: <Circle size={14} /> },
  { id: 'polygon', label: 'Polygon', icon: <Hexagon size={14} /> },
  { id: 'star', label: 'Star', icon: <Star size={14} /> },
  { id: 'chevron', label: 'Chevron Band', icon: <ChevronDown size={14} /> },
  { id: 'line', label: 'Line', icon: <Minus size={14} /> },
];

export function ToolRail({
  activeTool,
  fgColor,
  bgColor,
  onSelectTool,
  onChangeFg,
  onChangeBg,
  onSwapColors,
  onOpenSvgLibrary,
  onTriggerUpload,
  mobileHidden = false,
}: ToolRailProps) {
  const [shapeMenuOpen, setShapeMenuOpen] = useState(false);
  const [menuTop, setMenuTop] = useState(220);

  const isShapeActive = SHAPE_OPTIONS.some((s) => s.id === activeTool);

  const currentShapeIcon =
    SHAPE_OPTIONS.find((s) => s.id === activeTool)?.icon || <Shapes size={16} />;

  return (
    <aside className={`toolrail ${mobileHidden ? 'mobile-hidden' : ''}`} aria-label="Editing tools">
      <button
        id="tool-select"
        className={`tool-btn ${activeTool === 'select' ? 'active' : ''}`}
        onClick={() => onSelectTool('select')}
        title="Select / Transform (V)"
      >
        <MousePointer2 size={16} />
      </button>
      <button
        id="tool-node"
        className={`tool-btn ${activeTool === 'node' ? 'active' : ''}`}
        onClick={() => onSelectTool('node')}
        title="Node / Direct Select (A) — Edit Bézier anchors & handles"
      >
        <SplinePointer size={16} />
      </button>
      <button
        id="tool-pen"
        className={`tool-btn ${activeTool === 'pen' ? 'active' : ''}`}
        onClick={() => onSelectTool('pen')}
        title="Pen / Bézier Path Tool (P)"
      >
        <PenTool size={16} />
      </button>

      <div className="tool-sep" />

      <button
        id="tool-brush"
        className={`tool-btn ${activeTool === 'brush' ? 'active' : ''}`}
        onClick={() => onSelectTool('brush')}
        title="Paint Brush (B)"
      >
        <Brush size={16} />
      </button>
      <button
        id="tool-eraser"
        className={`tool-btn ${activeTool === 'eraser' ? 'active' : ''}`}
        onClick={() => onSelectTool('eraser')}
        title="Eraser (E)"
      >
        <Eraser size={16} />
      </button>
      <button
        id="tool-fill"
        className={`tool-btn ${activeTool === 'fill' ? 'active' : ''}`}
        onClick={() => onSelectTool('fill')}
        title="Panel Fill / Bucket (G)"
      >
        <PaintBucket size={16} />
      </button>

      <div className="tool-sep" />

      <button
        id="tool-shapes"
        className={`tool-btn ${isShapeActive ? 'active' : ''}`}
        onClick={(e) => {
          const rect = (e.currentTarget as HTMLButtonElement).getBoundingClientRect();
          setMenuTop(rect.top);
          if (isShapeActive) {
            setShapeMenuOpen((o) => !o);
          } else {
            onSelectTool('rect');
            setShapeMenuOpen(true);
          }
        }}
        title="Vector Shapes (U)"
      >
        {currentShapeIcon}
        <span className="tool-corner-dot" />
      </button>

      {shapeMenuOpen && (
        <div
          className="tool-flyout"
          style={{ top: menuTop }}
          onMouseLeave={() => setShapeMenuOpen(false)}
        >
          {SHAPE_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              id={`tool-shape-${opt.id}`}
              className={`tool-flyout-item ${activeTool === opt.id ? 'active' : ''}`}
              onClick={() => {
                onSelectTool(opt.id);
                setShapeMenuOpen(false);
              }}
            >
              {opt.icon}
              <span>{opt.label}</span>
            </button>
          ))}
        </div>
      )}

      <button
        id="tool-text"
        className={`tool-btn ${activeTool === 'text' ? 'active' : ''}`}
        onClick={() => onSelectTool('text')}
        title="Typography / Text Tool (T)"
      >
        <Type size={16} />
      </button>
      <button
        id="tool-svg-library"
        className="tool-btn"
        onClick={onOpenSvgLibrary}
        title="SVG Vector Library (Crests, Sashes, Icons)"
      >
        <Sparkles size={16} />
      </button>
      <button
        id="tool-upload-asset"
        className="tool-btn"
        onClick={onTriggerUpload}
        title="Import SVG / PNG / JPG file"
      >
        <ImagePlus size={16} />
      </button>

      <div className="tool-sep" />

      <button
        id="tool-eyedropper"
        className={`tool-btn ${activeTool === 'eyedropper' ? 'active' : ''}`}
        onClick={() => onSelectTool('eyedropper')}
        title="Eyedropper Color Picker (I)"
      >
        <Pipette size={16} />
      </button>
      <button
        id="tool-hand"
        className={`tool-btn ${activeTool === 'hand' ? 'active' : ''}`}
        onClick={() => onSelectTool('hand')}
        title="Pan Canvas (H or Space+Drag)"
      >
        <Hand size={16} />
      </button>

      <div className="tool-sep" />

      <div className="swatch-stack" title="Foreground / Background Color">
        <label className="swatch-fg" style={{ background: fgColor }}>
          <input
            type="color"
            value={fgColor}
            onChange={(e) => onChangeFg(e.target.value)}
            aria-label="Foreground color"
          />
        </label>
        <label className="swatch-bg" style={{ background: bgColor }}>
          <input
            type="color"
            value={bgColor}
            onChange={(e) => onChangeBg(e.target.value)}
            aria-label="Background color"
          />
        </label>
      </div>
      <button
        className="btn-icon"
        style={{ width: 24, height: 18, marginTop: 2 }}
        onClick={onSwapColors}
        title="Swap colors (X)"
      >
        <ArrowLeftRight size={10} />
      </button>
    </aside>
  );
}
