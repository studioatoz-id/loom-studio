import * as THREE from 'three';
import type { FabricType } from '../types/studio';

export interface FabricPBRSet {
  normalMap: THREE.CanvasTexture;
  roughnessScale: number;
  sheen: number;
  sheenRoughness: number;
  repeatX: number;
  repeatY: number;
}

/** Converts a grayscale height field into an OpenGL tangent-space normal map CanvasTexture. */
function heightToNormalCanvas(height: Float32Array, size: number, strength: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  const d = img.data;

  const sample = (x: number, y: number) => {
    const wx = ((x % size) + size) % size;
    const wy = ((y % size) + size) % size;
    return height[wy * size + wx];
  };

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (sample(x + 1, y) - sample(x - 1, y)) * strength;
      const dy = (sample(x, y + 1) - sample(x, y - 1)) * strength;
      const nx = -dx;
      const ny = dy;
      const nz = 1.0;
      const len = Math.hypot(nx, ny, nz) || 1;
      const i = (y * size + x) * 4;
      d[i] = Math.round(((nx / len) * 0.5 + 0.5) * 255);
      d[i + 1] = Math.round(((ny / len) * 0.5 + 0.5) * 255);
      d[i + 2] = Math.round(((nz / len) * 0.5 + 0.5) * 255);
      d[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

/** Generates a deterministic tileable micro-weave height field per fabric type. */
function generateWeaveHeight(type: FabricType, size: number): Float32Array {
  const h = new Float32Array(size * size);
  const TAU = Math.PI * 2;

  for (let y = 0; y < size; y++) {
    const ny = y / size;
    for (let x = 0; x < size; x++) {
      const nx = x / size;
      let val = 0.5;

      if (type === 'athletic-mesh') {
        // Birdseye athletic jersey eyelet honeycomb knit
        const cellsX = 16;
        const cellsY = 20;
        const u = nx * cellsX;
        const v = ny * cellsY;
        const row = Math.floor(v);
        const fu = ((u + (row % 2) * 0.5) % 1) - 0.5;
        const fv = (v % 1) - 0.5;
        const dist = Math.hypot(fu * 1.1, fv * 1.35);
        const pore = Math.exp(-dist * dist * 16.0);
        const wale = Math.cos(u * TAU * 2) * 0.08 + Math.sin(v * TAU) * 0.06;
        val = 0.65 - pore * 0.52 + wale;
      } else if (type === 'cotton-jersey') {
        // Soft single-jersey V-shaped knit wales
        const wales = 24;
        const courses = 32;
        const u = nx * wales;
        const v = ny * courses;
        const col = Math.floor(u);
        const fu = (u % 1) - 0.5;
        const chevron = Math.sin((v + Math.abs(fu) * 1.8) * TAU) * 0.22;
        const rib = Math.cos(u * TAU) * 0.26;
        const micro = Math.sin((nx * 48 + col * 0.5) * TAU) * 0.04;
        val = 0.5 + rib * 0.55 + chevron * 0.45 + micro;
      } else if (type === 'heavy-pique') {
        // Textured polo / streetwear honeycomb pique
        const gx = 14;
        const gy = 14;
        const u = nx * gx;
        const v = ny * gy;
        const diamond = Math.abs(((u + v) % 1) - 0.5) + Math.abs(((u - v + gy) % 1) - 0.5);
        const ridge = Math.sin(u * TAU) * Math.sin(v * TAU) * 0.16;
        val = 0.28 + diamond * 0.62 + ridge;
      } else {
        // Satin sublimation: ultra-fine tight twill weave
        const twill = Math.sin((nx * 36 + ny * 36) * TAU) * 0.14;
        const weft = Math.cos(ny * 48 * TAU) * 0.08;
        val = 0.5 + twill + weft;
      }

      h[y * size + x] = val;
    }
  }
  return h;
}

const cache = new Map<FabricType, FabricPBRSet>();

export function getFabricPBRSet(type: FabricType): FabricPBRSet {
  const cached = cache.get(type);
  if (cached) return cached;

  const size = 256;
  const strengthMap: Record<FabricType, number> = {
    'athletic-mesh': 2.6,
    'cotton-jersey': 1.8,
    'heavy-pique': 2.8,
    'satin-sub': 0.9,
  };
  const repeatMap: Record<FabricType, [number, number]> = {
    'athletic-mesh': [20, 20],
    'cotton-jersey': [24, 24],
    'heavy-pique': [18, 18],
    'satin-sub': [28, 28],
  };
  const materialProps: Record<FabricType, { roughnessScale: number; sheen: number; sheenRoughness: number }> = {
    'athletic-mesh': { roughnessScale: 0.92, sheen: 0.32, sheenRoughness: 0.62 },
    'cotton-jersey': { roughnessScale: 0.98, sheen: 0.58, sheenRoughness: 0.78 },
    'heavy-pique': { roughnessScale: 1.0, sheen: 0.45, sheenRoughness: 0.85 },
    'satin-sub': { roughnessScale: 0.66, sheen: 0.42, sheenRoughness: 0.4 },
  };

  const height = generateWeaveHeight(type, size);
  const normalCanvas = heightToNormalCanvas(height, size, strengthMap[type]);
  const normalMap = new THREE.CanvasTexture(normalCanvas);
  normalMap.wrapS = THREE.RepeatWrapping;
  normalMap.wrapT = THREE.RepeatWrapping;
  const [rx, ry] = repeatMap[type];
  normalMap.repeat.set(rx, ry);
  normalMap.anisotropy = 4;
  normalMap.needsUpdate = true;

  const set: FabricPBRSet = {
    normalMap,
    ...materialProps[type],
    repeatX: rx,
    repeatY: ry,
  };
  cache.set(type, set);
  return set;
}
