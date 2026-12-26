import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Box, Layers as LayersIcon, Sliders, SlidersHorizontal, Square } from 'lucide-react';
import { TopBar } from './components/TopBar';
import { ToolRail } from './components/ToolRail';
import { Viewport3D } from './components/Viewport3D';
import type { Viewport3DHandle } from './components/Viewport3D';
import { Canvas2D } from './components/Canvas2D';
import { LayersPanel } from './components/LayersPanel';
import { PropertiesPanel } from './components/PropertiesPanel';
import { ScenePanel } from './components/ScenePanel';
import { AssetsModal } from './components/AssetsModal';
import { ExportModal } from './components/ExportModal';
import { getGarmentUVSpec } from './data/uvSpecs';
import { STUDIO_PRESETS } from './data/presets';
import { parseSvgToPathLayers } from './data/svgLibrary';
import type { SvgLibraryItem } from './data/svgLibrary';
import { shapeToBezierNodes } from './editor/bezier';
import { RasterBufferStore, stampBrushStroke } from './editor/brush';
import {
  compositeLayerStack,
  drawLayerContent,
  exportLayersToSvg,
  setOnAssetLoaded,
} from './editor/compositor';
import type { CompositeTargets } from './editor/compositor';
import { HistoryStack } from './editor/history';
import {
  CANVAS_SIZE,
  RASTER_BUFFER_SIZE,
  SURFACE_FINISH_PRESETS,
  createDefaultFill,
  createId,
} from './types/studio';
import type {
  BrushSettings,
  GarmentType,
  ImageLayer,
  Layer,
  LayoutMode,
  PaintLayer,
  PanelId,
  PathLayer,
  ProjectFile,
  SceneSettings,
  SvgLayer,
  ToolId,
} from './types/studio';

function makeTargets(size: number): CompositeTargets {
  const create = () => {
    const c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    return c;
  };
  return { color: create(), roughness: create(), metallic: create(), bump: create() };
}

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function downloadDataUrl(url: string, filename: string): void {
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
}

const DEFAULT_PRESET = STUDIO_PRESETS[0];

type MobileTab = '3d' | '2d' | 'layers' | 'props' | 'scene';

export function App() {
  const [projectName, setProjectName] = useState('Midnight Club Kit');
  const [layout, setLayout] = useState<LayoutMode>('split');
  const [splitRatio, setSplitRatio] = useState(0.5);
  const [inspectorTab, setInspectorTab] = useState<'layers' | 'props' | 'scene'>('layers');
  const [mobileTab, setMobileTab] = useState<MobileTab>('3d');
  const [isMobile, setIsMobile] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.matchMedia('(max-width: 900px)').matches : false
  );
  const [tool, setTool] = useState<ToolId>('select');
  const [fgColor, setFgColor] = useState('#e6953b');
  const [bgColor, setBgColor] = useState('#ffffff');

  const [scene, setScene] = useState<SceneSettings>({
    garment: DEFAULT_PRESET.garment,
    collar: DEFAULT_PRESET.collar,
    fabric: DEFAULT_PRESET.fabric,
    fabricStrength: 0.72,
    baseColor: DEFAULT_PRESET.baseColor,
    lighting: 'studio',
    backdrop: 'studio-grid',
    turntable: false,
    showUVGuides: true,
    showUVLabels: true,
    showBleedMask: true,
    showGrid: true,
    showWireframeUV: false,
    showMeasurements: true,
    showFloorGrid: true,
    paintOn3D: false,
    channelView: 'material',
    textureQuality: 1024,
    mannequinMode: 'matte-white',
    mannequinModel: 'mint',
    showFullKit: true,
    shortsColor: '#f1f3f6',
    socksColor: '#f1f3f6',
    pose: 'a-pose',
    motionPlaying: false,
    motionSpeed: 1.0,
    customMotionName: null,
    clothSim: {
      enabled: true,
      solver: 'nedo-iter',
      iterations: 5,
      stretchStiffness: 20,
      bendStiffness: 0.35,
      friction: 0.6,
      wind: 1.4,
      gravity: 9.81,
    },
  });

  useEffect(() => {
    const mq = window.matchMedia('(max-width: 900px)');
    const onChange = (e: MediaQueryListEvent) => setIsMobile(e.matches);
    setIsMobile(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const [layers, setLayers] = useState<Layer[]>(() => DEFAULT_PRESET.buildLayers());
  const [selectedLayerId, setSelectedLayerId] = useState<string | null>(null);
  const [editingMask, setEditingMask] = useState(false);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);

  const [brush, setBrush] = useState<BrushSettings>({
    size: 46,
    hardness: 0.72,
    opacity: 0.9,
    flow: 0.85,
    spacing: 0.14,
    scatter: 0,
    color: '#e6953b',
    maskPaintValue: 'black',
    symmetryX: false,
  });

  const [showAssets, setShowAssets] = useState(false);
  const [showExport, setShowExport] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [textureVersion, setTextureVersion] = useState(0);
  const [historyTick, setHistoryTick] = useState(0);
  const [cursorInfo, setCursorInfo] = useState<{ x: number; y: number; panel: string | null }>({
    x: 0,
    y: 0,
    panel: null,
  });

  const viewport3DRef = useRef<Viewport3DHandle>(null);
  const storeRef = useRef<RasterBufferStore>(new RasterBufferStore());
  const targetsRef = useRef<CompositeTargets>(makeTargets(1024));
  const historyRef = useRef<HistoryStack>(new HistoryStack());
  const fileInputRef = useRef<HTMLInputElement>(null);
  const projectInputRef = useRef<HTMLInputElement>(null);
  const motionInputRef = useRef<HTMLInputElement>(null);
  const activePaintLayerRef = useRef<string | null>(null);
  const activePaintBackupRef = useRef<{ key: string; snap: HTMLCanvasElement } | null>(null);
  const splitDragRef = useRef<boolean>(false);
  const workAreaRef = useRef<HTMLDivElement>(null);
  const rafCompositeRef = useRef<number | null>(null);
  const pbrDirtyRef = useRef<boolean>(false);
  const is3DPaused = (isMobile && mobileTab !== '3d') || (!isMobile && layout === '2d');
  const is3DPausedRef = useRef(is3DPaused);
  const isMobileRef = useRef(isMobile);
  const layersRef = useRef(layers);
  const sceneRef = useRef(scene);
  is3DPausedRef.current = is3DPaused;
  isMobileRef.current = isMobile;
  layersRef.current = layers;
  sceneRef.current = scene;

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.clearTimeout((showToast as unknown as { _t?: number })._t);
    (showToast as unknown as { _t?: number })._t = window.setTimeout(() => setToast(null), 2200);
  }, []);

  const uvSpec = useMemo(
    () => getGarmentUVSpec(scene.garment, scene.collar),
    [scene.garment, scene.collar]
  );
  const uvSpecRef = useRef(uvSpec);
  uvSpecRef.current = uvSpec;

  // Sync brush color when fgColor changes
  useEffect(() => {
    setBrush((b) => (b.color === fgColor ? b : { ...b, color: fgColor }));
  }, [fgColor]);

  // Select top layer initially
  useEffect(() => {
    if (!selectedLayerId && layers.length > 0) {
      setSelectedLayerId(layers[layers.length - 1].id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Re-composite layer stack into Color + Roughness + Metallic + Bump textures
  const runCompositeNow = useCallback(
    (layersSnapshot: Layer[], baseColor: string, uv: ReturnType<typeof getGarmentUVSpec>, res: 1024 | 2048) => {
      if (is3DPausedRef.current) {
        pbrDirtyRef.current = true;
        const ch = sceneRef.current.channelView;
        const needsColorTarget =
          (ch !== 'material' && ch !== 'color') ||
          layersSnapshot.some((l) => l.visible && (l.mask?.enabled || l.clipToBelow || l.blendMode !== 'normal'));
        if (needsColorTarget) {
          compositeLayerStack(
            layersSnapshot,
            storeRef.current,
            uv,
            baseColor,
            0.88,
            targetsRef.current,
            isMobileRef.current ? 512 : res,
            false
          );
        }
        setTextureVersion((v) => v + 1);
        return;
      }
      pbrDirtyRef.current = false;
      compositeLayerStack(
        layersSnapshot,
        storeRef.current,
        uv,
        baseColor,
        0.88,
        targetsRef.current,
        res,
        true
      );
      setTextureVersion((v) => v + 1);
    },
    []
  );

  // Flush full-resolution PBR composite as soon as the 3D viewport becomes active again
  useEffect(() => {
    if (!is3DPaused && pbrDirtyRef.current) {
      pbrDirtyRef.current = false;
      compositeLayerStack(
        layersRef.current,
        storeRef.current,
        uvSpecRef.current,
        sceneRef.current.baseColor,
        0.88,
        targetsRef.current,
        sceneRef.current.textureQuality,
        true
      );
      setTextureVersion((v) => v + 1);
    }
  }, [is3DPaused]);

  const scheduleComposite = useCallback(() => {
    if (rafCompositeRef.current !== null) return;
    rafCompositeRef.current = requestAnimationFrame(() => {
      rafCompositeRef.current = null;
      runCompositeNow(layersRef.current, sceneRef.current.baseColor, uvSpecRef.current, sceneRef.current.textureQuality);
    });
  }, [runCompositeNow]);

  // Re-composite whenever layers, baseColor, uvSpec, or resolution change
  useEffect(() => {
    scheduleComposite();
  }, [layers, scene.baseColor, uvSpec, scene.textureQuality, scheduleComposite]);

  // Re-composite when async SVG/Bitmap assets finish decoding
  useEffect(() => {
    setOnAssetLoaded(() => {
      runCompositeNow(layersRef.current, sceneRef.current.baseColor, uvSpecRef.current, sceneRef.current.textureQuality);
    });
    return () => setOnAssetLoaded(null);
  }, [runCompositeNow]);

  const pushHistory = useCallback(
    (bufferKeysToSnap: string[] = []) => {
      const buffers = new Map<string, HTMLCanvasElement>();
      for (const k of bufferKeysToSnap) {
        const snap = storeRef.current.snapshotBuffer(k);
        if (snap) buffers.set(k, snap);
      }
      historyRef.current.push({ layers, baseColor: scene.baseColor, buffers });
      setHistoryTick((t) => t + 1);
    },
    [layers, scene.baseColor]
  );

  const handleUndo = useCallback(() => {
    const prev = historyRef.current.undo({ layers, baseColor: scene.baseColor });
    if (!prev) return;
    if (prev.buffers) {
      prev.buffers.forEach((snap, key) => storeRef.current.restoreBuffer(key, snap));
    }
    setLayers(prev.layers);
    setScene((s) => ({ ...s, baseColor: prev.baseColor }));
    setHistoryTick((t) => t + 1);
    showToast('Undo');
  }, [layers, scene.baseColor, showToast]);

  const handleRedo = useCallback(() => {
    const next = historyRef.current.redo({ layers, baseColor: scene.baseColor });
    if (!next) return;
    if (next.buffers) {
      next.buffers.forEach((snap, key) => storeRef.current.restoreBuffer(key, snap));
    }
    setLayers(next.layers);
    setScene((s) => ({ ...s, baseColor: next.baseColor }));
    setHistoryTick((t) => t + 1);
    showToast('Redo');
  }, [layers, scene.baseColor, showToast]);

  const updateLayer = useCallback(
    (id: string, patch: Partial<Layer>, recordHistory = false) => {
      if (recordHistory) pushHistory();
      setLayers((prev) => prev.map((l) => (l.id === id ? ({ ...l, ...patch } as Layer) : l)));
    },
    [pushHistory]
  );

  const createLayer = useCallback(
    (layer: Layer, autoSelect = true) => {
      pushHistory();
      setLayers((prev) => {
        const idx = selectedLayerId ? prev.findIndex((l) => l.id === selectedLayerId) : -1;
        if (idx >= 0) {
          const next = [...prev];
          next.splice(idx + 1, 0, layer);
          return next;
        }
        return [...prev, layer];
      });
      if (autoSelect) {
        setSelectedLayerId(layer.id);
        setEditingMask(false);
        setSelectedNodeId(null);
      }
    },
    [pushHistory, selectedLayerId]
  );

  const handleAddPaintLayer = useCallback(() => {
    const bufKey = createId('buf');
    storeRef.current.getOrCreate(bufKey);
    const layer: PaintLayer = {
      id: createId('paint'),
      name: `Paint Layer ${layers.filter((l) => l.type === 'paint').length + 1}`,
      type: 'paint',
      visible: true,
      locked: false,
      opacity: 1,
      blendMode: 'normal',
      clipToBelow: false,
      finish: { ...SURFACE_FINISH_PRESETS['screen-print'] },
      mask: null,
      bufferKey: bufKey,
    };
    createLayer(layer, true);
    setTool('brush');
    showToast('Created Paint Layer — ready to brush!');
  }, [createLayer, layers, showToast]);

  const handleAddFillLayer = useCallback(() => {
    createLayer(
      {
        id: createId('fill'),
        name: `Fill Layer ${layers.filter((l) => l.type === 'fill').length + 1}`,
        type: 'fill',
        visible: true,
        locked: false,
        opacity: 1,
        blendMode: 'normal',
        clipToBelow: false,
        finish: { ...SURFACE_FINISH_PRESETS.fabric },
        mask: null,
        targetPanel: 'all',
        fill: createDefaultFill(fgColor),
      },
      true
    );
  }, [createLayer, fgColor, layers]);

  const handleToggleMask = useCallback(
    (id: string) => {
      const layer = layers.find((l) => l.id === id);
      if (!layer) return;
      pushHistory();
      if (!layer.mask) {
        const key = createId('mask');
        // White = reveal all initially!
        storeRef.current.getOrCreate(key, '#ffffff');
        updateLayer(id, { mask: { enabled: true, inverted: false, bufferKey: key } }, false);
        setSelectedLayerId(id);
        setEditingMask(true);
        setTool('brush');
        showToast('Added Layer Mask — brush black to hide');
      } else {
        updateLayer(id, { mask: { ...layer.mask, enabled: !layer.mask.enabled } }, false);
      }
    },
    [layers, pushHistory, updateLayer, showToast]
  );

  const handleInvertMask = useCallback(
    (id: string) => {
      const layer = layers.find((l) => l.id === id);
      if (!layer?.mask) return;
      updateLayer(id, { mask: { ...layer.mask, inverted: !layer.mask.inverted } }, true);
    },
    [layers, updateLayer]
  );

  const handleDeleteMask = useCallback(
    (id: string) => {
      updateLayer(id, { mask: null }, true);
      setEditingMask(false);
    },
    [updateLayer]
  );

  const handleDuplicateLayer = useCallback(
    (id: string) => {
      const src = layers.find((l) => l.id === id);
      if (!src) return;
      pushHistory();
      const copy = structuredClone(src);
      copy.id = createId(src.type);
      copy.name = `${src.name} Copy`;
      if (copy.type === 'paint') {
        const newKey = createId('buf');
        storeRef.current.cloneBuffer(src.type === 'paint' ? src.bufferKey : '', newKey);
        copy.bufferKey = newKey;
      }
      if (copy.mask) {
        const newMask = createId('mask');
        storeRef.current.cloneBuffer(copy.mask.bufferKey, newMask);
        copy.mask.bufferKey = newMask;
      }
      if ('transform' in copy) {
        copy.transform = { ...copy.transform, x: copy.transform.x + 24, y: copy.transform.y + 24 };
      }
      setLayers((prev) => {
        const idx = prev.findIndex((l) => l.id === id);
        const next = [...prev];
        next.splice(idx + 1, 0, copy);
        return next;
      });
      setSelectedLayerId(copy.id);
    },
    [layers, pushHistory]
  );

  const handleDeleteLayer = useCallback(
    (id: string) => {
      if (layers.length <= 1) return;
      pushHistory();
      const idx = layers.findIndex((l) => l.id === id);
      const next = layers.filter((l) => l.id !== id);
      setLayers(next);
      setSelectedLayerId(next[Math.max(0, idx - 1)]?.id ?? null);
      setEditingMask(false);
    },
    [layers, pushHistory]
  );

  const handleMergeDown = useCallback(
    (id: string) => {
      const idx = layers.findIndex((l) => l.id === id);
      if (idx <= 0) return;
      const top = layers[idx];
      const bot = layers[idx - 1];
      pushHistory();
      const bufKey = createId('buf');
      const buf = storeRef.current.getOrCreate(bufKey);
      const ctx = buf.getContext('2d')!;
      ctx.clearRect(0, 0, RASTER_BUFFER_SIZE, RASTER_BUFFER_SIZE);
      const drawScaled = (l: Layer) => {
        ctx.save();
        ctx.scale(RASTER_BUFFER_SIZE / CANVAS_SIZE, RASTER_BUFFER_SIZE / CANVAS_SIZE);
        ctx.globalAlpha = l.opacity;
        drawLayerContent(ctx, l, storeRef.current, uvSpec);
        ctx.restore();
      };
      drawScaled(bot);
      drawScaled(top);
      const merged: PaintLayer = {
        id: createId('paint'),
        name: `${top.name} (Merged)`,
        type: 'paint',
        visible: true,
        locked: false,
        opacity: 1,
        blendMode: 'normal',
        clipToBelow: false,
        finish: { ...top.finish },
        mask: null,
        bufferKey: bufKey,
      };
      const next = [...layers];
      next.splice(idx - 1, 2, merged);
      setLayers(next);
      setSelectedLayerId(merged.id);
      showToast('Layers merged');
    },
    [layers, pushHistory, uvSpec, showToast]
  );

  const handleReorderLayer = useCallback(
    (fromIndex: number, toIndex: number) => {
      if (fromIndex === toIndex || fromIndex < 0 || toIndex < 0) return;
      pushHistory();
      setLayers((prev) => {
        const next = [...prev];
        const [item] = next.splice(fromIndex, 1);
        next.splice(toIndex, 0, item);
        return next;
      });
    },
    [pushHistory]
  );

  /** Shared brush stroke handler supporting both 2D Canvas and 3D Raycast UV Painting! */
  const handleBrushStroke = useCallback(
    (
      x0: number,
      y0: number,
      x1: number,
      y1: number,
      phase: 'start' | 'move' | 'end',
      forceBrush = false
    ) => {
      const isEraser = !forceBrush && tool === 'eraser';
      let targetLayerId = activePaintLayerRef.current;

      if (phase === 'start') {
        const sel = layers.find((l) => l.id === selectedLayerId);
        if (editingMask && sel?.mask?.enabled) {
          const snap = storeRef.current.snapshotBuffer(sel.mask.bufferKey);
          if (snap) activePaintBackupRef.current = { key: sel.mask.bufferKey, snap };
          targetLayerId = sel.id;
        } else if (sel?.type === 'paint' && !sel.locked) {
          const snap = storeRef.current.snapshotBuffer(sel.bufferKey);
          if (snap) activePaintBackupRef.current = { key: sel.bufferKey, snap };
          targetLayerId = sel.id;
        } else {
          // Auto-create a paint layer right above so painting NEVER feels blocked!
          const newKey = createId('buf');
          storeRef.current.getOrCreate(newKey);
          const newPaint: PaintLayer = {
            id: createId('paint'),
            name: `Paint Layer ${layers.filter((l) => l.type === 'paint').length + 1}`,
            type: 'paint',
            visible: true,
            locked: false,
            opacity: 1,
            blendMode: 'normal',
            clipToBelow: false,
            finish: { ...SURFACE_FINISH_PRESETS['screen-print'] },
            mask: null,
            bufferKey: newKey,
          };
          setLayers((prev) => [...prev, newPaint]);
          setSelectedLayerId(newPaint.id);
          setEditingMask(false);
          targetLayerId = newPaint.id;
          activePaintBackupRef.current = null;
          showToast('Auto-created Paint Layer');
        }
        activePaintLayerRef.current = targetLayerId;
      }

      if (phase === 'end') {
        if (activePaintBackupRef.current) {
          const b = new Map<string, HTMLCanvasElement>();
          b.set(activePaintBackupRef.current.key, activePaintBackupRef.current.snap);
          historyRef.current.push({ layers, baseColor: scene.baseColor, buffers: b });
          setHistoryTick((t) => t + 1);
          activePaintBackupRef.current = null;
        }
        activePaintLayerRef.current = null;
        return;
      }

      const layer = layers.find((l) => l.id === targetLayerId);
      if (editingMask && layer?.mask?.enabled) {
        const buf = storeRef.current.getOrCreate(layer.mask.bufferKey);
        stampBrushStroke(buf, { x0, y0, x1, y1, brush, isEraser, isMaskTarget: true, uvSpec });
      } else if (layer?.type === 'paint') {
        const buf = storeRef.current.getOrCreate(layer.bufferKey);
        stampBrushStroke(buf, { x0, y0, x1, y1, brush, isEraser, isMaskTarget: false, uvSpec });
      }
      scheduleComposite();
    },
    [brush, editingMask, layers, scene.baseColor, scheduleComposite, selectedLayerId, showToast, tool, uvSpec]
  );

  const handlePaint3DStroke = useCallback(
    (uv0: { u: number; v: number }, uv1: { u: number; v: number }, phase: 'start' | 'move' | 'end') => {
      // Three.js UV (0..1 bottom-left) -> canonical canvas (0..2048 top-left)
      handleBrushStroke(
        uv0.u * CANVAS_SIZE,
        (1 - uv0.v) * CANVAS_SIZE,
        uv1.u * CANVAS_SIZE,
        (1 - uv1.v) * CANVAS_SIZE,
        phase,
        true
      );
    },
    [handleBrushStroke]
  );

  const handleConvertShapeToPath = useCallback(
    (id: string) => {
      const layer = layers.find((l) => l.id === id);
      if (!layer || layer.type !== 'shape') return;
      pushHistory();
      const { nodes, closed } = shapeToBezierNodes(layer);
      const pathLayer: PathLayer = {
        id: layer.id,
        name: `${layer.name} (Path)`,
        type: 'path',
        visible: layer.visible,
        locked: layer.locked,
        opacity: layer.opacity,
        blendMode: layer.blendMode,
        clipToBelow: layer.clipToBelow,
        finish: { ...layer.finish },
        mask: layer.mask,
        nodes,
        closed,
        fill: structuredClone(layer.fill),
        stroke: structuredClone(layer.stroke),
      };
      setLayers((prev) => prev.map((l) => (l.id === id ? pathLayer : l)));
      setTool('node');
      showToast('Converted to editable Bézier Path — drag nodes!');
    },
    [layers, pushHistory, showToast]
  );

  const handleConvertSvgToPaths = useCallback(
    (id: string) => {
      const layer = layers.find((l) => l.id === id);
      if (!layer || layer.type !== 'svg') return;
      const converted = parseSvgToPathLayers(
        layer.markup,
        layer.transform.x,
        layer.transform.y,
        layer.transform.width,
        layer.transform.height,
        layer.name
      );
      if (converted.length === 0) {
        showToast('No convertible paths found in SVG');
        return;
      }
      pushHistory();
      setLayers((prev) => {
        const idx = prev.findIndex((l) => l.id === id);
        const next = [...prev];
        next.splice(idx, 1, ...converted);
        return next;
      });
      setSelectedLayerId(converted[converted.length - 1].id);
      setTool('node');
      showToast(`Split SVG into ${converted.length} editable path layers`);
    },
    [layers, pushHistory, showToast]
  );

  const handleAlignLayerToPanel = useCallback(
    (id: string, panelId: PanelId) => {
      const layer = layers.find((l) => l.id === id);
      if (!layer || !('transform' in layer)) return;
      const p = uvSpec.panels[panelId];
      const yOffset = panelId === 'front' || panelId === 'back' ? -60 : 0;
      updateLayer(
        id,
        { transform: { ...layer.transform, x: p.centerX, y: p.centerY + yOffset } },
        true
      );
    },
    [layers, updateLayer, uvSpec]
  );

  const handleAddSvgFromLibrary = useCallback(
    (item: SvgLibraryItem, targetPanel: PanelId, asPaths: boolean) => {
      const p = uvSpec.panels[targetPanel];
      const size = item.category === 'Stripes' ? 880 : 280;
      if (asPaths) {
        const parsed = parseSvgToPathLayers(item.markup, p.centerX, p.centerY - 40, size, size, item.name);
        if (parsed.length > 0) {
          pushHistory();
          setLayers((prev) => [...prev, ...parsed]);
          setSelectedLayerId(parsed[parsed.length - 1].id);
          setTool('node');
          showToast(`Added ${parsed.length} editable paths`);
          return;
        }
      }
      const newSvg: SvgLayer = {
        id: createId('svg'),
        name: item.name,
        type: 'svg',
        visible: true,
        locked: false,
        opacity: 1,
        blendMode: 'normal',
        clipToBelow: false,
        finish: { ...SURFACE_FINISH_PRESETS[item.category === 'Crests' ? 'metallic-foil' : 'screen-print'] },
        mask: null,
        markup: item.markup,
        tintEnabled: false,
        tintColor: fgColor,
        transform: { x: p.centerX, y: p.centerY - 40, width: size, height: size, rotation: 0 },
      };
      createLayer(newSvg, true);
      setTool('select');
      showToast(`Added ${item.name}`);
    },
    [createLayer, fgColor, pushHistory, showToast, uvSpec]
  );

  const handleFilesImport = useCallback(
    (files: FileList, worldX = uvSpec.panels.front.centerX, worldY = uvSpec.panels.front.centerY - 40) => {
      Array.from(files).forEach((file) => {
        const name = file.name.replace(/\.[^.]+$/, '');
        if (file.type === 'image/svg+xml' || file.name.toLowerCase().endsWith('.svg')) {
          const reader = new FileReader();
          reader.onload = () => {
            const markup = String(reader.result || '');
            const svgLayer: SvgLayer = {
              id: createId('svg'),
              name,
              type: 'svg',
              visible: true,
              locked: false,
              opacity: 1,
              blendMode: 'normal',
              clipToBelow: false,
              finish: { ...SURFACE_FINISH_PRESETS['screen-print'] },
              mask: null,
              markup,
              tintEnabled: false,
              tintColor: fgColor,
              transform: { x: worldX, y: worldY, width: 320, height: 320, rotation: 0 },
            };
            createLayer(svgLayer, true);
            setTool('select');
            showToast(`Imported SVG: ${file.name}`);
          };
          reader.readAsText(file);
        } else if (file.type.startsWith('image/')) {
          const reader = new FileReader();
          reader.onload = () => {
            const src = String(reader.result || '');
            const img = new Image();
            img.onload = () => {
              const maxDim = 420;
              const ratio = img.naturalWidth / Math.max(1, img.naturalHeight);
              const w = ratio >= 1 ? maxDim : maxDim * ratio;
              const h = ratio >= 1 ? maxDim / ratio : maxDim;
              const imgLayer: ImageLayer = {
                id: createId('img'),
                name,
                type: 'image',
                visible: true,
                locked: false,
                opacity: 1,
                blendMode: 'normal',
                clipToBelow: false,
                finish: { ...SURFACE_FINISH_PRESETS['screen-print'] },
                mask: null,
                src,
                naturalWidth: img.naturalWidth,
                naturalHeight: img.naturalHeight,
                transform: { x: worldX, y: worldY, width: w, height: h, rotation: 0 },
              };
              createLayer(imgLayer, true);
              setTool('select');
              showToast(`Imported Image: ${file.name}`);
            };
            img.src = src;
          };
          reader.readAsDataURL(file);
        }
      });
    },
    [createLayer, fgColor, showToast, uvSpec]
  );

  const handleLoadPreset = useCallback(
    (presetId: string) => {
      const preset = STUDIO_PRESETS.find((p) => p.id === presetId);
      if (!preset) return;
      historyRef.current.clear();
      const built = preset.buildLayers();
      for (const l of built) {
        if (l.type === 'paint') storeRef.current.getOrCreate(l.bufferKey);
      }
      setProjectName(preset.name);
      setScene((s) => ({
        ...s,
        garment: preset.garment,
        collar: preset.collar,
        fabric: preset.fabric,
        baseColor: preset.baseColor,
        showFullKit:
          preset.showFullKit ??
          (preset.garment === 'soccer-jersey' || preset.garment === 'long-sleeve'),
      }));
      setLayers(built);
      setSelectedLayerId(built[built.length - 1]?.id ?? null);
      setEditingMask(false);
      setHistoryTick((t) => t + 1);
      showToast(`Loaded "${preset.name}"`);
    },
    [showToast]
  );

  // Exports
  const handleExportTexturePng = useCallback(
    (res: 1024 | 2048 | 4096) => {
      const tempTargets = makeTargets(res);
      compositeLayerStack(layers, storeRef.current, uvSpec, scene.baseColor, 0.88, tempTargets, res, false);
      tempTargets.color.toBlob((blob) => {
        if (blob) downloadBlob(blob, `${projectName.toLowerCase().replace(/\s+/g, '-')}-uv-${res}.png`);
      }, 'image/png');
      showToast(`Exported ${res}px UV texture PNG`);
    },
    [layers, projectName, scene.baseColor, showToast, uvSpec]
  );

  const handleExportSvg = useCallback(() => {
    const svg = exportLayersToSvg(layers, storeRef.current, uvSpec, scene.baseColor);
    downloadBlob(
      new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }),
      `${projectName.toLowerCase().replace(/\s+/g, '-')}-design.svg`
    );
    showToast('Exported composite SVG');
  }, [layers, projectName, scene.baseColor, showToast, uvSpec]);

  const handleExport3DSnapshot = useCallback(
    (transparent: boolean) => {
      const url = viewport3DRef.current?.captureSnapshot(transparent);
      if (!url) return;
      downloadDataUrl(url, `${projectName.toLowerCase().replace(/\s+/g, '-')}-3d-mockup.png`);
      showToast('Exported 3D mockup snapshot');
    },
    [projectName, showToast]
  );

  const handleExportGLB = useCallback(() => {
    viewport3DRef.current?.exportGLB(`${projectName.toLowerCase().replace(/\s+/g, '-')}.glb`);
    showToast('Exporting 3D GLB model…');
  }, [projectName, showToast]);

  const handleSaveProjectJson = useCallback(() => {
    const keys: string[] = [];
    for (const l of layers) {
      if (l.type === 'paint') keys.push(l.bufferKey);
      if (l.mask) keys.push(l.mask.bufferKey);
    }
    const proj: ProjectFile = {
      version: 1,
      name: projectName,
      scene,
      layers,
      paintBuffers: storeRef.current.serialize(keys),
    };
    downloadBlob(
      new Blob([JSON.stringify(proj)], { type: 'application/json' }),
      `${projectName.toLowerCase().replace(/\s+/g, '-')}.loom.json`
    );
    showToast('Saved project file');
  }, [layers, projectName, scene, showToast]);

  const handleOpenProjectFile = useCallback(
    async (file: File) => {
      try {
        const text = await file.text();
        const proj = JSON.parse(text) as ProjectFile;
        await storeRef.current.loadFromDataUrls(proj.paintBuffers || {});
        setProjectName(proj.name || 'Imported Project');
        setScene((prev) => ({
          ...prev,
          ...proj.scene,
          mannequinModel: proj.scene.mannequinModel ?? 'mint',
          clothSim: proj.scene.clothSim ?? prev.clothSim,
        }));
        setLayers(proj.layers);
        setSelectedLayerId(proj.layers[proj.layers.length - 1]?.id ?? null);
        historyRef.current.clear();
        setHistoryTick((t) => t + 1);
        showToast(`Opened "${proj.name}"`);
      } catch {
        showToast('Could not parse project file');
      }
    },
    [showToast]
  );

  // Global Studio Keyboard Shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) return;

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
        return;
      }

      const key = e.key.toLowerCase();
      if (key === 'v') setTool('select');
      else if (key === 'a') setTool('node');
      else if (key === 'p') setTool('pen');
      else if (key === 'b') setTool('brush');
      else if (key === 'e') setTool('eraser');
      else if (key === 'g') setTool('fill');
      else if (key === 'u') setTool('rect');
      else if (key === 't') setTool('text');
      else if (key === 'i') setTool('eyedropper');
      else if (key === 'h') setTool('hand');
      else if (key === 'x') {
        setFgColor(bgColor);
        setBgColor(fgColor);
      } else if (key === '[') setBrush((b) => ({ ...b, size: Math.max(4, b.size - 8) }));
      else if (key === ']') setBrush((b) => ({ ...b, size: Math.min(240, b.size + 8) }));
      else if ((key === 'delete' || key === 'backspace') && tool !== 'node' && selectedLayerId) {
        handleDeleteLayer(selectedLayerId);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [bgColor, fgColor, handleDeleteLayer, handleRedo, handleUndo, selectedLayerId, tool]);

  // Split Divider Drag
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!splitDragRef.current || !workAreaRef.current) return;
      const rect = workAreaRef.current.getBoundingClientRect();
      const next = (e.clientX - rect.left) / rect.width;
      setSplitRatio(Math.max(0.24, Math.min(0.76, next)));
    };
    const onUp = () => {
      splitDragRef.current = false;
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, []);

  const selectedLayer = layers.find((l) => l.id === selectedLayerId) || null;
  void historyTick;

  const show3D = isMobile ? mobileTab === '3d' : layout !== '2d';
  const show2D = isMobile ? mobileTab === '2d' : layout !== '3d';
  const showInspector = isMobile ? mobileTab === 'layers' || mobileTab === 'props' || mobileTab === 'scene' : true;
  const effectiveInspectorTab = isMobile
    ? mobileTab === 'layers' || mobileTab === 'props' || mobileTab === 'scene'
      ? mobileTab
      : inspectorTab
    : inspectorTab;

  const handleMobileTab = (tab: MobileTab) => {
    setMobileTab(tab);
    if (tab === 'layers' || tab === 'props' || tab === 'scene') {
      setInspectorTab(tab);
    }
  };

  const toolHints: Record<ToolId, string> = {
    select: 'Click to select · Drag handles to scale/rotate · Alt disables snap',
    node: 'Drag anchors or handles · Click curve to insert node · Double-click toggles smooth',
    pen: 'Click for corner · Drag for Bézier curve · Click first anchor or Enter to close',
    brush: 'Drag to paint on active layer (or 3D shirt!) · [ / ] brush size · Sym X mirrors',
    eraser: 'Drag to erase pixels or hide mask area · [ / ] size',
    rect: 'Drag to draw rectangle · Shift for square · Convert to Path in Properties',
    ellipse: 'Drag to draw ellipse · Shift for circle',
    polygon: 'Drag to draw polygon · Adjust sides in Properties',
    star: 'Drag to draw star badge · Adjust points & inner ratio in Properties',
    line: 'Drag to draw stroke line',
    chevron: 'Drag to draw athletic chevron band',
    text: 'Click canvas to place editable arched jersey typography',
    fill: 'Click a garment UV panel to fill with foreground color',
    eyedropper: 'Click any visible color on the 2D canvas to sample',
    hand: 'Drag to pan · Mouse wheel zooms toward cursor',
  };

  return (
    <div className="studio-shell">
      <TopBar
        projectName={projectName}
        layout={layout}
        garment={scene.garment}
        canUndo={historyRef.current.canUndo()}
        canRedo={historyRef.current.canRedo()}
        onChangeName={setProjectName}
        onChangeLayout={setLayout}
        onChangeGarment={(g: GarmentType) => setScene((s) => ({ ...s, garment: g }))}
        onLoadPreset={handleLoadPreset}
        onUndo={handleUndo}
        onRedo={handleRedo}
        onOpenProject={() => projectInputRef.current?.click()}
        onOpenExport={() => setShowExport(true)}
      />

      <main className="studio-workspace">
        <ToolRail
          activeTool={tool}
          fgColor={fgColor}
          bgColor={bgColor}
          mobileHidden={isMobile && mobileTab !== '2d'}
          onSelectTool={(t) => {
            setTool(t);
            if (!isMobile && (t === 'brush' || t === 'eraser')) setInspectorTab('layers');
          }}
          onChangeFg={setFgColor}
          onChangeBg={setBgColor}
          onSwapColors={() => {
            setFgColor(bgColor);
            setBgColor(fgColor);
          }}
          onOpenSvgLibrary={() => setShowAssets(true)}
          onTriggerUpload={() => fileInputRef.current?.click()}
        />

        <div
          ref={workAreaRef}
          className="viewports-area"
          style={{ display: show3D || show2D ? 'flex' : 'none' }}
        >
          <div
            style={{
              flex: !isMobile && layout === 'split' ? `0 0 ${splitRatio * 100}%` : '1 1 100%',
              display: show3D ? 'flex' : 'none',
              minWidth: 0,
              minHeight: 0,
            }}
          >
            <Viewport3D
              ref={viewport3DRef}
              scene={scene}
              textureTargets={targetsRef.current}
              textureVersion={textureVersion}
              paused={is3DPaused}
              onUpdateScene={(patch) => setScene((s) => ({ ...s, ...patch }))}
              onPaint3DStroke={handlePaint3DStroke}
              onTriggerMotionUpload={() => motionInputRef.current?.click()}
              onNotify={showToast}
            />
          </div>

          {!isMobile && layout === 'split' && (
            <div
              className="split-handle"
              onMouseDown={() => {
                splitDragRef.current = true;
              }}
              title="Drag to resize 3D / 2D viewports"
            />
          )}

          {show2D && (
            <div style={{ flex: isMobile ? '1 1 100%' : '1 1 0%', display: 'flex', minWidth: 0, minHeight: 0 }}>
              <Canvas2D
                layers={layers}
                selectedLayerId={selectedLayerId}
                editingMask={editingMask}
                tool={tool}
                brush={brush}
                foregroundColor={fgColor}
                scene={scene}
                uvSpec={uvSpec}
                store={storeRef.current}
                textureTargets={targetsRef.current}
                textureVersion={textureVersion}
                selectedNodeId={selectedNodeId}
                isMobile={isMobile}
                is3DPaused={is3DPaused}
                onSelectLayer={(id) => {
                  setSelectedLayerId(id);
                  setEditingMask(false);
                }}
                onSelectNode={setSelectedNodeId}
                onUpdateLayer={updateLayer}
                onCreateLayer={createLayer}
                onBrushStroke={handleBrushStroke}
                onSampleColor={(hex) => {
                  setFgColor(hex);
                  setTool('brush');
                  showToast(`Sampled ${hex}`);
                }}
                onUpdateScene={(patch) => setScene((s) => ({ ...s, ...patch }))}
                onDropFiles={handleFilesImport}
                onCursorMove={(x, y, panel) => {
                  if (!isMobile) setCursorInfo({ x: Math.round(x), y: Math.round(y), panel });
                }}
                onBeginHistoryBatch={() => pushHistory()}
              />
            </div>
          )}
        </div>

        {/* Right Substance-style Studio Inspector (full-width pane on mobile tab) */}
        {showInspector && (
          <aside className="inspector" aria-label="Studio inspector">
            <div className="inspector-tabs">
              <button
                id="tab-layers"
                className={`inspector-tab ${effectiveInspectorTab === 'layers' ? 'active' : ''}`}
                onClick={() => setInspectorTab('layers')}
              >
                <LayersIcon size={12} /> Layers
              </button>
              <button
                id="tab-props"
                className={`inspector-tab ${effectiveInspectorTab === 'props' ? 'active' : ''}`}
                onClick={() => setInspectorTab('props')}
              >
                <SlidersHorizontal size={12} /> Props
              </button>
              <button
                id="tab-scene"
                className={`inspector-tab ${effectiveInspectorTab === 'scene' ? 'active' : ''}`}
                onClick={() => setInspectorTab('scene')}
              >
                <Sliders size={12} /> Scene
              </button>
            </div>

            {effectiveInspectorTab === 'layers' && (
              <>
                <LayersPanel
                  layers={layers}
                  selectedLayerId={selectedLayerId}
                  editingMask={editingMask}
                  store={storeRef.current}
                  uvSpec={uvSpec}
                  textureVersion={textureVersion}
                  onSelectLayer={(id, editMask = false) => {
                    setSelectedLayerId(id);
                    setEditingMask(editMask);
                  }}
                  onUpdateLayer={updateLayer}
                  onAddPaintLayer={handleAddPaintLayer}
                  onAddFillLayer={handleAddFillLayer}
                  onToggleMask={handleToggleMask}
                  onInvertMask={handleInvertMask}
                  onDeleteMask={handleDeleteMask}
                  onDuplicateLayer={handleDuplicateLayer}
                  onDeleteLayer={handleDeleteLayer}
                  onMergeDown={handleMergeDown}
                  onReorderLayer={handleReorderLayer}
                />
                <div className="layers-split-props">
                  <PropertiesPanel
                    tool={tool}
                    brush={brush}
                    editingMask={editingMask}
                    layer={selectedLayer}
                    selectedNodeId={selectedNodeId}
                    uvSpec={uvSpec}
                    onUpdateBrush={(p) => setBrush((b) => ({ ...b, ...p }))}
                    onUpdateLayer={updateLayer}
                    onConvertShapeToPath={handleConvertShapeToPath}
                    onConvertSvgToPaths={handleConvertSvgToPaths}
                    onClearPaintLayer={(id) => {
                      const l = layers.find((x) => x.id === id);
                      if (l?.type === 'paint') {
                        pushHistory([l.bufferKey]);
                        storeRef.current.clear(l.bufferKey);
                        scheduleComposite();
                        showToast('Cleared paint layer');
                      }
                    }}
                    onAlignLayerToPanel={handleAlignLayerToPanel}
                    onSelectNode={setSelectedNodeId}
                    compact
                  />
                </div>
              </>
            )}

            {effectiveInspectorTab === 'props' && (
              <div className="inspector-scroll">
                <PropertiesPanel
                  tool={tool}
                  brush={brush}
                  editingMask={editingMask}
                  layer={selectedLayer}
                  selectedNodeId={selectedNodeId}
                  uvSpec={uvSpec}
                  onUpdateBrush={(p) => setBrush((b) => ({ ...b, ...p }))}
                  onUpdateLayer={updateLayer}
                  onConvertShapeToPath={handleConvertShapeToPath}
                  onConvertSvgToPaths={handleConvertSvgToPaths}
                  onClearPaintLayer={(id) => {
                    const l = layers.find((x) => x.id === id);
                    if (l?.type === 'paint') {
                      pushHistory([l.bufferKey]);
                      storeRef.current.clear(l.bufferKey);
                      scheduleComposite();
                      showToast('Cleared paint layer');
                    }
                  }}
                  onAlignLayerToPanel={handleAlignLayerToPanel}
                  onSelectNode={setSelectedNodeId}
                />
              </div>
            )}

            {effectiveInspectorTab === 'scene' && (
              <ScenePanel
                scene={scene}
                onUpdateScene={(p) => setScene((s) => ({ ...s, ...p }))}
                onTriggerMotionUpload={() => motionInputRef.current?.click()}
                onResetCloth={() => {
                  viewport3DRef.current?.resetCloth();
                  showToast('Cloth drape reset');
                }}
              />
            )}
          </aside>
        )}
      </main>

      <nav className="mobile-bottom-nav" aria-label="Studio sections">
        <button
          id="mobile-tab-3d"
          className={`mobile-nav-btn ${mobileTab === '3d' ? 'active' : ''}`}
          onClick={() => handleMobileTab('3d')}
        >
          <Box size={16} />
          <span>3D</span>
        </button>
        <button
          id="mobile-tab-2d"
          className={`mobile-nav-btn ${mobileTab === '2d' ? 'active' : ''}`}
          onClick={() => handleMobileTab('2d')}
        >
          <Square size={16} />
          <span>2D UV</span>
        </button>
        <button
          id="mobile-tab-layers"
          className={`mobile-nav-btn ${mobileTab === 'layers' ? 'active' : ''}`}
          onClick={() => handleMobileTab('layers')}
        >
          <LayersIcon size={16} />
          <span>Layers</span>
        </button>
        <button
          id="mobile-tab-props"
          className={`mobile-nav-btn ${mobileTab === 'props' ? 'active' : ''}`}
          onClick={() => handleMobileTab('props')}
        >
          <SlidersHorizontal size={16} />
          <span>Props</span>
        </button>
        <button
          id="mobile-tab-scene"
          className={`mobile-nav-btn ${mobileTab === 'scene' ? 'active' : ''}`}
          onClick={() => handleMobileTab('scene')}
        >
          <Sliders size={16} />
          <span>Scene</span>
        </button>
      </nav>

      <footer className="statusbar">
        <div className="statusbar-group">
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <span
              className="status-dot"
              style={is3DPaused ? { background: '#f59e0b', boxShadow: '0 0 6px rgba(245, 158, 11, 0.7)' } : undefined}
            />{' '}
            {is3DPaused ? '3D PAUSED' : 'LIVE SYNC'}
          </span>
          <span className="status-hint">{toolHints[tool]}</span>
        </div>
        <div className="statusbar-group">
          <span>{cursorInfo.panel ?? 'Canvas'}</span>
          <span>
            {cursorInfo.x}, {cursorInfo.y}
          </span>
          <span>{layers.length} layers</span>
          <span>{scene.textureQuality}px</span>
        </div>
      </footer>

      {/* Hidden File Inputs */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".svg,image/svg+xml,image/png,image/jpeg,image/webp"
        multiple
        style={{ display: 'none' }}
        onChange={(e) => {
          if (e.target.files?.length) handleFilesImport(e.target.files);
          e.target.value = '';
        }}
      />
      <input
        ref={projectInputRef}
        type="file"
        accept=".json,.loom.json"
        style={{ display: 'none' }}
        onChange={(e) => {
          if (e.target.files?.[0]) handleOpenProjectFile(e.target.files[0]);
          e.target.value = '';
        }}
      />
      <input
        ref={motionInputRef}
        type="file"
        accept=".fbx,.glb,.gltf"
        style={{ display: 'none' }}
        onChange={(e) => {
          if (e.target.files?.[0]) {
            void viewport3DRef.current?.importMotionFile(e.target.files[0]);
          }
          e.target.value = '';
        }}
      />

      {showAssets && (
        <AssetsModal
          onClose={() => setShowAssets(false)}
          onAddSvg={handleAddSvgFromLibrary}
          onUploadFile={() => fileInputRef.current?.click()}
        />
      )}

      {showExport && (
        <ExportModal
          projectName={projectName}
          onClose={() => setShowExport(false)}
          onExportTexturePng={handleExportTexturePng}
          onExportSvg={handleExportSvg}
          onExport3DSnapshot={handleExport3DSnapshot}
          onExportGLB={handleExportGLB}
          onSaveProjectJson={handleSaveProjectJson}
        />
      )}

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}

export default App;
