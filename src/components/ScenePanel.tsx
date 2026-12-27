import { useState } from 'react';
import { Bone, Cpu, ExternalLink, FileUp, Pause, Play, RotateCcw, Sparkles, Wind } from 'lucide-react';
import { MOTION_PRESETS } from '../three/motionLibrary';
import { DIRECTOR_PROMPT_EXAMPLES } from '../three/motionDirector';
import { probeNeDOWebGPU } from '../three/nedoCloth';
import type { ClientGPUInfo } from '../three/gpuAccelerator';
import { BOTTOM_METRICS } from '../data/bottomSpecs';
import { STUDIO_SWATCHES } from '../types/studio';
import type {
  BackdropPreset,
  BodyType,
  BottomGarmentType,
  ClothSimSettings,
  CollarStyle,
  FabricType,
  GarmentSlot,
  GarmentType,
  GpuComputeMode,
  LightingPreset,
  MannequinMode,
  MannequinModel,
  MotionPoseId,
  SceneSettings,
} from '../types/studio';

interface ScenePanelProps {
  scene: SceneSettings;
  gpuInfo: ClientGPUInfo | null;
  liveFps: number;
  motionProgress: { current: number; duration: number; normalized: number; activeStageLabel: string | null };
  activeBackends: { top: string; bottom: string };
  onUpdateScene: (patch: Partial<SceneSettings>) => void;
  onRunMotionPrompt: (prompt: string) => void;
  onScrubMotion: (norm01: number) => void;
  onTriggerMotionUpload: () => void;
  onResetCloth: () => void;
  onEditBottomIn2D?: () => void;
  onSwitchSlot?: (slot: GarmentSlot) => void;
}

const BOTTOM_OPTIONS: Array<{ id: BottomGarmentType; label: string; desc: string }> = [
  { id: 'none', label: 'None', desc: 'Hide lower garment' },
  { id: 'athletic-shorts', label: BOTTOM_METRICS['athletic-shorts'].label, desc: BOTTOM_METRICS['athletic-shorts'].desc },
  { id: 'straight-pants', label: BOTTOM_METRICS['straight-pants'].label, desc: BOTTOM_METRICS['straight-pants'].desc },
  { id: 'slim-jeans', label: BOTTOM_METRICS['slim-jeans'].label, desc: BOTTOM_METRICS['slim-jeans'].desc },
  { id: 'joggers', label: BOTTOM_METRICS.joggers.label, desc: BOTTOM_METRICS.joggers.desc },
  { id: 'cargo-pants', label: BOTTOM_METRICS['cargo-pants'].label, desc: BOTTOM_METRICS['cargo-pants'].desc },
  { id: 'wide-trousers', label: BOTTOM_METRICS['wide-trousers'].label, desc: BOTTOM_METRICS['wide-trousers'].desc },
];

const GARMENTS: Array<{ id: GarmentType; label: string; desc: string }> = [
  { id: 'soccer-jersey', label: 'Soccer Jersey', desc: 'Tapered athletic cut' },
  { id: 'crew-tshirt', label: 'Crewneck Tee', desc: 'Heavyweight boxy fit' },
  { id: 'polo-shirt', label: 'Polo Shirt', desc: 'Folded collar + placket' },
  { id: 'long-sleeve', label: 'Long-Sleeve Kit', desc: 'Fitted sleeves + cuffs' },
  { id: 'tank-top', label: 'Athletic Tank', desc: 'Sleeveless scoop cut' },
  { id: 'gamis', label: 'Gamis', desc: 'Modest maxi pleated robe' },
  { id: 'dress', label: 'A-Line Dress', desc: 'Midi flared skirt cut' },
  { id: 'princess-dress', label: 'Princess Dress', desc: 'Ballgown + puffed sleeves' },
  { id: 'doom-robe', label: 'Doctor Doom Robe', desc: 'Tunic + hood + full cape' },
  { id: 'f4-jacket', label: 'Fantastic Four', desc: 'Structured hero zip jacket' },
  { id: 'mha-jacket', label: 'Boku no Hero', desc: 'U.A. / hero track jacket' },
  { id: 'akatsuki-robe', label: 'Akatsuki Robe', desc: 'High collar + flared cloak' },
  { id: 'shino-jacket', label: 'Aburame Shino', desc: 'Tall collar hooded coat' },
];

const FABRICS: Array<{ id: FabricType; label: string }> = [
  { id: 'athletic-mesh', label: 'Birdseye Mesh' },
  { id: 'cotton-jersey', label: 'Combed Cotton' },
  { id: 'heavy-pique', label: 'Heavy Piqué' },
  { id: 'satin-sub', label: 'Satin Sublimation' },
];

export function ScenePanel({
  scene,
  gpuInfo,
  liveFps,
  motionProgress,
  activeBackends,
  onUpdateScene,
  onRunMotionPrompt,
  onScrubMotion,
  onTriggerMotionUpload,
  onResetCloth,
  onEditBottomIn2D,
  onSwitchSlot,
}: ScenePanelProps) {
  const [webgpuStatus, setWebgpuStatus] = useState<string | null>(null);
  const [probing, setProbing] = useState(false);
  const [promptDraft, setPromptDraft] = useState(scene.motionPrompt);

  const updateCloth = (patch: Partial<ClothSimSettings>) => {
    onUpdateScene({ clothSim: { ...scene.clothSim, ...patch } });
  };

  const handleProbeWebGPU = async () => {
    setProbing(true);
    try {
      const res = await probeNeDOWebGPU();
      setWebgpuStatus(res.reason);
      if (res.available) {
        updateCloth({ solver: 'nedo-webgpu' });
        onUpdateScene({ gpuMode: 'gpu-boost' });
      }
    } finally {
      setProbing(false);
    }
  };

  return (
    <div className="inspector-scroll">
      {/* Mannequin & Multi-Repo Motion Engine */}
      <div className="inspector-section">
        <div className="section-header">
          <span className="section-title">Mannequin &amp; Motion</span>
          <button
            className={`toggle-chip ${scene.motionPlaying ? 'active' : ''}`}
            onClick={() => onUpdateScene({ motionPlaying: !scene.motionPlaying })}
          >
            {scene.motionPlaying ? <Pause size={10} /> : <Play size={10} />}
            {scene.motionPlaying ? 'Pause' : 'Play'}
          </button>
        </div>

        <div className="prop-field" style={{ marginBottom: 8 }}>
          <span className="prop-field-label">3D Figure Model</span>
          <div className="segmented" style={{ width: '100%' }}>
            {([
              { id: 'mint', label: 'Mint.gg CC0' },
              { id: 'procedural', label: 'Minimal Rig' },
            ] as Array<{ id: MannequinModel; label: string }>).map((m) => (
              <button
                key={m.id}
                id={`btn-mannequin-model-${m.id}`}
                className={`segmented-btn ${scene.mannequinModel === m.id ? 'active' : ''}`}
                style={{ flex: 1 }}
                onClick={() => onUpdateScene({ mannequinModel: m.id })}
              >
                {m.label}
              </button>
            ))}
          </div>
          <div style={{ fontSize: 9.5, color: 'var(--text-muted)', marginTop: 2 }}>
            Mint.gg CC0 bodies · Mixamo &amp; Quaternius CC0 mocap
          </div>
        </div>

        <div className="prop-field" style={{ marginBottom: 8 }}>
          <span className="prop-field-label">Body Figure (Mint.gg CC0)</span>
          <div className="segmented" style={{ width: '100%' }}>
            {([
              { id: 'male', label: 'Male' },
              { id: 'female', label: 'Female' },
              { id: 'neutral', label: 'Neutral' },
            ] as Array<{ id: BodyType; label: string }>).map((b) => (
              <button
                key={b.id}
                id={`btn-body-${b.id}`}
                className={`segmented-btn ${scene.bodyType === b.id ? 'active' : ''}`}
                style={{ flex: 1 }}
                onClick={() => onUpdateScene({ bodyType: b.id })}
              >
                {b.label}
              </button>
            ))}
          </div>
          <div style={{ fontSize: 9.5, color: 'var(--text-muted)', marginTop: 2 }}>
            CC0 1.0 base meshes via{' '}
            <a
              href="https://mint.gg/free-3d-human-models"
              target="_blank"
              rel="noreferrer"
              style={{ color: 'var(--accent)', textDecoration: 'none' }}
            >
              mint.gg
            </a>
          </div>
        </div>

        <div className="segmented" style={{ width: '100%', marginBottom: 8 }}>
          {([
            { id: 'matte-white', label: 'White' },
            { id: 'graphite', label: 'Graphite' },
            { id: 'ghost', label: 'Ghost' },
          ] as Array<{ id: MannequinMode; label: string }>).map((m) => (
            <button
              key={m.id}
              className={`segmented-btn ${scene.mannequinMode === m.id ? 'active' : ''}`}
              style={{ flex: 1 }}
              onClick={() => onUpdateScene({ mannequinMode: m.id })}
            >
              {m.label}
            </button>
          ))}
        </div>

        {/* Scenario-inspired Action Prompt Director */}
        <div className="prop-field" style={{ marginBottom: 9 }}>
          <span className="prop-field-label" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <Sparkles size={10} style={{ color: '#38bdf8' }} /> Action Prompt Director
          </span>
          <div style={{ display: 'flex', gap: 4 }}>
            <input
              id="input-motion-prompt"
              type="text"
              placeholder="e.g. Walk into a jog and back"
              value={promptDraft}
              style={{ flex: 1, fontSize: 10.5 }}
              onChange={(e) => setPromptDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && promptDraft.trim()) {
                  onRunMotionPrompt(promptDraft.trim());
                }
              }}
            />
            <button
              id="btn-run-motion-prompt"
              className="btn btn-sm"
              style={{ height: 26, padding: '0 8px', background: 'var(--accent-soft)', borderColor: 'var(--accent-border)', color: '#7dd3fc' }}
              onClick={() => onRunMotionPrompt(promptDraft.trim() || DIRECTOR_PROMPT_EXAMPLES[0])}
            >
              Direct
            </button>
          </div>
          <div className="prompt-chip-row">
            {DIRECTOR_PROMPT_EXAMPLES.map((ex) => (
              <button
                key={ex}
                className="prompt-chip"
                onClick={() => {
                  setPromptDraft(ex);
                  onRunMotionPrompt(ex);
                }}
              >
                {ex.length > 26 ? `${ex.slice(0, 24)}…` : ex}
              </button>
            ))}
          </div>
          {scene.pose === 'directed' && motionProgress.activeStageLabel && (
            <div style={{ fontSize: 9.5, color: '#7dd3fc', fontFamily: 'var(--font-mono)', marginTop: 3 }}>
              Stage: {motionProgress.activeStageLabel}
            </div>
          )}
        </div>

        <div className="prop-grid-2" style={{ marginBottom: 8 }}>
          {MOTION_PRESETS.map((p) => (
            <button
              key={p.id}
              id={`btn-pose-${p.id}`}
              className={`toggle-chip ${scene.pose === p.id ? 'active' : ''}`}
              style={{ justifyContent: 'center', fontSize: 10, padding: '0 5px' }}
              onClick={() =>
                onUpdateScene({
                  pose: p.id as MotionPoseId,
                  motionPlaying: p.defaultPlaying,
                })
              }
              title={`${p.label} (${p.source})`}
            >
              {p.label}
            </button>
          ))}
        </div>

        {/* Timeline Scrubber */}
        <div className="prop-field" style={{ marginBottom: 7 }}>
          <div className="prop-field-label">
            <span>Timeline</span>
            <span className="prop-val">
              {motionProgress.current.toFixed(1)}s / {motionProgress.duration.toFixed(1)}s
            </span>
          </div>
          <input
            id="range-motion-scrub"
            type="range"
            min={0}
            max={1}
            step={0.005}
            value={motionProgress.normalized}
            onChange={(e) => onScrubMotion(Number(e.target.value))}
          />
        </div>

        <div className="prop-field" style={{ marginBottom: 8 }}>
          <div className="prop-field-label">
            <span>Playback Speed</span>
            <span className="prop-val">{scene.motionSpeed.toFixed(1)}×</span>
          </div>
          <input
            type="range"
            min={0.2}
            max={2.0}
            step={0.1}
            value={scene.motionSpeed}
            onChange={(e) => onUpdateScene({ motionSpeed: Number(e.target.value) })}
          />
        </div>

        {/* Smooth Rigging (DQS) & Skeleton Overlay */}
        <div className="prop-grid-2" style={{ marginBottom: 8 }}>
          <button
            id="btn-smooth-rigging"
            className={`toggle-chip ${scene.smoothRigging ? 'active' : ''}`}
            onClick={() => onUpdateScene({ smoothRigging: !scene.smoothRigging })}
            title="GPU Dual-Quaternion Smooth Skinning + ankle/clavicle twist correction"
          >
            Smooth Rig (DQS)
          </button>
          <button
            id="btn-toggle-skeleton"
            className={`toggle-chip ${scene.showSkeleton ? 'active' : ''}`}
            onClick={() => onUpdateScene({ showSkeleton: !scene.showSkeleton })}
            title="Show Motion-Lab joint skeleton overlay through clothing"
          >
            <Bone size={11} /> Skeleton
          </button>
        </div>

        <button
          id="btn-scene-import-motion"
          className="btn"
          style={{ width: '100%', marginBottom: 6 }}
          onClick={onTriggerMotionUpload}
        >
          <FileUp size={12} /> Import Mixamo / BVH / GLB (.fbx/.glb/.bvh)
        </button>
        {scene.customMotionName && (
          <div style={{ fontSize: 10, color: 'var(--accent)', fontFamily: 'var(--font-mono)' }}>
            Active clip: {scene.customMotionName}
          </div>
        )}
      </div>

      {/* NeDO Cloth Sim & Client-Side GPU Acceleration */}
      <div className="inspector-section">
        <div className="section-header">
          <span className="section-title" style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <Wind size={11} /> NeDO Cloth Sim
          </span>
          <button
            id="btn-cloth-toggle"
            className={`toggle-chip ${scene.clothSim.enabled ? 'active' : ''}`}
            onClick={() => updateCloth({ enabled: !scene.clothSim.enabled })}
          >
            {scene.clothSim.enabled ? 'ON' : 'OFF'}
          </button>
        </div>

        <div className="prop-field" style={{ marginBottom: 7 }}>
          <span className="prop-field-label" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <Cpu size={10} style={{ color: '#38bdf8' }} /> Client GPU Compute
          </span>
          <div className="segmented" style={{ width: '100%' }}>
            {([
              { id: 'auto', label: 'Auto' },
              { id: 'gpu-boost', label: 'GPU Boost' },
              { id: 'cpu-eco', label: 'Eco' },
            ] as Array<{ id: GpuComputeMode; label: string }>).map((g) => (
              <button
                key={g.id}
                id={`btn-gpu-${g.id}`}
                className={`segmented-btn ${scene.gpuMode === g.id ? 'active' : ''}`}
                style={{ flex: 1 }}
                onClick={() => onUpdateScene({ gpuMode: g.id })}
              >
                {g.label}
              </button>
            ))}
          </div>
        </div>

        <div className="gpu-status-card">
          <div style={{ color: '#7dd3fc', fontWeight: 600 }}>
            {gpuInfo ? gpuInfo.summary : 'Detecting client GPU…'}
          </div>
          <div style={{ fontFamily: 'var(--font-mono)', fontSize: 9, opacity: 0.9 }}>
            Top: {activeBackends.top === 'nedo-webgpu' ? 'WebGPU' : 'XPBD CPU'} · Pants:{' '}
            {scene.bottomGarment === 'none'
              ? '—'
              : activeBackends.bottom === 'nedo-webgpu'
              ? 'WebGPU'
              : 'XPBD CPU'}{' '}
            · DQS: {scene.smoothRigging ? 'GPU' : 'LBS'} · {liveFps > 0 ? `${liveFps} fps` : '—'}
          </div>
        </div>

        <div style={{ fontSize: 9.5, color: 'var(--text-muted)', marginBottom: 8, lineHeight: 1.4 }}>
          Watertight 2-manifold cloth · 51 bone-fitted capsules · analytic contact.{' '}
          <a
            href="https://github.com/na-bey/gait-motion"
            target="_blank"
            rel="noreferrer"
            style={{ color: 'var(--accent)', textDecoration: 'none' }}
          >
            gait-motion
          </a>{' '}
          ·{' '}
          <a
            href="https://github.com/gokayfem/conceptual-smooth-rigging"
            target="_blank"
            rel="noreferrer"
            style={{ color: 'var(--accent)', textDecoration: 'none' }}
          >
            smooth-rig
          </a>{' '}
          ·{' '}
          <a
            href="https://github.com/scottstts/NeDO-Web-Sim"
            target="_blank"
            rel="noreferrer"
            style={{ color: 'var(--accent)', textDecoration: 'none' }}
          >
            NeDO-Web-Sim <ExternalLink size={8} style={{ verticalAlign: 'middle' }} />
          </a>
        </div>

        <div className="prop-grid-2" style={{ marginBottom: 8 }}>
          <button
            id="btn-cloth-probe-webgpu"
            className="btn"
            style={{ fontSize: 10, height: 24, padding: '0 6px' }}
            onClick={handleProbeWebGPU}
            disabled={probing}
          >
            {probing ? 'Checking…' : 'Probe WebGPU'}
          </button>
          <button
            id="btn-cloth-reset"
            className="btn"
            style={{ fontSize: 10, height: 24, padding: '0 6px' }}
            onClick={onResetCloth}
          >
            <RotateCcw size={10} /> Reset Drape
          </button>
        </div>

        {webgpuStatus && (
          <div
            style={{
              fontSize: 9.5,
              color: 'var(--text-secondary)',
              background: 'rgba(255,255,255,0.04)',
              border: '1px solid var(--border-subtle)',
              borderRadius: 4,
              padding: '4px 6px',
              marginBottom: 8,
              lineHeight: 1.35,
            }}
          >
            {webgpuStatus}
          </div>
        )}

        <div className="prop-field" style={{ marginBottom: 7 }}>
          <div className="prop-field-label">
            <span>Iterations (K)</span>
            <span className="prop-val">{scene.clothSim.iterations}</span>
          </div>
          <input
            type="range"
            min={2}
            max={12}
            step={1}
            value={scene.clothSim.iterations}
            onChange={(e) => updateCloth({ iterations: Number(e.target.value) })}
          />
        </div>

        <div className="prop-field" style={{ marginBottom: 7 }}>
          <div className="prop-field-label">
            <span>Stretch (tri_ke)</span>
            <span className="prop-val">{scene.clothSim.stretchStiffness}</span>
          </div>
          <input
            type="range"
            min={5}
            max={60}
            step={1}
            value={scene.clothSim.stretchStiffness}
            onChange={(e) => updateCloth({ stretchStiffness: Number(e.target.value) })}
          />
        </div>

        <div className="prop-field" style={{ marginBottom: 7 }}>
          <div className="prop-field-label">
            <span>Bending (edge_ke)</span>
            <span className="prop-val">{scene.clothSim.bendStiffness.toFixed(2)}</span>
          </div>
          <input
            type="range"
            min={0.05}
            max={1.0}
            step={0.05}
            value={scene.clothSim.bendStiffness}
            onChange={(e) => updateCloth({ bendStiffness: Number(e.target.value) })}
          />
        </div>

        <div className="prop-field" style={{ marginBottom: 7 }}>
          <div className="prop-field-label">
            <span>Friction (μf)</span>
            <span className="prop-val">{scene.clothSim.friction.toFixed(2)}</span>
          </div>
          <input
            type="range"
            min={0}
            max={1.0}
            step={0.05}
            value={scene.clothSim.friction}
            onChange={(e) => updateCloth({ friction: Number(e.target.value) })}
          />
        </div>

        <div className="prop-field" style={{ marginBottom: 7 }}>
          <div className="prop-field-label">
            <span>Wind Breeze</span>
            <span className="prop-val">{scene.clothSim.wind.toFixed(1)} m/s</span>
          </div>
          <input
            type="range"
            min={0}
            max={12}
            step={0.2}
            value={scene.clothSim.wind}
            onChange={(e) => updateCloth({ wind: Number(e.target.value) })}
          />
        </div>

        <div className="prop-field">
          <div className="prop-field-label">
            <span>Gravity</span>
            <span className="prop-val">{scene.clothSim.gravity.toFixed(2)} m/s²</span>
          </div>
          <input
            type="range"
            min={0}
            max={16}
            step={0.25}
            value={scene.clothSim.gravity}
            onChange={(e) => updateCloth({ gravity: Number(e.target.value) })}
          />
        </div>
      </div>

      {/* Lower Body (Pants) — footwear intentionally hidden until shoes/boots phase */}
      <div className="inspector-section">
        <div className="section-header">
          <span className="section-title">Lower Body (Pants)</span>
          {scene.bottomGarment !== 'none' && onEditBottomIn2D && (
            <button
              id="btn-edit-pants-2d"
              className="toggle-chip active"
              onClick={onEditBottomIn2D}
            >
              Edit in 2D
            </button>
          )}
        </div>
        <div className="prop-grid-2" style={{ marginBottom: 8 }}>
          {BOTTOM_OPTIONS.map((b) => (
            <button
              key={b.id}
              id={`btn-bottom-${b.id}`}
              className={`toggle-chip ${scene.bottomGarment === b.id ? 'active' : ''}`}
              style={{ height: 40, flexDirection: 'column', alignItems: 'flex-start', padding: '5px 8px', gap: 1 }}
              onClick={() => {
                onUpdateScene({ bottomGarment: b.id });
                if (b.id === 'none' && scene.activeSlot === 'bottom') {
                  onSwitchSlot?.('top');
                }
              }}
            >
              <span style={{ fontWeight: 600, fontSize: 10.5 }}>{b.label}</span>
              <span style={{ fontSize: 9, opacity: 0.7 }}>{b.desc}</span>
            </button>
          ))}
        </div>

        {scene.bottomGarment !== 'none' && (
          <>
            <div className="prop-field" style={{ marginBottom: 7 }}>
              <span className="prop-field-label">Pants Fabric</span>
              <select
                id="select-bottom-fabric"
                style={{ width: '100%' }}
                value={scene.bottomFabric}
                onChange={(e) => onUpdateScene({ bottomFabric: e.target.value as FabricType })}
              >
                {FABRICS.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="prop-row" style={{ marginBottom: 6 }}>
              <span className="prop-label">Pants Base Color</span>
              <div className="color-row">
                <input
                  type="color"
                  value={scene.bottomBaseColor}
                  onChange={(e) => onUpdateScene({ bottomBaseColor: e.target.value })}
                />
                <input
                  type="text"
                  value={scene.bottomBaseColor}
                  onChange={(e) => onUpdateScene({ bottomBaseColor: e.target.value })}
                />
              </div>
            </div>
          </>
        )}

        <div
          style={{
            fontSize: 9.5,
            color: 'var(--text-tertiary)',
            padding: '5px 7px',
            borderRadius: 6,
            background: 'rgba(255,255,255,0.03)',
            border: '1px solid rgba(255,255,255,0.06)',
          }}
        >
          Footwear hidden (shoes &amp; boots coming later)
        </div>
      </div>

      <div className="inspector-section">
        <div className="section-header">
          <span className="section-title">Garment Silhouette</span>
        </div>
        <div className="prop-grid-2">
          {GARMENTS.map((g) => (
            <button
              key={g.id}
              className={`toggle-chip ${scene.garment === g.id ? 'active' : ''}`}
              style={{ height: 42, flexDirection: 'column', alignItems: 'flex-start', padding: '5px 8px', gap: 1 }}
              onClick={() => onUpdateScene({ garment: g.id })}
            >
              <span style={{ fontWeight: 600, fontSize: 11 }}>{g.label}</span>
              <span style={{ fontSize: 9.5, opacity: 0.7 }}>{g.desc}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="inspector-section">
        <div className="section-header">
          <span className="section-title">Collar Style</span>
        </div>
        <div className="segmented" style={{ width: '100%', flexWrap: 'wrap' }}>
          {([
            { id: 'crew', label: 'Crew' },
            { id: 'v-neck', label: 'V-Neck' },
            { id: 'mandarin', label: 'Mandarin' },
            { id: 'polo', label: 'Polo' },
            { id: 'high-collar', label: 'High' },
          ] as Array<{ id: CollarStyle; label: string }>).map((c) => (
            <button
              key={c.id}
              id={`btn-collar-${c.id}`}
              className={`segmented-btn ${scene.collar === c.id ? 'active' : ''}`}
              style={{ flex: 1, minWidth: 44 }}
              onClick={() => onUpdateScene({ collar: c.id })}
            >
              {c.label}
            </button>
          ))}
        </div>
      </div>

      <div className="inspector-section">
        <div className="section-header">
          <span className="section-title">Fabric Material</span>
        </div>
        <select
          id="select-fabric"
          style={{ width: '100%', marginBottom: 8 }}
          value={scene.fabric}
          onChange={(e) => onUpdateScene({ fabric: e.target.value as FabricType })}
        >
          {FABRICS.map((f) => (
            <option key={f.id} value={f.id}>
              {f.label}
            </option>
          ))}
        </select>

        <div className="prop-field" style={{ marginBottom: 8 }}>
          <div className="prop-field-label">
            <span>Weave Normal Strength</span>
            <span className="prop-val">{Math.round(scene.fabricStrength * 100)}%</span>
          </div>
          <input
            type="range"
            min={0}
            max={1.6}
            step={0.05}
            value={scene.fabricStrength}
            onChange={(e) => onUpdateScene({ fabricStrength: Number(e.target.value) })}
          />
        </div>

        <div className="prop-row" style={{ marginBottom: 4 }}>
          <span className="prop-label">Garment Base Color</span>
          <div className="color-row">
            <input
              type="color"
              value={scene.baseColor}
              onChange={(e) => onUpdateScene({ baseColor: e.target.value })}
            />
            <input
              type="text"
              value={scene.baseColor}
              onChange={(e) => onUpdateScene({ baseColor: e.target.value })}
            />
          </div>
        </div>
        <div className="swatch-grid">
          {STUDIO_SWATCHES.map((hex) => (
            <button
              key={hex}
              className="swatch-dot"
              style={{ background: hex }}
              onClick={() => onUpdateScene({ baseColor: hex })}
            />
          ))}
        </div>
      </div>

      <div className="inspector-section">
        <div className="section-header">
          <span className="section-title">Studio Stage &amp; Lighting</span>
        </div>
        <div className="prop-field" style={{ marginBottom: 8 }}>
          <span className="prop-field-label">Lighting Rig</span>
          <div className="segmented" style={{ width: '100%' }}>
            {(['studio', 'dramatic', 'daylight'] as LightingPreset[]).map((l) => (
              <button
                key={l}
                className={`segmented-btn ${scene.lighting === l ? 'active' : ''}`}
                style={{ flex: 1, textTransform: 'capitalize' }}
                onClick={() => onUpdateScene({ lighting: l })}
              >
                {l}
              </button>
            ))}
          </div>
        </div>

        <div className="prop-field" style={{ marginBottom: 8 }}>
          <span className="prop-field-label">Stage Backdrop</span>
          <div className="segmented" style={{ width: '100%', flexWrap: 'wrap' }}>
            {([
              { id: 'studio-grid', label: 'Grid' },
              { id: 'charcoal', label: 'Dark' },
              { id: 'crimson-stage', label: 'Red' },
              { id: 'cyclorama', label: 'Light' },
              { id: 'transparent', label: 'Alpha' },
            ] as Array<{ id: BackdropPreset; label: string }>).map((b) => (
              <button
                key={b.id}
                className={`segmented-btn ${scene.backdrop === b.id ? 'active' : ''}`}
                style={{ flex: 1, fontSize: 10, padding: '0 4px' }}
                onClick={() => onUpdateScene({ backdrop: b.id })}
              >
                {b.label}
              </button>
            ))}
          </div>
        </div>

        <div className="prop-grid-2" style={{ marginBottom: 8 }}>
          <button
            className={`toggle-chip ${scene.showFloorGrid ? 'active' : ''}`}
            onClick={() => onUpdateScene({ showFloorGrid: !scene.showFloorGrid })}
          >
            Floor Grid
          </button>
          <button
            className={`toggle-chip ${scene.turntable ? 'active' : ''}`}
            onClick={() => onUpdateScene({ turntable: !scene.turntable })}
          >
            Turntable
          </button>
        </div>

        <div className="prop-row">
          <span className="prop-label">3D Texture Res</span>
          <div className="segmented">
            {([1024, 2048] as const).map((res) => (
              <button
                key={res}
                className={`segmented-btn ${scene.textureQuality === res ? 'active' : ''}`}
                onClick={() => onUpdateScene({ textureQuality: res })}
              >
                {res}px
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="inspector-section">
        <div className="section-header">
          <span className="section-title">2D Pattern Overlays</span>
        </div>
        <div className="prop-grid-2">
          <button
            className={`toggle-chip ${scene.showUVGuides ? 'active' : ''}`}
            onClick={() => onUpdateScene({ showUVGuides: !scene.showUVGuides })}
          >
            Seam Outlines
          </button>
          <button
            className={`toggle-chip ${scene.showMeasurements ? 'active' : ''}`}
            onClick={() => onUpdateScene({ showMeasurements: !scene.showMeasurements })}
          >
            CAD cm Labels
          </button>
          <button
            className={`toggle-chip ${scene.showBleedMask ? 'active' : ''}`}
            onClick={() => onUpdateScene({ showBleedMask: !scene.showBleedMask })}
          >
            Bleed Mask
          </button>
          <button
            className={`toggle-chip ${scene.showWireframeUV ? 'active' : ''}`}
            onClick={() => onUpdateScene({ showWireframeUV: !scene.showWireframeUV })}
          >
            UV Grid Mesh
          </button>
        </div>
      </div>
    </div>
  );
}
