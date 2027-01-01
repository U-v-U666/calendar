import dates from '../../app/calendar.js';
import lunar from '../../app/lunar.js';
import holidays from '../../app/holidays.js';
import model from './day-view-model.cjs';
import { createDayCalendarMotion } from './day-calendar-motion.js';

const WEEKDAYS_LONG = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
const WEEKDAYS_SHORT = ['一', '二', '三', '四', '五', '六', '日'];
const KIND_LABELS = { course: '课程', personal: '个人', important: '重要' };
const LEVEL_LABELS = ['展开月份', '显示时段占用', '收起月历'];
const LEVEL_STATUS = ['已收起为一周', '已展开整月', '已显示时段占用'];
// Keep one complete agenda card plus the beginning of the next one visible.
// The measured card height can grow with font scaling; short screens degrade
// the month grid instead of shrinking the dates or markers.
const DAY_LIST_PREVIEW_MIN = model.DAY_LAYOUT.LIST_PREVIEW_MIN;
const DAY_LIST_PREVIEW_NEXT = 36;

function weekdayLong(date) {
  return WEEKDAYS_LONG[new Date(`${date}T12:00:00`).getDay()];
}

function isWeekendDate(date) {
  const day = new Date(`${date}T12:00:00`).getDay();
  return day === 0 || day === 6;
}

function pad2(value) {
  return String(value).padStart(2, '0');
}

function clockLabel(hour) {
  return `${pad2(hour)}:00`;
}

export function createDayCalendar({
  element,
  contentScrollElement = null,
  getSelectedDate,
  getToday,
  getEntries,
  getVersion = () => 0,
  initialLevel = model.DAY_CALENDAR_LEVEL.WEEK,
  onSelectDate = () => {},
  beginSlide = null,
  onLayoutChange = () => {},
  onMonthChange = () => {},
  prefersReducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches,
} = {}) {
  if (!element) throw new Error('createDayCalendar requires an element');
  const LEVEL = model.DAY_CALENDAR_LEVEL;

  const state = {
    level: Math.max(0, Math.min(2, Math.round(Number(initialLevel) || 0))),
    browseMonth: model.monthKey(getSelectedDate()),
    slotCount: 8,
    dragging: false,
    dragStartLevel: 0,
    dragOffsetY: 0,
    lastDirection: 1,
    degraded: false,
    heightConstrained: false,
    hostHeight: 0,
    chromeHeight: 0,
    mounted: false,
    animating: false,
    targetLevel: null,
    layout: null,
    gridMonth: '',
    rowCount: model.DAY_LAYOUT.ROWS,
    rowIndexByDate: new Map(),
  };

  let built = false;
  let titleNode;
  let viewportNode;
  let clipNode;
  let trackNode;
  let handleNode;
  let statusNode;
  let motion;
  let rows = [];
  let cellNodes = new Map();
  let slotsCache = new Map();
  let slotsCacheVersion = null;
  let lastPaintKey = '';
  let lastLayoutKey = '';
  let lastPositionDate = '';
  let layoutFrame = null;
  let animationFrame = null;
  let animation = null;
  let appliedVisual = null;
  let activeVisuals = null;
  let dragFrame = null;
  let dragContext = null;
  let pointerGesture = null;
  let touchPull = null;
  let pullMoveBound = false;
  let suppressClick = false;
  let suppressContentClick = false;
  let suppressTimer = null;
  let contentSuppressTimer = null;
  let resizeObserver = null;
  let pendingUpdate = false;
  let pendingLayout = false;
  let mountedListeners = [];
  let agendaGeometry = null;
  let restoreFullscreenPanelStyles = null;
  let fullscreenPanelAriaHidden = null;
  let fullscreenPanelInert = false;
  let agendaFocusPending = false;

  function bound(target, type, handler, options) {
    target.addEventListener(type, handler, options);
    mountedListeners.push([target, type, handler, options]);
  }

  function clearMountedListeners() {
    for (const [target, type, handler, options] of mountedListeners) {
      target.removeEventListener(type, handler, options);
    }
    mountedListeners = [];
  }

  function captureInlineStyles(node, properties) {
    if (!node) return () => {};
    const saved = properties.map(name => [name, node.style.getPropertyValue(name), node.style.getPropertyPriority(name)]);
    return () => {
      for (const [name, value, priority] of saved) {
        if (value) node.style.setProperty(name, value, priority);
        else node.style.removeProperty(name);
      }
    };
  }

  function cacheAgendaGeometry() {
    const host = element.parentElement;
    const panel = contentScrollElement?.closest('#day-panel');
    if (!host || !panel || motion?.isActive()) return;
    const offscreen = host.classList.contains('is-month-fullscreen') || host.classList.contains('is-height-constrained');
    if (offscreen) {
      // Vertical size/scroll belongs to the last normal-flow measurement, but
      // horizontal geometry must follow a fullscreen resize before a reverse drag.
      if (agendaGeometry) {
        agendaGeometry.left = 0;
        agendaGeometry.width = host.clientWidth;
        panel.style.left = '0px';
        panel.style.width = `${agendaGeometry.width}px`;
      }
      return;
    }
    // Remounting an already-fullscreen calendar temporarily leaves the panel
    // below a full-height grid in normal flow, where flex can shrink it to zero.
    // Retain the last real normal geometry instead of caching that transient 0.
    if (state.level === LEVEL.MONTH_OCCUPANCY && agendaGeometry) {
      agendaGeometry.left = 0;
      agendaGeometry.width = host.clientWidth;
      return;
    }
    const hostBox = host.getBoundingClientRect();
    const panelBox = panel.getBoundingClientRect();
    if (panelBox.width <= 0 && panelBox.height <= 0) return;
    agendaGeometry = {
      date: getSelectedDate(),
      left: panelBox.left - hostBox.left,
      width: panelBox.width,
      height: panelBox.height > 1 ? panelBox.height : DAY_LIST_PREVIEW_MIN,
      scrollTop: contentScrollElement?.scrollTop || 0,
    };
  }

  function setAgendaAccessibility(hidden) {
    const panel = contentScrollElement?.closest('#day-panel');
    if (!panel) return;
    if (hidden) {
      if (agendaFocusPending || panel.contains(document.activeElement)) handleNode?.focus({ preventScroll: true });
      agendaFocusPending = false;
      panel.inert = true;
      panel.setAttribute('aria-hidden', 'true');
    } else {
      panel.inert = fullscreenPanelInert;
      if (fullscreenPanelAriaHidden == null) panel.removeAttribute('aria-hidden');
      else panel.setAttribute('aria-hidden', fullscreenPanelAriaHidden);
    }
  }

  function prepareAgendaForMotion() {
    const host = element.parentElement;
    const panel = contentScrollElement?.closest('#day-panel');
    if (!host || !panel) return;
    // Reparenting the panel into its clipping scene can blur a focused row.
    // Remember it now so a final fullscreen commit can move focus to the handle.
    if (panel.contains(document.activeElement)) agendaFocusPending = true;
    cacheAgendaGeometry();
    if (!host.classList.contains('is-month-fullscreen') && !host.classList.contains('is-height-constrained')) return;
    // Stable fullscreen keeps the panel measurable but hidden. Preparation
    // restores paint and interaction without changing the committed host class;
    // the same interpolated grid/gap geometry then brings it back on screen.
    setAgendaAccessibility(false);
    panel.style.visibility = 'visible';
    panel.style.pointerEvents = 'auto';
  }

  function syncCommittedLevel() {
    const host = element.parentElement;
    const panel = contentScrollElement?.closest('#day-panel');
    if (!host || !panel) return;
    const fullscreen = Boolean(state.mounted && state.level === LEVEL.MONTH_OCCUPANCY
      && state.targetLevel == null && !state.animating && !state.dragging);
    const heightConstrained = Boolean(state.mounted && state.heightConstrained);
    const hideAgenda = fullscreen || heightConstrained;
    const hadOffscreenState = host.classList.contains('is-month-fullscreen')
      || host.classList.contains('is-height-constrained') || Boolean(restoreFullscreenPanelStyles);
    if (hideAgenda) {
      if (!agendaGeometry) cacheAgendaGeometry();
      if (!restoreFullscreenPanelStyles) {
        restoreFullscreenPanelStyles = captureInlineStyles(panel,
          ['left', 'width', 'height', 'flex', 'visibility', 'pointer-events']);
        fullscreenPanelAriaHidden = panel.getAttribute('aria-hidden');
        fullscreenPanelInert = panel.inert;
      }
      const geometry = agendaGeometry || {
        left: 0,
        width: host.clientWidth,
        height: Math.max(DAY_LIST_PREVIEW_MIN, panel.getBoundingClientRect().height),
        scrollTop: contentScrollElement?.scrollTop || 0,
        date: getSelectedDate(),
      };
      agendaGeometry = geometry;
      host.classList.toggle('is-month-fullscreen', fullscreen);
      host.classList.toggle('is-height-constrained', heightConstrained);
      panel.style.left = `${geometry.left}px`;
      panel.style.width = `${geometry.width}px`;
      panel.style.height = `${Math.max(1, geometry.height)}px`;
      panel.style.flex = 'none';
      panel.style.visibility = 'hidden';
      panel.style.pointerEvents = 'none';
      setAgendaAccessibility(true);
      return;
    }

    host.classList.remove('is-month-fullscreen', 'is-height-constrained');
    if (restoreFullscreenPanelStyles) {
      restoreFullscreenPanelStyles();
      restoreFullscreenPanelStyles = null;
    }
    if (hadOffscreenState) {
      setAgendaAccessibility(false);
      if (contentScrollElement && agendaGeometry) {
        const scrollTop = agendaGeometry.date === getSelectedDate()
          ? agendaGeometry.scrollTop
          : contentScrollElement.scrollTop;
        contentScrollElement.scrollTop = scrollTop;
      }
      if (state.mounted || state.level !== LEVEL.MONTH_OCCUPANCY) agendaGeometry = null;
      fullscreenPanelAriaHidden = null;
      fullscreenPanelInert = false;
    }
    agendaFocusPending = false;
  }

  function ensureDom() {
    if (built) return;
    built = true;
    element.replaceChildren();
    element.classList.add('day-calendar');
    element.dataset.level = String(state.level);
    element.dataset.slotCount = String(state.slotCount);
    element.dataset.degraded = 'false';
    element.dataset.today = getToday();

    const title = document.createElement('span');
    title.id = 'day-calendar-title';
    title.className = 'sr-only';
    title.setAttribute('aria-live', 'polite');

    const weekdays = document.createElement('div');
    weekdays.className = 'day-cal-weekdays';
    weekdays.setAttribute('aria-hidden', 'true');
    for (const label of WEEKDAYS_SHORT) {
      const cell = document.createElement('span');
      cell.textContent = label;
      weekdays.append(cell);
    }

    const viewport = document.createElement('div');
    viewport.id = 'day-calendar-viewport';
    viewport.className = 'day-cal-viewport';
    const clip = document.createElement('div');
    clip.className = 'day-cal-clip';
    clip.append(viewport);
    clipNode = clip;
    const track = document.createElement('div');
    track.className = 'day-cal-track';
    viewport.append(track);

    const handle = document.createElement('button');
    handle.type = 'button';
    handle.className = 'day-cal-handle';
    handle.setAttribute('aria-label', LEVEL_LABELS[state.level]);
    handle.setAttribute('aria-controls', viewport.id);
    const bar = document.createElement('span');
    bar.className = 'day-cal-handle-bar';
    bar.setAttribute('aria-hidden', 'true');
    handle.append(bar);

    const status = document.createElement('span');
    status.className = 'sr-only day-cal-status';
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');

    element.append(title, weekdays, clip, handle, status);
    titleNode = title;
    viewportNode = viewport;
    trackNode = track;
    handleNode = handle;
    statusNode = status;
    motion = createDayCalendarMotion({
      element, clip, viewport, track, handle, contentScrollElement,
      getContentLayout: () => state.layout?.fullscreenLayout,
      getRows: () => rows, overshoot: model.DAY_GESTURE.MAX_OVERSHOOT,
    });
  }

  function selectedRowIndex() {
    return Math.max(0, state.rowIndexByDate.get(getSelectedDate()) ?? 0);
  }

  function buildGrid(month) {
    const derived = model.visibleMonthWeeks(month);
    if (!derived.rowCount) return;
    const fragment = document.createDocumentFragment();
    const nextRows = [];
    const nextCells = new Map();
    state.rowCount = derived.rowCount;
    state.rowIndexByDate = derived.rowIndexByDate;
    element.dataset.rowCount = String(derived.rowCount);
    for (let row = 0; row < derived.rowCount; row++) {
      const rowNode = document.createElement('div');
      rowNode.className = 'day-cal-week';
      rowNode.dataset.weekIndex = String(row);
      const markers = document.createElement('div');
      markers.className = 'day-cal-week-markers';
      markers.setAttribute('aria-hidden', 'true');
      const rowCells = [];
      for (let column = 0; column < 7; column++) {
        const day = derived.weeks[row][column];
        const cell = document.createElement('button');
        cell.type = 'button';
        cell.className = 'day-cell';
        cell.dataset.date = day.date;
        cell.dataset.row = String(row);
        cell.dataset.column = String(column);
        cell.disabled = day.disabled === true;
        const selection = document.createElement('span');
        selection.className = 'day-cell-selection';
        selection.setAttribute('aria-hidden', 'true');

        const top = document.createElement('span');
        top.className = 'day-cell-top';
        const number = document.createElement('span');
        number.className = 'day-cell-number';
        number.textContent = String(day.day);
        const allDay = document.createElement('span');
        allDay.className = 'day-cell-allday is-empty';
        allDay.setAttribute('aria-hidden', 'true');
        top.append(number);
        const lunarInfo = day.disabled ? null : lunar.getLunar(day.date);
        const lunarLine = document.createElement('span');
        lunarLine.className = 'day-cell-lunar';
        lunarLine.textContent = lunarInfo ? (lunarInfo.day === 1 ? lunarInfo.monthName : lunarInfo.dayName) : '—';
        lunarLine.setAttribute('aria-hidden', 'true');

        const slots = document.createElement('span');
        slots.className = 'day-cal-slots';
        slots.setAttribute('aria-hidden', 'true');

        const markerCell = document.createElement('span');
        markerCell.className = 'day-marker-cell';
        markerCell.dataset.date = day.date;
        markerCell.append(allDay, slots);
        markers.append(markerCell);
        const content = document.createElement('span');
        content.className = 'day-cell-content';
        content.append(selection, top, lunarLine);
        cell.append(content);
        cell._lunarInfo = lunarInfo;
        cell._selection = selection;
        cell._allDayMarker = allDay;
        cell._slotsNode = slots;
        cell._dayInfo = day;
        cell._slotKey = '';
        cell._slotEntries = null;
        rowCells.push(cell);
        nextCells.set(day.date, cell);
        rowNode.append(cell);
      }
      rowNode.append(markers);
      nextRows.push({ node: rowNode, cells: rowCells, markers });
      fragment.append(rowNode);
    }
    trackNode.replaceChildren(fragment);
    rows = nextRows;
    cellNodes = nextCells;
    state.gridMonth = month;
    lastPaintKey = '';
    if (viewportNode) viewportNode.scrollTop = 0;
  }

  function ensureGrid() {
    const selected = getSelectedDate();
    let month;
    if (state.level === LEVEL.WEEK) {
      state.browseMonth = model.monthKey(selected);
      month = state.browseMonth;
    } else {
      month = state.browseMonth || model.monthKey(selected);
    }
    if (!state.gridMonth || state.gridMonth !== month || !trackNode.children.length) buildGrid(month);
  }

  function slotsFor(date, entries, version, slotCount) {
    if (slotsCacheVersion !== version) {
      slotsCache = new Map();
      slotsCacheVersion = version;
      lastPaintKey = '';
    }
    const key = `${version}|${date}|${slotCount}`;
    const cached = slotsCache.get(key);
    if (cached && cached.entries === entries) return cached;
    const fresh = { entries, slots: dates.daySlots(entries, { slotCount }) };
    slotsCache.set(key, fresh);
    return fresh;
  }

  function paintSlots(cell, date, entries, version) {
    const slotsNode = cell._slotsNode;
    const key = `${version}|${date}|${state.slotCount}`;
    if (cell._slotKey === key && cell._slotEntries === entries) return;
    cell._slotKey = key;
    cell._slotEntries = entries;
    const cached = slotsFor(date, entries, version, state.slotCount);
    const fragment = document.createDocumentFragment();
    for (const slot of cached.slots) {
      const dot = document.createElement('span');
      dot.className = slot.kind ? `day-cal-slot has-event kind-${slot.kind}` : 'day-cal-slot';
      if (slot.kind) {
        dot.style.setProperty('--share', String(slot.share));
        dot.style.setProperty('--stripe', slot.event?.color || 'var(--primary)');
        const detail = slot.events
          .map(entry => `${KIND_LABELS[dates.eventKind(entry)] || '个人'}：${entry.title}`)
          .join(' / ');
        dot.title = `${clockLabel(slot.start)}–${clockLabel(slot.end)} · ${detail}`;
      }
      fragment.append(dot);
    }
    slotsNode.replaceChildren(fragment);
  }

  function paintCells() {
    const selected = getSelectedDate();
    const today = getToday();
    const version = getVersion();
    element.dataset.today = today;
    for (const cell of cellNodes.values()) {
      const info = cell._dayInfo;
      const date = info.date;
      const entries = info.disabled ? [] : (getEntries(date) || []);
      const allDay = entries.filter(entry => entry.allDay);
      const eventCount = entries.filter(entry => entry.entryType === 'event').length;
      const planCount = entries.filter(entry => entry.entryType === 'task').length;
      const rest = holidays.isRestDay(date);
      const makeup = !rest && isWeekendDate(date);
      cell.classList.toggle('is-outside', !info.inMonth);
      cell.classList.toggle('is-selected', date === selected);
      cell.classList.toggle('is-today', date === today);
      cell.classList.toggle('is-rest', rest);
      cell.classList.toggle('is-makeup', makeup);
      cell.setAttribute('aria-pressed', String(date === selected));
      if (date === today) cell.setAttribute('aria-current', 'date');
      else cell.removeAttribute('aria-current');
      const labels = info.disabled ? [] : lunar.getLabels(date);
      const lunarInfo = cell._lunarInfo;
      const lunarSummary = lunarInfo ? `农历${lunarInfo.monthName}${lunarInfo.dayName}` : '无农历信息';
      const labelSummary = [lunarSummary, ...labels.filter(label => label.kind !== 'lunar').map(label => label.text)].join('、');
      cell.setAttribute('aria-label',
        `${date} ${weekdayLong(date)}，${makeup ? '调休上班' : rest ? '休息日' : '工作日'}，${labelSummary}，` +
        `${eventCount} 项日程${planCount ? `，${planCount} 项任务时间计划` : ''}` +
        `${allDay.length ? `，含 ${allDay.length} 项全天` : ''}${date === today ? '，今天' : ''}`);
      const marker = cell._allDayMarker;
      marker.classList.toggle('is-empty', !allDay.length);
      if (allDay.length) {
        marker.style.setProperty('--day-color', allDay[0].color || 'var(--primary)');
        marker.title = `${allDay.length} 项全天`;
      } else {
        marker.style.removeProperty('--day-color');
        marker.removeAttribute('title');
      }
      paintSlots(cell, date, entries, version);
    }
  }

  function paintGrid() {
    const selected = getSelectedDate();
    const today = getToday();
    const version = getVersion();
    const paintKey = `${version}|${selected}|${today}|${state.slotCount}|${state.gridMonth}`;
    if (paintKey === lastPaintKey) return;
    paintCells();
    lastPaintKey = paintKey;
  }

  function updateTitle() {
    if (!titleNode) return;
    const [year, month] = state.gridMonth.split('-').map(Number);
    titleNode.textContent = `${year}年 ${month}月`;
    onMonthChange(state.gridMonth);
  }

  function updateHandle() {
    if (!handleNode) return;
    const displayedLevel = state.targetLevel ?? state.level;
    const next = model.toggleLevel(displayedLevel, state.lastDirection);
    const label = next.level > displayedLevel
      ? (next.level === LEVEL.MONTH_COMPACT ? '展开月份' : '显示时段占用')
      : (next.level === LEVEL.WEEK ? '收起为一周' : '收起月历');
    handleNode.setAttribute('aria-label', label);
    handleNode.dataset.level = String(displayedLevel);
    element.dataset.level = String(state.level);
  }

  function setAllRowsInteractive(interactive) {
    for (const row of rows) {
      row.node.inert = !interactive;
      if (!interactive) row.node.setAttribute('aria-hidden', 'true');
      else row.node.removeAttribute('aria-hidden');
    }
  }

  function applyRowInert() {
    if (state.level === LEVEL.WEEK) {
      const selectedRow = selectedRowIndex();
      rows.forEach((row, index) => {
        const hidden = index !== selectedRow;
        row.node.inert = hidden;
        if (hidden) row.node.setAttribute('aria-hidden', 'true');
        else row.node.removeAttribute('aria-hidden');
      });
    } else {
      setAllRowsInteractive(true);
    }
  }

  function copyVisual(visual) {
    return {
      position: visual.position,
      rowHeight: visual.rowHeight,
      viewportHeight: visual.viewportHeight,
      agendaGap: Math.max(0, Number(visual.agendaGap) || 0),
      translateY: visual.translateY,
      scrollTop: visual.scrollTop || 0,
      scrollable: Boolean(visual.scrollable),
      markerOpacity: Math.max(0, Math.min(1, Number(visual.markerOpacity) || 0)),
    };
  }

  function motionVisuals(from) {
    if (activeVisuals) return activeVisuals;
    const visuals = cachedLevelVisuals();
    // A native-scrollable month may have been browsed away from the selected
    // row. Preserve its displayed scroll offset as this path's endpoint.
    if (from?.scrollable) {
      const nearest = model.nearestVisualLevel(visuals, from, state.rowCount);
      visuals[nearest] = { ...visuals[nearest], scrollTop: from.scrollTop || 0 };
    }
    return visuals;
  }

  function prepareTransientRows(from, to = from, visuals = motionVisuals(from)) {
    activeVisuals = visuals;
    prepareAgendaForMotion();
    motion.prepare(from, [...visuals, to]);
  }

  function applyVisual(visual, { transient = false } = {}) {
    if (!visual || !viewportNode || !trackNode) return;
    appliedVisual = copyVisual(visual);
    state.degraded = appliedVisual.scrollable;
    element.dataset.degraded = String(state.degraded);
    if (transient) {
      if (!motion.isActive()) prepareTransientRows(appliedVisual);
      motion.render(appliedVisual);
    } else {
      motion.commit(appliedVisual);
      activeVisuals = null;
    }
  }

  function currentVisual() {
    if (!appliedVisual) return null;
    return motion.isActive() ? appliedVisual : { ...appliedVisual, scrollTop: viewportNode.scrollTop };
  }

  function fallbackLayout() {
    const rowHeight = state.slotCount === 4 ? model.DAY_LAYOUT.ROW_4 : model.DAY_LAYOUT.ROW_8;
    const shared = {
      rowHeightCompact: model.DAY_LAYOUT.ROW_COMPACT,
      rowHeight,
      minimumRowHeight: rowHeight,
      rowHeightWeek: model.DAY_LAYOUT.ROW_WEEK,
      degraded: false,
      gridBudget: 0,
      slotCount: state.slotCount,
      markerGap: model.DAY_LAYOUT.MARKER_GAP,
      markerSize: model.DAY_LAYOUT.MARKER_SIZE,
      markerBox: model.DAY_LAYOUT.MARKER_SIZE * Math.SQRT2,
    };
    return {
      normalLayout: { ...shared, fillAvailable: false, agendaGap: 16 },
      fullscreenLayout: {
        ...shared,
        fillAvailable: true,
        agendaGap: 0,
        gridBudget: state.rowCount * rowHeight,
      },
    };
  }

  function visualForLevel(level = state.level, layouts = state.layout || fallbackLayout()) {
    const fallback = fallbackLayout();
    const layout = (level === LEVEL.MONTH_OCCUPANCY ? layouts.fullscreenLayout : layouts.normalLayout)
      || (level === LEVEL.MONTH_OCCUPANCY ? fallback.fullscreenLayout : fallback.normalLayout);
    const rowIndex = level === LEVEL.WEEK ? selectedRowIndex() : 0;
    const visual = model.calendarVisual(level, {
      rowIndex,
      rowHeightCompact: layout.rowHeightCompact || model.DAY_LAYOUT.ROW_COMPACT,
      rowHeightOccupancy: layout.rowHeight || model.DAY_LAYOUT.ROW_8,
      degraded: Boolean(layout.degraded),
      gridViewportHeight: layout.gridBudget || 0,
      fillAvailable: level === LEVEL.MONTH_OCCUPANCY && Boolean(layout.fillAvailable),
      agendaGap: layout.agendaGap || 0,
      rows: state.rowCount,
    });
    if (state.heightConstrained) {
      // Once even chrome plus one readable week does not fit, cap every stage's
      // viewport to the space above the anchored 44px handle. Rows keep their
      // readable height and scroll; neither the grid nor handle may push below
      // the visible host/navigation boundary.
      const budget = Math.max(0, state.hostHeight - state.chromeHeight);
      visual.viewportHeight = Math.min(visual.viewportHeight, budget);
      const contentHeight = (level === LEVEL.WEEK ? 1 : state.rowCount) * visual.rowHeight;
      visual.scrollable = visual.viewportHeight < contentHeight - 0.5;
    }
    const contentHeight = (level === LEVEL.WEEK ? 1 : state.rowCount) * visual.rowHeight;
    const maxScroll = Math.max(0, contentHeight - visual.viewportHeight);
    return {
      ...visual,
      scrollTop: visual.scrollable && level !== LEVEL.WEEK
        ? Math.min(maxScroll, selectedRowIndex() * visual.rowHeight) : 0,
      markerOpacity: level === LEVEL.MONTH_OCCUPANCY ? 1 : 0,
    };
  }

  function cancelAnimation() {
    if (animationFrame != null) cancelAnimationFrame(animationFrame);
    animationFrame = null;
    animation = null;
  }

  function startAnimation(from, to, duration, done, visuals) {
    cancelAnimation();
    if (prefersReducedMotion() || !Number.isFinite(duration) || duration <= 0) {
      applyVisual(to);
      done();
      return;
    }
    prepareTransientRows(from, to, visuals);
    applyVisual(from, { transient: true });
    animation = {
      from: model.calendarPositionForVisual(visuals, from, state.rowCount),
      to: model.calendarPositionForVisual(visuals, to, state.rowCount),
      visuals, started: performance.now(), duration, done,
    };
    const tick = now => {
      if (!animation) return;
      const progress = Math.min(1, Math.max(0, (now - animation.started) / animation.duration));
      const eased = 1 - (1 - progress) ** 3;
      const position = model.lerp(animation.from, animation.to, eased);
      applyVisual(model.calendarVisualAtPosition(animation.visuals, position, state.rowCount), { transient: true });
      if (progress < 1) {
        animationFrame = requestAnimationFrame(tick);
        return;
      }
      const finish = animation.done;
      animation = null;
      animationFrame = null;
      finish();
    };
    animationFrame = requestAnimationFrame(tick);
  }

  function positionMonthScroll() {
    if (!viewportNode || !state.layout) return;
    const rowHeight = visualForLevel(state.level).rowHeight;
    const max = Math.max(0, rows.length * rowHeight - viewportNode.clientHeight);
    const target = Math.min(max, Math.max(0, selectedRowIndex() * rowHeight));
    if (Math.abs(viewportNode.scrollTop - target) > 1) viewportNode.scrollTop = target;
  }

  function setVisualLevel(level) {
    if (element.dataset.visualLevel !== String(level)) element.dataset.visualLevel = String(level);
  }

  function transitionToLevel(target, { animate = true, fromVisual = null } = {}) {
    const nextLevel = Math.max(0, Math.min(2, Math.round(Number(target) || 0)));
    const previousLevel = state.targetLevel ?? state.level;
    const stableFrom = visualForLevel(state.level);
    cacheAgendaGeometry();
    if (nextLevel === LEVEL.WEEK) {
      state.browseMonth = model.monthKey(getSelectedDate());
      ensureGrid();
    }
    state.targetLevel = nextLevel;
    if (nextLevel !== previousLevel) state.lastDirection = Math.sign(nextLevel - previousLevel) || state.lastDirection;
    setAllRowsInteractive(false);
    setVisualLevel(nextLevel);
    updateHandle();
    if (statusNode && nextLevel !== previousLevel) statusNode.textContent = LEVEL_STATUS[nextLevel];
    const from = copyVisual(fromVisual || currentVisual() || stableFrom);
    const to = visualForLevel(nextLevel);
    const visuals = [...motionVisuals(from)];
    if (nextLevel === previousLevel && to.scrollable) {
      to.scrollTop = Math.min(Math.max(0, state.rowCount * to.rowHeight - to.viewportHeight), from.scrollTop);
    }
    visuals[nextLevel] = to;
    state.animating = true;
    const duration = animate ? model.snapDuration(stableFrom, to, from, state.rowCount) : 0;
    startAnimation(from, to, duration, () => {
      state.animating = false;
      state.level = nextLevel;
      state.targetLevel = null;
      applyVisual(to);
      syncCommittedLevel();
      applyRowInert();
      updateHandle();
      updateTitle();
      if (nextLevel === LEVEL.WEEK) {
        if (viewportNode) viewportNode.scrollTop = 0;
      }
      if (pendingUpdate) {
        pendingUpdate = false;
        update();
      }
      scheduleLayout();
    }, visuals);
  }

  function setLevel(level, { animate = true } = {}) {
    const target = Math.max(0, Math.min(2, Math.round(Number(level) || 0)));
    if (dragFrame != null) cancelAnimationFrame(dragFrame);
    dragFrame = null;
    dragContext = null;
    if (state.dragging) state.dragging = false;
    if (target === state.level && !state.animating) {
      if (motion.isActive()) applyVisual(visualForLevel(target));
      syncCommittedLevel();
      applyRowInert();
      updateHandle();
      return;
    }
    transitionToLevel(target, { animate });
  }

  function toggleHandle() {
    const next = model.toggleLevel(state.targetLevel ?? state.level, state.lastDirection);
    state.lastDirection = next.direction;
    transitionToLevel(next.level, { animate: true });
  }

  function navigateCalendar(direction) {
    const target = model.calendarNavigation(state.level, getSelectedDate(), state.browseMonth, direction);
    if (!target) return;
    if (target.type === 'week') {
      state.browseMonth = target.browseMonth;
      onSelectDate(target.selectedDate);
      ensureGrid();
      update();
    } else {
      state.browseMonth = target.browseMonth;
      if (state.degraded && viewportNode) viewportNode.scrollTop = 0;
      update();
    }
  }

  function cachedLevelVisuals() {
    return [LEVEL.WEEK, LEVEL.MONTH_COMPACT, LEVEL.MONTH_OCCUPANCY].map(level => visualForLevel(level));
  }

  // Host-provided view-transition slide for horizontal browsing: the grid clip
  // is the animated region while this element stays hit-testable, so a new
  // swipe can start before the previous slide settles.
  function beginHorizontalSlide(direction) {
    if (!beginSlide || !clipNode) return null;
    const prev = {
      browseMonth: state.browseMonth,
      selectedDate: getSelectedDate(),
      scrollTop: viewportNode ? viewportNode.scrollTop : 0,
    };
    return beginSlide(direction, {
      region: clipNode,
      commit: () => navigateCalendar(direction),
      rollback: () => {
        state.browseMonth = prev.browseMonth;
        if (getSelectedDate() !== prev.selectedDate) onSelectDate(prev.selectedDate);
        if (state.degraded && viewportNode) viewportNode.scrollTop = prev.scrollTop;
        update();
      },
    });
  }

  function beginDrag(startLevel, { fromVisual = null } = {}) {
    cancelAnimation();
    state.animating = false;
    state.targetLevel = null;
    state.dragging = true;
    state.dragStartLevel = startLevel;
    state.dragOffsetY = 0;
    const start = copyVisual(fromVisual || currentVisual() || visualForLevel(startLevel));
    const visuals = motionVisuals(start);
    dragContext = {
      visuals,
      rowCount: state.rowCount,
      selectedRow: selectedRowIndex(),
      slotCount: state.slotCount,
      anchorVisual: start,
      startPosition: model.calendarPositionForVisual(visuals, start, state.rowCount),
      snapLevel: startLevel,
      lastPosition: model.calendarPositionForVisual(visuals, start, state.rowCount),
      totalInput: 0,
      motionDirection: 0,
      prepared: false,
    };
    setAllRowsInteractive(false);
  }

  function renderLatestDrag() {
    if (!state.dragging || !dragContext) return;
    const context = dragContext;
    if (!context.prepared) {
      prepareTransientRows(context.anchorVisual, context.visuals[LEVEL.MONTH_OCCUPANCY], context.visuals);
      context.prepared = true;
    }
    const position = context.startPosition + context.totalInput;
    const visual = model.calendarVisualAtPosition(context.visuals, position, context.rowCount);
    const stops = model.calendarStops(context.visuals, context.rowCount);
    for (let level = 0; level < stops.length; level++) {
      if (stops[level] > context.lastPosition && stops[level] <= position) context.snapLevel = level;
    }
    for (let level = stops.length - 1; level >= 0; level--) {
      if (stops[level] < context.lastPosition && stops[level] >= position) context.snapLevel = level;
    }
    context.lastPosition = position;
    setVisualLevel(position <= stops[0] ? LEVEL.WEEK : position <= stops[1] ? LEVEL.MONTH_COMPACT : LEVEL.MONTH_OCCUPANCY);
    applyVisual(visual, { transient: true });
    state.dragOffsetY = context.totalInput;
  }

  function flushDragNow() {
    if (dragFrame != null) cancelAnimationFrame(dragFrame);
    dragFrame = null;
    renderLatestDrag();
  }

  function updateDrag(offsetY, motionDirection = 0) {
    if (!state.dragging || !dragContext) return;
    // Input handlers only retain the newest sample. One queued rAF owns all
    // visual writes, including opacity and transient row transforms.
    dragContext.totalInput = Number(offsetY) || 0;
    dragContext.motionDirection = Math.sign(Number(motionDirection) || 0);
    if (dragFrame != null) return;
    dragFrame = requestAnimationFrame(() => {
      dragFrame = null;
      renderLatestDrag();
    });
  }

  function releasePointer(pointerId) {
    try {
      if (element.hasPointerCapture?.(pointerId)) element.releasePointerCapture(pointerId);
    } catch {}
  }

  function cancelActiveGesture() {
    const hadDragged = state.dragging;
    const hadAnimation = state.animating || Boolean(animation) || Boolean(motion?.isActive());
    const visuals = dragContext?.visuals || cachedLevelVisuals();
    const nearest = appliedVisual ? model.nearestVisualLevel(visuals, appliedVisual, state.rowCount) : state.level;
    const activePointer = pointerGesture;
    if (activePointer?.slide) activePointer.slide.cancel();
    pointerGesture = null;
    touchPull = null;
    removePullMove();
    if (activePointer) releasePointer(activePointer.id);
    if (dragFrame != null) cancelAnimationFrame(dragFrame);
    dragFrame = null;
    if (animation || hadAnimation) cancelAnimation();
    state.animating = false;
    state.targetLevel = null;
    state.dragging = false;
    dragContext = null;
    if (hadDragged || hadAnimation) {
      const scrollTop = currentVisual()?.scrollTop || 0;
      state.level = nearest;
      setVisualLevel(nearest);
      updateHandle();
      const visual = copyVisual(visuals[nearest]);
      if (visual.scrollable) visual.scrollTop = Math.min(Math.max(0, state.rowCount * visual.rowHeight - visual.viewportHeight), scrollTop);
      applyVisual(visual);
      applyRowInert();
      scheduleLayout();
    }
    syncCommittedLevel();
  }

  function suppressNextClick() {
    suppressClick = true;
    clearTimeout(suppressTimer);
    suppressTimer = setTimeout(() => { suppressClick = false; }, 0);
  }

  function recordGestureSample(gesture, x, y, now) {
    const motionY = y - gesture.lastY;
    // Android can predict a move slightly beyond the eventual pointerup.
    // Reverse only after meaningful travel from the direction's extreme, not
    // a subpixel correction; small backward movement still updates the visual.
    const direction = gesture.motionDirection || Math.sign(motionY);
    const extreme = gesture.directionExtremeY ?? gesture.lastY;
    if (direction > 0) {
      const reversed = y < extreme - model.DAY_GESTURE.REVERSAL_SLOP;
      gesture.motionDirection = reversed ? -1 : 1;
      gesture.directionExtremeY = reversed ? y : Math.max(extreme, y);
    } else if (direction < 0) {
      const reversed = y > extreme + model.DAY_GESTURE.REVERSAL_SLOP;
      gesture.motionDirection = reversed ? 1 : -1;
      gesture.directionExtremeY = reversed ? y : Math.min(extreme, y);
    }
    gesture.lastX = x;
    gesture.lastY = y;
    gesture.lastTime = now;
    gesture.dx = x - gesture.startX;
    gesture.dy = y - gesture.startY;
    gesture.samples.push({ x, y, time: now });
    const cutoff = now - model.DAY_GESTURE.VELOCITY_WINDOW;
    gesture.samples = gesture.samples.filter(sample => sample.time >= cutoff);
  }

  function sampledVelocity(gesture, axis) {
    const samples = gesture.samples || [];
    if (samples.length < 2) return 0;
    const first = samples[0];
    const last = samples[samples.length - 1];
    const elapsed = last.time - first.time;
    if (elapsed <= 0 || elapsed > model.DAY_GESTURE.VELOCITY_WINDOW + 1) return 0;
    return (last[axis] - first[axis]) / elapsed;
  }

  function pauseAnimationForPointer(gesture) {
    if (!state.animating && !animation) return;
    const visuals = cachedLevelVisuals();
    const current = copyVisual(currentVisual() || visuals[state.level]);
    const nearest = model.nearestVisualLevel(visuals, current, state.rowCount);
    cancelAnimation();
    state.animating = false;
    state.targetLevel = null;
    gesture.startLevel = nearest;
    gesture.interrupted = true;
    gesture.interruptedVisual = current;
    updateHandle();
  }

  function finishVerticalGesture(gesture, velocityY, { minLevel = LEVEL.WEEK } = {}) {
    if (!state.dragging || !dragContext) {
      if (gesture.interrupted) transitionToLevel(gesture.startLevel, { animate: true, fromVisual: gesture.interruptedVisual });
      return;
    }
    updateDrag(gesture.dy, gesture.motionDirection);
    flushDragNow();
    const context = dragContext;
    const result = model.resolveVerticalGesture({
      startLevel: state.dragStartLevel,
      deltaY: gesture.dy,
      velocityY,
      motionDirection: gesture.motionDirection,
      startPosition: context.startPosition,
      position: appliedVisual.position,
      snapLevel: context.snapLevel,
      visuals: context.visuals,
      fromVisual: context.anchorVisual,
      currentVisual: appliedVisual,
      rows: context.rowCount,
    });
    const from = copyVisual(appliedVisual);
    state.dragging = false;
    dragContext = null;
    const target = Math.max(minLevel, result.targetLevel);
    transitionToLevel(target, { animate: true, fromVisual: from });
  }

  function pointerDown(event) {
    if (!state.mounted) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    if (event.isPrimary === false) {
      cancelActiveGesture();
      return;
    }
    if (pointerGesture || touchPull) {
      cancelActiveGesture();
      return;
    }
    const target = event.target instanceof Element ? event.target : null;
    const now = performance.now();
    const handle = Boolean(target?.closest('.day-cal-handle'));
    const cell = Boolean(target?.closest('.day-cell'));
    pointerGesture = {
      id: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      lastX: event.clientX,
      lastY: event.clientY,
      startTime: now,
      lastTime: now,
      samples: [{ x: event.clientX, y: event.clientY, time: now }],
      motionDirection: 0,
      axis: null,
      handle,
      cell,
      startLevel: state.level,
      dx: 0,
      dy: 0,
      captured: false,
      interrupted: false,
      interruptedVisual: null,
    };
    pauseAnimationForPointer(pointerGesture);
  }

  function pointerMove(event) {
    if (!pointerGesture || event.pointerId !== pointerGesture.id) return;
    const gesture = pointerGesture;
    const now = performance.now();
    recordGestureSample(gesture, event.clientX, event.clientY, now);
    const dx = gesture.dx;
    const dy = gesture.dy;

    if (!gesture.axis) {
      const axis = model.gestureDirection(dx, dy);
      if (!axis) return;
      if (axis === 'vertical' && state.degraded && !gesture.handle) {
        cancelActiveGesture();
        return;
      }
      gesture.axis = axis;
      try {
        element.setPointerCapture(event.pointerId);
        gesture.captured = true;
      } catch {}
      if (axis === 'horizontal') gesture.slide = beginHorizontalSlide(dx < 0 ? 1 : -1);
    }

    if (gesture.axis === 'horizontal') {
      if (event.cancelable) event.preventDefault();
      if (gesture.slide) {
        gesture.slide.move((-dx * gesture.slide.direction) / Math.max(240, element.clientWidth));
      }
      return;
    }

    if (gesture.axis === 'vertical') {
      if (!state.dragging) beginDrag(gesture.startLevel, { fromVisual: gesture.interruptedVisual });
      updateDrag(dy, gesture.motionDirection);
      if (event.cancelable) event.preventDefault();
    }
  }

  function pointerUp(event) {
    if (!pointerGesture || event.pointerId !== pointerGesture.id) return;
    const gesture = pointerGesture;
    pointerGesture = null;
    releasePointer(gesture.id);
    recordGestureSample(gesture, event.clientX, event.clientY, performance.now());
    const velocityY = sampledVelocity(gesture, 'y');
    const velocityX = sampledVelocity(gesture, 'x');
    const dx = gesture.dx;

    if (gesture.axis === 'vertical') {
      suppressNextClick();
      finishVerticalGesture(gesture, velocityY);
      return;
    }
    if (gesture.axis === 'horizontal') {
      suppressNextClick();
      const direction = model.resolveHorizontalSwipe({ deltaX: dx, velocityX });
      if (gesture.slide) {
        const commit = direction !== 0 && direction === gesture.slide.direction;
        gesture.slide.settle(commit);
        if (!commit && gesture.interrupted) transitionToLevel(gesture.startLevel, { animate: true, fromVisual: gesture.interruptedVisual });
      } else if (direction) navigateCalendar(direction);
      else if (gesture.interrupted) transitionToLevel(gesture.startLevel, { animate: true, fromVisual: gesture.interruptedVisual });
      return;
    }
    if (gesture.interrupted) {
      suppressNextClick();
      transitionToLevel(gesture.startLevel, { animate: true, fromVisual: gesture.interruptedVisual });
    }
  }

  function pointerCancel(event) {
    if (!pointerGesture || event.pointerId !== pointerGesture.id) return;
    cancelActiveGesture();
  }

  function lostPointerCapture(event) {
    // Touch targets may implicitly capture first. Their bubbled loss event when
    // capture moves to the calendar is not a loss of the calendar's gesture.
    if (event.target !== element || !pointerGesture || event.pointerId !== pointerGesture.id) return;
    cancelActiveGesture();
  }

  function rootClick(event) {
    if (suppressClick) {
      suppressClick = false;
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    if (target.closest('.day-cal-handle')) { toggleHandle(); return; }
    const cell = target.closest('.day-cell');
    if (!cell || cell.disabled || cell.closest('[inert]')) return;
    const date = cell.dataset.date;
    const selection = model.selectionForCell(date);
    state.browseMonth = selection.browseMonth;
    onSelectDate(date);
    ensureGrid();
    update();
  }

  function viewportChanged() {
    scheduleLayout();
  }

  function scheduleLayout() {
    if (!state.mounted || layoutFrame != null) return;
    if (state.dragging || state.animating || motion?.isActive() || document.querySelector('dialog[open]')) {
      pendingLayout = true;
      return;
    }
    if (element.offsetParent === null) return;
    layoutFrame = requestAnimationFrame(() => {
      layoutFrame = null;
      measureAndApplyLayout();
    });
  }

  function readPx(style, name, fallback) {
    const value = parseFloat(style.getPropertyValue(name));
    return Number.isFinite(value) ? value : fallback;
  }

  function measureMetrics() {
    cacheAgendaGeometry();
    const style = getComputedStyle(element);
    const host = element.parentElement;
    const viewportHeight = window.visualViewport?.height || window.innerHeight;
    const rootRect = element.getBoundingClientRect();
    const panelTop = Math.max(0, rootRect.top);
    const nav = document.querySelector('.bottom-nav');
    const bottomOverlap = nav ? Math.max(0, nav.getBoundingClientRect().height) : 0;
    // The fixed custom property remains the normal budget gap even while the
    // committed fullscreen class sets the host's actual gap to zero.
    const regionGap = readPx(getComputedStyle(host), '--day-region-gap', 16);
    const panel = document.getElementById('day-panel');
    const summary = panel?.querySelector('.day-heading');
    const panelStyle = panel ? getComputedStyle(panel) : null;
    const summaryHeight = (summary?.getBoundingClientRect().height || 0)
      + (panelStyle ? ['padding-top', 'padding-bottom', 'border-top-width', 'border-bottom-width'].reduce((total, name) => total + readPx(panelStyle, name, 0), 0) : 0)
      + (summary ? readPx(getComputedStyle(summary), 'margin-bottom', 0) : 0);
    const agendaCards = document.querySelectorAll('#agenda .event-card');
    const firstCardHeight = agendaCards[0]?.getBoundingClientRect().height || 0;
    const listPreviewHeight = Math.max(DAY_LIST_PREVIEW_MIN, firstCardHeight + DAY_LIST_PREVIEW_NEXT + 12);
    const weekdays = element.querySelector('.day-cal-weekdays');
    const handle = element.querySelector('.day-cal-handle');
    const gap = readPx(style, 'row-gap', 0);
    const borderTop = readPx(style, 'border-top-width', 0);
    const borderBottom = readPx(style, 'border-bottom-width', 0);
    const paddingTop = readPx(style, 'padding-top', 0);
    const paddingBottom = readPx(style, 'padding-bottom', 0);
    const chromeHeight = (weekdays?.offsetHeight || 0) + (handle?.offsetHeight || 0)
      + paddingTop + paddingBottom + borderTop + borderBottom + gap * 2;
    const cellPaddingX = readPx(style, '--day-cell-pad-x', 0);
    const viewportWidth = viewportNode?.clientWidth || 0;
    const sampleCell = trackNode?.querySelector('.day-cell');
    const sampleTop = sampleCell?.querySelector('.day-cell-top');
    const sampleLunar = sampleCell?.querySelector('.day-cell-lunar');
    const cellWidth = sampleCell ? sampleCell.getBoundingClientRect().width : viewportWidth / 7;
    const numberNode = trackNode?.querySelector('.day-cell-number');
    const fontSize = numberNode ? parseFloat(getComputedStyle(numberNode).fontSize) : readPx(style, '--day-date-font', model.DAY_LAYOUT.FONT_SIZE);
    const measuredDateRowHeight = sampleTop ? sampleTop.getBoundingClientRect().height : 0;
    const measuredLunarRowHeight = sampleLunar ? sampleLunar.getBoundingClientRect().height : 0;
    const lunarFontSize = sampleLunar ? parseFloat(getComputedStyle(sampleLunar).fontSize) : readPx(style, '--day-lunar-font', model.DAY_LAYOUT.LUNAR_FONT_SIZE);
    return {
      viewportHeight,
      panelTop,
      bottomOverlap,
      regionGap,
      hostHeight: host.clientHeight,
      summaryHeight,
      listPreviewHeight,
      chromeHeight,
      cellWidth,
      measuredDateRowHeight,
      measuredLunarRowHeight,
      fontSize,
      lunarFontSize,
      dateLunarGap: readPx(style, '--day-date-lunar-gap', model.DAY_LAYOUT.DATE_LUNAR_GAP),
      markerSize: readPx(style, '--day-marker-size', model.DAY_LAYOUT.MARKER_SIZE),
      markerGap: readPx(style, '--day-marker-gap', model.DAY_LAYOUT.MARKER_GAP),
      markerRowGap: readPx(style, '--day-marker-row-gap', model.DAY_LAYOUT.MARKER_GAP),
      minMarkerGap: readPx(style, '--day-marker-gap-min', model.DAY_LAYOUT.MARKER_GAP_MIN),
      dateMarkerGap: readPx(style, '--day-date-marker-gap', model.DAY_LAYOUT.DATE_MARKER_GAP),
      markerBottom: readPx(style, '--day-marker-bottom', model.DAY_LAYOUT.MARKER_BOTTOM),
      cellPaddingY: readPx(style, '--day-cell-pad-y', model.DAY_LAYOUT.CELL_PADDING_Y),
      cellPaddingX,
      rowHeightWeek: readPx(style, '--day-row-week', model.DAY_LAYOUT.ROW_WEEK),
      rowHeightCompact: readPx(style, '--day-row-compact', model.DAY_LAYOUT.ROW_COMPACT),
      rowHeight4: readPx(style, '--day-row-4', model.DAY_LAYOUT.ROW_4),
      rowHeight8: readPx(style, '--day-row-8', model.DAY_LAYOUT.ROW_8),
      rows: state.rowCount,
      currentSlotCount: state.slotCount,
    };
  }

  function applyLayout(layout) {
    const previousSlotCount = state.slotCount;
    const markerLayout = layout.fullscreenLayout;
    state.layout = layout;
    // Occupancy markers are painted only for the third stage (including its
    // animated interval), so their density always comes from the full budget.
    state.slotCount = markerLayout.slotCount;
    element.dataset.slotCount = String(markerLayout.slotCount);
    element.style.setProperty('--day-marker-gap-used', `${markerLayout.markerGap}px`);
    element.style.setProperty('--day-marker-row-gap-used', `${markerLayout.markerRowGap}px`);
    element.style.setProperty('--day-marker-size-used', `${markerLayout.markerSize}px`);
    element.style.setProperty('--day-marker-box', `${markerLayout.markerBox}px`);
    element.style.setProperty('--day-marker-columns', String(markerLayout.markerColumns));
    if (previousSlotCount !== markerLayout.slotCount) lastPaintKey = '';
    if (!state.dragging && !state.animating) {
      applyVisual(visualForLevel(state.level));
      if (state.level !== LEVEL.WEEK && state.degraded) positionMonthScroll();
      else if (viewportNode && state.level === LEVEL.WEEK) viewportNode.scrollTop = 0;
      syncCommittedLevel();
    }
    onLayoutChange(layout);
  }

  function measureAndApplyLayout() {
    if (!state.mounted || !trackNode || document.querySelector('dialog[open]')) return;
    if (state.dragging || state.animating || motion?.isActive()) {
      pendingLayout = true;
      return;
    }
    if (element.offsetParent === null) return;
    pendingLayout = false;
    const metrics = measureMetrics();
    const normalLayout = model.computeOccupancyLayout({
      ...metrics,
      availableHeight: Math.max(0, metrics.hostHeight - metrics.regionGap),
      reserveAgenda: true,
      fillAvailable: false,
      currentSlotCount: state.layout?.normalLayout?.slotCount ?? metrics.currentSlotCount,
    });
    const fullscreenLayout = model.computeOccupancyLayout({
      ...metrics,
      availableHeight: metrics.hostHeight,
      reserveAgenda: false,
      fillAvailable: true,
      currentSlotCount: state.layout?.fullscreenLayout?.slotCount ?? metrics.currentSlotCount,
    });
    const layout = { normalLayout, fullscreenLayout };
    state.hostHeight = metrics.hostHeight;
    state.chromeHeight = metrics.chromeHeight;
    state.heightConstrained = metrics.hostHeight < metrics.chromeHeight + model.DAY_LAYOUT.ROW_COMPACT;
    const stageVisuals = [LEVEL.WEEK, LEVEL.MONTH_COMPACT, LEVEL.MONTH_OCCUPANCY]
      .map(level => visualForLevel(level, layout));
    const nextKey = [
      metrics.hostHeight, metrics.chromeHeight, metrics.regionGap, state.rowCount, state.heightConstrained,
      normalLayout.slotCount, normalLayout.rowHeight, normalLayout.rowHeightCompact, normalLayout.degraded,
      normalLayout.gridBudget, normalLayout.calendarBudget, normalLayout.dayReserve,
      normalLayout.markerGap, normalLayout.markerColumns, normalLayout.markerSize, normalLayout.fontSize,
      fullscreenLayout.slotCount, fullscreenLayout.rowHeight, fullscreenLayout.minimumRowHeight,
      fullscreenLayout.degraded, fullscreenLayout.gridBudget, fullscreenLayout.calendarBudget,
      fullscreenLayout.dayReserve, fullscreenLayout.markerGap, fullscreenLayout.markerColumns,
      fullscreenLayout.markerRowGap, fullscreenLayout.markerSize, fullscreenLayout.dateContentHeight,
      fullscreenLayout.dateMarkerGap, fullscreenLayout.cellPaddingY, fullscreenLayout.markerBottom,
      ...stageVisuals.map(visual => visual.scrollable),
    ].join('|');
    if (nextKey === lastLayoutKey) return;
    lastLayoutKey = nextKey;
    applyLayout(layout);
    paintGridAfterLayout();
  }

  function paintGridAfterLayout() {
    if (!trackNode) return;
    paintGrid();
  }

  function handleDocumentClose() {
    scheduleLayout();
  }

  function handleVisibility() {
    if (document.hidden) cancelActiveGesture();
  }

  function handleWindowBlur() {
    cancelActiveGesture();
  }

  function handleGlobalPointerDown(event) {
    if (event.isPrimary === false && (pointerGesture || touchPull || state.dragging)) {
      cancelActiveGesture();
    }
  }

  function handleTouchStart(event) {
    if (!state.mounted || state.level >= LEVEL.MONTH_OCCUPANCY) return;
    if (event.touches.length !== 1) {
      if (touchPull) cancelActiveGesture();
      return;
    }
    if (pointerGesture || touchPull) return;
    if (!contentScrollElement || contentScrollElement.scrollTop > 0.5) return;
    const touch = event.touches[0];
    const now = performance.now();
    touchPull = {
      id: touch.identifier,
      startX: touch.clientX,
      startY: touch.clientY,
      lastX: touch.clientX,
      lastY: touch.clientY,
      startTime: now,
      lastTime: now,
      samples: [{ x: touch.clientX, y: touch.clientY, time: now }],
      motionDirection: 0,
      dx: 0,
      dy: 0,
      axis: null,
      active: false,
      startLevel: state.level,
      interrupted: false,
      interruptedVisual: null,
    };
    pauseAnimationForPointer(touchPull);
    contentScrollElement.addEventListener('touchmove', handleTouchMove, { passive: false });
    pullMoveBound = true;
  }

  function removePullMove() {
    if (!pullMoveBound) return;
    contentScrollElement.removeEventListener('touchmove', handleTouchMove);
    pullMoveBound = false;
  }

  function handleTouchMove(event) {
    if (!touchPull) return;
    if (event.touches.length !== 1) {
      cancelActiveGesture();
      return;
    }
    const touch = Array.from(event.touches).find(item => item.identifier === touchPull.id);
    if (!touch) { cancelActiveGesture(); return; }
    recordGestureSample(touchPull, touch.clientX, touch.clientY, performance.now());
    const pull = touchPull;
    if (!pull.active) {
      if (contentScrollElement.scrollTop > 0.5) { dismissTouchPull(); return; }
      const axis = model.gestureDirection(pull.dx, pull.dy);
      if (!axis) return;
      // Native horizontal gestures, clicks and upward/mid-list scrolling keep
      // ownership. Only a clear downward vertical pull is claimed.
      if (axis !== 'vertical' || pull.dy <= 0) { dismissTouchPull(); return; }
      pull.axis = axis;
      pull.active = true;
      beginDrag(pull.startLevel, { fromVisual: pull.interruptedVisual });
    }
    updateDrag(pull.dy, pull.motionDirection);
    if (event.cancelable) event.preventDefault();
  }

  function suppressNextContentClick() {
    suppressContentClick = true;
    clearTimeout(contentSuppressTimer);
    contentSuppressTimer = setTimeout(() => { suppressContentClick = false; }, 0);
  }

  function handleContentClick(event) {
    if (!suppressContentClick) return;
    suppressContentClick = false;
    event.preventDefault();
    event.stopPropagation();
  }

  function handleTouchEnd(event) {
    removePullMove();
    if (!touchPull) return;
    const pull = touchPull;
    const touch = Array.from(event.changedTouches || []).find(item => item.identifier === pull.id);
    if (touch) recordGestureSample(pull, touch.clientX, touch.clientY, performance.now());
    touchPull = null;
    if (!pull.active) {
      if (pull.interrupted) transitionToLevel(pull.startLevel, { fromVisual: pull.interruptedVisual });
      return;
    }
    suppressNextContentClick();
    finishVerticalGesture(pull, sampledVelocity(pull, 'y'), { minLevel: pull.startLevel });
  }

  function handleTouchCancel() {
    removePullMove();
    if (!touchPull) return;
    cancelActiveGesture();
  }

  function dismissTouchPull() {
    const pull = touchPull;
    touchPull = null;
    removePullMove();
    if (pull?.interrupted) transitionToLevel(pull.startLevel, { fromVisual: pull.interruptedVisual });
  }

  function mount({ preserveBrowseMonth = false } = {}) {
    if (state.mounted) return;
    ensureDom();
    state.mounted = true;
    state.animating = false;
    state.targetLevel = null;
    state.dragging = false;
    cancelAnimation();
    // Settings returns to the same browsed month. Other entries anchor to the
    // selected date; all entries preserve the session's expansion level.
    if (!preserveBrowseMonth) state.browseMonth = model.monthKey(getSelectedDate());
    state.gridMonth = '';
    lastPaintKey = '';
    setVisualLevel(state.level);
    cacheAgendaGeometry();
    bindEvents();
    update();
    scheduleLayout();
  }

  function bindEvents() {
    bound(element, 'pointerdown', pointerDown);
    bound(element, 'pointermove', pointerMove);
    bound(element, 'pointerup', pointerUp);
    bound(element, 'pointercancel', pointerCancel);
    bound(window, 'pointerup', pointerUp);
    bound(window, 'pointercancel', pointerCancel);
    bound(element, 'lostpointercapture', lostPointerCapture);
    bound(element, 'click', rootClick);
    bound(window, 'resize', viewportChanged);
    bound(window, 'blur', handleWindowBlur);
    bound(document, 'pointerdown', handleGlobalPointerDown, true);
    bound(document, 'visibilitychange', handleVisibility);
    bound(document, 'close', handleDocumentClose, true);
    if (window.visualViewport) bound(window.visualViewport, 'resize', viewportChanged);
    if (typeof ResizeObserver === 'function') {
      resizeObserver = new ResizeObserver(() => scheduleLayout());
      resizeObserver.observe(element);
      for (const selector of ['.day-cal-weekdays', '.day-cal-handle']) {
        const node = element.querySelector(selector);
        if (node) resizeObserver.observe(node);
      }
      if (contentScrollElement) resizeObserver.observe(contentScrollElement);
      const summary = document.getElementById('day-panel')?.querySelector('.day-heading');
      if (summary) resizeObserver.observe(summary);
    }
    if (contentScrollElement) {
      bound(contentScrollElement, 'click', handleContentClick, true);
      bound(contentScrollElement, 'touchstart', handleTouchStart, { passive: true });
      bound(contentScrollElement, 'touchend', handleTouchEnd, { passive: true });
      bound(contentScrollElement, 'touchcancel', handleTouchCancel, { passive: true });
    }
  }

  function unmount() {
    if (!state.mounted) return;
    cancelActiveGesture();
    cancelAnimation();
    state.animating = false;
    state.dragging = false;
    if (layoutFrame != null) {
      cancelAnimationFrame(layoutFrame);
      layoutFrame = null;
    }
    if (resizeObserver) {
      resizeObserver.disconnect();
      resizeObserver = null;
    }
    clearMountedListeners();
    removePullMove();
    clearTimeout(suppressTimer);
    clearTimeout(contentSuppressTimer);
    suppressClick = false;
    suppressContentClick = false;
    pointerGesture = null;
    touchPull = null;
    dragContext = null;
    if (dragFrame != null) cancelAnimationFrame(dragFrame);
    dragFrame = null;
    state.mounted = false;
    syncCommittedLevel();
    pendingUpdate = false;
    pendingLayout = false;
  }

  function destroy() {
    unmount();
    state.mounted = false;
    syncCommittedLevel();
    cancelAnimation();
    if (trackNode) trackNode.replaceChildren();
    rows = [];
    cellNodes = new Map();
    slotsCache = new Map();
    if (element) element.replaceChildren();
    built = false;
    titleNode = viewportNode = trackNode = handleNode = statusNode = null;
    appliedVisual = null;
    agendaGeometry = null;
  }

  function update() {
    if (!built) return;
    if (state.dragging || state.animating) {
      pendingUpdate = true;
      return;
    }
    const previousMonth = state.gridMonth;
    ensureGrid();
    paintGrid();
    updateTitle();
    updateHandle();
    const visual = visualForLevel(state.level);
    if (visual.scrollable && previousMonth === state.gridMonth && lastPositionDate === getSelectedDate()) {
      visual.scrollTop = Math.min(Math.max(0, state.rowCount * visual.rowHeight - visual.viewportHeight), viewportNode.scrollTop);
    }
    applyVisual(visual);
    lastPositionDate = getSelectedDate();
    syncCommittedLevel();
    applyRowInert();
    scheduleLayout();
  }

  function onTodayChanged() {
    state.browseMonth = model.monthKey(getSelectedDate());
    update();
  }

  function getState() {
    return { ...state };
  }

  function isInteracting() {
    return Boolean(state.dragging || state.animating || pointerGesture || touchPull?.active);
  }

  return {
    mount,
    unmount,
    destroy,
    update,
    resize: scheduleLayout,
    refreshLayout: scheduleLayout,
    setLevel,
    onTodayChanged,
    cancelGesture: cancelActiveGesture,
    isInteracting,
    getState,
  };
}

export default createDayCalendar;
