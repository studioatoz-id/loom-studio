export type GarmentType =
  | 'soccer-jersey'
  | 'crew-tshirt'
  | 'polo-shirt'
  | 'long-sleeve'
  | 'tank-top'
  | 'gamis'
  | 'dress'
  | 'princess-dress'
  | 'doom-robe'
  | 'f4-jacket'
  | 'mha-jacket'
  | 'akatsuki-robe'
  | 'shino-jacket';
export type GarmentSlot = 'top' | 'bottom';
export type BottomGarmentType =
  | 'none'
  | 'athletic-shorts'
  | 'straight-pants'
  | 'slim-jeans'
  | 'joggers'
  | 'cargo-pants'
  | 'wide-trousers';
export type CollarStyle = 'crew' | 'v-neck' | 'mandarin' | 'polo' | 'high-collar';
export type FabricType = 'athletic-mesh' | 'cotton-jersey' | 'heavy-pique' | 'satin-sub';
export type LightingPreset = 'studio' | 'dramatic' | 'daylight';
export type BackdropPreset = 'studio-grid' | 'charcoal' | 'cyclorama' | 'crimson-stage' | 'transparent';
export type LayoutMode = 'split' | '3d' | '2d';
export type ChannelView = 'material' | 'color' | 'roughness' | 'metallic' | 'bump' | 'heatmap' | 'weights';
export type MannequinMode = 'matte-white' | 'graphite' | 'ghost';
export type MannequinModel = 'mint' | 'procedural';
export type BodyType = 'neutral' | 'male' | 'female';
export type ClothSolverMode = 'nedo-iter' | 'nedo-webgpu';
export type MirrorMode = 'off' | 'panel-x' | 'panel-y' | 'panel-xy' | 'paired' | 'canvas-x';
export type GpuComputeMode = 'auto' | 'gpu-boost' | 'cpu-eco';
export type MotionPoseId =
  | 'a-pose'
  | 'hero'
  | 'idle'
  | 'walk'
  | 'walk-to-jog'
  | 'run'
  | 'sprint'
  | 'catwalk'
  | 'jump-land'
  | 'kick'
  | 'roundhouse'
  | 'hero-guard'
  | 'dance'
  | 'victory'
  | 'directed'
  | 'custom';

export interface ClothSimSettings {
  enabled: boolean;
  solver: ClothSolverMode;
  iterations: number; // NeDO solver K iterations per substep (2..12)
  stretchStiffness: number; // tri_ke (5..60)
  bendStiffness: number; // edge_ke (0.05..1.0 normalized UI scale)
  friction: number; // Coulomb μf (0..1)
  wind: number; // m/s subtle breeze (0..12)
  gravity: number; // m/s² (0..16)
}

export type PanelId =
  | 'front'
  | 'back'
  | 'leftSleeve'
  | 'rightSleeve'
  | 'collar'
  | 'cuffs'
  | 'leftFrontLeg'
  | 'rightFrontLeg'
  | 'leftBackLeg'
  | 'rightBackLeg'
  | 'waistband'
  | 'legCuffs';

export type ToolId =
  | 'select'
  | 'node'
  | 'pen'
  | 'brush'
  | 'eraser'
  | 'rect'
  | 'ellipse'
  | 'polygon'
  | 'star'
  | 'line'
  | 'chevron'
  | 'text'
  | 'fill'
  | 'eyedropper'
  | 'hand';

export type BlendMode =
  | 'normal'
  | 'multiply'
  | 'screen'
  | 'overlay'
  | 'darken'
  | 'lighten'
  | 'color-dodge'
  | 'color-burn'
  | 'soft-light'
  | 'hard-light'
  | 'difference'
  | 'exclusion'
  | 'hue'
  | 'saturation'
  | 'color'
  | 'luminosity';

export type SurfaceFinishPreset = 'fabric' | 'screen-print' | 'vinyl-gloss' | 'metallic-foil' | 'embroidery';

export interface SurfaceFinish {
  preset: SurfaceFinishPreset;
  /** 0 = mirror gloss, 1 = fully matte fabric */
  roughness: number;
  /** 0 = dielectric, 1 = full metal foil */
  metallic: number;
  /** 0 = flush with fabric, 1 = raised height/puff */
  bump: number;
}

export interface GradientStop {
  offset: number;
  color: string;
}

export interface FillStyle {
  type: 'none' | 'solid' | 'linear' | 'radial';
  color: string;
  stops: GradientStop[];
  angle: number; // degrees for linear gradient
}

export interface StrokeStyle {
  enabled: boolean;
  color: string;
  width: number; // in canonical UV pixels (0..2048 space)
  dash: number[]; // dash pattern in canonical UV pixels
  lineCap: CanvasLineCap;
  lineJoin: CanvasLineJoin;
}

export interface BezierNode {
  id: string;
  /** Position relative to layer local center or canonical space — stored in canonical UV coords [0..2048] */
  x: number;
  y: number;
  /** Absolute coordinates of incoming control handle */
  inX: number;
  inY: number;
  /** Absolute coordinates of outgoing control handle */
  outX: number;
  outY: number;
  type: 'corner' | 'smooth' | 'broken';
}

export type LayerType = 'fill' | 'paint' | 'path' | 'shape' | 'text' | 'svg' | 'image';

export type ShapeKind = 'rect' | 'ellipse' | 'polygon' | 'star' | 'line' | 'chevron';

export interface LayerMask {
  enabled: boolean;
  /** Inverted defaults to false (white = reveal all). */
  inverted: boolean;
  /** Raster mask data canvas id mapped inside maskBufferMap (1024x1024 grayscale alpha). */
  bufferKey: string;
}

export interface LayerTransform {
  x: number; // center X in canonical UV space [0..2048]
  y: number; // center Y in canonical UV space [0..2048]
  width: number;
  height: number;
  rotation: number; // radians
  flipX?: boolean;
  flipY?: boolean;
}

export interface BaseLayer {
  id: string;
  name: string;
  type: LayerType;
  visible: boolean;
  locked: boolean;
  opacity: number; // 0..1
  blendMode: BlendMode;
  clipToBelow: boolean;
  finish: SurfaceFinish;
  mask: LayerMask | null;
  mirror?: MirrorMode;
}

export interface FillLayer extends BaseLayer {
  type: 'fill';
  fill: FillStyle;
  /** Optional panel restriction ('all' covers full UV canvas). */
  targetPanel: PanelId | 'all';
}

export interface PaintLayer extends BaseLayer {
  type: 'paint';
  /** Raster buffer key inside PaintBufferStore */
  bufferKey: string;
}

export interface PathLayer extends BaseLayer {
  type: 'path';
  nodes: BezierNode[];
  closed: boolean;
  fill: FillStyle;
  stroke: StrokeStyle;
}

export interface ShapeLayer extends BaseLayer {
  type: 'shape';
  shape: ShapeKind;
  transform: LayerTransform;
  fill: FillStyle;
  stroke: StrokeStyle;
  cornerRadius: number; // rect
  sides: number; // polygon / star points
  innerRadiusRatio: number; // star inner ratio 0.1..0.95
  chevronDepth: number; // chevron notch 0.1..0.9
}

export interface TextLayer extends BaseLayer {
  type: 'text';
  text: string;
  fontFamily: string;
  fontWeight: number;
  fontSize: number; // canonical UV px
  letterSpacing: number;
  lineHeight: number;
  textAlign: CanvasTextAlign;
  uppercase: boolean;
  arcCurve: number; // -100..+100 jersey arch warp
  fill: FillStyle;
  stroke: StrokeStyle;
  transform: LayerTransform;
}

export interface SvgLayer extends BaseLayer {
  type: 'svg';
  markup: string;
  tintEnabled: boolean;
  tintColor: string;
  transform: LayerTransform;
}

export interface ImageLayer extends BaseLayer {
  type: 'image';
  src: string; // data URL
  naturalWidth: number;
  naturalHeight: number;
  transform: LayerTransform;
}

export type Layer =
  | FillLayer
  | PaintLayer
  | PathLayer
  | ShapeLayer
  | TextLayer
  | SvgLayer
  | ImageLayer;

export interface BrushSettings {
  size: number; // canonical px (4..260)
  hardness: number; // 0..1
  opacity: number; // 0..1
  flow: number; // 0..1
  spacing: number; // 0.05..1.0 ratio of size
  scatter: number; // 0..1
  color: string;
  maskPaintValue: 'white' | 'black'; // reveal vs hide when editing a layer mask
  symmetryX: boolean; // mirrors across each garment panel centerline!
}

export interface UVPanelPolygon {
  id: PanelId;
  label: string;
  shortLabel: string;
  /** Bounds in canonical [0..2048] UV coordinates */
  bounds: { x: number; y: number; w: number; h: number };
  /** Exact normalized silhouette outline points in canonical [0..2048] coords */
  outline: Array<{ x: number; y: number }>;
  /** Center X axis for panel symmetry and alignment */
  centerX: number;
  centerY: number;
}

export interface GarmentUVSpec {
  garment: GarmentType | BottomGarmentType;
  slot: GarmentSlot;
  size: number; // 2048
  panelOrder: PanelId[];
  panels: Partial<Record<PanelId, UVPanelPolygon>>;
}

export interface SceneSettings {
  garment: GarmentType;
  activeSlot: GarmentSlot;
  bottomGarment: BottomGarmentType;
  bottomFabric: FabricType;
  bottomBaseColor: string;
  collar: CollarStyle;
  fabric: FabricType;
  fabricStrength: number; // 0..1.5 normal/weave intensity
  baseColor: string;
  lighting: LightingPreset;
  backdrop: BackdropPreset;
  turntable: boolean;
  showUVGuides: boolean;
  showUVLabels: boolean;
  showBleedMask: boolean;
  showGrid: boolean;
  showWireframeUV: boolean;
  showMeasurements: boolean;
  showFloorGrid: boolean;
  paintOn3D: boolean;
  channelView: ChannelView;
  textureQuality: 1024 | 2048;
  mannequinMode: MannequinMode;
  mannequinModel: MannequinModel;
  bodyType: BodyType;
  showFullKit: boolean;
  shortsColor: string;
  socksColor: string;
  pose: MotionPoseId;
  motionPlaying: boolean;
  motionSpeed: number;
  customMotionName: string | null;
  clothSim: ClothSimSettings;
  mirrorEditMode: MirrorMode;
  gpuMode: GpuComputeMode;
  smoothRigging: boolean;
  showSkeleton: boolean;
  motionPrompt: string;
}

export interface ProjectFile {
  version: 1;
  name: string;
  scene: SceneSettings;
  layers: Layer[];
  bottomLayers?: Layer[];
  paintBuffers: Record<string, string>; // PNG data URLs
}

export const CANVAS_SIZE = 2048;
export const RASTER_BUFFER_SIZE = 1024;

export const SURFACE_FINISH_PRESETS: Record<SurfaceFinishPreset, SurfaceFinish> = {
  fabric: { preset: 'fabric', roughness: 0.88, metallic: 0.0, bump: 0.0 },
  'screen-print': { preset: 'screen-print', roughness: 0.56, metallic: 0.0, bump: 0.25 },
  'vinyl-gloss': { preset: 'vinyl-gloss', roughness: 0.16, metallic: 0.06, bump: 0.35 },
  'metallic-foil': { preset: 'metallic-foil', roughness: 0.2, metallic: 0.96, bump: 0.32 },
  embroidery: { preset: 'embroidery', roughness: 0.68, metallic: 0.12, bump: 0.85 },
};

export const BLEND_MODE_OPTIONS: Array<{ value: BlendMode; label: string; composite: GlobalCompositeOperation }> = [
  { value: 'normal', label: 'Normal', composite: 'source-over' },
  { value: 'multiply', label: 'Multiply', composite: 'multiply' },
  { value: 'screen', label: 'Screen', composite: 'screen' },
  { value: 'overlay', label: 'Overlay', composite: 'overlay' },
  { value: 'darken', label: 'Darken', composite: 'darken' },
  { value: 'lighten', label: 'Lighten', composite: 'lighten' },
  { value: 'color-dodge', label: 'Color Dodge', composite: 'color-dodge' },
  { value: 'color-burn', label: 'Color Burn', composite: 'color-burn' },
  { value: 'soft-light', label: 'Soft Light', composite: 'soft-light' },
  { value: 'hard-light', label: 'Hard Light', composite: 'hard-light' },
  { value: 'difference', label: 'Difference', composite: 'difference' },
  { value: 'exclusion', label: 'Exclusion', composite: 'exclusion' },
  { value: 'hue', label: 'Hue', composite: 'hue' },
  { value: 'saturation', label: 'Saturation', composite: 'saturation' },
  { value: 'color', label: 'Color', composite: 'color' },
  { value: 'luminosity', label: 'Luminosity', composite: 'luminosity' },
];

export const BLEND_MODE_TO_COMPOSITE: Record<BlendMode, GlobalCompositeOperation> = BLEND_MODE_OPTIONS.reduce(
  (acc, item) => {
    acc[item.value] = item.composite;
    return acc;
  },
  {} as Record<BlendMode, GlobalCompositeOperation>
);

export const STUDIO_SWATCHES = [
  '#ffffff',
  '#d4d8df',
  '#1f242d',
  '#0f1115',
  '#c8102e',
  '#e63946',
  '#f4a261',
  '#e9c46a',
  '#d4af37',
  '#1d3557',
  '#0057b8',
  '#0ea5e9',
  '#0f766e',
  '#15803d',
  '#4d7c0f',
  '#b45309',
  '#7c2d12',
  '#475569',
];

export const FONT_OPTIONS = [
  { value: 'Oswald', label: 'Oswald (Athletic)' },
  { value: 'Bebas Neue', label: 'Bebas Neue (Tall)' },
  { value: 'Barlow Condensed', label: 'Barlow Condensed' },
  { value: 'Anton', label: 'Anton (Bold Block)' },
  { value: 'Montserrat', label: 'Montserrat (Club)' },
  { value: 'Inter', label: 'Inter (Clean UI)' },
  { value: 'JetBrains Mono', label: 'JetBrains Mono' },
];

let uidCounter = 1;
export function createId(prefix = 'id'): string {
  uidCounter += 1;
  return `${prefix}_${Date.now().toString(36)}_${uidCounter.toString(36)}`;
}

export function createDefaultFill(color = '#3898ec'): FillStyle {
  return {
    type: 'solid',
    color,
    stops: [
      { offset: 0, color },
      { offset: 1, color: '#0f172a' },
    ],
    angle: 90,
  };
}

export function createDefaultStroke(enabled = false, color = '#ffffff', width = 8): StrokeStyle {
  return {
    enabled,
    color,
    width,
    dash: [],
    lineCap: 'round',
    lineJoin: 'round',
  };
}
