(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else {
    root.CalenderTheme = factory();
    root.CalenderTheme.init();
  }
})(globalThis, function () {
  'use strict';

  const STORAGE_KEY = 'calender-theme';
  const MODE_KEY = 'calender-color-mode';
  const DEFAULT_THEME = '#a8d5ba';
  const DEFAULT_MODE = 'system';
  const COLOR_MODES = ['light', 'dark', 'system'];
  const THEME_PRESETS = [
    ['浅绿', '#a8d5ba'],
    ['雾蓝', '#a8c3d6'],
    ['薰衣草紫', '#bfadd7'],
    ['杏橙', '#ddc3ac'],
    ['桃粉', '#dbaebe'],
    ['石墨灰', '#c4cbcf'],
  ];
  const THEME_VARIABLES = [
    '--accent', '--accent-hover', '--accent-ink', '--primary',
    '--today', '--accent-soft', '--rail', '--disabled-bg', '--focus-shadow',
    '--heat', '--dialog-shadow', '--toast-shadow', '--backdrop',
  ];
  const NEUTRAL_SATURATION = 0.12;
  const WINDOW_BACKGROUND = { light: '#fafaf9', dark: '#111516' };

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function normalize(value) {
    if (typeof value !== 'string') return null;
    const match = /^#?([0-9a-f]{6})$/i.exec(value.trim());
    return match ? `#${match[1].toLowerCase()}` : null;
  }

  function normalizeMode(value) {
    return COLOR_MODES.includes(value) ? value : null;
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

  function hslToRgb(h, s, l) {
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
    return rgb.map(value => Math.round((value + m) * 255));
  }

  function toHex(rgb) {
    return `#${rgb.map(value => clamp(value, 0, 255).toString(16).padStart(2, '0')).join('')}`;
  }

  // 由选中的主题色派生整套界面变量；浅色默认浅绿返回 null，表示沿用样式表原值。
  function derive(hex, mode = 'light') {
    const normalized = normalize(hex);
    if (!normalized) return null;
    const dark = mode === 'dark';
    if (!dark && normalized === DEFAULT_THEME) return null;
    const [h, s, l] = rgbToHsl(hexToRgb(normalized));
    const neutral = s < NEUTRAL_SATURATION;
    if (dark) {
      const accentS = neutral ? s : clamp(s, 0.26, 0.42);
      const accentL = clamp(l, 0.30, 0.35);
      const inkS = neutral ? s : clamp(s * 1.1, 0.28, 0.50);
      const softS = neutral ? s : clamp(s * 0.55, 0.16, 0.28);
      const todayS = neutral ? s : clamp(s * 0.5, 0.14, 0.26);
      const railS = neutral ? s : clamp(s * 0.4, 0.10, 0.18);
      const disabledS = neutral ? s : clamp(s * 0.3, 0.08, 0.16);
      const primaryS = neutral ? s : clamp(s * 1.2, 0.34, 0.50);
      const heatS = neutral ? s : clamp(s * 1.2, 0.36, 0.55);
      const inkHue = h + 8;
      const shadow = hslToRgb(inkHue, inkS, 0.50);
      const shade = hslToRgb(h, neutral ? s : clamp(s * 0.35, 0.08, 0.16), 0.06);
      const shadeRgb = `rgb(${shade.join(' ')} /`;
      return {
        '--accent': toHex(hslToRgb(h, accentS, accentL)),
        '--accent-hover': toHex(hslToRgb(h, accentS, accentL + 0.06)),
        '--accent-ink': toHex(hslToRgb(inkHue, inkS, 0.82)),
        '--primary': toHex(hslToRgb(h + 10, primaryS, 0.66)),
        '--today': toHex(hslToRgb(h, todayS, 0.16)),
        '--accent-soft': toHex(hslToRgb(h - 6, softS, 0.205)),
        '--rail': toHex(hslToRgb(h, railS, 0.095)),
        '--disabled-bg': toHex(hslToRgb(h, disabledS, 0.17)),
        '--focus-shadow': `rgb(${shadow.join(' ')} / 30%)`,
        '--heat': toHex(hslToRgb(inkHue, heatS, 0.46)),
        '--dialog-shadow': `${shadeRgb} 45%)`,
        '--toast-shadow': `${shadeRgb} 35%)`,
        '--backdrop': `${shadeRgb} 55%)`,
      };
    }
    const accentS = neutral ? s : clamp(s, 0.28, 0.46);
    const accentL = clamp(l, 0.70, 0.80);
    const inkS = neutral ? s : clamp(s * 1.35, 0.30, 0.55);
    const softS = neutral ? s : clamp(s * 0.8, 0.22, 0.40);
    const todayS = neutral ? s : clamp(s * 0.9, 0.22, 0.45);
    const railS = neutral ? s : clamp(s * 0.55, 0.14, 0.28);
    const disabledS = neutral ? s : clamp(s * 0.5, 0.12, 0.26);
    const inkHue = h + 10;
    const shadow = hslToRgb(inkHue, inkS, 0.275);
    const shadowS = neutral ? s : clamp(s * 0.35, 0.08, 0.16);
    const shade = hslToRgb(h, shadowS, 0.20);
    const shadeRgb = `rgb(${shade.join(' ')} /`;
    return {
      '--accent': toHex(hslToRgb(h, accentS, accentL)),
      '--accent-hover': toHex(hslToRgb(h, accentS, accentL - 0.08)),
      '--accent-ink': toHex(hslToRgb(inkHue, inkS, 0.225)),
      '--primary': toHex(hslToRgb(inkHue, inkS, 0.30)),
      '--today': toHex(hslToRgb(h, todayS, 0.965)),
      '--accent-soft': toHex(hslToRgb(h - 6, softS, 0.925)),
      '--rail': toHex(hslToRgb(h, railS, 0.953)),
      '--disabled-bg': toHex(hslToRgb(h, disabledS, 0.94)),
      '--focus-shadow': `rgb(${shadow.join(' ')} / 12%)`,
      '--heat': toHex(hslToRgb(inkHue, inkS, 0.25)),
      '--dialog-shadow': `${shadeRgb} 12%)`,
      '--toast-shadow': `${shadeRgb} 8%)`,
      '--backdrop': `${shadeRgb} 28%)`,
    };
  }

  function prefersDark() {
    return typeof window !== 'undefined' && typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-color-scheme: dark)').matches;
  }

  function resolveMode(mode = readMode(), systemDark = prefersDark()) {
    const wanted = normalizeMode(mode);
    if (wanted === 'light' || wanted === 'dark') return wanted;
    return systemDark ? 'dark' : 'light';
  }

  function read() {
    try {
      return normalize(localStorage.getItem(STORAGE_KEY)) || DEFAULT_THEME;
    } catch {
      return DEFAULT_THEME;
    }
  }

  function readMode() {
    try {
      return normalizeMode(localStorage.getItem(MODE_KEY)) || DEFAULT_MODE;
    } catch {
      return DEFAULT_MODE;
    }
  }

  function effectiveMode() {
    if (typeof document === 'undefined') return 'light';
    return document.documentElement.dataset.mode === 'dark' ? 'dark' : 'light';
  }

  function applyColor(color) {
    const root = document.documentElement;
    for (const name of THEME_VARIABLES) root.style.removeProperty(name);
    const variables = derive(color, effectiveMode());
    if (!variables) return;
    for (const [name, value] of Object.entries(variables)) root.style.setProperty(name, value);
  }

  function iconPalette(color, mode = 'light') {
    const normalized = normalize(color) || DEFAULT_THEME;
    const dark = mode === 'dark';
    const [h, s] = rgbToHsl(hexToRgb(normalized));
    const neutral = s < NEUTRAL_SATURATION;
    const variables = derive(normalized, mode);
    return {
      tile: variables ? variables['--accent'] : DEFAULT_THEME,
      paper: dark ? toHex(hslToRgb(h, neutral ? s : 0.12, 0.15)) : '#fffaf2',
      binding: variables ? variables['--accent-ink'] : '#215b46',
      mark: toHex(hslToRgb(h, neutral ? s : clamp(s, 0.24, 0.40), dark ? 0.70 : 0.52)),
      sun: '#e9bd61',
    };
  }

  function notifyWindow(mode, color) {
    try {
      if (window.calender && typeof window.calender.setBackground === 'function') {
        window.calender.setBackground(WINDOW_BACKGROUND[mode]);
      }
      if (window.CalenderIcon) window.CalenderIcon.update(iconPalette(color, mode));
    } catch {}
  }

  function announce(color) {
    notifyWindow(effectiveMode(), color);
    if (typeof document !== 'undefined' && typeof CustomEvent === 'function') {
      document.dispatchEvent(new CustomEvent('calender:theme-applied'));
    }
  }

  function refresh() {
    if (typeof document === 'undefined') return;
    const mode = resolveMode(readMode());
    document.documentElement.dataset.mode = mode;
    const color = read();
    applyColor(color);
    announce(color);
  }

  function apply(color) {
    if (typeof document === 'undefined') return;
    const mode = resolveMode(readMode());
    document.documentElement.dataset.mode = mode;
    applyColor(color);
    announce(color);
  }

  function save(color) {
    const normalized = normalize(color);
    if (!normalized) return;
    try { localStorage.setItem(STORAGE_KEY, normalized); } catch {}
    refresh();
  }

  function saveMode(mode) {
    const normalized = normalizeMode(mode);
    if (!normalized) return;
    try { localStorage.setItem(MODE_KEY, normalized); } catch {}
    refresh();
  }

  function init() {
    if (typeof document === 'undefined') return;
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      const query = window.matchMedia('(prefers-color-scheme: dark)');
      const onChange = () => { if (readMode() === 'system') refresh(); };
      if (typeof query.addEventListener === 'function') query.addEventListener('change', onChange);
      else if (typeof query.addListener === 'function') query.addListener(onChange);
    }
    refresh();
  }

  return {
    STORAGE_KEY, MODE_KEY, DEFAULT_THEME, DEFAULT_MODE, COLOR_MODES, THEME_PRESETS, THEME_VARIABLES,
    normalize, normalizeMode, derive, iconPalette, resolveMode, read, readMode, save, saveMode, apply, refresh, init,
  };
});
