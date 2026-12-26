# LoomStudio — 3D Apparel Mockup & 2D Vector Layer Editor

A browser-based 3D jersey & t-shirt mockup studio powered by **React 19**, **TypeScript**, **Vite**, and **Three.js**, paired with a real-time **Substance-style 2D texture, layer, Bézier path, brush, and SVG editor**.

## Features

### 3D Articulated Mannequin & Mockup Stage
- **Garment Silhouettes**: Soccer Jersey, Crewneck Tee, Long-Sleeve Kit, and Athletic Tank with Crew, V-Neck, and Mandarin collar styles.
- **Mannequin & Full Kit**: Toggle between matte off-white mannequin, graphite mannequin, and ghost (invisible) body, plus optional matching athletic shorts and knee-high socks.
- **Poses & Motion**: 8 built-in `mixamorig*`-rigged procedural poses/loops (`Running`, `Sprint`, `Hero Pose`, `Runway Walk`, `Soccer Kick`, `Victory`, `Idle Breath`, `A-Pose Fit`) with play/pause and playback speed control.
- **Mixamo / MotionBricks Import**: Load external `.fbx` or `.glb` animation clips directly onto the mannequin skeleton with automatic bone-name retargeting and unit normalization.
- **PBR Fabrics & Channel Preview**: Procedural tileable weave normal maps (`Birdseye Mesh`, `Combed Cotton`, `Heavy Piqué`, `Satin Sublimation`) and live channel views (`PBR`, `Color`, `Rough`, `Metal`, `Height`, and Clo3D-style `Stretch` heatmap).
- **Direct 3D Painting**: Raycast paint strokes directly onto the garment UV coordinates from the 3D viewport.

### 2D Layer, Path, Brush & SVG Editor
- **Layer Stack**: Drag-and-drop reordering, 16 blend modes, opacity, visibility, lock, clipping masks, non-destructive paintable layer masks (reveal/hide, invert, drop), smart bounding-box-zoomed thumbnails, merge down, and per-layer PBR surface finish (`Fabric`, `Screen Print`, `Glossy Vinyl`, `Metallic Foil`, `Puff Embroidery`).
- **Bézier Path & Vector Editor**: Pen tool (corner & smooth cubic Bézier handles, open/close paths), Node edit tool (anchor/handle dragging, de Casteljau segment splitting, smooth/corner toggle), parametric shapes (`rect`, `ellipse`, `polygon`, `star`, `chevron`, `line`), gradients, and editable typography with **Arc Curve** warping.
- **Paint Brush & Eraser**: Smooth interpolated dab engine with size, hardness, opacity, flow, spacing, scatter, and panel-centered **Symmetry X**.
- **SVG Library & Parser**: 14 built-in original vector assets, drag-and-drop `.svg`/`.png`/`.jpg` import, tint recolor override, live inline SVG markup editor, and `Split Paths` converter.
- **CAD UV Guides**: Synchronized `2048×2048` sewing-pattern UV layout with seam outlines, bleed mask, wireframe grid, and centimeter measurements.

### Exports & Project Persistence
- 3D mockup render PNG (with optional transparent background)
- 2D UV print texture PNG (`1024` / `2048` / `4096`)
- Composite vector `.svg`
- Binary `.glb` 3D model
- Save / open local `.loom.json` project files

## Local Development

```bash
npm install
npm run dev
```

Build for production:

```bash
npm run build
```

## Deploy to Vercel

This repo includes `vercel.json` preconfigured for Vite (`Build Command: npm run build`, `Output Directory: dist`). Import it from [vercel.com/new](https://vercel.com/new) for instant HTTPS deployment and automatic updates on push.
