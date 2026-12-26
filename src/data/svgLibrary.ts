import { createDefaultFill, createDefaultStroke, createId, SURFACE_FINISH_PRESETS } from '../types/studio';
import type { PathLayer } from '../types/studio';
import { parseSvgPathD, shapeToBezierNodes } from '../editor/bezier';

export interface SvgLibraryItem {
  id: string;
  name: string;
  category: 'Crests' | 'Stripes' | 'Graphics' | 'Icons';
  markup: string;
}

export const SVG_LIBRARY: SvgLibraryItem[] = [
  {
    id: 'shield-classic',
    name: 'Classic Club Shield',
    category: 'Crests',
    markup: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 220">
  <path d="M100 12 L182 38 L174 128 C168 172 138 198 100 212 C62 198 32 172 26 128 L18 38 Z" fill="#102542" stroke="#d4af37" stroke-width="8"/>
  <path d="M100 28 L166 49 L159 124 C154 160 130 181 100 194 C70 181 46 160 41 124 L34 49 Z" fill="#1d3557"/>
  <path d="M36 96 L164 96 L159 124 L41 124 Z" fill="#e63946"/>
  <path d="M100 42 L109 64 L132 65 L114 79 L120 101 L100 88 L80 101 L86 79 L68 65 L91 64 Z" fill="#f4d35e"/>
  <path d="M72 138 L128 138 L100 174 Z" fill="#f1faee"/>
</svg>`,
  },
  {
    id: 'crest-hex',
    name: 'Apex Hex Emblem',
    category: 'Crests',
    markup: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200">
  <polygon points="100,10 180,55 180,145 100,190 20,145 20,55" fill="#0f172a" stroke="#e2e8f0" stroke-width="8"/>
  <polygon points="100,26 165,62 165,138 100,174 35,138 35,62" fill="#0ea5e9"/>
  <path d="M58 136 L100 50 L142 136 L124 136 L100 84 L76 136 Z" fill="#ffffff"/>
  <rect x="82" y="114" width="36" height="14" fill="#0f172a"/>
</svg>`,
  },
  {
    id: 'crest-diamond',
    name: 'Diamond FC Badge',
    category: 'Crests',
    markup: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200">
  <polygon points="100,10 190,100 100,190 10,100" fill="#18181b" stroke="#f59e0b" stroke-width="9"/>
  <polygon points="100,32 168,100 100,168 32,100" fill="#c8102e"/>
  <path d="M62 100 L100 62 L138 100 L100 138 Z" fill="none" stroke="#f59e0b" stroke-width="6"/>
  <circle cx="100" cy="100" r="16" fill="#ffffff"/>
</svg>`,
  },
  {
    id: 'laurel-crown',
    name: 'Victory Laurel & Star',
    category: 'Crests',
    markup: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 220 180">
  <path d="M110 28 L120 55 L149 55 L125 72 L134 99 L110 82 L86 99 L95 72 L71 55 L100 55 Z" fill="#d4af37"/>
  <path d="M58 148 C34 130 28 96 42 62 C52 74 52 94 46 112 C58 118 68 130 74 146 Z" fill="#d4af37"/>
  <path d="M162 148 C186 130 192 96 178 62 C168 74 168 94 174 112 C162 118 152 130 146 146 Z" fill="#d4af37"/>
  <path d="M78 158 C94 166 126 166 142 158" fill="none" stroke="#d4af37" stroke-width="9" stroke-linecap="round"/>
</svg>`,
  },
  {
    id: 'wings-brand',
    name: 'Aero Wing Mark',
    category: 'Icons',
    markup: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 260 120">
  <path d="M18 32 L118 60 L102 74 L30 56 Z" fill="#ffffff"/>
  <path d="M36 62 L116 78 L104 90 L48 80 Z" fill="#ffffff"/>
  <path d="M242 32 L142 60 L158 74 L230 56 Z" fill="#ffffff"/>
  <path d="M224 62 L144 78 L156 90 L212 80 Z" fill="#ffffff"/>
  <polygon points="130,24 152,62 130,96 108,62" fill="#e6953b"/>
</svg>`,
  },
  {
    id: 'lightning-bolt',
    name: 'Kinetic Volt',
    category: 'Icons',
    markup: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 180 220">
  <polygon points="108,12 30,126 88,126 70,208 150,92 92,92" fill="#facc15" stroke="#18181b" stroke-width="6" stroke-linejoin="round"/>
</svg>`,
  },
  {
    id: 'crown-minimal',
    name: 'Royals Crown',
    category: 'Icons',
    markup: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 220 140">
  <path d="M22 106 L38 36 L80 74 L110 22 L140 74 L182 36 L198 106 Z" fill="#d4af37" stroke="#111827" stroke-width="4" stroke-linejoin="round"/>
  <rect x="26" y="112" width="168" height="16" rx="4" fill="#d4af37"/>
</svg>`,
  },
  {
    id: 'star-burst',
    name: 'Champion Five-Star',
    category: 'Icons',
    markup: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200">
  <path d="M100 14 L123 70 L184 74 L137 113 L152 172 L100 140 L48 172 L63 113 L16 74 L77 70 Z" fill="#d4af37"/>
</svg>`,
  },
  {
    id: 'diagonal-sash',
    name: 'Club Diagonal Sash',
    category: 'Stripes',
    markup: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 480">
  <polygon points="0,42 74,0 400,428 400,480 330,480 0,94" fill="#e63946"/>
  <polygon points="0,98 318,480 296,480 0,122" fill="#f1faee"/>
  <polygon points="94,0 116,0 400,368 400,394" fill="#f1faee"/>
</svg>`,
  },
  {
    id: 'double-chevron',
    name: 'Racing Double Chevron',
    category: 'Stripes',
    markup: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 420 200">
  <polygon points="0,10 210,118 420,10 420,58 210,166 0,58" fill="#e63946"/>
  <polygon points="0,78 210,186 420,78 420,100 210,200 0,100" fill="#f1faee"/>
</svg>`,
  },
  {
    id: 'vertical-pinstripes',
    name: 'Pinstripe Pack',
    category: 'Stripes',
    markup: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400">
  <rect x="20" y="0" width="8" height="400" fill="#ffffff"/>
  <rect x="68" y="0" width="8" height="400" fill="#ffffff"/>
  <rect x="116" y="0" width="8" height="400" fill="#ffffff"/>
  <rect x="164" y="0" width="8" height="400" fill="#ffffff"/>
  <rect x="212" y="0" width="8" height="400" fill="#ffffff"/>
  <rect x="260" y="0" width="8" height="400" fill="#ffffff"/>
  <rect x="308" y="0" width="8" height="400" fill="#ffffff"/>
  <rect x="356" y="0" width="8" height="400" fill="#ffffff"/>
</svg>`,
  },
  {
    id: 'geometric-shard',
    name: 'Shard Texture Overlay',
    category: 'Graphics',
    markup: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400">
  <polygon points="0,0 190,0 90,180 0,120" fill="#ffffff" fill-opacity="0.22"/>
  <polygon points="210,0 400,0 320,210 140,140" fill="#ffffff" fill-opacity="0.14"/>
  <polygon points="0,190 150,240 60,400 0,400" fill="#ffffff" fill-opacity="0.18"/>
  <polygon points="180,210 400,150 400,320 260,400" fill="#ffffff" fill-opacity="0.1"/>
  <polygon points="90,400 220,250 320,400" fill="#ffffff" fill-opacity="0.2"/>
</svg>`,
  },
  {
    id: 'mountain-globe',
    name: 'Minimal Summit Globe',
    category: 'Graphics',
    markup: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 220 220">
  <circle cx="110" cy="110" r="90" fill="none" stroke="#ffffff" stroke-width="10"/>
  <path d="M36 146 L86 78 L120 124 L148 90 L186 146 Z" fill="#ffffff"/>
  <line x1="20" y1="110" x2="200" y2="110" stroke="#ffffff" stroke-width="4" stroke-dasharray="8 8"/>
</svg>`,
  },
  {
    id: 'striker-wordmark',
    name: 'Sponsor Mark (APEX)',
    category: 'Graphics',
    markup: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 420 110">
  <polygon points="18,86 44,24 62,24 88,86 68,86 53,48 38,86" fill="#ffffff"/>
  <path d="M108 24 H158 C176 24 186 33 186 48 C186 63 176 72 158 72 H126 V86 H108 Z M126 39 V57 H154 C162 57 167 53 167 48 C167 43 162 39 154 39 Z" fill="#ffffff"/>
  <path d="M206 24 H276 V40 H225 V48 H266 V62 H225 V70 H276 V86 H206 Z" fill="#ffffff"/>
  <path d="M298 24 H322 L344 50 L366 24 H390 L358 55 L392 86 H368 L344 60 L320 86 H296 L330 55 Z" fill="#ffffff"/>
</svg>`,
  },
  {
    id: 'akatsuki-cloud',
    name: 'Crimson Cloud Motif',
    category: 'Graphics',
    markup: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 260 150">
  <path d="M44 106 C20 106 14 74 36 62 C38 38 68 24 94 36 C112 14 156 14 176 38 C200 32 224 44 226 66 C248 76 242 108 214 108 C188 124 150 124 128 112 C104 124 68 122 44 106 Z" fill="#c8102e" stroke="#f8fafc" stroke-width="8" stroke-linejoin="round"/>
  <path d="M76 74 C76 58 96 54 104 68 C110 78 98 88 88 82" fill="none" stroke="#f8fafc" stroke-width="5" stroke-linecap="round"/>
  <path d="M184 68 C180 54 158 56 156 72 C154 84 168 90 176 80" fill="none" stroke="#f8fafc" stroke-width="5" stroke-linecap="round"/>
  <path d="M114 96 C126 102 144 102 156 94" fill="none" stroke="#f8fafc" stroke-width="5" stroke-linecap="round"/>
</svg>`,
  },
  {
    id: 'f4-emblem',
    name: 'Heroic Four Badge',
    category: 'Crests',
    markup: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200">
  <circle cx="100" cy="100" r="88" fill="#0c192c" stroke="#f8fafc" stroke-width="10"/>
  <circle cx="100" cy="100" r="72" fill="#f8fafc"/>
  <path d="M108 38 L134 38 L134 106 L150 106 L150 128 L134 128 L134 162 L106 162 L106 128 L50 128 L50 108 L108 38 Z M106 72 L76 106 L106 106 Z" fill="#0f5bb5"/>
</svg>`,
  },
  {
    id: 'mha-hero-chevron',
    name: 'Academy Hero Chevron',
    category: 'Stripes',
    markup: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 420 260">
  <polygon points="0,30 140,126 210,126 280,126 420,30 420,86 280,182 140,182 0,86" fill="#dc2626"/>
  <polygon points="0,0 140,96 280,96 420,0 420,26 280,122 140,122 0,26" fill="#f8fafc"/>
  <polygon points="154,182 266,182 246,248 174,248" fill="#f8fafc"/>
</svg>`,
  },
  {
    id: 'doom-clasp-armor',
    name: 'Monarch Cloak Clasps',
    category: 'Crests',
    markup: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 360 120">
  <rect x="82" y="54" width="196" height="12" rx="4" fill="#d4af37" stroke="#2f2a1d" stroke-width="3"/>
  <circle cx="62" cy="60" r="38" fill="#c9a227" stroke="#1e293b" stroke-width="6"/>
  <circle cx="62" cy="60" r="22" fill="#e2e8f0" stroke="#785e10" stroke-width="4"/>
  <circle cx="298" cy="60" r="38" fill="#c9a227" stroke="#1e293b" stroke-width="6"/>
  <circle cx="298" cy="60" r="22" fill="#e2e8f0" stroke="#785e10" stroke-width="4"/>
</svg>`,
  },
  {
    id: 'princess-filigree',
    name: 'Royal Bodice Filigree',
    category: 'Graphics',
    markup: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 220">
  <path d="M150 18 C132 54 118 76 150 112 C182 76 168 54 150 18 Z" fill="#f4d35e"/>
  <path d="M150 118 C118 98 76 74 42 42 C52 88 86 126 150 144 C214 126 248 88 258 42 C224 74 182 98 150 118 Z" fill="none" stroke="#f4d35e" stroke-width="8" stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M150 152 C110 156 80 176 58 202" fill="none" stroke="#fde68a" stroke-width="6" stroke-linecap="round"/>
  <path d="M150 152 C190 156 220 176 242 202" fill="none" stroke="#fde68a" stroke-width="6" stroke-linecap="round"/>
  <circle cx="150" cy="70" r="10" fill="#ffffff"/>
</svg>`,
  },
  {
    id: 'gamis-embroidery',
    name: 'Modest Gold Trim',
    category: 'Graphics',
    markup: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 180 420">
  <rect x="76" y="0" width="28" height="420" fill="#064e3b" fill-opacity="0.35"/>
  <line x1="66" y1="0" x2="66" y2="420" stroke="#d4af37" stroke-width="6"/>
  <line x1="114" y1="0" x2="114" y2="420" stroke="#d4af37" stroke-width="6"/>
  <polygon points="90,26 106,56 90,86 74,56" fill="none" stroke="#f4d35e" stroke-width="5"/>
  <polygon points="90,116 106,146 90,176 74,146" fill="none" stroke="#f4d35e" stroke-width="5"/>
  <polygon points="90,206 106,236 90,266 74,236" fill="none" stroke="#f4d35e" stroke-width="5"/>
  <polygon points="90,296 106,326 90,356 74,326" fill="none" stroke="#f4d35e" stroke-width="5"/>
</svg>`,
  },
  {
    id: 'shino-tactical',
    name: 'Tactical Panel Seams',
    category: 'Graphics',
    markup: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 360 360">
  <polygon points="180,22 216,44 216,86 180,108 144,86 144,44" fill="none" stroke="#475569" stroke-width="6"/>
  <polygon points="180,126 216,148 216,190 180,212 144,190 144,148" fill="none" stroke="#475569" stroke-width="6"/>
  <line x1="36" y1="168" x2="132" y2="168" stroke="#64748b" stroke-width="5" stroke-dasharray="12 8"/>
  <line x1="228" y1="168" x2="324" y2="168" stroke="#64748b" stroke-width="5" stroke-dasharray="12 8"/>
  <rect x="64" y="244" width="76" height="58" rx="6" fill="#2c3e35" fill-opacity="0.45" stroke="#64748b" stroke-width="5"/>
  <rect x="220" y="244" width="76" height="58" rx="6" fill="#2c3e35" fill-opacity="0.45" stroke="#64748b" stroke-width="5"/>
</svg>`,
  },
];

/** Converts SVG XML primitives (<path>, <polygon>, <polyline>, <rect>, <circle>, <ellipse>, <line>) into editable PathLayers. */
export function parseSvgToPathLayers(
  markup: string,
  targetX: number,
  targetY: number,
  targetWidth: number,
  targetHeight: number,
  baseName = 'SVG Path'
): PathLayer[] {
  const parser = new DOMParser();
  const doc = parser.parseFromString(markup, 'image/svg+xml');
  const svg = doc.querySelector('svg');
  if (!svg) return [];

  const viewBox = svg.getAttribute('viewBox')?.trim().split(/[\s,]+/).map(Number);
  const vbX = viewBox && viewBox.length === 4 ? viewBox[0] : 0;
  const vbY = viewBox && viewBox.length === 4 ? viewBox[1] : 0;
  const vbW = viewBox && viewBox.length === 4 ? viewBox[2] : Number(svg.getAttribute('width')) || 200;
  const vbH = viewBox && viewBox.length === 4 ? viewBox[3] : Number(svg.getAttribute('height')) || 200;

  const scaleX = targetWidth / vbW;
  const scaleY = targetHeight / vbH;
  const offsetX = targetX - targetWidth / 2 - vbX * scaleX;
  const offsetY = targetY - targetHeight / 2 - vbY * scaleY;

  const elements = Array.from(svg.querySelectorAll('path, polygon, polyline, rect, circle, ellipse, line'));
  const layers: PathLayer[] = [];

  const getAttr = (el: Element, key: string, fallback = '') => el.getAttribute(key) ?? fallback;

  elements.forEach((el, idx) => {
    const tag = el.tagName.toLowerCase();
    const fillRaw = getAttr(el, 'fill', '#ffffff');
    const strokeRaw = getAttr(el, 'stroke', 'none');
    const strokeW = parseFloat(getAttr(el, 'stroke-width', '0')) * ((scaleX + scaleY) * 0.5);
    const fillOpacity = parseFloat(getAttr(el, 'fill-opacity', '1'));
    const opacity = Math.max(0.05, Math.min(1, parseFloat(getAttr(el, 'opacity', '1')) * fillOpacity));

    let nodes: PathLayer['nodes'] = [];
    let closed = true;

    if (tag === 'path') {
      const d = getAttr(el, 'd');
      const parsed = parseSvgPathD(d, scaleX, scaleY, offsetX, offsetY);
      nodes = parsed.nodes;
      closed = parsed.closed;
    } else if (tag === 'polygon' || tag === 'polyline') {
      const pts = (getAttr(el, 'points').match(/[-+]?(?:\d+\.?\d*|\.\d+)/g) || []).map(Number);
      for (let i = 0; i + 1 < pts.length; i += 2) {
        const px = offsetX + pts[i] * scaleX;
        const py = offsetY + pts[i + 1] * scaleY;
        nodes.push({ id: createId('n'), x: px, y: py, inX: px, inY: py, outX: px, outY: py, type: 'corner' });
      }
      closed = tag === 'polygon';
    } else if (tag === 'rect') {
      const rx = parseFloat(getAttr(el, 'x', '0'));
      const ry = parseFloat(getAttr(el, 'y', '0'));
      const rw = parseFloat(getAttr(el, 'width', '0'));
      const rh = parseFloat(getAttr(el, 'height', '0'));
      const corner = parseFloat(getAttr(el, 'rx', '0')) * scaleX;
      const converted = shapeToBezierNodes({
        id: '',
        name: '',
        type: 'shape',
        visible: true,
        locked: false,
        opacity: 1,
        blendMode: 'normal',
        clipToBelow: false,
        finish: { ...SURFACE_FINISH_PRESETS.fabric },
        mask: null,
        shape: 'rect',
        fill: createDefaultFill(),
        stroke: createDefaultStroke(),
        cornerRadius: corner,
        sides: 4,
        innerRadiusRatio: 0.5,
        chevronDepth: 0.3,
        transform: {
          x: offsetX + (rx + rw / 2) * scaleX,
          y: offsetY + (ry + rh / 2) * scaleY,
          width: rw * scaleX,
          height: rh * scaleY,
          rotation: 0,
        },
      });
      nodes = converted.nodes;
      closed = true;
    } else if (tag === 'circle' || tag === 'ellipse') {
      const cx = parseFloat(getAttr(el, 'cx', '0'));
      const cy = parseFloat(getAttr(el, 'cy', '0'));
      const rx = parseFloat(getAttr(el, tag === 'circle' ? 'r' : 'rx', '10'));
      const ry = parseFloat(getAttr(el, tag === 'circle' ? 'r' : 'ry', '10'));
      const converted = shapeToBezierNodes({
        id: '',
        name: '',
        type: 'shape',
        visible: true,
        locked: false,
        opacity: 1,
        blendMode: 'normal',
        clipToBelow: false,
        finish: { ...SURFACE_FINISH_PRESETS.fabric },
        mask: null,
        shape: 'ellipse',
        fill: createDefaultFill(),
        stroke: createDefaultStroke(),
        cornerRadius: 0,
        sides: 4,
        innerRadiusRatio: 0.5,
        chevronDepth: 0.3,
        transform: {
          x: offsetX + cx * scaleX,
          y: offsetY + cy * scaleY,
          width: rx * 2 * scaleX,
          height: ry * 2 * scaleY,
          rotation: 0,
        },
      });
      nodes = converted.nodes;
      closed = true;
    } else if (tag === 'line') {
      const x1 = offsetX + parseFloat(getAttr(el, 'x1', '0')) * scaleX;
      const y1 = offsetY + parseFloat(getAttr(el, 'y1', '0')) * scaleY;
      const x2 = offsetX + parseFloat(getAttr(el, 'x2', '0')) * scaleX;
      const y2 = offsetY + parseFloat(getAttr(el, 'y2', '0')) * scaleY;
      nodes = [
        { id: createId('n'), x: x1, y: y1, inX: x1, inY: y1, outX: x1, outY: y1, type: 'corner' },
        { id: createId('n'), x: x2, y: y2, inX: x2, inY: y2, outX: x2, outY: y2, type: 'corner' },
      ];
      closed = false;
    }

    if (nodes.length < 2) return;

    const fill = createDefaultFill(fillRaw === 'none' ? '#ffffff' : fillRaw);
    fill.type = fillRaw === 'none' ? 'none' : 'solid';
    const stroke = createDefaultStroke(strokeRaw !== 'none' && strokeW > 0, strokeRaw === 'none' ? '#ffffff' : strokeRaw, Math.max(1, strokeW));

    layers.push({
      id: createId('path'),
      name: `${baseName} ${idx + 1}`,
      type: 'path',
      visible: true,
      locked: false,
      opacity,
      blendMode: 'normal',
      clipToBelow: false,
      finish: { ...SURFACE_FINISH_PRESETS['screen-print'] },
      mask: null,
      nodes,
      closed,
      fill,
      stroke,
    });
  });

  return layers;
}
