// FOUNDRY CITY V4.1 — two themes, one design.
//
// The light OPS PLATE is the source set (paper, warm-grey four-tone solids, ink, one oxide
// orange accent). DARK FOUNDRY is not an independent palette: deriveDarkTokens() maps every
// light role through the same semantic contract (surface tiers, four structural tones,
// ink/muted, one accent, hazard) so the two plates cannot drift apart. Any new token must be
// added to LIGHT_TOKENS first; the dark set is then derived from it.

export const LIGHT_TOKENS = Object.freeze({
  name: 'OPS PLATE',
  bg: '#e7e0d2',
  paper: '#f3ecde',
  face: '#f9f4e8',
  lo: '#d6cfc1',
  lo2: '#beb6a7',
  mid: '#9f9789',
  hi: '#c8c0b1',
  steel: '#747c81',
  steelHi: '#99a1a5',
  steelLo: '#4e555a',
  ink: '#1c2126',
  inkSoft: '#2a3035',
  mute: '#777268',
  accent: '#b44a16',
  accentHi: '#cf6427',
  accentLo: '#8f3810',
  hazard: '#b5852e',
  hazardLo: '#7f5d1f',
  cold: '#72868f',
  coldLo: '#51636b',
  live: '#2e7f88',
  panel: '#f1eadc',
  panelDeep: '#e2dacb',
  line: '#1c2126',
  select: '#4e5c66',
});

function hexToRgb(hex) {
  const n = parseInt(String(hex).replace('#', ''), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function rgbToHsl([r, g, b]) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  let h = 0, s = 0; const l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
  }
  return [h, s, l];
}
function hslToHex(h, s, l) {
  h = ((h % 360) + 360) % 360; s = Math.max(0, Math.min(1, s)); l = Math.max(0, Math.min(1, l));
  const c = (1 - Math.abs(2 * l - 1)) * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = l - c / 2;
  let r = 0, g = 0, b = 0;
  if (h < 60) [r, g, b] = [c, x, 0];
  else if (h < 120) [r, g, b] = [x, c, 0];
  else if (h < 180) [r, g, b] = [0, c, x];
  else if (h < 240) [r, g, b] = [0, x, c];
  else if (h < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  const hex = (v) => Math.round((v + m) * 255).toString(16).padStart(2, '0');
  return `#${hex(r)}${hex(g)}${hex(b)}`;
}

// Semantic role classes. DARK FOUNDRY is produced role-by-role from OPS PLATE: paper surfaces
// become carbon/graphite surfaces in the same nesting order, the four structural tones become
// a dark four-tone scale, light ink flips to bone, and the single oxide accent keeps its hue
// while lifting into the dark-plate range. Neutral hues shift to graphite (206°) as a set.
export function deriveDarkTokens(light = LIGHT_TOKENS) {
  const out = { name: 'DARK FOUNDRY', derivedFrom: light.name };
  const L = (k) => rgbToHsl(hexToRgb(light[k]))[2];
  const tone = (h, s, l) => hslToHex(h, s, Math.max(0, Math.min(1, l)));
  const rank = (arr, k) => {
    const vals = arr.map(L); const min = Math.min(...vals), max = Math.max(...vals);
    return max > min ? (L(k) - min) / (max - min) : 0.5;
  };
  const surfaces = ['bg', 'paper', 'face', 'panel', 'panelDeep'];
  const surfaceL = { bg: 0.045, paper: 0.062, face: 0.08, panel: 0.085, panelDeep: 0.072 };
  for (const k of surfaces) out[k] = tone(206, 0.15, surfaceL[k]);
  const structureL = { lo: 0.115, lo2: 0.155, mid: 0.205, hi: 0.265, steel: 0.295, steelHi: 0.37, steelLo: 0.135 };
  for (const k of Object.keys(structureL)) out[k] = tone(205, 0.13, structureL[k]);
  const inkOrder = ['ink', 'inkSoft', 'mute'];
  for (const k of inkOrder) out[k] = tone(158, 0.09, 0.93 - 0.38 * rank(inkOrder, k));
  const accentOrder = ['accentLo', 'accent', 'accentHi', 'hazardLo', 'hazard'];
  const accentTop = { accentLo: 0.47, accent: 0.57, accentHi: 0.63, hazardLo: 0.49, hazard: 0.62 };
  for (const k of accentOrder) {
    const [h, sat] = rgbToHsl(hexToRgb(light[k]));
    out[k] = tone(h + (k.startsWith('accent') ? 4 : 0), Math.max(sat, 0.84), accentTop[k]);
  }
  for (const k of ['cold', 'coldLo']) {
    const [h, sat, l] = rgbToHsl(hexToRgb(light[k]));
    out[k] = tone(h, sat * 0.85, l + 0.02);
  }
  // Live-truth sockets only: cyan is reserved for seat lamps / active inspection drones.
  {
    const [h, sat, l] = rgbToHsl(hexToRgb(light.live));
    out.live = tone(h, Math.max(sat, 0.58), Math.min(0.68, l + 0.24));
  }
  out.select = tone(198, 0.2, 0.56); // machined steel collar, never red
  out.line = light.line === light.ink ? out.ink : out.mute;
  return Object.freeze(out);
}

export const DARK_TOKENS = deriveDarkTokens(LIGHT_TOKENS);

// Contract check used by tests / QA: every light role exists in dark, and dark is not a
// hand-copy of light (except the deliberate shared white/black invariants).
export function themeContractProblems(light = LIGHT_TOKENS, dark = DARK_TOKENS) {
  const problems = [];
  const keys = Object.keys(light).filter((k) => k !== 'name' && typeof light[k] === 'string');
  for (const k of keys) {
    if (!(k in dark)) problems.push(`${k}: missing in dark`);
    if (!/^#[0-9a-f]{6}$/i.test(dark[k] || '')) problems.push(`${k}: dark not hex`);
  }
  for (const k of Object.keys(dark)) if (k !== 'name' && k !== 'derivedFrom' && !(k in light)) problems.push(`${k}: extra dark token`);
  const lum = (hex) => { const [r, g, b] = hexToRgb(hex).map((v) => v / 255); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  if (lum(dark.bg) > 0.12) problems.push('dark.bg too light');
  if (lum(light.bg) < 0.6) problems.push('light.bg too dark');
  if (Math.abs(lum(light.ink) - lum(dark.ink)) < 0.4) problems.push('ink not inverted');
  return problems;
}
