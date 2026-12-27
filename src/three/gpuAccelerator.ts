import type * as THREE from 'three';
import type { ClothSimSettings, GpuComputeMode } from '../types/studio';
import { probeNeDOWebGPU } from './nedoCloth';

export interface ClientGPUInfo {
  tier: 'webgpu' | 'webgl2' | 'software';
  webgpuAvailable: boolean;
  adapterLabel: string;
  webglRenderer: string;
  isSoftwareRenderer: boolean;
  summary: string;
}

const SOFTWARE_RE = /swiftshader|llvmpipe|software|basic render driver|microsoft basic/i;

function readWebGLRendererName(renderer?: THREE.WebGLRenderer): string {
  if (!renderer) return 'Unknown WebGL';
  try {
    const gl = renderer.getContext();
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    if (dbg) {
      const name = String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || '').trim();
      if (name) return name;
    }
    return String(gl.getParameter(gl.RENDERER) || 'WebGL2').trim();
  } catch {
    return 'WebGL2';
  }
}

function shortenGpuName(raw: string): string {
  return raw
    .replace(/^ANGLE\s*\([^,]*,\s*/i, '')
    .replace(/\s*\(0x[0-9a-f]+\).*/i, '')
    .replace(/Direct3D11.*$/i, '')
    .replace(/\s*vs_\d+_\d+.*$/i, '')
    .replace(/\)$/, '')
    .trim()
    .slice(0, 40) || 'GPU';
}

/**
 * Probes the user's client-side GPU (WebGPU compute adapter + hardware WebGL2 renderer)
 * so LoomStudio can automatically enable WebGPU cloth simulation, GPU DQS skinning,
 * and adaptive solver iteration budgets on client hardware.
 */
export async function detectClientGPU(renderer?: THREE.WebGLRenderer): Promise<ClientGPUInfo> {
  const webglRenderer = readWebGLRendererName(renderer);
  const isSoftwareRenderer = SOFTWARE_RE.test(webglRenderer);

  let webgpuAvailable = false;
  let adapterLabel = shortenGpuName(webglRenderer);

  const gpu =
    typeof navigator !== 'undefined'
      ? (navigator as Navigator & {
          gpu?: {
            requestAdapter?: () => Promise<{
              info?: { description?: string; device?: string; vendor?: string };
              isFallbackAdapter?: boolean;
            } | null>;
          };
        }).gpu
      : undefined;

  if (gpu && typeof gpu.requestAdapter === 'function') {
    try {
      const adapter = (await gpu.requestAdapter()) as {
        info?: { description?: string; device?: string; vendor?: string; isFallbackAdapter?: boolean };
        isFallbackAdapter?: boolean;
      } | null;
      const isFallback = Boolean(adapter?.isFallbackAdapter || adapter?.info?.isFallbackAdapter);
      if (adapter && !isFallback) {
        const probe = await probeNeDOWebGPU();
        webgpuAvailable = probe.available;
        const info = adapter.info;
        const rawLabel = info?.description || info?.device || info?.vendor;
        if (rawLabel) adapterLabel = shortenGpuName(rawLabel);
      }
    } catch {
      webgpuAvailable = false;
    }
  }

  const tier: ClientGPUInfo['tier'] =
    webgpuAvailable && !isSoftwareRenderer
      ? 'webgpu'
      : !isSoftwareRenderer
      ? 'webgl2'
      : 'software';

  const summary =
    tier === 'webgpu'
      ? `WebGPU Compute · ${adapterLabel}`
      : tier === 'webgl2'
      ? `WebGL2 DQS GPU · ${adapterLabel}`
      : `Software Fallback · ${adapterLabel}`;

  return {
    tier,
    webgpuAvailable,
    adapterLabel,
    webglRenderer,
    isSoftwareRenderer,
    summary,
  };
}

/**
 * Resolves effective cloth solver backend & iteration budget from user's GPU preference
 * and actual client hardware capability.
 */
export function resolveEffectiveClothSettings(
  base: ClothSimSettings,
  gpuMode: GpuComputeMode,
  gpuInfo: ClientGPUInfo | null
): ClothSimSettings {
  if (gpuMode === 'cpu-eco') {
    return {
      ...base,
      solver: 'nedo-iter',
      iterations: Math.min(base.iterations, 3),
    };
  }
  if (gpuMode === 'gpu-boost') {
    const canBoost = !gpuInfo?.isSoftwareRenderer;
    return {
      ...base,
      solver: gpuInfo?.webgpuAvailable ? 'nedo-webgpu' : 'nedo-iter',
      iterations: canBoost ? Math.min(10, Math.max(base.iterations, 7)) : base.iterations,
    };
  }
  // 'auto'
  return {
    ...base,
    solver: gpuInfo?.tier === 'webgpu' ? 'nedo-webgpu' : base.solver,
  };
}
