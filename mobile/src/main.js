import { App } from '@capacitor/app';
import dates from '../../app/calendar.js';
import lunar from '../../app/lunar.js';
import holidays from '../../app/holidays.js';
import theme from '../../app/theme.js';
import countdownRules from '../../app/countdown.js';
import icons from '../../app/ui/icons.js';
import selectors from '../../app/task-selectors.js';
import calendarEntryRules from '../../app/calendar-entries.js';
import repositoryModule from '../repository.cjs';
import backupModule from '../../app/core/backup.cjs';
import { createStorage, native, saveBackup, setNativeAppearance } from './storage.js';
import { applySurfaces, currentAppearance, pageMode } from './appearance.js';
import { createDayCalendar } from './day-calendar.js';
import demoData from './demo-data.cjs';

const { MobileRepository } = repositoryModule;
const { MAX_BACKUP_BYTES } = backupModule;
const repository = new MobileRepository(createStorage());
const $ = id => document.getElementById(id);
const clock = () => new Date();
const clone = value => structuredClone(value);
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const prefersReducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
const pad2 = value => String(value).padStart(2, '0');
const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const WEEKDAYS_LONG = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
const WEEKDAYS_SHORT = ['一', '二', '三', '四', '五', '六', '日'];
const WEEK_BASE_HOUR_HEIGHTS = { mobile: 32, wide: 48 };
const WEEK_ZOOM_MIN = 0.55;
const WEEK_ZOOM_MAX = 2.2;
const WEEK_ZOOM_DENSE_BELOW = 24;
const EVENT_CLIPBOARD_KEY = 'calender-event-clipboard';
const DAY_CLIPBOARD_KEY = 'calender-day-clipboard';

function readStored(key, allowed, fallback) {
  try {
    const value = localStorage.getItem(key);
    return allowed.includes(value) ? value : fallback;
  } catch { return fallback; }
}
function writeStored(key, value) {
  try { localStorage.setItem(key, value); } catch {}
}
function readStoredNumber(key, min, max, fallback) {
  try {
    const value = Number(localStorage.getItem(key));
    return Number.isFinite(value) && value >= min && value <= max ? value : fallback;
  } catch { return fallback; }
}
function initialWeekZoom() {
  const stored = readStoredNumber('calender-week-zoom', WEEK_ZOOM_MIN, WEEK_ZOOM_MAX, null);
  if (stored !== null) return stored;
  const legacy = readStored('calender-week-density', ['compact', 'standard', 'relaxed'], 'standard');
  return legacy === 'compact' ? 0.8 : legacy === 'relaxed' ? 1.4 : 1;
}
function localDate(value = new Date()) { return dates.dateKey(value); }

let now = clock();
let todayStr = localDate(now);
const state = {
  page: 'calendar',
  calendarView: readStored('calender-calendar-view', ['day', 'week', 'month', 'year'], 'month'),
  weekZoom: initialWeekZoom(),
  planView: readStored('calender-plan-view', ['day', 'week', 'month'], 'day'),
  selectedDate: todayStr,
  monthDate: todayStr,
  taskView: 'all',
  taskCategory: null,
  taskSort: 'due',
  taskSearch: '',
  taskCollapsed: new Set(),
  recentCollapsed: false,
  poolExpanded: false,
  weekAutoPosition: false,
  scroll: { calendar: 0, tasks: 0, plan: 0, settings: 0 },
};
let documents;
let entryIndex = { entries: [], byDate: new Map() };
let entryById = new Map();
let entryVersion = 0;
let busy = false;
let undoAction;
let toastTimer;
let editing;
let labelTimer;
const labelIndex = new Map();
let pendingCountdownDelete = null;
let timelineScroll = new Map();
let eventClipboard = readEventClipboard();
let dayClipboard = readDayClipboard();
let lunarPicker;
let categoryManager;
let countdownEditing;
let countdownColorTouched = false;
let countdownExpanded = false;
let clockTimer;
let weekScrollContext;
let weekZoomSettleTimer = 0;
let weekTextHeight = 0;
let weekTimelineVisible = false;
const weekScrollMemory = new Map();
let dayCalendar;
let mobileDayLayoutActive = false;
let mobileDayPanelAnchor = null;
let mobileDayCountdownAnchor = null;
let weekTasksAnchor = null;
let mobileDaySavedWindowScroll = 0;
let settingsReturnPage = 'calendar';
let pageHeaderKey = '';
let pageHeaderMoves = [];
let dayScrollRestoreFrame = null;
let lastDayContentKey = null;
let renderedAgendaVersion = -1;
let renderedAgendaDate = '';
const dayScrollMemory = new Map();

// Only the computer preview includes this block; APK builds remove it.
let restorePreviewView = () => null;
if (__CALENDER_PREVIEW__) {
  const PREVIEW_VIEW_KEY = 'calender-preview-view';
  document.addEventListener('calender:preview-reload', () => {
    try {
      sessionStorage.setItem(PREVIEW_VIEW_KEY, JSON.stringify({
        page: state.page, selectedDate: state.selectedDate, monthDate: state.monthDate,
        settingsReturnPage,
        calendarView: state.calendarView, weekZoom: state.weekZoom, planView: state.planView,
        filter: state.taskView, category: state.taskCategory, sort: state.taskSort,
        search: $('task-search').value, scroll: window.scrollY,
        collapsed: [...state.taskCollapsed], recentCollapsed: state.recentCollapsed,
      }));
    } catch {}
  });
  restorePreviewView = () => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(PREVIEW_VIEW_KEY) || 'null');
      sessionStorage.removeItem(PREVIEW_VIEW_KEY);
      if (!saved) return null;
      const validDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && dates.shiftDay(value, 0) === value;
      if (validDate(saved.selectedDate)) state.selectedDate = saved.selectedDate;
      if (validDate(saved.monthDate)) state.monthDate = saved.monthDate;
      if (['calendar', 'tasks', 'plan', 'settings'].includes(saved.page)) state.page = saved.page;
      if (['calendar', 'tasks', 'plan'].includes(saved.settingsReturnPage)) settingsReturnPage = saved.settingsReturnPage;
      if (['day', 'week', 'month', 'year'].includes(saved.calendarView)) state.calendarView = saved.calendarView;
      if (typeof saved.weekZoom === 'number' && saved.weekZoom >= WEEK_ZOOM_MIN && saved.weekZoom <= WEEK_ZOOM_MAX) state.weekZoom = saved.weekZoom;
      if (['day', 'week', 'month'].includes(saved.planView)) state.planView = saved.planView;
      if (['all', 'upcoming', 'important', 'undated', 'completed'].includes(saved.filter)) state.taskView = saved.filter;
      if (saved.category === null || typeof saved.category === 'string') state.taskCategory = saved.category;
      if (['due', 'newest', 'important'].includes(saved.sort)) state.taskSort = saved.sort;
      if (Array.isArray(saved.collapsed)) state.taskCollapsed = new Set(saved.collapsed.filter(value => typeof value === 'string'));
      if (typeof saved.recentCollapsed === 'boolean') state.recentCollapsed = saved.recentCollapsed;
      $('task-search').value = typeof saved.search === 'string' ? saved.search.slice(0, 200) : '';
      state.taskSearch = $('task-search').value;
      return saved;
    } catch { return null; }
  };
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
function icon(name, className = '') {
  return icons.svg(name, className);
}
function button(className, label, iconName) {
  const node = el('button', className);
  node.type = 'button';
  if (label) {
    node.setAttribute('aria-label', label);
    node.title = label;
  }
  if (iconName) node.innerHTML = icon(iconName);
  return node;
}
function iconSpan(name, className = '') {
  const holder = el('span');
  holder.innerHTML = icons.svg(name, className);
  return holder.firstElementChild || holder;
}
function show(elOrId, visible = true) {
  const node = typeof elOrId === 'string' ? $(elOrId) : elOrId;
  if (node) node.hidden = !visible;
}
function validDate(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && dates.shiftDay(value, 0) === value;
}
function weekday(date, long = false) {
  return (long ? WEEKDAYS_LONG : WEEKDAYS)[new Date(`${date}T12:00:00`).getDay()];
}
function formatDateShort(date) {
  if (!date) return '';
  return `${Number(date.slice(5, 7))}月${Number(date.slice(8, 10))}日`;
}
function formatDateFull(date) {
  if (!date) return '';
  return `${date.slice(0, 4)}年${Number(date.slice(5, 7))}月${Number(date.slice(8, 10))}日`;
}
function dateHeading(date) {
  return `${formatDateShort(date)} · ${weekday(date)}`;
}
function lunarText(date) {
  return (lunar.getLabels(date) || []).map(label => label.text).join('、');
}
function isWeekend(date) {
  const day = new Date(`${date}T12:00:00`).getDay();
  return day === 0 || day === 6;
}
function timeMinutes(value) {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(typeof value === 'string' ? value : '');
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}
function currentMinutes() {
  return now.getHours() * 60 + now.getMinutes();
}
function normalizeHex(value) {
  if (typeof value !== 'string') return null;
  const match = /^#?([0-9a-f]{6})$/i.exec(value.trim());
  return match ? `#${match[1].toLowerCase()}` : null;
}
function durationLabel(minutes) {
  if (!minutes) return '0 分钟';
  const hours = Math.floor(minutes / 60), rest = minutes % 60;
  if (!hours) return `${rest} 分钟`;
  return rest ? `${hours} 小时 ${rest} 分钟` : `${hours} 小时`;
}
function cssColor(value) {
  const text = String(value || '').trim().toLowerCase();
  let match = /^#([0-9a-f]{6})$/.exec(text);
  if (match) return [0, 2, 4].map(index => parseInt(match[1].slice(index, index + 2), 16));
  match = /^rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/.exec(text);
  if (match) return [Number(match[1]), Number(match[2]), Number(match[3])];
  return null;
}

/* ---------- Appearance ---------- */

function paintThemeControls(color) {
  $('theme-color').value = color;
  for (const node of $('theme-palette').children) node.setAttribute('aria-pressed', String(node.value === color));
}
function paintColorMode(mode) {
  for (const node of $('color-mode').children) node.setAttribute('aria-pressed', String(node.value === mode));
}
function syncAppearance() {
  applySurfaces(theme.read(), pageMode());
  const computed = getComputedStyle(document.documentElement).getPropertyValue('--canvas').trim();
  const background = normalizeHex(computed) || currentAppearance().background;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta && background) meta.setAttribute('content', background);
  void setNativeAppearance({ mode: pageMode(), background });
  if (documents && state.page === 'calendar' && state.calendarView === 'year') renderCalendar();
}
function initializeAppearance() {
  for (const [name, color] of theme.THEME_PRESETS) {
    const node = button('', name);
    node.value = color;
    node.style.setProperty('--stripe', color);
    node.addEventListener('click', () => chooseTheme(color));
    $('theme-palette').append(node);
  }
  for (const node of $('color-mode').children) {
    node.addEventListener('click', () => {
      const mode = theme.normalizeMode(node.value);
      if (!mode) return;
      theme.saveMode(mode);
    });
  }
  $('theme-color').addEventListener('input', event => chooseTheme(event.target.value));
  document.addEventListener('calender:theme-applied', () => {
    paintThemeControls(theme.read());
    paintColorMode(theme.readMode());
    syncAppearance();
  });
  theme.init();
  paintThemeControls(theme.read());
  paintColorMode(theme.readMode());
  syncAppearance();
}
function chooseTheme(color) {
  const normalized = theme.normalize(color);
  if (!normalized) return;
  theme.save(normalized);
}

/* ---------- Toasts and common state ---------- */

function notify(message, undo) {
  clearTimeout(toastTimer);
  $('toast-message').textContent = message;
  undoAction = typeof undo === 'function' ? undo : null;
  $('undo').hidden = !undoAction;
  $('toast').hidden = false;
  toastTimer = setTimeout(() => { $('toast').hidden = true; undoAction = null; }, undoAction ? 10000 : 5000);
}
function showError(id, error) {
  const node = $(id);
  node.textContent = error?.message || String(error);
  node.hidden = false;
}
/* ---------- Data helpers ---------- */

function rebuildEntries() {
  entryVersion++;
  if (!documents) { entryIndex = { entries: [], byDate: new Map() }; entryById = new Map(); return; }
  entryIndex = calendarEntryRules.buildCalendarEntries({
    events: documents.events.events, tasks: documents.tasks.tasks,
    eventCategories: documents.events.categories, taskCategories: documents.tasks.categories,
  });
  entryById = new Map(entryIndex.entries.map(entry => [entry.id, entry]));
}
function dayEntries(date) { return entryIndex.byDate.get(date) || []; }
function findTask(id) { return documents?.tasks.tasks.find(task => task.id === id); }
function findEvent(id) { return documents?.events.events.find(event => event.id === id); }
function taskCategory(id) {
  if (!id) return selectors.UNCATEGORIZED;
  return documents?.tasks.categories.find(category => category.id === id) || selectors.UNCATEGORIZED;
}
function eventCategory(item) {
  const categories = documents?.events.categories || [];
  const id = dates.categoryId(item, categories);
  return categories.find(category => category.id === id) || categories[0] || null;
}
function categoryById(kind, id) {
  return (documents?.[kind]?.categories || []).find(category => category.id === id);
}
function countdownItems() {
  return documents?.countdowns?.items || [];
}
function countdownDateInfo(item) {
  if (item.dateCalendar === 'lunar') {
    const info = lunar.getLunar(item.date);
    if (info) {
      return {
        listLabel: `农历 ${info.year}年${info.monthName}${info.dayName}`,
        summaryLabel: `农历 ${info.monthName}${info.dayName}`,
        startLabel: `公历起始 ${formatDateFull(item.date)}`,
        lunar: true,
      };
    }
  }
  return { listLabel: formatDateFull(item.date), summaryLabel: formatDateFull(item.date), startLabel: '', lunar: false };
}
function countdownNextLabel(item, referenceDate = todayStr) {
  const occurrence = countdownRules.occurrence(item, referenceDate);
  return occurrence && occurrence !== item.date ? `下次 ${formatDateFull(occurrence)}` : '';
}
function paintCountdownColor(card, item) {
  card.style.setProperty('--item-color', normalizeHex(item.color) || 'var(--line)');
}

/* ---------- Page and navigation ---------- */

function syncPageHeader() {
  const compact = window.matchMedia('(max-width: 839.98px)').matches;
  const week = isMobileWeekPageActive();
  const calendarWeek = state.page === 'calendar' && state.calendarView === 'week';
  const key = (compact ? state.page : 'wide') + (calendarWeek ? ':week' : '');
  if (key !== pageHeaderKey) {
    for (const { node, anchor } of pageHeaderMoves) anchor.replaceWith(node);
    pageHeaderMoves = [];
    const move = (id, target) => {
      const node = $(id);
      const anchor = document.createComment(`header-home:${id}`);
      node.replaceWith(anchor);
      target.append(node);
      pageHeaderMoves.push({ node, anchor });
    };
    if (compact && state.page === 'tasks') move('add-task', $('page-header-action'));
    if (compact && state.page === 'plan') move('add-plan-task', $('page-header-action'));
    if (week) move('add-event', $('page-header-action'));
    if (compact && state.page === 'settings') {
      move('settings-back', $('page-header-slot'));
      $('page-header-slot').prepend($('settings-back'));
    }
    pageHeaderKey = key;
  }
  document.body.classList.toggle('unified-mobile-header', compact);
  document.documentElement.classList.toggle('week-view-compact', week);
  document.body.classList.toggle('week-view-compact', week);
  const day = state.page === 'calendar' && state.calendarView === 'day';
  $('page-header-slot').hidden = !compact || day;
  const title = week ? `${Number(state.selectedDate.slice(5, 7))}月`
    : state.page === 'calendar' ? $('month-title').textContent
    : state.page === 'plan' ? $('plan-title').textContent
      : state.page === 'tasks' ? '任务' : '设置';
  $('page-header-title').textContent = title || '日历';
  $('page-header-title').setAttribute('aria-label', week ? `${formatDateFull(state.selectedDate)}所在周` : title || '日历');
  $('page-header-title').classList.toggle('is-long', (title || '').length > 12);
  $('calendar-legend-toggle').hidden = state.page !== 'calendar';
  if (state.page !== 'calendar') {
    $('calendar-legend-help').hidden = true;
    $('calendar-legend-toggle').setAttribute('aria-expanded', 'false');
  }
}

function applyPageVisibility() {
  for (const page of ['calendar', 'tasks', 'plan', 'settings']) $(`${page}-page`).hidden = page !== state.page;
  for (const node of document.querySelectorAll('[data-page]')) {
    const currentPage = node.closest('.bottom-nav') && state.page === 'settings' ? settingsReturnPage : state.page;
    if (node.dataset.page === currentPage) node.setAttribute('aria-current', 'page');
    else node.removeAttribute('aria-current');
  }
  $('go-today').hidden = !['calendar', 'plan'].includes(state.page);
  $('calendar-view-menu').hidden = state.page !== 'calendar';
  $('app-more-button').hidden = state.page === 'settings';
  syncPageHeader();
}
function switchPage(next) {
  if (state.busy || !['calendar', 'tasks', 'plan', 'settings'].includes(next)) return;
  if (state.page === next) return;
  const preserveBrowseMonth = state.page === 'settings' && next === 'calendar';
  closeAppMoreMenu();
  closeDayMoreMenu();
  if (next === 'settings') settingsReturnPage = state.page;
  if (state.page === 'calendar' && next !== 'calendar') {
    saveWeekScroll();
    saveDayContentScroll();
    if (dayCalendar) dayCalendar.cancelGesture();
    weekTimelineVisible = false;
  }
  state.scroll[state.page] = window.scrollY;
  state.page = next;
  applyPageVisibility();
  syncMobileDayLayout({ preserveBrowseMonth });
  renderCurrentPage();
  if (isMobileDayPageActive()) window.scrollTo(0, 0);
  else requestAnimationFrame(() => window.scrollTo(0, Number(state.scroll[next]) || 0));
}
function renderCurrentPage() {
  if (!documents) return;
  now = clock();
  todayStr = localDate(now);
  paintTodayIcon();
  if (state.page === 'calendar') renderCalendar();
  else if (state.page === 'tasks') renderTasks();
  else if (state.page === 'plan') renderPlan();
  syncPageHeader();
  updateActionAvailability();
}
function goToday() {
  const previousPage = state.page;
  saveDayContentScroll();
  state.selectedDate = todayStr;
  state.monthDate = todayStr;
  if (previousPage === 'plan') { renderPlan(); return; }
  if (state.calendarView === 'week') state.weekAutoPosition = true;
  if (state.calendarView === 'day') dayCalendar?.onTodayChanged();
  if (previousPage !== 'calendar') switchPage('calendar');
  else renderCalendar();
}
function switchCalendarView(view) {
  if (!['day', 'week', 'month', 'year'].includes(view)) return;
  closeAppMoreMenu();
  if (state.calendarView === view) return;
  saveDayContentScroll();
  if (state.calendarView === 'day' && dayCalendar) dayCalendar.cancelGesture();
  state.calendarView = view;
  writeStored('calender-calendar-view', view);
  renderCalendar();
}
async function performMutation(kind, command, options = {}) {
  if (busy) return false;
  busy = true;
  updateActionAvailability();
  try {
    documents = await repository.mutate(kind, command);
    rebuildEntries();
    if (options.animateCompleteId && !prefersReducedMotion()) {
      const card = [...document.querySelectorAll('.task-card')].find(node => node.dataset.id === options.animateCompleteId);
      if (card) {
        card.classList.add('completing');
        await delay(170);
      }
    }
    if (options.render !== false) renderCurrentPage();
    return true;
  } catch (error) {
    if (!options.silent) notify(error.message || String(error));
    return false;
  } finally {
    busy = false;
    updateActionAvailability();
  }
}
function updateActionAvailability() {
  updateCopyPasteButtons();
  updateDayCopyPasteButtons();
}

/* ---------- Calendar heading and navigation ---------- */

function periodNext(offset) {
  if (state.calendarView === 'month') return dates.shiftMonth(state.monthDate, offset);
  if (state.calendarView === 'year') return dates.shiftYear(state.monthDate, offset);
  return dates.shiftDay(state.selectedDate, offset * (state.calendarView === 'week' ? 7 : 1));
}
function navigatePeriod(offset) {
  const next = periodNext(offset);
  if (!next) return;
  if (state.calendarView === 'month' || state.calendarView === 'year') state.monthDate = next;
  else { state.selectedDate = next; state.monthDate = next; }
  if (state.calendarView === 'week') state.weekAutoPosition = true;
  renderCalendar();
}
function selectCalendarDate(date, { anchor = true } = {}) {
  if (!validDate(date)) return;
  const previousWeek = dates.weekDays(state.selectedDate)[0];
  state.selectedDate = date;
  if (anchor) state.monthDate = date;
  if (state.calendarView === 'week') state.weekAutoPosition = previousWeek !== dates.weekDays(date)[0];
  renderCalendar();
}
function paintCalendarHeading() {
  const view = state.calendarView;
  const [year, month] = state.monthDate.split('-').map(Number);
  let title = '', subtitle = '';
  if (view === 'month') {
    title = `${year}年 ${month}月`;
    subtitle = '点击日期查看当天安排';
  } else if (view === 'day') {
    title = dateHeading(state.selectedDate);
    subtitle = lunarText(state.selectedDate) || '当天安排';
  } else if (view === 'week') {
    const week = dates.weekDays(state.selectedDate);
    title = `${formatDateShort(week[0])} – ${formatDateShort(week[6])}`;
    subtitle = `${week[0].slice(0, 4)}年 · 第 ${dates.isoWeekNumber(state.selectedDate)} 周`;
  } else {
    title = `${year}年`;
    subtitle = '按 06:00–22:00 定时安排着色';
  }
  $('month-title').textContent = title;
  $('calendar-subtitle').textContent = subtitle;
  const viewLabels = { day: '日', week: '周', month: '月', year: '年' };
  for (const node of document.querySelectorAll('[data-calendar-view]')) {
    const pressed = node.dataset.calendarView === view;
    node.setAttribute('aria-checked', String(pressed));
  }
  const menuLabel = $('calendar-view-menu-label');
  if (menuLabel) menuLabel.textContent = viewLabels[view] || '月';
  const menuButton = $('calendar-view-menu');
  if (menuButton) menuButton.setAttribute('aria-label', `切换日历视图，当前${viewLabels[view] || '月'}视图`);
  syncPageHeader();
}
function openViewMenu() {
  const button = $('calendar-view-menu');
  const list = $('calendar-view-menu-list');
  if (!button || !list) return;
  list.hidden = false;
  button.setAttribute('aria-expanded', 'true');
}
function closeAppMoreMenu({ focus = false } = {}) {
  $('app-more-menu').hidden = true;
  $('app-more-button').setAttribute('aria-expanded', 'false');
  closeViewMenu();
  if (focus) $('app-more-button').focus();
}
function openAppMoreMenu({ focus = false } = {}) {
  closeDayMoreMenu();
  $('app-more-menu').hidden = false;
  $('app-more-button').setAttribute('aria-expanded', 'true');
  if (focus) appMenuButtons()[0]?.focus();
}
function appMenuButtons() {
  return [...$('app-more-menu').querySelectorAll('button')].filter(node => !node.disabled && node.getClientRects().length);
}
function handleAppMenuKeydown(event) {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
  const buttons = appMenuButtons();
  if (!buttons.length) return;
  event.preventDefault();
  const current = buttons.indexOf(document.activeElement);
  const index = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
    : (current + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
  buttons[index].focus();
}
function closeViewMenu() {
  const button = $('calendar-view-menu');
  const list = $('calendar-view-menu-list');
  if (!button || !list) return;
  list.hidden = true;
  button.setAttribute('aria-expanded', 'false');
}
function toggleViewMenu() {
  const list = $('calendar-view-menu-list');
  if (!list) return;
  if (list.hidden) openViewMenu();
  else closeViewMenu();
}
function closeDayMoreMenu() {
  const menu = $('day-more-menu');
  const button = $('day-more-button');
  if (menu) menu.classList.remove('is-open');
  if (button) button.setAttribute('aria-expanded', 'false');
}
function toggleDayMoreMenu() {
  closeAppMoreMenu();
  const menu = $('day-more-menu');
  const button = $('day-more-button');
  if (!menu || !button) return;
  const open = !menu.classList.contains('is-open');
  menu.classList.toggle('is-open', open);
  button.setAttribute('aria-expanded', String(open));
}
function paintCalendarNote(text) { $('calendar-period-note').textContent = text; }

/* ---------- Mobile week view layout ---------- */

function wantsMobileWeekLayout() {
  return state.calendarView === 'week' && window.innerWidth < 840;
}
function isMobileWeekPageActive() { return wantsMobileWeekLayout() && state.page === 'calendar'; }

function syncWeekLayout() {
  const week = state.calendarView === 'week';
  const details = $('week-agenda-details');
  const tasks = $('day-tasks-section');
  if (week && !weekTasksAnchor) {
    weekTasksAnchor = document.createComment('day-tasks-home');
    tasks.replaceWith(weekTasksAnchor);
    details.append(tasks);
  } else if (!week && weekTasksAnchor) {
    weekTasksAnchor.replaceWith(tasks);
    weekTasksAnchor = null;
    details.open = false;
  }
  details.hidden = !week;
  $('calendar-page').classList.toggle('mobile-week-layout', wantsMobileWeekLayout());
}

function syncWeekViewHeight() {
  if (!isMobileWeekPageActive() || document.querySelector('dialog[open]')) return;
  const page = $('calendar-page');
  const viewport = window.visualViewport;
  const top = viewport?.offsetTop || 0;
  const bottom = top + (viewport?.height || window.innerHeight);
  const navTop = document.querySelector('.bottom-nav').getBoundingClientRect().top;
  const available = Math.max(0, Math.min(bottom, navTop) - Math.max(top, page.getBoundingClientRect().top));
  page.style.setProperty('--week-view-height', `${available}px`);
  syncWeekZoomBounds();
}

/* ---------- Mobile day view layout ---------- */

function isNarrowDayViewport() { return window.innerWidth < 840; }
function wantsMobileDayLayout() { return state.calendarView === 'day' && isNarrowDayViewport(); }
function isMobileDayPageActive() { return mobileDayLayoutActive && state.page === 'calendar'; }
function dayScrollKey() { return state.selectedDate; }

function saveDayContentScroll() {
  if (!isMobileDayPageActive()) return;
  // The host may still show the previous date/mode when a new selection is
  // being applied; never record that content under the incoming key.
  if (lastDayContentKey && dayScrollKey() !== lastDayContentKey) return;
  const host = $('day-content-scroll');
  if (!host || host.clientHeight <= 0) return;
  dayScrollMemory.set(dayScrollKey(), host.scrollTop);
}

function restoreDayContentScroll() {
  if (!isMobileDayPageActive()) return;
  const host = $('day-content-scroll');
  if (!host) return;
  const key = dayScrollKey();
  const apply = () => {
    if (!isMobileDayPageActive() || dayScrollKey() !== key) return;
    const saved = dayScrollMemory.get(key);
    host.scrollTop = saved == null ? 0 : saved;
  };
  apply();
  if (dayScrollRestoreFrame) cancelAnimationFrame(dayScrollRestoreFrame);
  dayScrollRestoreFrame = requestAnimationFrame(() => {
    dayScrollRestoreFrame = null;
    if (!isMobileDayPageActive() || dayScrollKey() !== key || !host.isConnected) return;
    if (host.clientHeight <= 0) return;
    const saved = dayScrollMemory.get(key);
    if (saved != null && Math.abs(host.scrollTop - saved) > 1) host.scrollTop = saved;
  });
}

function syncDayViewHeight() {
  if (!mobileDayLayoutActive || state.page !== 'calendar' || document.querySelector('dialog[open]')) return;
  const page = $('calendar-page');
  const visualViewport = window.visualViewport;
  const viewportHeight = visualViewport?.height || window.innerHeight;
  const viewportTop = visualViewport?.offsetTop || 0;
  const rect = page.getBoundingClientRect();
  const navRect = document.querySelector('.bottom-nav')?.getBoundingClientRect();
  const visibleTop = Math.max(rect.top, viewportTop);
  const visibleBottom = Math.min(viewportTop + viewportHeight, navRect?.top ?? (viewportTop + viewportHeight));
  // Header, navigation and their safe-area padding are already represented by
  // the measured boundaries. The usual 8px breathing room yields first to the
  // 44px collapse handle, without forcing a minimum host below navigation.
  const visibleHeight = Math.max(0, visibleBottom - visibleTop);
  const bottomGap = Math.min(8, Math.max(0, visibleHeight - 44));
  const available = Math.max(0, visibleHeight - bottomGap);
  page.style.setProperty('--day-view-height', `${available}px`);
}

function activateMobileDayLayout() {
  if (mobileDayLayoutActive) return;
  const page = $('calendar-page');
  const mobileView = $('mobile-day-view');
  const panel = $('day-panel');
  const manageCountdowns = $('manage-countdowns');
  mobileDayPanelAnchor = document.createComment('day-panel-anchor');
  panel.replaceWith(mobileDayPanelAnchor);
  mobileView.append(panel);
  if (manageCountdowns) {
    mobileDayCountdownAnchor = document.createComment('manage-countdowns-anchor');
    manageCountdowns.replaceWith(mobileDayCountdownAnchor);
    manageCountdowns.className = 'mobile-day-manage-countdowns';
    manageCountdowns.textContent = '特殊日管理';
    $('day-more-menu').append(manageCountdowns);
  }
  mobileDayLayoutActive = true;
  page.classList.add('mobile-day-layout');
  mobileView.hidden = false;
  if (state.page === 'calendar') {
    mobileDaySavedWindowScroll = window.scrollY;
    window.scrollTo(0, 0);
  }
  syncDayViewHeight();
}

function deactivateMobileDayLayout() {
  if (!mobileDayLayoutActive) return;
  closeViewMenu();
  closeDayMoreMenu();
  if (dayCalendar) dayCalendar.unmount();
  const panel = $('day-panel');
  const manageCountdowns = $('manage-countdowns');
  if (mobileDayCountdownAnchor && manageCountdowns) {
    mobileDayCountdownAnchor.replaceWith(manageCountdowns);
    mobileDayCountdownAnchor = null;
    manageCountdowns.className = 'text-button';
    manageCountdowns.textContent = '管理';
  }
  if (mobileDayPanelAnchor) {
    mobileDayPanelAnchor.replaceWith(panel);
    mobileDayPanelAnchor = null;
  }
  $('mobile-day-view').hidden = true;
  $('calendar-page').classList.remove('mobile-day-layout');
  mobileDayLayoutActive = false;
  $('agenda').hidden = false;
  if (state.page === 'calendar') window.scrollTo(0, mobileDaySavedWindowScroll);
}

function syncMobileDayLayout({ preserveBrowseMonth = false } = {}) {
  const wanted = wantsMobileDayLayout();
  if (wanted !== mobileDayLayoutActive) {
    if (wanted) activateMobileDayLayout();
    else deactivateMobileDayLayout();
  }
  const pageActive = mobileDayLayoutActive && state.page === 'calendar';
  document.documentElement.classList.toggle('day-view-compact', pageActive);
  document.body.classList.toggle('day-view-compact', pageActive);
  $('mobile-day-header-info').hidden = !pageActive;
  $('calendar-view-menu').hidden = state.page !== 'calendar';
  syncPageHeader();
  if (pageActive) {
    if (window.scrollY !== 0) window.scrollTo(0, 0);
    if (dayCalendar) dayCalendar.mount({ preserveBrowseMonth });
    paintDayViewHeader();
    syncDayViewHeight();
  } else {
    closeViewMenu();
    closeDayMoreMenu();
    if (dayCalendar) dayCalendar.unmount();
  }
  return wanted;
}

function paintDayViewHeader(month = dayCalendar?.getState().gridMonth || state.selectedDate.slice(0, 7)) {
  if (!mobileDayLayoutActive || state.page !== 'calendar') return;
  const [year, monthNumber] = month.split('-').map(Number);
  $('mobile-day-header-month').textContent = `${monthNumber}月`;
  $('mobile-day-header-month').setAttribute('aria-label', `${year}年${monthNumber}月`);
}

function handleDayCalendarSelect(date) {
  if (!validDate(date)) return;
  saveDayContentScroll();
  state.selectedDate = date;
  state.monthDate = date;
  if (isMobileDayPageActive()) {
    renderDayPanel();
    renderMobileDayContent();
    paintDayViewHeader();
  }
}

function renderMobileDayContent() {
  if (!isMobileDayPageActive()) return;
  $('day-timeline-panel').hidden = true;
  $('agenda').hidden = false;
  $('agenda-empty').hidden = dayEntries(state.selectedDate).length > 0;
  restoreDayContentScroll();
  lastDayContentKey = dayScrollKey();
}

/* ---------- Month view ---------- */

function labelStrip(date, labels) {
  const strip = el('span', 'day-label-strip');
  for (const label of labels) {
    const item = el('span', `day-label${label.kind && label.kind !== 'lunar' ? ' is-festival' : ''}`, label.text);
    strip.append(item);
  }
  strip.style.setProperty('--label-index', String(labelIndex.get(date) || 0));
  return strip;
}
function renderMonth() {
  const [year, month] = state.monthDate.split('-').map(Number);
  let monthCount = 0;
  const cells = dates.monthGrid(year, month).map(day => {
    const entries = day.disabled ? [] : dayEntries(day.date);
    if (day.inMonth && !day.disabled) monthCount += entries.length;
    const labels = day.disabled ? [] : lunar.getLabels(day.date);
    const allDay = entries.filter(entry => entry.allDay);
    const rest = holidays.isRestDay(day.date);
    const makeup = !rest && isWeekend(day.date);
    const node = el('button', 'calendar-day');
    node.type = 'button';
    node.dataset.date = day.date;
    node.dataset.labelCount = String(labels.length);
    node.disabled = day.disabled;
    node.classList.toggle('outside', !day.inMonth);
    node.classList.toggle('today', day.date === todayStr);
    node.classList.toggle('selected', day.date === state.selectedDate);
    node.classList.toggle('rest', rest);
    node.classList.toggle('makeup', makeup);
    node.setAttribute('aria-pressed', String(day.date === state.selectedDate));
    const labelSummary = labels.map(label => label.text).join('、') || '无农历信息';
    const eventCount = entries.filter(entry => entry.entryType === 'event').length;
    const planCount = entries.filter(entry => entry.entryType === 'task').length;
    node.setAttribute('aria-label', `${day.date} ${weekday(day.date, true)}，${makeup ? '调休上班' : rest ? '休息日' : '工作日'}，${labelSummary}，${eventCount} 项日程${planCount ? `，${planCount} 项任务时间计划` : ''}${allDay.length ? `，含 ${allDay.length} 项全天` : ''}`);
    node.append(el('span', 'day-number', String(day.day)));
    const labelsNode = el('span', 'day-labels');
    if (labels.length) labelsNode.append(labelStrip(day.date, labels));
    node.append(labelsNode);
    const marker = el('span', `day-allday-marker${allDay.length ? '' : ' is-empty'}`);
    if (allDay.length) {
      node.style.setProperty('--day-color', allDay[0].color || 'var(--primary)');
      marker.title = `${allDay.length} 项全天`;
    }
    node.append(marker);
    const slots = el('span', 'day-slots');
    for (const slot of dates.daySlots(entries)) {
      const dot = el('span', `day-slot${slot.kind ? ` has-event kind-${slot.kind}` : ''}`);
      if (slot.kind) {
        dot.style.setProperty('--share', String(slot.share));
        dot.style.setProperty('--stripe', slot.event?.color || 'var(--primary)');
      }
      slots.append(dot);
    }
    node.append(slots);
    node.addEventListener('click', () => selectCalendarDate(day.date));
    return node;
  });
  $('month-grid').replaceChildren(...cells);
  paintCalendarNote(`本月 ${monthCount} 项安排`);
  syncLabelTimer();
}
function advanceLabels() {
  if (document.hidden || state.page !== 'calendar' || state.calendarView !== 'month') return;
  for (const node of $('month-grid').children) {
    const count = Number(node.dataset.labelCount);
    if (!(count > 1)) continue;
    const next = ((labelIndex.get(node.dataset.date) || 0) + 1) % count;
    labelIndex.set(node.dataset.date, next);
    node.querySelector('.day-label-strip')?.style.setProperty('--label-index', String(next));
  }
}
function syncLabelTimer() {
  if (!labelTimer) labelTimer = setInterval(advanceLabels, 3000);
}

/* ---------- Shared entry presentation ---------- */

function openEntryEditor(entry) {
  if (!entry) return;
  if (entry.entryType === 'task') {
    const task = findTask(entry.taskId);
    if (task) openEditor('tasks', task);
    return;
  }
  const event = findEvent(entry.id);
  if (event) openEditor('events', event);
}
function entryAriaLabel(entry, action = '编辑') {
  const range = entry.allDay ? '全天' : `${entry.startTime}–${entry.endTime}`;
  return `${action}${entry.entryType === 'task' ? '任务计划' : '日程'}：${entry.title}，${entry.date}，${range}${entry.important ? '，重要' : ''}${entry.location ? `，${entry.location}` : ''}`;
}
function entryButton(entry, className, { showTime = true, compact = false } = {}) {  const node = el('button', className);
  node.type = 'button';
  node.dataset.entryId = entry.id;
  node.style.setProperty('--item-color', entry.color || 'var(--primary)');
  node.classList.toggle('is-task', entry.entryType === 'task');
  const ended = calendarEntryRules.isEndedToday(entry, todayStr, now);
  const ongoing = calendarEntryRules.isOngoingToday(entry, todayStr, now);
  node.classList.toggle('is-ended', ended);
  node.classList.toggle('is-ongoing', ongoing);
  node.classList.toggle('is-compact', compact);
  node.setAttribute('aria-label', `${entryAriaLabel(entry)}${ended ? '，已结束' : ongoing ? '，进行中' : ''}`);
  if (className.includes('allday') || entry.allDay) {
    node.textContent = entry.title;
    node.title = entry.title;
    return node;
  }
  node.append(el('span', 'timeline-event-title', entry.title));
  if (showTime) node.append(el('span', 'timeline-event-time', `${entry.startTime}–${entry.endTime}`));
  return node;
}
function closeWeekEntryDetails() {
  $('week-entry-details').hidden = true;
  $('week-entry-list').replaceChildren();
}

function showWeekEntryDetails(entries) {
  const panel = $('week-entry-details');
  $('week-agenda-details').open = false;
  panel.dataset.selectedDate = state.selectedDate;
  panel.dataset.version = String(entryVersion);
  $('week-entry-date').textContent = dateHeading(entries[0].date);
  $('week-entry-list').replaceChildren(...entries.map(entry => {
    const row = el('article', 'week-entry-row');
    const title = el('h3', '', entry.title);
    const edit = button('text-button', '编辑：' + entry.title);
    edit.textContent = '编辑';
    edit.addEventListener('click', () => {
      closeWeekEntryDetails();
      openEntryEditor(entry);
    });
    const time = entry.allDay ? '全天' : entry.startTime + '–' + entry.endTime;
    row.append(title, edit, el('p', 'muted', time));
    if (entry.location) row.append(el('p', 'muted', entry.location));
    return row;
  }));
  panel.hidden = false;
  panel.scrollTop = 0;
  $('week-entry-close').focus({ preventScroll: true });
}

function weekEntryButton(entries, className) {
  const first = entries[0];
  const node = button(className, entries.map(entry => entryAriaLabel(entry, '查看')).join('；'));
  node.style.setProperty('--item-color', first.color || 'var(--primary)');
  node.addEventListener('click', () => showWeekEntryDetails(entries));
  return node;
}

// The shared layout assigns the same column count to a connected run of events.
function appendWeekEvents(column, entries, hourHeight, dayWidth) {
  const items = dates.layoutWeekEvents(entries, 24 * 60 / hourHeight);
  const gap = 2;
  for (let i = 0; i < items.length;) {
    const first = items[i++];
    let end = first.displayEnd;
    const group = [first.event];
    const merge = first.columns > 1 && dayWidth / first.columns - 2 * gap - 6 < 24;
    while (merge && i < items.length && items[i].displayStart < end) {
      const next = items[i++];
      group.push(next.event);
      end = Math.max(end, next.displayEnd);
    }
    const columns = merge ? 1 : first.columns;
    const node = weekEntryButton(group, 'week-event');
    node.style.top = `calc(${first.displayStart} / 60 * var(--week-hour-height))`;
    node.style.height = `calc(${end - first.displayStart} / 60 * var(--week-hour-height))`;
    node.style.left = 'calc(' + (merge ? 0 : first.column / columns * 100) + '% + ' + gap + 'px)';
    node.style.width = 'calc(' + 100 / columns + '% - ' + gap * 2 + 'px)';
    node.dataset.minutes = String(end - first.displayStart);
    const title = el('span', 'week-event-name', first.event.title);
    node.append(title);
    if (merge) {
      node.classList.add('is-group');
      node.dataset.merge = '1';
      node.append(el('span', 'week-event-meta', '共' + group.length + '项'));
    } else if (first.event.location) {
      node.append(el('span', 'week-event-meta', first.event.location));
    }
    paintWeekEventText(node, (end - first.displayStart) * hourHeight / 60);
    column.append(node);
  }
}

function eventCard(entry) {
  const taskEntry = entry.entryType === 'task';
  const ended = calendarEntryRules.isEndedToday(entry, todayStr, now);
  const ongoing = calendarEntryRules.isOngoingToday(entry, todayStr, now);
  const card = el('article', `event-card${entry.important ? ' important' : ''}${ended ? ' is-ended' : ''}${ongoing ? ' is-ongoing' : ''}`);
  card.dataset.id = entry.id;
  card.style.setProperty('--item-color', entry.color || 'var(--primary)');
  const time = el('span', 'event-time');
  if (entry.allDay) time.append(el('span', 'all-day-text', '全天'));
  else {
    time.append(document.createTextNode(entry.startTime));
    time.append(el('small', '', entry.endTime));
  }
  const body = el('button', 'record-body');
  body.type = 'button';
  body.setAttribute('aria-label', `${taskEntry ? '编辑任务计划' : '编辑日程'}：${entry.title}`);
  const title = el('span', 'record-title');
  if (entry.important) {
    const mark = el('span', 'important-mark');
    mark.setAttribute('aria-hidden', 'true');
    title.append(mark);
  }
  title.append(document.createTextNode(entry.title));
  const main = el('span', 'record-main');
  main.append(title);
  if (entry.location) main.append(el('span', 'record-meta', entry.location));
  body.append(time, main);
  body.addEventListener('click', () => openEntryEditor(entry));
  card.append(body);
  return card;
}

/* ---------- Day panel ---------- */

function sortPlannedTasks(tasks) {
  return [...tasks].sort((a, b) => Number(a.completed) - Number(b.completed) ||
    (a.plannedStartTime || '99:99').localeCompare(b.plannedStartTime || '99:99') ||
    (a.dueDate || '9999-12-31').localeCompare(b.dueDate || '9999-12-31') ||
    Number(Boolean(b.important)) - Number(Boolean(a.important)) ||
    String(b.createdAt).localeCompare(String(a.createdAt)));
}
function renderDayPanel() {
  const date = state.selectedDate;
  const planned = documents.tasks.tasks.filter(task => task.plannedDate === date);
  $('day-tasks').replaceChildren(...sortPlannedTasks(planned).map(task => taskCard(task, { planDate: date })));
  $('day-tasks-empty').hidden = planned.length > 0;
  if (state.calendarView === 'week') {
    $('week-agenda-summary').textContent = formatDateShort(date) + ' · ' + planned.length + ' 项';
    return;
  }
  const entries = dayEntries(date);
  $('day-title').textContent = dateHeading(date);
  $('day-subtitle').textContent = `${entries.length} 项安排`;
  $('agenda').replaceChildren(...entries.map(eventCard));
  $('agenda-empty').hidden = entries.length > 0;
  updateDayCopyPasteButtons();
  renderDayCountdownSummary();
  paintDayViewHeader();
  renderedAgendaVersion = entryVersion;
  renderedAgendaDate = date;
}

/* ---------- Day timeline and week view ---------- */

function renderTimeline(container, date) {
  if (!container) return;
  const oldScroll = container.querySelector('.timeline-scroll');
  if (oldScroll && container.dataset.timelineDate) timelineScroll.set(`${container.id}:${container.dataset.timelineDate}`, oldScroll.scrollTop);
  container.replaceChildren();
  container.dataset.timelineDate = date;
  const entries = dayEntries(date);
  const allDay = entries.filter(entry => entry.allDay);
  const timed = entries.filter(entry => !entry.allDay);
  const hourHeight = 52;
  const card = el('div', 'timeline-card');
  const head = el('div', 'timeline-head');
  const headText = el('div');
  headText.append(el('h3', '', dateHeading(date)), el('p', '', `${entries.length} 项安排${date === todayStr ? ' · 今天' : ''}`));
  head.append(headText);
  card.append(head);
  const allDayBar = el('div', 'timeline-allday');
  if (allDay.length) {
    allDayBar.append(el('span', 'timeline-allday-label', '全天'));
    allDayBar.append(...allDay.map(entry => entryButton(entry, 'timeline-allday-event')));
  } else allDayBar.hidden = true;
  card.append(allDayBar);
  const scroll = el('div', 'timeline-scroll');
  scroll.tabIndex = 0;
  scroll.setAttribute('aria-label', `${date} 时间轴`);
  const grid = el('div', 'timeline-grid');
  grid.style.setProperty('--hour-height', `${hourHeight}px`);
  const axis = el('div', 'timeline-axis');
  for (let hour = 0; hour <= 24; hour++) {
    const label = el('span', '', `${pad2(hour)}:00`);
    label.style.top = `calc(${hour} * var(--hour-height))`;
    if (hour === 0) label.style.transform = 'none';
    if (hour === 24) label.style.transform = 'translateY(-100%)';
    axis.append(label);
  }
  const column = el('div', 'timeline-column');
  for (let hour = 0; hour < 24; hour++) {
    const line = el('div', 'timeline-hour-line');
    line.style.top = `calc(${hour} * var(--hour-height))`;
    column.append(line);
    const half = el('div', 'timeline-hour-line half');
    half.style.top = `calc(${hour + .5} * var(--hour-height))`;
    column.append(half);
  }
  const minimumMinutes = 24 * 60 / hourHeight;
  for (const item of dates.layoutWeekEvents(timed, minimumMinutes)) {
    const entry = item.event;
    const node = entryButton(entry, 'timeline-event', { compact: (item.displayEnd - item.displayStart) * hourHeight / 60 < 46 });
    node.style.top = `${item.displayStart * hourHeight / 60}px`;
    node.style.height = `${(item.displayEnd - item.displayStart) * hourHeight / 60}px`;
    node.style.left = `calc(${item.column / item.columns * 100}% + 4px)`;
    node.style.width = `calc(${100 / item.columns}% - 8px)`;
    node.classList.toggle('is-shared', item.columns > 1);
    if (item.columns > 1) node.classList.add('is-shared');
    column.append(node);
  }
  if (date === todayStr) {
    const line = el('div', 'timeline-now');
    line.style.top = `${currentMinutes() / 60 * hourHeight}px`;
    line.append(el('span', 'timeline-now-label', `${pad2(now.getHours())}:${pad2(now.getMinutes())}`));
    column.append(line);
  }
  if (!entries.length) {
    const empty = el('p', 'timeline-empty', '当天暂无安排');
    empty.style.top = `${9 * hourHeight}px`;
    empty.style.position = 'absolute';
    empty.style.left = '0';
    empty.style.right = '0';
    column.append(empty);
  }
  grid.append(axis, column);
  scroll.append(grid);
  card.append(scroll);
  container.append(card);
  const key = `${container.id}:${date}`;
  requestAnimationFrame(() => {
    const saved = timelineScroll.get(key);
    if (saved != null) scroll.scrollTop = saved;
    else if (date === todayStr) scroll.scrollTop = Math.max(0, (now.getHours() - 4) * hourHeight);
    else scroll.scrollTop = 7 * hourHeight;
  });
}

function saveWeekScroll() {
  if (!weekTimelineVisible || !weekScrollContext) return;
  const scroll = $('week-timeline-scroll');
  if (!scroll || scroll.clientWidth <= 0) return;
  weekScrollMemory.set(weekScrollContext.key, {
    top: scroll.scrollTop, left: scroll.scrollLeft,
  });
}
function weekHourHeightBounds(mobile = wantsMobileWeekLayout()) {
  const base = WEEK_BASE_HOUR_HEIGHTS[mobile ? 'mobile' : 'wide'];
  const min = base * WEEK_ZOOM_MIN;
  const max = base * WEEK_ZOOM_MAX;
  if (!mobile) return [min, max];
  // The phone timeline stretches to fill the panel, so the smallest hour height
  // must still cover the visible area or a blank band shows below 24:00.
  const visible = $('week-timeline-scroll')?.clientHeight || 0;
  return [visible > 48 ? Math.max(min, visible / 24) : min, max];
}
function weekHourHeight(mobile = wantsMobileWeekLayout()) {
  const [min, max] = weekHourHeightBounds(mobile);
  const base = WEEK_BASE_HOUR_HEIGHTS[mobile ? 'mobile' : 'wide'];
  return Math.min(max, Math.max(min, base * state.weekZoom));
}
function paintWeekEventText(node, height) {
  const merge = node.dataset.merge === '1';
  const lines = Math.max(1, Math.floor((height - 6) / (merge ? 13 : 15)));
  const key = String(lines);
  if (node.dataset.ln === key) return;
  node.dataset.ln = key;
  const title = node.firstElementChild;
  const meta = node.children[1] || null;
  if (merge) title.hidden = lines === 1;
  else if (meta) meta.hidden = lines < 3;
  const metaShown = Boolean(meta) && !meta.hidden;
  if (!title.hidden) title.style.webkitLineClamp = String(Math.max(1, lines - (metaShown ? 1 : 0)));
}
function refreshWeekEventText(grid, hourHeight) {
  for (const node of grid.querySelectorAll('.week-event')) {
    paintWeekEventText(node, Number(node.dataset.minutes || 0) * hourHeight / 60);
  }
}
function syncWeekZoomBounds() {
  if (!weekTimelineVisible || !weekScrollContext) return;
  if (weekHourHeight() !== weekScrollContext.hourHeight) applyWeekZoom(state.weekZoom);
}
// Pinch (two fingers) and Ctrl+wheel adjust the hour height continuously; the
// anchor point keeps the time under the gesture fixed while scrollTop rescales.
function applyWeekZoom(zoom, anchorClientY) {
  if (!weekTimelineVisible) return;
  const scroll = $('week-timeline-scroll');
  const grid = $('week-timeline').firstElementChild;
  if (!scroll || !grid) return;
  const mobile = wantsMobileWeekLayout();
  const base = WEEK_BASE_HOUR_HEIGHTS[mobile ? 'mobile' : 'wide'];
  const [min, max] = weekHourHeightBounds(mobile);
  const next = Math.min(max, Math.max(min, base * zoom));
  state.weekZoom = next / base;
  const prev = weekScrollContext?.hourHeight || next;
  if (next === prev) return;
  // Read geometry before any write so the frame flushes layout once.
  const rect = scroll.getBoundingClientRect();
  const scrollTop = scroll.scrollTop;
  grid.style.setProperty('--week-hour-height', `${Math.round(next * 100) / 100}px`);
  grid.classList.toggle('zoom-dense', next < WEEK_ZOOM_DENSE_BELOW);
  if (Math.abs(next - weekTextHeight) >= 2) {
    refreshWeekEventText(grid, next);
    weekTextHeight = next;
  }
  const anchor = Math.max(rect.top, Math.min(anchorClientY ?? rect.top + rect.height / 2, rect.bottom));
  const viewY = anchor - rect.top;
  scroll.scrollTop = (scrollTop + viewY) * next / prev - viewY;
  if (weekScrollContext) weekScrollContext.hourHeight = next;
  clearTimeout(weekZoomSettleTimer);
  weekZoomSettleTimer = setTimeout(settleWeekZoom, 300);
}
let weekZoomFrame = 0;
let weekZoomPending = null;
// Gesture events arrive faster than frames; coalesce so each frame lays out once.
function requestWeekZoom(zoom, anchorClientY) {
  weekZoomPending = { zoom, anchorClientY };
  if (weekZoomFrame) return;
  weekZoomFrame = requestAnimationFrame(() => {
    weekZoomFrame = 0;
    const pending = weekZoomPending;
    weekZoomPending = null;
    if (pending) applyWeekZoom(pending.zoom, pending.anchorClientY);
  });
}
function settleWeekZoom() {
  writeStored('calender-week-zoom', String(state.weekZoom));
  if (state.calendarView !== 'week' || !weekTimelineVisible || !weekScrollContext) return;
  // Only rebuild when the minimum displayed event length drifted enough to matter.
  const rendered = weekScrollContext.minMinutes || 0;
  const desired = 1440 / weekScrollContext.hourHeight;
  if (rendered && Math.abs(desired - rendered) < 4) return;
  renderWeekTimeline(dates.weekDays(state.selectedDate));
}
// Rubber-band at the scroll bounds: instead of exposing blank overscroll area,
// stretch the whole grid with a compositor-only scaleY anchored at the far edge.
// Covers slow drags, fling releases (velocity pulse) and wheel/trackpad overscroll.
function setupWeekEdgeStretch() {
  const scroll = $('week-timeline-scroll');
  const grid = () => $('week-timeline').firstElementChild;
  let mode = null;
  let pull = 0;
  let lastY = 0;
  let lastT = 0;
  let velocity = 0;
  let gridHeight = 0;
  let animFrame = 0;
  let wheelTimer = 0;
  // iOS-style rational damping: initial slope 0.55 (immediate resistance),
  // asymptote capped at 20% of the viewport so the table never turns jelly-like.
  const STRETCH_SLOPE = 0.55;
  const dampDim = () => scroll.clientHeight * 0.2;
  const damped = p => {
    const d = dampDim();
    return d * (1 - 1 / (STRETCH_SLOPE * Math.abs(p) / d + 1));
  };
  const atTop = () => scroll.scrollTop <= 0;
  const atBottom = () => scroll.scrollTop >= scroll.scrollHeight - scroll.clientHeight - 1;
  const stopAnim = () => {
    if (animFrame) { cancelAnimationFrame(animFrame); animFrame = 0; }
  };
  const clearTransform = g => {
    g.style.transform = '';
    gridHeight = 0;
  };
  const paint = p => {
    const g = grid();
    if (!g) return;
    if (!gridHeight) gridHeight = g.offsetHeight || 1;
    g.style.transformOrigin = p >= 0 ? 'top center' : 'bottom center';
    g.style.transform = `scaleY(${1 + damped(p) / gridHeight})`;
  };
  // Critically damped spring toward 0 carrying the release velocity, so the
  // return starts at full speed instead of easing out of a hover.
  const SPRING_W = 21;
  const springBack = (p0, v0) => {
    stopAnim();
    if (!grid()) return;
    const start = performance.now();
    const step = now => {
      const t = (now - start) / 1000;
      const p = (p0 + (v0 + SPRING_W * p0) * t) * Math.exp(-SPRING_W * t);
      const g = grid();
      // A settle re-render can momentarily empty the timeline; keep the chain alive.
      if (!g) { animFrame = requestAnimationFrame(step); return; }
      if (Math.abs(p) < 0.4 || t > 1.2) { clearTransform(g); animFrame = 0; return; }
      paint(p);
      animFrame = requestAnimationFrame(step);
    };
    animFrame = requestAnimationFrame(step);
  };
  const abort = () => {
    const from = pull;
    pull = 0;
    mode = null;
    velocity = 0;
    const g = grid();
    if (!g) return;
    if (Math.abs(from) < 1) { stopAnim(); clearTransform(g); return; }
    springBack(from, 0);
  };
  const release = event => {
    if (event?.touches?.length) lastY = event.touches[0].clientY;
    let v = Math.max(-4000, Math.min(4000, velocity * 1000));
    const from = pull;
    pull = 0;
    mode = null;
    velocity = 0;
    const g = grid();
    if (!g) return;
    if (atTop()) { if (from === 0) v = Math.max(0, v); }
    else if (atBottom()) { if (from === 0) v = Math.min(0, v); }
    else v = 0;
    if (Math.abs(from) < 0.5 && Math.abs(v) < 60) { stopAnim(); clearTransform(g); return; }
    springBack(from, v);
  };
  scroll.addEventListener('touchstart', event => {
    stopAnim();
    clearTimeout(wheelTimer);
    if (event.touches.length !== 1) { mode = null; return; }
    mode = null;
    pull = 0;
    gridHeight = 0;
    velocity = 0;
    lastY = event.touches[0].clientY;
    lastT = event.timeStamp;
  }, { passive: true });
  scroll.addEventListener('touchmove', event => {
    const y = event.touches[0].clientY;
    const dt = Math.max(1, event.timeStamp - lastT);
    lastT = event.timeStamp;
    const dy = y - lastY;
    lastY = y;
    velocity = velocity * 0.7 + Math.max(-8, Math.min(8, dy / dt)) * 0.3;
    if (event.touches.length !== 1) return;
    const maxScroll = scroll.scrollHeight - scroll.clientHeight;
    if (mode === null) {
      if (scroll.scrollTop <= 0 && dy > 0) mode = 'top';
      else if (scroll.scrollTop >= maxScroll - 1 && dy < 0) mode = 'bottom';
      else return;
    }
    if (mode === 'top' ? scroll.scrollTop > 0 : scroll.scrollTop < maxScroll - 1) return abort();
    pull += dy;
    if (mode === 'top' ? pull <= 0 && dy < 0 : pull >= 0 && dy > 0) {
      pull = 0;
      mode = null;
      const g = grid();
      if (g) clearTransform(g);
      return;
    }
    event.preventDefault();
    paint(pull);
  }, { passive: false });
  for (const type of ['touchend', 'touchcancel']) scroll.addEventListener(type, release, { passive: true });
  scroll.addEventListener('wheel', event => {
    if (event.ctrlKey) return;
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? scroll.clientHeight : 1;
    const delta = event.deltaY * unit;
    if (!delta) return;
    const dir = atTop() && delta < 0 ? 1 : atBottom() && delta > 0 ? -1 : 0;
    if (!dir) {
      if (pull || animFrame) abort();
      return;
    }
    event.preventDefault();
    stopAnim();
    clearTimeout(wheelTimer);
    const cap = dampDim() * 3;
    pull = Math.max(-cap, Math.min(cap, pull + dir * Math.abs(delta) * 0.9));
    paint(pull);
    wheelTimer = setTimeout(() => {
      const from = pull;
      pull = 0;
      const g = grid();
      if (!g) return;
      if (Math.abs(from) < 1) { stopAnim(); clearTransform(g); return; }
      springBack(from, 0);
    }, 90);
  }, { passive: false });
}
function setupWeekZoomGestures() {
  const scroll = $('week-timeline-scroll');
  const span = touches => Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY);
  const midY = touches => (touches[0].clientY + touches[1].clientY) / 2;
  let pinch = null;
  scroll.addEventListener('touchstart', event => {
    if (event.touches.length !== 2) { pinch = null; return; }
    event.preventDefault();
    pinch = { span: span(event.touches), zoom: state.weekZoom };
  }, { passive: false });
  scroll.addEventListener('touchmove', event => {
    if (!pinch || event.touches.length < 2) return;
    event.preventDefault();
    const next = span(event.touches);
    if (next > 0 && pinch.span > 0) requestWeekZoom(pinch.zoom * next / pinch.span, midY(event.touches));
  }, { passive: false });
  for (const type of ['touchend', 'touchcancel']) {
    scroll.addEventListener(type, event => { if (event.touches.length < 2) pinch = null; }, { passive: true });
  }
  scroll.addEventListener('wheel', event => {
    if (!event.ctrlKey) return;
    event.preventDefault();
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? scroll.clientHeight : 1;
    requestWeekZoom(state.weekZoom * Math.exp(-event.deltaY * unit / 240), event.clientY);
  }, { passive: false });
}
function renderWeek(autoPosition = false) {
  const week = dates.weekDays(state.selectedDate);
  const panel = $('week-entry-details');
  if (panel.dataset.selectedDate !== state.selectedDate || panel.dataset.version !== String(entryVersion)) closeWeekEntryDetails();
  renderWeekTimeline(week, autoPosition);
  paintCalendarNote(`第 ${dates.isoWeekNumber(state.selectedDate)} 周`);
}
function renderWeekTimeline(week, autoPosition = false) {
  const mobile = wantsMobileWeekLayout();
  const hourHeight = weekHourHeight(mobile);
  const grid = el('div', 'week-timeline-grid');
  grid.style.setProperty('--week-hour-height', `${Math.round(hourHeight * 100) / 100}px`);
  grid.classList.toggle('zoom-dense', hourHeight < WEEK_ZOOM_DENSE_BELOW);
  const header = el('div', 'week-timeline-grid');
  const corner = el('div', 'week-corner');
  corner.append(el('span', 'week-number', String(dates.isoWeekNumber(state.selectedDate))));
  corner.setAttribute('aria-label', `第 ${dates.isoWeekNumber(state.selectedDate)} 周`);
  header.append(corner);
  for (const [index, day] of week.entries()) {
    const rest = holidays.isRestDay(day);
    const makeup = !rest && isWeekend(day);
    const labels = lunar.getLabels(day) || [];
    const head = el('button', `week-day-head${day === todayStr ? ' is-today' : ''}${day === state.selectedDate ? ' is-selected' : ''}${rest ? ' is-rest' : ''}`);
    head.type = 'button';
    head.dataset.weekDate = day;
    head.setAttribute('aria-pressed', String(day === state.selectedDate));
    head.setAttribute('aria-label', `${day} ${weekday(day, true)}，${labels.map(label => label.text).join('、')}，${makeup ? '调休上班' : rest ? '休息日' : '工作日'}，${dayEntries(day).length} 项安排`);
    const group = el('span', 'week-date-group');
    group.append(el('span', 'week-date', String(Number(day.slice(8)))));
    const label = el('span', 'week-lunar', labels[0]?.text || '');
    label.title = labels.map(item => item.text).join('、');
    group.append(label);
    if (rest || makeup) group.append(el('span', 'week-rest-badge', makeup ? '班' : '休'));
    head.append(el('span', 'week-weekday', WEEKDAYS_SHORT[index]), group);
    header.append(head);
  }
  if (week.some(day => dayEntries(day).some(entry => entry.allDay))) {
    header.append(el('div', 'week-allday-label', '全天'));
    for (const day of week) {
      const cell = el('div', 'week-allday-cell');
      for (const entry of dayEntries(day).filter(entry => entry.allDay)) {
        const node = weekEntryButton([entry], 'week-allday-event');
        node.textContent = entry.title;
        cell.append(node);
      };
      header.append(cell);
    }
  }
  const axis = el('div', 'week-axis');
  for (let hour = 0; hour <= 24; hour++) {
    const label = el('span', '', `${pad2(hour)}:00`);
    label.style.top = `calc(${hour} * var(--week-hour-height))`;
    if (hour === 0) label.style.transform = 'none';
    if (hour === 24) label.style.transform = 'translateY(-100%)';
    axis.append(label);
  }
  if (week.includes(todayStr)) {
    const label = el('span', 'week-now-label', `${pad2(now.getHours())}:${pad2(now.getMinutes())}`);
    label.style.top = `calc(${currentMinutes() / 60} * var(--week-hour-height))`;
    axis.append(label);
  }
  grid.append(axis);
  $('week-timeline-head').replaceChildren(header);
  const dayWidth = header.querySelector('.week-day-head').getBoundingClientRect().width || (window.innerWidth - 36) / 7;
  for (const day of week) {
    const column = el('div', `week-col${day === todayStr ? ' is-today' : ''}${holidays.isRestDay(day) ? ' is-rest' : ''}`);
    const timed = dayEntries(day).filter(entry => !entry.allDay);
    appendWeekEvents(column, timed, hourHeight, dayWidth);
    if (day === todayStr) {
      const line = el('div', 'week-now');
      line.style.top = `calc(${currentMinutes() / 60} * var(--week-hour-height))`;
      column.append(line);
    }
    grid.append(column);
  }
  $('week-timeline').replaceChildren(grid);
  const scroll = $('week-timeline-scroll');
  syncWeekViewHeight();
  const initialTop = (week.includes(todayStr) ? Math.max(0, now.getHours() - 4) : 7) * hourHeight;
  const previous = weekScrollContext;
  const key = `${week[0]}|${mobile ? 'mobile' : 'wide'}`;
  let target;
  if (autoPosition) {
    target = { left: 0, top: initialTop };
  } else if (previous && previous.weekStart === week[0] && previous.hourHeight !== hourHeight) {
    const old = weekScrollMemory.get(previous.key) || { left: 0, top: 0 };
    target = { left: old.left, top: old.top * hourHeight / previous.hourHeight };
  } else {
    target = weekScrollMemory.get(key) || { left: 0, top: initialTop };
  }
  weekScrollContext = { weekStart: week[0], hourHeight, minMinutes: 1440 / hourHeight, key };
  weekTextHeight = hourHeight;
  weekTimelineVisible = true;
  const restore = () => {
    if (!weekTimelineVisible || weekScrollContext?.key !== key) return;
    syncWeekViewHeight();
    scroll.scrollLeft = target.left;
    scroll.scrollTop = target.top;
    saveWeekScroll();
  };
  if (scroll.clientHeight > 0) restore();
  else requestAnimationFrame(restore);
  requestAnimationFrame(syncWeekViewHeight);
}

/* ---------- Year view ---------- */

function yearPalette() {
  const style = getComputedStyle(document.documentElement);
  return {
    from: cssColor(style.getPropertyValue('--surface')) || undefined,
    to: cssColor(style.getPropertyValue('--heat')) || undefined,
    text: cssColor(style.getPropertyValue('--text')) || undefined,
    inverse: cssColor(style.getPropertyValue('--year-inverse')) || undefined,
  };
}
function renderYear() {
  const year = Number(state.monthDate.slice(0, 4));
  let covered = 0;
  const palette = yearPalette();
  const view = document.createDocumentFragment();
  for (const month of dates.yearMonths(year)) {
    const section = el('section', 'year-month-card');
    section.dataset.yearMonth = month.key;
    const heading = el('button', 'year-month-heading');
    heading.type = 'button';
    heading.dataset.yearMonthOpen = month.key;
    heading.setAttribute('aria-label', `${month.month} 月，打开月历`);
    heading.append(el('span', '', `${month.month}月`));
    section.append(heading);
    const weekdays = el('div', 'year-weekdays');
    weekdays.setAttribute('aria-hidden', 'true');
    weekdays.append(...WEEKDAYS_SHORT.map(day => el('span', '', day)));
    section.append(weekdays);
    const grid = el('div', 'year-grid');
    for (const cell of month.cells) {
      if (!cell) { grid.append(el('span', 'year-day-blank')); continue; }
      const node = el('button', 'year-day', String(cell.day));
      node.type = 'button';
      node.dataset.yearDate = cell.date;
      const entries = dayEntries(cell.date);
      const { minutes, ratio } = dates.dayCoverage(entries);
      const shade = dates.coverageShade(ratio, palette);
      if (minutes > 0) {
        covered++;
        node.style.backgroundColor = shade.hex;
        node.classList.add('has-coverage');
        if (shade.inverse) node.classList.add('is-inverse');
      }
      node.classList.toggle('is-today', cell.date === todayStr);
      node.classList.toggle('is-selected', cell.date === state.selectedDate);
      node.classList.toggle('rest-day', holidays.isRestDay(cell.date));
      if (cell.date === todayStr) node.setAttribute('aria-current', 'date');
      const lunarLabel = lunarText(cell.date);
      node.setAttribute('aria-label', `${cell.date} ${weekday(cell.date, true)}${lunarLabel ? `，${lunarLabel}` : ''}，${minutes ? `当天定时安排 ${durationLabel(minutes)}` : '当天无定时安排'}${cell.date === todayStr ? '，今天' : ''}`);
      node.addEventListener('click', () => selectYearDate(cell.date));
      grid.append(node);
    }
    section.append(grid);
    view.append(section);
  }
  $('year-view').replaceChildren(view);
  $('year-summary').textContent = `${covered} 天有定时安排`;
  $('year-date-input').value = state.selectedDate;
  paintCalendarNote('按 16 小时占用比例着色');
}
function selectYearDate(date) {
  if (!validDate(date)) return;
  state.selectedDate = date;
  state.monthDate = date;
  renderCalendar();
}
function openMonthFromYear(key) {
  if (!/^\d{4}-\d{2}$/.test(key)) return;
  const day = Math.min(Number(state.selectedDate.slice(8)) || 1, new Date(Number(key.slice(0, 4)), Number(key.slice(5, 7)), 0).getDate());
  state.monthDate = `${key}-${pad2(day)}`;
  switchCalendarView('month');
}

/* ---------- Calendar page ---------- */

function renderCalendar() {
  saveWeekScroll();
  const view = state.calendarView;
  if (view !== 'week') weekTimelineVisible = false;
  const autoPosition = state.weekAutoPosition;
  state.weekAutoPosition = false;
  if (view === 'day' && isMobileDayPageActive()) saveDayContentScroll();
  if (view !== 'week') closeWeekEntryDetails();
  const mobileDay = syncMobileDayLayout();
  syncWeekLayout();
  $('calendar-page').classList.toggle('week-mode', view === 'week');
  $('calendar-page').classList.toggle('year-mode', view === 'year');
  $('mobile-day-view').hidden = !mobileDay;
  $('month-view').hidden = view !== 'month';
  if (view !== 'day' || mobileDay) $('day-timeline-panel').hidden = true;
  else $('day-timeline-panel').hidden = false;
  $('week-panel').hidden = view !== 'week';
  $('year-panel').hidden = view !== 'year';
  paintCalendarHeading();
  if (view === 'month') renderMonth();
  else if (view === 'day') {
    if (mobileDay) {
      renderDayPanel();
      dayCalendar?.update();
      renderMobileDayContent();
      paintCalendarNote(`${dayEntries(state.selectedDate).length} 项安排`);
    } else {
      renderTimeline($('day-timeline'), state.selectedDate);
      paintCalendarNote(`${dayEntries(state.selectedDate).length} 项安排`);
    }
  } else if (view === 'week') renderWeek(autoPosition);
  else renderYear();
  if (!(view === 'day' && mobileDay)) renderDayPanel();
}

/* ---------- Tasks page ---------- */

function populateTaskControls() {
  const sort = $('task-sort');
  if (sort && !sort.options.length) {
    sort.append(...selectors.SORTS.map(([value, label]) => new Option(label, value)));
  }
  if (sort) sort.value = state.taskSort;
}
function taskCard(item, options = {}) {
  const card = el('article', `task-card${item.completed ? ' completed' : ''}${options.recent ? ' recent-row' : ''}`);
  card.dataset.id = item.id;
  const check = button('task-check', `${item.completed ? '恢复任务' : '完成任务'}：${item.title}`, item.completed ? 'check' : 'circle');
  check.setAttribute('aria-pressed', String(item.completed));
  check.addEventListener('click', () => {
    if (options.pool) toggleTask(item, { scheduleWhenCompleting: true, date: state.selectedDate });
    else toggleTask(item);
  });
  const main = el('div', 'record-main');
  const body = el('button', 'record-body');
  body.type = 'button';
  body.setAttribute('aria-label', `编辑任务：${item.title}`);
  body.append(el('span', 'record-title', item.title));
  const meta = el('span', 'record-meta');
  if (item.dueDate && !item.completed && options.dueGroup !== 'today') {
    const due = selectors.dueLabel(item, todayStr);
    const dueLine = el('span', 'task-due-line');
    const dateLabel = selectors.formatTaskDate(item.dueDate, todayStr);
    dueLine.append(`截止 ${dateLabel}`);
    if (due.text !== '—' && !['今天', '明天'].includes(dateLabel)) {
      const remaining = el('span', due.className || '', ` · ${due.text}`);
      dueLine.append(remaining);
    }
    meta.append(dueLine);
  }
  if (item.plannedDate && !item.completed && (item.plannedDate !== options.planDate || item.plannedStartTime)) {
    const planned = el('span', 'task-plan-line');
    const range = item.plannedStartTime ? `${item.plannedStartTime}–${item.plannedEndTime}` : '';
    const plannedLabel = item.plannedDate === todayStr ? '今天' : selectors.formatTaskDate(item.plannedDate, todayStr);
    const text = item.plannedDate === options.planDate ? range
      : `计划 ${plannedLabel}${range ? ` ${range}` : ''}`;
    planned.append(el('span', '', text));
    meta.append(planned);
  }
  if (item.completed && item.completedAt) {
    meta.append(el('span', '', `完成 ${selectors.completedTimeLabel(item.completedAt, todayStr)}`));
  }
  if (meta.childNodes.length) {
    body.append(meta);
    card.classList.add('has-meta');
  }
  body.addEventListener('click', () => openEditor('tasks', item));
  main.append(body);
  const star = button('task-star', `重要任务：${item.title}`, item.important ? 'starFilled' : 'star');
  star.setAttribute('aria-pressed', String(item.important));
  star.addEventListener('click', () => performMutation('tasks', { type: 'star', id: item.id }));
  card.append(check, main);
  if (options.planAction) {
    const action = button('task-action', `${options.planAction === 'assign' ? '安排到选中日期' : '移回待安排'}：${item.title}`, options.planAction === 'assign' ? 'plus' : 'unschedule');
    action.dataset.planAction = options.planAction;
    action.addEventListener('click', () => handlePlanTaskAction(item, options.planAction));
    card.append(action);
  }
  card.append(star);
  return card;
}
async function toggleTask(item, options = {}) {
  if (busy) return false;
  const command = { type: 'toggle', id: item.id };
  if (options.scheduleWhenCompleting && !item.completed) command.plannedDate = options.date || state.selectedDate;
  return performMutation('tasks', command, { animateCompleteId: !item.completed ? item.id : null });
}
function groupToggle(key, expanded, onToggle) {
  const node = el('button', 'task-group-heading');
  node.type = 'button';
  node.setAttribute('aria-expanded', String(expanded));
  node.append(iconSpan('chevronDown', 'chevron'), el('span', 'task-group-name', ''), el('span', 'task-group-count', ''));
  node.addEventListener('click', onToggle);
  return node;
}
function renderTasks() {
  if (!documents) return;
  syncPageHeader();
  const tasks = documents.tasks.tasks;
  const counts = selectors.viewCounts(tasks, { categoryFilter: state.taskCategory, search: state.taskSearch, baseDate: todayStr });
  for (const node of document.querySelectorAll('#task-filters [data-filter]')) {
    const id = node.dataset.filter;
    const label = selectors.TASK_VIEWS.find(([key]) => key === id)?.[1] || id;
    node.replaceChildren(document.createTextNode(label), el('span', 'filter-count', String(counts[id] || 0)));
    node.setAttribute('aria-pressed', String(state.taskView === id));
  }
  const categoryCounts = selectors.categoryCounts(tasks, { search: state.taskSearch });
  const categoryRow = $('task-category-filters');
  const categoryButtons = [];
  const allButton = el('button', 'chip');
  allButton.type = 'button';
  allButton.dataset.category = '__all';
  allButton.setAttribute('aria-pressed', String(state.taskCategory === null));
  allButton.append(document.createTextNode('全部分类'));
  categoryButtons.push(allButton);
  for (const category of [...documents.tasks.categories, selectors.UNCATEGORIZED]) {
    const node = el('button', 'chip');
    node.type = 'button';
    node.dataset.category = category.id;
    node.setAttribute('aria-pressed', String(state.taskCategory === category.id));
    const dot = el('span', 'category-dot');
    dot.style.backgroundColor = category.color;
    node.append(dot, document.createTextNode(category.name), el('span', 'filter-count', String(categoryCounts.get(category.id) || 0)));
    node.setAttribute('aria-label', `${category.name}，${categoryCounts.get(category.id) || 0} 项待办`);
    categoryButtons.push(node);
  }
  for (const node of categoryButtons) node.addEventListener('click', () => {
    state.taskCategory = node.dataset.category === '__all' ? null : node.dataset.category;
    $('task-category-menu').open = false;
    renderTasks();
  });
  categoryRow.replaceChildren(...categoryButtons);
  $('task-category-label').textContent = state.taskCategory === null ? '全部分类' : taskCategory(state.taskCategory).name;
  $('task-sort').value = state.taskSort;
  $('task-sort').disabled = state.taskView === 'completed';
  const pending = tasks.filter(task => !task.completed).length;
  const completed = tasks.filter(task => task.completed).length;
  $('task-summary').textContent = `${pending} 项待办 · ${completed} 项已完成`;
  const result = selectors.selectTasks(tasks, {
    view: state.taskView, categoryFilter: state.taskCategory, search: state.taskSearch,
    sort: state.taskSort, baseDate: todayStr,
  });
  const groupNodes = result.groups.map(group => {
    const section = el('section', `task-group${state.taskCollapsed.has(group.key) ? ' collapsed' : ''}`);
    section.dataset.group = group.key;
    const heading = groupToggle(group.key, !state.taskCollapsed.has(group.key), () => {
      if (state.taskCollapsed.has(group.key)) state.taskCollapsed.delete(group.key); else state.taskCollapsed.add(group.key);
      renderTasks();
    });
    heading.querySelector('.task-group-name').textContent = group.label;
    heading.querySelector('.task-group-count').textContent = String(group.items.length);
    section.append(heading);
    const body = el('div', 'task-group-body');
    for (const task of group.items) body.append(taskCard(task, { dueGroup: group.key }));
    section.append(body);
    return section;
  });
  $('task-list').replaceChildren(...groupNodes);
  $('task-empty').hidden = result.items.length > 0;
  const recent = selectors.recentCompletedTasks(tasks, now.getTime());
  const recentSection = $('recent-completed');
  const showRecent = state.taskView !== 'completed' && recent.length > 0;
  recentSection.hidden = !showRecent;
  if (showRecent) {
    $('recent-count').textContent = String(recent.length);
    $('recent-toggle').setAttribute('aria-expanded', String(!state.recentCollapsed));
    $('recent-toggle').querySelector('svg')?.remove();
    $('recent-toggle').prepend(iconSpan('chevronDown'));
    $('recent-completed-list').hidden = state.recentCollapsed;
    $('recent-completed-list').replaceChildren(...recent.map(task => taskCard(task, { recent: true })));
  }
}

/* ---------- Plan page ---------- */

function planTasksFor(date) {
  return sortPlannedTasks(documents.tasks.tasks.filter(task => task.plannedDate === date));
}
function plannedByDate() {
  const map = new Map();
  for (const task of documents.tasks.tasks) {
    if (!task.plannedDate) continue;
    if (!map.has(task.plannedDate)) map.set(task.plannedDate, []);
    map.get(task.plannedDate).push(task);
  }
  for (const list of map.values()) list.sort((a, b) => Number(a.completed) - Number(b.completed) ||
    Number(Boolean(b.important)) - Number(Boolean(a.important)) || String(a.createdAt).localeCompare(String(b.createdAt)));
  return map;
}
function planStep(offset) {
  if (state.planView === 'day') return dates.shiftDay(state.selectedDate, offset);
  if (state.planView === 'week') return dates.shiftDay(state.selectedDate, offset * 7);
  return dates.shiftMonth(state.monthDate, offset);
}
function navigatePlan(offset) {
  const next = planStep(offset);
  if (!next) return;
  if (state.planView === 'month') state.monthDate = next;
  else { state.selectedDate = next; state.monthDate = next; }
  renderPlan();
}
function selectPlanDate(date) {
  if (!validDate(date)) return;
  state.selectedDate = date;
  state.monthDate = date;
  renderPlan();
}
function renderPlan() {
  $('plan-overview').hidden = state.planView === 'day';
  $('plan-day-timeline').hidden = state.planView !== 'day';
  for (const node of document.querySelectorAll('[data-plan-view]')) node.setAttribute('aria-pressed', String(node.dataset.planView === state.planView));
  const week = dates.weekDays(state.selectedDate);
  let title = dateHeading(state.selectedDate);
  if (state.planView === 'week') title = `${formatDateShort(week[0])} – ${formatDateShort(week[6])}`;
  if (state.planView === 'month') title = `${state.monthDate.slice(0, 4)}年${Number(state.monthDate.slice(5, 7))}月`;
  const unplanned = documents.tasks.tasks.filter(task => !task.completed && !task.plannedDate).length;
  $('plan-title').textContent = title;
  $('plan-subtitle').textContent = `${documents.tasks.tasks.filter(task => !task.completed).length} 项待办 · ${unplanned} 项待安排`;
  syncPageHeader();
  $('plan-previous').disabled = !planStep(-1);
  $('plan-next').disabled = !planStep(1);
  $('plan-previous').setAttribute('aria-label', state.planView === 'month' ? '上个月' : state.planView === 'week' ? '上一周' : '前一天');
  $('plan-next').setAttribute('aria-label', state.planView === 'month' ? '下个月' : state.planView === 'week' ? '下一周' : '后一天');
  if (state.planView === 'day') renderTimeline($('plan-timeline'), state.selectedDate);
  else renderPlanOverview();
  renderPlanSidePanel();
}
function renderPlanSidePanel() {
  const date = state.selectedDate;
  const dayTasks = planTasksFor(date);
  const unplanned = documents.tasks.tasks.filter(task => !task.completed && !task.plannedDate)
    .sort((a, b) => selectors.compareTasks(a, b, 'due'));
  $('plan-day-title').textContent = `${weekday(date, true)} · ${formatDateShort(date)}`;
  $('plan-day-count').textContent = `${dayTasks.filter(task => task.completed).length}/${dayTasks.length} 项 · ${dayTasks.length ? Math.round(dayTasks.filter(task => task.completed).length / dayTasks.length * 100) : 0}%`;
  $('plan-day-list').replaceChildren(...dayTasks.map(task => taskCard(task, { planAction: 'unplan', planDate: date })));
  $('plan-day-empty').hidden = dayTasks.length > 0;
  $('plan-pool-count').textContent = String(unplanned.length);
  $('toggle-plan-pool').setAttribute('aria-expanded', String(state.poolExpanded));
  $('plan-pool-content').hidden = !state.poolExpanded;
  for (const node of $('toggle-plan-pool').querySelectorAll('svg')) node.remove();
  $('toggle-plan-pool').prepend(iconSpan('chevronDown'));
  $('plan-pool-list').replaceChildren(...unplanned.map(task => taskCard(task, { planAction: 'assign', pool: true, planDate: date })));
  $('plan-pool-empty').hidden = unplanned.length > 0;
  $('add-plan-day-task').disabled = false;
}
function planPreview(task, date) {
  const node = el('button', 'plan-week-task');
  node.type = 'button';
  node.dataset.planTaskOpen = task.id;
  node.style.setProperty('--stripe', taskCategory(task.categoryId).color);
  node.classList.toggle('is-completed', task.completed);
  node.setAttribute('aria-label', `编辑任务：${task.title}${task.completed ? '，已完成' : ''}`);
  node.append(el('span', 'plan-marker'), el('span', 'plan-preview-name', task.title));
  return node;
}
function renderPlanOverview() {
  const byDate = plannedByDate();
  const container = $('plan-overview');
  if (state.planView === 'week') {
    const week = dates.weekDays(state.selectedDate);
    const grid = el('div', 'plan-week-grid');
    grid.setAttribute('aria-label', '周计划');
    week.forEach((date, index) => {
      const day = el('section', `plan-week-day${date === state.selectedDate ? ' is-selected' : ''}${date === todayStr ? ' is-today' : ''}`);
      day.dataset.planDrop = date;
      const heading = el('button', 'plan-week-heading');
      heading.type = 'button';
      heading.dataset.planSelect = date;
      heading.setAttribute('aria-pressed', String(date === state.selectedDate));
      heading.setAttribute('aria-label', `${weekday(date)}，${(byDate.get(date) || []).length} 项计划`);
      heading.append(el('span', 'plan-week-weekday', `周${WEEKDAYS_SHORT[index]}`), el('span', 'plan-week-date', String(Number(date.slice(8)))), el('span', 'plan-date-count', (byDate.get(date) || []).length ? `${(byDate.get(date) || []).filter(task => task.completed).length}/${(byDate.get(date) || []).length}` : ''));
      day.append(heading);
      const list = el('div', 'plan-week-tasks');
      const dayTasks = byDate.get(date) || [];
      for (const task of dayTasks.slice(0, 6)) list.append(planPreview(task, date));
      if (!dayTasks.length) list.append(el('span', 'plan-week-empty', '无计划'));
      day.append(list);
      grid.append(day);
    });
    container.replaceChildren(grid);
    requestAnimationFrame(() => {
      const selected = grid.querySelector('.plan-week-day.is-selected');
      if (selected) grid.scrollLeft = Math.max(0, selected.offsetLeft - (grid.clientWidth - selected.offsetWidth) / 2);
    });
    return;
  }
  const [year, month] = state.monthDate.split('-').map(Number);
  const cells = dates.monthGrid(year, month);
  const last = cells.findLastIndex(cell => cell.inMonth);
  const trimmed = cells.slice(0, Math.ceil((last + 1) / 7) * 7);
  const wrapper = document.createDocumentFragment();
  const weekdays = el('div', 'plan-month-weekdays');
  weekdays.setAttribute('aria-hidden', 'true');
  weekdays.append(...WEEKDAYS_SHORT.map(day => el('span', '', day)));
  wrapper.append(weekdays);
  const grid = el('div', 'plan-month-grid');
  grid.setAttribute('aria-label', '月计划');
  for (const cell of trimmed) {
    const node = el('button', `plan-month-day${cell.inMonth ? '' : ' outside'}${cell.date === state.selectedDate ? ' is-selected' : ''}${cell.date === todayStr ? ' is-today' : ''}`);
    node.type = 'button';
    node.dataset.planSelect = cell.date;
    node.disabled = cell.disabled;
    node.setAttribute('aria-pressed', String(cell.date === state.selectedDate));
    const dayTasks = byDate.get(cell.date) || [];
    node.setAttribute('aria-label', `${cell.date} ${weekday(cell.date, true)}，${dayTasks.length} 项计划，${dayTasks.filter(task => task.completed).length} 项已完成`);
    const head = el('span', 'plan-month-heading');
    head.append(el('span', 'plan-month-number', String(cell.day)), el('span', 'plan-date-count', dayTasks.length ? `${dayTasks.filter(task => task.completed).length}/${dayTasks.length}` : ''));
    node.append(head);
    for (const task of dayTasks.slice(0, 2)) {
      const preview = el('span', `plan-month-task${task.completed ? ' is-completed' : ''}`);
      preview.style.setProperty('--stripe', taskCategory(task.categoryId).color);
      preview.append(el('span', 'plan-marker'), el('span', 'plan-preview-name', task.title));
      node.append(preview);
    }
    if (dayTasks.length > 2) node.append(el('span', 'plan-month-more', `+${dayTasks.length - 2}`));
    grid.append(node);
  }
  wrapper.append(grid);
  container.replaceChildren(wrapper);
}
async function handlePlanTaskAction(task, action) {
  if (busy) return;
  if (action === 'assign') {
    if (task.plannedDate === state.selectedDate) { notify('已安排在所选日期'); return; }
    if (await performMutation('tasks', { type: 'schedule', id: task.id, plannedDate: state.selectedDate })) notify(`已安排到 ${formatDateShort(state.selectedDate)}`);
  } else if (action === 'unplan') {
    if (await performMutation('tasks', { type: 'schedule', id: task.id, plannedDate: '' })) notify('已移回待安排');
  }
}

/* ---------- Editor ---------- */

function fieldDateKey(fieldId) {
  return fieldId === 'event-date' ? 'event' : fieldId === 'task-due' ? 'due' : fieldId === 'task-planned' ? 'planned' : null;
}
function getDateCalendar(fieldId) {
  if (fieldId === 'countdown-date') return countdownEditing?.calendar || null;
  const key = fieldDateKey(fieldId);
  return key && editing ? editing.dateCalendars[key] : null;
}
function setDateCalendar(fieldId, value) {
  if (fieldId === 'countdown-date') {
    if (countdownEditing) countdownEditing.calendar = value;
  } else {
    const key = fieldDateKey(fieldId);
    if (key && editing) editing.dateCalendars[key] = value;
  }
  paintDateCalendarHint(fieldId);
}
function paintDateCalendarHint(fieldId) {
  const hint = $(fieldId + '-lunar');
  if (!hint) return;
  const value = $(fieldId).value;
  const calendar = getDateCalendar(fieldId);
  if (calendar === 'lunar' && value) {
    const info = lunar.getLunar(value);
    if (info) {
      hint.textContent = `农历 ${info.year}年${info.monthName}${info.dayName} · 公历 ${value}`;
      hint.hidden = false;
      return;
    }
  }
  hint.hidden = true;
  hint.textContent = '';
}
function arrangeEditorFields(kind) {
  const container = document.querySelector('#editor-form .editor-fields');
  if (!container) return;
  const event = kind === 'events';
  const order = event
    ? ['title-field', 'event-date-field', 'all-day-field', 'event-time-fields', 'location-field', 'category-field', 'event-color-field', 'important-field', 'notes-field']
    : ['title-field', 'due-date-field', 'planned-date-field', 'task-time-fields', 'category-field', 'event-color-field', 'important-field', 'notes-field'];
  const initial = container.querySelector('#editor-error');
  for (const id of order) {
    const node = $(id);
    if (node) container.append(node);
  }
  if (initial) container.append(initial);
}
function categoryOptions(kind) {
  const options = documents[kind].categories.map(category => new Option(category.name, category.id));
  if (kind === 'tasks') options.unshift(new Option('未分类', ''));
  return options;
}
function selectedCategoryId(kind, item, defaults = {}) {
  if (item) {
    if (kind === 'events') return dates.categoryId(item, documents.events.categories);
    return item.categoryId || '';
  }
  if (defaults.categoryId !== undefined) return defaults.categoryId;
  if (kind === 'events') return documents.events.categories.find(category => category.id === 'personal')?.id || documents.events.categories[0]?.id || '';
  return '';
}
function paintEventColor() {
  if (!editing || editing.kind !== 'events') return;
  const follow = editing.eventColorMode !== 'custom';
  const category = documents.events.categories.find(item => item.id === $('record-category').value) || eventCategory(editing.item);
  const custom = normalizeHex(editing.eventCustomColor) || category?.color || '#39999d';
  $('event-color-follow').setAttribute('aria-pressed', String(follow));
  $('event-color-category-swatch').style.setProperty('--swatch', category?.color || '#39999d');
  $('event-color-custom-swatch').style.setProperty('--swatch', custom);
  $('event-color').value = custom;
  editing.eventCustomColor = custom;
}
function updateTimeFields() {
  if (!editing) return;
  const event = editing.kind === 'events';
  const timedEvent = event && !$('event-all-day').checked;
  $('event-time-fields').hidden = !timedEvent;
  $('event-start').required = timedEvent;
  $('event-end').required = timedEvent;
  const hasPlan = Boolean($('task-planned').value);
  $('task-start').disabled = !hasPlan;
  $('task-end').disabled = !hasPlan;
}
function updateCopyPasteButtons() {
  if (!editing) {
    $('copy-event').hidden = true;
    $('paste-event').hidden = true;
    return;
  }
  const event = editing.kind === 'events';
  $('copy-event').hidden = !event;
  $('paste-event').hidden = !event;
  $('copy-event').disabled = busy || !event;
  $('paste-event').disabled = busy || !event || !eventClipboard;
  $('paste-event').title = eventClipboard ? '粘贴日程字段' : '剪贴板里还没有日程字段';
}
function captureEditorState() {
  if (!editing) return '';
  return JSON.stringify({
    title: $('record-title').value, notes: $('record-notes').value,
    category: $('record-category').value, important: $('record-important').checked,
    eventDate: $('event-date').value, allDay: $('event-all-day').checked,
    eventStart: $('event-start').value, eventEnd: $('event-end').value, location: $('event-location').value,
    taskDue: $('task-due').value, taskPlanned: $('task-planned').value,
    taskStart: $('task-start').value, taskEnd: $('task-end').value,
    colorMode: editing.eventColorMode, customColor: editing.eventCustomColor, colorTouched: editing.colorTouched,
    calendars: editing.dateCalendars,
  });
}
function isEditorDirty() {
  return Boolean(editing) && captureEditorState() !== editing.initial;
}
function resetEventColorState(kind, item) {
  if (kind !== 'events') { editing.eventColorMode = 'follow'; editing.eventCustomColor = ''; return; }
  const custom = normalizeHex(item?.color);
  editing.eventColorMode = custom ? 'custom' : 'follow';
  editing.eventCustomColor = custom || eventCategory(item)?.color || documents.events.categories[0]?.color || '#39999d';
}
function openEditor(kind, item, defaults = {}) {
  if (busy || !documents) return;
  if ($('editor').open) return;
  editing = {
    kind, item: item || null,
    dateCalendars: {
      event: kind === 'events' ? (item?.dateCalendar || null) : null,
      due: kind === 'tasks' ? (item?.dueCalendar || null) : null,
      planned: kind === 'tasks' ? (item?.plannedCalendar || null) : null,
    },
    eventColorMode: 'follow', eventCustomColor: '', colorTouched: false, initial: '',
  };
  resetEventColorState(kind, item);
  const event = kind === 'events';
  $('editor-form').reset();
  $('editor-error').hidden = true;
  $('editor-title').textContent = `${item ? '编辑' : '新建'}${event ? '日程' : '任务'}`;
  $('editor-subtitle').textContent = event ? '日程、时间与分类' : '截止日期与计划安排';
  $('delete-record').hidden = !item;
  $('record-title').value = item?.title || '';
  $('record-notes').value = item?.notes || '';
  $('record-important').checked = item?.important === true;
  $('record-category').replaceChildren(...categoryOptions(kind));
  $('record-category').value = selectedCategoryId(kind, item, defaults);
  for (const id of ['event-date-field', 'all-day-field', 'location-field', 'event-color-field']) $(id).hidden = !event;
  for (const id of ['due-date-field', 'planned-date-field']) $(id).hidden = event;
  $('all-day-field').hidden = !event;
  $('event-time-fields').hidden = !event;
  $('task-time-fields').hidden = event;
  $('event-date').value = event ? (item?.date || defaults.date || state.selectedDate) : '';
  $('event-all-day').checked = item?.allDay === true;
  $('event-start').value = item?.startTime || '09:00';
  $('event-end').value = item?.endTime || '10:00';
  $('event-location').value = item?.location || '';
  $('task-due').value = item?.dueDate || '';
  $('task-planned').value = item?.plannedDate ?? defaults.plannedDate ?? '';
  $('task-start').value = item?.plannedStartTime || '';
  $('task-end').value = item?.plannedEndTime || '';
  for (const id of ['event-date', 'task-due', 'task-planned']) paintDateCalendarHint(id);
  $('event-color').value = editing.eventCustomColor || '#39999d';
  $('event-color').disabled = false;
  arrangeEditorFields(kind);
  updateTimeFields();
  paintEventColor();
  updateCopyPasteButtons();
  editing.initial = captureEditorState();
  $('editor').showModal();
}
function closeNestedDialogs() {
  for (const id of ['date-picker-dialog', 'category-dialog', 'countdown-dialog']) {
    const dialog = $(id);
    if (dialog?.open) dialog.close();
  }
  lunarPicker = null; categoryManager = null; countdownEditing = null;
}
function closeEditorNow() {
  const wasOpen = $('editor').open;
  if (wasOpen) $('editor').close();
  editing = null;
  closeNestedDialogs();
  updateCopyPasteButtons();
  if (documents) renderCurrentPage();
}
function requestCloseEditor() {
  if (busy) return;
  if (isEditorDirty()) { $('discard-dialog').showModal(); return; }
  closeEditorNow();
}
async function submitEditor(event) {
  event?.preventDefault?.();
  if (busy || !editing) return;
  busy = true;
  $('save-record').disabled = true;
  $('editor-error').hidden = true;
  try {
    const eventEditing = editing.kind === 'events';
    const command = {
      type: editing.item ? 'update' : 'create', id: editing.item?.id,
      title: $('record-title').value, notes: $('record-notes').value,
      categoryId: $('record-category').value, important: $('record-important').checked,
    };
    if (eventEditing) {
      const customColor = normalizeHex(editing.eventCustomColor);
      Object.assign(command, {
        date: $('event-date').value, allDay: $('event-all-day').checked,
        startTime: $('event-start').value, endTime: $('event-end').value,
        location: $('event-location').value,
        dateCalendar: editing.dateCalendars.event || null,
      });
      // Preserve an imported record's color field unless the user actually
      // touched the color controls; explicit "follow category" stores null.
      if (editing.colorTouched) command.color = editing.eventColorMode === 'custom' ? customColor : null;
    } else {
      const plannedDate = $('task-planned').value;
      Object.assign(command, {
        dueDate: $('task-due').value, dueCalendar: editing.dateCalendars.due || null,
        plannedDate, plannedCalendar: editing.dateCalendars.planned || null,
        plannedStartTime: plannedDate ? $('task-start').value : '',
        plannedEndTime: plannedDate ? $('task-end').value : '',
      });
    }
    documents = await repository.mutate(editing.kind, command);
    rebuildEntries();
    if (eventEditing) {
      state.selectedDate = command.date;
      state.monthDate = command.date;
    } else if (state.page === 'plan' && command.plannedDate) {
      state.selectedDate = command.plannedDate;
      state.monthDate = command.plannedDate;
    }
    editing = null;
    $('editor').close();
    renderCurrentPage();
    notify('已保存在本机');
  } catch (error) {
    showError('editor-error', error);
  } finally {
    busy = false;
    $('save-record').disabled = false;
    updateActionAvailability();
  }
}
async function deleteRecord() {
  if (busy || !editing?.item) return;
  const { kind, item } = editing;
  const index = documents[kind][kind].findIndex(value => value.id === item.id);
  const copy = clone(item);
  const ok = await performMutation(kind, { type: 'delete', id: item.id }, { render: false });
  if (!ok) return;
  $('delete-dialog').close();
  $('editor').close();
  editing = null;
  closeNestedDialogs();
  renderCurrentPage();
  notify('已删除', async () => {
    const restored = await performMutation(kind, kind === 'tasks'
      ? { type: 'restore', task: copy, index }
      : { type: 'restore', event: copy, index });
    return restored ? '已撤销删除' : false;
  });
}
function updateDayCopyPasteButtons() {
  const hasEvents = Boolean(documents?.events.events.some(item => item.date === state.selectedDate));
  $('copy-day').disabled = busy || !hasEvents;
  $('paste-day').disabled = busy || !dayClipboard;
  $('copy-day').title = hasEvents ? '复制当天日程' : '当天暂无可复制日程';
  $('paste-day').title = dayClipboard ? `粘贴当天日程（${dayClipboard.length} 项）` : '剪贴板里还没有当天日程';
}

/* ---------- Lunar date picker ---------- */

function populateLunarYears(selected) {
  const select = $('lunar-year');
  if (!select.options.length) {
    for (let year = 1900; year <= 2100; year++) select.append(new Option(`${year}年`, String(year)));
  }
  select.value = String(Math.min(2100, Math.max(1900, selected)));
}
function populateLunarMonths(year, preserve) {
  const select = $('lunar-month');
  select.replaceChildren(...lunar.getMonths(year).map(month => new Option(month.monthName, `${month.month}:${month.isLeapMonth ? 1 : 0}`)));
  if (preserve && [...select.options].some(option => option.value === preserve)) select.value = preserve;
  else select.selectedIndex = 0;
}
function populateLunarDays(preserve) {
  const [month, leap] = $('lunar-month').value.split(':').map(Number);
  const year = Number($('lunar-year').value);
  const info = lunar.getMonths(year).find(item => item.month === month && item.isLeapMonth === Boolean(leap));
  const select = $('lunar-day');
  const days = info?.days || 30;
  select.replaceChildren(...Array.from({ length: days }, (_, index) => new Option(`${index + 1} ${lunar.formatLunarDay(index + 1)}`, String(index + 1))));
  select.value = String(Math.min(days, Math.max(1, Number(preserve) || 1)));
}
function updateLunarPreview() {
  const year = Number($('lunar-year').value);
  const [month, leap] = $('lunar-month').value.split(':').map(Number);
  const day = Number($('lunar-day').value);
  const solar = lunar.getSolar({ year, month, day, isLeapMonth: Boolean(leap) });
  const monthName = lunar.getMonths(year).find(item => item.month === month && item.isLeapMonth === Boolean(leap))?.monthName || '';
  $('confirm-lunar').disabled = !solar;
  $('lunar-error').hidden = true;
  if (!solar) {
    $('lunar-preview').textContent = '这个农历日期不在支持范围内，请调整年份或月份。';
    return;
  }
  $('lunar-preview').textContent = `农历 ${year}年${monthName}${lunar.formatLunarDay(day)} · 公历 ${solar} ${weekday(solar)}`;
  $('confirm-lunar').dataset.solar = solar;
}
function openLunarPicker(fieldId) {
  const field = $(fieldId);
  if (!field || busy) return;
  if (fieldId === 'countdown-date' && !countdownEditing) countdownEditing = { id: null, calendar: null, originalColor: null };
  const base = validDate(field.value) ? field.value : state.selectedDate;
  const info = lunar.getLunar(base);
  const fallback = info || lunar.getLunar(todayStr) || { year: 2026, month: 1, day: 1, isLeapMonth: false };
  lunarPicker = { fieldId };
  populateLunarYears(fallback.year);
  populateLunarMonths(Number($('lunar-year').value), `${fallback.month}:${fallback.isLeapMonth ? 1 : 0}`);
  populateLunarDays(fallback.day);
  updateLunarPreview();
  $('date-picker-title').textContent = fieldId === 'event-date' ? '选择日程农历日期' : fieldId === 'task-due' ? '选择截止农历日期' : fieldId === 'task-planned' ? '选择计划农历日期' : '选择特殊日农历日期';
  $('date-picker-dialog').showModal();
}
function closeLunarPicker() {
  if ($('date-picker-dialog').open) $('date-picker-dialog').close();
  lunarPicker = null;
}
function confirmLunarPicker() {
  if (!lunarPicker || busy) return;
  const solar = $('confirm-lunar').dataset.solar;
  if (!solar) return;
  const fieldId = lunarPicker.fieldId;
  $(fieldId).value = solar;
  setDateCalendar(fieldId, 'lunar');
  closeLunarPicker();
  if (fieldId === 'task-planned') updateTimeFields();
}

/* ---------- Category manager ---------- */

function categoryTitle(kind) { return kind === 'events' ? '日程种类' : '任务分类'; }
function resetCategoryForm() {
  categoryManager.editingId = null;
  categoryManager.deletingId = null;
  $('category-form').reset();
  $('category-color').value = '#5387c4';
  $('category-form-title').textContent = `添加${categoryTitle(categoryManager.kind)}`;
  $('cancel-category-edit').hidden = true;
  $('category-delete-panel').hidden = true;
  $('category-error').hidden = true;
  $('category-editor').open = false;
  $('category-editor').querySelector('summary').textContent = '新增分类';
}
function renderCategoryManager() {
  if (!categoryManager) return;
  const kind = categoryManager.kind;
  const categories = documents[kind].categories;
  const list = $('category-list');
  list.replaceChildren();
  if (!categories.length) list.append(el('p', 'empty-state', `还没有${categoryTitle(kind)}。`));
  for (const category of categories) {
    const row = el('div', 'category-item');
    const swatch = el('span', 'color-swatch');
    swatch.style.setProperty('--swatch', category.color);
    const name = el('span', 'category-name', category.name);
    const edit = button('icon-button quiet', `编辑${categoryTitle(kind)}：${category.name}`, 'edit');
    const remove = button('icon-button quiet', `删除${categoryTitle(kind)}：${category.name}`, 'trash');
    edit.addEventListener('click', () => {
      categoryManager.editingId = category.id;
      categoryManager.deletingId = null;
      $('category-name').value = category.name;
      $('category-color').value = category.color;
      $('category-form-title').textContent = `编辑${categoryTitle(kind)}`;
      $('category-editor').open = true;
      $('category-editor').querySelector('summary').textContent = '编辑分类';
      $('cancel-category-edit').hidden = false;
      $('category-delete-panel').hidden = true;
      $('category-error').hidden = true;
    });
    remove.addEventListener('click', () => promptDeleteCategory(category));
    row.append(swatch, name, edit, remove);
    list.append(row);
  }
}
function promptDeleteCategory(category) {
  const kind = categoryManager.kind;
  const rest = documents[kind].categories.filter(item => item.id !== category.id);
  if (kind === 'events' && !rest.length) {
    showError('category-error', new Error('至少保留一个日程种类。'));
    return;
  }
  categoryManager.deletingId = category.id;
  $('category-delete-title').textContent = `删除“${category.name}”？`;
  $('category-delete-note').textContent = `该${categoryTitle(kind)}下的记录将转移到以下目标。`;
  $('category-transfer').replaceChildren(...rest.map(item => new Option(item.name, item.id)));
  if (kind === 'tasks') $('category-transfer').append(new Option('未分类', ''));
  $('category-transfer').value = rest[0]?.id || '';
  $('category-transfer-field').hidden = !$('category-transfer').options.length;
  $('confirm-category-delete').disabled = !$('category-transfer').options.length;
  $('category-delete-panel').hidden = false;
  $('category-editor').open = false;
  $('category-error').hidden = true;
}
async function confirmDeleteCategory() {
  if (!categoryManager?.deletingId || busy) return;
  const { kind, deletingId } = categoryManager;
  const targetId = $('category-transfer').value;
  const ok = await performMutation(kind, { type: 'deleteCategory', id: deletingId, targetId }, { render: false });
  if (!ok) return;
  categoryManager.deletingId = null;
  $('category-delete-panel').hidden = true;
  renderCategoryManager();
  syncEditorCategoryOptions();
  notify(`${categoryTitle(kind)}已删除`);
}
async function submitCategory(event) {
  event.preventDefault();
  if (!categoryManager || busy) return;
  const name = $('category-name').value.trim();
  const color = normalizeHex($('category-color').value);
  if (!name) { showError('category-error', new Error('请输入分类名称。')); return; }
  if (!color) { showError('category-error', new Error('请选择有效的颜色。')); return; }
  const command = { type: 'saveCategory', name, color };
  if (categoryManager.editingId) command.id = categoryManager.editingId;
  const ok = await performMutation(categoryManager.kind, command, { render: false });
  if (!ok) return;
  resetCategoryForm();
  renderCategoryManager();
  syncEditorCategoryOptions();
  notify(`${categoryTitle(categoryManager.kind)}已保存`);
}
function syncEditorCategoryOptions() {
  if (!editing || !$('editor').open) return;
  const select = $('record-category');
  const previous = select.value;
  const kind = editing.kind;
  select.replaceChildren(...categoryOptions(kind));
  if ([...select.options].some(option => option.value === previous)) select.value = previous;
  else select.value = kind === 'events' ? (select.options[0]?.value || '') : '';
  paintEventColor();
}
function openCategoryManager(kind, source = 'settings') {
  if (!documents || busy) return;
  categoryManager = { kind, source, editingId: null, deletingId: null };
  $('category-dialog-title').textContent = `管理${categoryTitle(kind)}`;
  resetCategoryForm();
  renderCategoryManager();
  $('category-dialog').showModal();
}
function closeCategoryManager() {
  if ($('category-dialog').open) $('category-dialog').close();
  categoryManager = null;
  if (!$('editor').open && documents) renderCurrentPage();
  else syncEditorCategoryOptions();
}

/* ---------- Clipboard ---------- */

function normalizeClipboardEvent(saved) {
  if (!saved || typeof saved !== 'object') return null;
  const { title, location, notes, allDay, important, startTime, endTime } = saved;
  if (typeof title !== 'string' || typeof location !== 'string' || typeof notes !== 'string' ||
    typeof allDay !== 'boolean' || typeof important !== 'boolean' ||
    typeof startTime !== 'string' || typeof endTime !== 'string') return null;
  const color = saved.color === null ? null : normalizeHex(saved.color);
  return {
    title, location, notes, allDay, important, startTime, endTime,
    categoryId: typeof saved.categoryId === 'string' ? saved.categoryId : '',
    color,
  };
}
function readEventClipboard() {
  try { return normalizeClipboardEvent(JSON.parse(localStorage.getItem(EVENT_CLIPBOARD_KEY))); }
  catch { return null; }
}
function readDayClipboard() {
  try {
    const saved = JSON.parse(localStorage.getItem(DAY_CLIPBOARD_KEY));
    if (!saved || !Array.isArray(saved.events) || !saved.events.length) return null;
    const items = saved.events.map(normalizeClipboardEvent);
    return items.every(Boolean) ? items : null;
  } catch { return null; }
}
function captureEditorEventFields() {
  const categoryId = $('record-category').value;
  const color = editing.eventColorMode === 'custom' ? normalizeHex(editing.eventCustomColor) : null;
  return {
    title: $('record-title').value, categoryId, color,
    location: $('event-location').value, notes: $('record-notes').value,
    allDay: $('event-all-day').checked, important: $('record-important').checked,
    startTime: $('event-start').value, endTime: $('event-end').value,
  };
}
function eventToClipboardFields(event) {
  return {
    title: event.title, categoryId: dates.categoryId(event, documents.events.categories),
    color: normalizeHex(event.color), location: event.location || '', notes: event.notes || '',
    allDay: event.allDay === true, important: event.important === true,
    startTime: event.startTime || '09:00', endTime: event.endTime || '10:00',
  };
}
function copyEventFields() {
  if (!editing || editing.kind !== 'events') return;
  eventClipboard = captureEditorEventFields();
  try { localStorage.setItem(EVENT_CLIPBOARD_KEY, JSON.stringify(eventClipboard)); } catch {}
  updateCopyPasteButtons();
  notify('已复制日程字段');
}
function pasteEventFields() {
  if (!editing || editing.kind !== 'events' || !eventClipboard) return;
  const copied = eventClipboard;
  $('record-title').value = copied.title;
  const categoryId = documents.events.categories.some(item => item.id === copied.categoryId)
    ? copied.categoryId : (documents.events.categories[0]?.id || '');
  $('record-category').value = categoryId;
  editing.eventColorMode = copied.color ? 'custom' : 'follow';
  editing.eventCustomColor = copied.color || documents.events.categories.find(item => item.id === categoryId)?.color || '#39999d';
  editing.colorTouched = true;
  $('event-location').value = copied.location;
  $('record-notes').value = copied.notes;
  $('event-all-day').checked = copied.allDay;
  $('record-important').checked = copied.important;
  $('event-start').value = copied.startTime;
  $('event-end').value = copied.endTime;
  updateTimeFields();
  paintEventColor();
  notify('已粘贴日程字段，保存后生效。');
}
function copyDay() {
  if (busy) return;
  const events = dates.sortEvents(documents.events.events.filter(event => event.date === state.selectedDate));
  if (!events.length) return;
  dayClipboard = events.map(eventToClipboardFields);
  try { localStorage.setItem(DAY_CLIPBOARD_KEY, JSON.stringify({ version: 1, events: dayClipboard })); } catch {}
  updateDayCopyPasteButtons();
  notify('已复制当天日程');
}
async function pasteDay() {
  if (busy || !dayClipboard) return;
  const targetDate = state.selectedDate;
  const categories = documents.events.categories;
  const items = dayClipboard.map(fields => ({
    ...fields,
    categoryId: categories.some(category => category.id === fields.categoryId) ? fields.categoryId : (categories[0]?.id || ''),
    date: targetDate,
  }));
  const beforeIds = new Set(documents.events.events.map(event => event.id));
  busy = true;
  updateActionAvailability();
  try {
    const next = await repository.mutate('events', { type: 'createMany', events: items });
    documents = next;
    rebuildEntries();
    const newIds = new Set(next.events.events.filter(event => !beforeIds.has(event.id)).map(event => event.id));
    renderCurrentPage();
    notify(`已粘贴 ${items.length} 条日程`, async () => {
      if (busy) return false;
      busy = true;
      try {
        const current = await repository.read();
        const events = current.events.events.filter(event => !newIds.has(event.id));
        documents = await repository.mutate('events', { type: 'replaceAll', events, categories: current.events.categories });
        rebuildEntries();
        renderCurrentPage();
        return '已撤销粘贴';
      } catch (error) { notify(error.message); return false; }
      finally { busy = false; updateActionAvailability(); }
    });
  } catch (error) { notify(error.message); }
  finally { busy = false; updateActionAvailability(); }
}

/* ---------- Countdowns (special days) ---------- */

function openCountdownManager() {
  if (!documents || busy) return;
  countdownEditing = null;
  countdownColorTouched = false;
  $('countdown-form').reset();
  $('countdown-color').value = '#c75b55';
  $('countdown-form-title').textContent = '添加特殊日';
  $('cancel-countdown-edit').hidden = true;
  $('countdown-error').hidden = true;
  $('countdown-date-lunar').hidden = true;
  $('countdown-repeat').disabled = false;
  $('countdown-lead').disabled = false;
  updateCountdownLeadOptions(null, 'countdown');
  renderCountdownList();
  $('countdown-editor').open = false;
  $('countdown-editor').querySelector('summary').textContent = '新增特殊日';
  $('countdown-dialog').showModal();
}
function updateCountdownLeadOptions(selected, kind) {
  const select = $('countdown-lead');
  const values = [null, 0, 1, 3, 7, 14, 30, 60, 365];
  select.replaceChildren(...values.map(value => new Option(value === null ? '不限制' : `提前 ${value} 天`, value === null ? '' : String(value))));
  if (selected !== null && selected !== undefined && !values.includes(selected)) select.append(new Option(`提前 ${selected} 天`, String(selected)));
  select.value = selected === null || selected === undefined ? '' : String(selected);
  select.disabled = kind === 'countup';
  if (kind === 'countup') select.value = '';
}
function renderCountdownList() {
  const list = $('countdown-list');
  list.replaceChildren();
  const items = [...countdownItems()].sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) ||
    a.date.localeCompare(b.date) || String(a.createdAt).localeCompare(String(b.createdAt)));
  if (!items.length) { $('countdown-empty').hidden = false; return; }
  $('countdown-empty').hidden = true;
  for (const item of items) {
    const rule = countdownRules.describe(item, todayStr);
    const dateInfo = countdownDateInfo(item);
    const card = el('article', `countdown-item${item.pinned ? ' is-pinned' : ''}`);
    card.dataset.id = item.id;
    card.dataset.kind = item.kind;
    paintCountdownColor(card, item);
    const main = el('button', 'countdown-main record-body');
    main.type = 'button';
    main.setAttribute('aria-label', `编辑特殊日：${item.title}`);
    main.addEventListener('click', () => editCountdown(item));
    main.append(el('div', 'countdown-title', item.title));
    const meta = el('div', 'countdown-meta');
    meta.append(el('span', '', dateInfo.listLabel));
    if (rule) meta.append(el('span', 'countdown-days', rule.label));
    main.append(meta);
    const actions = el('div', 'countdown-actions');
    const pin = button('icon-button quiet', item.pinned ? '取消置顶' : '置顶', 'pin');
    pin.setAttribute('aria-pressed', String(Boolean(item.pinned)));
    pin.addEventListener('click', async () => {
      if (busy) return;
      if (await performMutation('countdowns', { type: 'pin', id: item.id }, { render: false })) {
        renderCountdownList();
        if (!$('editor').open) renderCurrentPage();
      }
    });
    const remove = button('icon-button quiet', `删除特殊日：${item.title}`, 'trash');
    remove.addEventListener('click', () => deleteCountdown(item));
    actions.append(pin, remove);
    card.append(main, actions);
    list.append(card);
  }
}
function editCountdown(item) {
  $('countdown-editor').open = true;
  $('countdown-editor').querySelector('summary').textContent = '编辑特殊日';
  countdownEditing = { id: item.id, calendar: item.dateCalendar || null, originalColor: item.color ?? null };
  countdownColorTouched = false;
  $('countdown-title').value = item.title;
  $('countdown-date').value = item.date;
  $('countdown-kind').value = item.kind;
  $('countdown-repeat').value = item.repeat;
  $('countdown-notes').value = item.notes || '';
  $('countdown-pinned').checked = item.pinned === true;
  $('countdown-color').value = normalizeHex(item.color) || '#c75b55';
  $('countdown-form-title').textContent = '编辑特殊日';
  $('cancel-countdown-edit').hidden = false;
  $('countdown-error').hidden = true;
  const kind = item.kind;
  $('countdown-repeat').disabled = kind === 'countup';
  if (kind === 'countup') $('countdown-repeat').value = 'none';
  updateCountdownLeadOptions(item.leadDays, kind);
  paintDateCalendarHint('countdown-date');
  $('countdown-form').scrollIntoView({ block: 'nearest' });
}
async function submitCountdown(event) {
  event.preventDefault();
  if (busy) return;
  const kind = $('countdown-kind').value;
  const repeat = kind === 'countup' ? 'none' : $('countdown-repeat').value;
  const leadValue = $('countdown-lead').value;
  const command = {
    type: countdownEditing?.id ? 'update' : 'create', id: countdownEditing?.id,
    title: $('countdown-title').value,
    date: $('countdown-date').value,
    dateCalendar: countdownEditing?.calendar || null,
    kind, repeat,
    leadDays: kind === 'countup' || leadValue === '' ? null : Number(leadValue),
    pinned: $('countdown-pinned').checked,
    color: countdownEditing?.id && !countdownColorTouched
      ? normalizeHex(countdownEditing.originalColor)
      : normalizeHex($('countdown-color').value),
    notes: $('countdown-notes').value,
  };
  busy = true;
  $('save-countdown').disabled = true;
  $('countdown-error').hidden = true;
  try {
    documents = await repository.mutate('countdowns', command);
    rebuildEntries();
    countdownEditing = null;
    countdownColorTouched = false;
    $('countdown-form').reset();
    $('countdown-color').value = '#c75b55';
    $('countdown-form-title').textContent = '添加特殊日';
    $('countdown-editor').open = false;
    $('countdown-editor').querySelector('summary').textContent = '新增特殊日';
    $('cancel-countdown-edit').hidden = true;
    $('countdown-date-lunar').hidden = true;
    $('countdown-repeat').disabled = false;
    $('countdown-lead').disabled = false;
    updateCountdownLeadOptions(null, 'countdown');
    renderCountdownList();
    renderCurrentPage();
    notify('特殊日已保存在本机');
  } catch (error) { showError('countdown-error', error); }
  finally { busy = false; $('save-countdown').disabled = false; updateActionAvailability(); }
}
function deleteCountdown(item) {
  if (busy) return;
  pendingCountdownDelete = item;
  $('delete-title').textContent = '删除这条记录？';
  $('delete-description').textContent = `将删除特殊日“${item.title}”，10 秒内可在提示中撤销。`;
  $('delete-dialog').showModal();
}
async function confirmCountdownDelete() {
  const item = pendingCountdownDelete;
  if (!item || busy) return;
  const index = countdownItems().findIndex(entry => entry.id === item.id);
  if (index < 0) return;
  const copy = clone(item);
  if (await performMutation('countdowns', { type: 'delete', id: item.id }, { render: false })) {
    pendingCountdownDelete = null;
    $('delete-dialog').close();
    countdownEditing = null;
    if ($('countdown-dialog').open) $('countdown-dialog').close();
    renderCurrentPage();
    notify('特殊日已删除', async () => {
      const restored = await performMutation('countdowns', { type: 'restore', item: copy, index });
      return restored ? '已撤销删除' : false;
    });
  }
}
function closeCountdownManager() {
  if ($('countdown-dialog').open) $('countdown-dialog').close();
  countdownEditing = null;
  if (!$('editor').open && documents) renderCurrentPage();
}
function renderDayCountdownSummary() {
  const section = $('day-countdowns-section');
  const items = countdownItems();
  if (!items.length) { section.hidden = true; return; }
  section.hidden = false;
  const matches = countdownRules.forDate(items, state.selectedDate);
  $('day-countdowns').hidden = !countdownExpanded;
  $('toggle-day-countdowns')?.setAttribute('aria-expanded', String(countdownExpanded));
  const summary = [];
  const count = matches.length;
  if (!count) summary.push(el('p', 'empty-state', '当天没有特殊日，点“管理”查看全部。'));
  for (const item of matches) {
    const card = el('article', `countdown-item${item.pinned ? ' is-pinned' : ''}`);
    card.dataset.kind = item.kind;
    paintCountdownColor(card, item);
    const dateInfo = countdownDateInfo(item);
    const main = el('div', 'countdown-main');
    main.append(el('div', 'countdown-title', item.title));
    const meta = el('div', 'countdown-meta');
    const rule = countdownRules.describe(item, state.selectedDate);
    meta.append(el('span', '', dateInfo.summaryLabel), el('span', '', item.repeat === 'yearly' ? '每年重复' : '不重复'), el('span', 'countdown-days', rule?.label || '当天'));
    if (item.date !== state.selectedDate) {
      meta.append(el('span', '', dateInfo.lunar ? dateInfo.startLabel : `起始 ${formatDateFull(item.date)}`));
    }
    main.append(meta);
    card.append(main);
    summary.push(card);
  }
  $('day-countdowns').replaceChildren(...summary);
  const headerButton = $('manage-countdowns');
  headerButton.textContent = count ? `管理（${count}）` : '管理';
}
function toggleCountdownSection() {
  countdownExpanded = !countdownExpanded;
  const toggle = $('toggle-day-countdowns');
  if (toggle) toggle.setAttribute('aria-expanded', String(countdownExpanded));
  $('day-countdowns').hidden = !countdownExpanded;
}

/* ---------- Import and export ---------- */

async function loadDemoData() {
  if (busy) return;
  busy = true;
  const button = $('load-demo-data');
  button.disabled = true;
  const anchorDate = localDate(clock());
  let loaded = false;
  try {
    const backup = await demoData.createMobileDemoBackup({ now: clock(), anchorDate });
    const counts = await repository.prepareImport([{ text: JSON.stringify(backup) }]);
    if (counts.events + counts.tasks + (counts.countdowns || 0) === 0) {
      repository.cancelImport();
      notify('当天的演示样例已载入，已有记录及修改已保留');
    } else {
      documents = await repository.importBackup();
      rebuildEntries();
      notify(`已添加 ${counts.events} 项演示日程、${counts.tasks} 项任务和 ${counts.countdowns || 0} 个特殊日`);
    }
    loaded = true;
  } catch (error) {
    repository.cancelImport();
    notify(error.message || String(error));
  } finally {
    busy = false;
    button.disabled = false;
  }
  if (!loaded) return;
  saveDayContentScroll();
  now = clock();
  todayStr = localDate(now);
  state.selectedDate = anchorDate;
  state.monthDate = anchorDate;
  state.calendarView = 'day';
  writeStored('calender-calendar-view', 'day');
  if (state.page !== 'calendar') switchPage('calendar');
  else renderCalendar();
  if (isMobileDayPageActive()) {
    dayCalendar.onTodayChanged();
    dayCalendar.setLevel(0, { animate: false });
  }
}

async function chooseFiles() {
  if (busy) return;
  const files = [...$('backup-files').files];
  if (!files.length) return;
  if (files.length > 2 || files.reduce((sum, file) => sum + file.size, 0) > MAX_BACKUP_BYTES) {
    notify('请选择最多两份 JSON 文件，总大小不超过 24 MB。');
    $('backup-files').value = '';
    return;
  }
  busy = true;
  $('choose-backup').disabled = true;
  try {
    const incoming = await Promise.all(files.map(async file => ({ text: await file.text() })));
    const counts = await repository.prepareImport(incoming);
    const special = counts.countdowns ? `、${counts.countdowns} 个特殊日` : '';
    const skipped = counts.skippedEvents + counts.skippedTasks + (counts.skippedCountdowns || 0);
    $('import-summary').textContent = `将新增 ${counts.events} 项日程、${counts.tasks} 项任务${special}；跳过 ${skipped} 项已有记录。`;
    $('import-error').hidden = true;
    $('confirm-import').disabled = (counts.events + counts.tasks + (counts.countdowns || 0)) === 0;
    $('import-dialog').showModal();
  } catch (error) { notify(error.message); }
  finally { busy = false; $('choose-backup').disabled = false; $('backup-files').value = ''; }
}
async function confirmImport() {
  if (busy) return;
  busy = true;
  $('confirm-import').disabled = true;
  try {
    documents = await repository.importBackup();
    rebuildEntries();
    renderCurrentPage();
    $('import-dialog').close();
    notify('备份已导入，数据已保存到本机');
  } catch (error) { showError('import-error', error); }
  finally { busy = false; $('confirm-import').disabled = false; }
}
async function exportBackup(full = false) {
  if (busy) return;
  busy = true;
  const exportButton = $(full ? 'export-backup-v2' : 'export-backup');
  exportButton.disabled = true;
  try {
    const data = full
      ? await (repository.exportBackupV2 ? repository.exportBackupV2() : Promise.reject(new Error('当前版本不支持完整备份。')))
      : await repository.exportBackup();
    const result = await saveBackup(data, full ? `Calender-full-${new Date().toISOString().slice(0, 10)}.json` : undefined);
    if (result.saved) notify(full ? '完整备份已导出' : '兼容备份已导出');
  } catch (error) { notify(error.message || String(error)); }
  finally { busy = false; exportButton.disabled = false; }
}

/* ---------- Swipe and clock ---------- */

function initializeCalendarSwipe() {
  // The week header browses periods while its time grid scrolls vertically.
  // The day calendar retains its own three-stage gestures.
  const surfaces = [
    { element: $('month-view'), view: 'month' },
    { element: $('year-view'), view: 'year' },
    { element: document.querySelector('.app-header'), heading: true },
    { element: document.querySelector('.calendar-heading'), heading: true },
  ];
  for (const { element, view, heading } of surfaces) {
    let gesture = null;
    let suppressClick = false;
    const reset = () => {
      const previous = gesture;
      gesture = null;
      if (previous && element.hasPointerCapture(previous.id)) element.releasePointerCapture(previous.id);
    };
    element.addEventListener('pointerdown', event => {
      if (gesture || event.isPrimary === false) { reset(); return; }
      suppressClick = false;
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      if (!documents || busy || state.page !== 'calendar' || document.querySelector('dialog[open]')) return;
      if (view && state.calendarView !== view) return;
      if (heading && (isMobileDayPageActive() || event.target.closest('button, input, select, textarea, a, [role="menu"]'))) return;
      gesture = { id: event.pointerId, x: event.clientX, y: event.clientY, view: state.calendarView, axis: null };
    });
    element.addEventListener('pointermove', event => {
      if (!gesture || event.pointerId !== gesture.id) return;
      const dx = event.clientX - gesture.x, dy = event.clientY - gesture.y;
      if (!gesture.axis) {
        if (Math.abs(dy) > 14 && Math.abs(dy) >= Math.abs(dx)) gesture.axis = 'y';
        else if (Math.abs(dx) > 14 && Math.abs(dx) > Math.abs(dy) * 1.35) {
          gesture.axis = 'x';
          suppressClick = true;
          try { element.setPointerCapture(event.pointerId); } catch { /* Synthetic/cancelled pointers have no capture. */ }
        }
      }
      if (gesture.axis === 'x') event.preventDefault();
    });
    element.addEventListener('pointerup', event => {
      if (!gesture || event.pointerId !== gesture.id) return;
      const current = gesture;
      const dx = event.clientX - current.x, dy = event.clientY - current.y;
      reset();
      if (current.axis === 'x' && Math.abs(dx) > 52 && Math.abs(dx) > Math.abs(dy) * 1.35
          && state.page === 'calendar' && state.calendarView === current.view && !busy) {
        navigatePeriod(dx < 0 ? 1 : -1);
      }
    });
    element.addEventListener('pointercancel', reset);
    element.addEventListener('lostpointercapture', event => {
      if (event.target === element) reset();
    });
    window.addEventListener('blur', reset);
    document.addEventListener('pointerdown', event => {
      if (gesture && event.pointerId !== gesture.id) reset();
    }, true);
    element.addEventListener('click', event => {
      if (!suppressClick) return;
      suppressClick = false;
      event.preventDefault();
      event.stopPropagation();
    }, true);
  }
  // Hardware keyboards and assistive input can browse without visible arrows.
  document.addEventListener('keydown', event => {
    if (!['PageUp', 'PageDown'].includes(event.key) || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (state.page !== 'calendar' || busy || isMobileDayPageActive() || document.querySelector('dialog[open]')
        || event.target.closest('input, textarea, select, [contenteditable="true"], [role="menu"]')) return;
    event.preventDefault();
    navigatePeriod(event.key === 'PageDown' ? 1 : -1);
  });
}
function refreshMobileAgendaTimeStates() {
  if (!isMobileDayPageActive() || renderedAgendaVersion !== entryVersion || renderedAgendaDate !== state.selectedDate) return false;
  const entries = dayEntries(state.selectedDate);
  const cards = $('agenda').querySelectorAll('.event-card[data-id]');
  if (cards.length !== entries.length) return false;
  for (const card of cards) {
    const entry = entryById.get(card.dataset.id);
    if (!entry) return false;
    const ended = calendarEntryRules.isEndedToday(entry, todayStr, now);
    const ongoing = calendarEntryRules.isOngoingToday(entry, todayStr, now);
    card.classList.toggle('is-ended', ended);
    card.classList.toggle('is-ongoing', ongoing);
  }
  return true;
}

function refreshClock(force = false) {
  const nextNow = clock();
  const nextToday = localDate(nextNow);
  const dayChanged = nextToday !== todayStr;
  now = nextNow;
  todayStr = nextToday;
  // The icon always reflects the real local today, independently of selection.
  paintTodayIcon();
  if (!documents || (!force && !dayChanged) || busy || document.querySelector('dialog[open]')) return;
  if (dayCalendar?.isInteracting()) return;
  if (isMobileDayPageActive() && refreshMobileAgendaTimeStates()) {
    // No entry or date mutation: preserve card nodes, folded notes, focus and scroll.
    dayCalendar?.update();
    paintDayViewHeader();
    return;
  }
  renderCurrentPage();
}
function syncVisualViewport() {
  const height = window.visualViewport?.height || window.innerHeight;
  document.documentElement.style.setProperty('--visual-height', `${Math.round(height)}px`);
  syncDayViewHeight();
  syncWeekViewHeight();
  if (isMobileDayPageActive() && dayCalendar) dayCalendar.resize();
}
function refreshSystemBars() {
  const appearance = currentAppearance();
  void setNativeAppearance({ mode: appearance.mode, background: appearance.background });
  syncAppearance();
}

/* ---------- Event wiring ---------- */

function paintTodayIcon() {
  const todayButton = $('go-today');
  if (!todayButton || todayButton.dataset.todayDate === todayStr) return;
  todayButton.dataset.todayDate = todayStr;
  todayButton.innerHTML = `<span class="go-today-icon">${icons.todayDate(Number(todayStr.slice(8)))}</span><span class="go-today-text">今天</span>`;
}

function paintStaticIcons() {
  const iconsByButton = {
    'plan-previous': 'left', 'plan-next': 'right',
    'copy-day': 'copy', 'paste-day': 'paste',
    'day-more-button': 'more',
    'app-more-button': 'more', 'settings-back': 'left',
    'close-editor': 'close', 'copy-event': 'copy', 'paste-event': 'paste',
    'close-date-picker': 'close', 'close-category-dialog': 'close', 'close-countdown-dialog': 'close',
  };
  for (const [id, name] of Object.entries(iconsByButton)) {
    const node = $(id);
    if (node && !node.querySelector('svg')) {
      node.innerHTML = icon(name);
    }
  }
  paintTodayIcon();
  const chevron = document.querySelector('.view-menu-chevron');
  if (chevron && !chevron.querySelector('svg')) chevron.innerHTML = icon('chevronDown');
}
function initializeControls() {
  paintStaticIcons();
  dayCalendar = createDayCalendar({
    element: $('day-calendar'),
    contentScrollElement: $('day-content-scroll'),
    getSelectedDate: () => state.selectedDate,
    getToday: () => todayStr,
    getEntries: date => dayEntries(date),
    getVersion: () => entryVersion,
    initialLevel: 0,
    onSelectDate: handleDayCalendarSelect,
    onMonthChange: paintDayViewHeader,
  });
  populateTaskControls();
  for (const node of document.querySelectorAll('[data-page]')) node.addEventListener('click', () => switchPage(node.dataset.page));
  for (const node of document.querySelectorAll('[data-calendar-view]')) node.addEventListener('click', () => switchCalendarView(node.dataset.calendarView));
  $('app-more-button').addEventListener('click', () => {
    if ($('app-more-menu').hidden) openAppMoreMenu();
    else closeAppMoreMenu();
  });
  $('app-more-button').addEventListener('keydown', event => {
    if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return;
    event.preventDefault();
    openAppMoreMenu({ focus: true });
    if (event.key === 'ArrowUp') appMenuButtons().at(-1)?.focus();
  });
  $('app-more-menu').addEventListener('keydown', handleAppMenuKeydown);
  $('settings-back').addEventListener('click', () => switchPage(settingsReturnPage));
  $('calendar-view-menu').addEventListener('click', event => { event.stopPropagation(); toggleViewMenu(); });
  $('day-more-button').addEventListener('click', event => { event.stopPropagation(); toggleDayMoreMenu(); });
  $('calendar-legend-toggle').addEventListener('click', () => {
    const help = $('calendar-legend-help');
    help.hidden = !help.hidden;
    $('calendar-legend-toggle').setAttribute('aria-expanded', String(!help.hidden));
  });
  document.addEventListener('click', event => {
    if (!event.target.closest('.app-more-menu-wrap')) closeAppMoreMenu();
    if (!event.target.closest('.calendar-view-menu-wrap')) closeViewMenu();
    if (!event.target.closest('.day-actions')) closeDayMoreMenu();
    if (!event.target.closest('#task-category-menu')) $('task-category-menu').open = false;
  });
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    if ($('task-category-menu').open) {
      $('task-category-menu').open = false;
      $('task-category-label').focus();
      return;
    }
    if (!$('calendar-view-menu-list').hidden) { closeViewMenu(); $('calendar-view-menu').focus(); }
    else if (!$('app-more-menu').hidden) closeAppMoreMenu({ focus: true });
    else if ($('day-more-menu').classList.contains('is-open')) { closeDayMoreMenu(); $('day-more-button').focus(); }
  });
  document.addEventListener('close', event => {
    if (event.target instanceof HTMLDialogElement) syncVisualViewport();
  }, true);
  setupWeekZoomGestures();
  setupWeekEdgeStretch();
  for (const node of document.querySelectorAll('[data-plan-view]')) node.addEventListener('click', () => {
    state.planView = node.dataset.planView;
    writeStored('calender-plan-view', state.planView);
    renderPlan();
  });
  for (const node of document.querySelectorAll('#task-filters [data-filter]')) node.addEventListener('click', () => {
    state.taskView = node.dataset.filter;
    renderTasks();
  });
  $('task-search').addEventListener('input', event => { state.taskSearch = event.target.value; renderTasks(); });
  $('task-sort').addEventListener('change', event => { state.taskSort = event.target.value; renderTasks(); });
  $('recent-toggle').addEventListener('click', () => { state.recentCollapsed = !state.recentCollapsed; renderTasks(); });
  $('go-today').addEventListener('click', () => { goToday(); closeAppMoreMenu({ focus: true }); });
  $('add-event').addEventListener('click', () => openEditor('events'));
  $('add-day-task').addEventListener('click', () => openEditor('tasks', null, { plannedDate: state.selectedDate }));
  $('add-task').addEventListener('click', () => openEditor('tasks'));
  $('add-plan-task').addEventListener('click', () => openEditor('tasks', null, { plannedDate: state.selectedDate }));
  $('add-plan-day-task').addEventListener('click', () => openEditor('tasks', null, { plannedDate: state.selectedDate }));
  $('plan-previous').addEventListener('click', () => navigatePlan(-1));
  $('plan-next').addEventListener('click', () => navigatePlan(1));
  $('plan-today').addEventListener('click', () => { state.selectedDate = todayStr; state.monthDate = todayStr; renderPlan(); });
  $('toggle-plan-pool').addEventListener('click', () => { state.poolExpanded = !state.poolExpanded; renderPlanSidePanel(); });
  $('copy-day').addEventListener('click', () => { copyDay(); closeDayMoreMenu(); });
  $('paste-day').addEventListener('click', () => { pasteDay(); closeDayMoreMenu(); });
  $('year-date-button').addEventListener('click', () => {
    const input = $('year-date-input');
    input.value = state.selectedDate;
    if (typeof input.showPicker === 'function') { try { input.showPicker(); return; } catch {} }
    input.focus(); input.click();
  });
  $('year-date-input').addEventListener('change', event => {
    if (validDate(event.target.value)) selectYearDate(event.target.value);
  });
  $('week-timeline-scroll').addEventListener('scroll', saveWeekScroll, { passive: true });
  $('week-entry-close').addEventListener('click', closeWeekEntryDetails);
  $('week-agenda-details').addEventListener('toggle', event => {
    if (event.currentTarget.open) closeWeekEntryDetails();
  });
  $('week-panel').addEventListener('click', event => {
    const dateNode = event.target.closest('[data-week-date]');
    if (dateNode) selectCalendarDate(dateNode.dataset.weekDate);
  });
  for (const id of ['day-timeline', 'plan-timeline']) $(id).addEventListener('click', event => {
    const entryNode = event.target.closest('[data-entry-id]');
    if (entryNode) openEntryEditor(entryById.get(entryNode.dataset.entryId));
  });
  $('year-view').addEventListener('click', event => {
    const monthNode = event.target.closest('[data-year-month-open]');
    if (monthNode) { openMonthFromYear(monthNode.dataset.yearMonthOpen); return; }
    const dayNode = event.target.closest('[data-year-date]');
    if (dayNode) selectYearDate(dayNode.dataset.yearDate);
  });
  $('plan-overview').addEventListener('click', event => {
    const taskNode = event.target.closest('[data-plan-task-open]');
    if (taskNode) {
      const task = findTask(taskNode.dataset.planTaskOpen);
      if (task) openEditor('tasks', task);
      return;
    }
    const dateNode = event.target.closest('[data-plan-select]');
    if (dateNode) selectPlanDate(dateNode.dataset.planSelect);
  });
  $('close-editor').addEventListener('click', requestCloseEditor);
  $('copy-event').addEventListener('click', copyEventFields);
  $('paste-event').addEventListener('click', pasteEventFields);
  $('event-all-day').addEventListener('change', () => { updateTimeFields(); paintEventColor(); });
  $('task-planned').addEventListener('change', updateTimeFields);
  $('event-date').addEventListener('change', () => { setDateCalendar('event-date', null); updateTimeFields(); });
  $('task-due').addEventListener('change', () => setDateCalendar('task-due', null));
  $('task-planned').addEventListener('change', () => setDateCalendar('task-planned', null));
  $('countdown-date').addEventListener('change', () => setDateCalendar('countdown-date', null));
  $('record-category').addEventListener('change', paintEventColor);
  $('event-color-follow').addEventListener('click', () => { editing.eventColorMode = 'follow'; editing.colorTouched = true; paintEventColor(); });
  $('event-color').addEventListener('input', event => { editing.eventColorMode = 'custom'; editing.eventCustomColor = event.target.value; editing.colorTouched = true; paintEventColor(); });
  $('editor-form').addEventListener('submit', submitEditor);
  $('delete-record').addEventListener('click', () => {
    if (busy || !editing?.item) return;
    $('delete-description').textContent = `将删除${editing.kind === 'events' ? '日程' : '任务'}“${editing.item.title}”，10 秒内可在提示中撤销。`;
    $('delete-dialog').showModal();
  });
  $('cancel-delete').addEventListener('click', () => { if (!busy) $('delete-dialog').close(); });
  $('confirm-delete').addEventListener('click', () => pendingCountdownDelete ? confirmCountdownDelete() : deleteRecord());
  $('delete-dialog').addEventListener('close', () => { pendingCountdownDelete = null; });
  $('discard-dialog').addEventListener('cancel', event => { event.preventDefault(); $('discard-dialog').close(); });
  $('cancel-discard').addEventListener('click', () => $('discard-dialog').close());
  $('confirm-discard').addEventListener('click', () => { $('discard-dialog').close(); closeEditorNow(); });
  for (const node of document.querySelectorAll('[data-lunar-picker]')) node.addEventListener('click', () => openLunarPicker(node.dataset.lunarPicker));
  $('close-date-picker').addEventListener('click', closeLunarPicker);
  $('cancel-lunar').addEventListener('click', closeLunarPicker);
  $('confirm-lunar').addEventListener('click', confirmLunarPicker);
  $('lunar-year').addEventListener('change', () => { populateLunarMonths(Number($('lunar-year').value), null); populateLunarDays(1); updateLunarPreview(); });
  $('lunar-month').addEventListener('change', () => { populateLunarDays(1); updateLunarPreview(); });
  $('lunar-day').addEventListener('change', updateLunarPreview);
  $('manage-task-categories').addEventListener('click', () => openCategoryManager('tasks', 'settings'));
  $('manage-event-categories').addEventListener('click', () => openCategoryManager('events', 'settings'));
  $('manage-category').addEventListener('click', () => editing && openCategoryManager(editing.kind, 'editor'));
  $('close-category-dialog').addEventListener('click', closeCategoryManager);
  $('category-done').addEventListener('click', closeCategoryManager);
  $('category-form').addEventListener('submit', submitCategory);
  $('cancel-category-edit').addEventListener('click', resetCategoryForm);
  $('cancel-category-delete').addEventListener('click', () => { if (categoryManager) { categoryManager.deletingId = null; $('category-delete-panel').hidden = true; } });
  $('confirm-category-delete').addEventListener('click', confirmDeleteCategory);
  $('manage-countdowns').addEventListener('click', openCountdownManager);
  $('toggle-day-countdowns')?.addEventListener('click', toggleCountdownSection);
  $('close-countdown-dialog').addEventListener('click', closeCountdownManager);
  $('countdown-done').addEventListener('click', closeCountdownManager);
  $('countdown-form').addEventListener('submit', submitCountdown);
  $('cancel-countdown-edit').addEventListener('click', () => {
    countdownEditing = null;
    countdownColorTouched = false;
    $('countdown-form').reset();
    $('countdown-color').value = '#c75b55';
    $('countdown-form-title').textContent = '添加特殊日';
    $('countdown-editor').open = false;
    $('countdown-editor').querySelector('summary').textContent = '新增特殊日';
    $('cancel-countdown-edit').hidden = true;
    updateCountdownLeadOptions(null, 'countdown');
    $('countdown-repeat').disabled = false;
    $('countdown-error').hidden = true;
  });
  $('countdown-kind').addEventListener('change', () => {
    const kind = $('countdown-kind').value;
    $('countdown-repeat').disabled = kind === 'countup';
    if (kind === 'countup') $('countdown-repeat').value = 'none';
    updateCountdownLeadOptions(kind === 'countup' ? null : (Number($('countdown-lead').value) || null), kind);
  });
  $('countdown-color').addEventListener('input', () => { countdownColorTouched = true; });
  $('choose-backup').addEventListener('click', () => $('backup-files').click());
  $('load-demo-data').addEventListener('click', loadDemoData);
  $('backup-files').addEventListener('change', chooseFiles);
  $('cancel-import').addEventListener('click', () => { if (!busy) { repository.cancelImport(); $('import-dialog').close(); } });
  $('confirm-import').addEventListener('click', confirmImport);
  $('export-backup').addEventListener('click', () => exportBackup(false));
  $('export-backup-v2').addEventListener('click', () => exportBackup(true));
  $('retry').addEventListener('click', initialize);
  $('undo').addEventListener('click', async () => {
    if (busy || !undoAction) return;
    const action = undoAction;
    clearTimeout(toastTimer);
    $('toast').hidden = true;
    undoAction = null;
    const result = await action();
    if (result) notify(typeof result === 'string' ? result : '已撤销');
  });
  for (const dialog of document.querySelectorAll('dialog')) {
    dialog.addEventListener('cancel', event => {
      if (busy) { event.preventDefault(); return; }
      if (dialog.id === 'editor') { event.preventDefault(); requestCloseEditor(); return; }
      if (dialog.id === 'date-picker-dialog') { event.preventDefault(); closeLunarPicker(); return; }
      if (dialog.id === 'category-dialog') { event.preventDefault(); closeCategoryManager(); return; }
      if (dialog.id === 'countdown-dialog') { event.preventDefault(); closeCountdownManager(); return; }
      if (dialog.id === 'discard-dialog') { event.preventDefault(); dialog.close(); return; }
      if (dialog.id === 'import-dialog') repository.cancelImport();
    });
  }
  if (native) {
    App.addListener('backButton', () => {
      if (busy) return;
      const openDialogs = [...document.querySelectorAll('dialog[open]')];
      const dialog = openDialogs.at(-1);
      if (dialog) {
        if (dialog.id === 'editor') requestCloseEditor();
        else if (dialog.id === 'import-dialog') { repository.cancelImport(); dialog.close(); }
        else if (dialog.id === 'date-picker-dialog') closeLunarPicker();
        else if (dialog.id === 'category-dialog') closeCategoryManager();
        else if (dialog.id === 'countdown-dialog') closeCountdownManager();
        else dialog.close();
        return;
      }
      if (!$('app-more-menu').hidden) { closeAppMoreMenu({ focus: true }); return; }
      if ($('day-more-menu').classList.contains('is-open')) { closeDayMoreMenu(); return; }
      if (state.page === 'settings') switchPage(settingsReturnPage);
      else if (state.page !== 'calendar') switchPage('calendar');
      else App.minimizeApp();
    }).catch(error => notify(error.message));
    App.addListener('appStateChange', ({ isActive }) => { if (isActive) { refreshClock(true); refreshSystemBars(); syncVisualViewport(); } }).catch(() => {});
  }
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) { refreshClock(true); refreshSystemBars(); syncVisualViewport(); }
  });
  window.addEventListener('focus', () => refreshClock(true));
  window.addEventListener('resize', () => {
    syncVisualViewport();
    syncPageHeader();
    if (!documents) return;
    if (state.calendarView === 'day') {
      const wanted = wantsMobileDayLayout();
      if (state.page === 'calendar' && wanted !== mobileDayLayoutActive) renderCalendar();
      else syncMobileDayLayout();
    }
    if (state.calendarView === 'week' && state.page === 'calendar') renderCalendar();
  });
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', syncVisualViewport);
    window.visualViewport.addEventListener('scroll', syncVisualViewport);
  }
  clockTimer = setInterval(() => refreshClock(true), 60000);
  document.addEventListener('scroll', () => {
    if (!document.querySelector('dialog[open]')) state.scroll[state.page] = window.scrollY;
  }, { passive: true });
  initializeCalendarSwipe();
}

/* ---------- Initialize ---------- */

async function initialize() {
  $('load-error').hidden = true;
  $('loading').hidden = false;
  try {
    // The removed narrow-screen day timeline preference must never hide the agenda.
    try { localStorage.removeItem('calender-day-content-mode'); } catch {}
    documents = await repository.read();
    rebuildEntries();
    const previewView = restorePreviewView();
    applyPageVisibility();
    renderCurrentPage();
    $('content').hidden = false;
    if (state.calendarView === 'day') {
      syncMobileDayLayout();
      if (isMobileDayPageActive() && dayCalendar) dayCalendar.resize();
    }
    if (previewView && Number.isFinite(previewView.scroll) && !isMobileDayPageActive()) requestAnimationFrame(() => window.scrollTo(0, previewView.scroll));
  } catch (error) {
    showError('load-error-text', error);
    $('load-error').hidden = false;
  } finally {
    $('loading').hidden = true;
    syncVisualViewport();
    updateActionAvailability();
  }
}

initializeControls();
initializeAppearance();
syncVisualViewport();
initialize();
