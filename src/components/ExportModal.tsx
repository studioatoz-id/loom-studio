import { useState } from 'react';
import { Box, FileCode2, FileJson, Image, X } from 'lucide-react';

interface ExportModalProps {
  projectName: string;
  onClose: () => void;
  onExportTexturePng: (res: 1024 | 2048 | 4096) => void;
  onExportSvg: () => void;
  onExport3DSnapshot: (transparent: boolean) => void;
  onExportGLB: () => void;
  onSaveProjectJson: () => void;
}

export function ExportModal({
  projectName,
  onClose,
  onExportTexturePng,
  onExportSvg,
  onExport3DSnapshot,
  onExportGLB,
  onSaveProjectJson,
}: ExportModalProps) {
  const [pngRes, setPngRes] = useState<1024 | 2048 | 4096>(2048);
  const [transparent3D, setTransparent3D] = useState(true);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card compact" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h2 className="modal-title">Export — {projectName}</h2>
          <button className="btn-icon" onClick={onClose} aria-label="Close">
            <X size={15} />
          </button>
        </div>

        <div className="modal-body">
          <div className="export-option-card">
            <div className="export-option-info">
              <h4>3D Mockup Render (PNG)</h4>
              <p>High-resolution snapshot from the current 3D camera angle.</p>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, marginTop: 6, fontSize: 10.5, color: 'var(--text-secondary)', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={transparent3D}
                  onChange={(e) => setTransparent3D(e.target.checked)}
                />
                Transparent background
              </label>
            </div>
            <button
              className="btn btn-primary"
              onClick={() => {
                onExport3DSnapshot(transparent3D);
                onClose();
              }}
            >
              <Image size={13} /> Export PNG
            </button>
          </div>

          <div className="export-option-card">
            <div className="export-option-info">
              <h4>2D Print / UV Texture (PNG)</h4>
              <p>Full flat sewing-pattern UV texture map ready for production.</p>
              <div className="segmented" style={{ marginTop: 6 }}>
                {([1024, 2048, 4096] as const).map((r) => (
                  <button
                    key={r}
                    className={`segmented-btn ${pngRes === r ? 'active' : ''}`}
                    style={{ height: 20, fontSize: 10 }}
                    onClick={() => setPngRes(r)}
                  >
                    {r}px
                  </button>
                ))}
              </div>
            </div>
            <button
              className="btn"
              onClick={() => {
                onExportTexturePng(pngRes);
                onClose();
              }}
            >
              <Image size={13} /> Texture
            </button>
          </div>

          <div className="export-option-card">
            <div className="export-option-info">
              <h4>Composite Vector (SVG)</h4>
              <p>Preserves Bézier paths, shapes, text, and inline SVG emblems cleanly.</p>
            </div>
            <button
              className="btn"
              onClick={() => {
                onExportSvg();
                onClose();
              }}
            >
              <FileCode2 size={13} /> Export SVG
            </button>
          </div>

          <div className="export-option-card">
            <div className="export-option-info">
              <h4>3D Model (GLB Binary)</h4>
              <p>Includes garment mesh + live PBR material texture for Blender / web.</p>
            </div>
            <button
              className="btn"
              onClick={() => {
                onExportGLB();
                onClose();
              }}
            >
              <Box size={13} /> Export GLB
            </button>
          </div>

          <div className="export-option-card">
            <div className="export-option-info">
              <h4>Project Source (.loom.json)</h4>
              <p>Saves every layer, mask, vector path, SVG, and paint buffer locally.</p>
            </div>
            <button
              className="btn"
              onClick={() => {
                onSaveProjectJson();
                onClose();
              }}
            >
              <FileJson size={13} /> Save Project
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
