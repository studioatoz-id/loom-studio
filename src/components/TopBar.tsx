import { useEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  Download,
  FolderOpen,
  Menu,
  PanelRight,
  Pause,
  Play,
  Redo2,
  RotateCcw,
  Save,
  Undo2,
} from 'lucide-react';
import { STUDIO_PRESETS } from '../data/presets';
import { SIM_MESH_PRESETS } from '../types/pattern';
import type { AppTheme, PatternUnit, SimMeshDensity } from '../types/pattern';
import type { GarmentType, LayoutMode } from '../types/studio';

interface TopBarProps {
  projectName: string;
  layout: LayoutMode;
  garment: GarmentType;
  canUndo: boolean;
  canRedo: boolean;
  simRunning: boolean;
  meshDensity: SimMeshDensity;
  theme: AppTheme;
  unit: PatternUnit;
  inspectorOpen: boolean;
  is3DPaused: boolean;
  onChangeName: (name: string) => void;
  onChangeLayout: (mode: LayoutMode) => void;
  onChangeGarment: (g: GarmentType) => void;
  onLoadPreset: (presetId: string) => void;
  onUndo: () => void;
  onRedo: () => void;
  onToggleSim: () => void;
  onChangeMeshDensity: (d: SimMeshDensity) => void;
  onResetUnsewn: () => void;
  onChangeTheme: (t: AppTheme) => void;
  onChangeUnit: (u: PatternUnit) => void;
  onToggleInspector: () => void;
  onOpenProject: () => void;
  onSaveProject: () => void;
  onOpenExport: () => void;
}

const GARMENT_OPTIONS: Array<{ value: GarmentType; label: string }> = [
  { value: 'soccer-jersey', label: 'Soccer Jersey' },
  { value: 'crew-tshirt', label: 'Crewneck Tee' },
  { value: 'polo-shirt', label: 'Polo Shirt' },
  { value: 'long-sleeve', label: 'Long-Sleeve Kit' },
  { value: 'tank-top', label: 'Athletic Tank' },
  { value: 'gamis', label: 'Gamis Robe' },
  { value: 'dress', label: 'A-Line Dress' },
  { value: 'princess-dress', label: 'Princess Dress' },
  { value: 'doom-robe', label: 'Doctor Doom Robe' },
  { value: 'f4-jacket', label: 'Fantastic Four Jacket' },
  { value: 'mha-jacket', label: 'Boku no Hero Jacket' },
  { value: 'akatsuki-robe', label: 'Akatsuki Robe' },
  { value: 'shino-jacket', label: 'Aburame Shino Jacket' },
];

export function TopBar({
  projectName,
  layout,
  garment,
  canUndo,
  canRedo,
  simRunning,
  meshDensity,
  theme,
  unit,
  inspectorOpen,
  is3DPaused,
  onChangeName,
  onChangeLayout,
  onChangeGarment,
  onLoadPreset,
  onUndo,
  onRedo,
  onToggleSim,
  onChangeMeshDensity,
  onResetUnsewn,
  onChangeTheme,
  onChangeUnit,
  onToggleInspector,
  onOpenProject,
  onSaveProject,
  onOpenExport,
}: TopBarProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [simMenuOpen, setSimMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const simRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false);
      if (simRef.current && !simRef.current.contains(e.target as Node)) setSimMenuOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, []);

  return (
    <header className="ld-topbar">
      {/* Left: Menu + Editable Garment Name + Saved Status */}
      <div className="ld-tb-group">
        <div ref={menuRef} className="ld-menu-anchor">
          <button
            id="btn-ld-menu"
            className={`ld-ib ${menuOpen ? 'on' : ''}`}
            onClick={() => setMenuOpen((v) => !v)}
            title="Menu"
            aria-label="Application menu"
          >
            <Menu size={16} />
          </button>

          {menuOpen && (
            <div className="ld-popover ld-menu-pop">
              <div className="ld-pop-label">Garment pattern</div>
              <select
                id="select-garment"
                className="ld-select"
                value={garment}
                onChange={(e) => {
                  onChangeGarment(e.target.value as GarmentType);
                  setMenuOpen(false);
                }}
              >
                {GARMENT_OPTIONS.map((g) => (
                  <option key={g.value} value={g.value}>{g.label}</option>
                ))}
              </select>

              <div className="ld-pop-label" style={{ marginTop: 8 }}>Templates &amp; Presets</div>
              <div className="ld-pop-list">
                {STUDIO_PRESETS.slice(0, 8).map((p) => (
                  <button
                    key={p.id}
                    className="ld-pop-item"
                    onClick={() => {
                      onLoadPreset(p.id);
                      setMenuOpen(false);
                    }}
                  >
                    {p.name}
                  </button>
                ))}
              </div>

              <div className="ld-pop-sep" />

              <button className="ld-pop-item" onClick={() => { onOpenProject(); setMenuOpen(false); }}>
                <FolderOpen size={14} /> Open a file…
              </button>
              <button className="ld-pop-item" onClick={() => { onSaveProject(); setMenuOpen(false); }}>
                <Save size={14} /> Save to a file
              </button>
              <button className="ld-pop-item" onClick={() => { onOpenExport(); setMenuOpen(false); }}>
                <Download size={14} /> Export DXF / PDF / GLB…
              </button>

              <div className="ld-pop-sep" />

              <div className="ld-pop-row">
                <span>Units</span>
                <div className="ld-segments">
                  {(['mm', 'cm'] as PatternUnit[]).map((u) => (
                    <button key={u} className={unit === u ? 'on' : ''} onClick={() => onChangeUnit(u)}>
                      {u}
                    </button>
                  ))}
                </div>
              </div>

              <div className="ld-pop-row" style={{ marginTop: 6 }}>
                <span>Look</span>
                <div className="ld-segments">
                  {(['auto', 'light', 'dark'] as AppTheme[]).map((t) => (
                    <button
                      key={t}
                      id={`btn-theme-${t}`}
                      className={theme === t ? 'on' : ''}
                      style={{ textTransform: 'capitalize' }}
                      onClick={() => onChangeTheme(t)}
                    >
                      {t}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>

        <input
          id="input-project-name"
          type="text"
          className="ld-doc-title"
          value={projectName}
          onChange={(e) => onChangeName(e.target.value)}
          aria-label="Project name"
        />

        <span className="ld-save-status desktop-only">
          {is3DPaused ? '3D paused · editing 2D' : 'Saved in browser'}
        </span>

        {/* Quick desktop garment selector */}
        <select
          className="ld-tb-select desktop-only"
          value={garment}
          onChange={(e) => onChangeGarment(e.target.value as GarmentType)}
          aria-label="Garment silhouette"
        >
          {GARMENT_OPTIONS.map((g) => (
            <option key={g.value} value={g.value}>{g.label}</option>
          ))}
        </select>
      </div>

      {/* Center: Undo/Redo + Pattern | Both | 3D */}
      <div className="ld-tb-group desktop-only">
        <button id="btn-undo" className="ld-ib sm" onClick={onUndo} disabled={!canUndo} title="Undo (Ctrl+Z)">
          <Undo2 size={15} />
        </button>
        <button id="btn-redo" className="ld-ib sm" onClick={onRedo} disabled={!canRedo} title="Redo (Ctrl+Shift+Z)">
          <Redo2 size={15} />
        </button>

        <div className="ld-segments" role="group" aria-label="Workspace windows">
          <button
            id="btn-layout-2d"
            className={layout === '2d' ? 'on' : ''}
            onClick={() => onChangeLayout('2d')}
            title="Pattern & 2D window only"
          >
            Pattern
          </button>
          <button
            id="btn-layout-split"
            className={layout === 'split' ? 'on' : ''}
            onClick={() => onChangeLayout('split')}
            title="Both Pattern & 3D windows"
          >
            Both
          </button>
          <button
            id="btn-layout-3d"
            className={layout === '3d' ? 'on' : ''}
            onClick={() => onChangeLayout('3d')}
            title="3D Drape window only"
          >
            3D
          </button>
        </div>
      </div>

      {/* Right: Split Simulate CTA + Export + Details toggle */}
      <div className="ld-tb-group">
        <div ref={simRef} className="ld-sim-split">
          <button
            id="btn-simulate"
            className={`ld-sim-main ${simRunning ? 'running' : ''}`}
            onClick={onToggleSim}
            title="Toggle real-time cloth simulation (Space)"
          >
            {simRunning ? <Pause size={13} fill="currentColor" /> : <Play size={13} fill="currentColor" />}
            <span>{simRunning ? 'Simulating' : 'Simulate'}</span>
          </button>
          <button
            id="btn-sim-settings"
            className="ld-sim-caret"
            onClick={() => setSimMenuOpen((v) => !v)}
            aria-label="Simulation settings"
          >
            <ChevronDown size={14} />
          </button>

          {simMenuOpen && (
            <div className="ld-popover ld-sim-pop">
              <div className="ld-pop-label">Mesh density</div>
              {SIM_MESH_PRESETS.map((m) => (
                <button
                  key={m.id}
                  id={`btn-mesh-${m.id}`}
                  className={`ld-pop-item ${meshDensity === m.id ? 'active' : ''}`}
                  style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 1 }}
                  onClick={() => {
                    onChangeMeshDensity(m.id);
                    setSimMenuOpen(false);
                  }}
                >
                  <span style={{ fontWeight: 600 }}>{m.label} ({m.spacingMm} mm)</span>
                  <span className="ld-muted" style={{ fontSize: 10.5 }}>{m.desc}</span>
                </button>
              ))}
              <div className="ld-pop-sep" />
              <button
                id="btn-reset-unsewn"
                className="ld-pop-item"
                onClick={() => {
                  onResetUnsewn();
                  setSimMenuOpen(false);
                }}
              >
                <RotateCcw size={13} /> Reset pieces &amp; re-drape
              </button>
            </div>
          )}
        </div>

        <button
          id="btn-export-modal"
          className="ld-btn desktop-only"
          onClick={onOpenExport}
        >
          <Download size={13} /> Export
        </button>

        <button
          id="btn-toggle-details"
          className={`ld-ib desktop-only ${inspectorOpen ? 'on' : ''}`}
          onClick={onToggleInspector}
          title="Toggle Details inspector"
          aria-label="Toggle Details inspector"
        >
          <PanelRight size={15} />
        </button>
      </div>
    </header>
  );
}
