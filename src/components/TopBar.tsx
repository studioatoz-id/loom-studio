import {
  Box,
  Columns2,
  Download,
  FolderOpen,
  Redo2,
  Shirt,
  Square,
  Undo2,
} from 'lucide-react';
import { STUDIO_PRESETS } from '../data/presets';
import type { GarmentType, LayoutMode } from '../types/studio';

interface TopBarProps {
  projectName: string;
  layout: LayoutMode;
  garment: GarmentType;
  canUndo: boolean;
  canRedo: boolean;
  onChangeName: (name: string) => void;
  onChangeLayout: (mode: LayoutMode) => void;
  onChangeGarment: (g: GarmentType) => void;
  onLoadPreset: (presetId: string) => void;
  onUndo: () => void;
  onRedo: () => void;
  onOpenProject: () => void;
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
  onChangeName,
  onChangeLayout,
  onChangeGarment,
  onLoadPreset,
  onUndo,
  onRedo,
  onOpenProject,
  onOpenExport,
}: TopBarProps) {
  return (
    <header className="topbar">
      <div className="topbar-group">
        <div className="brand-mark">
          <div className="brand-icon">
            <Shirt size={15} strokeWidth={2.2} />
          </div>
          <div>
            <h1 className="brand-title">LoomStudio</h1>
            <div className="brand-sub">3D + 2D Apparel</div>
          </div>
        </div>

        <input
          id="input-project-name"
          type="text"
          className="project-name-input"
          value={projectName}
          onChange={(e) => onChangeName(e.target.value)}
          aria-label="Project name"
        />

        <div className="divider-v" />

        <select
          id="select-garment"
          className="topbar-select"
          value={garment}
          onChange={(e) => onChangeGarment(e.target.value as GarmentType)}
          aria-label="Garment silhouette"
        >
          {GARMENT_OPTIONS.map((g) => (
            <option key={g.value} value={g.value}>
              {g.label}
            </option>
          ))}
        </select>

        <select
          id="select-preset"
          className="topbar-select"
          defaultValue=""
          onChange={(e) => {
            if (e.target.value) {
              onLoadPreset(e.target.value);
              e.target.value = '';
            }
          }}
          aria-label="Load template preset"
        >
          <option value="" disabled>
            Presets…
          </option>
          {STUDIO_PRESETS.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </div>

      <div className="topbar-group desktop-only">
        <div className="segmented" role="group" aria-label="Viewport layout">
          <button
            id="btn-layout-3d"
            className={`segmented-btn ${layout === '3d' ? 'active' : ''}`}
            onClick={() => onChangeLayout('3d')}
            title="3D Viewport only"
          >
            <Box size={12} /> 3D
          </button>
          <button
            id="btn-layout-split"
            className={`segmented-btn ${layout === 'split' ? 'active' : ''}`}
            onClick={() => onChangeLayout('split')}
            title="Split 3D & 2D studio view"
          >
            <Columns2 size={12} /> Split
          </button>
          <button
            id="btn-layout-2d"
            className={`segmented-btn ${layout === '2d' ? 'active' : ''}`}
            onClick={() => onChangeLayout('2d')}
            title="2D Vector & Layer Editor only"
          >
            <Square size={12} /> 2D
          </button>
        </div>
      </div>

      <div className="topbar-group">
        <button
          id="btn-undo"
          className="btn-icon"
          onClick={onUndo}
          disabled={!canUndo}
          title="Undo (Ctrl+Z)"
        >
          <Undo2 size={14} />
        </button>
        <button
          id="btn-redo"
          className="btn-icon"
          onClick={onRedo}
          disabled={!canRedo}
          title="Redo (Ctrl+Shift+Z)"
        >
          <Redo2 size={14} />
        </button>

        <div className="divider-v" />

        <button
          id="btn-open-project"
          className="btn"
          onClick={onOpenProject}
          title="Open saved .loom.json project"
        >
          <FolderOpen size={13} /> Open
        </button>
        <button
          id="btn-export-modal"
          className="btn btn-primary"
          onClick={onOpenExport}
        >
          <Download size={13} /> Export
        </button>
      </div>
    </header>
  );
}
