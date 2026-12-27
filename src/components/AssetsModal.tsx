import { useEffect, useState } from 'react';
import { Upload, X } from 'lucide-react';
import { SVG_LIBRARY } from '../data/svgLibrary';
import type { SvgLibraryItem } from '../data/svgLibrary';
import type { GarmentUVSpec, PanelId } from '../types/studio';

interface AssetsModalProps {
  uvSpec: GarmentUVSpec;
  onClose: () => void;
  onAddSvg: (item: SvgLibraryItem, targetPanel: PanelId, asPaths: boolean) => void;
  onUploadFile: () => void;
}

const CATEGORIES: Array<'All' | SvgLibraryItem['category']> = ['All', 'Crests', 'Icons', 'Stripes', 'Graphics'];

export function AssetsModal({ uvSpec, onClose, onAddSvg, onUploadFile }: AssetsModalProps) {
  const availablePanels = uvSpec.panelOrder.filter((id) => {
    const p = uvSpec.panels[id];
    return p && p.outline.length > 0 && id !== 'collar' && id !== 'cuffs' && id !== 'waistband' && id !== 'legCuffs';
  });
  const [category, setCategory] = useState<'All' | SvgLibraryItem['category']>('All');
  const [targetPanel, setTargetPanel] = useState<PanelId>(availablePanels[0] ?? uvSpec.panelOrder[0]);
  const [asPaths, setAsPaths] = useState(false);

  useEffect(() => {
    if (!availablePanels.includes(targetPanel) && availablePanels[0]) {
      setTargetPanel(availablePanels[0]);
    }
  }, [availablePanels, targetPanel]);

  const items = category === 'All' ? SVG_LIBRARY : SVG_LIBRARY.filter((i) => i.category === category);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h2 className="modal-title">SVG Vector Asset Library</h2>
          <button className="btn-icon" onClick={onClose} aria-label="Close">
            <X size={15} />
          </button>
        </div>

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 8,
            padding: '10px 16px',
            borderBottom: '1px solid var(--border-subtle)',
            background: 'var(--bg-panel)',
          }}
        >
          <div className="segmented">
            {CATEGORIES.map((c) => (
              <button
                key={c}
                className={`segmented-btn ${category === c ? 'active' : ''}`}
                onClick={() => setCategory(c)}
              >
                {c}
              </button>
            ))}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <select
              value={targetPanel}
              onChange={(e) => setTargetPanel(e.target.value as PanelId)}
              aria-label="Insert onto panel"
            >
              {availablePanels.map((pid) => (
                <option key={pid} value={pid}>
                  Insert → {uvSpec.panels[pid]?.shortLabel ?? pid}
                </option>
              ))}
            </select>

            <button
              className={`toggle-chip ${asPaths ? 'active' : ''}`}
              onClick={() => setAsPaths((a) => !a)}
              title="Split SVG shapes directly into editable Bézier Path layers"
            >
              {asPaths ? 'Import as Paths' : 'Scalable SVG Layer'}
            </button>
          </div>
        </div>

        <div className="modal-body">
          <div className="asset-grid">
            {items.map((item) => (
              <button
                key={item.id}
                className="asset-card"
                onClick={() => {
                  onAddSvg(item, targetPanel, asPaths);
                  onClose();
                }}
              >
                <div
                  className="asset-preview"
                  style={{
                    background: 'radial-gradient(circle, rgba(255,255,255,0.08), rgba(0,0,0,0.22))',
                    borderRadius: 6,
                    padding: 8,
                  }}
                  dangerouslySetInnerHTML={{ __html: item.markup }}
                />
                <span className="asset-label">{item.name}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="modal-footer" style={{ justifyContent: 'space-between' }}>
          <button
            className="btn"
            onClick={() => {
              onClose();
              onUploadFile();
            }}
          >
            <Upload size={13} /> Import Custom SVG / PNG…
          </button>
          <button className="btn" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
