(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.CalenderIcon = factory();
})(globalThis, function () {
  'use strict';

  const SIZE = 256;
  let lastPalette = '';
  let updateTimer;

  function mix(first, second, amount) {
    const channels = [1, 3, 5].map(index => {
      const a = parseInt(first.slice(index, index + 2), 16);
      const b = parseInt(second.slice(index, index + 2), 16);
      return Math.round(a + (b - a) * amount).toString(16).padStart(2, '0');
    });
    return `#${channels.join('')}`;
  }

  // 用独立色层绘制日出日历，避免对整张图片染色时连纸面和太阳一起变色。
  function draw(context, palette, size = SIZE) {
    context.save();
    context.clearRect(0, 0, size, size);
    context.scale(size / SIZE, size / SIZE);
    const rounded = (x, y, width, height, radius, fill) => {
      context.beginPath();
      context.roundRect(x, y, width, height, radius);
      context.fillStyle = fill;
      context.fill();
    };
    const gradient = (top, bottom, y1 = 16, y2 = 242) => {
      const fill = context.createLinearGradient(0, y1, 0, y2);
      fill.addColorStop(0, top);
      fill.addColorStop(1, bottom);
      return fill;
    };
    rounded(14, 16, 228, 226, 42, gradient(mix(palette.tile, '#ffffff', 0.12), palette.tile));
    context.clip();

    context.shadowColor = 'rgba(0, 0, 0, 0.18)';
    context.shadowBlur = 9;
    context.shadowOffsetY = 5;
    rounded(43, 62, 170, 152, 31, gradient(mix(palette.paper, '#ffffff', 0.04), palette.paper, 62, 214));
    context.shadowColor = 'transparent';
    context.shadowBlur = 0;
    context.shadowOffsetY = 0;

    context.beginPath();
    context.arc(128, 141, 49, Math.PI, 0);
    context.closePath();
    context.fillStyle = gradient(mix(palette.sun, '#ffffff', 0.08), palette.sun, 92, 141);
    context.fill();
    rounded(57, 141, 142, 12, 6, palette.mark);
    rounded(60, 166, 63, 30, 8, palette.mark);
    rounded(133, 166, 63, 30, 8, palette.mark);
    for (const x of [80, 156]) {
      rounded(x, 41, 20, 43, 10, gradient(mix(palette.binding, '#ffffff', 0.08), palette.binding, 41, 84));
    }
    context.restore();
  }

  function update(palette) {
    const key = JSON.stringify(palette);
    if (key === lastPalette) return;
    lastPalette = key;
    clearTimeout(updateTimer);
    // 取色器连续输入时合并更新，避免频繁向 Windows 提交原生图标。
    updateTimer = setTimeout(() => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = SIZE;
      draw(canvas.getContext('2d'), palette);
      const png = canvas.toDataURL('image/png');
      const icon = document.getElementById('app-icon');
      if (icon) icon.src = png;
      if (window.calender && typeof window.calender.setIcon === 'function') {
        window.calender.setIcon(png);
      }
    }, 60);
  }

  return { SIZE, draw, update };
});
