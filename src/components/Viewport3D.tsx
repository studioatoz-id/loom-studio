import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import { BVHLoader } from 'three/examples/jsm/loaders/BVHLoader.js';
import {
  Activity,
  Bone,
  Camera,
  Cpu,
  FileUp,
  Grid,
  Link2,
  Paintbrush,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  Ruler,
  Shirt,
  Thermometer,
  User,
  Video,
  Wind,
} from 'lucide-react';
import { BODY_MEASUREMENTS } from '../types/pattern';
import type { SimStatus } from '../types/pattern';
import { buildRiggedGarment } from '../three/garmentBuilder';
import type { BuiltRiggedGarment } from '../three/garmentBuilder';
import { getFabricPBRSet } from '../three/fabricMaps';
import { MOTION_PRESETS, retargetAnimationClip } from '../three/motionLibrary';
import type { PoseId } from '../three/motionLibrary';
import { evaluateGaitMetrics } from '../three/gaitMotion';
import { isMocapLoaded, loadMocapLibrary } from '../three/mocapLibrary';
import { MotionBlender } from '../three/motionBlender';
import { parseMotionPrompt } from '../three/motionDirector';
import { detectClientGPU, resolveEffectiveClothSettings } from '../three/gpuAccelerator';
import type { ClientGPUInfo } from '../three/gpuAccelerator';
import { attachSmoothDQSSkinning } from '../three/smoothRigging';
import { getHeatmapCanvas } from '../editor/compositor';
import { CANVAS_SIZE } from '../types/studio';
import type {
  BodyType,
  BottomGarmentType,
  ChannelView,
  GarmentSlot,
  GpuComputeMode,
  MannequinMode,
  MotionPoseId,
  SceneSettings,
} from '../types/studio';
import type { CompositeTargets } from '../editor/compositor';

export type CameraPresetId = 'hero' | 'front' | 'torso' | 'pants' | 'back' | 'left' | 'right' | 'collar';

export interface Viewport3DHandle {
  setCameraPreset: (preset: CameraPresetId) => void;
  captureSnapshot: (transparentBg: boolean) => string;
  exportGLB: (filename: string) => void;
  importMotionFile: (file: File) => Promise<void>;
  resetCloth: () => void;
  triggerUnsewnDrape: () => void;
  recordTurntableVideo: () => void;
  scrubMotion: (norm01: number) => void;
  runDirectedPrompt: (prompt: string) => { summary: string; suggestedWind?: number };
}

interface Viewport3DProps {
  scene: SceneSettings;
  textureTargets: CompositeTargets;
  textureVersion: number;
  bottomTextureTargets: CompositeTargets;
  bottomTextureVersion: number;
  resolvedTheme?: 'light' | 'dark';
  simStatus?: SimStatus;
  onUpdateScene: (patch: Partial<SceneSettings>) => void;
  onPaint3DStroke: (
    uv0: { u: number; v: number },
    uv1: { u: number; v: number },
    phase: 'start' | 'move' | 'end',
    slot: GarmentSlot
  ) => void;
  onTriggerMotionUpload: () => void;
  onNotify: (msg: string) => void;
  onGpuInfo?: (info: ClientGPUInfo) => void;
  onTelemetry?: (data: {
    fps: number;
    progress: { current: number; duration: number; normalized: number; activeStageLabel: string | null };
    backends: { top: string; bottom: string };
  }) => void;
  paused?: boolean;
}

function createBackdropGradientStyle(preset: SceneSettings['backdrop'], resolvedTheme: 'light' | 'dark' = 'light'): string {
  if (preset === 'cyclorama') {
    return 'radial-gradient(circle at 50% 42%, #f5f5f3 0%, #e7e7e3 70%, #d9d9d4 100%)';
  }
  if (preset === 'crimson-stage') {
    return 'radial-gradient(circle at 50% 42%, #4a121b 0%, #260a10 60%, #120508 100%)';
  }
  if (preset === 'transparent') {
    return 'repeating-conic-gradient(#d8d8d5 0% 25%, #ecece9 0% 50%) 50% / 20px 20px';
  }
  if (preset === 'charcoal') {
    return 'radial-gradient(circle at 50% 38%, #282a30 0%, #1a1b20 65%, #121316 100%)';
  }
  if (resolvedTheme === 'light') {
    return 'radial-gradient(circle at 50% 40%, #f4f4f1 0%, #e9e9e5 68%, #deded9 100%)';
  }
  // studio-grid (dark mode)
  return 'radial-gradient(circle at 50% 42%, #2a2d34 0%, #1e2025 65%, #16171b 100%)';
}

export const Viewport3D = forwardRef<Viewport3DHandle, Viewport3DProps>(function Viewport3D(
  {
    scene,
    textureTargets,
    textureVersion,
    bottomTextureTargets,
    bottomTextureVersion,
    resolvedTheme = 'light',
    simStatus = 'settled',
    onUpdateScene,
    onPaint3DStroke,
    onTriggerMotionUpload,
    onNotify,
    onGpuInfo,
    onTelemetry,
    paused = false,
  },
  ref
) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [hoveredPanel, setHoveredPanel] = useState<string | null>(null);
  const [webglError, setWebglError] = useState<string | null>(null);
  const [detectedGpuTier, setDetectedGpuTier] = useState<string>('pending');
  const [showMeasure3D, setShowMeasure3D] = useState(false);
  const [showSeams3D, setShowSeams3D] = useState(false);
  const [viewMenuOpen, setViewMenuOpen] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const pausedRef = useRef(paused);
  const texturesDirtyRef = useRef(false);
  const bottomTexturesDirtyRef = useRef(false);
  const lastBottomRef = useRef<Exclude<BottomGarmentType, 'none'>>(
    scene.bottomGarment !== 'none' ? scene.bottomGarment : 'straight-pants'
  );
  if (scene.bottomGarment !== 'none') lastBottomRef.current = scene.bottomGarment;
  const rafIdRef = useRef(0);
  const animateFnRef = useRef<(() => void) | null>(null);
  const updateSizeFnRef = useRef<(() => void) | null>(null);
  const gpuInfoRef = useRef<ClientGPUInfo | null>(null);
  const scrubRef = useRef<number | null>(null);
  const smoothDqsUniformRef = useRef<{ value: number }>({ value: scene.smoothRigging ? 1.0 : 0.0 });
  const motionBlenderRef = useRef<MotionBlender>(new MotionBlender());
  const onGpuInfoRef = useRef(onGpuInfo);
  const onTelemetryRef = useRef(onTelemetry);
  onGpuInfoRef.current = onGpuInfo;
  onTelemetryRef.current = onTelemetry;
  pausedRef.current = paused;

  const threeRef = useRef<{
    renderer: THREE.WebGLRenderer;
    threeScene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    controls: OrbitControls;
    material: THREE.MeshPhysicalMaterial;
    bottomMaterial: THREE.MeshPhysicalMaterial;
    channelMaterial: THREE.MeshBasicMaterial;
    bottomChannelMaterial: THREE.MeshBasicMaterial;
    weightsMaterial: THREE.MeshStandardMaterial;
    colorTex: THREE.CanvasTexture;
    roughTex: THREE.CanvasTexture;
    metalTex: THREE.CanvasTexture;
    bumpTex: THREE.CanvasTexture;
    bottomColorTex: THREE.CanvasTexture;
    bottomRoughTex: THREE.CanvasTexture;
    bottomMetalTex: THREE.CanvasTexture;
    bottomBumpTex: THREE.CanvasTexture;
    heatmapTex: THREE.CanvasTexture;
    garment: BuiltRiggedGarment | null;
    mixer: THREE.AnimationMixer | null;
    customClip: THREE.AnimationClip | null;
    floorGroup: THREE.Group;
    gridHelper: THREE.GridHelper;
    glossFloor: THREE.Mesh;
    keyLight: THREE.DirectionalLight;
    rimLight: THREE.DirectionalLight;
    fillLight: THREE.DirectionalLight;
    hemiLight: THREE.HemisphereLight;
    animTargetPos: THREE.Vector3 | null;
    animTargetLook: THREE.Vector3 | null;
    sceneSettings: SceneSettings;
    prevPose: MotionPoseId;
    lastFrameMs: number;
    fpsAccumFrames: number;
    fpsAccumTime: number;
    lastFps: number;
    isPainting: boolean;
    lastSlot: GarmentSlot;
    lastUV: { u: number; v: number } | null;
    raycaster: THREE.Raycaster;
    onPaintCb: Viewport3DProps['onPaint3DStroke'];
  } | null>(null);

  useEffect(() => {
    if (threeRef.current) {
      threeRef.current.sceneSettings = scene;
      threeRef.current.onPaintCb = onPaint3DStroke;
    }
  }, [scene, onPaint3DStroke]);

  // Properly framed cameras for BOTH full 1.78m mannequin AND close-up torso/pants/collar views!
  const applyCameraPreset = (preset: CameraPresetId, instant = false) => {
    const ctx = threeRef.current;
    if (!ctx) return;
    const isGhost = ctx.sceneSettings.mannequinMode === 'ghost';

    const map: Record<CameraPresetId, { pos: [number, number, number]; look: [number, number, number] }> = {
      hero: isGhost
        ? { pos: [0.68, 1.24, 1.72], look: [0, 1.15, 0] }
        : { pos: [1.38, 1.22, 3.92], look: [0, 0.88, 0] },
      front: isGhost
        ? { pos: [0, 1.16, 1.85], look: [0, 1.15, 0] }
        : { pos: [0, 1.02, 4.18], look: [0, 0.88, 0] },
      torso: { pos: [0.22, 1.2, 1.62], look: [0, 1.14, 0] },
      pants: { pos: [0.68, 0.64, 1.92], look: [0, 0.56, 0] },
      back: isGhost
        ? { pos: [0, 1.16, -1.85], look: [0, 1.15, 0] }
        : { pos: [0, 1.02, -4.18], look: [0, 0.88, 0] },
      left: { pos: [4.05, 1.02, 0], look: [0, 0.88, 0] },
      right: { pos: [-4.05, 1.02, 0], look: [0, 0.88, 0] },
      collar: { pos: [0.18, 1.54, 0.84], look: [0, 1.38, 0] },
    };

    const target = map[preset];
    const isPortrait = ctx.camera.aspect > 0 && ctx.camera.aspect < 0.85;
    const distScale = isPortrait && (preset === 'hero' || preset === 'front' || preset === 'back' || preset === 'left' || preset === 'right') ? 1.24 : 1.0;
    const lookY = isPortrait ? target.look[1] + 0.14 : target.look[1];
    const px = target.pos[0] * distScale;
    const py = target.pos[1] + (isPortrait ? 0.10 : 0);
    const pz = target.pos[2] * distScale;

    if (instant) {
      ctx.camera.position.set(px, py, pz);
      ctx.controls.target.set(target.look[0], lookY, target.look[2]);
      ctx.controls.update();
      ctx.animTargetPos = null;
      ctx.animTargetLook = null;
    } else {
      ctx.animTargetPos = new THREE.Vector3(px, py, pz);
      ctx.animTargetLook = new THREE.Vector3(target.look[0], lookY, target.look[2]);
    }
  };

  useImperativeHandle(ref, () => ({
    setCameraPreset: (preset) => applyCameraPreset(preset, false),
    captureSnapshot: (transparentBg: boolean) => {
      const ctx = threeRef.current;
      if (!ctx) return '';
      const prevAlpha = ctx.renderer.getClearAlpha();
      const prevBg = ctx.threeScene.background;
      const prevFloor = ctx.floorGroup.visible;
      if (transparentBg) {
        ctx.threeScene.background = null;
        ctx.renderer.setClearAlpha(0);
        ctx.floorGroup.visible = false;
      } else {
        const bgHex =
          scene.backdrop === 'cyclorama'
            ? 0xdde0e6
            : scene.backdrop === 'crimson-stage'
            ? 0x260a10
            : 0x262930;
        ctx.threeScene.background = new THREE.Color(bgHex);
        ctx.renderer.setClearAlpha(1);
      }
      ctx.renderer.render(ctx.threeScene, ctx.camera);
      const url = ctx.renderer.domElement.toDataURL('image/png');
      ctx.threeScene.background = prevBg;
      ctx.renderer.setClearAlpha(prevAlpha);
      ctx.floorGroup.visible = prevFloor;
      ctx.renderer.render(ctx.threeScene, ctx.camera);
      return url;
    },
    exportGLB: (filename: string) => {
      const ctx = threeRef.current;
      if (!ctx || !ctx.garment) return;
      const exporter = new GLTFExporter();
      exporter.parse(
        ctx.garment.root,
        (result) => {
          const blob = new Blob([result as ArrayBuffer], { type: 'model/gltf-binary' });
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = filename;
          a.click();
          setTimeout(() => URL.revokeObjectURL(url), 1000);
        },
        (err) => console.error('GLB export failed:', err),
        { binary: true }
      );
    },
    importMotionFile: async (file: File) => {
      const ctx = threeRef.current;
      if (!ctx || !ctx.garment) return;
      const url = URL.createObjectURL(file);
      try {
        let rawClip: THREE.AnimationClip | null = null;
        let sourceRoot: THREE.Object3D | null = null;
        const lowerName = file.name.toLowerCase();
        if (lowerName.endsWith('.fbx')) {
          const loader = new FBXLoader();
          const obj = await loader.loadAsync(url);
          sourceRoot = obj;
          if (obj.animations && obj.animations.length > 0) rawClip = obj.animations[0];
        } else if (lowerName.endsWith('.bvh')) {
          const loader = new BVHLoader();
          const bvh = await loader.loadAsync(url);
          if (bvh.clip) rawClip = bvh.clip;
        } else {
          const loader = new GLTFLoader();
          const gltf = await loader.loadAsync(url);
          sourceRoot = gltf.scene;
          if (gltf.animations && gltf.animations.length > 0) rawClip = gltf.animations[0];
        }
        if (!rawClip) {
          onNotify('No animation clip found inside file');
          return;
        }
        const retargeted = retargetAnimationClip(rawClip, ctx.garment.bones, sourceRoot);
        if (retargeted.tracks.length === 0) {
          onNotify('Could not match Mixamo/BVH humanoid bone names in clip');
          return;
        }
        ctx.customClip = retargeted;
        ctx.mixer?.stopAllAction();
        ctx.mixer = new THREE.AnimationMixer(ctx.garment.root);
        ctx.mixer.clipAction(retargeted).play();
        onUpdateScene({
          pose: 'custom',
          motionPlaying: true,
          customMotionName: file.name.replace(/\.[^.]+$/, ''),
        });
        onNotify(`Loaded motion: ${file.name} (${retargeted.tracks.length} tracks)`);
      } catch (e) {
        console.error(e);
        onNotify('Failed to load FBX/GLB/BVH motion file');
      } finally {
        URL.revokeObjectURL(url);
      }
    },
    resetCloth: () => {
      threeRef.current?.garment?.clothController.reset();
      threeRef.current?.garment?.bottomPart?.clothController.reset();
    },
    triggerUnsewnDrape: () => {
      threeRef.current?.garment?.clothController.triggerUnsewnDrape(0.044);
      onUpdateScene({ clothSim: { ...scene.clothSim, enabled: true } });
    },
    recordTurntableVideo: () => {
      const ctx = threeRef.current;
      if (!ctx || isRecording) return;
      const canvas = ctx.renderer.domElement;
      if (typeof canvas.captureStream !== 'function' || typeof MediaRecorder === 'undefined') {
        onNotify('Video recording not supported in this browser');
        return;
      }
      try {
        const stream = canvas.captureStream(30);
        const rec = new MediaRecorder(stream, { mimeType: 'video/webm' });
        const chunks: Blob[] = [];
        rec.ondataavailable = (e) => {
          if (e.data.size > 0) chunks.push(e.data);
        };
        rec.onstop = () => {
          const blob = new Blob(chunks, { type: 'video/webm' });
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = 'loomstudio-turntable.webm';
          a.click();
          setTimeout(() => URL.revokeObjectURL(url), 1500);
          setIsRecording(false);
          onUpdateScene({ turntable: false });
          onNotify('Saved 4s turntable video (.webm)');
        };
        setIsRecording(true);
        onUpdateScene({ turntable: true });
        rec.start();
        onNotify('Recording 4s turntable video…');
        window.setTimeout(() => rec.stop(), 4000);
      } catch {
        setIsRecording(false);
        onNotify('Could not start video recording');
      }
    },
    scrubMotion: (norm01: number) => {
      scrubRef.current = norm01;
      const ctx = threeRef.current;
      if (ctx?.garment && ctx.sceneSettings.pose !== 'custom') {
        const effPose = ctx.sceneSettings.pose === 'directed' ? 'directed' : (ctx.sceneSettings.pose as PoseId);
        motionBlenderRef.current.step(
          ctx.garment.bones,
          0,
          effPose,
          false,
          ctx.sceneSettings.motionSpeed,
          ctx.sceneSettings.smoothRigging,
          norm01
        );
        ctx.garment.updateSkeletonOverlay();
        const effSim = resolveEffectiveClothSettings(ctx.sceneSettings.clothSim, ctx.sceneSettings.gpuMode, gpuInfoRef.current);
        ctx.garment.clothController.update(1 / 60, effSim);
        ctx.garment.bottomPart?.clothController.update(1 / 60, effSim);
        ctx.renderer.render(ctx.threeScene, ctx.camera);
        scrubRef.current = null;
      }
    },
    runDirectedPrompt: (prompt: string) => {
      const plan = parseMotionPrompt(prompt);
      motionBlenderRef.current.setDirectedPlan(plan);
      return { summary: plan.summary, suggestedWind: plan.suggestedWind };
    },
  }));

  // Initialize Three.js Studio Engine
  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        canvas,
        antialias: true,
        alpha: true,
        preserveDrawingBuffer: true,
        powerPreference: 'high-performance',
      });
    } catch (e) {
      setWebglError('WebGL could not be initialized in this browser context.');
      console.error(e);
      return;
    }

    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 0.96; // Rich deep colors without highlight washout!
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    const threeScene = new THREE.Scene();
    const pmrem = new THREE.PMREMGenerator(renderer);
    const envRT = pmrem.fromScene(new RoomEnvironment(), 0.04);
    threeScene.environment = envRT.texture;
    threeScene.environmentIntensity = 0.28; // Balanced so dark navy/crimson stay saturated!

    const camera = new THREE.PerspectiveCamera(34, 1, 0.05, 60);
    camera.position.set(1.38, 1.22, 3.92);

    const controls = new OrbitControls(camera, canvas);
    controls.enableDamping = true;
    controls.dampingFactor = 0.07;
    controls.minDistance = 0.45;
    controls.maxDistance = 6.5;
    controls.target.set(0, 0.88, 0);
    controls.maxPolarAngle = Math.PI * 0.52;
    controls.minPolarAngle = Math.PI * 0.08;

    // Calibrated Studio Lighting Rig (prevents washed-out navy/red!)
    const hemiLight = new THREE.HemisphereLight(0xeff4ff, 0x24262e, 0.42);
    threeScene.add(hemiLight);

    const keyLight = new THREE.DirectionalLight(0xfffaf0, 1.48);
    keyLight.position.set(2.4, 3.6, 2.8);
    keyLight.castShadow = true;
    keyLight.shadow.mapSize.set(1024, 1024);
    keyLight.shadow.camera.near = 0.5;
    keyLight.shadow.camera.far = 12;
    const d = 1.6;
    keyLight.shadow.camera.left = -d;
    keyLight.shadow.camera.right = d;
    keyLight.shadow.camera.top = 2.2;
    keyLight.shadow.camera.bottom = -0.4;
    keyLight.shadow.bias = -0.0005;
    threeScene.add(keyLight);

    const fillLight = new THREE.DirectionalLight(0xcdddf5, 0.48);
    fillLight.position.set(-2.6, 1.8, 1.8);
    threeScene.add(fillLight);

    const rimLight = new THREE.DirectionalLight(0xffffff, 0.95);
    rimLight.position.set(-1.2, 2.5, -2.6);
    threeScene.add(rimLight);

    // Subtle CAD studio perspective floor grid + shadow receiver + optional glossy stage floor!
    const floorGroup = new THREE.Group();
    const gridHelper = new THREE.GridHelper(10, 28, 0x5c6270, 0x3b3f4a);
    gridHelper.position.y = 0.001;
    if (Array.isArray(gridHelper.material)) {
      gridHelper.material.forEach((m) => {
        m.transparent = true;
        m.opacity = 0.45;
      });
    } else {
      gridHelper.material.transparent = true;
      gridHelper.material.opacity = 0.45;
    }
    floorGroup.add(gridHelper);

    const shadowReceiver = new THREE.Mesh(
      new THREE.PlaneGeometry(10, 10),
      new THREE.ShadowMaterial({ opacity: 0.34 })
    );
    shadowReceiver.rotation.x = -Math.PI / 2;
    shadowReceiver.receiveShadow = true;
    floorGroup.add(shadowReceiver);

    // Reflective subtle stage disc (for crimson-stage / soccer showcase)
    const glossFloor = new THREE.Mesh(
      new THREE.CircleGeometry(3.6, 48),
      new THREE.MeshStandardMaterial({
        color: 0x3b0c14,
        roughness: 0.16,
        metalness: 0.38,
        transparent: true,
        opacity: 0.85,
      })
    );
    glossFloor.rotation.x = -Math.PI / 2;
    glossFloor.position.y = -0.002;
    glossFloor.receiveShadow = true;
    glossFloor.visible = false;
    floorGroup.add(glossFloor);

    threeScene.add(floorGroup);

    // Live CanvasTextures (Top)
    const colorTex = new THREE.CanvasTexture(textureTargets.color);
    colorTex.colorSpace = THREE.SRGBColorSpace;
    colorTex.anisotropy = 8;

    const roughTex = new THREE.CanvasTexture(textureTargets.roughness);
    roughTex.anisotropy = 4;
    const metalTex = new THREE.CanvasTexture(textureTargets.metallic);
    metalTex.anisotropy = 4;
    const bumpTex = new THREE.CanvasTexture(textureTargets.bump);
    bumpTex.anisotropy = 4;

    // Live CanvasTextures (Bottom / Pants)
    const bottomColorTex = new THREE.CanvasTexture(bottomTextureTargets.color);
    bottomColorTex.colorSpace = THREE.SRGBColorSpace;
    bottomColorTex.anisotropy = 8;

    const bottomRoughTex = new THREE.CanvasTexture(bottomTextureTargets.roughness);
    bottomRoughTex.anisotropy = 4;
    const bottomMetalTex = new THREE.CanvasTexture(bottomTextureTargets.metallic);
    bottomMetalTex.anisotropy = 4;
    const bottomBumpTex = new THREE.CanvasTexture(bottomTextureTargets.bump);
    bottomBumpTex.anisotropy = 4;

    const heatmapTex = new THREE.CanvasTexture(getHeatmapCanvas(512));
    heatmapTex.colorSpace = THREE.SRGBColorSpace;

    const fabricSet = getFabricPBRSet(scene.fabric);
    const material = new THREE.MeshPhysicalMaterial({
      map: colorTex,
      normalMap: fabricSet.normalMap,
      normalScale: new THREE.Vector2(scene.fabricStrength * 0.34, scene.fabricStrength * 0.34),
      roughnessMap: roughTex,
      roughness: 1.0,
      metalnessMap: metalTex,
      metalness: 1.0,
      bumpMap: bumpTex,
      bumpScale: 0.0038,
      // Restrained sheen tinted gently so dark colors NEVER wash out to white!
      sheen: fabricSet.sheen * 0.35,
      sheenRoughness: fabricSet.sheenRoughness,
      sheenColor: new THREE.Color(scene.baseColor).lerp(new THREE.Color('#808080'), 0.25),
      side: THREE.DoubleSide,
    });

    const bottomFabricSet = getFabricPBRSet(scene.bottomFabric);
    const bottomMaterial = new THREE.MeshPhysicalMaterial({
      map: bottomColorTex,
      normalMap: bottomFabricSet.normalMap,
      normalScale: new THREE.Vector2(scene.fabricStrength * 0.34, scene.fabricStrength * 0.34),
      roughnessMap: bottomRoughTex,
      roughness: 1.0,
      metalnessMap: bottomMetalTex,
      metalness: 1.0,
      bumpMap: bottomBumpTex,
      bumpScale: 0.0038,
      sheen: bottomFabricSet.sheen * 0.35,
      sheenRoughness: bottomFabricSet.sheenRoughness,
      sheenColor: new THREE.Color(scene.bottomBaseColor).lerp(new THREE.Color('#808080'), 0.25),
      side: THREE.DoubleSide,
    });

    const channelMaterial = new THREE.MeshBasicMaterial({ map: colorTex, side: THREE.DoubleSide });
    const bottomChannelMaterial = new THREE.MeshBasicMaterial({ map: bottomColorTex, side: THREE.DoubleSide });
    const weightsMaterial = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.72,
      metalness: 0.04,
      side: THREE.DoubleSide,
    });
    attachSmoothDQSSkinning(material, smoothDqsUniformRef.current);
    attachSmoothDQSSkinning(bottomMaterial, smoothDqsUniformRef.current);
    attachSmoothDQSSkinning(weightsMaterial, smoothDqsUniformRef.current);

    void loadMocapLibrary().catch(() => {
      // Fallback procedural gait remains active if mocap JSON fails to fetch
    });
    let mounted = true;
    void detectClientGPU(renderer).then((info) => {
      if (!mounted) return;
      gpuInfoRef.current = info;
      setDetectedGpuTier(info.tier);
      onGpuInfoRef.current?.(info);
    });

    const state = {
      renderer,
      threeScene,
      camera,
      controls,
      material,
      bottomMaterial,
      channelMaterial,
      bottomChannelMaterial,
      weightsMaterial,
      colorTex,
      roughTex,
      metalTex,
      bumpTex,
      bottomColorTex,
      bottomRoughTex,
      bottomMetalTex,
      bottomBumpTex,
      heatmapTex,
      garment: null as BuiltRiggedGarment | null,
      mixer: null as THREE.AnimationMixer | null,
      customClip: null as THREE.AnimationClip | null,
      floorGroup,
      gridHelper,
      glossFloor,
      keyLight,
      rimLight,
      fillLight,
      hemiLight,
      animTargetPos: null as THREE.Vector3 | null,
      animTargetLook: null as THREE.Vector3 | null,
      sceneSettings: scene,
      prevPose: scene.pose,
      lastFrameMs: performance.now(),
      fpsAccumFrames: 0,
      fpsAccumTime: 0,
      lastFps: 0,
      isPainting: false,
      lastSlot: 'top' as GarmentSlot,
      lastUV: null as { u: number; v: number } | null,
      raycaster: new THREE.Raycaster(),
      onPaintCb: onPaint3DStroke,
    };
    threeRef.current = state;

    const updateSize = () => {
      if (container.clientWidth < 10 || container.clientHeight < 10) return;
      const w = container.clientWidth;
      const h = container.clientHeight;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h, false);
    };
    updateSizeFnRef.current = updateSize;
    updateSize();
    if (camera.aspect < 0.85) {
      applyCameraPreset('hero', true);
    }
    const ro = new ResizeObserver(updateSize);
    ro.observe(container);

    // Direct 3D Raycast Brush Painting (hits live NeDO/Pants cloth twins when enabled!)
    const getHit = (e: PointerEvent) => {
      if (!state.garment) return null;
      const rect = canvas.getBoundingClientRect();
      const ndc = new THREE.Vector2(
        ((e.clientX - rect.left) / rect.width) * 2 - 1,
        -((e.clientY - rect.top) / rect.height) * 2 + 1
      );
      state.raycaster.setFromCamera(ndc, camera);
      const targets: THREE.Object3D[] = [];
      for (const m of state.garment.paintableMeshes) {
        if (m.visible) targets.push(m);
      }
      for (const cm of state.garment.clothController.getClothRaycastOverrides()) {
        if (cm.visible) targets.push(cm);
      }
      if (state.garment.bottomPart) {
        for (const m of state.garment.bottomPart.paintableMeshes) {
          if (m.visible) targets.push(m);
        }
        for (const cm of state.garment.bottomPart.clothController.getClothRaycastOverrides()) {
          if (cm.visible) targets.push(cm);
        }
      }
      const hits = state.raycaster.intersectObjects(targets, false);
      return hits.length > 0 ? hits[0] : null;
    };

    const handlePointerDown = (e: PointerEvent) => {
      if (e.button !== 0 || !state.sceneSettings.paintOn3D) return;
      const hit = getHit(e);
      if (hit && hit.uv) {
        controls.enabled = false;
        state.isPainting = true;
        const slot: GarmentSlot = hit.object.userData.slot === 'bottom' ? 'bottom' : 'top';
        state.lastSlot = slot;
        const uv = { u: hit.uv.x, v: hit.uv.y };
        state.lastUV = uv;
        state.onPaintCb(uv, uv, 'start', slot);
        canvas.setPointerCapture(e.pointerId);
      }
    };

    const handlePointerMove = (e: PointerEvent) => {
      const hit = getHit(e);
      if (state.isPainting && hit && hit.uv) {
        const uv = { u: hit.uv.x, v: hit.uv.y };
        const prev = state.lastUV || uv;
        if (Math.hypot(uv.u - prev.u, uv.v - prev.v) < 0.14) {
          state.onPaintCb(prev, uv, 'move', state.lastSlot);
        }
        state.lastUV = uv;
        return;
      }
      if (hit) setHoveredPanel(String(hit.object.userData.panel || hit.object.name || ''));
      else setHoveredPanel(null);
    };

    const handlePointerUp = (e: PointerEvent) => {
      if (state.isPainting) {
        state.isPainting = false;
        const last = state.lastUV || { u: 0.5, v: 0.5 };
        state.onPaintCb(last, last, 'end', state.lastSlot);
        state.lastUV = null;
        controls.enabled = true;
        try {
          canvas.releasePointerCapture(e.pointerId);
        } catch {
          // ignore
        }
      }
    };

    canvas.addEventListener('pointerdown', handlePointerDown);
    canvas.addEventListener('pointermove', handlePointerMove);
    canvas.addEventListener('pointerup', handlePointerUp);
    canvas.addEventListener('pointerleave', () => setHoveredPanel(null));

    const animate = () => {
      if (pausedRef.current) {
        rafIdRef.current = 0;
        return;
      }
      rafIdRef.current = requestAnimationFrame(animate);
      const now = performance.now();
      const dt = Math.min(0.05, (now - state.lastFrameMs) / 1000);
      state.lastFrameMs = now;

      const s = state.sceneSettings;
      const effCloth = resolveEffectiveClothSettings(s.clothSim, s.gpuMode, gpuInfoRef.current);
      if (state.garment) {
        if (s.pose === 'custom' && state.mixer) {
          if (s.motionPlaying) state.mixer.update(dt * s.motionSpeed);
        } else {
          const targetPose = s.pose === 'directed' ? 'directed' : (s.pose as PoseId);
          const { turnRate } = motionBlenderRef.current.step(
            state.garment.bones,
            dt,
            targetPose,
            s.motionPlaying,
            s.motionSpeed,
            s.smoothRigging,
            scrubRef.current
          );
          if (Math.abs(turnRate) > 1e-4 && !s.turntable) {
            state.garment.root.rotation.y += dt * turnRate;
          }
        }
        state.garment.updateSkeletonOverlay();

        const crossedCustom = (state.prevPose === 'custom') !== (s.pose === 'custom');
        if (state.prevPose !== s.pose) {
          state.prevPose = s.pose;
          if (crossedCustom) {
            state.garment.clothController.reset();
            state.garment.bottomPart?.clothController.reset();
          }
        }
        state.garment.clothController.update(dt, effCloth);
        state.garment.bottomPart?.clothController.update(dt, effCloth);

        if (s.turntable && !state.animTargetPos) {
          state.garment.root.rotation.y += dt * 0.48;
        }
      }

      if (state.animTargetPos && state.animTargetLook) {
        camera.position.lerp(state.animTargetPos, 0.14);
        controls.target.lerp(state.animTargetLook, 0.14);
        if (camera.position.distanceTo(state.animTargetPos) < 0.008) {
          state.animTargetPos = null;
          state.animTargetLook = null;
        }
      }
      controls.update();
      renderer.render(threeScene, camera);

      state.fpsAccumFrames += 1;
      state.fpsAccumTime += dt;
      if (state.fpsAccumTime >= 0.5) {
        state.lastFps = Math.round(state.fpsAccumFrames / state.fpsAccumTime);
        state.fpsAccumFrames = 0;
        state.fpsAccumTime = 0;
        onTelemetryRef.current?.({
          fps: state.lastFps,
          progress: { ...motionBlenderRef.current.getProgress() },
          backends: {
            top: state.garment?.clothController.getActiveBackend() ?? 'xpbd-cpu',
            bottom: state.garment?.bottomPart?.clothController.getActiveBackend() ?? 'xpbd-cpu',
          },
        });
      }
    };
    animateFnRef.current = animate;
    if (!pausedRef.current) animate();

    return () => {
      mounted = false;
      if (rafIdRef.current) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = 0;
      }
      animateFnRef.current = null;
      updateSizeFnRef.current = null;
      ro.disconnect();
      canvas.removeEventListener('pointerdown', handlePointerDown);
      canvas.removeEventListener('pointermove', handlePointerMove);
      canvas.removeEventListener('pointerup', handlePointerUp);
      controls.dispose();
      state.garment?.dispose();
      material.dispose();
      bottomMaterial.dispose();
      channelMaterial.dispose();
      bottomChannelMaterial.dispose();
      weightsMaterial.dispose();
      colorTex.dispose();
      roughTex.dispose();
      metalTex.dispose();
      bumpTex.dispose();
      bottomColorTex.dispose();
      bottomRoughTex.dispose();
      bottomMetalTex.dispose();
      bottomBumpTex.dispose();
      heatmapTex.dispose();
      envRT.dispose();
      pmrem.dispose();
      renderer.dispose();
      threeRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Rebuild articulated mannequin & garment when silhouette/collar changes
  useEffect(() => {
    const ctx = threeRef.current;
    if (!ctx) return;
    const prevRotY = ctx.garment?.root.rotation.y ?? 0;
    if (ctx.garment) {
      ctx.threeScene.remove(ctx.garment.root);
      ctx.garment.dispose();
    }
    const built = buildRiggedGarment(scene.garment, scene.collar, ctx.material, scene.baseColor, scene.bodyType);
    built.root.rotation.y = prevRotY;
    built.setMannequinMode(scene.mannequinMode);
    built.setMannequinModel(scene.mannequinModel);
    built.setSmoothRigging(scene.smoothRigging);
    built.setShowSkeleton(scene.showSkeleton);
    built.setBottomGarment(scene.bottomGarment, ctx.bottomMaterial);
    const initPose = scene.pose === 'custom' ? 'hero' : scene.pose === 'directed' ? 'directed' : (scene.pose as PoseId);
    motionBlenderRef.current.reset(initPose, built.bones);
    built.updateSkeletonOverlay();
    built.clothController.reset();
    built.bottomPart?.clothController.reset();
    ctx.garment = built;
    ctx.prevPose = scene.pose;
    ctx.threeScene.add(built.root);

    if (ctx.customClip && scene.pose === 'custom') {
      ctx.mixer = new THREE.AnimationMixer(built.root);
      ctx.mixer.clipAction(ctx.customClip).play();
    }
  }, [scene.garment, scene.collar, scene.bodyType]);

  // Rebuild lower-body garment when pants style changes
  useEffect(() => {
    const ctx = threeRef.current;
    if (!ctx?.garment) return;
    const current = ctx.garment.bottomPart?.bottomType ?? 'none';
    if (current === scene.bottomGarment) return;
    ctx.garment.setBottomGarment(scene.bottomGarment, ctx.bottomMaterial);
    if (ctx.garment.bottomPart) {
      const bMat =
        scene.channelView === 'material'
          ? ctx.bottomMaterial
          : scene.channelView === 'weights'
          ? ctx.weightsMaterial
          : ctx.bottomChannelMaterial;
      for (const m of ctx.garment.bottomPart.paintableMeshes) m.material = bMat;
      ctx.garment.bottomPart.clothController.setMaterial(bMat);
    }
  }, [scene.bottomGarment, scene.channelView]);

  // Sync mannequin model (Mint.gg CC0 vs procedural minimal rig)
  useEffect(() => {
    const ctx = threeRef.current;
    if (!ctx?.garment) return;
    ctx.garment.setMannequinModel(scene.mannequinModel);
  }, [scene.mannequinModel]);

  // Sync mannequin visibility mode
  useEffect(() => {
    const ctx = threeRef.current;
    if (!ctx?.garment) return;
    ctx.garment.setMannequinMode(scene.mannequinMode);
  }, [scene.mannequinMode]);

  // Sync floor grid & crimson stage reflective floor
  useEffect(() => {
    const ctx = threeRef.current;
    if (!ctx) return;
    ctx.gridHelper.visible = scene.showFloorGrid && scene.backdrop !== 'transparent';
    ctx.glossFloor.visible = scene.backdrop === 'crimson-stage';
    if (scene.backdrop === 'cyclorama') {
      if (!Array.isArray(ctx.gridHelper.material)) ctx.gridHelper.material.opacity = 0.25;
    } else {
      if (!Array.isArray(ctx.gridHelper.material)) ctx.gridHelper.material.opacity = 0.45;
    }
  }, [scene.showFloorGrid, scene.backdrop]);

  // Update sheen tint when baseColor changes
  useEffect(() => {
    const ctx = threeRef.current;
    if (!ctx) return;
    ctx.material.sheenColor.set(scene.baseColor).lerp(new THREE.Color('#7a7a82'), 0.22);
  }, [scene.baseColor]);

  // Update bottom sheen tint when bottomBaseColor changes
  useEffect(() => {
    const ctx = threeRef.current;
    if (!ctx) return;
    ctx.bottomMaterial.sheenColor.set(scene.bottomBaseColor).lerp(new THREE.Color('#7a7a82'), 0.22);
  }, [scene.bottomBaseColor]);

  // Sync GPU Dual-Quaternion Smooth Skinning uniform & mannequin DQS shader
  useEffect(() => {
    smoothDqsUniformRef.current.value = scene.smoothRigging ? 1.0 : 0.0;
    threeRef.current?.garment?.setSmoothRigging(scene.smoothRigging);
  }, [scene.smoothRigging, scene.garment, scene.collar]);

  // Sync Motion-Lab skeleton overlay visibility
  useEffect(() => {
    threeRef.current?.garment?.setShowSkeleton(scene.showSkeleton);
  }, [scene.showSkeleton, scene.garment, scene.collar]);

  // Activate or deactivate real `nedo-web-sim` WebGPU solver on BOTH top & pants
  useEffect(() => {
    const ctx = threeRef.current;
    if (!ctx?.garment) return;
    const eff = resolveEffectiveClothSettings(scene.clothSim, scene.gpuMode, gpuInfoRef.current);
    if (!eff.enabled || eff.solver !== 'nedo-webgpu') {
      ctx.garment.clothController.deactivateWebGPU();
      ctx.garment.bottomPart?.clothController.deactivateWebGPU();
      return;
    }
    void ctx.garment.clothController.tryActivateWebGPU();
    void ctx.garment.bottomPart?.clothController.tryActivateWebGPU();
  }, [scene.clothSim.solver, scene.clothSim.enabled, scene.gpuMode, scene.garment, scene.collar, scene.bottomGarment, scene.bodyType, detectedGpuTier]);

  // Expose live quantitative diagnostics & view helpers for QA inspection
  useEffect(() => {
    const win = window as Window & {
      __LOOM_DIAG__?: {
        measure: () => unknown;
        measureBottom: () => unknown;
        isPaused: () => boolean;
        setPose: (pose: MotionPoseId, playing?: boolean) => void;
        setCamera: (px: number, py: number, pz: number, lx: number, ly: number, lz: number) => void;
        stepFrames: (count: number) => void;
        setChannel: (ch: ChannelView) => void;
        setGarment: (g: SceneSettings['garment']) => void;
        setBottomGarment: (b: BottomGarmentType) => void;
        setActiveSlot: (slot: GarmentSlot) => void;
        setMannequinModel: (m: SceneSettings['mannequinModel']) => void;
        setBodyType: (b: BodyType) => void;
        getBodyType: () => BodyType;
        isMocapLoaded: () => boolean;
        getGpuInfo: () => ClientGPUInfo | null;
        setGpuMode: (m: GpuComputeMode) => void;
        setSmoothRigging: (v: boolean) => void;
        setShowSkeleton: (v: boolean) => void;
        getGaitMetrics: () => unknown;
        runDirectorPrompt: (prompt: string) => unknown;
        scrubMotion: (norm01: number) => void;
      };
    };
    win.__LOOM_DIAG__ = {
      measure: () => {
        const ctx = threeRef.current;
        if (!ctx?.garment) return null;
        return {
          pose: ctx.sceneSettings.pose,
          bodyType: ctx.sceneSettings.bodyType,
          mocapLoaded: isMocapLoaded(),
          mannequinLoaded: ctx.garment.mintMannequinMesh !== null,
          hasSocks: Boolean(ctx.garment.root.getObjectByName('kit_socks')),
          bottomGarment: ctx.garment.bottomPart?.bottomType ?? 'none',
          smoothRigging: ctx.sceneSettings.smoothRigging,
          gpuMode: ctx.sceneSettings.gpuMode,
          ...ctx.garment.clothController.measureDiagnostics(),
        };
      },
      measureBottom: () => {
        const ctx = threeRef.current;
        if (!ctx?.garment?.bottomPart) return null;
        return {
          pose: ctx.sceneSettings.pose,
          bodyType: ctx.sceneSettings.bodyType,
          mannequinLoaded: ctx.garment.mintMannequinMesh !== null,
          hasSocks: Boolean(ctx.garment.root.getObjectByName('kit_socks')),
          ...ctx.garment.bottomPart.clothController.measureDiagnostics(),
        };
      },
      isPaused: () => pausedRef.current,
      setPose: (pose: MotionPoseId, playing = false) => {
        onUpdateScene({ pose, motionPlaying: playing });
      },
      setCamera: (px: number, py: number, pz: number, lx: number, ly: number, lz: number) => {
        const ctx = threeRef.current;
        if (!ctx) return;
        ctx.animTargetPos = null;
        ctx.animTargetLook = null;
        ctx.camera.position.set(px, py, pz);
        ctx.controls.target.set(lx, ly, lz);
        ctx.controls.update();
        ctx.renderer.render(ctx.threeScene, ctx.camera);
      },
      stepFrames: (count: number) => {
        const ctx = threeRef.current;
        if (!ctx?.garment) return;
        const s = ctx.sceneSettings;
        const effCloth = resolveEffectiveClothSettings(s.clothSim, s.gpuMode, gpuInfoRef.current);
        const targetPose = s.pose === 'custom' ? 'hero' : s.pose === 'directed' ? 'directed' : (s.pose as PoseId);
        for (let i = 0; i < count; i++) {
          const { turnRate } = motionBlenderRef.current.step(
            ctx.garment.bones,
            1 / 60,
            targetPose,
            s.motionPlaying,
            s.motionSpeed,
            s.smoothRigging
          );
          if (Math.abs(turnRate) > 1e-4) ctx.garment.root.rotation.y += (1 / 60) * turnRate;
          ctx.garment.updateSkeletonOverlay();
          ctx.garment.clothController.update(1 / 60, effCloth);
          ctx.garment.bottomPart?.clothController.update(1 / 60, effCloth);
        }
        ctx.renderer.render(ctx.threeScene, ctx.camera);
      },
      setChannel: (ch: ChannelView) => onUpdateScene({ channelView: ch }),
      setGarment: (g) => onUpdateScene({ garment: g }),
      setBottomGarment: (b) => onUpdateScene({ bottomGarment: b }),
      setActiveSlot: (slot) => onUpdateScene({ activeSlot: slot }),
      setMannequinModel: (m) => onUpdateScene({ mannequinModel: m }),
      setBodyType: (b) => onUpdateScene({ bodyType: b }),
      getBodyType: () => threeRef.current?.sceneSettings.bodyType ?? 'neutral',
      isMocapLoaded: () => isMocapLoaded(),
      getGpuInfo: () => gpuInfoRef.current,
      setGpuMode: (m) => onUpdateScene({ gpuMode: m }),
      setSmoothRigging: (v) => onUpdateScene({ smoothRigging: v }),
      setShowSkeleton: (v) => onUpdateScene({ showSkeleton: v }),
      getGaitMetrics: () => {
        const ctx = threeRef.current;
        if (!ctx) return null;
        const p = ctx.sceneSettings.pose;
        const gaitMode =
          p === 'walk' || p === 'run' || p === 'sprint' || p === 'walk-to-jog' ? p : 'walk-to-jog';
        return evaluateGaitMetrics(motionBlenderRef.current.getPhaseTime(), gaitMode);
      },
      runDirectorPrompt: (prompt: string) => {
        const plan = parseMotionPrompt(prompt);
        motionBlenderRef.current.setDirectedPlan(plan);
        onUpdateScene({
          pose: 'directed',
          motionPlaying: true,
          motionPrompt: prompt,
          ...(plan.suggestedWind && threeRef.current
            ? { clothSim: { ...threeRef.current.sceneSettings.clothSim, wind: plan.suggestedWind } }
            : {}),
        });
        return plan;
      },
      scrubMotion: (norm01: number) => {
        const ctx = threeRef.current;
        if (!ctx?.garment) return;
        const s = ctx.sceneSettings;
        const effPose = s.pose === 'custom' ? 'hero' : s.pose === 'directed' ? 'directed' : (s.pose as PoseId);
        motionBlenderRef.current.step(ctx.garment.bones, 0, effPose, false, s.motionSpeed, s.smoothRigging, norm01);
        ctx.garment.updateSkeletonOverlay();
        const effCloth = resolveEffectiveClothSettings(s.clothSim, s.gpuMode, gpuInfoRef.current);
        ctx.garment.clothController.update(1 / 60, effCloth);
        ctx.garment.bottomPart?.clothController.update(1 / 60, effCloth);
        ctx.renderer.render(ctx.threeScene, ctx.camera);
      },
    };
    return () => {
      delete win.__LOOM_DIAG__;
    };
  }, [onUpdateScene]);

  // Update fabric weave strength & sheen (top)
  useEffect(() => {
    const ctx = threeRef.current;
    if (!ctx) return;
    const set = getFabricPBRSet(scene.fabric);
    ctx.material.normalMap = set.normalMap;
    const s = scene.fabricStrength * 0.34;
    ctx.material.normalScale.set(s, s);
    ctx.material.sheen = set.sheen * 0.35;
    ctx.material.sheenRoughness = set.sheenRoughness;
    ctx.material.needsUpdate = true;
  }, [scene.fabric, scene.fabricStrength]);

  // Update fabric weave strength & sheen (bottom)
  useEffect(() => {
    const ctx = threeRef.current;
    if (!ctx) return;
    const set = getFabricPBRSet(scene.bottomFabric);
    ctx.bottomMaterial.normalMap = set.normalMap;
    const s = scene.fabricStrength * 0.34;
    ctx.bottomMaterial.normalScale.set(s, s);
    ctx.bottomMaterial.sheen = set.sheen * 0.35;
    ctx.bottomMaterial.sheenRoughness = set.sheenRoughness;
    ctx.bottomMaterial.needsUpdate = true;
  }, [scene.bottomFabric, scene.fabricStrength]);

  // Update lighting rigs
  useEffect(() => {
    const ctx = threeRef.current;
    if (!ctx) return;
    if (scene.lighting === 'dramatic') {
      ctx.hemiLight.intensity = 0.24;
      ctx.keyLight.intensity = 2.05;
      ctx.keyLight.position.set(2.8, 2.8, 1.8);
      ctx.fillLight.intensity = 0.22;
      ctx.rimLight.intensity = 1.7;
      ctx.threeScene.environmentIntensity = 0.2;
    } else if (scene.lighting === 'daylight') {
      ctx.hemiLight.intensity = 0.65;
      ctx.keyLight.intensity = 1.35;
      ctx.keyLight.position.set(1.5, 4.0, 2.8);
      ctx.fillLight.intensity = 0.72;
      ctx.rimLight.intensity = 0.6;
      ctx.threeScene.environmentIntensity = 0.38;
    } else {
      ctx.hemiLight.intensity = 0.42;
      ctx.keyLight.intensity = 1.48;
      ctx.keyLight.position.set(2.4, 3.6, 2.8);
      ctx.fillLight.intensity = 0.48;
      ctx.rimLight.intensity = 0.95;
      ctx.threeScene.environmentIntensity = 0.28;
    }
  }, [scene.lighting]);

  // Switch Substance-style PBR & Stretch Heatmap Channel View (top + bottom)
  useEffect(() => {
    const ctx = threeRef.current;
    if (!ctx?.garment) return;
    const mat =
      scene.channelView === 'material'
        ? ctx.material
        : scene.channelView === 'weights'
        ? ctx.weightsMaterial
        : ctx.channelMaterial;
    const bMat =
      scene.channelView === 'material'
        ? ctx.bottomMaterial
        : scene.channelView === 'weights'
        ? ctx.weightsMaterial
        : ctx.bottomChannelMaterial;

    if (scene.channelView === 'color') {
      ctx.channelMaterial.map = ctx.colorTex;
      ctx.bottomChannelMaterial.map = ctx.bottomColorTex;
    } else if (scene.channelView === 'roughness') {
      ctx.channelMaterial.map = ctx.roughTex;
      ctx.bottomChannelMaterial.map = ctx.bottomRoughTex;
    } else if (scene.channelView === 'metallic') {
      ctx.channelMaterial.map = ctx.metalTex;
      ctx.bottomChannelMaterial.map = ctx.bottomMetalTex;
    } else if (scene.channelView === 'bump') {
      ctx.channelMaterial.map = ctx.bumpTex;
      ctx.bottomChannelMaterial.map = ctx.bottomBumpTex;
    } else if (scene.channelView === 'heatmap') {
      ctx.channelMaterial.map = ctx.heatmapTex;
      ctx.bottomChannelMaterial.map = ctx.heatmapTex;
    }
    ctx.channelMaterial.needsUpdate = true;
    ctx.bottomChannelMaterial.needsUpdate = true;
    for (const m of ctx.garment.paintableMeshes) {
      m.material = mat;
    }
    ctx.garment.clothController.setMaterial(mat);
    if (ctx.garment.bottomPart) {
      for (const m of ctx.garment.bottomPart.paintableMeshes) {
        m.material = bMat;
      }
      ctx.garment.bottomPart.clothController.setMaterial(bMat);
    }
  }, [scene.channelView, scene.garment, scene.collar, scene.bottomGarment]);

  // Pause/resume rAF loop & flush deferred GPU textures on resume (top + bottom)
  useEffect(() => {
    pausedRef.current = paused;
    const ctx = threeRef.current;
    if (paused) {
      if (rafIdRef.current) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = 0;
      }
      return;
    }
    if (!ctx) return;
    updateSizeFnRef.current?.();
    if (texturesDirtyRef.current) {
      texturesDirtyRef.current = false;
      ctx.colorTex.image = textureTargets.color;
      ctx.roughTex.image = textureTargets.roughness;
      ctx.metalTex.image = textureTargets.metallic;
      ctx.bumpTex.image = textureTargets.bump;
      ctx.colorTex.needsUpdate = true;
      ctx.roughTex.needsUpdate = true;
      ctx.metalTex.needsUpdate = true;
      ctx.bumpTex.needsUpdate = true;
    }
    if (bottomTexturesDirtyRef.current) {
      bottomTexturesDirtyRef.current = false;
      ctx.bottomColorTex.image = bottomTextureTargets.color;
      ctx.bottomRoughTex.image = bottomTextureTargets.roughness;
      ctx.bottomMetalTex.image = bottomTextureTargets.metallic;
      ctx.bottomBumpTex.image = bottomTextureTargets.bump;
      ctx.bottomColorTex.needsUpdate = true;
      ctx.bottomRoughTex.needsUpdate = true;
      ctx.bottomMetalTex.needsUpdate = true;
      ctx.bottomBumpTex.needsUpdate = true;
    }
    ctx.lastFrameMs = performance.now();
    if (!rafIdRef.current && animateFnRef.current) {
      animateFnRef.current();
    }
  }, [paused, textureTargets, bottomTextureTargets]);

  // Upload composited top CanvasTextures to GPU (deferred while paused on mobile 2D)
  useEffect(() => {
    if (paused) {
      texturesDirtyRef.current = true;
      return;
    }
    const ctx = threeRef.current;
    if (!ctx) return;
    texturesDirtyRef.current = false;
    ctx.colorTex.image = textureTargets.color;
    ctx.roughTex.image = textureTargets.roughness;
    ctx.metalTex.image = textureTargets.metallic;
    ctx.bumpTex.image = textureTargets.bump;
    ctx.colorTex.needsUpdate = true;
    ctx.roughTex.needsUpdate = true;
    ctx.metalTex.needsUpdate = true;
    ctx.bumpTex.needsUpdate = true;
  }, [textureTargets, textureVersion, paused]);

  // Upload composited bottom CanvasTextures to GPU (deferred while paused on mobile 2D)
  useEffect(() => {
    if (paused) {
      bottomTexturesDirtyRef.current = true;
      return;
    }
    const ctx = threeRef.current;
    if (!ctx) return;
    bottomTexturesDirtyRef.current = false;
    ctx.bottomColorTex.image = bottomTextureTargets.color;
    ctx.bottomRoughTex.image = bottomTextureTargets.roughness;
    ctx.bottomMetalTex.image = bottomTextureTargets.metallic;
    ctx.bottomBumpTex.image = bottomTextureTargets.bump;
    ctx.bottomColorTex.needsUpdate = true;
    ctx.bottomRoughTex.needsUpdate = true;
    ctx.bottomMetalTex.needsUpdate = true;
    ctx.bottomBumpTex.needsUpdate = true;
  }, [bottomTextureTargets, bottomTextureVersion, paused]);

  const channelOptions: Array<{ id: ChannelView; label: string }> = [
    { id: 'material', label: 'PBR' },
    { id: 'color', label: 'Color' },
    { id: 'roughness', label: 'Rough' },
    { id: 'metallic', label: 'Metal' },
    { id: 'bump', label: 'Height' },
    { id: 'heatmap', label: 'Stretch' },
    { id: 'weights', label: 'Weights' },
  ];

  const panelLabels: Record<string, string> = {
    front: 'Front Panel',
    back: 'Back Panel',
    leftSleeve: 'Left Sleeve',
    rightSleeve: 'Right Sleeve',
    leftCuff: 'Left Cuff',
    rightCuff: 'Right Cuff',
    collar: 'Collar Rib',
    shoulders: 'Shoulder Seam',
    hem: 'Bottom Hem',
    leftFrontLeg: 'Left Front Leg',
    rightFrontLeg: 'Right Front Leg',
    leftBackLeg: 'Left Back Leg',
    rightBackLeg: 'Right Back Leg',
    waistband: 'Waistband',
    leftLegCuff: 'Left Leg Cuff',
    rightLegCuff: 'Right Leg Cuff',
    fly: 'Front Fly',
    leftPocket: 'Left Cargo Pocket',
    rightPocket: 'Right Cargo Pocket',
  };

  const cycleMannequin = () => {
    const order: MannequinMode[] = ['matte-white', 'graphite', 'ghost'];
    const next = order[(order.indexOf(scene.mannequinMode) + 1) % order.length];
    onUpdateScene({ mannequinMode: next });
  };

  return (
    <div
      ref={containerRef}
      className="viewport-pane"
      style={{
        background: createBackdropGradientStyle(scene.backdrop, resolvedTheme),
        cursor: scene.paintOn3D ? 'crosshair' : 'grab',
      }}
    >
      <canvas ref={canvasRef} className="viewport-canvas" />

      {webglError && (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            color: 'var(--text-secondary)',
            fontSize: 12,
          }}
        >
          {webglError}
        </div>
      )}

      {/* Top HUD: Pose selector + PBR/Heatmap channel switcher */}
      <div className="viewport-hud-top">
        <div className="hud-pill">
          <button
            id="btn-motion-play"
            className={`hud-btn ${scene.motionPlaying ? 'active' : ''}`}
            onClick={() => onUpdateScene({ motionPlaying: !scene.motionPlaying })}
            title={scene.motionPlaying ? 'Pause motion animation' : 'Play motion animation'}
          >
            {scene.motionPlaying ? <Pause size={11} /> : <Play size={11} />}
          </button>
          <select
            id="select-pose"
            value={scene.pose}
            onChange={(e) => {
              const p = e.target.value as MotionPoseId;
              const preset = MOTION_PRESETS.find((m) => m.id === p);
              onUpdateScene({
                pose: p,
                motionPlaying: preset ? preset.defaultPlaying : true,
              });
            }}
            style={{
              height: 22,
              fontSize: 10.5,
              padding: '0 6px',
              background: 'transparent',
              border: 'none',
              color: 'var(--text-primary)',
              fontWeight: 500,
              cursor: 'pointer',
            }}
            aria-label="Mannequin pose or animation"
          >
            {MOTION_PRESETS.map((m) => (
              <option key={m.id} value={m.id} style={{ background: '#1e1e22' }}>
                {m.label}
              </option>
            ))}
            {scene.pose === 'directed' && (
              <option value="directed" style={{ background: '#1e1e22' }}>
                ✦ Directed Action
              </option>
            )}
            {scene.customMotionName && (
              <option value="custom" style={{ background: '#1e1e22' }}>
                ★ {scene.customMotionName}
              </option>
            )}
          </select>
          <div className="divider-v" style={{ height: 14 }} />
          <button
            id="btn-gpu-mode"
            className={`hud-btn ${scene.gpuMode !== 'cpu-eco' ? 'active' : ''}`}
            style={scene.gpuMode === 'gpu-boost' ? { color: '#7dd3fc' } : undefined}
            onClick={() => {
              const order: GpuComputeMode[] = ['auto', 'gpu-boost', 'cpu-eco'];
              const next = order[(order.indexOf(scene.gpuMode) + 1) % order.length];
              onUpdateScene({ gpuMode: next });
            }}
            title={`Client GPU Mode: ${scene.gpuMode} (click to cycle Auto / GPU Boost / Eco)`}
          >
            <Cpu size={11} />{' '}
            {scene.gpuMode === 'gpu-boost' ? 'GPU' : scene.gpuMode === 'cpu-eco' ? 'Eco' : detectedGpuTier === 'webgpu' ? 'WebGPU' : 'Auto'}
          </button>
          <div className="divider-v" style={{ height: 14 }} />
          <button
            id="btn-body-cycle"
            className={`hud-btn ${scene.bodyType !== 'neutral' ? 'active' : ''}`}
            onClick={() => {
              const order: BodyType[] = ['neutral', 'male', 'female'];
              const next = order[(order.indexOf(scene.bodyType) + 1) % order.length];
              onUpdateScene({ bodyType: next });
            }}
            title={`Body Figure: ${scene.bodyType} (click to cycle Neutral / Male / Female)`}
          >
            <User size={11} />{' '}
            {scene.bodyType === 'male' ? 'Male' : scene.bodyType === 'female' ? 'Female' : 'Neutral'}
          </button>
        </div>

        <div className="hud-pill hud-pill-scroll">
          {channelOptions.map((c) => (
            <button
              key={c.id}
              id={`btn-channel-${c.id}`}
              className={`hud-btn ${scene.channelView === c.id ? (c.id === 'heatmap' ? 'amber' : 'active') : ''}`}
              onClick={() => onUpdateScene({ channelView: c.id })}
              title={`Preview ${c.label} channel`}
            >
              {c.label}
            </button>
          ))}
        </div>
      </div>

      {/* Right Floating Vertical Studio Toolbar (inspired by Clo3D/CAD mannequin reference!) */}
      <div
        style={{
          position: 'absolute',
          right: 10,
          top: '50%',
          transform: 'translateY(-50%)',
          display: 'flex',
          flexDirection: 'column',
          gap: 3,
          background: 'rgba(20, 21, 26, 0.84)',
          backdropFilter: 'blur(10px)',
          border: '1px solid rgba(255,255,255,0.1)',
          borderRadius: 10,
          padding: 4,
          boxShadow: '0 8px 24px rgba(0,0,0,0.4)',
          zIndex: 12,
        }}
      >
        <button
          id="rail-btn-play"
          className={`hud-btn ${scene.motionPlaying ? 'active' : ''}`}
          style={{ width: 26, height: 26, padding: 0 }}
          onClick={() => onUpdateScene({ motionPlaying: !scene.motionPlaying })}
          title={scene.motionPlaying ? 'Pause pose animation' : 'Play pose animation'}
        >
          {scene.motionPlaying ? <Pause size={13} /> : <Play size={13} />}
        </button>
        <button
          id="rail-btn-mannequin"
          className={`hud-btn ${scene.mannequinMode !== 'ghost' ? 'active' : ''}`}
          style={{ width: 26, height: 26, padding: 0 }}
          onClick={cycleMannequin}
          title={`Mannequin: ${scene.mannequinMode} (click to cycle White / Graphite / Ghost)`}
        >
          <User size={13} />
        </button>
        <button
          id="rail-btn-skeleton"
          className={`hud-btn ${scene.showSkeleton ? 'active' : ''}`}
          style={{ width: 26, height: 26, padding: 0, color: scene.showSkeleton ? '#7dd3fc' : undefined }}
          onClick={() => onUpdateScene({ showSkeleton: !scene.showSkeleton })}
          title="Toggle Motion-Lab skeleton joint overlay"
        >
          <Bone size={13} />
        </button>
        <button
          id="rail-btn-kit"
          className={`hud-btn ${scene.bottomGarment !== 'none' ? 'active' : ''}`}
          style={{ width: 26, height: 26, padding: 0 }}
          onClick={() =>
            onUpdateScene({
              bottomGarment: scene.bottomGarment === 'none' ? lastBottomRef.current : 'none',
              activeSlot: scene.bottomGarment === 'none' ? scene.activeSlot : 'top',
            })
          }
          title="Toggle Lower Body (Pants / Shorts)"
        >
          <Shirt size={13} />
        </button>
        <button
          id="rail-btn-cloth"
          className={`hud-btn ${scene.clothSim.enabled ? 'active' : ''}`}
          style={{ width: 26, height: 26, padding: 0 }}
          onClick={() =>
            onUpdateScene({ clothSim: { ...scene.clothSim, enabled: !scene.clothSim.enabled } })
          }
          title={`Toggle NeDO Cloth Simulation (${scene.clothSim.enabled ? 'ON' : 'OFF'})`}
        >
          <Wind size={13} />
        </button>
        <button
          id="rail-btn-run"
          className={`hud-btn ${scene.pose === 'run' || scene.pose === 'sprint' ? 'active' : ''}`}
          style={{ width: 26, height: 26, padding: 0 }}
          onClick={() =>
            onUpdateScene({
              pose: scene.pose === 'run' ? 'sprint' : scene.pose === 'sprint' ? 'hero' : 'run',
              motionPlaying: scene.pose !== 'sprint',
            })
          }
          title="Cycle Pose: Run / Sprint / Hero"
        >
          <Activity size={13} />
        </button>
        <button
          id="rail-btn-heatmap"
          className={`hud-btn ${scene.channelView === 'heatmap' ? 'amber' : ''}`}
          style={{ width: 26, height: 26, padding: 0 }}
          onClick={() =>
            onUpdateScene({ channelView: scene.channelView === 'heatmap' ? 'material' : 'heatmap' })
          }
          title="Toggle Fabric Stretch / Fit Heatmap"
        >
          <Thermometer size={13} />
        </button>
        <button
          id="rail-btn-grid"
          className={`hud-btn ${scene.showFloorGrid ? 'active' : ''}`}
          style={{ width: 26, height: 26, padding: 0 }}
          onClick={() => onUpdateScene({ showFloorGrid: !scene.showFloorGrid })}
          title="Toggle studio floor perspective grid"
        >
          <Grid size={13} />
        </button>
        <div style={{ height: 1, background: 'rgba(255,255,255,0.1)', margin: '2px 4px' }} />
        <button
          id="rail-btn-paint3d"
          className={`hud-btn ${scene.paintOn3D ? 'amber' : ''}`}
          style={{ width: 26, height: 26, padding: 0 }}
          onClick={() => onUpdateScene({ paintOn3D: !scene.paintOn3D })}
          title="Paint brush directly on 3D garment"
        >
          <Paintbrush size={13} />
        </button>
        <button
          id="rail-btn-turntable"
          className={`hud-btn ${scene.turntable ? 'active' : ''}`}
          style={{ width: 26, height: 26, padding: 0 }}
          onClick={() => onUpdateScene({ turntable: !scene.turntable })}
          title="Toggle slow turntable spin"
        >
          <RotateCw size={13} />
        </button>
        <button
          id="rail-btn-import-motion"
          className="hud-btn"
          style={{ width: 26, height: 26, padding: 0 }}
          onClick={onTriggerMotionUpload}
          title="Import Mixamo / MotionBricks / BVH animation (.fbx, .glb, or .bvh)"
        >
          <FileUp size={13} />
        </button>
      </div>

      {/* 3D Measurement Overlay (LiveDrape Measure toggle) */}
      {showMeasure3D && (
        <div className="ld-measure-overlay">
          <div className="ld-measure-title">
            {BODY_MEASUREMENTS[scene.bodyType].label}
          </div>
          <div className="ld-measure-grid">
            <span>Chest <strong>{BODY_MEASUREMENTS[scene.bodyType].chestCm} cm</strong></span>
            <span>Waist <strong>{BODY_MEASUREMENTS[scene.bodyType].waistCm} cm</strong></span>
            <span>Hip <strong>{BODY_MEASUREMENTS[scene.bodyType].hipCm} cm</strong></span>
            <span>Shoulder <strong>{BODY_MEASUREMENTS[scene.bodyType].shoulderCm} cm</strong></span>
          </div>
        </div>
      )}

      {/* Bottom-left LiveDrape Status Badge + Hint */}
      <div className="ld-3d-status-wrap">
        <div className="ld-3d-hint desktop-only">
          Drag to turn the view · Scroll to zoom · {scene.clothSim.enabled ? 'Live cloth active' : 'Static fit'}
        </div>
        <div className={`ld-status-badge ${simStatus}`}>
          <span className="ld-status-dot" />
          <span>
            {simStatus === 'simulating'
              ? 'Simulating'
              : simStatus === 'unsewn'
              ? 'Unsewn · press Simulate'
              : simStatus === 'paused'
              ? 'Paused'
              : 'Settled'}
          </span>
        </div>
      </div>

      {/* LiveDrape Floating Bottom-Center 3D Toolbar */}
      <div className="ld-floating-bar ld-3d-bar">
        <div style={{ position: 'relative' }}>
          <button
            id="btn-3d-viewfrom"
            className={`ld-ib ${viewMenuOpen ? 'on' : ''}`}
            onClick={() => setViewMenuOpen((v) => !v)}
            title="View from (camera presets)"
          >
            <Camera size={15} />
          </button>
          {viewMenuOpen && (
            <div className="ld-popover ld-cam-pop">
              <div className="ld-pop-label">View from</div>
              {(['hero', 'front', 'torso', 'pants', 'back', 'left', 'right', 'collar'] as CameraPresetId[]).map((preset) => (
                <button
                  key={preset}
                  id={`btn-cam-${preset}`}
                  className="ld-pop-item"
                  onClick={() => {
                    applyCameraPreset(preset);
                    setViewMenuOpen(false);
                  }}
                >
                  {preset === 'hero' ? '3/4 Studio' : preset.charAt(0).toUpperCase() + preset.slice(1)}
                </button>
              ))}
              <div className="ld-pop-sep" />
              <button
                className="ld-pop-item"
                onClick={() => {
                  if (threeRef.current?.garment) threeRef.current.garment.root.rotation.y = 0;
                  applyCameraPreset('hero');
                  setViewMenuOpen(false);
                }}
              >
                <RotateCcw size={13} /> Reset camera
              </button>
            </div>
          )}
        </div>

        <button
          id="btn-3d-measure"
          className={`ld-ib ${showMeasure3D ? 'on' : ''}`}
          onClick={() => setShowMeasure3D((v) => !v)}
          title="Toggle body & garment measurements"
        >
          <Ruler size={15} />
        </button>

        <button
          id="btn-3d-seams"
          className={`ld-ib ${showSeams3D ? 'on' : ''}`}
          onClick={() => {
            const next = !showSeams3D;
            setShowSeams3D(next);
            const ctx = threeRef.current;
            if (ctx) {
              ctx.material.wireframe = next;
              ctx.bottomMaterial.wireframe = next;
              ctx.material.needsUpdate = true;
              ctx.bottomMaterial.needsUpdate = true;
            }
            onNotify(next ? 'Showing 3D cloth mesh & seam topology' : 'Hidden 3D mesh wireframe');
          }}
          title="Show 3D seams & cloth mesh topology"
        >
          <Link2 size={15} />
        </button>

        <button
          id="btn-3d-pose"
          className={`ld-ib ${scene.motionPlaying ? 'on' : ''}`}
          onClick={() => onUpdateScene({ motionPlaying: !scene.motionPlaying, pose: scene.pose === 'a-pose' ? 'walk' : scene.pose })}
          title="Toggle pose & walking motion"
        >
          <Activity size={15} />
        </button>

        <div className="ld-bar-sep" />

        <button
          id="btn-3d-picture"
          className="ld-ib"
          onClick={() => {
            const ctx = threeRef.current;
            if (!ctx) return;
            const prevAlpha = ctx.renderer.getClearAlpha();
            ctx.renderer.render(ctx.threeScene, ctx.camera);
            const url = ctx.renderer.domElement.toDataURL('image/png');
            ctx.renderer.setClearAlpha(prevAlpha);
            const a = document.createElement('a');
            a.href = url;
            a.download = 'loomstudio-render.png';
            a.click();
            onNotify('Captured 3D studio picture (.png)');
          }}
          title="Take a studio picture (PNG)"
        >
          <Camera size={15} />
        </button>

        <button
          id="btn-3d-video"
          className={`ld-ib ${isRecording ? 'on' : ''}`}
          onClick={() => {
            const ctx = threeRef.current;
            if (!ctx || isRecording) return;
            if (typeof ctx.renderer.domElement.captureStream !== 'function' || typeof MediaRecorder === 'undefined') {
              onNotify('Video recording unavailable in this browser');
              return;
            }
            const stream = ctx.renderer.domElement.captureStream(30);
            const rec = new MediaRecorder(stream, { mimeType: 'video/webm' });
            const chunks: Blob[] = [];
            rec.ondataavailable = (e) => { if (e.data.size > 0) chunks.push(e.data); };
            rec.onstop = () => {
              const blob = new Blob(chunks, { type: 'video/webm' });
              const url = URL.createObjectURL(blob);
              const a = document.createElement('a');
              a.href = url;
              a.download = 'loomstudio-turntable.webm';
              a.click();
              setTimeout(() => URL.revokeObjectURL(url), 1500);
              setIsRecording(false);
              onUpdateScene({ turntable: false });
              onNotify('Saved 4s turntable video (.webm)');
            };
            setIsRecording(true);
            onUpdateScene({ turntable: true });
            rec.start();
            onNotify('Recording 4s turntable video…');
            window.setTimeout(() => rec.stop(), 4000);
          }}
          title="Record 4s turntable video (.webm)"
        >
          <Video size={15} />
        </button>
      </div>

      {hoveredPanel && (
        <div className="ld-panel-hover-pill">
          {panelLabels[hoveredPanel] || hoveredPanel}
        </div>
      )}
    </div>
  );
});

void CANVAS_SIZE;