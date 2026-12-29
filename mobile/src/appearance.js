import theme from '../../app/theme.js';

const SURFACE_VARIABLES = [
  '--canvas', '--surface', '--surface-raised', '--surface-subtle', '--surface-overlay',
  '--line', '--line-strong', '--input-bg',
];
const NEUTRAL_SATURATION = 0.12;

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function hexToRgb(hex) {
  const value = parseInt(hex.slice(1), 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

function rgbToHsl([r, g, b]) {
  const red = r / 255, green = g / 255, blue = b / 255;
  const max = Math.max(red, green, blue), min = Math.min(red, green, blue);
  const l = (max + min) / 2, d = max - min;
  if (!d) return [0, 0, l];
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h;
  if (max === red) h = (green - blue) / d + (green < blue ? 6 : 0);
  else if (max === green) h = (blue - red) / d + 2;
  else h = (red - green) / d + 4;
  return [h * 60, s, l];
}

function hslToHex(h, s, l) {
  h = ((h % 360) + 360) % 360;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  let rgb;
  if (h < 60) rgb = [c, x, 0];
  else if (h < 120) rgb = [x, c, 0];
  else if (h < 180) rgb = [0, c, x];
  else if (h < 240) rgb = [0, x, c];
  else if (h < 300) rgb = [x, 0, c];
  else rgb = [c, 0, x];
  return `#${rgb.map(value => Math.round(clamp((value + m) * 255, 0, 255)).toString(16).padStart(2, '0')).join('')}`;
}

function tint(h, saturation, lightness, neutral, factor, min, max) {
  const s = neutral ? 0 : clamp(saturation * factor, min, max);
  return hslToHex(h, s, lightness);
}

// Derives the background and surface tiers from the selected hue. The shared
// theme module still owns accent/control variables; this adds only the layers
// that theme.derive() historically left to each platform stylesheet.
export function surfaceVariables(color, mode = 'light') {
  const normalized = theme.normalize(color) || theme.DEFAULT_THEME;
  const [h, s] = rgbToHsl(hexToRgb(normalized));
  const neutral = s < NEUTRAL_SATURATION;
  const dark = mode === 'dark';
  if (dark) {
    return {
      '--canvas': tint(h, s, 0.072, neutral, 0.32, 0.06, 0.12),
      '--surface': tint(h, s, 0.115, neutral, 0.28, 0.05, 0.10),
      '--surface-raised': tint(h, s, 0.15, neutral, 0.28, 0.05, 0.10),
      '--surface-subtle': tint(h, s, 0.16, neutral, 0.32, 0.06, 0.13),
      '--surface-overlay': tint(h, s, 0.14, neutral, 0.28, 0.05, 0.10),
      '--line': tint(h, s, 0.255, neutral, 0.32, 0.07, 0.15),
      '--line-strong': tint(h, s, 0.34, neutral, 0.34, 0.08, 0.16),
      '--input-bg': tint(h, s, 0.13, neutral, 0.28, 0.05, 0.10),
    };
  }
  return {
    '--canvas': tint(h, s, 0.965, neutral, 0.55, 0.16, 0.30),
    '--surface': tint(h, s, 0.995, neutral, 0.18, 0.04, 0.10),
    '--surface-raised': tint(h, s, 0.998, neutral, 0.10, 0.02, 0.06),
    '--surface-subtle': tint(h, s, 0.945, neutral, 0.50, 0.14, 0.26),
    '--surface-overlay': tint(h, s, 1, neutral, 0.12, 0.03, 0.08),
    '--line': tint(h, s, 0.875, neutral, 0.48, 0.14, 0.26),
    '--line-strong': tint(h, s, 0.80, neutral, 0.50, 0.15, 0.28),
    '--input-bg': tint(h, s, 0.995, neutral, 0.18, 0.04, 0.10),
  };
}

export function pageMode() {
  return typeof document !== 'undefined' && document.documentElement.dataset.mode === 'dark' ? 'dark' : 'light';
}

export function currentAppearance() {
  const color = theme.read();
  const mode = pageMode();
  return { color, mode, background: surfaceVariables(color, mode)['--canvas'] };
}

export function applySurfaces(color = theme.read(), mode = pageMode()) {
  if (typeof document === 'undefined') return null;
  const root = document.documentElement;
  const variables = surfaceVariables(color, mode);
  for (const [name, value] of Object.entries(variables)) root.style.setProperty(name, value);
  return variables['--canvas'];
}

// Called by the small boot bundle before the first stylesheet paint.
export function boot() {
  if (typeof document === 'undefined') return null;
  const mode = theme.resolveMode(theme.readMode());
  document.documentElement.dataset.mode = mode;
  const color = theme.read();
  theme.apply(color);
  applySurfaces(color, pageMode());
  return { color, mode, background: currentAppearance().background };
}

export { theme, SURFACE_VARIABLES };
