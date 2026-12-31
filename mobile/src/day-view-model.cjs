/*
 * Pure state and layout rules for the mobile day view.
 * Node tests import this CommonJS module directly; the mobile bundle pulls in
 * the shared calendar rules through the same path.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('../../app/calendar.js'));
  else root.CalenderDayViewModel = factory(root.CalenderDates);
})(globalThis, function (dates) {
  'use strict';

  const DAY_CALENDAR_LEVEL = Object.freeze({
    WEEK: 0,
    MONTH_COMPACT: 1,
    MONTH_OCCUPANCY: 2,
  });

  const DAY_GESTURE = Object.freeze({
    DIRECTION_THRESHOLD: 10,
    DIRECTION_RATIO: 1.3,
    REVERSAL_SLOP: 3,
    DISTANCE_RATIO: 0.35,
    SWITCH_DISTANCE_MIN: 20,
    SWITCH_DISTANCE_MAX: 80,
    FLING_DISTANCE: 16,
    FLING_VELOCITY: 0.45,
    VELOCITY_WINDOW: 90,
    HORIZONTAL_DISTANCE: 48,
    HORIZONTAL_FLING_DISTANCE: 16,
    HORIZONTAL_FLING_VELOCITY: 0.45,
    SNAP_DURATION_MIN: 140,
    SNAP_DURATION_MAX: 220,
    MAX_OVERSHOOT: 28,
  });

  const DAY_LAYOUT = Object.freeze({
    ROWS: 6,
    COLUMNS: 7,
    MARKER_COLUMNS: 4,
    LIST_PREVIEW_MIN: 128,
    LIST_PREVIEW_DEFAULT: 128,
    UPGRADE_MARGIN: 8,
    ROW_WEEK: 52,
    ROW_COMPACT: 52,
    ROW_4: 64,
    ROW_8: 76,
    FONT_SIZE: 18,
    LUNAR_FONT_SIZE: 11,
    DATE_LUNAR_GAP: 2,
    MARKER_SIZE: 6,
    MARKER_GAP: 4,
    MARKER_GAP_MIN: 2,
    ALL_DAY_SIZE: 5,
    DATE_MARKER_GAP: 6,
    MARKER_BOTTOM: 6,
    CELL_PADDING_Y: 4,
  });

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function lerp(from, to, progress) {
    return from + (to - from) * progress;
  }

  function monthKey(date) {
    return typeof date === 'string' ? date.slice(0, 7) : '';
  }

  function shiftMonthKey(key, offset) {
    if (!/^\d{4}-\d{2}$/.test(typeof key === 'string' ? key : '')) return null;
    const shifted = dates.shiftMonth(`${key}-01`, offset);
    return shifted ? shifted.slice(0, 7) : null;
  }

  function gridMonthForLevel(level, selectedDate, browseMonth) {
    return Number(level) === DAY_CALENDAR_LEVEL.WEEK ? monthKey(selectedDate) : browseMonth;
  }

  const visibleWeeksCache = new Map();

  // The shared monthGrid() remains a 42-cell contract. The day view derives
  // only weeks intersecting the requested month and reuses one row mapping for
  // rendering, density budgets and collapsed-week geometry.
  function visibleMonthWeeks(month) {
    if (!/^\d{4}-\d{2}$/.test(typeof month === 'string' ? month : '')) {
      return { month: '', weeks: [], rowCount: 0, rowIndexByDate: new Map() };
    }
    const cached = visibleWeeksCache.get(month);
    if (cached) return cached;
    const [year, monthNumber] = month.split('-').map(Number);
    if (!year || monthNumber < 1 || monthNumber > 12) {
      return { month: '', weeks: [], rowCount: 0, rowIndexByDate: new Map() };
    }
    const cells = dates.monthGrid(year, monthNumber);
    const weeks = [];
    for (let start = 0; start < cells.length; start += 7) {
      const week = cells.slice(start, start + 7);
      if (week.some(day => day.inMonth)) weeks.push(week);
    }
    const rowIndexByDate = new Map();
    weeks.forEach((week, row) => week.forEach(day => rowIndexByDate.set(day.date, row)));
    const result = { month, weeks, rowCount: weeks.length, rowIndexByDate };
    if (visibleWeeksCache.size >= 36) visibleWeeksCache.delete(visibleWeeksCache.keys().next().value);
    visibleWeeksCache.set(month, result);
    return result;
  }

  // Selected date stays inside the same visible month-grid row that the
  // collapsed viewport exposes; -1 means the date is not part of that grid.
  function rowIndexOfDate(selectedDate, month) {
    if (typeof selectedDate !== 'string') return -1;
    const row = visibleMonthWeeks(month).rowIndexByDate.get(selectedDate);
    return row == null ? -1 : row;
  }

  function collapseAnchor(selectedDate) {
    const month = monthKey(selectedDate);
    return { month, rowIndex: rowIndexOfDate(selectedDate, month), weekStart: dates.startOfWeek(selectedDate) };
  }

  // Clicking a displayed cell (including month-edge filler cells) always
  // anchors the browse month to the selected date's month.
  function selectionForCell(date) {
    return { selectedDate: date, browseMonth: monthKey(date) };
  }

  function todaySelection(today) {
    return { selectedDate: today, browseMonth: monthKey(today) };
  }

  function stepLevel(level, direction) {
    const current = clamp(Math.round(Number(level) || 0), 0, 2);
    const sign = Math.sign(Number(direction) || 0);
    return clamp(current + sign, 0, 2);
  }

  // Handle taps travel 0 → 1 → 2 → 1 → 0 and keep the last direction.
  function toggleLevel(level, lastDirection = 1) {
    const current = clamp(Math.round(Number(level) || 0), 0, 2);
    const direction = Number(lastDirection) < 0 ? -1 : 1;
    if (current === DAY_CALENDAR_LEVEL.WEEK) return { level: DAY_CALENDAR_LEVEL.MONTH_COMPACT, direction: 1 };
    if (current === DAY_CALENDAR_LEVEL.MONTH_OCCUPANCY) return { level: DAY_CALENDAR_LEVEL.MONTH_COMPACT, direction: -1 };
    return {
      level: direction > 0 ? DAY_CALENDAR_LEVEL.MONTH_OCCUPANCY : DAY_CALENDAR_LEVEL.WEEK,
      direction,
    };
  }

  function gestureDirection(dx, dy, {
    threshold = DAY_GESTURE.DIRECTION_THRESHOLD,
    ratio = DAY_GESTURE.DIRECTION_RATIO,
  } = {}) {
    const ax = Math.abs(Number(dx) || 0);
    const ay = Math.abs(Number(dy) || 0);
    if (Math.max(ax, ay) < threshold) return null;
    if (ax >= ay * ratio) return 'horizontal';
    if (ay >= ax * ratio) return 'vertical';
    return null;
  }

  function visualAxisDelta(from, to, rows = 1) {
    if (!from || !to) return 0;
    const viewport = (Number(to.viewportHeight) || 0) - (Number(from.viewportHeight) || 0);
    const row = ((Number(to.rowHeight) || 0) - (Number(from.rowHeight) || 0)) * Math.max(1, Number(rows) || 1);
    const translate = (Number(to.translateY) || 0) - (Number(from.translateY) || 0);
    const agendaGap = (Number(to.agendaGap) || 0) - (Number(from.agendaGap) || 0);
    const candidates = [viewport, row, translate, agendaGap];
    return candidates.reduce((chosen, value) => Math.abs(value) > Math.abs(chosen) ? value : chosen, 0);
  }

  function adjacentGeometryDistance(from, to, rows = 1) {
    return Math.abs(visualAxisDelta(from, to, rows));
  }

  function calendarStops(visuals, rows = 1) {
    const first = adjacentGeometryDistance(visuals[0], visuals[1], rows) || 96;
    const second = adjacentGeometryDistance(visuals[1], visuals[2], rows) || 96;
    return [0, first, first + second];
  }

  // Position belongs to the whole path, so crossing or reversing at the
  // compact month never changes the input origin or discards remaining travel.
  function calendarVisualAtPosition(visuals, position, rows = 1) {
    const stops = calendarStops(visuals, rows);
    const value = Number(position) || 0;
    const bounded = clamp(value, 0, stops[2]);
    const segment = bounded <= stops[1] ? 0 : 1;
    const progress = (bounded - stops[segment]) / (stops[segment + 1] - stops[segment]);
    const from = visuals[segment], to = visuals[segment + 1];
    const markerProgress = progress * progress * (3 - 2 * progress);
    const visual = {
      position: value,
      rowHeight: lerp(from.rowHeight, to.rowHeight, progress),
      viewportHeight: lerp(from.viewportHeight, to.viewportHeight, progress),
      agendaGap: lerp(from.agendaGap || 0, to.agendaGap || 0, progress),
      translateY: lerp(from.translateY || 0, to.translateY || 0, progress),
      scrollTop: lerp(from.scrollTop || 0, to.scrollTop || 0, progress),
      markerOpacity: lerp(from.markerOpacity ?? 0, to.markerOpacity ?? (segment === 1 ? 1 : 0), markerProgress),
      scrollable: Boolean(from.scrollable || to.scrollable),
    };
    const excess = value - bounded;
    if (excess) {
      const limit = DAY_GESTURE.MAX_OVERSHOOT;
      const stretch = limit * (1 - 1 / (1 + Math.abs(excess) / limit));
      visual.viewportHeight = Math.max(20, visual.viewportHeight + Math.sign(excess) * stretch);
    }
    return visual;
  }

  function calendarPositionForVisual(visuals, visual, rows = 1) {
    if (Number.isFinite(visual?.position)) return visual.position;
    const stops = calendarStops(visuals, rows);
    let position = 0, bestError = Infinity;
    for (let segment = 0; segment < 2; segment++) {
      const from = visuals[segment], to = visuals[segment + 1];
      const axes = [['viewportHeight', 1], ['rowHeight', rows], ['translateY', 1], ['agendaGap', 1]];
      let dot = 0, length = 0;
      for (const [key, scale] of axes) {
        const delta = ((to[key] || 0) - (from[key] || 0)) * scale;
        dot += ((visual[key] || 0) - (from[key] || 0)) * scale * delta;
        length += delta * delta;
      }
      let progress = length ? clamp(dot / length, 0, 1) : 0;
      if (!length && segment === 1) {
        // Fully equal geometry can still differ in marker visibility.
        let low = 0, high = 1;
        for (let step = 0; step < 24; step++) {
          const middle = (low + high) / 2;
          if (middle * middle * (3 - 2 * middle) < (visual.markerOpacity || 0)) low = middle;
          else high = middle;
        }
        progress = (low + high) / 2;
      }
      const candidate = lerp(stops[segment], stops[segment + 1], progress);
      const projected = calendarVisualAtPosition(visuals, candidate, rows);
      let error = axes.reduce((sum, [key, scale]) => sum + (((visual[key] || 0) - (projected[key] || 0)) * scale) ** 2, 0);
      error += ((visual.markerOpacity ?? 0) - projected.markerOpacity) ** 2;
      if (error < bestError) { bestError = error; position = candidate; }
    }
    return position;
  }

  function geometrySwitchDistance(distance) {
    return clamp(Math.abs(Number(distance) || 0) * DAY_GESTURE.DISTANCE_RATIO,
      DAY_GESTURE.SWITCH_DISTANCE_MIN, DAY_GESTURE.SWITCH_DISTANCE_MAX);
  }

  function visualProgress(from, to, current, rows = 1) {
    const distance = visualAxisDelta(from, to, rows);
    if (Math.abs(distance) < 0.001) return 0;
    return clamp(visualAxisDelta(from, current, rows) / distance, 0, 1);
  }

  function nearestVisualLevel(visuals, current, rows = 1) {
    let nearest = 0;
    let distance = Infinity;
    for (let level = 0; level <= 2; level++) {
      const next = Math.abs(visualAxisDelta(visuals[level], current, rows));
      if (next < distance) { nearest = level; distance = next; }
    }
    return nearest;
  }

  function snapDuration(from, to, current, rows = 1) {
    const full = Math.max(1, adjacentGeometryDistance(from, to, rows));
    const remaining = Math.abs(visualAxisDelta(current, to, rows));
    return DAY_GESTURE.SNAP_DURATION_MIN +
      (DAY_GESTURE.SNAP_DURATION_MAX - DAY_GESTURE.SNAP_DURATION_MIN) * clamp(remaining / full, 0, 1);
  }

  // Snap within the interval currently displayed, independent of the level
  // where this pointer started. Fling prediction is limited to that interval.
  function resolveVerticalGesture({
    startLevel,
    deltaY,
    velocityY = 0,
    visuals = null,
    fromVisual = null,
    currentVisual = null,
    startPosition = null,
    position = null,
    snapLevel = null,
    motionDirection = 0,
    rows = 1,
    flingDistance = DAY_GESTURE.FLING_DISTANCE,
    flingVelocity = DAY_GESTURE.FLING_VELOCITY,
  } = {}) {
    const current = clamp(Math.round(Number(startLevel) || 0), 0, 2);
    const dy = Number(deltaY) || 0;
    const geometry = visuals || [0, 1, 2].map(level => ({ rowHeight: 44, viewportHeight: 44 + level * 96, translateY: 0 }));
    const stops = calendarStops(geometry, rows);
    const origin = startPosition ?? (fromVisual ? calendarPositionForVisual(geometry, fromVisual, rows) : stops[current]);
    const displayed = position ?? (currentVisual ? calendarPositionForVisual(geometry, currentVisual, rows) : origin + dy);
    const fling = Math.abs(dy) >= flingDistance && Math.abs(velocityY) >= flingVelocity;
    let direction = fling ? Math.sign(velocityY) : Math.sign(motionDirection || displayed - origin);
    const exact = stops.findIndex(stop => Math.abs(displayed - stop) < 0.01);
    if (exact >= 0 || displayed <= stops[0] || displayed >= stops[2]) {
      const targetLevel = exact >= 0 ? exact : displayed < stops[0] ? 0 : 2;
      return { targetLevel, changed: targetLevel !== current, direction, reason: dy ? 'boundary' : 'none' };
    }
    const lower = displayed < stops[1] ? 0 : 1;
    const upper = lower + 1;
    // A slow pullback that never reached the next stop retains the distance
    // already gained. Once a stop is crossed it becomes the new snap anchor.
    const anchor = clamp(snapLevel ?? current, lower, upper);
    if (!fling) direction = Math.sign(displayed - stops[anchor]);
    const distance = stops[upper] - stops[lower];
    const switchDistance = geometrySwitchDistance(distance);
    const moved = direction < 0 ? stops[upper] - displayed : displayed - stops[lower];
    const fullDistance = moved + 0.01 >= switchDistance;
    const targetLevel = !direction ? (displayed - stops[lower] < distance / 2 ? lower : upper)
      : direction > 0 ? (fullDistance || fling ? upper : lower) : (fullDistance || fling ? lower : upper);
    return {
      targetLevel,
      changed: targetLevel !== current,
      direction,
      reason: fullDistance ? 'distance' : fling ? 'fling' : 'bounce',
      switchDistance,
      progress: distance ? clamp(moved / distance, 0, 1) : 0,
    };
  }

  // Returns +1 for the next period when the finger travels left, -1 for the
  // previous period when it travels right, and 0 for a bounce.
  function resolveHorizontalSwipe({
    deltaX,
    velocityX = 0,
    distance = DAY_GESTURE.HORIZONTAL_DISTANCE,
    flingDistance = DAY_GESTURE.HORIZONTAL_FLING_DISTANCE,
    flingVelocity = DAY_GESTURE.HORIZONTAL_FLING_VELOCITY,
  } = {}) {
    const dx = Number(deltaX) || 0;
    const direction = Math.sign(dx);
    if (!direction) return 0;
    const moved = Math.abs(dx);
    const velocity = (Number(velocityX) || 0) * direction;
    if (moved >= distance || (moved >= flingDistance && velocity >= flingVelocity)) return -direction;
    return 0;
  }

  function calendarNavigation(level, selectedDate, browseMonth, direction) {
    const current = clamp(Math.round(Number(level) || 0), 0, 2);
    const sign = Math.sign(Number(direction) || 0);
    if (!sign) return null;
    if (current === DAY_CALENDAR_LEVEL.WEEK) {
      const next = dates.shiftDay(selectedDate, sign * 7);
      if (!next) return null;
      return { type: 'week', selectedDate: next, browseMonth: monthKey(next), direction: sign };
    }
    const next = shiftMonthKey(browseMonth, sign);
    if (!next) return null;
    return { type: 'month', selectedDate, browseMonth: next, direction: sign };
  }

  // Viewport/translate geometry for a stable level. In the degraded
  // short-screen layout the month grid keeps its readable row height and
  // scrolls inside a budgeted viewport instead of clipping rows.
  function calendarVisual(level, {
    rowIndex = 0,
    rowHeightCompact = DAY_LAYOUT.ROW_COMPACT,
    rowHeightOccupancy = DAY_LAYOUT.ROW_8,
    degraded = false,
    gridViewportHeight = 0,
    fillAvailable = false,
    agendaGap = 0,
    rows = DAY_LAYOUT.ROWS,
  } = {}) {
    const current = clamp(Math.round(Number(level) || 0), 0, 2);
    const compact = Math.max(1, Number(rowHeightCompact) || DAY_LAYOUT.ROW_COMPACT);
    const occupancy = Math.max(1, Number(rowHeightOccupancy) || DAY_LAYOUT.ROW_8);
    const totalRows = Math.max(1, Number(rows) || DAY_LAYOUT.ROWS);
    const normalGap = Math.max(0, Number(agendaGap) || 0);
    if (current === DAY_CALENDAR_LEVEL.WEEK) {
      return {
        rowHeight: compact,
        viewportHeight: compact,
        agendaGap: normalGap,
        translateY: -clamp(Math.round(Number(rowIndex) || 0), 0, totalRows - 1) * compact,
        scrollable: false,
      };
    }
    const fullscreen = current === DAY_CALENDAR_LEVEL.MONTH_OCCUPANCY && fillAvailable;
    const rowHeight = current === DAY_CALENDAR_LEVEL.MONTH_COMPACT ? compact : occupancy;
    const fullHeight = rowHeight * totalRows;
    const budget = Math.max(0, Number(gridViewportHeight) || 0);
    const viewportHeight = fullscreen
      ? budget
      : degraded ? Math.max(compact, Math.min(budget, fullHeight)) : fullHeight;
    return {
      rowHeight,
      viewportHeight,
      agendaGap: fullscreen ? 0 : normalGap,
      translateY: 0,
      scrollable: Boolean(viewportHeight < fullHeight - 0.5),
    };
  }

  // Pure density decision. Inputs are measured sizes and font/marker metrics;
  // the number of events on screen is deliberately not an input.
  function computeOccupancyLayout({
    viewportHeight = 0,
    panelTop = 0,
    bottomOverlap = 0,
    regionGap = 0,
    availableHeight,
    reserveAgenda = true,
    fillAvailable = false,
    summaryHeight = 0,
    listPreviewHeight = DAY_LAYOUT.LIST_PREVIEW_DEFAULT,
    chromeHeight = 0,
    rowHeightWeek = DAY_LAYOUT.ROW_WEEK,
    rowHeightCompact = DAY_LAYOUT.ROW_COMPACT,
    rowHeight4 = DAY_LAYOUT.ROW_4,
    rowHeight8 = DAY_LAYOUT.ROW_8,
    fontSize = DAY_LAYOUT.FONT_SIZE,
    lunarFontSize = DAY_LAYOUT.LUNAR_FONT_SIZE,
    dateLunarGap = DAY_LAYOUT.DATE_LUNAR_GAP,
    markerSize = DAY_LAYOUT.MARKER_SIZE,
    markerGap = DAY_LAYOUT.MARKER_GAP,
    markerRowGap = markerGap,
    minMarkerGap = DAY_LAYOUT.MARKER_GAP_MIN,
    cellPaddingY = DAY_LAYOUT.CELL_PADDING_Y,
    markerBottom = DAY_LAYOUT.MARKER_BOTTOM,
    dateMarkerGap = DAY_LAYOUT.DATE_MARKER_GAP,
    cellPaddingX = 0,
    cellWidth,
    measuredDateRowHeight = 0,
    measuredLunarRowHeight = 0,
    currentSlotCount = null,
    upgradeMargin = DAY_LAYOUT.UPGRADE_MARGIN,
    rows = DAY_LAYOUT.ROWS,
  } = {}) {
    const usableAvailable = Number.isFinite(availableHeight)
      ? availableHeight
      : (Number(viewportHeight) || 0) - (Number(panelTop) || 0) - (Number(bottomOverlap) || 0) - (Number(regionGap) || 0);
    const available = Math.max(0, usableAvailable);
    const summaryReserve = reserveAgenda ? Math.max(0, Number(summaryHeight) || 0) : 0;
    const listPreview = reserveAgenda
      ? Math.max(DAY_LAYOUT.LIST_PREVIEW_MIN, Number(listPreviewHeight) || DAY_LAYOUT.LIST_PREVIEW_DEFAULT)
      : 0;
    const reserve = summaryReserve + listPreview;
    const calendarBudget = Math.max(0, available - reserve);

    const font = Math.max(1, Number(fontSize) || DAY_LAYOUT.FONT_SIZE);
    const marker = Math.max(1, Number(markerSize) || DAY_LAYOUT.MARKER_SIZE);
    // A diamond needs its rotated bounding box, not just its unrotated edge.
    const markerBox = marker * Math.SQRT2;
    const dateLineHeight = Math.max(font * 1.25, Math.max(0, Number(measuredDateRowHeight) || 0));
    const lunarLineHeight = Math.max(Math.max(1, Number(lunarFontSize) || DAY_LAYOUT.LUNAR_FONT_SIZE) * 1.3,
      Math.max(0, Number(measuredLunarRowHeight) || 0));
    const dateContentHeight = dateLineHeight + Math.max(0, Number(dateLunarGap) || 0) + lunarLineHeight;
    const topPadding = Math.max(0, Number(cellPaddingY) || 0);
    const bottomPadding = Math.max(0, Number(markerBottom) || 0);
    const verticalGap = Math.max(0, Number(dateMarkerGap) || 0);
    const widthBudget = Math.max(0, (Number(cellWidth) || 0) - Math.max(0, Number(cellPaddingX) || 0) * 2);

    const markerWidth = (columns, gap) => columns * markerBox + (columns - 1) * gap;
    const preferredGap = Math.max(0, Number(markerGap) || 0);
    const minimumGap = Math.max(0, Math.min(Number(minMarkerGap) || 0, preferredGap));
    const fourColumnGap = markerWidth(4, preferredGap) <= widthBudget + 0.01 ? preferredGap : minimumGap;
    const fourColumnsFit = markerWidth(4, fourColumnGap) <= widthBudget + 0.01;
    const twoColumnGap = markerWidth(2, preferredGap) <= widthBudget + 0.01 ? preferredGap : minimumGap;
    // Narrow cells use a readable 4-slot 2×2 layout. Horizontal capacity never
    // gets conflated with vertical 8/4 density or clips the final marker.
    const markersFitWidth = markerWidth(2, twoColumnGap) <= widthBudget + 0.01;
    const fourRows = fourColumnsFit ? 1 : 2;
    const usedGap = fourColumnsFit ? fourColumnGap : twoColumnGap;
    const usedRowGap = Math.max(0, Number(markerRowGap) || 0);
    const gridHeight = rowCount => rowCount * markerBox + Math.max(0, rowCount - 1) * usedRowGap;

    const baseCompact = Math.max(Number(rowHeightCompact) || DAY_LAYOUT.ROW_COMPACT, Number(rowHeightWeek) || DAY_LAYOUT.ROW_WEEK);
    const compactContent = dateContentHeight + topPadding + bottomPadding;
    const rowCompact = Math.max(baseCompact, Math.ceil(compactContent));
    const content4 = dateContentHeight + verticalGap + gridHeight(fourRows) + topPadding + bottomPadding;
    const content8 = dateContentHeight + verticalGap + gridHeight(2) + topPadding + bottomPadding;
    const row4 = Math.max(Number(rowHeight4) || DAY_LAYOUT.ROW_4, Math.ceil(content4), rowCompact);
    const row8 = Math.max(Number(rowHeight8) || DAY_LAYOUT.ROW_8, Math.ceil(content8), rowCompact);

    const totalRows = Math.max(1, Number(rows) || DAY_LAYOUT.ROWS);
    const required8 = chromeHeight + row8 * totalRows;
    const required4 = chromeHeight + row4 * totalRows;
    const current = currentSlotCount === 8 ? 8 : currentSlotCount === 4 ? 4 : null;
    const upgrade = current === 4 ? upgradeMargin : 0;

    let slotCount;
    let rowHeight;
    let degraded;
    if (fourColumnsFit && calendarBudget >= required8 + upgrade) {
      slotCount = 8;
      rowHeight = row8;
      degraded = false;
    } else if (markersFitWidth && calendarBudget >= required4) {
      slotCount = 4;
      rowHeight = row4;
      degraded = false;
    } else {
      slotCount = 4;
      rowHeight = row4;
      degraded = true;
    }

    const gridBudget = Math.max(0, calendarBudget - chromeHeight);
    const minimumRowHeight = rowHeight;
    if (fillAvailable) rowHeight = Math.max(minimumRowHeight, gridBudget / totalRows);

    return {
      availableHeight: available,
      reserveAgenda: Boolean(reserveAgenda),
      fillAvailable: Boolean(fillAvailable),
      agendaGap: reserveAgenda ? Math.max(0, Number(regionGap) || 0) : 0,
      dayReserve: reserve,
      listPreviewHeight: listPreview,
      calendarBudget,
      chromeHeight,
      gridBudget,
      required8,
      required4,
      slotCount,
      rowHeight,
      minimumRowHeight,
      degraded,
      markersFitWidth,
      markerColumns: slotCount === 8 ? 4 : (fourColumnsFit ? 4 : 2),
      markerRows: slotCount === 8 ? 2 : fourRows,
      markerSize: marker,
      markerGap: usedGap,
      markerRowGap: usedRowGap,
      markerGridHeight: gridHeight(slotCount === 8 ? 2 : fourRows),
      markerBox,
      dateLineHeight,
      lunarLineHeight,
      dateContentHeight,
      dateMarkerGap: verticalGap,
      cellPaddingY: topPadding,
      markerBottom: bottomPadding,
      rowHeightWeek: rowCompact,
      rowHeightCompact: rowCompact,
      rowHeight4: row4,
      rowHeight8: row8,
      cellWidth: widthBudget,
      fontSize: font,
      summaryHeight: summaryReserve,
    };
  }

  return {
    DAY_CALENDAR_LEVEL,
    DAY_GESTURE,
    DAY_LAYOUT,
    clamp,
    lerp,
    monthKey,
    shiftMonthKey,
    gridMonthForLevel,
    visibleMonthWeeks,
    rowIndexOfDate,
    collapseAnchor,
    selectionForCell,
    todaySelection,
    stepLevel,
    toggleLevel,
    gestureDirection,
    visualAxisDelta,
    adjacentGeometryDistance,
    calendarStops,
    calendarVisualAtPosition,
    calendarPositionForVisual,
    geometrySwitchDistance,
    visualProgress,
    nearestVisualLevel,
    snapDuration,
    resolveVerticalGesture,
    resolveHorizontalSwipe,
    calendarNavigation,
    calendarVisual,
    computeOccupancyLayout,
  };
});
