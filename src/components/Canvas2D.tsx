import { useCallback, useEffect, useRef, useState } from 'react';
import { Eye, FlipHorizontal2, Grid, Layers, Maximize2, Move, Upload } from 'lucide-react';
import { CANVAS_SIZE } from '../types/studio';
import type {
  BezierNode,
  BrushSettings,
  GarmentSlot,
  GarmentUVSpec,
  Layer,
  PathLayer,
  SceneSettings,
  ShapeKind,
  ShapeLayer,
  SvgLayer,
  TextLayer,
  ToolId,
  ImageLayer,
  MirrorMode,
} from '../types/studio';
import {
  findClosestSegmentPoint,
  getPathBounds,
  insertNodeOnSegment,
  shapeToBezierNodes,
  traceBezierPath,
  transformNodes,
} from '../editor/bezier';
import { findPanelAt, GARMENT_METRICS } from '../data/uvSpecs';
import { BOTTOM_METRICS } from '../data/bottomSpecs';
import { drawLayerContent, getChannelCanvas } from '../editor/compositor';
import type { CompositeTargets, } from '../editor/compositor';
import type { RasterBufferStore } from '../editor/brush';
import {
  MIRROR_MODE_OPTIONS,
  getLayerReferencePoint,
  getMirrorGuideLines,
  mirrorPoints,
  resolveMirrorTransforms,
} from '../editor/mirror';
import { createDefaultFill, createDefaultStroke, createId, SURFACE_FINISH_PRESETS } from '../types/studio';

interface Canvas2DProps {
  layers: Layer[];
  selectedLayerId: string | null;
  editingMask: boolean;
  tool: ToolId;
  brush: BrushSettings;
  foregroundColor: string;
  scene: SceneSettings;
  uvSpec: GarmentUVSpec;
  store: RasterBufferStore;
  textureTargets: CompositeTargets;
  textureVersion: number;
  selectedNodeId: string | null;
  activeSlot: GarmentSlot;
  hasBottom: boolean;
  onSwitchSlot: (slot: GarmentSlot) => void;
  onSelectLayer: (id: string | null) => void;
  onSelectNode: (id: string | null) => void;
  onUpdateLayer: (id: string, patch: Partial<Layer>, recordHistory?: boolean) => void;
  onCreateLayer: (layer: Layer, autoSelect?: boolean) => void;
  onBrushStroke: (
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    phase: 'start' | 'move' | 'end'
  ) => void;
  onSampleColor: (hex: string) => void;
  onUpdateScene: (patch: Partial<SceneSettings>) => void;
  onDropFiles: (files: FileList, worldX: number, worldY: number) => void;
  onCursorMove?: (x: number, y: number, panelLabel: string | null) => void;
  onBeginHistoryBatch: () => void;
  isMobile?: boolean;
  is3DPaused?: boolean;
}

type DragState =
  | { kind: 'pan'; startSX: number; startSY: number; origX: number; origY: number }
  | { kind: 'brush'; lastX: number; lastY: number }
  | {
      kind: 'move-layer';
      layerId: string;
      startX: number;
      startY: number;
      origX: number;
      origY: number;
      origNodes?: BezierNode[];
    }
  | {
      kind: 'resize-layer';
      layerId: string;
      handle: string;
      origLayer: Layer;
      startX: number;
      startY: number;
    }
  | {
      kind: 'rotate-layer';
      layerId: string;
      cx: number;
      cy: number;
      origRot: number;
      startAng: number;
    }
  | {
      kind: 'draw-shape';
      layerId: string;
      startX: number;
      startY: number;
      shape: ShapeKind;
    }
  | {
      kind: 'move-node';
      layerId: string;
      nodeId: string;
      origNodes: BezierNode[];
      startX: number;
      startY: number;
    }
  | {
      kind: 'move-handle';
      layerId: string;
      nodeId: string;
      handle: 'in' | 'out';
      origNodes: BezierNode[];
    }
  | {
      kind: 'pen-drag';
      nodeIndex: number;
    };

const SHAPE_TOOLS: ToolId[] = ['rect', 'ellipse', 'polygon', 'star', 'line', 'chevron'];

function rgbToHex(r: number, g: number, b: number): string {
  return (
    '#' +
    [r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('')
  );
}

/** Returns world bounding box (cx, cy, w, h, rotation) for any transformable layer. */
function getLayerBox(layer: Layer): { cx: number; cy: number; w: number; h: number; rotation: number } | null {
  if (layer.type === 'shape' || layer.type === 'text' || layer.type === 'svg' || layer.type === 'image') {
    const t = layer.transform;
    return { cx: t.x, cy: t.y, w: t.width, h: t.height, rotation: t.rotation };
  }
  if (layer.type === 'path' && layer.nodes.length > 0) {
    const b = getPathBounds(layer.nodes, layer.closed);
    return { cx: b.cx, cy: b.cy, w: b.w, h: b.h, rotation: 0 };
  }
  return null;
}

/** Tests if canonical world point (px, py) hits a layer's bounding box. */
function hitTestLayer(layer: Layer, px: number, py: number): boolean {
  if (!layer.visible || layer.locked || layer.type === 'fill' || layer.type === 'paint') return false;
  const box = getLayerBox(layer);
  if (!box) return false;
  const dx = px - box.cx;
  const dy = py - box.cy;
  const cos = Math.cos(-box.rotation);
  const sin = Math.sin(-box.rotation);
  const lx = dx * cos - dy * sin;
  const ly = dx * sin + dy * cos;
  const pad = layer.type === 'path' ? 28 : 16;
  return Math.abs(lx) <= box.w / 2 + pad && Math.abs(ly) <= box.h / 2 + pad;
}

export function Canvas2D({
  layers,
  selectedLayerId,
  editingMask,
  tool,
  brush,
  foregroundColor,
  scene,
  uvSpec,
  store,
  textureTargets,
  textureVersion,
  selectedNodeId,
  activeSlot,
  hasBottom,
  onSwitchSlot,
  onSelectLayer,
  onSelectNode,
  onUpdateLayer,
  onCreateLayer,
  onBrushStroke,
  onSampleColor,
  onUpdateScene,
  onDropFiles,
  onCursorMove,
  onBeginHistoryBatch,
  isMobile = false,
  is3DPaused = false,
}: Canvas2DProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const maskOverlayRef = useRef<HTMLCanvasElement | null>(null);
  const [view, setView] = useState({ panX: 0, panY: 0, zoom: 0.34 });
  const [spaceDown, setSpaceDown] = useState(false);
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const [cursorWorld, setCursorWorld] = useState<{ x: number; y: number } | null>(null);
  const [penDraft, setPenDraft] = useState<{ nodes: BezierNode[]; previewX: number; previewY: number } | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const viewRef = useRef(view);
  viewRef.current = view;

  // Fit 2048x2048 UV square neatly in viewport
  const zoomToFit = useCallback(() => {
    const el = containerRef.current;
    if (!el) return;
    const w = el.clientWidth;
    const h = el.clientHeight;
    if (w < 20 || h < 20) return;
    const pad = 44;
    const z = Math.min((w - pad) / CANVAS_SIZE, (h - pad) / CANVAS_SIZE);
    setView({
      zoom: Math.max(0.1, Math.min(2.0, z)),
      panX: (w - CANVAS_SIZE * z) / 2,
      panY: (h - CANVAS_SIZE * z) / 2,
    });
  }, []);

  useEffect(() => {
    zoomToFit();
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      // Only auto-fit when container resizes dramatically from hidden
      if (viewRef.current.panX === 0 && viewRef.current.panY === 0) zoomToFit();
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [zoomToFit]);

  // Keyboard shortcuts for Space pan, Enter finish pen path, Escape cancel
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) return;

      if (e.code === 'Space' && !e.repeat) {
        setSpaceDown(true);
      }
      if (e.key === 'Enter' && penDraft && penDraft.nodes.length >= 2) {
        e.preventDefault();
        commitPenDraft(false);
      }
      if (e.key === 'Escape' && penDraft) {
        e.preventDefault();
        setPenDraft(null);
      }
      if ((e.key === 'Delete' || e.key === 'Backspace') && tool === 'node' && selectedLayerId && selectedNodeId) {
        const layer = layers.find((l) => l.id === selectedLayerId);
        if (layer && layer.type === 'path' && layer.nodes.length > 2) {
          e.preventDefault();
          onUpdateLayer(
            layer.id,
            { nodes: layer.nodes.filter((n) => n.id !== selectedNodeId) },
            true
          );
          onSelectNode(null);
        }
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') setSpaceDown(false);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [penDraft, tool, selectedLayerId, selectedNodeId, layers]);

  const commitPenDraft = (closed: boolean) => {
    if (!penDraft || penDraft.nodes.length < 2) {
      setPenDraft(null);
      return;
    }
    const newPath: PathLayer = {
      id: createId('path'),
      name: `Vector Path ${layers.filter((l) => l.type === 'path').length + 1}`,
      type: 'path',
      visible: true,
      locked: false,
      opacity: 1,
      blendMode: 'normal',
      clipToBelow: false,
      finish: { ...SURFACE_FINISH_PRESETS['screen-print'] },
      mask: null,
      mirror: scene.mirrorEditMode !== 'off' ? scene.mirrorEditMode : undefined,
      nodes: penDraft.nodes,
      closed,
      fill: closed ? createDefaultFill(foregroundColor) : { ...createDefaultFill(foregroundColor), type: 'none' },
      stroke: createDefaultStroke(true, closed ? '#ffffff' : foregroundColor, closed ? 6 : 12),
    };
    onCreateLayer(newPath, true);
    setPenDraft(null);
  };

  const screenToWorld = (clientX: number, clientY: number) => {
    const rect = canvasRef.current!.getBoundingClientRect();
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;
    const v = viewRef.current;
    return {
      sx,
      sy,
      x: (sx - v.panX) / v.zoom,
      y: (sy - v.panY) / v.zoom,
    };
  };

  // Main razor-sharp vector + overlay render loop
  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;
    const w = Math.max(10, container.clientWidth);
    const h = Math.max(10, container.clientHeight);
    const dpr = Math.min(window.devicePixelRatio || 1, isMobile ? 1.5 : 2);
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }

    const ctx = canvas.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    // Subtle workspace background
    ctx.fillStyle = '#141417';
    ctx.fillRect(0, 0, w, h);

    const { panX, panY, zoom } = view;

    // Draw artboard drop shadow & checkerboard
    ctx.save();
    ctx.translate(panX, panY);
    ctx.scale(zoom, zoom);

    if (!isMobile) {
      ctx.shadowColor = 'rgba(0,0,0,0.55)';
      ctx.shadowBlur = 24 / zoom;
    }
    ctx.fillStyle = scene.baseColor;
    ctx.fillRect(0, 0, CANVAS_SIZE, CANVAS_SIZE);
    if (!isMobile) ctx.shadowColor = 'transparent';

    // Clip to UV square for layers
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, CANVAS_SIZE, CANVAS_SIZE);
    ctx.clip();

    if (scene.channelView !== 'material' && scene.channelView !== 'color') {
      // Show Substance PBR channel preview directly inside 2D UV editor!
      const chCanvas = getChannelCanvas(textureTargets, scene.channelView);
      ctx.drawImage(chCanvas, 0, 0, CANVAS_SIZE, CANVAS_SIZE);
    } else {
      // Render crisp vector-sharp layer stack at native zoom!
      // Use composited canvas when layers have masks/blend modes/clipping OR render vectors directly
      const hasAdvancedCompositing = layers.some(
        (l) => l.visible && (l.mask?.enabled || l.clipToBelow || l.blendMode !== 'normal')
      );
      if (hasAdvancedCompositing) {
        ctx.drawImage(textureTargets.color, 0, 0, CANVAS_SIZE, CANVAS_SIZE);
      } else {
        ctx.fillStyle = scene.baseColor;
        ctx.fillRect(0, 0, CANVAS_SIZE, CANVAS_SIZE);
        for (const layer of layers) {
          if (!layer.visible || layer.opacity <= 0) continue;
          ctx.save();
          ctx.globalAlpha = layer.opacity;
          drawLayerContent(ctx, layer, store, uvSpec);
          ctx.restore();
        }
      }
    }

    // Optional mask-edit red ruby overlay (Photoshop/Substance quick mask feel!)
    const selectedLayer = layers.find((l) => l.id === selectedLayerId);
    if (editingMask && selectedLayer?.mask?.enabled) {
      const mBuf = store.get(selectedLayer.mask.bufferKey);
      if (mBuf) {
        if (!maskOverlayRef.current) {
          const c = document.createElement('canvas');
          c.width = 256;
          c.height = 256;
          maskOverlayRef.current = c;
        }
        const tmp = maskOverlayRef.current;
        const tctx = tmp.getContext('2d')!;
        tctx.globalCompositeOperation = 'source-over';
        tctx.clearRect(0, 0, 256, 256);
        tctx.fillStyle = 'rgba(220, 60, 60, 0.38)';
        tctx.fillRect(0, 0, 256, 256);
        tctx.globalCompositeOperation = selectedLayer.mask.inverted ? 'source-over' : 'destination-out';
        tctx.drawImage(mBuf, 0, 0, 256, 256);
        ctx.drawImage(tmp, 0, 0, CANVAS_SIZE, CANVAS_SIZE);
      }
    }

    // Optional subtle UV Grid
    if (scene.showGrid) {
      ctx.strokeStyle = 'rgba(255,255,255,0.09)';
      ctx.lineWidth = 1 / zoom;
      const step = 128;
      ctx.beginPath();
      for (let g = step; g < CANVAS_SIZE; g += step) {
        ctx.moveTo(g, 0);
        ctx.lineTo(g, CANVAS_SIZE);
        ctx.moveTo(0, g);
        ctx.lineTo(CANVAS_SIZE, g);
      }
      ctx.stroke();
    }

    // Bleed Dim outside sewing pattern silhouettes
    if (scene.showBleedMask) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, CANVAS_SIZE, CANVAS_SIZE);
      for (const p of Object.values(uvSpec.panels)) {
        if (!p || p.outline.length < 3) continue;
        ctx.moveTo(p.outline[0].x, p.outline[0].y);
        for (let i = 1; i < p.outline.length; i++) ctx.lineTo(p.outline[i].x, p.outline[i].y);
        ctx.closePath();
      }
      ctx.fillStyle = 'rgba(10, 10, 14, 0.56)';
      ctx.fill('evenodd');
      ctx.restore();
    }

    // Sewing pattern UV seam outlines + labels
    if (scene.showUVGuides) {
      for (const p of Object.values(uvSpec.panels)) {
        if (!p || p.outline.length < 3) continue;
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(p.outline[0].x, p.outline[0].y);
        for (let i = 1; i < p.outline.length; i++) ctx.lineTo(p.outline[i].x, p.outline[i].y);
        ctx.closePath();
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.52)';
        ctx.lineWidth = 1.6 / zoom;
        ctx.setLineDash([7 / zoom, 5 / zoom]);
        ctx.stroke();

        // Centerline symmetry guide
        ctx.beginPath();
        ctx.setLineDash([4 / zoom, 6 / zoom]);
        ctx.strokeStyle =
          scene.mirrorEditMode !== 'off' || brush.symmetryX
            ? 'rgba(56, 189, 248, 0.38)'
            : 'rgba(255, 255, 255, 0.16)';
        ctx.lineWidth = (scene.mirrorEditMode !== 'off' || brush.symmetryX ? 1.2 : 1) / zoom;
        ctx.moveTo(p.centerX, p.bounds.y + 10);
        ctx.lineTo(p.centerX, p.bounds.y + p.bounds.h - 10);
        ctx.stroke();

        if (scene.showWireframeUV && (p.id === 'front' || p.id === 'back' || p.id === 'leftFrontLeg' || p.id === 'rightFrontLeg')) {
          ctx.beginPath();
          ctx.setLineDash([]);
          ctx.strokeStyle = 'rgba(56, 152, 236, 0.18)';
          ctx.lineWidth = 0.8 / zoom;
          const cols = 8;
          const rows = 10;
          for (let c = 1; c < cols; c++) {
            const gx = p.bounds.x + (p.bounds.w * c) / cols;
            ctx.moveTo(gx, p.bounds.y);
            ctx.lineTo(gx, p.bounds.y + p.bounds.h);
          }
          for (let r = 1; r < rows; r++) {
            const gy = p.bounds.y + (p.bounds.h * r) / rows;
            ctx.moveTo(p.bounds.x, gy);
            ctx.lineTo(p.bounds.x + p.bounds.w, gy);
          }
          ctx.stroke();
        }
        ctx.restore();

        if (scene.showUVLabels) {
          ctx.save();
          ctx.font = `600 ${Math.max(11, 10.5 / zoom)}px "JetBrains Mono", monospace`;
          ctx.textAlign = 'center';
          ctx.fillStyle = 'rgba(255,255,255,0.68)';
          ctx.fillText(p.label, p.centerX, p.bounds.y - 16);
          ctx.restore();
        }

        // CAD drafting centimeter measurements along garment panels!
        const isBottomLeg =
          uvSpec.slot === 'bottom' &&
          (p.id === 'leftFrontLeg' || p.id === 'leftBackLeg');
        const isTopMeasure =
          uvSpec.slot === 'top' &&
          (p.id === 'front' || p.id === 'back' || (p.id === 'leftSleeve' && p.outline.length > 0));
        if (scene.showMeasurements && (isTopMeasure || isBottomLeg)) {
          let widthCm: string;
          let heightCm: string;
          if (uvSpec.slot === 'bottom' && scene.bottomGarment !== 'none') {
            const bm = BOTTOM_METRICS[scene.bottomGarment];
            widthCm = `${((bm.hemMinR + bm.thighEase) * 200).toFixed(1)} cm`;
            heightCm = `${((bm.yWaist - bm.yHem) * 100).toFixed(1)} cm`;
          } else {
            const m = GARMENT_METRICS[scene.garment];
            const isTorso = p.id === 'front' || p.id === 'back';
            widthCm = isTorso
              ? `${(Math.max(m.halfWidthChest, m.halfWidthHem) * 200).toFixed(1)} cm`
              : `${(Math.max(m.sleeveRadiusTopY, m.sleeveRadiusEnd) * 400).toFixed(1)} cm`;
            heightCm = isTorso
              ? `${(m.torsoHeight * 100).toFixed(1)} cm`
              : `${(m.sleeveLength * 100).toFixed(1)} cm`;
          }

          ctx.save();
          ctx.strokeStyle = 'rgba(56, 152, 236, 0.52)';
          ctx.fillStyle = 'rgba(130, 198, 255, 0.88)';
          ctx.lineWidth = 1.1 / zoom;
          ctx.setLineDash([]);
          ctx.font = `600 ${Math.max(10, 9.5 / zoom)}px "JetBrains Mono", monospace`;
          ctx.textAlign = 'center';

          // Bottom width dimension
          const by = p.bounds.y + p.bounds.h + 24;
          ctx.beginPath();
          ctx.moveTo(p.bounds.x + 16, by);
          ctx.lineTo(p.bounds.x + p.bounds.w - 16, by);
          ctx.moveTo(p.bounds.x + 16, by - 7);
          ctx.lineTo(p.bounds.x + 16, by + 7);
          ctx.moveTo(p.bounds.x + p.bounds.w - 16, by - 7);
          ctx.lineTo(p.bounds.x + p.bounds.w - 16, by + 7);
          ctx.stroke();
          ctx.fillText(widthCm, p.centerX, by + 18 + (10 / zoom) * 0.4);

          // Side height dimension (left edge for front/sleeve/leftFrontLeg, right edge for back)
          const rightSide = p.id === 'back' || p.id === 'leftBackLeg';
          const sx = rightSide ? p.bounds.x + p.bounds.w + 22 : p.bounds.x - 22;
          ctx.beginPath();
          ctx.moveTo(sx, p.bounds.y + 20);
          ctx.lineTo(sx, p.bounds.y + p.bounds.h - 20);
          ctx.moveTo(sx - 6, p.bounds.y + 20);
          ctx.lineTo(sx + 6, p.bounds.y + 20);
          ctx.moveTo(sx - 6, p.bounds.y + p.bounds.h - 20);
          ctx.lineTo(sx + 6, p.bounds.y + p.bounds.h - 20);
          ctx.stroke();
          ctx.save();
          ctx.translate(sx + (rightSide ? 16 : -14), p.centerY);
          ctx.rotate(-Math.PI / 2);
          ctx.fillText(heightCm, 0, 0);
          ctx.restore();

          ctx.restore();
        }
      }
    }

    // Active 2D Mirror Axis Guides
    const activeMirrorMode: MirrorMode =
      scene.mirrorEditMode !== 'off'
        ? scene.mirrorEditMode
        : selectedLayer?.mirror && selectedLayer.mirror !== 'off'
        ? selectedLayer.mirror
        : brush.symmetryX
        ? 'panel-x'
        : 'off';

    if (activeMirrorMode !== 'off') {
      const guides = getMirrorGuideLines(uvSpec, activeMirrorMode, cursorWorld);
      ctx.save();
      for (const gl of guides) {
        ctx.beginPath();
        ctx.setLineDash([7 / zoom, 5 / zoom]);
        ctx.strokeStyle = gl.isPrimary ? 'rgba(56, 189, 248, 0.92)' : 'rgba(56, 189, 248, 0.42)';
        ctx.lineWidth = (gl.isPrimary ? 2.0 : 1.2) / zoom;
        ctx.moveTo(gl.x1, gl.y1);
        ctx.lineTo(gl.x2, gl.y2);
        ctx.stroke();
        if (gl.label) {
          ctx.setLineDash([]);
          ctx.font = `600 ${Math.max(9.5, 9 / zoom)}px "JetBrains Mono", monospace`;
          ctx.textAlign = 'center';
          ctx.fillStyle = 'rgba(125, 211, 252, 0.92)';
          ctx.fillText(gl.label, (gl.x1 + gl.x2) * 0.5, Math.min(gl.y1, gl.y2) + 18 / zoom);
        }
      }
      ctx.restore();
    }

    ctx.restore(); // end artboard clip

    // Crisp artboard hairline border
    ctx.strokeStyle = 'rgba(255,255,255,0.18)';
    ctx.lineWidth = 1 / zoom;
    ctx.strokeRect(0, 0, CANVAS_SIZE, CANVAS_SIZE);

    // Draw Pen Tool Draft Path (live curve rubber-band + mirrored cyan preview!)
    if (penDraft && penDraft.nodes.length > 0) {
      const traceDraft = () => {
        ctx.beginPath();
        ctx.moveTo(penDraft.nodes[0].x, penDraft.nodes[0].y);
        for (let i = 0; i < penDraft.nodes.length - 1; i++) {
          const a = penDraft.nodes[i];
          const b = penDraft.nodes[i + 1];
          ctx.bezierCurveTo(a.outX, a.outY, b.inX, b.inY, b.x, b.y);
        }
        const last = penDraft.nodes[penDraft.nodes.length - 1];
        ctx.bezierCurveTo(last.outX, last.outY, penDraft.previewX, penDraft.previewY, penDraft.previewX, penDraft.previewY);
      };

      ctx.save();
      traceDraft();
      ctx.strokeStyle = '#3898ec';
      ctx.lineWidth = 2 / zoom;
      ctx.stroke();

      if (scene.mirrorEditMode !== 'off') {
        const ref = penDraft.nodes[0];
        const xforms = resolveMirrorTransforms(uvSpec, ref.x, ref.y, scene.mirrorEditMode);
        for (const xf of xforms) {
          ctx.save();
          ctx.translate(xf.tx, xf.ty);
          ctx.scale(xf.sx, xf.sy);
          traceDraft();
          ctx.setLineDash([6 / zoom, 4 / zoom]);
          ctx.strokeStyle = 'rgba(56, 189, 248, 0.72)';
          ctx.lineWidth = 1.6 / zoom;
          ctx.stroke();
          ctx.restore();
        }
      }

      for (let i = 0; i < penDraft.nodes.length; i++) {
        const n = penDraft.nodes[i];
        // Handle arms
        if (Math.hypot(n.outX - n.x, n.outY - n.y) > 2 || Math.hypot(n.inX - n.x, n.inY - n.y) > 2) {
          ctx.strokeStyle = 'rgba(230, 149, 59, 0.85)';
          ctx.lineWidth = 1.2 / zoom;
          ctx.beginPath();
          ctx.moveTo(n.inX, n.inY);
          ctx.lineTo(n.outX, n.outY);
          ctx.stroke();
          ctx.fillStyle = '#e6953b';
          ctx.beginPath();
          ctx.arc(n.inX, n.inY, 3.6 / zoom, 0, Math.PI * 2);
          ctx.arc(n.outX, n.outY, 3.6 / zoom, 0, Math.PI * 2);
          ctx.fill();
        }
        const isStart = i === 0;
        ctx.fillStyle = isStart ? '#e6953b' : '#ffffff';
        ctx.strokeStyle = '#18181b';
        ctx.lineWidth = 1.5 / zoom;
        const hs = (isStart ? 5.2 : 4.2) / zoom;
        ctx.fillRect(n.x - hs, n.y - hs, hs * 2, hs * 2);
        ctx.strokeRect(n.x - hs, n.y - hs, hs * 2, hs * 2);
      }
      ctx.restore();
    }

    // Draw Transform Gizmo (Select Tool) or Bézier Nodes (Node Edit Tool) + live Mirror ghost
    if (selectedLayer && selectedLayer.visible) {
      const layerMirror = selectedLayer.mirror ?? 'off';
      if (tool === 'node' && selectedLayer.type === 'path') {
        if (layerMirror !== 'off') {
          const ref = getLayerReferencePoint(selectedLayer, uvSpec);
          if (ref) {
            const xforms = resolveMirrorTransforms(uvSpec, ref.x, ref.y, layerMirror);
            for (const xf of xforms) {
              ctx.save();
              ctx.translate(xf.tx, xf.ty);
              ctx.scale(xf.sx, xf.sy);
              traceBezierPath(ctx, selectedLayer.nodes, selectedLayer.closed);
              ctx.setLineDash([5 / zoom, 4 / zoom]);
              ctx.strokeStyle = 'rgba(56, 189, 248, 0.72)';
              ctx.lineWidth = 1.4 / zoom;
              ctx.stroke();
              ctx.restore();
            }
          }
        }
        drawNodeOverlay(ctx, selectedLayer, selectedNodeId, zoom);
      } else if (tool === 'select' || SHAPE_TOOLS.includes(tool) || tool === 'text') {
        const box = getLayerBox(selectedLayer);
        if (box) {
          if (layerMirror !== 'off') {
            const xforms = resolveMirrorTransforms(uvSpec, box.cx, box.cy, layerMirror);
            for (const xf of xforms) {
              ctx.save();
              ctx.translate(xf.tx, xf.ty);
              ctx.scale(xf.sx, xf.sy);
              ctx.translate(box.cx, box.cy);
              ctx.rotate(box.rotation);
              ctx.setLineDash([5 / zoom, 4 / zoom]);
              ctx.strokeStyle = 'rgba(56, 189, 248, 0.65)';
              ctx.lineWidth = 1.4 / zoom;
              ctx.strokeRect(-box.w / 2, -box.h / 2, box.w, box.h);
              ctx.restore();
            }
          }
          drawTransformGizmo(ctx, box, zoom);
        }
      }
    }

    // Brush / Eraser Cursor Preview + multi-point Mirror Ghost Rings
    if ((tool === 'brush' || tool === 'eraser') && cursorWorld) {
      const r = brush.size / 2;
      ctx.save();
      ctx.strokeStyle = tool === 'eraser' ? 'rgba(240, 90, 90, 0.9)' : 'rgba(255, 255, 255, 0.88)';
      ctx.lineWidth = 1.4 / zoom;
      ctx.beginPath();
      ctx.arc(cursorWorld.x, cursorWorld.y, r, 0, Math.PI * 2);
      ctx.stroke();

      const brushMirror = scene.mirrorEditMode !== 'off' ? scene.mirrorEditMode : brush.symmetryX ? 'panel-x' : 'off';
      if (brushMirror !== 'off') {
        const pts = mirrorPoints(uvSpec, cursorWorld.x, cursorWorld.y, brushMirror);
        ctx.strokeStyle = 'rgba(56, 189, 248, 0.82)';
        ctx.setLineDash([4 / zoom, 4 / zoom]);
        for (const mp of pts) {
          if (Math.hypot(mp.x - cursorWorld.x, mp.y - cursorWorld.y) > 0.5) {
            ctx.beginPath();
            ctx.arc(mp.x, mp.y, r, 0, Math.PI * 2);
            ctx.stroke();
          }
        }
      }
      ctx.restore();
    }

    ctx.restore();
  }, [
    layers,
    selectedLayerId,
    selectedNodeId,
    editingMask,
    tool,
    brush,
    scene,
    uvSpec,
    store,
    textureTargets,
    textureVersion,
    view,
    penDraft,
    cursorWorld,
    isMobile,
  ]);

  // Helper: Draw transform gizmo with 8 handles + rotate stem
  const drawTransformGizmo = (
    ctx: CanvasRenderingContext2D,
    box: { cx: number; cy: number; w: number; h: number; rotation: number },
    zoom: number
  ) => {
    ctx.save();
    ctx.translate(box.cx, box.cy);
    ctx.rotate(box.rotation);
    const hw = box.w / 2;
    const hh = box.h / 2;
    ctx.strokeStyle = '#3898ec';
    ctx.lineWidth = 1.6 / zoom;
    ctx.strokeRect(-hw, -hh, box.w, box.h);

    const rStem = 26 / zoom;
    ctx.beginPath();
    ctx.moveTo(0, -hh);
    ctx.lineTo(0, -hh - rStem);
    ctx.stroke();

    const handlePts = [
      [-hw, -hh], [0, -hh], [hw, -hh],
      [hw, 0], [hw, hh], [0, hh],
      [-hw, hh], [-hw, 0],
    ];
    const hs = 4.6 / zoom;
    for (const [hx, hy] of handlePts) {
      ctx.fillStyle = '#ffffff';
      ctx.strokeStyle = '#1b6dc1';
      ctx.lineWidth = 1.5 / zoom;
      ctx.fillRect(hx - hs, hy - hs, hs * 2, hs * 2);
      ctx.strokeRect(hx - hs, hy - hs, hs * 2, hs * 2);
    }

    ctx.fillStyle = '#e6953b';
    ctx.strokeStyle = '#141416';
    ctx.lineWidth = 1.5 / zoom;
    ctx.beginPath();
    ctx.arc(0, -hh - rStem, 5 / zoom, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  };

  // Helper: Draw Bézier path nodes + tangent handles
  const drawNodeOverlay = (
    ctx: CanvasRenderingContext2D,
    layer: PathLayer,
    activeNodeId: string | null,
    zoom: number
  ) => {
    ctx.save();
    traceBezierPath(ctx, layer.nodes, layer.closed);
    ctx.strokeStyle = 'rgba(56, 152, 236, 0.9)';
    ctx.lineWidth = 1.5 / zoom;
    ctx.stroke();

    for (const n of layer.nodes) {
      const hasIn = Math.hypot(n.inX - n.x, n.inY - n.y) > 1.5;
      const hasOut = Math.hypot(n.outX - n.x, n.outY - n.y) > 1.5;
      if (hasIn || hasOut || n.id === activeNodeId) {
        ctx.strokeStyle = 'rgba(230, 149, 59, 0.85)';
        ctx.lineWidth = 1.2 / zoom;
        if (hasIn) {
          ctx.beginPath();
          ctx.moveTo(n.x, n.y);
          ctx.lineTo(n.inX, n.inY);
          ctx.stroke();
          ctx.fillStyle = '#e6953b';
          ctx.beginPath();
          ctx.arc(n.inX, n.inY, 3.8 / zoom, 0, Math.PI * 2);
          ctx.fill();
        }
        if (hasOut) {
          ctx.beginPath();
          ctx.moveTo(n.x, n.y);
          ctx.lineTo(n.outX, n.outY);
          ctx.stroke();
          ctx.fillStyle = '#e6953b';
          ctx.beginPath();
          ctx.arc(n.outX, n.outY, 3.8 / zoom, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      const selected = n.id === activeNodeId;
      const s = (selected ? 5.4 : 4.2) / zoom;
      ctx.fillStyle = selected ? '#3898ec' : '#ffffff';
      ctx.strokeStyle = '#141416';
      ctx.lineWidth = 1.4 / zoom;
      if (n.type === 'smooth') {
        ctx.beginPath();
        ctx.arc(n.x, n.y, s, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      } else {
        ctx.fillRect(n.x - s, n.y - s, s * 2, s * 2);
        ctx.strokeRect(n.x - s, n.y - s, s * 2, s * 2);
      }
    }
    ctx.restore();
  };

  const hitTransformHandle = (
    box: { cx: number; cy: number; w: number; h: number; rotation: number },
    px: number,
    py: number,
    zoom: number
  ): string | null => {
    const dx = px - box.cx;
    const dy = py - box.cy;
    const cos = Math.cos(-box.rotation);
    const sin = Math.sin(-box.rotation);
    const lx = dx * cos - dy * sin;
    const ly = dx * sin + dy * cos;
    const hw = box.w / 2;
    const hh = box.h / 2;
    const tol = 11 / zoom;
    const rStem = 26 / zoom;

    if (Math.hypot(lx, ly - (-hh - rStem)) <= tol + 3 / zoom) return 'rotate';
    const handles: Array<[string, number, number]> = [
      ['nw', -hw, -hh], ['n', 0, -hh], ['ne', hw, -hh],
      ['e', hw, 0], ['se', hw, hh], ['s', 0, hh],
      ['sw', -hw, hh], ['w', -hw, 0],
    ];
    for (const [id, hx, hy] of handles) {
      if (Math.abs(lx - hx) <= tol && Math.abs(ly - hy) <= tol) return id;
    }
    return null;
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const pt = screenToWorld(e.clientX, e.clientY);
    canvasRef.current?.setPointerCapture(e.pointerId);

    // Pan with Hand, Space+Drag, or Middle Mouse
    if (tool === 'hand' || spaceDown || e.button === 1) {
      dragRef.current = {
        kind: 'pan',
        startSX: e.clientX,
        startSY: e.clientY,
        origX: view.panX,
        origY: view.panY,
      };
      return;
    }

    if (e.button !== 0) return;

    // Eyedropper
    if (tool === 'eyedropper') {
      const ctx = textureTargets.color.getContext('2d');
      if (ctx) {
        const s = textureTargets.color.width / CANVAS_SIZE;
        const px = Math.max(0, Math.min(textureTargets.color.width - 1, Math.round(pt.x * s)));
        const py = Math.max(0, Math.min(textureTargets.color.height - 1, Math.round(pt.y * s)));
        const data = ctx.getImageData(px, py, 1, 1).data;
        onSampleColor(rgbToHex(data[0], data[1], data[2]));
      }
      return;
    }

    // Bucket Fill Tool
    if (tool === 'fill') {
      const panelId = findPanelAt(uvSpec, pt.x, pt.y) ?? 'all';
      onCreateLayer(
        {
          id: createId('fill'),
          name: panelId === 'all' ? 'Fill Layer' : `${uvSpec.panels[panelId]?.shortLabel ?? panelId} Fill`,
          type: 'fill',
          visible: true,
          locked: false,
          opacity: 1,
          blendMode: 'normal',
          clipToBelow: false,
          finish: { ...SURFACE_FINISH_PRESETS.fabric },
          mask: null,
          targetPanel: panelId,
          fill: createDefaultFill(foregroundColor),
        },
        true
      );
      return;
    }

    // Brush / Eraser Tool
    if (tool === 'brush' || tool === 'eraser') {
      onBeginHistoryBatch();
      onBrushStroke(pt.x, pt.y, pt.x, pt.y, 'start');
      dragRef.current = { kind: 'brush', lastX: pt.x, lastY: pt.y };
      return;
    }

    // Pen Tool (Cubic Bézier Path Builder)
    if (tool === 'pen') {
      if (penDraft && penDraft.nodes.length >= 2) {
        const first = penDraft.nodes[0];
        if (Math.hypot(pt.x - first.x, pt.y - first.y) <= 16 / view.zoom) {
          commitPenDraft(true);
          return;
        }
      }
      const newNode: BezierNode = {
        id: createId('n'),
        x: pt.x,
        y: pt.y,
        inX: pt.x,
        inY: pt.y,
        outX: pt.x,
        outY: pt.y,
        type: 'corner',
      };
      const nodes = penDraft ? [...penDraft.nodes, newNode] : [newNode];
      setPenDraft({ nodes, previewX: pt.x, previewY: pt.y });
      dragRef.current = { kind: 'pen-drag', nodeIndex: nodes.length - 1 };
      return;
    }

    // Node Edit Tool (Direct Select anchors & tangent handles)
    if (tool === 'node') {
      const selLayer = layers.find((l) => l.id === selectedLayerId);
      if (selLayer && selLayer.type === 'path' && !selLayer.locked) {
        const tol = 11 / view.zoom;
        // 1. Check handle drags first
        for (const n of selLayer.nodes) {
          if (Math.hypot(pt.x - n.inX, pt.y - n.inY) <= tol && Math.hypot(n.inX - n.x, n.inY - n.y) > 2) {
            onBeginHistoryBatch();
            onSelectNode(n.id);
            dragRef.current = { kind: 'move-handle', layerId: selLayer.id, nodeId: n.id, handle: 'in', origNodes: structuredClone(selLayer.nodes) };
            return;
          }
          if (Math.hypot(pt.x - n.outX, pt.y - n.outY) <= tol && Math.hypot(n.outX - n.x, n.outY - n.y) > 2) {
            onBeginHistoryBatch();
            onSelectNode(n.id);
            dragRef.current = { kind: 'move-handle', layerId: selLayer.id, nodeId: n.id, handle: 'out', origNodes: structuredClone(selLayer.nodes) };
            return;
          }
        }
        // 2. Check anchor point drag
        for (const n of selLayer.nodes) {
          if (Math.hypot(pt.x - n.x, pt.y - n.y) <= tol + 2 / view.zoom) {
            onBeginHistoryBatch();
            onSelectNode(n.id);
            dragRef.current = { kind: 'move-node', layerId: selLayer.id, nodeId: n.id, origNodes: structuredClone(selLayer.nodes), startX: pt.x, startY: pt.y };
            return;
          }
        }
        // 3. Click on curve segment → insert new Bézier node via de Casteljau!
        const hitSeg = findClosestSegmentPoint(selLayer.nodes, selLayer.closed, pt.x, pt.y, 12 / view.zoom);
        if (hitSeg) {
          const { nodes, newNodeId } = insertNodeOnSegment(selLayer.nodes, selLayer.closed, hitSeg.segIndex, hitSeg.t);
          onUpdateLayer(selLayer.id, { nodes }, true);
          onSelectNode(newNodeId);
          return;
        }
      }
      // Fall back to picking a path layer under cursor
      for (let i = layers.length - 1; i >= 0; i--) {
        const l = layers[i];
        if (l.type === 'path' && hitTestLayer(l, pt.x, pt.y)) {
          onSelectLayer(l.id);
          onSelectNode(null);
          return;
        }
      }
      onSelectNode(null);
      return;
    }

    // Text Tool
    if (tool === 'text') {
      const newText: TextLayer = {
        id: createId('txt'),
        name: 'Text Layer',
        type: 'text',
        visible: true,
        locked: false,
        opacity: 1,
        blendMode: 'normal',
        clipToBelow: false,
        finish: { ...SURFACE_FINISH_PRESETS['vinyl-gloss'] },
        mask: null,
        mirror: scene.mirrorEditMode !== 'off' ? scene.mirrorEditMode : undefined,
        text: 'TEAM',
        fontFamily: 'Oswald',
        fontWeight: 700,
        fontSize: 110,
        letterSpacing: 6,
        lineHeight: 1.05,
        textAlign: 'center',
        uppercase: true,
        arcCurve: 0,
        fill: createDefaultFill(foregroundColor),
        stroke: createDefaultStroke(false, '#000000', 6),
        transform: { x: pt.x, y: pt.y, width: 320, height: 130, rotation: 0 },
      };
      onCreateLayer(newText, true);
      return;
    }

    // Vector Shape Creation (Rect / Ellipse / Polygon / Star / Line / Chevron)
    if (SHAPE_TOOLS.includes(tool)) {
      const shape = tool as ShapeKind;
      const layerId = createId('shp');
      const newShape: ShapeLayer = {
        id: layerId,
        name: `${shape.charAt(0).toUpperCase() + shape.slice(1)}`,
        type: 'shape',
        visible: true,
        locked: false,
        opacity: 1,
        blendMode: 'normal',
        clipToBelow: false,
        finish: { ...SURFACE_FINISH_PRESETS['screen-print'] },
        mask: null,
        mirror: scene.mirrorEditMode !== 'off' ? scene.mirrorEditMode : undefined,
        shape,
        fill: shape === 'line' ? { ...createDefaultFill(foregroundColor), type: 'none' } : createDefaultFill(foregroundColor),
        stroke: createDefaultStroke(shape === 'line', foregroundColor, shape === 'line' ? 14 : 6),
        cornerRadius: 0,
        sides: shape === 'star' ? 5 : 6,
        innerRadiusRatio: 0.45,
        chevronDepth: 0.45,
        transform: { x: pt.x, y: pt.y, width: 20, height: 20, rotation: 0 },
      };
      onCreateLayer(newShape, true);
      dragRef.current = { kind: 'draw-shape', layerId, startX: pt.x, startY: pt.y, shape };
      return;
    }

    // Select / Transform Tool
    const selLayer = layers.find((l) => l.id === selectedLayerId);
    if (selLayer && selLayer.visible && !selLayer.locked) {
      const box = getLayerBox(selLayer);
      if (box) {
        const handle = hitTransformHandle(box, pt.x, pt.y, view.zoom);
        if (handle === 'rotate') {
          onBeginHistoryBatch();
          dragRef.current = {
            kind: 'rotate-layer',
            layerId: selLayer.id,
            cx: box.cx,
            cy: box.cy,
            origRot: box.rotation,
            startAng: Math.atan2(pt.y - box.cy, pt.x - box.cx),
          };
          return;
        }
        if (handle) {
          onBeginHistoryBatch();
          dragRef.current = {
            kind: 'resize-layer',
            layerId: selLayer.id,
            handle,
            origLayer: structuredClone(selLayer),
            startX: pt.x,
            startY: pt.y,
          };
          return;
        }
      }
    }

    // Hit test top-most layer under pointer
    for (let i = layers.length - 1; i >= 0; i--) {
      const l = layers[i];
      if (hitTestLayer(l, pt.x, pt.y)) {
        onSelectLayer(l.id);
        onBeginHistoryBatch();
        if (l.type === 'path') {
          dragRef.current = {
            kind: 'move-layer',
            layerId: l.id,
            startX: pt.x,
            startY: pt.y,
            origX: 0,
            origY: 0,
            origNodes: structuredClone(l.nodes),
          };
        } else {
          const t = (l as ShapeLayer | TextLayer | SvgLayer | ImageLayer).transform;
          dragRef.current = {
            kind: 'move-layer',
            layerId: l.id,
            startX: pt.x,
            startY: pt.y,
            origX: t.x,
            origY: t.y,
          };
        }
        return;
      }
    }

    onSelectLayer(null);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const pt = screenToWorld(e.clientX, e.clientY);
    if (e.pointerType !== 'touch') {
      setCursorWorld({ x: pt.x, y: pt.y });
      const panelId = findPanelAt(uvSpec, pt.x, pt.y);
      onCursorMove?.(pt.x, pt.y, panelId ? uvSpec.panels[panelId]?.shortLabel ?? null : null);
    }

    if (penDraft && !dragRef.current) {
      setPenDraft((d) => (d ? { ...d, previewX: pt.x, previewY: pt.y } : null));
    }

    const drag = dragRef.current;
    if (!drag) return;

    if (drag.kind === 'pan') {
      setView((v) => ({
        ...v,
        panX: drag.origX + (e.clientX - drag.startSX),
        panY: drag.origY + (e.clientY - drag.startSY),
      }));
      return;
    }

    if (drag.kind === 'brush') {
      onBrushStroke(drag.lastX, drag.lastY, pt.x, pt.y, 'move');
      drag.lastX = pt.x;
      drag.lastY = pt.y;
      return;
    }

    if (drag.kind === 'pen-drag') {
      setPenDraft((d) => {
        if (!d) return null;
        const nodes = d.nodes.map((n, idx) => {
          if (idx !== drag.nodeIndex) return n;
          const dx = pt.x - n.x;
          const dy = pt.y - n.y;
          if (Math.hypot(dx, dy) < 4) return n;
          return {
            ...n,
            outX: n.x + dx,
            outY: n.y + dy,
            inX: n.x - dx,
            inY: n.y - dy,
            type: 'smooth' as const,
          };
        });
        return { ...d, nodes, previewX: pt.x, previewY: pt.y };
      });
      return;
    }

    if (drag.kind === 'move-node') {
      const dx = pt.x - drag.startX;
      const dy = pt.y - drag.startY;
      const next = drag.origNodes.map((n) =>
        n.id === drag.nodeId
          ? { ...n, x: n.x + dx, y: n.y + dy, inX: n.inX + dx, inY: n.inY + dy, outX: n.outX + dx, outY: n.outY + dy }
          : n
      );
      onUpdateLayer(drag.layerId, { nodes: next }, false);
      return;
    }

    if (drag.kind === 'move-handle') {
      const breakMirror = e.altKey;
      const next = drag.origNodes.map((n) => {
        if (n.id !== drag.nodeId) return n;
        const dx = pt.x - n.x;
        const dy = pt.y - n.y;
        if (drag.handle === 'out') {
          if (!breakMirror && n.type === 'smooth') {
            return { ...n, outX: pt.x, outY: pt.y, inX: n.x - dx, inY: n.y - dy };
          }
          return { ...n, outX: pt.x, outY: pt.y, type: 'broken' as const };
        } else {
          if (!breakMirror && n.type === 'smooth') {
            return { ...n, inX: pt.x, inY: pt.y, outX: n.x - dx, outY: n.y - dy };
          }
          return { ...n, inX: pt.x, inY: pt.y, type: 'broken' as const };
        }
      });
      onUpdateLayer(drag.layerId, { nodes: next }, false);
      return;
    }

    if (drag.kind === 'move-layer') {
      const dx = pt.x - drag.startX;
      const dy = pt.y - drag.startY;
      if (drag.origNodes) {
        onUpdateLayer(
          drag.layerId,
          { nodes: transformNodes(drag.origNodes, (x, y) => ({ x: x + dx, y: y + dy })) },
          false
        );
      } else {
        const layer = layers.find((l) => l.id === drag.layerId);
        if (!layer || !('transform' in layer)) return;
        let nx = drag.origX + dx;
        let ny = drag.origY + dy;
        // Soft snap to panel centerlines!
        const pId = findPanelAt(uvSpec, nx, ny);
        if (pId && !e.altKey) {
          const p = uvSpec.panels[pId];
          if (p && Math.abs(nx - p.centerX) < 16) nx = p.centerX;
        }
        onUpdateLayer(drag.layerId, { transform: { ...layer.transform, x: nx, y: ny } }, false);
      }
      return;
    }

    if (drag.kind === 'rotate-layer') {
      const layer = layers.find((l) => l.id === drag.layerId);
      if (!layer || !('transform' in layer)) return;
      const ang = Math.atan2(pt.y - drag.cy, pt.x - drag.cx);
      let rot = drag.origRot + (ang - drag.startAng);
      if (e.shiftKey) rot = Math.round(rot / (Math.PI / 12)) * (Math.PI / 12);
      onUpdateLayer(drag.layerId, { transform: { ...layer.transform, rotation: rot } }, false);
      return;
    }

    if (drag.kind === 'resize-layer') {
      const orig = drag.origLayer;
      if (orig.type === 'path') {
        const ob = getPathBounds(orig.nodes, orig.closed);
        const sx = Math.max(0.1, Math.abs(pt.x - ob.cx) / Math.max(1, ob.w / 2));
        const sy = Math.max(0.1, Math.abs(pt.y - ob.cy) / Math.max(1, ob.h / 2));
        const useX = drag.handle.includes('e') || drag.handle.includes('w');
        const useY = drag.handle.includes('n') || drag.handle.includes('s');
        const fx = e.shiftKey && useX && useY ? Math.max(sx, sy) : useX ? sx : 1;
        const fy = e.shiftKey && useX && useY ? Math.max(sx, sy) : useY ? sy : 1;
        onUpdateLayer(
          orig.id,
          { nodes: transformNodes(orig.nodes, (x, y) => ({ x: ob.cx + (x - ob.cx) * fx, y: ob.cy + (y - ob.cy) * fy })) },
          false
        );
        return;
      }
      if (!('transform' in orig)) return;
      const t = orig.transform;
      const dx = pt.x - t.x;
      const dy = pt.y - t.y;
      const cos = Math.cos(-t.rotation);
      const sin = Math.sin(-t.rotation);
      const lx = dx * cos - dy * sin;
      const ly = dx * sin + dy * cos;
      let nw = t.width;
      let nh = t.height;
      if (drag.handle.includes('e') || drag.handle.includes('w')) nw = Math.max(20, Math.abs(lx) * 2);
      if (drag.handle.includes('n') || drag.handle.includes('s')) nh = Math.max(20, Math.abs(ly) * 2);
      const keepRatio = e.shiftKey || orig.type === 'svg' || orig.type === 'image';
      if (keepRatio && drag.handle.length === 2) {
        const aspect = t.width / Math.max(1, t.height);
        if (nw / nh > aspect) nw = nh * aspect;
        else nh = nw / aspect;
      }
      onUpdateLayer(orig.id, { transform: { ...t, width: nw, height: nh } }, false);
      return;
    }

    if (drag.kind === 'draw-shape') {
      const w = Math.max(16, Math.abs(pt.x - drag.startX));
      const h = e.shiftKey ? w : Math.max(16, Math.abs(pt.y - drag.startY));
      const cx = (drag.startX + pt.x) / 2;
      const cy = (drag.startY + pt.y) / 2;
      const layer = layers.find((l) => l.id === drag.layerId);
      if (layer && layer.type === 'shape') {
        onUpdateLayer(
          drag.layerId,
          { transform: { ...layer.transform, x: cx, y: cy, width: w, height: drag.shape === 'line' ? 10 : h } },
          false
        );
      }
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    if (drag?.kind === 'brush') {
      onBrushStroke(drag.lastX, drag.lastY, drag.lastX, drag.lastY, 'end');
    }
    dragRef.current = null;
    try {
      canvasRef.current?.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  };

  const handleDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (tool === 'pen' && penDraft) {
      commitPenDraft(false);
      return;
    }
    const pt = screenToWorld(e.clientX, e.clientY);
    if (tool === 'node' && selectedLayerId) {
      const layer = layers.find((l) => l.id === selectedLayerId);
      if (layer && layer.type === 'path') {
        const hit = layer.nodes.find((n) => Math.hypot(pt.x - n.x, pt.y - n.y) <= 14 / view.zoom);
        if (hit) {
          const next = layer.nodes.map((n) => {
            if (n.id !== hit.id) return n;
            if (n.type === 'corner') {
              return { ...n, inX: n.x - 42, inY: n.y, outX: n.x + 42, outY: n.y, type: 'smooth' as const };
            }
            return { ...n, inX: n.x, inY: n.y, outX: n.x, outY: n.y, type: 'corner' as const };
          });
          onUpdateLayer(layer.id, { nodes: next }, true);
        }
      }
    }
  };

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const rect = canvasRef.current!.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const factor = e.deltaY < 0 ? 1.12 : 0.89;
    setView((v) => {
      const nextZ = Math.max(0.12, Math.min(4.0, v.zoom * factor));
      const ratio = nextZ / v.zoom;
      return {
        zoom: nextZ,
        panX: mx - (mx - v.panX) * ratio,
        panY: my - (my - v.panY) * ratio,
      };
    });
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    if (!isDraggingFile) setIsDraggingFile(true);
  };
  const handleDragLeave = () => setIsDraggingFile(false);
  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDraggingFile(false);
    if (e.dataTransfer.files.length > 0) {
      const pt = screenToWorld(e.clientX, e.clientY);
      onDropFiles(e.dataTransfer.files, pt.x, pt.y);
    }
  };

  const cursorStyle = (() => {
    if (tool === 'hand' || spaceDown) return 'grab';
    if (tool === 'pen' || tool === 'eyedropper' || SHAPE_TOOLS.includes(tool) || tool === 'fill') return 'crosshair';
    if (tool === 'brush' || tool === 'eraser') return 'none';
    if (tool === 'text') return 'text';
    return 'default';
  })();

  // Keep unused import guard clean
  void shapeToBezierNodes;

  return (
    <div
      ref={containerRef}
      className="viewport-pane viewport-pane-2d"
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <canvas
        ref={canvasRef}
        className="viewport-canvas"
        style={{ cursor: cursorStyle }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerLeave={() => setCursorWorld(null)}
        onDoubleClick={handleDoubleClick}
        onWheel={handleWheel}
      />

      {isDraggingFile && (
        <div className="drop-overlay">
          <Upload size={28} />
          <span>Drop SVG, PNG, or JPG onto canvas</span>
        </div>
      )}

      {/* Top HUD */}
      <div className="viewport-hud-top">
        <div className="hud-pill">
          <button
            id="uv-slot-top"
            className={`hud-btn ${activeSlot === 'top' ? 'active' : ''}`}
            onClick={() => onSwitchSlot('top')}
            title="Edit Top garment UV layers"
          >
            Top
          </button>
          <button
            id="uv-slot-bottom"
            className={`hud-btn ${activeSlot === 'bottom' ? 'active' : ''}`}
            disabled={!hasBottom}
            style={!hasBottom ? { opacity: 0.4, cursor: 'not-allowed' } : undefined}
            onClick={() => onSwitchSlot('bottom')}
            title={hasBottom ? 'Edit Pants / Shorts UV layers' : 'Select pants in Scene first'}
          >
            Pants
          </button>
          <div className="divider-v" style={{ height: 14 }} />
          <button
            className={`hud-btn ${scene.showUVGuides ? 'active' : ''}`}
            onClick={() => onUpdateScene({ showUVGuides: !scene.showUVGuides })}
            title="Toggle UV seam pattern outlines"
          >
            <Eye size={12} /> UV
          </button>
          <button
            className={`hud-btn ${scene.showBleedMask ? 'active' : ''}`}
            onClick={() => onUpdateScene({ showBleedMask: !scene.showBleedMask })}
            title="Dim outside garment pattern islands"
          >
            <Layers size={12} /> Clip
          </button>
          <button
            className={`hud-btn ${scene.showGrid ? 'active' : ''}`}
            onClick={() => onUpdateScene({ showGrid: !scene.showGrid })}
            title="Toggle pixel grid"
          >
            <Grid size={12} />
          </button>
          <button
            className={`hud-btn ${scene.showWireframeUV ? 'active' : ''}`}
            onClick={() => onUpdateScene({ showWireframeUV: !scene.showWireframeUV })}
            title="Toggle UV mesh grid"
          >
            <Move size={11} /> Mesh
          </button>
          <button
            className={`hud-btn ${scene.showMeasurements ? 'active' : ''}`}
            onClick={() => onUpdateScene({ showMeasurements: !scene.showMeasurements })}
            title="Toggle CAD pattern centimeter measurements"
          >
            cm
          </button>
          <div className="divider-v" style={{ height: 14 }} />
          <button
            id="btn-mirror-edit"
            className={`hud-btn ${scene.mirrorEditMode !== 'off' ? 'active' : ''}`}
            style={
              scene.mirrorEditMode !== 'off'
                ? { color: '#7dd3fc', borderColor: 'rgba(56, 189, 248, 0.5)' }
                : undefined
            }
            onClick={() => {
              const next: MirrorMode = scene.mirrorEditMode === 'off' ? 'panel-x' : 'off';
              onUpdateScene({ mirrorEditMode: next });
            }}
            title="Toggle 2D Layer Mirror Edit (shortcut: M)"
          >
            <FlipHorizontal2 size={12} /> Mirror
          </button>
          {scene.mirrorEditMode !== 'off' && (
            <select
              id="select-mirror-mode"
              value={scene.mirrorEditMode}
              onChange={(e) => onUpdateScene({ mirrorEditMode: e.target.value as MirrorMode })}
              aria-label="2D Mirror mode"
              style={{
                height: 22,
                fontSize: 10,
                padding: '0 4px',
                background: 'rgba(15, 23, 35, 0.9)',
                border: '1px solid rgba(56, 189, 248, 0.35)',
                color: '#7dd3fc',
                borderRadius: 4,
              }}
            >
              {MIRROR_MODE_OPTIONS.filter((o) => o.value !== 'off').map((opt) => (
                <option key={opt.value} value={opt.value} style={{ background: '#18181b', color: '#ececef' }}>
                  {opt.label}
                </option>
              ))}
            </select>
          )}
        </div>

        <div className="hud-pill">
          <button
            className="hud-btn"
            onClick={() => setView((v) => ({ ...v, zoom: Math.max(0.12, v.zoom * 0.8) }))}
          >
            −
          </button>
          <span className="hud-label" style={{ fontFamily: 'var(--font-mono)', minWidth: 42, textAlign: 'center' }}>
            {Math.round(view.zoom * 100)}%
          </span>
          <button
            className="hud-btn"
            onClick={() => setView((v) => ({ ...v, zoom: Math.min(4.0, v.zoom * 1.25) }))}
          >
            +
          </button>
          <button className="hud-btn" onClick={zoomToFit} title="Fit UV canvas">
            <Maximize2 size={11} />
          </button>
        </div>

        {isMobile && is3DPaused && (
          <div className="hud-pill" style={{ borderColor: 'rgba(245, 158, 11, 0.45)', paddingInline: 8 }}>
            <span
              className="hud-label"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                color: '#fbbf24',
                fontSize: 10,
                whiteSpace: 'nowrap',
              }}
            >
              <span
                style={{
                  width: 6,
                  height: 6,
                  borderRadius: '50%',
                  background: '#f59e0b',
                  display: 'inline-block',
                }}
              />
              3D Paused
            </span>
          </div>
        )}
      </div>

      {/* Pen Tool active contextual bar */}
      {tool === 'pen' && penDraft && (
        <div className="viewport-hud-bottom" style={{ justifyContent: 'center' }}>
          <div className="hud-pill" style={{ gap: 8 }}>
            <span className="hud-label" style={{ color: '#7cc0ff' }}>
              Pen: {penDraft.nodes.length} anchors
            </span>
            <button className="hud-btn active" onClick={() => commitPenDraft(true)}>
              Close Path
            </button>
            <button className="hud-btn" onClick={() => commitPenDraft(false)}>
              Finish Open
            </button>
            <button className="hud-btn" onClick={() => setPenDraft(null)}>
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* Bottom Editing Mask indicator */}
      {editingMask && (
        <div className="viewport-hud-bottom">
          <div className="hud-pill" style={{ borderColor: 'rgba(230, 149, 59, 0.55)' }}>
            <span className="hud-label" style={{ color: '#f6b668' }}>
              Mask Edit Mode — White reveals · Black hides
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
