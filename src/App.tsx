import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Box, Layers as LayersIcon, Scissors, Sliders, SlidersHorizontal, Square } from 'lucide-react';
import { TopBar } from './components/TopBar';
import { ToolRail } from './components/ToolRail';
import { Viewport3D } from './components/Viewport3D';
import type { Viewport3DHandle } from './components/Viewport3D';
import { Canvas2D } from './components/Canvas2D';
import { PatternTable2D } from './components/PatternTable2D';
import { InspectorDetails } from './components/InspectorDetails';
import { LayersPanel } from './components/LayersPanel';
import { PropertiesPanel } from './components/PropertiesPanel';
import { ScenePanel } from './components/ScenePanel';
import { AssetsModal } from './components/AssetsModal';
import { ExportModal } from './components/ExportModal';
import { buildGarmentPattern } from './editor/patternEngine';
import { exportPatternToDXF, exportPatternToOBJ, exportPatternToPDF } from './editor/patternExport';
import { LIVEDRAPE_FABRICS, fabricToClothSettings } from './types/pattern';
import type {
  AppTheme,
  FabricCustomState,
  PatternSelection,
  PatternUnit,
  SewingPatternDoc,
  SimMeshDensity,
  SimStatus,
  Workspace2DMode,
} from './types/pattern';
import { getGarmentUVSpec } from './data/uvSpecs';
import { getBottomUVSpec } from './data/bottomSpecs';
import { buildDefaultBottomLayers, STUDIO_PRESETS } from './data/presets';
import { parseSvgToPathLayers } from './data/svgLibrary';
import type { SvgLibraryItem } from './data/svgLibrary';
import { shapeToBezierNodes } from './editor/bezier';
import { RasterBufferStore, stampBrushStroke } from './editor/brush';
import { bakeMirroredLayer, createMirroredCloneLayer } from './editor/mirror';
import type { ClientGPUInfo } from './three/gpuAccelerator';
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
  GarmentSlot,
  GarmentType,
  GarmentUVSpec,
  ImageLayer,
  Layer,
  LayoutMode,
  MirrorMode,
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
const DEFAULT_BOTTOM = DEFAULT_PRESET.bottomGarment ?? 'athletic-shorts';
const DEFAULT_BOTTOM_COLOR = DEFAULT_PRESET.bottomBaseColor ?? '#132038';

type MobileTab = '3d' | '2d' | 'details' | 'layers' | 'props' | 'scene';

export function App() {
  const [projectName, setProjectName] = useState('Midnight Club Kit');
  const [layout, setLayout] = useState<LayoutMode>('split');
  const [splitRatio, setSplitRatio] = useState(0.5);
  const [inspectorTab, setInspectorTab] = useState<'details' | 'layers' | 'props' | 'scene'>('details');
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [theme, setTheme] = useState<AppTheme>('light');
  const [unit, setUnit] = useState<PatternUnit>('mm');
  const [workspace2DMode, setWorkspace2DMode] = useState<Workspace2DMode>('pattern');
  const [meshDensity, setMeshDensity] = useState<SimMeshDensity>('standard');
  const [simStatus, setSimStatus] = useState<SimStatus>('settled');
  const [patternSelection, setPatternSelection] = useState<PatternSelection>({ kind: 'none' });
  const [fabricState, setFabricState] = useState<FabricCustomState>(() => {
    const def = LIVEDRAPE_FABRICS[0];
    return {
      presetId: def.id,
      weightGsm: def.weightGsm,
      stretch: def.stretch,
      stiffness: def.stiffness,
      grip: def.grip,
      thicknessMm: def.thicknessMm,
      roughness: def.roughness,
      metalness: def.metalness,
      opacity: def.opacity,
      color: DEFAULT_PRESET.baseColor,
    };
  });
  const [mobileTab, setMobileTab] = useState<MobileTab>('3d');
  const [isMobile, setIsMobile] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.matchMedia('(max-width: 900px)').matches : false
  );
  const [tool, setTool] = useState<ToolId>('select');
  const [fgColor, setFgColor] = useState('#e6953b');
  const [bgColor, setBgColor] = useState('#ffffff');

  const [scene, setScene] = useState<SceneSettings>({
    activeSlot: 'top',
    garment: DEFAULT_PRESET.garment,
    collar: DEFAULT_PRESET.collar,
    fabric: DEFAULT_PRESET.fabric,
    fabricStrength: 0.72,
    baseColor: DEFAULT_PRESET.baseColor,
    bottomGarment: DEFAULT_BOTTOM,
    bottomFabric: DEFAULT_PRESET.bottomFabric ?? 'athletic-mesh',
    bottomBaseColor: DEFAULT_BOTTOM_COLOR,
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
    bodyType: 'neutral',
    showFullKit: DEFAULT_BOTTOM !== 'none',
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
    mirrorEditMode: 'off',
    gpuMode: 'auto',
    smoothRigging: true,
    showSkeleton: false,
    motionPrompt: '',
  });
  const [gpuInfo, setGpuInfo] = useState<ClientGPUInfo | null>(null);
  const [liveFps, setLiveFps] = useState(0);
  const [motionProgress, setMotionProgress] = useState({
    current: 0,
    duration: 1,
    normalized: 0,
    activeStageLabel: null as string | null,
  });
  const [activeBackends, setActiveBackends] = useState({ top: 'xpbd-cpu', bottom: 'xpbd-cpu' });
  const lastMirrorModeRef = useRef<MirrorMode>('panel-x');

  useEffect(() => {
    const mq = window.matchMedia('(max-width: 900px)');
    const onChange = (e: MediaQueryListEvent) => setIsMobile(e.matches);
    setIsMobile(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const [layers, setLayers] = useState<Layer[]>(() => DEFAULT_PRESET.buildLayers());
  const [bottomLayers, setBottomLayers] = useState<Layer[]>(() =>
    DEFAULT_PRESET.buildBottomLayers
      ? DEFAULT_PRESET.buildBottomLayers()
      : buildDefaultBottomLayers(DEFAULT_BOTTOM, DEFAULT_BOTTOM_COLOR)
  );
  const [selectedLayerId, setSelectedLayerId] = useState<string | null>(null);
  const [selectedBottomLayerId, setSelectedBottomLayerId] = useState<string | null>(null);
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
  const [bottomTextureVersion, setBottomTextureVersion] = useState(0);
  const [historyTick, setHistoryTick] = useState(0);
  const [cursorInfo, setCursorInfo] = useState<{ x: number; y: number; panel: string | null }>({
    x: 0,
    y: 0,
    panel: null,
  });

  const hasBottom = scene.bottomGarment !== 'none';
  const activeSlot: GarmentSlot = scene.activeSlot === 'bottom' && hasBottom ? 'bottom' : 'top';
  const activeLayers = activeSlot === 'bottom' ? bottomLayers : layers;
  const activeSelectedLayerId = activeSlot === 'bottom' ? selectedBottomLayerId : selectedLayerId;

  const viewport3DRef = useRef<Viewport3DHandle>(null);
  const storeRef = useRef<RasterBufferStore>(new RasterBufferStore());
  const targetsRef = useRef<CompositeTargets>(makeTargets(1024));
  const bottomTargetsRef = useRef<CompositeTargets>(makeTargets(1024));
  const historyRef = useRef<HistoryStack>(new HistoryStack());
  const bottomHistoryRef = useRef<HistoryStack>(new HistoryStack());
  const fileInputRef = useRef<HTMLInputElement>(null);
  const projectInputRef = useRef<HTMLInputElement>(null);
  const motionInputRef = useRef<HTMLInputElement>(null);
  const activePaintLayerRef = useRef<string | null>(null);
  const activePaintSlotRef = useRef<GarmentSlot>('top');
  const activePaintBackupRef = useRef<{ key: string; snap: HTMLCanvasElement } | null>(null);
  const splitDragRef = useRef<boolean>(false);
  const workAreaRef = useRef<HTMLDivElement>(null);
  const rafCompositeRef = useRef<number | null>(null);
  const bottomRafCompositeRef = useRef<number | null>(null);
  const pbrDirtyRef = useRef<boolean>(false);
  const bottomPbrDirtyRef = useRef<boolean>(false);
  const is3DPaused = (isMobile && mobileTab !== '3d') || (!isMobile && layout === '2d');
  const is3DPausedRef = useRef(is3DPaused);
  const isMobileRef = useRef(isMobile);
  const layersRef = useRef(layers);
  const bottomLayersRef = useRef(bottomLayers);
  const selectedLayerIdRef = useRef(selectedLayerId);
  const selectedBottomLayerIdRef = useRef(selectedBottomLayerId);
  const activeSlotRef = useRef<GarmentSlot>(activeSlot);
  const sceneRef = useRef(scene);
  is3DPausedRef.current = is3DPaused;
  isMobileRef.current = isMobile;
  layersRef.current = layers;
  bottomLayersRef.current = bottomLayers;
  selectedLayerIdRef.current = selectedLayerId;
  selectedBottomLayerIdRef.current = selectedBottomLayerId;
  activeSlotRef.current = activeSlot;
  sceneRef.current = scene;

  const activeHistoryRef = activeSlot === 'bottom' ? bottomHistoryRef : historyRef;
  const activeTargets = activeSlot === 'bottom' ? bottomTargetsRef.current : targetsRef.current;
  const activeTextureVersion = activeSlot === 'bottom' ? bottomTextureVersion : textureVersion;

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.clearTimeout((showToast as unknown as { _t?: number })._t);
    (showToast as unknown as { _t?: number })._t = window.setTimeout(() => setToast(null), 2200);
  }, []);

  const topUvSpec = useMemo(
    () => getGarmentUVSpec(scene.garment, scene.collar),
    [scene.garment, scene.collar]
  );
  const bottomUvSpec = useMemo(
    () => getBottomUVSpec(scene.bottomGarment),
    [scene.bottomGarment]
  );
  const uvSpec = activeSlot === 'bottom' ? bottomUvSpec : topUvSpec;
  const topUvSpecRef = useRef(topUvSpec);
  const bottomUvSpecRef = useRef(bottomUvSpec);
  topUvSpecRef.current = topUvSpec;
  bottomUvSpecRef.current = bottomUvSpec;

  // Sync brush color when fgColor changes
  useEffect(() => {
    setBrush((b) => (b.color === fgColor ? b : { ...b, color: fgColor }));
  }, [fgColor]);

  // Select top layer initially
  useEffect(() => {
    if (!selectedLayerId && layers.length > 0) {
      setSelectedLayerId(layers[layers.length - 1].id);
    }
    if (!selectedBottomLayerId && bottomLayers.length > 0) {
      setSelectedBottomLayerId(bottomLayers[bottomLayers.length - 1].id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Re-composite layer stack into Color + Roughness + Metallic + Bump textures for either slot
  const runCompositeForSlot = useCallback(
    (
      slot: GarmentSlot,
      layersSnapshot: Layer[],
      baseColor: string,
      uv: GarmentUVSpec,
      res: 1024 | 2048
    ) => {
      const target = slot === 'bottom' ? bottomTargetsRef.current : targetsRef.current;
      const dirtyRef = slot === 'bottom' ? bottomPbrDirtyRef : pbrDirtyRef;
      const bumpVersion = slot === 'bottom' ? setBottomTextureVersion : setTextureVersion;

      if (is3DPausedRef.current) {
        dirtyRef.current = true;
        if (slot !== activeSlotRef.current) {
          bumpVersion((v) => v + 1);
          return;
        }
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
            target,
            isMobileRef.current ? 512 : res,
            false
          );
        }
        bumpVersion((v) => v + 1);
        return;
      }
      dirtyRef.current = false;
      compositeLayerStack(
        layersSnapshot,
        storeRef.current,
        uv,
        baseColor,
        0.88,
        target,
        res,
        true
      );
      bumpVersion((v) => v + 1);
    },
    []
  );

  // Flush full-resolution PBR composite as soon as the 3D viewport becomes active again
  useEffect(() => {
    if (!is3DPaused) {
      if (pbrDirtyRef.current) {
        pbrDirtyRef.current = false;
        compositeLayerStack(
          layersRef.current,
          storeRef.current,
          topUvSpecRef.current,
          sceneRef.current.baseColor,
          0.88,
          targetsRef.current,
          sceneRef.current.textureQuality,
          true
        );
        setTextureVersion((v) => v + 1);
      }
      if (bottomPbrDirtyRef.current) {
        bottomPbrDirtyRef.current = false;
        compositeLayerStack(
          bottomLayersRef.current,
          storeRef.current,
          bottomUvSpecRef.current,
          sceneRef.current.bottomBaseColor,
          0.88,
          bottomTargetsRef.current,
          sceneRef.current.textureQuality,
          true
        );
        setBottomTextureVersion((v) => v + 1);
      }
    }
  }, [is3DPaused]);

  const scheduleCompositeForSlot = useCallback(
    (slot: GarmentSlot) => {
      const ref = slot === 'bottom' ? bottomRafCompositeRef : rafCompositeRef;
      if (ref.current !== null) return;
      ref.current = requestAnimationFrame(() => {
        ref.current = null;
        if (slot === 'bottom') {
          runCompositeForSlot(
            'bottom',
            bottomLayersRef.current,
            sceneRef.current.bottomBaseColor,
            bottomUvSpecRef.current,
            sceneRef.current.textureQuality
          );
        } else {
          runCompositeForSlot(
            'top',
            layersRef.current,
            sceneRef.current.baseColor,
            topUvSpecRef.current,
            sceneRef.current.textureQuality
          );
        }
      });
    },
    [runCompositeForSlot]
  );

  const scheduleComposite = useCallback(() => {
    scheduleCompositeForSlot(activeSlotRef.current);
  }, [scheduleCompositeForSlot]);

  // Re-composite top whenever top layers, baseColor, topUvSpec, or resolution change
  useEffect(() => {
    scheduleCompositeForSlot('top');
  }, [layers, scene.baseColor, topUvSpec, scene.textureQuality, scheduleCompositeForSlot]);

  // Re-composite bottom whenever bottom layers, bottomBaseColor, bottomUvSpec, or resolution change
  useEffect(() => {
    if (scene.bottomGarment === 'none') return;
    scheduleCompositeForSlot('bottom');
  }, [bottomLayers, scene.bottomBaseColor, bottomUvSpec, scene.bottomGarment, scene.textureQuality, scheduleCompositeForSlot]);

  // Re-composite when async SVG/Bitmap assets finish decoding
  useEffect(() => {
    setOnAssetLoaded(() => {
      runCompositeForSlot('top', layersRef.current, sceneRef.current.baseColor, topUvSpecRef.current, sceneRef.current.textureQuality);
      if (sceneRef.current.bottomGarment !== 'none') {
        runCompositeForSlot('bottom', bottomLayersRef.current, sceneRef.current.bottomBaseColor, bottomUvSpecRef.current, sceneRef.current.textureQuality);
      }
    });
    return () => setOnAssetLoaded(null);
  }, [runCompositeForSlot]);

  const handleUpdateScene = useCallback((patch: Partial<SceneSettings>) => {
    setScene((s) => {
      const next = { ...s, ...patch };
      if (patch.bottomGarment === 'none') {
        next.activeSlot = 'top';
        next.showFullKit = false;
      } else if (patch.bottomGarment) {
        next.showFullKit = true;
      }
      if (patch.mirrorEditMode && patch.mirrorEditMode !== 'off') {
        lastMirrorModeRef.current = patch.mirrorEditMode;
      }
      return next;
    });
    if (patch.mirrorEditMode !== undefined) {
      const symOn = patch.mirrorEditMode !== 'off';
      setBrush((b) => (b.symmetryX === symOn ? b : { ...b, symmetryX: symOn }));
    }
  }, []);

  const handleToggleLayerMirror = useCallback(
    (id: string) => {
      const isBottom = activeSlotRef.current === 'bottom';
      const curLayers = isBottom ? bottomLayersRef.current : layersRef.current;
      const setTarget = isBottom ? setBottomLayers : setLayers;
      const layer = curLayers.find((l) => l.id === id);
      if (!layer) return;
      const fallbackMode =
        sceneRef.current.mirrorEditMode !== 'off'
          ? sceneRef.current.mirrorEditMode
          : lastMirrorModeRef.current !== 'off'
          ? lastMirrorModeRef.current
          : 'panel-x';
      const nextMode: MirrorMode = layer.mirror && layer.mirror !== 'off' ? 'off' : fallbackMode;
      const buffers: string[] = [];
      if (layer.type === 'paint') buffers.push(layer.bufferKey);
      const snapMap = new Map<string, HTMLCanvasElement>();
      for (const k of buffers) {
        const sn = storeRef.current.snapshotBuffer(k);
        if (sn) snapMap.set(k, sn);
      }
      if (isBottom) {
        bottomHistoryRef.current.push({
          layers: bottomLayersRef.current,
          baseColor: sceneRef.current.bottomBaseColor,
          buffers: snapMap,
        });
      } else {
        historyRef.current.push({
          layers: layersRef.current,
          baseColor: sceneRef.current.baseColor,
          buffers: snapMap,
        });
      }
      setHistoryTick((t) => t + 1);
      setTarget((prev) => prev.map((l) => (l.id === id ? ({ ...l, mirror: nextMode } as Layer) : l)));
      showToast(nextMode === 'off' ? 'Layer mirror disabled' : `Layer mirror: ${nextMode}`);
    },
    [showToast]
  );

  const handleMirrorCloneLayer = useCallback(
    (id: string) => {
      const isBottom = activeSlotRef.current === 'bottom';
      const curLayers = isBottom ? bottomLayersRef.current : layersRef.current;
      const setTarget = isBottom ? setBottomLayers : setLayers;
      const setSel = isBottom ? setSelectedBottomLayerId : setSelectedLayerId;
      const curUv = isBottom ? bottomUvSpecRef.current : topUvSpecRef.current;
      const layer = curLayers.find((l) => l.id === id);
      if (!layer) return;
      const mode: MirrorMode =
        layer.mirror && layer.mirror !== 'off'
          ? layer.mirror
          : sceneRef.current.mirrorEditMode !== 'off'
          ? sceneRef.current.mirrorEditMode
          : lastMirrorModeRef.current !== 'off'
          ? lastMirrorModeRef.current
          : 'panel-x';
      const clone = createMirroredCloneLayer(layer, curUv, storeRef.current, mode);
      if (!clone) {
        showToast('No paired panel or mirror target for this layer');
        return;
      }
      if (isBottom) {
        bottomHistoryRef.current.push({ layers: bottomLayersRef.current, baseColor: sceneRef.current.bottomBaseColor });
      } else {
        historyRef.current.push({ layers: layersRef.current, baseColor: sceneRef.current.baseColor });
      }
      setHistoryTick((t) => t + 1);
      setTarget((prev) => {
        const idx = prev.findIndex((l) => l.id === id);
        const next = [...prev];
        next.splice(idx + 1, 0, clone);
        return next;
      });
      setSel(clone.id);
      showToast(`Created mirror clone (${mode})`);
    },
    [showToast]
  );

  const handleBakeLayerMirror = useCallback(
    (id: string) => {
      const isBottom = activeSlotRef.current === 'bottom';
      const curLayers = isBottom ? bottomLayersRef.current : layersRef.current;
      const setTarget = isBottom ? setBottomLayers : setLayers;
      const setSel = isBottom ? setSelectedBottomLayerId : setSelectedLayerId;
      const curUv = isBottom ? bottomUvSpecRef.current : topUvSpecRef.current;
      const layer = curLayers.find((l) => l.id === id);
      if (!layer || !layer.mirror || layer.mirror === 'off') return;
      const snapMap = new Map<string, HTMLCanvasElement>();
      if (layer.type === 'paint') {
        const sn = storeRef.current.snapshotBuffer(layer.bufferKey);
        if (sn) snapMap.set(layer.bufferKey, sn);
      }
      if (isBottom) {
        bottomHistoryRef.current.push({
          layers: bottomLayersRef.current,
          baseColor: sceneRef.current.bottomBaseColor,
          buffers: snapMap,
        });
      } else {
        historyRef.current.push({
          layers: layersRef.current,
          baseColor: sceneRef.current.baseColor,
          buffers: snapMap,
        });
      }
      const baked = bakeMirroredLayer(layer, curUv, storeRef.current);
      setTarget((prev) => {
        const idx = prev.findIndex((l) => l.id === id);
        if (idx < 0) return prev;
        const next = [...prev];
        next.splice(idx, 1, ...baked);
        return next;
      });
      setSel(baked[baked.length - 1]?.id ?? id);
      setHistoryTick((t) => t + 1);
      showToast(`Baked mirror into ${baked.length} editable layer${baked.length === 1 ? '' : 's'}`);
    },
    [showToast]
  );

  const handleRunMotionPrompt = useCallback(
    (prompt: string) => {
      const res = viewport3DRef.current?.runDirectedPrompt(prompt);
      if (!res) return;
      setScene((s) => ({
        ...s,
        pose: 'directed',
        motionPlaying: true,
        motionPrompt: prompt,
        clothSim: res.suggestedWind ? { ...s.clothSim, wind: res.suggestedWind } : s.clothSim,
      }));
      showToast(`Directed: ${res.summary}`);
    },
    [showToast]
  );

  const handleSwitchSlot = useCallback(
    (slot: GarmentSlot) => {
      if (slot === 'bottom' && sceneRef.current.bottomGarment === 'none') {
        showToast('Select a pants style in Scene first');
        return;
      }
      setScene((s) => ({ ...s, activeSlot: slot }));
      setEditingMask(false);
      setSelectedNodeId(null);
      if (slot === 'bottom' && !selectedBottomLayerIdRef.current && bottomLayersRef.current.length > 0) {
        setSelectedBottomLayerId(bottomLayersRef.current[bottomLayersRef.current.length - 1].id);
      }
    },
    [showToast]
  );

  const pushHistory = useCallback(
    (bufferKeysToSnap: string[] = []) => {
      const slot = activeSlotRef.current;
      const buffers = new Map<string, HTMLCanvasElement>();
      for (const k of bufferKeysToSnap) {
        const snap = storeRef.current.snapshotBuffer(k);
        if (snap) buffers.set(k, snap);
      }
      if (slot === 'bottom') {
        bottomHistoryRef.current.push({ layers: bottomLayersRef.current, baseColor: sceneRef.current.bottomBaseColor, buffers });
      } else {
        historyRef.current.push({ layers: layersRef.current, baseColor: sceneRef.current.baseColor, buffers });
      }
      setHistoryTick((t) => t + 1);
    },
    []
  );

  const handleUndo = useCallback(() => {
    const slot = activeSlotRef.current;
    const stack = slot === 'bottom' ? bottomHistoryRef.current : historyRef.current;
    const curLayers = slot === 'bottom' ? bottomLayersRef.current : layersRef.current;
    const curBase = slot === 'bottom' ? sceneRef.current.bottomBaseColor : sceneRef.current.baseColor;
    const prev = stack.undo({ layers: curLayers, baseColor: curBase });
    if (!prev) return;
    if (prev.buffers) {
      prev.buffers.forEach((snap, key) => storeRef.current.restoreBuffer(key, snap));
    }
    if (slot === 'bottom') {
      setBottomLayers(prev.layers);
      setScene((s) => ({ ...s, bottomBaseColor: prev.baseColor }));
    } else {
      setLayers(prev.layers);
      setScene((s) => ({ ...s, baseColor: prev.baseColor }));
    }
    setHistoryTick((t) => t + 1);
    showToast('Undo');
  }, [showToast]);

  const handleRedo = useCallback(() => {
    const slot = activeSlotRef.current;
    const stack = slot === 'bottom' ? bottomHistoryRef.current : historyRef.current;
    const curLayers = slot === 'bottom' ? bottomLayersRef.current : layersRef.current;
    const curBase = slot === 'bottom' ? sceneRef.current.bottomBaseColor : sceneRef.current.baseColor;
    const next = stack.redo({ layers: curLayers, baseColor: curBase });
    if (!next) return;
    if (next.buffers) {
      next.buffers.forEach((snap, key) => storeRef.current.restoreBuffer(key, snap));
    }
    if (slot === 'bottom') {
      setBottomLayers(next.layers);
      setScene((s) => ({ ...s, bottomBaseColor: next.baseColor }));
    } else {
      setLayers(next.layers);
      setScene((s) => ({ ...s, baseColor: next.baseColor }));
    }
    setHistoryTick((t) => t + 1);
    showToast('Redo');
  }, [showToast]);

  const updateLayer = useCallback(
    (id: string, patch: Partial<Layer>, recordHistory = false) => {
      if (recordHistory) pushHistory();
      const setTarget = activeSlotRef.current === 'bottom' ? setBottomLayers : setLayers;
      setTarget((prev) => prev.map((l) => (l.id === id ? ({ ...l, ...patch } as Layer) : l)));
    },
    [pushHistory]
  );

  const createLayer = useCallback(
    (layer: Layer, autoSelect = true) => {
      pushHistory();
      const isBottom = activeSlotRef.current === 'bottom';
      const setTarget = isBottom ? setBottomLayers : setLayers;
      const setSel = isBottom ? setSelectedBottomLayerId : setSelectedLayerId;
      const selId = isBottom ? selectedBottomLayerIdRef.current : selectedLayerIdRef.current;
      setTarget((prev) => {
        const idx = selId ? prev.findIndex((l) => l.id === selId) : -1;
        if (idx >= 0) {
          const next = [...prev];
          next.splice(idx + 1, 0, layer);
          return next;
        }
        return [...prev, layer];
      });
      if (autoSelect) {
        setSel(layer.id);
        setEditingMask(false);
        setSelectedNodeId(null);
      }
    },
    [pushHistory]
  );

  const handleAddPaintLayer = useCallback(() => {
    const bufKey = createId('buf');
    storeRef.current.getOrCreate(bufKey);
    const curLayers = activeSlotRef.current === 'bottom' ? bottomLayersRef.current : layersRef.current;
    const layer: PaintLayer = {
      id: createId('paint'),
      name: `Paint Layer ${curLayers.filter((l) => l.type === 'paint').length + 1}`,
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
  }, [createLayer, showToast]);

  const handleAddFillLayer = useCallback(() => {
    const curLayers = activeSlotRef.current === 'bottom' ? bottomLayersRef.current : layersRef.current;
    createLayer(
      {
        id: createId('fill'),
        name: `Fill Layer ${curLayers.filter((l) => l.type === 'fill').length + 1}`,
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
  }, [createLayer, fgColor]);

  const handleToggleMask = useCallback(
    (id: string) => {
      const isBottom = activeSlotRef.current === 'bottom';
      const curLayers = isBottom ? bottomLayersRef.current : layersRef.current;
      const setSel = isBottom ? setSelectedBottomLayerId : setSelectedLayerId;
      const layer = curLayers.find((l) => l.id === id);
      if (!layer) return;
      pushHistory();
      if (!layer.mask) {
        const key = createId('mask');
        // White = reveal all initially!
        storeRef.current.getOrCreate(key, '#ffffff');
        updateLayer(id, { mask: { enabled: true, inverted: false, bufferKey: key } }, false);
        setSel(id);
        setEditingMask(true);
        setTool('brush');
        showToast('Added Layer Mask — brush black to hide');
      } else {
        updateLayer(id, { mask: { ...layer.mask, enabled: !layer.mask.enabled } }, false);
      }
    },
    [pushHistory, updateLayer, showToast]
  );

  const handleInvertMask = useCallback(
    (id: string) => {
      const curLayers = activeSlotRef.current === 'bottom' ? bottomLayersRef.current : layersRef.current;
      const layer = curLayers.find((l) => l.id === id);
      if (!layer?.mask) return;
      updateLayer(id, { mask: { ...layer.mask, inverted: !layer.mask.inverted } }, true);
    },
    [updateLayer]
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
      const isBottom = activeSlotRef.current === 'bottom';
      const curLayers = isBottom ? bottomLayersRef.current : layersRef.current;
      const setTarget = isBottom ? setBottomLayers : setLayers;
      const setSel = isBottom ? setSelectedBottomLayerId : setSelectedLayerId;
      const src = curLayers.find((l) => l.id === id);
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
      setTarget((prev) => {
        const idx = prev.findIndex((l) => l.id === id);
        const next = [...prev];
        next.splice(idx + 1, 0, copy);
        return next;
      });
      setSel(copy.id);
    },
    [pushHistory]
  );

  const handleDeleteLayer = useCallback(
    (id: string) => {
      const isBottom = activeSlotRef.current === 'bottom';
      const curLayers = isBottom ? bottomLayersRef.current : layersRef.current;
      const setTarget = isBottom ? setBottomLayers : setLayers;
      const setSel = isBottom ? setSelectedBottomLayerId : setSelectedLayerId;
      if (curLayers.length <= 1) return;
      pushHistory();
      const idx = curLayers.findIndex((l) => l.id === id);
      const next = curLayers.filter((l) => l.id !== id);
      setTarget(next);
      setSel(next[Math.max(0, idx - 1)]?.id ?? null);
      setEditingMask(false);
    },
    [pushHistory]
  );

  const handleMergeDown = useCallback(
    (id: string) => {
      const isBottom = activeSlotRef.current === 'bottom';
      const curLayers = isBottom ? bottomLayersRef.current : layersRef.current;
      const setTarget = isBottom ? setBottomLayers : setLayers;
      const setSel = isBottom ? setSelectedBottomLayerId : setSelectedLayerId;
      const curUv = isBottom ? bottomUvSpecRef.current : topUvSpecRef.current;
      const idx = curLayers.findIndex((l) => l.id === id);
      if (idx <= 0) return;
      const top = curLayers[idx];
      const bot = curLayers[idx - 1];
      pushHistory();
      const bufKey = createId('buf');
      const buf = storeRef.current.getOrCreate(bufKey);
      const ctx = buf.getContext('2d')!;
      ctx.clearRect(0, 0, RASTER_BUFFER_SIZE, RASTER_BUFFER_SIZE);
      const drawScaled = (l: Layer) => {
        ctx.save();
        ctx.scale(RASTER_BUFFER_SIZE / CANVAS_SIZE, RASTER_BUFFER_SIZE / CANVAS_SIZE);
        ctx.globalAlpha = l.opacity;
        drawLayerContent(ctx, l, storeRef.current, curUv);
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
      const next = [...curLayers];
      next.splice(idx - 1, 2, merged);
      setTarget(next);
      setSel(merged.id);
      showToast('Layers merged');
    },
    [pushHistory, showToast]
  );

  const handleReorderLayer = useCallback(
    (fromIndex: number, toIndex: number) => {
      if (fromIndex === toIndex || fromIndex < 0 || toIndex < 0) return;
      pushHistory();
      const setTarget = activeSlotRef.current === 'bottom' ? setBottomLayers : setLayers;
      setTarget((prev) => {
        const next = [...prev];
        const [item] = next.splice(fromIndex, 1);
        next.splice(toIndex, 0, item);
        return next;
      });
    },
    [pushHistory]
  );

  /** Shared brush stroke handler supporting both 2D Canvas and 3D Raycast UV Painting across Top & Pants! */
  const handleBrushStroke = useCallback(
    (
      x0: number,
      y0: number,
      x1: number,
      y1: number,
      phase: 'start' | 'move' | 'end',
      forceBrush = false,
      explicitSlot?: GarmentSlot
    ) => {
      const slot: GarmentSlot =
        phase === 'start' ? (explicitSlot ?? activeSlotRef.current) : activePaintSlotRef.current;
      const isBottom = slot === 'bottom';
      const curLayers = isBottom ? bottomLayersRef.current : layersRef.current;
      const setTarget = isBottom ? setBottomLayers : setLayers;
      const curSelId = isBottom ? selectedBottomLayerIdRef.current : selectedLayerIdRef.current;
      const setSel = isBottom ? setSelectedBottomLayerId : setSelectedLayerId;
      const curUv = isBottom ? bottomUvSpecRef.current : topUvSpecRef.current;
      const curHist = isBottom ? bottomHistoryRef.current : historyRef.current;
      const curBase = isBottom ? sceneRef.current.bottomBaseColor : sceneRef.current.baseColor;

      const isEraser = !forceBrush && tool === 'eraser';
      let targetLayerId = activePaintLayerRef.current;

      if (phase === 'start') {
        activePaintSlotRef.current = slot;
        const sel = curLayers.find((l) => l.id === curSelId);
        if (editingMask && slot === activeSlotRef.current && sel?.mask?.enabled) {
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
            name: `Paint Layer ${curLayers.filter((l) => l.type === 'paint').length + 1}`,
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
          setTarget((prev) => [...prev, newPaint]);
          setSel(newPaint.id);
          if (slot === activeSlotRef.current) setEditingMask(false);
          targetLayerId = newPaint.id;
          activePaintBackupRef.current = null;
          showToast(isBottom ? 'Auto-created Pants Paint Layer' : 'Auto-created Paint Layer');
        }
        activePaintLayerRef.current = targetLayerId;
      }

      if (phase === 'end') {
        if (activePaintBackupRef.current) {
          const b = new Map<string, HTMLCanvasElement>();
          b.set(activePaintBackupRef.current.key, activePaintBackupRef.current.snap);
          curHist.push({ layers: curLayers, baseColor: curBase, buffers: b });
          setHistoryTick((t) => t + 1);
          activePaintBackupRef.current = null;
        }
        activePaintLayerRef.current = null;
        return;
      }

      const layer = curLayers.find((l) => l.id === targetLayerId);
      const mirrorMode = sceneRef.current.mirrorEditMode;
      if (editingMask && slot === activeSlotRef.current && layer?.mask?.enabled) {
        const buf = storeRef.current.getOrCreate(layer.mask.bufferKey);
        stampBrushStroke(buf, { x0, y0, x1, y1, brush, isEraser, isMaskTarget: true, uvSpec: curUv, mirrorMode });
      } else if (layer?.type === 'paint') {
        const buf = storeRef.current.getOrCreate(layer.bufferKey);
        stampBrushStroke(buf, { x0, y0, x1, y1, brush, isEraser, isMaskTarget: false, uvSpec: curUv, mirrorMode });
      }
      scheduleCompositeForSlot(slot);
    },
    [brush, editingMask, scheduleCompositeForSlot, showToast, tool]
  );

  const handlePaint3DStroke = useCallback(
    (
      uv0: { u: number; v: number },
      uv1: { u: number; v: number },
      phase: 'start' | 'move' | 'end',
      slot: GarmentSlot
    ) => {
      // Three.js UV (0..1 bottom-left) -> canonical canvas (0..2048 top-left)
      handleBrushStroke(
        uv0.u * CANVAS_SIZE,
        (1 - uv0.v) * CANVAS_SIZE,
        uv1.u * CANVAS_SIZE,
        (1 - uv1.v) * CANVAS_SIZE,
        phase,
        true,
        slot
      );
    },
    [handleBrushStroke]
  );

  const handleConvertShapeToPath = useCallback(
    (id: string) => {
      const isBottom = activeSlotRef.current === 'bottom';
      const curLayers = isBottom ? bottomLayersRef.current : layersRef.current;
      const setTarget = isBottom ? setBottomLayers : setLayers;
      const layer = curLayers.find((l) => l.id === id);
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
      setTarget((prev) => prev.map((l) => (l.id === id ? pathLayer : l)));
      setTool('node');
      showToast('Converted to editable Bézier Path — drag nodes!');
    },
    [pushHistory, showToast]
  );

  const handleConvertSvgToPaths = useCallback(
    (id: string) => {
      const isBottom = activeSlotRef.current === 'bottom';
      const curLayers = isBottom ? bottomLayersRef.current : layersRef.current;
      const setTarget = isBottom ? setBottomLayers : setLayers;
      const setSel = isBottom ? setSelectedBottomLayerId : setSelectedLayerId;
      const layer = curLayers.find((l) => l.id === id);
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
      setTarget((prev) => {
        const idx = prev.findIndex((l) => l.id === id);
        const next = [...prev];
        next.splice(idx, 1, ...converted);
        return next;
      });
      setSel(converted[converted.length - 1].id);
      setTool('node');
      showToast(`Split SVG into ${converted.length} editable path layers`);
    },
    [pushHistory, showToast]
  );

  const handleAlignLayerToPanel = useCallback(
    (id: string, panelId: PanelId) => {
      const curLayers = activeSlotRef.current === 'bottom' ? bottomLayersRef.current : layersRef.current;
      const layer = curLayers.find((l) => l.id === id);
      if (!layer || !('transform' in layer)) return;
      const p = uvSpec.panels[panelId];
      if (!p) return;
      const yOffset = panelId === 'front' || panelId === 'back' ? -60 : 0;
      updateLayer(
        id,
        { transform: { ...layer.transform, x: p.centerX, y: p.centerY + yOffset } },
        true
      );
    },
    [updateLayer, uvSpec]
  );

  const handleAddSvgFromLibrary = useCallback(
    (item: SvgLibraryItem, targetPanel: PanelId, asPaths: boolean) => {
      const p = uvSpec.panels[targetPanel] ?? uvSpec.panels[uvSpec.panelOrder[0]];
      if (!p) return;
      const isBottom = activeSlotRef.current === 'bottom';
      const setTarget = isBottom ? setBottomLayers : setLayers;
      const setSel = isBottom ? setSelectedBottomLayerId : setSelectedLayerId;
      const size = item.category === 'Stripes' ? (isBottom ? 420 : 880) : isBottom ? 220 : 280;
      const yOff = isBottom ? -120 : -40;
      if (asPaths) {
        const parsed = parseSvgToPathLayers(item.markup, p.centerX, p.centerY + yOff, size, size, item.name);
        if (parsed.length > 0) {
          pushHistory();
          setTarget((prev) => [...prev, ...parsed]);
          setSel(parsed[parsed.length - 1].id);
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
        mirror: sceneRef.current.mirrorEditMode !== 'off' ? sceneRef.current.mirrorEditMode : undefined,
        markup: item.markup,
        tintEnabled: false,
        tintColor: fgColor,
        transform: { x: p.centerX, y: p.centerY + yOff, width: size, height: size, rotation: 0 },
      };
      createLayer(newSvg, true);
      setTool('select');
      showToast(`Added ${item.name}`);
    },
    [createLayer, fgColor, pushHistory, showToast, uvSpec]
  );

  const handleFilesImport = useCallback(
    (files: FileList, worldX?: number, worldY?: number) => {
      const firstPanel = uvSpec.panels[uvSpec.panelOrder[0]];
      const wx = worldX ?? firstPanel?.centerX ?? CANVAS_SIZE * 0.5;
      const wy = worldY ?? (firstPanel ? firstPanel.centerY - 40 : CANVAS_SIZE * 0.5);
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
              mirror: sceneRef.current.mirrorEditMode !== 'off' ? sceneRef.current.mirrorEditMode : undefined,
              markup,
              tintEnabled: false,
              tintColor: fgColor,
              transform: { x: wx, y: wy, width: 320, height: 320, rotation: 0 },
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
                mirror: sceneRef.current.mirrorEditMode !== 'off' ? sceneRef.current.mirrorEditMode : undefined,
                src,
                naturalWidth: img.naturalWidth,
                naturalHeight: img.naturalHeight,
                transform: { x: wx, y: wy, width: w, height: h, rotation: 0 },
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
      bottomHistoryRef.current.clear();
      const built = preset.buildLayers();
      for (const l of built) {
        if (l.type === 'paint') storeRef.current.getOrCreate(l.bufferKey);
      }
      const nextBottom = preset.bottomGarment ?? 'none';
      const nextBottomColor = preset.bottomBaseColor ?? '#252b36';
      const nextBottomFabric = preset.bottomFabric ?? 'heavy-pique';
      const builtBottom =
        nextBottom !== 'none'
          ? preset.buildBottomLayers
            ? preset.buildBottomLayers()
            : buildDefaultBottomLayers(nextBottom, nextBottomColor)
          : [];
      for (const l of builtBottom) {
        if (l.type === 'paint') storeRef.current.getOrCreate(l.bufferKey);
      }

      setProjectName(preset.name);
      setScene((s) => ({
        ...s,
        activeSlot: 'top',
        garment: preset.garment,
        collar: preset.collar,
        fabric: preset.fabric,
        baseColor: preset.baseColor,
        bottomGarment: nextBottom,
        bottomFabric: nextBottomFabric,
        bottomBaseColor: nextBottomColor,
        showFullKit: nextBottom !== 'none',
      }));
      setLayers(built);
      setSelectedLayerId(built[built.length - 1]?.id ?? null);
      if (builtBottom.length > 0) {
        setBottomLayers(builtBottom);
        setSelectedBottomLayerId(builtBottom[builtBottom.length - 1]?.id ?? null);
      }
      setEditingMask(false);
      setHistoryTick((t) => t + 1);
      showToast(`Loaded "${preset.name}"`);
    },
    [showToast]
  );

  // Exports (active slot UV texture & SVG)
  const handleExportTexturePng = useCallback(
    (res: 1024 | 2048 | 4096) => {
      const isBottom = activeSlotRef.current === 'bottom';
      const curLayers = isBottom ? bottomLayersRef.current : layersRef.current;
      const curBase = isBottom ? sceneRef.current.bottomBaseColor : sceneRef.current.baseColor;
      const tempTargets = makeTargets(res);
      compositeLayerStack(curLayers, storeRef.current, uvSpec, curBase, 0.88, tempTargets, res, false);
      tempTargets.color.toBlob((blob) => {
        if (blob) {
          const suffix = isBottom ? 'pants-uv' : 'uv';
          downloadBlob(blob, `${projectName.toLowerCase().replace(/\s+/g, '-')}-${suffix}-${res}.png`);
        }
      }, 'image/png');
      showToast(`Exported ${res}px ${isBottom ? 'pants ' : ''}UV texture PNG`);
    },
    [projectName, showToast, uvSpec]
  );

  const handleExportSvg = useCallback(() => {
    const isBottom = activeSlotRef.current === 'bottom';
    const curLayers = isBottom ? bottomLayersRef.current : layersRef.current;
    const curBase = isBottom ? sceneRef.current.bottomBaseColor : sceneRef.current.baseColor;
    const svg = exportLayersToSvg(curLayers, storeRef.current, uvSpec, curBase);
    downloadBlob(
      new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }),
      `${projectName.toLowerCase().replace(/\s+/g, '-')}-${isBottom ? 'pants-' : ''}design.svg`
    );
    showToast(`Exported composite ${isBottom ? 'pants ' : ''}SVG`);
  }, [projectName, showToast, uvSpec]);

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

  const resolvedTheme: 'light' | 'dark' = useMemo(() => {
    if (theme === 'auto') {
      return typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches
        ? 'dark'
        : 'light';
    }
    return theme;
  }, [theme]);

  useEffect(() => {
    document.documentElement.setAttribute('data-look', resolvedTheme);
  }, [resolvedTheme]);

  const [patternDoc, setPatternDoc] = useState<SewingPatternDoc>(() =>
    buildGarmentPattern(DEFAULT_PRESET.garment, DEFAULT_PRESET.collar, 'neutral', DEFAULT_BOTTOM, 'jersey')
  );

  useEffect(() => {
    setPatternDoc(
      buildGarmentPattern(scene.garment, scene.collar, scene.bodyType, scene.bottomGarment, fabricState.presetId)
    );
    setPatternSelection({ kind: 'none' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scene.garment, scene.collar, scene.bodyType, scene.bottomGarment]);

  const handleChangeFabricState = useCallback(
    (next: FabricCustomState) => {
      setFabricState(next);
      setScene((prev) => ({
        ...prev,
        clothSim: fabricToClothSettings(next, prev.clothSim, meshDensity),
      }));
    },
    [meshDensity]
  );

  const handleChangeMeshDensity = useCallback(
    (d: SimMeshDensity) => {
      setMeshDensity(d);
      setScene((prev) => ({
        ...prev,
        clothSim: fabricToClothSettings(fabricState, prev.clothSim, d),
      }));
      showToast(`Simulation mesh: ${d === 'fast' ? 'Fast (20mm)' : d === 'fine' ? 'Fine (10mm)' : 'Standard (14mm)'}`);
    },
    [fabricState, showToast]
  );

  const handleToggleSim = useCallback(() => {
    setScene((prev) => {
      const nextEnabled = !prev.clothSim.enabled;
      setSimStatus(nextEnabled ? 'simulating' : 'paused');
      if (nextEnabled) {
        window.setTimeout(() => setSimStatus('settled'), 1800);
      }
      return { ...prev, clothSim: { ...prev.clothSim, enabled: nextEnabled } };
    });
  }, []);

  const handleResetUnsewn = useCallback(() => {
    setSimStatus('simulating');
    viewport3DRef.current?.triggerUnsewnDrape();
    showToast('Reset pieces & draping seams onto body…');
    window.setTimeout(() => setSimStatus('settled'), 2400);
  }, [showToast]);

  const handleExportDXF = useCallback(() => {
    const dxf = exportPatternToDXF(patternDoc);
    downloadBlob(new Blob([dxf], { type: 'application/dxf' }), `${projectName.toLowerCase().replace(/\s+/g, '-')}.dxf`);
    showToast('Exported AAMA DXF pattern (mm)');
  }, [patternDoc, projectName, showToast]);

  const handleExportPDF = useCallback(
    (format: 'sheet' | 'a4' | 'letter') => {
      const blob = exportPatternToPDF(patternDoc, projectName, format);
      downloadBlob(blob, `${projectName.toLowerCase().replace(/\s+/g, '-')}-${format}.pdf`);
      showToast(`Exported true-size PDF (${format})`);
    },
    [patternDoc, projectName, showToast]
  );

  const handleExportOBJ = useCallback(() => {
    const obj = exportPatternToOBJ(patternDoc);
    downloadBlob(new Blob([obj], { type: 'text/plain' }), `${projectName.toLowerCase().replace(/\s+/g, '-')}.obj`);
    showToast('Exported pattern OBJ (metres)');
  }, [patternDoc, projectName, showToast]);

  const handleSaveProjectJson = useCallback(() => {
    const keys: string[] = [];
    for (const l of [...layers, ...bottomLayers]) {
      if (l.type === 'paint') keys.push(l.bufferKey);
      if (l.mask) keys.push(l.mask.bufferKey);
    }
    const proj: ProjectFile = {
      version: 1,
      name: projectName,
      scene,
      layers,
      bottomLayers,
      paintBuffers: storeRef.current.serialize(keys),
    };
    downloadBlob(
      new Blob([JSON.stringify(proj)], { type: 'application/json' }),
      `${projectName.toLowerCase().replace(/\s+/g, '-')}.loom.json`
    );
    showToast('Saved project file');
  }, [bottomLayers, layers, projectName, scene, showToast]);

  const handleOpenProjectFile = useCallback(
    async (file: File) => {
      try {
        const text = await file.text();
        const proj = JSON.parse(text) as ProjectFile;
        await storeRef.current.loadFromDataUrls(proj.paintBuffers || {});
        setProjectName(proj.name || 'Imported Project');
        const loadedBottom = proj.scene.bottomGarment ?? 'none';
        const loadedBottomColor = proj.scene.bottomBaseColor ?? '#252b36';
        setScene((prev) => ({
          ...prev,
          ...proj.scene,
          activeSlot: proj.scene.activeSlot ?? 'top',
          bottomGarment: loadedBottom,
          bottomFabric: proj.scene.bottomFabric ?? prev.bottomFabric,
          bottomBaseColor: loadedBottomColor,
          mannequinModel: proj.scene.mannequinModel ?? 'mint',
          bodyType: proj.scene.bodyType ?? 'neutral',
          clothSim: proj.scene.clothSim ?? prev.clothSim,
          mirrorEditMode: proj.scene.mirrorEditMode ?? 'off',
          gpuMode: proj.scene.gpuMode ?? 'auto',
          smoothRigging: proj.scene.smoothRigging ?? true,
          showSkeleton: proj.scene.showSkeleton ?? false,
          motionPrompt: proj.scene.motionPrompt ?? '',
        }));
        setLayers(proj.layers);
        setSelectedLayerId(proj.layers[proj.layers.length - 1]?.id ?? null);
        if (proj.bottomLayers?.length) {
          setBottomLayers(proj.bottomLayers);
          setSelectedBottomLayerId(proj.bottomLayers[proj.bottomLayers.length - 1]?.id ?? null);
        } else if (loadedBottom !== 'none') {
          const defB = buildDefaultBottomLayers(loadedBottom, loadedBottomColor);
          setBottomLayers(defB);
          setSelectedBottomLayerId(defB[defB.length - 1]?.id ?? null);
        }
        historyRef.current.clear();
        bottomHistoryRef.current.clear();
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
      else if (key === 'm') {
        const next: MirrorMode =
          sceneRef.current.mirrorEditMode === 'off'
            ? lastMirrorModeRef.current !== 'off'
              ? lastMirrorModeRef.current
              : 'panel-x'
            : 'off';
        handleUpdateScene({ mirrorEditMode: next });
        showToast(next === 'off' ? 'Mirror Edit OFF' : `Mirror Edit: ${next}`);
      } else if (key === 'x') {
        setFgColor(bgColor);
        setBgColor(fgColor);
      } else if (key === '[') setBrush((b) => ({ ...b, size: Math.max(4, b.size - 8) }));
      else if (key === ']') setBrush((b) => ({ ...b, size: Math.min(240, b.size + 8) }));
      else if ((key === 'delete' || key === 'backspace') && tool !== 'node' && activeSelectedLayerId) {
        handleDeleteLayer(activeSelectedLayerId);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activeSelectedLayerId, bgColor, fgColor, handleDeleteLayer, handleRedo, handleUndo, handleUpdateScene, showToast, tool]);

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

  const selectedLayer = activeLayers.find((l) => l.id === activeSelectedLayerId) || null;
  void historyTick;

  const show3D = isMobile ? mobileTab === '3d' : layout !== '2d';
  const show2D = isMobile ? mobileTab === '2d' : layout !== '3d';
  const showInspector = isMobile
    ? mobileTab === 'details' || mobileTab === 'layers' || mobileTab === 'props' || mobileTab === 'scene'
    : inspectorOpen;
  const effectiveInspectorTab = isMobile
    ? mobileTab === 'details' || mobileTab === 'layers' || mobileTab === 'props' || mobileTab === 'scene'
      ? mobileTab
      : inspectorTab
    : inspectorTab;

  const handleMobileTab = (tab: MobileTab) => {
    setMobileTab(tab);
    if (tab === 'details' || tab === 'layers' || tab === 'props' || tab === 'scene') {
      setInspectorTab(tab);
    }
  };

  const toolHints: Record<ToolId, string> = {
    select: 'Click to select · Drag handles to scale/rotate · Alt disables snap',
    node: 'Drag anchors or handles · Click curve to insert node · Double-click toggles smooth',
    pen: 'Click for corner · Drag for Bézier curve · Click first anchor or Enter to close',
    brush: 'Drag to paint on active layer (or 3D garment!) · [ / ] brush size · Sym X mirrors',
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
        canUndo={activeHistoryRef.current.canUndo()}
        canRedo={activeHistoryRef.current.canRedo()}
        simRunning={scene.clothSim.enabled}
        meshDensity={meshDensity}
        theme={theme}
        unit={unit}
        inspectorOpen={inspectorOpen}
        is3DPaused={is3DPaused}
        onChangeName={setProjectName}
        onChangeLayout={setLayout}
        onChangeGarment={(g: GarmentType) => handleUpdateScene({ garment: g })}
        onLoadPreset={handleLoadPreset}
        onUndo={handleUndo}
        onRedo={handleRedo}
        onToggleSim={handleToggleSim}
        onChangeMeshDensity={handleChangeMeshDensity}
        onResetUnsewn={handleResetUnsewn}
        onChangeTheme={setTheme}
        onChangeUnit={setUnit}
        onToggleInspector={() => setInspectorOpen((v) => !v)}
        onOpenProject={() => projectInputRef.current?.click()}
        onSaveProject={handleSaveProjectJson}
        onOpenExport={() => setShowExport(true)}
      />

      <main className="studio-workspace">
        {workspace2DMode === 'artwork' && show2D && (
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
        )}

        <div
          ref={workAreaRef}
          className="viewports-area"
          style={{ display: show3D || show2D ? 'flex' : 'none' }}
        >
          {/* LEFT: 2D Pattern & Sewing Table (or Artwork Layer Editor) — exact LiveDrape split order */}
          {show2D && (
            <div
              className="ld-pane-2d"
              style={{
                flex: !isMobile && layout === 'split' ? `0 0 ${splitRatio * 100}%` : '1 1 100%',
                display: 'flex',
                flexDirection: 'column',
                minWidth: 0,
                minHeight: 0,
                position: 'relative',
              }}
            >
              {/* Floating mode switcher between Pattern CAD & Artwork Layers */}
              <div className="ld-2d-mode-pill">
                <button
                  id="btn-2d-mode-pattern"
                  className={workspace2DMode === 'pattern' ? 'on' : ''}
                  onClick={() => setWorkspace2DMode('pattern')}
                >
                  <Scissors size={12} /> Pattern &amp; Sew
                </button>
                <button
                  id="btn-2d-mode-artwork"
                  className={workspace2DMode === 'artwork' ? 'on' : ''}
                  onClick={() => setWorkspace2DMode('artwork')}
                >
                  <LayersIcon size={12} /> Artwork &amp; Layers
                </button>
              </div>

              {workspace2DMode === 'pattern' ? (
                <PatternTable2D
                  doc={patternDoc}
                  selection={patternSelection}
                  bodyType={scene.bodyType}
                  unit={unit}
                  fabricColor={fabricState.color}
                  onSelect={(sel) => {
                    setPatternSelection(sel);
                    if (!isMobile && sel.kind !== 'none') setInspectorTab('details');
                  }}
                  onUpdateDoc={setPatternDoc}
                  onNotify={showToast}
                />
              ) : (
                <Canvas2D
                  layers={activeLayers}
                  selectedLayerId={activeSelectedLayerId}
                  editingMask={editingMask}
                  tool={tool}
                  brush={brush}
                  foregroundColor={fgColor}
                  scene={scene}
                  uvSpec={uvSpec}
                  store={storeRef.current}
                  textureTargets={activeTargets}
                  textureVersion={activeTextureVersion}
                  selectedNodeId={selectedNodeId}
                  activeSlot={activeSlot}
                  hasBottom={hasBottom}
                  onSwitchSlot={handleSwitchSlot}
                  isMobile={isMobile}
                  is3DPaused={is3DPaused}
                  onSelectLayer={(id) => {
                    if (activeSlot === 'bottom') setSelectedBottomLayerId(id);
                    else setSelectedLayerId(id);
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
                  onUpdateScene={handleUpdateScene}
                  onDropFiles={handleFilesImport}
                  onCursorMove={(x, y, panel) => {
                    if (!isMobile) setCursorInfo({ x: Math.round(x), y: Math.round(y), panel });
                  }}
                  onBeginHistoryBatch={() => pushHistory()}
                />
              )}
            </div>
          )}

          {!isMobile && layout === 'split' && (
            <div
              className="split-handle"
              onMouseDown={() => {
                splitDragRef.current = true;
              }}
              title="Drag to resize Pattern & 3D panes"
            >
              <span className="split-grip" />
            </div>
          )}

          {/* RIGHT: 3D Draping & Mockup Viewport */}
          <div
            style={{
              flex: !isMobile && layout === 'split' ? '1 1 0%' : '1 1 100%',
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
              bottomTextureTargets={bottomTargetsRef.current}
              bottomTextureVersion={bottomTextureVersion}
              resolvedTheme={resolvedTheme}
              simStatus={simStatus}
              paused={is3DPaused}
              onUpdateScene={handleUpdateScene}
              onPaint3DStroke={handlePaint3DStroke}
              onTriggerMotionUpload={() => motionInputRef.current?.click()}
              onNotify={showToast}
              onGpuInfo={setGpuInfo}
              onTelemetry={({ fps, progress, backends }) => {
                setLiveFps(fps);
                setMotionProgress(progress);
                setActiveBackends(backends);
              }}
            />
          </div>
        </div>

        {/* Right LiveDrape Contextual Details + Layers + Scene Inspector */}
        {showInspector && (
          <aside className="inspector" aria-label="Properties inspector">
            <div className="inspector-tabs">
              <button
                id="tab-details"
                className={`inspector-tab ${effectiveInspectorTab === 'details' ? 'active' : ''}`}
                onClick={() => setInspectorTab('details')}
              >
                <Scissors size={12} /> Details
              </button>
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

            {effectiveInspectorTab === 'details' && (
              <InspectorDetails
                doc={patternDoc}
                selection={patternSelection}
                scene={scene}
                fabricState={fabricState}
                unit={unit}
                onSelect={setPatternSelection}
                onUpdateDoc={setPatternDoc}
                onUpdateScene={handleUpdateScene}
                onChangeFabricState={handleChangeFabricState}
                onNotify={showToast}
                onUploadPrint={() => fileInputRef.current?.click()}
              />
            )}

            {effectiveInspectorTab === 'layers' && (
              <>
                <LayersPanel
                  layers={activeLayers}
                  selectedLayerId={activeSelectedLayerId}
                  editingMask={editingMask}
                  store={storeRef.current}
                  uvSpec={uvSpec}
                  textureVersion={activeTextureVersion}
                  activeSlot={activeSlot}
                  hasBottom={hasBottom}
                  mirrorEditMode={scene.mirrorEditMode}
                  onSwitchSlot={handleSwitchSlot}
                  onSelectLayer={(id, editMask = false) => {
                    if (activeSlot === 'bottom') setSelectedBottomLayerId(id);
                    else setSelectedLayerId(id);
                    setEditingMask(editMask);
                  }}
                  onUpdateLayer={updateLayer}
                  onAddPaintLayer={handleAddPaintLayer}
                  onAddFillLayer={handleAddFillLayer}
                  onToggleMask={handleToggleMask}
                  onInvertMask={handleInvertMask}
                  onDeleteMask={handleDeleteMask}
                  onToggleLayerMirror={handleToggleLayerMirror}
                  onMirrorCloneLayer={handleMirrorCloneLayer}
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
                    mirrorEditMode={scene.mirrorEditMode}
                    onUpdateMirrorEditMode={(mode) => handleUpdateScene({ mirrorEditMode: mode })}
                    onMirrorCloneLayer={handleMirrorCloneLayer}
                    onBakeLayerMirror={handleBakeLayerMirror}
                    onUpdateBrush={(p) => setBrush((b) => ({ ...b, ...p }))}
                    onUpdateLayer={updateLayer}
                    onConvertShapeToPath={handleConvertShapeToPath}
                    onConvertSvgToPaths={handleConvertSvgToPaths}
                    onClearPaintLayer={(id) => {
                      const l = activeLayers.find((x) => x.id === id);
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
                  mirrorEditMode={scene.mirrorEditMode}
                  onUpdateMirrorEditMode={(mode) => handleUpdateScene({ mirrorEditMode: mode })}
                  onMirrorCloneLayer={handleMirrorCloneLayer}
                  onBakeLayerMirror={handleBakeLayerMirror}
                  onUpdateBrush={(p) => setBrush((b) => ({ ...b, ...p }))}
                  onUpdateLayer={updateLayer}
                  onConvertShapeToPath={handleConvertShapeToPath}
                  onConvertSvgToPaths={handleConvertSvgToPaths}
                  onClearPaintLayer={(id) => {
                    const l = activeLayers.find((x) => x.id === id);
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
                gpuInfo={gpuInfo}
                liveFps={liveFps}
                motionProgress={motionProgress}
                activeBackends={activeBackends}
                onUpdateScene={handleUpdateScene}
                onRunMotionPrompt={handleRunMotionPrompt}
                onScrubMotion={(norm) => viewport3DRef.current?.scrubMotion(norm)}
                onSwitchSlot={handleSwitchSlot}
                onEditBottomIn2D={() => {
                  handleSwitchSlot('bottom');
                  if (isMobile) handleMobileTab('2d');
                  else if (layout === '3d') setLayout('split');
                }}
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
          <span>Pattern</span>
        </button>
        <button
          id="mobile-tab-details"
          className={`mobile-nav-btn ${mobileTab === 'details' ? 'active' : ''}`}
          onClick={() => handleMobileTab('details')}
        >
          <Scissors size={16} />
          <span>Details</span>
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
          <span>
            {activeSlot === 'bottom' ? 'Pants' : 'Top'} · {activeLayers.length} layers
          </span>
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
        accept=".fbx,.glb,.gltf,.bvh"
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
          uvSpec={uvSpec}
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
          onExportOBJ={handleExportOBJ}
          onExportDXF={handleExportDXF}
          onExportPDF={handleExportPDF}
          onSaveProjectJson={handleSaveProjectJson}
        />
      )}

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}

export default App;
