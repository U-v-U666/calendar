const { test } = require('node:test');
const assert = require('node:assert/strict');
const theme = require('../app/theme.js');

const hexToRgb = hex => [1, 3, 5].map(index => parseInt(hex.slice(index, index + 2), 16));
const isHex = value => /^#[0-9a-f]{6}$/.test(value);

function luminance(hex) {
  const channels = hexToRgb(hex).map(value => {
    const channel = value / 255;
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

function contrast(first, second) {
  const a = luminance(first), b = luminance(second);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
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
  return `#${rgb.map(value => Math.round((value + m) * 255).toString(16).padStart(2, '0')).join('')}`;
}

test('default mint theme keeps the stylesheet variables untouched', () => {
  assert.equal(theme.normalize('#A8D5BA'), '#a8d5ba');
  assert.equal(theme.normalize(' a8d5ba '), '#a8d5ba');
  assert.equal(theme.derive('#a8d5ba'), null);
  assert.equal(theme.derive('#A8D5BA'), null);
});

test('invalid theme values are rejected', () => {
  for (const value of ['', 'red', '#fff', '#12345', '#1234567', '#gggggg', 'rgb(0,0,0)', null, undefined, 42]) {
    assert.equal(theme.normalize(value), null);
    assert.equal(theme.derive(value), null);
    assert.equal(theme.derive(value, 'dark'), null);
  }
});

test('color modes default to system and resolve predictably', () => {
  assert.equal(theme.DEFAULT_MODE, 'system');
  assert.deepEqual(theme.COLOR_MODES, ['light', 'dark', 'system']);
  assert.equal(theme.normalizeMode('light'), 'light');
  assert.equal(theme.normalizeMode('dark'), 'dark');
  assert.equal(theme.normalizeMode('system'), 'system');
  assert.equal(theme.normalizeMode('auto'), null);
  assert.equal(theme.normalizeMode(null), null);
  assert.equal(theme.resolveMode('light', true), 'light');
  assert.equal(theme.resolveMode('dark', false), 'dark');
  assert.equal(theme.resolveMode('system', true), 'dark');
  assert.equal(theme.resolveMode('system', false), 'light');
  assert.equal(theme.resolveMode('bogus', true), 'dark');
  assert.equal(theme.resolveMode(undefined, false), 'light');
});

test('dark mode derives a full variable set including the default mint theme', () => {
  const overlays = { '--focus-shadow': '30%', '--dialog-shadow': '45%', '--toast-shadow': '35%', '--backdrop': '55%' };
  for (const [name, base] of theme.THEME_PRESETS) {
    const variables = theme.derive(base, 'dark');
    assert.ok(variables, `${name} derives in dark mode`);
    assert.deepEqual(Object.keys(variables), theme.THEME_VARIABLES);
    for (const key of theme.THEME_VARIABLES) {
      if (key in overlays) assert.match(variables[key], new RegExp(`^rgb\\(\\d+ \\d+ \\d+ \\/ ${overlays[key]}\\)$`));
      else assert.ok(isHex(variables[key]), `${name} dark ${key} is a hex color`);
    }
    assert.notEqual(variables['--accent'], base, `${name} dark accent is recalibrated`);
    assert.ok(luminance(variables['--accent-ink']) > luminance(variables['--accent']), `${name} dark ink is lighter`);
    assert.ok(luminance(variables['--primary']) > luminance(variables['--heat']), `${name} dark primary is brighter than heat`);
  }
});

test('presets are unique, valid, and derive the full variable set', () => {
  assert.deepEqual(theme.THEME_PRESETS[0], ['浅绿', theme.DEFAULT_THEME]);
  assert.equal(new Set(theme.THEME_PRESETS.map(([, color]) => color)).size, theme.THEME_PRESETS.length);
  for (const [name, color] of theme.THEME_PRESETS) {
    assert.ok(name && isHex(color), `${name} has a valid hex color`);
    const variables = theme.derive(color);
    if (color === theme.DEFAULT_THEME) { assert.equal(variables, null); continue; }
    assert.deepEqual(Object.keys(variables), theme.THEME_VARIABLES);
    const overlays = { '--focus-shadow': '12%', '--dialog-shadow': '12%', '--toast-shadow': '8%', '--backdrop': '28%' };
    for (const key of theme.THEME_VARIABLES) {
      if (key in overlays) assert.match(variables[key], new RegExp(`^rgb\\(\\d+ \\d+ \\d+ \\/ ${overlays[key]}\\)$`));
      else assert.ok(isHex(variables[key]), `${name} ${key} is a hex color`);
    }
    // 每个预设色都落在派生区间内，界面主浅色与色块所见一致。
    assert.equal(variables['--accent'], color);
  }
});

test('custom colors keep their hue while softening contrast-sensitive layers', () => {
  const blue = theme.derive('#5387c4'), pink = theme.derive('#ce6d8e');
  const [r, g, b] = hexToRgb(blue['--accent']);
  assert.ok(b > r && b > g, 'blue theme produces a blue accent');
  assert.ok(pink['--accent'] !== blue['--accent']);
  const raw = theme.derive('#ff0000');
  assert.notEqual(raw['--accent'], '#ff0000', 'pure red is softened for backgrounds');
  const [red, green] = hexToRgb(raw['--accent']);
  assert.ok(red > green && red > 150, 'accent stays light and red-toned');
  assert.ok(luminance(raw['--accent']) > luminance(raw['--primary']));
});

test('grey input produces a neutral theme', () => {
  for (const mode of ['light', 'dark']) {
    const variables = theme.derive('#808080', mode);
    for (const key of ['--accent', '--accent-hover', '--accent-ink', '--primary', '--today', '--accent-soft', '--rail', '--disabled-bg']) {
      const [r, g, b] = hexToRgb(variables[key]);
      assert.ok(r === g && g === b, `${mode} ${key} is neutral`);
    }
  }
});

test('sunrise icon follows theme hue while keeping its sun gold', () => {
  const hues = new Set();
  for (const [, color] of [...theme.THEME_PRESETS, ['custom', '#4070c0']]) {
    const light = theme.iconPalette(color, 'light');
    const dark = theme.iconPalette(color, 'dark');
    for (const value of [...Object.values(light), ...Object.values(dark)]) assert.ok(isHex(value));
    assert.equal(light.sun, dark.sun, 'the sun keeps its own accent color');
    assert.ok(luminance(light.paper) > luminance(dark.paper), 'paper adapts to dark mode');
    assert.ok(luminance(light.tile) > luminance(dark.tile), 'tile adapts to dark mode');
    assert.ok(contrast(light.binding, light.paper) >= 4.5, 'bindings stay clear on light paper');
    assert.ok(contrast(dark.binding, dark.paper) >= 4.5, 'bindings stay clear on dark paper');
    hues.add(light.tile);
  }
  assert.equal(hues.size, theme.THEME_PRESETS.length + 1);
  const [r, g, b] = hexToRgb(theme.iconPalette('#4070c0').mark);
  assert.ok(b > g && g > r, 'custom blue produces blue date blocks');
  assert.deepEqual(theme.iconPalette('invalid'), theme.iconPalette(theme.DEFAULT_THEME));
  for (const mode of ['light', 'dark']) {
    const grey = theme.iconPalette('#808080', mode);
    for (const key of ['tile', 'binding', 'mark']) {
      const [r, g, b] = hexToRgb(grey[key]);
      assert.equal(r, g);
      assert.equal(g, b);
    }
  }
});

test('derived palettes keep text and controls readable for every hue', () => {
  for (let h = 0; h < 360; h += 10) {
    for (const s of [0, 0.15, 0.35, 0.6, 1]) {
      for (const l of [0, 0.25, 0.5, 0.75, 1]) {
        const base = hslToHex(h, s, l);
        const variables = theme.derive(base);
        if (variables) {
          assert.ok(contrast('#ffffff', variables['--primary']) >= 4.5, `white on primary h=${h} s=${s} l=${l}`);
          assert.ok(contrast('#ffffff', variables['--heat']) >= 4.5, `white on heat h=${h} s=${s} l=${l}`);
          assert.ok(contrast(variables['--accent-ink'], '#ffffff') >= 4.5, `ink on white h=${h} s=${s} l=${l}`);
          assert.ok(contrast(variables['--accent-ink'], variables['--accent-soft']) >= 4.5, `ink on soft h=${h} s=${s} l=${l}`);
          assert.ok(contrast(variables['--accent-ink'], variables['--accent']) >= 4, `ink on accent h=${h} s=${s} l=${l}`);
        }
        const dark = theme.derive(base, 'dark');
        assert.ok(contrast(dark['--accent-ink'], '#1b2123') >= 4.5, `dark ink on surface h=${h} s=${s} l=${l}`);
        assert.ok(contrast(dark['--accent-ink'], dark['--accent-soft']) >= 4.5, `dark ink on soft h=${h} s=${s} l=${l}`);
        assert.ok(contrast(dark['--accent-ink'], dark['--today']) >= 4.5, `dark ink on today h=${h} s=${s} l=${l}`);
        assert.ok(contrast('#0b1418', dark['--primary']) >= 4.5, `dark on-primary h=${h} s=${s} l=${l}`);
        assert.ok(contrast(dark['--accent-ink'], dark['--accent']) >= 3, `dark ink on accent h=${h} s=${s} l=${l}`);
        const heatInk = Math.max(contrast('#ffffff', dark['--heat']), contrast('#000000', dark['--heat']));
        assert.ok(heatInk >= 4.5, `dark heat text contrast h=${h} s=${s} l=${l}`);
      }
    }
  }
});
