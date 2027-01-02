import { useState } from 'react';
import { Box, FileCode2, FileJson, FileText, Image, Ruler, X } from 'lucide-react';

interface ExportModalProps {
  projectName: string;
  onClose: () => void;
  onExportTexturePng: (res: 1024 | 2048 | 4096) => void;
  onExportSvg: () => void;
  onExport3DSnapshot: (transparent: boolean) => void;
  onExportGLB: () => void;
  onExportOBJ: () => void;
  onExportDXF: () => void;
  onExportPDF: (format: 'sheet' | 'a4' | 'letter') => void;
  onSaveProjectJson: () => void;
}

export function ExportModal({
  projectName,
  onClose,
  onExportTexturePng,
  onExportSvg,
  onExport3DSnapshot,
  onExportGLB,
  onExportOBJ,
  onExportDXF,
  onExportPDF,
  onSaveProjectJson,
}: ExportModalProps) {
  const [pngRes, setPngRes] = useState<1024 | 2048 | 4096>(2048);
  const [transparent3D, setTransparent3D] = useState(false);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card compact" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 520 }}>
        <div className="modal-header">
          <h2 className="modal-title">Export — {projectName}</h2>
          <button className="ld-ib sm" onClick={onClose} aria-label="Close">
            <X size={15} />
          </button>
        </div>

        <div className="modal-body" style={{ maxHeight: '76vh', overflowY: 'auto' }}>
          <div className="ld-pop-label" style={{ marginBottom: 4 }}>Sewing Pattern (CAD / Print)</div>

          <div className="export-option-card">
            <div className="export-option-info">
              <h4>DXF (AAMA)</h4>
              <p>Cutting boundaries, grainlines, internal lines &amp; labels in mm.</p>
            </div>
            <button id="btn-export-dxf" className="ld-btn" onClick={() => { onExportDXF(); onClose(); }}>
              <Ruler size={13} /> DXF
            </button>
          </div>

          <div className="export-option-card">
            <div className="export-option-info">
              <h4>PDF (True Size)</h4>
              <p>Plotter single sheet or tiled A4 / Letter pages with join marks.</p>
              <div style={{ display: 'flex', gap: 6, marginTop: 7 }}>
                <button className="ld-btn sm" onClick={() => { onExportPDF('sheet'); onClose(); }}>One sheet</button>
                <button className="ld-btn sm" onClick={() => { onExportPDF('a4'); onClose(); }}>A4 tiled</button>
                <button className="ld-btn sm" onClick={() => { onExportPDF('letter'); onClose(); }}>Letter tiled</button>
              </div>
            </div>
            <FileText size={16} className="ld-muted" />
          </div>

          <div className="ld-pop-label" style={{ marginTop: 8, marginBottom: 4 }}>3D Garment &amp; Mockup</div>

          <div className="export-option-card">
            <div className="export-option-info">
              <h4>3D Mockup Render (PNG)</h4>
              <p>Still image capture from the current 3D studio angle.</p>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, marginTop: 5, fontSize: 11, color: 'var(--ld-muted)', cursor: 'pointer' }}>
                <input type="checkbox" checked={transparent3D} onChange={(e) => setTransparent3D(e.target.checked)} />
                Transparent background
              </label>
            </div>
            <button className="ld-btn ld-btn-primary" onClick={() => { onExport3DSnapshot(transparent3D); onClose(); }}>
              <Image size={13} /> PNG
            </button>
          </div>

          <div className="export-option-card">
            <div className="export-option-info">
              <h4>3D Models (glTF / OBJ)</h4>
              <p>Export live garment mesh in metres for Blender, CLO, or web.</p>
            </div>
            <div style={{ display: 'flex', gap: 6 }}>
              <button className="ld-btn" onClick={() => { onExportGLB(); onClose(); }}>
                <Box size={13} /> GLB
              </button>
              <button className="ld-btn" onClick={() => { onExportOBJ(); onClose(); }}>
                OBJ
              </button>
            </div>
          </div>

          <div className="ld-pop-label" style={{ marginTop: 8, marginBottom: 4 }}>2D Artwork &amp; Project</div>

          <div className="export-option-card">
            <div className="export-option-info">
              <h4>2D Print / UV Texture (PNG)</h4>
              <p>Full flat print texture map synced with your layer stack.</p>
              <div className="ld-segments" style={{ marginTop: 6 }}>
                {([1024, 2048, 4096] as const).map((r) => (
                  <button key={r} className={pngRes === r ? 'on' : ''} onClick={() => setPngRes(r)}>
                    {r}px
                  </button>
                ))}
              </div>
            </div>
            <button className="ld-btn" onClick={() => { onExportTexturePng(pngRes); onClose(); }}>
              <Image size={13} /> Texture
            </button>
          </div>

          <div className="export-option-card">
            <div className="export-option-info">
              <h4>Composite Vector (SVG) &amp; Source</h4>
              <p>Vector artwork layers or full editable .loom.json project.</p>
            </div>
            <div style={{ display: 'flex', gap: 6 }}>
              <button className="ld-btn" onClick={() => { onExportSvg(); onClose(); }}>
                <FileCode2 size={13} /> SVG
              </button>
              <button className="ld-btn" onClick={() => { onSaveProjectJson(); onClose(); }}>
                <FileJson size={13} /> JSON
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
