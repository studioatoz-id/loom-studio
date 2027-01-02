import type { BodyType, ClothSimSettings, FabricType, PanelId } from './studio';

export type AppTheme = 'auto' | 'light' | 'dark';
export type PatternUnit = 'mm' | 'cm';
export type Workspace2DMode = 'pattern' | 'artwork';
export type SimMeshDensity = 'fast' | 'standard' | 'fine';
export type SimStatus = 'settled' | 'simulating' | 'paused' | 'unsewn';
export type FusingStrength = 'none' | 'light' | 'medium' | 'firm';

export type PatternToolId =
  | 'select'
  | 'rect'
  | 'pen'
  | 'add-point'
  | 'curve'
  | 'dart'
  | 'notch'
  | 'internal-line'
  | 'cut'
  | 'sew';

export type LiveDrapeFabricId =
  | 'jersey'
  | 'poplin'
  | 'denim'
  | 'satin'
  | 'chiffon'
  | 'suiting'
  | 'canvas'
  | 'fleece';

export interface LiveDrapeFabricSpec {
  id: LiveDrapeFabricId;
  name: string;
  desc: string;
  /** Physical properties (LiveDrape-aligned units) */
  weightGsm: number;
  stretch: number; // 0..100
  stiffness: number; // 0..100
  grip: number; // 0..100 (friction)
  thicknessMm: number; // 0.2..4.0
  /** PBR appearance */
  roughness: number; // 0..100
  metalness: number; // 0..100
  opacity: number; // 0..100
  defaultColor: string;
  /** Maps cleanly to LoomStudio's procedural fabric weave normal set */
  loomFabric: FabricType;
  weaveStrength: number;
}

export const LIVEDRAPE_FABRICS: LiveDrapeFabricSpec[] = [
  {
    id: 'jersey',
    name: 'Jersey',
    desc: 'Soft knit drape for tees & sportswear',
    weightGsm: 180,
    stretch: 62,
    stiffness: 24,
    grip: 56,
    thicknessMm: 0.55,
    roughness: 88,
    metalness: 0,
    opacity: 100,
    defaultColor: '#e2e4e8',
    loomFabric: 'cotton-jersey',
    weaveStrength: 0.65,
  },
  {
    id: 'poplin',
    name: 'Poplin',
    desc: 'Crisp woven shirting with light sheen',
    weightGsm: 125,
    stretch: 12,
    stiffness: 52,
    grip: 42,
    thicknessMm: 0.35,
    roughness: 74,
    metalness: 0,
    opacity: 100,
    defaultColor: '#f2f3f5',
    loomFabric: 'athletic-mesh',
    weaveStrength: 0.42,
  },
  {
    id: 'denim',
    name: 'Denim',
    desc: 'Structured twill for jeans & jackets',
    weightGsm: 380,
    stretch: 10,
    stiffness: 84,
    grip: 78,
    thicknessMm: 1.25,
    roughness: 92,
    metalness: 0,
    opacity: 100,
    defaultColor: '#2c425d',
    loomFabric: 'heavy-pique',
    weaveStrength: 1.15,
  },
  {
    id: 'satin',
    name: 'Satin',
    desc: 'Liquid drape with luminous specular finish',
    weightGsm: 110,
    stretch: 18,
    stiffness: 16,
    grip: 22,
    thicknessMm: 0.3,
    roughness: 24,
    metalness: 18,
    opacity: 100,
    defaultColor: '#d7dce5',
    loomFabric: 'satin-sub',
    weaveStrength: 0.25,
  },
  {
    id: 'chiffon',
    name: 'Chiffon',
    desc: 'Featherlight sheer drape for dresses',
    weightGsm: 65,
    stretch: 14,
    stiffness: 10,
    grip: 30,
    thicknessMm: 0.2,
    roughness: 68,
    metalness: 0,
    opacity: 82,
    defaultColor: '#edeae6',
    loomFabric: 'satin-sub',
    weaveStrength: 0.2,
  },
  {
    id: 'suiting',
    name: 'Suiting',
    desc: 'Balanced wool blend for tailored structure',
    weightGsm: 260,
    stretch: 14,
    stiffness: 68,
    grip: 64,
    thicknessMm: 0.85,
    roughness: 86,
    metalness: 0,
    opacity: 100,
    defaultColor: '#363b42',
    loomFabric: 'heavy-pique',
    weaveStrength: 0.8,
  },
  {
    id: 'canvas',
    name: 'Canvas',
    desc: 'Heavy flat weave for cloaks & outerwear',
    weightGsm: 420,
    stretch: 6,
    stiffness: 92,
    grip: 86,
    thicknessMm: 1.6,
    roughness: 96,
    metalness: 0,
    opacity: 100,
    defaultColor: '#d5cdb8',
    loomFabric: 'heavy-pique',
    weaveStrength: 1.3,
  },
  {
    id: 'fleece',
    name: 'Fleece',
    desc: 'Plush thick knit for hoodies & robes',
    weightGsm: 320,
    stretch: 44,
    stiffness: 42,
    grip: 74,
    thicknessMm: 2.1,
    roughness: 98,
    metalness: 0,
    opacity: 100,
    defaultColor: '#485261',
    loomFabric: 'cotton-jersey',
    weaveStrength: 0.95,
  },
];

export interface FabricCustomState {
  presetId: LiveDrapeFabricId;
  weightGsm: number;
  stretch: number;
  stiffness: number;
  grip: number;
  thicknessMm: number;
  roughness: number;
  metalness: number;
  opacity: number;
  color: string;
}

export function fabricToClothSettings(
  fab: FabricCustomState,
  current: ClothSimSettings,
  density: SimMeshDensity
): ClothSimSettings {
  const stretchStiffness = Math.round(6 + ((100 - fab.stretch) / 100) * 52);
  const bendStiffness = Number((0.08 + (fab.stiffness / 100) * 0.88).toFixed(2));
  const friction = Number((0.1 + (fab.grip / 100) * 0.85).toFixed(2));
  const iterations = density === 'fast' ? 3 : density === 'fine' ? 9 : 6;
  return {
    ...current,
    stretchStiffness,
    bendStiffness,
    friction,
    iterations,
  };
}

export interface BodyMeasurementSpec {
  id: BodyType;
  label: string;
  heightCm: number;
  chestCm: number;
  waistCm: number;
  hipCm: number;
  shoulderCm: number;
}

export const BODY_MEASUREMENTS: Record<BodyType, BodyMeasurementSpec> = {
  neutral: {
    id: 'neutral',
    label: 'Neutral, medium, 174 cm',
    heightCm: 174,
    chestCm: 93,
    waistCm: 77,
    hipCm: 92,
    shoulderCm: 42,
  },
  male: {
    id: 'male',
    label: 'Man, medium, 177 cm',
    heightCm: 177,
    chestCm: 97,
    waistCm: 80,
    hipCm: 94,
    shoulderCm: 45,
  },
  female: {
    id: 'female',
    label: 'Woman, medium, 167 cm',
    heightCm: 167,
    chestCm: 88,
    waistCm: 69,
    hipCm: 95,
    shoulderCm: 39,
  },
};

export interface Vec2Mm {
  x: number;
  y: number;
}

export interface PatternEdge {
  id: string;
  index: number; // 1-based display index like LiveDrape ("edge 1")
  label: string;
  start: Vec2Mm;
  end: Vec2Mm;
  /** Optional quadratic Bezier control point in piece-local mm coordinates */
  ctrl?: Vec2Mm;
  seamAllowanceMm: number;
}

export interface PatternNotch {
  id: string;
  edgeId: string;
  /** Normalized 0..1 along edge */
  t: number;
  kind: 'single' | 'double' | 'v';
}

export interface PatternDart {
  id: string;
  edgeId: string;
  t: number; // position along edge 0..1
  widthMm: number;
  lengthMm: number;
}

export interface PatternInternalLine {
  id: string;
  kind: 'line' | 'rect' | 'circle';
  points: Vec2Mm[]; // piece-local mm
  label?: string;
}

export interface PatternPiece {
  id: string;
  name: string;
  panelId?: PanelId;
  /** Position of piece bounding box top-left on drafting table (mm) */
  x: number;
  y: number;
  rotationDeg: number;
  grainAngleDeg: number;
  seamAllowanceMm: number;
  fusing: FusingStrength;
  fabricPreset: LiveDrapeFabricId;
  colorOverride: string | null;
  flipped: boolean;
  edges: PatternEdge[];
  notches: PatternNotch[];
  darts: PatternDart[];
  internalLines: PatternInternalLine[];
}

export interface SeamLink {
  id: string;
  pieceAId: string;
  edgeAId: string;
  pieceBId: string;
  edgeBId: string;
  label: string;
  color: string;
  easeRatio: number; // 1.0 = exact match
  flipped: boolean;
  kind: 'edge' | 'internal' | 'tuck';
}

export type PatternSelection =
  | { kind: 'none' }
  | { kind: 'piece'; pieceId: string }
  | { kind: 'edge'; pieceId: string; edgeId: string }
  | { kind: 'point'; pieceId: string; edgeId: string }
  | { kind: 'seam'; seamId: string };

export interface SewingPatternDoc {
  pieces: PatternPiece[];
  seams: SeamLink[];
}

export const SEAM_PAIR_PALETTE = [
  '#2257e0', // royal blue (shoulders)
  '#d94862', // rose crimson (armhole front)
  '#8b4cb8', // plum (armhole back)
  '#268f5c', // emerald green (side seams)
  '#c47a1a', // warm ochre (sleeve underarm)
  '#0f8699', // deep teal (collar / cuffs)
  '#b5532a', // terracotta (center / hem)
  '#4e657d', // slate steel (extra seams)
];

export const SIM_MESH_PRESETS: Array<{
  id: SimMeshDensity;
  label: string;
  spacingMm: number;
  desc: string;
}> = [
  { id: 'fast', label: 'Fast mesh', spacingMm: 20, desc: '20 mm spacing · fluid mobile preview' },
  { id: 'standard', label: 'Standard mesh', spacingMm: 14, desc: '14 mm spacing · balanced drape & speed' },
  { id: 'fine', label: 'Fine mesh', spacingMm: 10, desc: '10 mm spacing · crispest folds & pleats' },
];
