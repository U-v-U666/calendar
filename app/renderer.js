'use strict';

const paths = {
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  pin: '<path d="M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0Z"/><circle cx="12" cy="10" r="2.6"/>',
  star: '<path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-3-5.6 3 1.1-6.2L3 9.6l6.2-.9L12 3Z"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  edit: '<path d="M17 3a2.85 2.85 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/><path d="m15 5 4 4"/>',
  plus: '<path d="M5 12h14M12 5v14"/>',
  unschedule: '<rect x="4" y="5" width="16" height="16" rx="2"/><path d="M8 3v4m8-4v4M4 10h16M9 15h6"/>',
};
const icon = name => `<svg viewBox="0 0 24 24" aria-hidden="true">${paths[name] || ''}</svg>`;
const $ = id => document.getElementById(id);

const state = { tasks: [], categories: [], view: 'all', categoryFilter: null, search: '', sort: 'due', collapsed: new Set(), recentCollapsed: false, ready: false };
const TASK_VIEWS = { all: '全部待办', upcoming: '7天内到期', important: '重要', undated: '无截止日期', completed: '已完成' };
const UNCATEGORIZED_TASKS = { id: '', name: '未分类', color: '#929da7' };
const TASK_GROUPS = [
  ['overdue', '已逾期'], ['today', '今天到期'], ['upcoming', '未来 7 天'], ['later', '更晚'], ['undated', '无截止日期'],
];
const RECENT_COMPLETED_WINDOW_MS = 24 * 60 * 60 * 1000;
const pendingTaskToggles = new Set();
let taskPress = null;
let deferredTaskRender = null;
let activeCurtain = null;
function stopCurtain() {
  activeCurtain?.cancel();
  activeCurtain = null;
}
function groupRows(heading) {
  const rows = [];
  for (let node = heading.nextElementSibling; node && node.classList.contains('task-row'); node = node.nextElementSibling) rows.push(node);
  return rows;
}
let editingId = null;
let undo = null;
let toastTimer;
let actionQueue = Promise.resolve();
let today = localDate();
let savedCalendarView = 'month';
try {
  const savedView = localStorage.getItem('calender-calendar-view');
  if (['day', 'month', 'week', 'year'].includes(savedView)) savedCalendarView = savedView;
} catch {}
const calendar = { events: [], date: today, month: today.slice(0, 7), ready: false, view: savedCalendarView };
const dates = window.CalenderDates;
const lunar = window.CalenderLunar;
const holidays = window.CalenderHolidays;
const motion = window.CalenderMotion;
const dateFields = window.CalenderDateFields;
dateFields.init({ today: localDate, onError: toast });
const EVENT_KIND_LABELS = { course: '课程', personal: '个人日程', important: '重要' };
const NO_EVENTS = [];
let calendarEntries = [];
let calendarEvents = new Map();
let renderedEvents, renderedCategories, renderedTasks, renderedTaskCategories, renderedTaskSignature;
const calendarScroller = new window.CalenderScroller({
  viewport: $('calendar-scroll'), grid: $('calendar-days'), dates,
  createDay: createCalendarDay, paintDay: paintCalendarDay,
  onMonthChange: month => { if (calendar.month !== month) { calendar.month = month; renderMonthHeading(); } },
});
const weekView = new window.CalenderWeekView({
  element: $('week-view'), dates, icon, paintEvent,
  onChangeWeek: date => selectDate(date, false, 'nearest', { direction: Math.sign(date.localeCompare(calendar.date)) }),
  onCreate: defaults => openEventDialog(null, defaults),
  onEdit: editCalendarEntry,
});
const dayTimeline = new window.CalenderWeekView({
  element: $('day-timeline'), dates, icon, paintEvent, singleDay: true,
  onChangeWeek: date => planView.selectDate(date),
  onCreate: defaults => openEventDialog(null, defaults),
  onEdit: editCalendarEntry,
});
const yearView = new window.CalenderYearView({
  element: $('year-view'), dates,
  onSelect: date => selectDate(date, false, 'year'),
  onOpenDay: date => { calendar.date = date; setCalendarView('month'); },
  onChangeYear: direction => navigateCalendar(direction),
});
const planView = new window.CalenderPlanView({
  element: $('plan-page'), dates, motion, icon, renderTask,
  taskCategory: taskCategoryById,
  compareTasks, formatTaskDate, onMutate: mutate,
  onCreate: date => openDialog(null, { plannedDate: date, categoryId: '' }),
  onEditTask: (task, focusDate) => openDialog(task, { focus: focusDate ? 'task-plan-date' : 'task-title' }),
  onError: message => toast(message),
  onChange: viewChanged => {
    if (viewChanged) planSwipe.reset();
    const update = () => {
      if (planView.view === 'day') calendar.date = planView.date || today;
      if (currentPage === 'calendar') renderCalendar();
      else renderPlan();
      if (viewChanged && planView.view === 'day' && planView.date === today) dayTimeline.revealTime();
    };
    if (viewChanged && currentPage === 'plan') motion.crossfade($('plan-content'), update);
    else update();
  },
  onDayToday: () => dayTimeline.revealTime(),
});
let currentPage = 'calendar';
let calendarPreview = null;
const calendarSwipe = new window.CalenderSwipe({
  element: document, viewport: $('calendar-content'),
  context: () => currentPage === 'calendar' && calendar.ready && !document.querySelector('dialog[open]') ? calendar.view : '',
  onPreview: (direction, axis) => previewCalendarPage(direction, axis),
});
const planSwipe = new window.CalenderSwipe({
  element: document, viewport: $('plan-content'),
  context: () => currentPage === 'plan' && state.ready && !planView.draggedTask && !document.querySelector('dialog[open]') ? planView.view : '',
  onPreview: direction => planView.previewPage(direction),
});
window.calender.onTouchpadPhase(phase => {
  calendarSwipe.onTouchpadPhase(phase);
  planSwipe.onTouchpadPhase(phase);
});
let dailyScroll = null;
let settingsReturnPage = 'calendar';
let editingEventId = null;
let eventActionQueue = Promise.resolve();
let countdowns = [];
let countdownReady = false;
let countdownError = '';
let countdownActionQueue = Promise.resolve();
let editingCountdownId = null;
const EVENT_CLIPBOARD_KEY = 'calender-event-clipboard';
const DAY_CLIPBOARD_KEY = 'calender-day-clipboard';
const TASK_CLIPBOARD_KEY = 'calender-task-clipboard';
let eventClipboard = readEventClipboard();
let dayClipboard = readDayClipboard();
let taskClipboard = readTaskClipboard();
let dayActionBusy = false;
const MAX_UNDO_STEPS = 100;
const undoStack = [];
let undoBusy = false;
const countdownView = new window.CalenderCountdownView({
  icon, onCreate: () => openCountdownDialog(), onEdit: openCountdownDialog,
  onPin: id => mutateCountdown({ type: 'pin', id }), onSelect: goToCountdownDate,
  onError: toast, onRetry: loadCountdowns,
});

function pushUndo(entry) {
  undoStack.push(entry);
  if (undoStack.length > MAX_UNDO_STEPS) undoStack.shift();
  return entry;
}

function removeUndoEntry(entry) {
  if (!entry) return;
  const index = undoStack.lastIndexOf(entry);
  if (index >= 0) undoStack.splice(index, 1);
}

function localDate(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function normalizeClipboardEvent(saved) {
  if (!saved || typeof saved !== 'object') return null;
  const { title, location, notes, allDay, important, startTime, endTime } = saved;
  if (typeof title !== 'string' || typeof location !== 'string' || typeof notes !== 'string' ||
      typeof allDay !== 'boolean' || typeof important !== 'boolean' ||
      typeof startTime !== 'string' || typeof endTime !== 'string') return null;
  return {
    title, location, notes, allDay, important, startTime, endTime,
    categoryId: typeof saved.categoryId === 'string' ? saved.categoryId : '',
    color: saved.color === null ? null : (typeof saved.color === 'string' && /^#[0-9a-f]{6}$/i.test(saved.color) ? saved.color : null),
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
    const events = saved.events.map(normalizeClipboardEvent);
    return events.every(Boolean) ? events : null;
  } catch { return null; }
}

function readTaskClipboard() {
  try {
    const saved = JSON.parse(localStorage.getItem(TASK_CLIPBOARD_KEY));
    if (!saved || typeof saved !== 'object') return null;
    const { title, categoryId, notes, important, plannedStartTime, plannedEndTime } = saved;
    if (typeof title !== 'string' || typeof categoryId !== 'string' || typeof notes !== 'string' ||
        typeof important !== 'boolean' || typeof plannedStartTime !== 'string' || typeof plannedEndTime !== 'string') return null;
    return { title, categoryId, notes, important, plannedStartTime, plannedEndTime };
  } catch { return null; }
}

function captureEventFields() {
  return {
    title: $('event-title').value,
    categoryId: $('event-category').value,
    color: eventColor,
    location: $('event-location').value,
    notes: $('event-notes').value,
    allDay: $('event-all-day').checked,
    important: $('event-important').checked,
    startTime: $('event-start').value,
    endTime: $('event-end').value,
  };
}

function syncEventTools() {
  const busy = $('save-event').disabled;
  $('copy-event').disabled = busy;
  $('paste-event').disabled = busy || !eventClipboard;
  $('paste-event').title = eventClipboard ? '粘贴日程' : '粘贴板中暂无日程';
}

function copyEventToClipboard() {
  if ($('copy-event').disabled) return;
  eventClipboard = captureEventFields();
  try { localStorage.setItem(EVENT_CLIPBOARD_KEY, JSON.stringify(eventClipboard)); } catch {}
  syncEventTools();
  toast('已复制');
}

function pasteEventFromClipboard() {
  if ($('paste-event').disabled || !eventClipboard) return;
  const data = eventClipboard;
  $('event-title').value = data.title;
  const category = calendar.categories.some(item => item.id === data.categoryId)
    ? data.categoryId : dates.categoryId(null, calendar.categories);
  selectCategory(category, data.color);
  $('event-location').value = data.location;
  $('event-notes').value = data.notes;
  $('event-all-day').checked = data.allDay;
  $('event-important').checked = data.important;
  $('event-start').value = data.startTime;
  $('event-end').value = data.endTime;
  $('event-start-picker').value = normalizeTime(data.startTime) || '';
  $('event-end-picker').value = normalizeTime(data.endTime) || '';
  syncAllDay();
  toast('已粘贴日程，保存后生效。');
}

function captureTaskFields() {
  return {
    title: $('task-title').value,
    categoryId: $('task-category').value,
    notes: $('task-notes').value,
    important: $('task-important').checked,
    plannedStartTime: $('task-plan-start').value,
    plannedEndTime: $('task-plan-end').value,
  };
}

function syncTaskTools() {
  const busy = $('save-task').disabled;
  $('copy-task').disabled = busy;
  $('paste-task').disabled = busy || !taskClipboard;
  $('paste-task').title = taskClipboard ? '粘贴事项' : '粘贴板中暂无事项';
}

function copyTaskToClipboard() {
  if ($('copy-task').disabled) return;
  taskClipboard = captureTaskFields();
  try { localStorage.setItem(TASK_CLIPBOARD_KEY, JSON.stringify(taskClipboard)); } catch {}
  syncTaskTools();
  toast('已复制');
}

function pasteTaskFromClipboard() {
  if ($('paste-task').disabled || !taskClipboard) return;
  const data = taskClipboard;
  $('task-title').value = data.title;
  setTaskCategorySelection('task-category', data.categoryId);
  $('task-notes').value = data.notes;
  $('task-important').checked = data.important;
  $('task-plan-start').value = data.plannedStartTime;
  $('task-plan-end').value = data.plannedEndTime;
  $('task-plan-start-picker').value = normalizeTime(data.plannedStartTime) || '';
  $('task-plan-end-picker').value = normalizeTime(data.plannedEndTime) || '';
  $('form-error').textContent = '';
  toast('已粘贴事项，保存后生效。');
}

function eventToClipboardFields(event) {
  return {
    title: event.title,
    categoryId: dates.categoryId(event, calendar.categories),
    color: event.color ?? null,
    location: event.location || '',
    notes: event.notes || '',
    allDay: event.allDay === true,
    important: event.important === true,
    startTime: event.startTime || '09:00',
    endTime: event.endTime || '10:00',
  };
}

function syncAgendaTools() {
  const hasEvents = calendar.ready && calendar.events.some(event => event.date === calendar.date);
  $('copy-day').disabled = !hasEvents || dayActionBusy;
  $('copy-day').title = hasEvents ? '复制当天日程' : '当天暂无可复制日程';
  $('paste-day').disabled = !calendar.ready || dayActionBusy || !dayClipboard;
  $('paste-day').title = dayClipboard ? `粘贴当天日程（${dayClipboard.length} 项）` : '粘贴板中暂无当天日程';
}

function copyDayToClipboard() {
  if ($('copy-day').disabled) return;
  const events = dates.sortEvents(calendar.events.filter(event => event.date === calendar.date));
  if (!events.length) return;
  dayClipboard = events.map(eventToClipboardFields);
  try { localStorage.setItem(DAY_CLIPBOARD_KEY, JSON.stringify({ version: 1, events: dayClipboard })); } catch {}
  syncAgendaTools();
  toast('已复制');
}

async function pasteDayFromClipboard() {
  if ($('paste-day').disabled || !dayClipboard) return;
  const date = calendar.date;
  const ids = new Set(calendar.categories.map(item => item.id));
  const items = dayClipboard.map(fields => ({
    ...fields,
    categoryId: ids.has(fields.categoryId) ? fields.categoryId : dates.categoryId(null, calendar.categories),
    date,
  }));
  dayActionBusy = true;
  syncAgendaTools();
  try {
    await mutateEvent({ type: 'createMany', events: items });
    toast(`已粘贴 ${items.length} 条日程`);
  } catch (error) {
    toast(error.message);
  } finally {
    dayActionBusy = false;
    syncAgendaTools();
  }
}

// Compare calendar dates in UTC so a local daylight-saving change cannot shift the countdown.
function deadlineDays(date, base = today) {
  return date ? (Date.parse(date) - Date.parse(base)) / 86400000 : null;
}

function taskGroup(task) {
  const days = deadlineDays(task.dueDate);
  if (days === null) return 'undated';
  if (days < 0) return 'overdue';
  if (days === 0) return 'today';
  return days <= 7 ? 'upcoming' : 'later';
}

function matchesTaskView(task, view) {
  if (view === 'completed') return task.completed;
  if (task.completed) return false;
  if (view === 'upcoming') return ['today', 'upcoming'].includes(taskGroup(task));
  if (view === 'important') return task.important;
  if (view === 'undated') return !task.dueDate;
  return true;
}

function taskCategoryById(id) {
  return id === '' ? UNCATEGORIZED_TASKS : state.categories.find(item => item.id === id);
}

function matchesTaskCategory(task) {
  return state.categoryFilter === null || task.categoryId === state.categoryFilter;
}

function paintTaskCategorySelect(select) {
  select.parentElement.style.setProperty('--stripe', taskCategoryById(select.value)?.color || UNCATEGORIZED_TASKS.color);
  if (select.id === 'task-category') $('edit-task-category').disabled = !select.value;
}

function setTaskCategorySelection(id, value) {
  const select = $(id);
  select.value = taskCategoryById(value) ? value : '';
  paintTaskCategorySelect(select);
}

function syncTaskCategories(categories) {
  if (JSON.stringify(state.categories) === JSON.stringify(categories)) return;
  state.categories = categories;
  if (state.categoryFilter !== null && !taskCategoryById(state.categoryFilter)) {
    state.categoryFilter = null;
    state.collapsed.clear();
  }
  for (const id of ['quick-category', 'task-category']) {
    const select = $(id);
    const selection = select.value;
    select.replaceChildren(new Option(UNCATEGORIZED_TASKS.name, ''), ...categories.map(item => new Option(item.name, item.id)));
    setTaskCategorySelection(id, selection);
  }
}

function selectTaskView(view, categoryFilter = null) {
  const update = () => {
    if (state.view === view && state.categoryFilter === categoryFilter) return;
    state.view = view;
    state.categoryFilter = categoryFilter;
    state.collapsed.clear();
    setTaskCategorySelection('quick-category', categoryFilter ?? '');
    render({ filter: true });
  };
  if (currentPage === 'tasks') motion.crossfade($('task-results'), update, 150);
  else update();
}

function renderTaskCategoryNav() {
  $('new-sidebar-task-category').disabled = !state.ready;
  if (!state.ready) return;
  const counts = new Map();
  for (const task of state.tasks) if (!task.completed) {
    counts.set(task.categoryId, (counts.get(task.categoryId) || 0) + 1);
  }
  motion.updateList($('task-category-nav'), [...state.categories, UNCATEGORIZED_TASKS], (category, previous) => {
    const button = previous || document.createElement('button');
    if (!previous) {
      button.type = 'button';
      button.className = 'nav-item task-category-nav-item';
      button.dataset.id = category.id;
      button.dataset.taskCategory = category.id;
      button.innerHTML = '<span class="task-category-nav-name"></span><span class="nav-count" aria-hidden="true"></span>';
      button.addEventListener('click', () => selectTaskView('all', category.id));
    }
    const count = counts.get(category.id) || 0;
    const selected = state.categoryFilter === category.id;
    button.classList.toggle('active', selected);
    if (selected) button.setAttribute('aria-current', 'page'); else button.removeAttribute('aria-current');
    button.style.setProperty('--stripe', category.color);
    button.querySelector('.task-category-nav-name').textContent = category.name;
    button.querySelector('.nav-count').textContent = count;
    button.setAttribute('aria-label', `${category.name}，${count} 项待办`);
    button.title = category.name;
    return button;
  }, category => JSON.stringify([category, counts.get(category.id), state.categoryFilter === category.id]), { layout: true });
  const categoryNav = $('task-category-nav');
  const activeCategory = state.categoryFilter === null ? -1 : [...state.categories, UNCATEGORIZED_TASKS].findIndex(category => category.id === state.categoryFilter);
  if (activeCategory >= 0) {
    categoryNav.dataset.active = '';
    categoryNav.style.setProperty('--active-category-index', activeCategory);
  } else {
    delete categoryNav.dataset.active;
    categoryNav.style.removeProperty('--active-category-index');
  }
}

function compareCompletedTasks(a, b) {
  const at = Date.parse(a.completedAt) || 0;
  const bt = Date.parse(b.completedAt) || 0;
  if (bt !== at) return bt - at;
  const ac = Date.parse(a.createdAt) || 0;
  const bc = Date.parse(b.createdAt) || 0;
  return bc - ac || String(a.id).localeCompare(String(b.id));
}

function compareTasks(a, b, sort, completed) {
  if (completed) return compareCompletedTasks(a, b);
  const recent = b.createdAt.localeCompare(a.createdAt);
  const important = Number(b.important) - Number(a.important);
  if (sort === 'newest') return recent;
  if (sort === 'important') return important || recent;
  return (a.dueDate || '9999-99-99').localeCompare(b.dueDate || '9999-99-99') || important || recent;
}

function recentCompletedTasks(now = Date.now()) {
  return state.tasks
    .filter(task => {
      if (!task.completed || !task.completedAt) return false;
      const time = Date.parse(task.completedAt);
      return Number.isFinite(time) && time <= now && now - time <= RECENT_COMPLETED_WINDOW_MS;
    })
    .sort(compareCompletedTasks);
}

function completedTimeLabel(iso) {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return '';
  const day = localDate(date);
  const time = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
  if (day === today) return `今天 ${time}`;
  if (day === dates.shiftDay(today, -1)) return `昨天 ${time}`;
  return `${Number(day.slice(5, 7))}月${Number(day.slice(8, 10))}日 ${time}`;
}

function formatTaskDate(date) {
  if (!date) return '—';
  const [year, month, day] = date.split('-');
  return `${year === today.slice(0, 4) ? '' : `${year}年`}${Number(month)}月${Number(day)}日`;
}

function renderTaskGroup(group, previous) {
  const heading = previous || document.createElement('h2');
  if (!previous) {
    heading.className = 'task-group-heading';
    heading.dataset.id = group.id;
    heading.dataset.group = group.groupKey;
    heading.dataset.taskMotion = `group:${group.groupKey}`;
    heading.innerHTML = '<button type="button" data-action="fold"><span class="task-group-chevron" aria-hidden="true"></span><span class="task-group-name"></span><span class="task-group-count"></span></button>';
  }
  heading.querySelector('button').setAttribute('aria-expanded', String(!group.collapsed));
  heading.querySelector('.task-group-name').textContent = group.label;
  heading.querySelector('.task-group-count').textContent = group.count;
  return heading;
}

function render({ layout = false, filter = false } = {}) {
  if (deferredTaskRender) {
    layout ||= deferredTaskRender.layout;
    filter ||= deferredTaskRender.filter;
  }
  if (taskPress) {
    deferredTaskRender = { layout, filter };
    return;
  }
  deferredTaskRender = null;
  stopCurtain();
  const results = $('task-results');
  if (filter) motion.cancelWithin(results);
  const before = layout && !filter ? motion.capture(results, '[data-task-motion]:not([hidden])', 'taskMotion') : null;
  const completed = state.view === 'completed';
  $('view-title').textContent = state.categoryFilter === null ? TASK_VIEWS[state.view] : taskCategoryById(state.categoryFilter).name;
  $('task-today').textContent = `${formatTaskDate(today)} · ${new Intl.DateTimeFormat('zh-CN', { weekday: 'long' }).format(new Date(`${today}T12:00:00`))}`;
  const counts = Object.fromEntries(Object.keys(TASK_VIEWS).map(view => [view, state.tasks.filter(task => matchesTaskView(task, view)).length]));
  document.querySelectorAll('[data-view]').forEach(button => {
    const selected = state.categoryFilter === null && button.dataset.view === state.view;
    button.classList.toggle('active', selected);
    if (selected) button.setAttribute('aria-current', 'page'); else button.removeAttribute('aria-current');
    const count = counts[button.dataset.view];
    button.querySelector('.nav-count').textContent = state.ready ? count : '';
    button.setAttribute('aria-label', state.ready ? `${TASK_VIEWS[button.dataset.view]}，${count} 项` : TASK_VIEWS[button.dataset.view]);
  });
  renderTaskCategoryNav();
  $('sort').value = completed ? 'newest' : state.sort;
  $('sort').querySelector('[value="newest"]').textContent = completed ? '最近完成' : '最近添加';
  $('sort').setAttribute('aria-label', completed ? '任务排序' : '分组内排序');
  if (completed) $('sort').title = '已完成事项按完成时间排序';
  else $('sort').removeAttribute('title');
  const query = state.search.trim().toLocaleLowerCase();
  const filtered = state.tasks.filter(task => matchesTaskView(task, state.view) && matchesTaskCategory(task) && task.title.toLocaleLowerCase().includes(query));
  filtered.sort((a, b) => compareTasks(a, b, completed ? 'newest' : state.sort, completed));
  let items = filtered;
  if (!completed) {
    const groups = Object.fromEntries(TASK_GROUPS.map(([key]) => [key, []]));
    for (const task of filtered) groups[taskGroup(task)].push(task);
    items = [];
    for (const [key, label] of TASK_GROUPS) {
      const tasks = groups[key];
      if (!tasks.length) continue;
      const collapsed = state.collapsed.has(key);
      items.push({ id: `task-group-${key}`, groupKey: key, label, count: tasks.length, collapsed });
      if (!collapsed) items.push(...tasks);
    }
  }
  motion.updateList($('task-list'), items, (item, previous) => item.groupKey ? renderTaskGroup(item, previous) : renderTask(item, previous), item => JSON.stringify([item, today, taskCategoryById(item.categoryId)]));
  $('task-columns').hidden = !filtered.length;
  $('empty-state').hidden = filtered.length > 0 || !state.ready;
  $('empty-state').textContent = query ? '无匹配任务' : '暂无任务';
  if (filter) results.scrollTop = 0;
  renderRecentCompleted({ layout: false });
  motion.play(results, before, { fadeRows: true });
  renderCalendar();
}

function isDayActive() {
  return (currentPage === 'calendar' && calendar.view === 'day') || (currentPage === 'plan' && planView.view === 'day');
}

function setupDayDivider() {
  const panel = $('day-panel');
  const divider = $('day-divider');
  const key = 'calender-day-split';
  let preferred = .53;
  let drag = null;
  try {
    const saved = localStorage.getItem(key);
    if (saved !== null && Number(saved) > 0 && Number(saved) < 1) preferred = Number(saved);
  } catch {}

  function layout() {
    const bounds = panel.getBoundingClientRect();
    const gutter = divider.getBoundingClientRect().width;
    const available = bounds.width - gutter;
    if (available <= 0) return null;
    return {
      bounds, gutter, available,
      min: Math.min(240 / available, .35),
      max: 1 - Math.min(300 / available, .43),
    };
  }

  function apply(ratio, dimensions = layout()) {
    if (!dimensions) return null;
    const value = Math.max(dimensions.min, Math.min(dimensions.max, ratio));
    const percent = Math.round(value * 100);
    panel.style.setProperty('--day-split', value);
    divider.setAttribute('aria-valuemin', Math.round(dimensions.min * 100));
    divider.setAttribute('aria-valuemax', Math.round(dimensions.max * 100));
    divider.setAttribute('aria-valuenow', percent);
    divider.setAttribute('aria-valuetext', `日程 ${percent}%，待办 ${100 - percent}%`);
    return value;
  }

  function save(value) {
    if (value === null) return;
    preferred = value;
    try { localStorage.setItem(key, String(value)); } catch {}
  }

  divider.addEventListener('pointerdown', event => {
    if (drag || !event.isPrimary || event.button !== 0) return;
    const bounds = divider.getBoundingClientRect();
    drag = { id: event.pointerId, offset: event.clientX - bounds.left - bounds.width / 2, value: null };
    divider.focus({ preventScroll: true });
    divider.classList.add('dragging');
    divider.setPointerCapture(event.pointerId);
    event.preventDefault();
  });
  divider.addEventListener('pointermove', event => {
    if (drag?.id !== event.pointerId) return;
    const dimensions = layout();
    if (!dimensions) return;
    const left = event.clientX - dimensions.bounds.left - dimensions.gutter / 2 - drag.offset;
    drag.value = apply(left / dimensions.available, dimensions);
  });
  const finishDrag = event => {
    if (drag?.id !== event.pointerId) return;
    const { value } = drag;
    drag = null;
    divider.classList.remove('dragging');
    if (divider.hasPointerCapture(event.pointerId)) divider.releasePointerCapture(event.pointerId);
    save(value);
  };
  divider.addEventListener('pointerup', finishDrag);
  divider.addEventListener('pointercancel', finishDrag);
  divider.addEventListener('lostpointercapture', finishDrag);
  divider.addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    const dimensions = layout();
    if (!dimensions) return;
    event.preventDefault();
    const current = (divider.getBoundingClientRect().left - dimensions.bounds.left) / dimensions.available;
    const value = event.key === 'Home' ? dimensions.min : event.key === 'End' ? dimensions.max :
      current + (event.key === 'ArrowLeft' ? -.03 : .03);
    save(apply(value, dimensions));
  });

  new ResizeObserver(() => apply(drag?.value ?? preferred)).observe(panel);
}

function renderPlan() {
  const daily = isDayActive();
  const panel = $('day-panel');
  if (!daily) motion.setRegion(panel, false);
  if (currentPage !== 'plan' && !daily) return;
  if (daily && currentPage === 'calendar') {
    planView.setView('day', false);
    planView.date = calendar.date;
  }
  $('plan-body').hidden = daily;
  if (daily) {
    const parent = $(currentPage === 'calendar' ? 'calendar-content' : 'plan-content');
    if (panel.parentElement !== parent) parent.append(panel);
    motion.setRegion(panel, true);
  }
  planView.render({
    tasks: state.tasks, events: calendarEntries, today, ready: state.ready, eventsReady: calendar.ready,
    taskError: $('load-error').hidden ? '' : $('load-error-message').textContent,
  });
  if (daily) {
    calendar.date = planView.date;
    $('add-day-event').disabled = !calendar.ready;
    $('plan-events-error').hidden = $('events-load-error').hidden;
    $('plan-events-error-message').textContent = $('events-load-error-message').textContent;
    dayTimeline.render({ date: planView.date, today, events: calendarEvents, ready: calendar.ready });
    if (dailyScroll?.date === planView.date) {
      dayTimeline.scroll.scrollTop = dailyScroll.timeline;
      $('day-task-content').scrollTop = dailyScroll.plans;
    }
    dailyScroll = null;
  }
}

function dueLabel(task, baseDate = today) {
  const days = deadlineDays(task.dueDate, baseDate);
  if (task.completed || days === null) return { text: '—', className: '' };
  if (days < 0) return { text: `逾期 ${-days} 天`, className: 'overdue' };
  if (days === 0) return { text: '今天到期', className: 'near' };
  return { text: `剩 ${days} 天`, className: days <= 2 ? 'near' : '' };
}

const expandedNoteKeys = new Set();
let noteFoldSequence = 0;

function paintNoteFold(fold, expanded) {
  fold.classList.toggle('is-expanded', expanded);
  const summary = fold.querySelector('.note-toggle');
  if (!summary) return;
  summary.setAttribute('aria-expanded', String(expanded));
  summary.setAttribute('aria-label', `${expanded ? '收起' : '展开'}备注：${fold.dataset.noteTitle || ''}`);
}

function syncNoteFoldState(fold) {
  const expanded = fold.open;
  const key = fold.dataset.noteKey;
  if (key) {
    if (expanded) expandedNoteKeys.add(key); else expandedNoteKeys.delete(key);
  }
  paintNoteFold(fold, expanded);
}

function createNoteFold({ kind, id, title, text, noteClass }) {
  const fold = document.createElement('details');
  fold.className = `note-fold ${noteClass}-fold`;
  fold.dataset.noteFold = '';
  const key = `${kind}:${id}`;
  fold.dataset.noteKey = key;
  fold.dataset.noteTitle = title;
  const summary = document.createElement('summary');
  summary.className = 'note-toggle';
  summary.textContent = '备注';
  summary.setAttribute('aria-controls', `note-content-${++noteFoldSequence}`);
  const content = document.createElement('span');
  content.className = 'note-content';
  content.id = summary.getAttribute('aria-controls');
  const body = document.createElement('span');
  body.className = 'note-body';
  const note = document.createElement('span');
  note.className = `${noteClass} note-text`;
  note.textContent = text;
  body.append(note);
  content.append(body);
  fold.append(summary, content);
  fold.open = expandedNoteKeys.has(key);
  paintNoteFold(fold, fold.open);
  fold.addEventListener('toggle', () => syncNoteFoldState(fold));
  summary.addEventListener('click', event => {
    event.preventDefault();
    event.stopPropagation();
    fold.open = !fold.open;
    syncNoteFoldState(fold);
  });
  return fold;
}

function syncTaskNoteFold(container, task) {
  container.querySelector(':scope > .note-fold')?.remove();
  if (!task.notes) {
    expandedNoteKeys.delete(`task:${task.id}`);
    return;
  }
  container.append(createNoteFold({ kind: 'task', id: task.id, title: task.title, text: task.notes, noteClass: 'task-notes' }));
}

function paintTaskCompletion(row, completed, title) {
  row.classList.toggle('completed', completed);
  const toggle = row.querySelector('[data-action="toggle"]');
  toggle.setAttribute('aria-pressed', String(completed));
  toggle.setAttribute('aria-label', `${completed ? '恢复待办' : '完成任务'}：${title}`);
}

function renderTask(task, previous, baseDate = today) {
  const row = previous || document.createElement('article');
  if (!previous) {
    row.className = 'task-row';
    row.dataset.id = task.id;
    row.dataset.taskMotion = `task:${task.id}`;
    row.innerHTML = `<button type="button" class="task-check" data-action="toggle">${icon('check')}</button><div class="task-text"><span class="task-title"></span><span class="task-category-tag" hidden><span></span></span></div><span class="task-plan-meta"></span><span class="task-meta"></span><span class="task-remaining"></span><div class="task-actions"><button type="button" class="task-edit" data-action="edit" title="编辑任务">${icon('edit')}</button><button type="button" class="star-button" data-action="star">${icon('star')}</button></div>`;
  }
  paintTaskCompletion(row, task.completed, task.title);
  row.querySelector('.task-title').textContent = task.title;
  const tag = row.querySelector('.task-category-tag');
  const category = taskCategoryById(task.categoryId);
  tag.hidden = !task.categoryId || !category;
  if (!tag.hidden) {
    row.style.setProperty('--stripe', category.color);
    tag.querySelector('span').textContent = category.name;
  } else {
    row.style.removeProperty('--stripe');
    tag.querySelector('span').textContent = '';
  }
  const planned = row.querySelector('.task-plan-meta');
  planned.textContent = formatTaskDate(task.plannedDate);
  planned.classList.toggle('is-empty', !task.plannedDate);
  planned.title = task.plannedDate ? `${task.plannedDate}${task.plannedStartTime ? ` ${task.plannedStartTime}–${task.plannedEndTime}` : ''}` : '无计划日期';
  const date = row.querySelector('.task-meta');
  date.textContent = formatTaskDate(task.dueDate);
  date.classList.toggle('is-empty', !task.dueDate);
  date.title = task.dueDate || '无截止日期';
  const due = dueLabel(task, baseDate);
  const remaining = row.querySelector('.task-remaining');
  remaining.textContent = due.text;
  remaining.className = `task-remaining${due.className ? ` ${due.className}` : ''}${due.text === '—' ? ' is-empty' : ''}`;
  row.querySelector('[data-action="edit"]').setAttribute('aria-label', `编辑任务：${task.title}`);
  syncTaskNoteFold(row.querySelector('.task-text'), task);
  const star = row.querySelector('[data-action="star"]');
  star.classList.toggle('starred', task.important);
  star.setAttribute('aria-label', task.important ? '取消重要标记' : '标记为重要');
  star.setAttribute('aria-pressed', String(task.important));
  star.title = task.important ? '取消重要标记' : '标记为重要';
  return row;
}

function renderRecentTask(task, previous) {
  const row = previous || document.createElement('article');
  if (!previous) {
    row.className = 'recent-task-row';
    row.dataset.id = task.id;
    row.dataset.taskMotion = `recent:${task.id}`;
    row.setAttribute('role', 'listitem');
    row.innerHTML = `<button type="button" class="recent-task-check" data-action="toggle">${icon('check')}</button><div class="recent-task-text"><span class="recent-task-title"></span><span class="task-category-tag" hidden><span></span></span></div><time class="recent-task-time"></time>`;
  }
  paintTaskCompletion(row, task.completed, task.title);
  row.querySelector('.recent-task-title').textContent = task.title;
  const tag = row.querySelector('.task-category-tag');
  const category = taskCategoryById(task.categoryId);
  tag.hidden = !task.categoryId || !category;
  if (!tag.hidden) {
    row.style.setProperty('--stripe', category.color);
    tag.querySelector('span').textContent = category.name;
  } else {
    row.style.removeProperty('--stripe');
    tag.querySelector('span').textContent = '';
  }
  const time = row.querySelector('.recent-task-time');
  time.dateTime = task.completedAt;
  time.textContent = completedTimeLabel(task.completedAt);
  time.title = new Date(task.completedAt).toLocaleString('zh-CN', { hour12: false });
  const toggle = row.querySelector('[data-action="toggle"]');
  toggle.title = '恢复待办';
  syncTaskNoteFold(row.querySelector('.recent-task-text'), task);
  return row;
}

function recentTaskSignature(task) {
  return JSON.stringify([task.id, task.title, task.notes || '', task.completedAt, task.categoryId, taskCategoryById(task.categoryId)?.color || '', today]);
}

function renderRecentCompleted({ layout = true } = {}) {
  const section = $('recent-completed');
  if (!state.ready || state.view === 'completed') {
    section.hidden = true;
    return;
  }
  const allItems = recentCompletedTasks();
  const collapsed = state.recentCollapsed;
  section.hidden = false;
  $('recent-completed-count').textContent = allItems.length;
  $('recent-completed').querySelector('[data-action="fold-recent"]').setAttribute('aria-expanded', String(!collapsed));
  motion.updateList($('recent-completed-list'), collapsed ? [] : allItems, renderRecentTask, recentTaskSignature, {
    layout: layout && !collapsed,
    viewport: $('task-results'),
  });
}

function foldRecentCompleted() {
  const section = $('recent-completed');
  const list = $('recent-completed-list');
  const collapsed = !state.recentCollapsed;
  stopCurtain();
  const collapseSnapshot = collapsed ? motion.prepareCurtain(Array.from(list.children)) : null;
  state.recentCollapsed = collapsed;
  renderRecentCompleted({ layout: false });
  const rows = Array.from(list.children);
  const snapshot = collapsed ? collapseSnapshot : motion.prepareCurtain(rows);
  activeCurtain = motion.playCurtain(snapshot, { collapse: collapsed, followers: [] });
}

$('recent-completed').addEventListener('click', event => {
  const button = event.target.closest('button[data-action="fold-recent"]');
  if (!button || button.getAttribute('aria-disabled') === 'true') return;
  foldRecentCompleted();
});

function selectDate(date, focus = false, align = 'nearest', { animate = false, direction = 0, pulse = false } = {}) {
  if (!date || date < '1900-01-01' || date > '9999-12-31') return;
  const previous = calendar.date;
  calendar.date = date;
  if (calendar.view === 'month' && align === 'month') calendar.month = date.slice(0, 7);
  if (calendar.view === 'month' && align === 'keep') calendarScroller.cancelReveal();
  renderCalendar({ agendaChanged: previous !== date, direction });
  if (calendar.view === 'month') {
    if (align !== 'keep') calendarScroller.reveal(date, align, { animate, done: pulse ? () => motion.pulse(document.querySelector('.calendar-day.is-today .day-number')) : undefined });
    if (focus) document.querySelector('.calendar-day.selected')?.focus({ preventScroll: true });
  } else if (pulse && calendar.view === 'week') {
    motion.pulse(document.querySelector('.week-day-heading.is-today .week-date'));
  } else if (pulse && calendar.view === 'year') {
    yearView.revealToday();
  } else if (pulse && calendar.view === 'day') {
    dayTimeline.revealTime();
  }
}

function goToCountdownDate(date) {
  selectDate(date, false, 'nearest', { animate: true });
  if (calendar.view === 'year') {
    const day = yearView.element.querySelector(`[data-year-date="${date}"]`);
    day?.scrollIntoView({ block: 'nearest' });
    motion.pulse(day);
  } else if (calendar.view === 'week') {
    motion.pulse($('week-view').querySelector(`[data-week-date="${date}"] .week-date`));
  }
}

function renderMonthHeading() {
  if (calendarPreview) {
    $('month-title').textContent = calendarPreview.heading[0];
    $('week-number').textContent = calendarPreview.heading[1];
    $('previous-month').disabled = calendarPreview.controls[0];
    $('next-month').disabled = calendarPreview.controls[1];
    return;
  }
  $('week-number').hidden = !['day', 'week'].includes(calendar.view);
  if (calendar.view === 'day') {
    const [year, month, day] = calendar.date.split('-').map(Number);
    $('month-title').textContent = `${year}年${month}月${day}日`;
    $('week-number').textContent = new Intl.DateTimeFormat('zh-CN', { weekday: 'long' }).format(new Date(`${calendar.date}T12:00:00`));
    $('previous-month').disabled = !dates.shiftDay(calendar.date, -1);
    $('next-month').disabled = !dates.shiftDay(calendar.date, 1);
  } else if (calendar.view === 'week') {
    $('week-number').textContent = `第 ${dates.isoWeekNumber(calendar.date)} 周`;
    const days = dates.weekDays(calendar.date).filter(Boolean);
    const [year, month, day] = days[0].split('-').map(Number);
    const [lastYear, lastMonth, lastDay] = days.at(-1).split('-').map(Number);
    $('month-title').textContent = `${year}年${month}月${day}日–${lastYear !== year ? `${lastYear}年` : ''}${lastMonth !== month || lastYear !== year ? `${lastMonth}月` : ''}${lastDay}日`;
    $('previous-month').disabled = !dates.shiftDay(days[0], -7);
    $('next-month').disabled = !dates.shiftDay(days[0], 7);
  } else if (calendar.view === 'year') {
    $('month-title').textContent = `${calendar.date.slice(0, 4)}年`;
    $('previous-month').disabled = !dates.shiftYear(calendar.date, -1);
    $('next-month').disabled = !dates.shiftYear(calendar.date, 1);
  } else {
    const [year, month] = calendar.month.split('-').map(Number);
    $('month-title').textContent = `${year}年${month}月`;
    $('previous-month').disabled = !dates.shiftMonth(`${calendar.month}-01`, -1);
    $('next-month').disabled = !dates.shiftMonth(`${calendar.month}-01`, 1);
  }
  $('today-icon-date').textContent = Number(today.slice(8));
  const stepLabels = calendar.view === 'day' ? ['上一天', '下一天'] : calendar.view === 'year' ? ['上一年', '下一年'] : calendar.view === 'week' ? ['上一周', '下一周'] : ['上个月', '下个月'];
  for (const [id, label] of [['previous-month', stepLabels[0]], ['next-month', stepLabels[1]], ['go-today', '回到今天']]) {
    const button = $(id);
    button.setAttribute('aria-label', label);
    if (calendar.view === 'month' || calendar.view === 'day') button.title = label;
    else button.removeAttribute('title');
  }
}

function setCalendarView(view, notify = true) {
  if (!['day', 'month', 'week', 'year'].includes(view)) return;
  calendarSwipe.reset();
  const update = () => {
    if (calendar.view === view) return;
    calendarScroller.cancelReveal();
    calendar.view = view;
    try { localStorage.setItem('calender-calendar-view', view); } catch {}
    if (view === 'month') calendar.month = calendar.date.slice(0, 7);
    if (!notify) return;
    renderCalendar();
    if (view === 'day' && calendar.date === today) dayTimeline.revealTime();
    if (view === 'month') {
      calendarScroller.reveal(calendar.date, 'month'); calendarScroller.resize();
    }
  };
  if (notify && currentPage === 'calendar') motion.crossfade($('calendar-content'), update);
  else update();
}

function calendarTarget(direction) {
  let target;
  if (calendar.view === 'day') target = dates.shiftDay(calendar.date, direction);
  else if (calendar.view === 'year') target = dates.shiftYear(calendar.date, direction);
  else if (calendar.view === 'month') {
    const [year, month] = calendar.date.split('-').map(Number);
    const [viewYear, viewMonth] = calendar.month.split('-').map(Number);
    target = dates.shiftMonth(calendar.date, (viewYear - year) * 12 + viewMonth - month + direction);
  } else if (dates.shiftDay(dates.startOfWeek(calendar.date), direction * 7)) {
    target = dates.shiftDay(calendar.date, direction * 7) || (direction > 0 ? '9999-12-31' : '1900-01-01');
  }
  return target;
}

function navigateCalendar(direction) {
  calendarSwipe.reset();
  const target = calendarTarget(direction);
  if (target) selectDate(target, false, calendar.view === 'month' ? 'month' : 'nearest', { animate: true, direction });
}

function previewCalendarPage(direction, axis = 'x') {
  motion.finishRegion();
  const target = calendarTarget(direction);
  if (!target) return null;
  calendarScroller.cancelReveal();
  yearView.clearRoll();
  yearView.resetWheel();
  const region = $('calendar-content');
  const previous = { date: calendar.date, month: calendar.month };
  const heading = [$('month-title').textContent, $('week-number').textContent];
  const controls = [$('previous-month').disabled, $('next-month').disabled];
  const preview = { heading, controls };
  calendarPreview = preview;
  const selectors = ['.calendar-viewport', '.week-scroll', '.week-allday-cell', '.year-view:not([inert])', '.day-task-content', '.agenda-panel', '.countdown-content'];
  const positions = selectors.flatMap(selector => Array.from(region.querySelectorAll(selector), (element, index) =>
    ({ selector, index, top: element.scrollTop, left: element.scrollLeft })));
  const monthIndex = Math.floor(calendarScroller.viewport.scrollTop / calendarScroller.rowHeight);
  const monthAnchor = calendarScroller.grid.children[monthIndex]?.dataset.week;
  const monthOffset = calendarScroller.viewport.scrollTop - monthIndex * calendarScroller.rowHeight;
  return motion.dragPages(region, () => {
    selectDate(target, false, calendar.view === 'month' ? 'month' : 'nearest');
  }, () => {
    if (calendarPreview === preview) calendarPreview = null;
    calendar.month = previous.month;
    selectDate(previous.date, false, calendar.view === 'month' ? 'keep' : 'nearest');
    for (const { selector, index, top, left } of positions) {
      const element = region.querySelectorAll(selector)[index];
      if (element) { element.scrollTop = top; element.scrollLeft = left; }
    }
    if (calendar.view === 'month' && monthAnchor) {
      const index = Array.from(calendarScroller.grid.children).findIndex(row => row.dataset.week === monthAnchor);
      if (index >= 0) calendarScroller.viewport.scrollTop = index * calendarScroller.rowHeight + monthOffset;
      calendar.month = previous.month;
      calendarScroller.month = previous.month;
      calendarScroller.refresh();
    }
    renderMonthHeading();
  }, () => {
    if (calendarPreview === preview) calendarPreview = null;
    renderMonthHeading();
  }, direction, axis);
}

const clockLabel = hour => `${String(hour).padStart(2, '0')}:00`;

function createCalendarDay(date) {
  const button = document.createElement('button');
  button.className = 'calendar-day';
  button.dataset.date = date;
  const head = document.createElement('span');
  head.className = 'day-head';
  const number = document.createElement('span');
  number.className = 'day-number';
  const day = Number(date.slice(8));
  number.textContent = day === 1 ? `${Number(date.slice(5, 7))}月` : day;
  const allDay = document.createElement('span');
  allDay.className = 'day-allday';
  allDay.hidden = true;
  head.append(number, allDay);
  const lunarLabel = createLunarLabel(date);
  if (lunarLabel) head.append(lunarLabel);
  const slots = document.createElement('span');
  slots.className = 'day-slots';
  button.slotCells = dates.DAY_SLOTS.map(() => {
    const cell = document.createElement('span');
    cell.className = 'day-slot';
    slots.append(cell);
    return cell;
  });
  button.allDayBadge = allDay;
  button.append(head, slots);
  paintCalendarDay(button);
  return button;
}

function paintCalendarDay(button) {
  const date = button.dataset.date;
  const [year, month, day] = date.split('-').map(Number);
  const weekday = new Date(year, month - 1, day).getDay();
  button.classList.toggle('outside-month', date.slice(0, 7) !== calendar.month);
  button.classList.toggle('weekend', weekday === 0 || weekday === 6);
  button.classList.toggle('rest-day', holidays.isRestDay(date));
  button.classList.toggle('selected', date === calendar.date);
  button.classList.toggle('is-today', date === today);
  if (date === today) button.setAttribute('aria-current', 'date');
  else button.removeAttribute('aria-current');
  button.parentElement?.setAttribute('aria-selected', String(date === calendar.date));
  const events = calendarEvents.get(date) || NO_EVENTS;
  // Scrolling or moving the selection does not change the slot contents.
  if (button.paintedEvents === events && button.paintedCategories === calendar.categories && button.paintedCountdowns === countdowns) return;
  button.paintedEvents = events;
  button.paintedCategories = calendar.categories;
  button.paintedCountdowns = countdowns;
  const slots = dates.daySlots(events);
  let occupied = 0;
  slots.forEach((slot, index) => {
    const cell = button.slotCells[index];
    if (!slot.events.length) {
      cell.className = 'day-slot';
      cell.style.removeProperty('--stripe');
      cell.style.removeProperty('--share');
      cell.removeAttribute('title');
      return;
    }
    occupied++;
    cell.className = `day-slot has-event kind-${slot.kind}`;
    paintEvent(cell, slot.event);
    cell.style.setProperty('--share', String(slot.share));
    const details = slot.events
      .map(event => `${EVENT_KIND_LABELS[dates.eventKind(event)]}：${event.title}`)
      .join(' / ');
    cell.title = `${clockLabel(slot.start)}–${clockLabel(slot.end)} · ${details}`;
  });
  const allDayEvents = events.filter(event => event.allDay);
  button.allDayBadge.hidden = !allDayEvents.length;
  if (allDayEvents.length) {
    paintEvent(button.allDayBadge, allDayEvents[0]);
    button.allDayBadge.title = `全天：${allDayEvents.map(event => event.title).join('、')}`;
  } else {
    button.allDayBadge.style.removeProperty('--stripe');
    button.allDayBadge.removeAttribute('title');
  }
  const count = events.length;
  const lunarLabels = lunar.getLabels(date);
  const lunarAria = lunarLabels.length
    ? (lunarLabels[0].kind === 'lunar' ? `，农历${lunarLabels[0].text}` : `，${lunarLabels.map(item => item.text).join('、')}`)
    : '';
  window.paintCountdownMarker(button, countdowns, date, `${date}${lunarAria}${count ? `，${count} 项日程，占用 ${occupied} 个时段` : ''}`);
}

const LUNAR_CAROUSEL_INTERVAL = 3000;
const LUNAR_CAROUSEL_DURATION = 320;

function createLunarLabel(date) {
  const items = lunar.getLabels(date);
  if (!items.length) return null;
  const label = document.createElement('span');
  const festival = items[0].kind !== 'lunar';
  label.className = `day-lunar${festival ? ' is-festival' : ''}`;
  if (items.length === 1) {
    label.textContent = items[0].text;
    return label;
  }
  // 多个节日或关键日重叠时：横向轨道循环轮播，末尾追加首项副本以衔接“左滑出、右滑入”。
  label.classList.add('is-carousel');
  label.dataset.count = String(items.length);
  label.dataset.index = '0';
  const chars = Math.max(...items.map(item => item.text.length));
  label.style.setProperty('--lunar-chars', String(chars));
  const track = document.createElement('span');
  track.className = 'day-lunar-track';
  [...items, items[0]].forEach((item, index) => {
    const cell = document.createElement('span');
    cell.className = 'day-lunar-item';
    cell.textContent = item.text;
    if (index === items.length) cell.setAttribute('aria-hidden', 'true');
    track.append(cell);
  });
  label.append(track);
  return label;
}

function advanceLunarCarousels() {
  for (const label of document.querySelectorAll('.day-lunar.is-carousel')) {
    const count = Number(label.dataset.count);
    if (!(count > 1)) continue;
    const current = Number(label.dataset.index) || 0;
    if (!motion.enabled()) {
      const next = (current + 1) % count;
      label.dataset.index = String(next);
      label.style.setProperty('--lunar-index', String(next));
      continue;
    }
    const next = current + 1;
    label.dataset.index = String(next);
    label.style.setProperty('--lunar-index', String(next));
    if (next < count) continue;
    // 当前显示的是首项副本，等左滑结束后无动画回到第 0 项，下一轮继续向左滑。
    setTimeout(() => {
      if (!label.isConnected) return;
      label.classList.add('is-snapping');
      label.dataset.index = '0';
      label.style.setProperty('--lunar-index', '0');
      requestAnimationFrame(() => requestAnimationFrame(() => label.classList.remove('is-snapping')));
    }, LUNAR_CAROUSEL_DURATION);
  }
}

function renderCalendar({ animateEvents = false, agendaChanged = false, direction = 0 } = {}) {
  const daily = calendar.view === 'day';
  const weekly = calendar.view === 'week';
  const yearly = calendar.view === 'year';
  $('calendar-page').classList.toggle('week-mode', weekly);
  $('calendar-page').classList.toggle('year-mode', yearly);
  motion.setRegion($('month-content'), !daily && !weekly && !yearly);
  motion.setRegion($('calendar-sidebar'), !daily && !weekly && !yearly);
  motion.setRegion($('week-panel'), weekly);
  motion.setRegion($('year-panel'), yearly);
  document.querySelectorAll('[data-calendar-view]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.calendarView === calendar.view)));
  if (renderedEvents !== calendar.events || renderedCategories !== calendar.categories ||
      renderedTasks !== state.tasks || renderedTaskCategories !== state.categories) {
    // Timed task plans are display entries; task storage remains their only source of truth.
    const taskEntries = state.tasks.filter(task => task.plannedDate && task.plannedStartTime && task.plannedEndTime).map(task => ({
      id: `task:${task.id}`, taskId: task.id, title: task.title,
      date: task.plannedDate, startTime: task.plannedStartTime, endTime: task.plannedEndTime,
      allDay: false, important: task.important, createdAt: task.createdAt,
      color: (taskCategoryById(task.categoryId) || UNCATEGORIZED_TASKS).color,
    }));
    const taskSignature = JSON.stringify(taskEntries);
    // Toggling a task only changes its completion state, which the timelines do not
    // display; reusing calendarEvents keeps their view from rebuilding and flashing.
    const entriesChanged = renderedEvents !== calendar.events || renderedCategories !== calendar.categories ||
      renderedTaskCategories !== state.categories || taskSignature !== renderedTaskSignature;
    renderedEvents = calendar.events; renderedCategories = calendar.categories;
    renderedTasks = state.tasks; renderedTaskCategories = state.categories;
    renderedTaskSignature = taskSignature;
    if (entriesChanged) {
      calendarEntries = [...calendar.events, ...taskEntries];
      calendarEvents = new Map();
      calendarEntries.forEach(event => {
        if (!calendarEvents.has(event.date)) calendarEvents.set(event.date, []);
        calendarEvents.get(event.date).push(event);
      });
      calendarEvents.forEach((events, date) => calendarEvents.set(date, dates.sortEvents(events, true)));
    }
  }
  if (!yearly) { yearView.clearRoll(); yearView.resetWheel(); }
  if (weekly) weekView.render({ date: calendar.date, today, events: calendarEvents, countdowns, ready: calendar.ready, animateEvents, direction });
  else if (yearly) yearView.render({ year: Number(calendar.date.slice(0, 4)), today, selected: calendar.date, events: calendarEvents, countdowns, ready: calendar.ready, direction });
  else if (!daily) {
    if (!$('calendar-days').children.length) calendarScroller.reveal(calendar.date, 'month');
    calendarScroller.refresh();
  }
  renderMonthHeading();
  $('agenda-title').textContent = new Intl.DateTimeFormat('zh-CN', {
    month: 'long', day: 'numeric', weekday: 'short',
  }).format(new Date(`${calendar.date}T12:00:00`));
  const events = dates.sortEvents(calendarEntries.filter(event => event.date === calendar.date));
  motion.updateList($('event-list'), events, renderEvent, event => JSON.stringify([event, event.color || categoryById(dates.categoryId(event, calendar.categories))?.color]), {
    layout: animateEvents && !agendaChanged, viewport: document.querySelector('.agenda-panel'),
  });
  $('events-empty').hidden = !calendar.ready || events.length > 0;
  countdownView.render({ items: countdowns, selected: calendar.date, view: calendar.view, page: currentPage, ready: countdownReady, error: countdownError });
  syncAgendaTools();
  if (currentPage === 'calendar') {
    if (!daily && !weekly && !yearly && agendaChanged && events.length) motion.enter($('event-list'), { y: 4, duration: 180 });
  }
  renderPlan();
}

function timeMinutes(value) {
  const [hours, minutes] = value.split(':').map(Number);
  return hours * 60 + minutes;
}
// 右侧当天日程列表：仅选中今天时，结束时间已到的定时日程淡化显示（全天日程不淡化）。
function isEndedToday(event, now = new Date()) {
  return event.date === today && !event.allDay && typeof event.endTime === 'string' &&
    now.getHours() * 60 + now.getMinutes() >= timeMinutes(event.endTime);
}
function renderEvent(event) {
  const row = document.createElement('article');
  row.className = 'event-row'; row.dataset.id = event.id;
  paintEvent(row, event);
  row.classList.toggle('important', event.important === true);
  row.classList.toggle('event-ended', isEndedToday(event));
  row.innerHTML = `<span class="event-time"></span><div class="event-body"><div class="event-content"><span class="event-title"></span></div></div><button class="event-edit" data-event-action="edit" title="编辑日程">${icon('edit')}</button>`;
  row.querySelector('.event-time').textContent = event.allDay ? '全天' : `${event.startTime}–${event.endTime}`;
  row.querySelector('.event-title').textContent = event.title;
  const content = row.querySelector('.event-content');
  const foldCourseNotes = event.origin?.kind === 'nju' && event.notes === event.origin.sourceNotes;
  if (event.location) {
    const location = document.createElement('span');
    location.className = 'event-location'; location.textContent = event.location;
    content.append(location);
  }
  if (event.notes) {
    if (foldCourseNotes) {
      const extra = document.createElement('details');
      extra.className = 'event-extra';
      const summary = document.createElement('summary');
      summary.textContent = '课程信息';
      summary.setAttribute('aria-label', `${event.title}的课程信息`);
      const detail = document.createElement('span');
      detail.className = 'event-notes'; detail.textContent = event.notes;
      extra.append(summary, detail);
      row.querySelector('.event-body').append(extra);
    } else {
      content.append(createNoteFold({ kind: 'event', id: event.id, title: event.title, text: event.notes, noteClass: 'event-notes' }));
    }
  } else {
    expandedNoteKeys.delete(`event:${event.id}`);
  }
  row.querySelector('.event-edit').setAttribute('aria-label', `编辑日程：${event.title}`);
  return row;
}
function updateAgendaEnded(now = new Date()) {
  const eventsById = new Map(calendarEntries.map(event => [event.id, event]));
  for (const row of $('event-list').children) {
    const event = eventsById.get(row.dataset.id);
    if (event) row.classList.toggle('event-ended', isEndedToday(event, now));
  }
}

function categoryById(id) {
  return calendar.categories.find(item => item.id === id);
}

function paintEvent(element, event) {
  element.style.setProperty('--stripe', event.color || categoryById(dates.categoryId(event, calendar.categories)).color);
}

const palette = [
  ['雾蓝', '#5387c4'], ['薰衣草紫', '#9271c2'], ['杏橙', '#d78141'], ['金黄', '#bd9128'],
  ['桃粉', '#ce6d8e'], ['草绿', '#519c72'], ['青色', '#39999d'], ['靛蓝', '#727acb'],
];
let eventColor = null;
let editingCategoryId = null;
let editingCategoryScope = 'event';
let removingCategoryScope = 'event';

function showColor(scope, color, following = false) {
  $(scope + '-color').value = color;
  for (const button of $(scope + '-palette').children) {
    button.setAttribute('aria-pressed', String(!following && button.value === color));
  }
}

function setEventColor(color) {
  eventColor = color;
  const category = categoryById($('event-category').value);
  $('follow-category').style.setProperty('--stripe', category.color);
  $('follow-category').setAttribute('aria-pressed', String(color === null));
  showColor('event', color || category.color, color === null);
}

function selectCategory(id, color) {
  const select = $('event-category');
  select.replaceChildren(...calendar.categories.map(item => new Option(item.name, item.id)));
  select.value = id;
  setEventColor(color);
}

for (const scope of ['category', 'event']) {
  const choose = color => scope === 'event' ? setEventColor(color) : showColor(scope, color);
  for (const [name, color] of palette) {
    const button = document.createElement('button');
    button.type = 'button';
    button.title = name;
    button.setAttribute('aria-label', name);
    button.value = color;
    button.style.setProperty('--stripe', color);
    button.addEventListener('click', () => choose(color));
    $(scope + '-palette').append(button);
  }
  $(scope + '-color').addEventListener('input', event => choose(event.target.value));
}
$('follow-category').addEventListener('click', () => setEventColor(null));
$('event-category').addEventListener('change', () => setEventColor(eventColor));

const theme = window.CalenderTheme;

function showTheme(color) {
  $('theme-color').value = color;
  for (const button of $('theme-palette').children) {
    button.setAttribute('aria-pressed', String(button.value === color));
  }
}

function chooseTheme(color) {
  const normalized = theme.normalize(color);
  if (!normalized) return;
  showTheme(normalized);
  theme.save(normalized);
}

for (const [name, color] of theme.THEME_PRESETS) {
  const button = document.createElement('button');
  button.type = 'button';
  button.title = name;
  button.setAttribute('aria-label', name);
  button.value = color;
  button.style.setProperty('--stripe', color);
  button.addEventListener('click', () => chooseTheme(color));
  $('theme-palette').append(button);
}
function showColorMode(mode) {
  for (const button of $('color-mode').children) {
    button.setAttribute('aria-pressed', String(button.value === mode));
  }
}
for (const button of $('color-mode').children) {
  button.addEventListener('click', () => {
    const mode = theme.normalizeMode(button.value);
    if (!mode) return;
    theme.saveMode(mode);
    showColorMode(mode);
  });
}
$('theme-color').addEventListener('input', event => chooseTheme(event.target.value));
document.addEventListener('calender:theme-applied', () => yearView.refreshTheme());
showTheme(theme.read());
showColorMode(theme.readMode());

function renderCategories(animate = false) {
  $('add-category').disabled = !calendar.ready;
  if (!calendar.ready) return;
  const counts = new Map();
  for (const event of calendar.events) {
    const id = dates.categoryId(event, calendar.categories);
    counts.set(id, (counts.get(id) || 0) + 1);
  }
  renderCategoryList('event', calendar.categories, counts, animate);
}

function renderTaskCategories(animate = false) {
  $('add-task-category').disabled = !state.ready;
  if (!state.ready) return;
  const counts = new Map();
  for (const task of state.tasks) counts.set(task.categoryId, (counts.get(task.categoryId) || 0) + 1);
  renderCategoryList('task', state.categories, counts, animate);
}

function renderCategoryList(scope, categories, counts, animate) {
  const isTask = scope === 'task';
  const label = isTask ? '待办分类' : '种类';
  motion.updateList($(isTask ? 'task-category-list' : 'category-list'), categories, category => {
    const row = document.createElement('div');
    row.className = 'category-line';
    row.dataset.id = category.id;
    row.style.setProperty('--stripe', category.color);
    const count = counts.get(category.id) || 0;
    const name = document.createElement('span');
    name.className = 'category-label';
    name.textContent = category.name;
    const total = document.createElement('span');
    total.textContent = count + ' 项';
    const edit = document.createElement('button');
    edit.type = 'button';
    edit.title = '编辑' + label;
    edit.setAttribute('aria-label', '编辑' + category.name);
    edit.innerHTML = icon('edit');
    edit.onclick = () => openCategory(category, scope);
    row.append(name, total, edit);
    if (isTask || categories.length > 1) {
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'remove-kind';
      remove.title = '删除' + label;
      remove.setAttribute('aria-label', '删除' + category.name);
      remove.append($('delete-event').querySelector('svg').cloneNode(true));
      remove.onclick = () => {
        removingCategoryScope = scope;
        $('remove-category-form').dataset.id = category.id;
        $('remove-category-title').textContent = '删除“' + category.name + '”？';
        $('transfer-row').hidden = !count;
        $('transfer-label').textContent = count + (isTask ? ' 项待办移至' : ' 项日程移至');
        const targets = categories.filter(item => item.id !== category.id);
        if (isTask) targets.unshift(UNCATEGORIZED_TASKS);
        $('transfer-category').replaceChildren(...targets.map(item => new Option(item.name, item.id)));
        $('remove-error').textContent = '';
        $('remove-category').showModal();
      };
      row.append(remove);
    }
    return row;
  }, category => JSON.stringify([category, counts.get(category.id), categories]), {
    layout: animate, viewport: document.querySelector('.settings-scroll'),
  });
}
$('add-category').onclick = () => openCategory();
$('add-task-category').onclick = () => openCategory(null, 'task');
$('new-sidebar-task-category').onclick = () => openCategory(null, 'task');
$('cancel-remove').onclick = () => $('remove-category').close();
$('remove-category').oncancel = event => { if ($('confirm-remove').disabled) event.preventDefault(); };
$('remove-category-form').onsubmit = async event => {
  event.preventDefault();
  if ($('confirm-remove').disabled) return;
  $('confirm-remove').disabled = $('cancel-remove').disabled = true;
  try {
    const command = { type: 'deleteCategory', id: event.currentTarget.dataset.id, targetId: $('transfer-category').value };
    if (removingCategoryScope === 'task') await mutate(command);
    else await mutateEvent(command);
    $('remove-category').close();
  } catch (error) {
    $('remove-error').textContent = error.message;
  } finally {
    $('confirm-remove').disabled = $('cancel-remove').disabled = false;
  }
};

function openCategory(category, scope = 'event') {
  if (scope === 'task' ? !state.ready : !calendar.ready) return;
  editingCategoryId = category?.id ?? null;
  editingCategoryScope = scope;
  const label = scope === 'task' ? '待办分类' : '种类';
  $('category-heading').textContent = (category ? '编辑' : '新建') + label;
  $('category-name-label').textContent = label + '名称';
  $('category-palette').setAttribute('aria-label', label + '预设颜色');
  $('category-color').setAttribute('aria-label', '自定义' + label + '颜色');
  $('category-color').title = '自定义' + label + '颜色';
  $('save-category').textContent = '保存' + label;
  $('category-name').value = category?.name || '';
  $('category-error').textContent = '';
  showColor('category', category?.color || '#ce6d8e');
  $('category-dialog').showModal();
  $('category-name').focus();
}
$('new-category').addEventListener('click', () => openCategory());
$('edit-category').addEventListener('click', () => openCategory(categoryById($('event-category').value)));
$('new-task-category').addEventListener('click', () => openCategory(null, 'task'));
$('edit-task-category').addEventListener('click', () => openCategory(taskCategoryById($('task-category').value), 'task'));
for (const id of ['quick-category', 'task-category']) $(id).addEventListener('change', event => paintTaskCategorySelect(event.target));
$('cancel-category').addEventListener('click', () => $('category-dialog').close());
$('category-dialog').addEventListener('cancel', event => {
  if ($('save-category').disabled) event.preventDefault();
});
$('category-form').addEventListener('submit', async event => {
  event.preventDefault();
  if ($('save-category').disabled) return;
  $('save-category').disabled = $('cancel-category').disabled = true;
  try {
    const command = { type: 'saveCategory', id: editingCategoryId, name: $('category-name').value, color: $('category-color').value };
    if (editingCategoryScope === 'task') {
      await mutate(command);
      const id = editingCategoryId ?? state.categories.at(-1).id;
      if ($('task-dialog').open) setTaskCategorySelection('task-category', id);
      else if (currentPage === 'tasks' && editingCategoryId === null) selectTaskView('all', id);
    } else {
      await mutateEvent(command);
      if ($('event-dialog').open) selectCategory(editingCategoryId ?? calendar.categories.at(-1).id, eventColor);
    }
    $('category-dialog').close();
  } catch (error) {
    $('category-error').textContent = error.message;
  } finally {
    $('save-category').disabled = $('cancel-category').disabled = false;
  }
});

function mutateEvent(command, recordUndo = !['restore', 'replaceAll'].includes(command.type)) {
  const operation = eventActionQueue.then(async () => {
    if (!calendar.ready) throw new Error('日程尚未加载完成，请稍后重试。');
    const previous = recordUndo
      ? { events: structuredClone(calendar.events), categories: structuredClone(calendar.categories) }
      : null;
    $('save-status').textContent = '正在保存…';
    try {
      const response = await window.calender.mutateEvent(command);
      if (!response.ok) throw new Error(response.error);
      calendar.events = response.events;
      calendar.categories = response.categories;
      if (currentPage === 'settings') renderCategories(true);
      $('save-status').textContent = '已保存到本机';
      renderCalendar({ animateEvents: true });
      return previous ? pushUndo({ kind: 'events', ...previous }) : null;
    } catch (error) {
      $('save-status').textContent = '保存失败，请重试';
      throw error;
    }
  });
  eventActionQueue = operation.catch(() => {});
  return operation;
}

async function loadEvents() {
  $('add-event').disabled = true;
  $('calendar-page').setAttribute('aria-busy', 'true');
  try {
    const response = await window.calender.readEvents();
    if (!response.ok) throw new Error(response.error);
    calendar.events = response.events;
    calendar.categories = response.categories;
    calendar.ready = true;
    $('events-load-error').hidden = true;
    $('week-events-load-error').hidden = true;
    $('year-events-load-error').hidden = true;
    $('add-event').disabled = false;
  } catch (error) {
    calendar.ready = false;
    $('events-load-error-message').textContent = error.message;
    $('week-events-load-error-message').textContent = error.message;
    $('year-events-load-error-message').textContent = error.message;
    $('events-load-error').hidden = false;
    $('week-events-load-error').hidden = false;
    $('year-events-load-error').hidden = false;
  }
  $('calendar-page').setAttribute('aria-busy', 'false');
  if (currentPage === 'settings') renderCategories();
  renderCalendar();
}

async function loadCountdowns() {
  countdownReady = false;
  try {
    const response = await window.calender.readCountdowns();
    if (!response.ok) throw new Error(response.error);
    countdowns = response.items;
    countdownReady = true;
    countdownError = '';
  } catch (error) { countdownError = error.message; }
  renderCalendar();
}

function mutateCountdown(command, recordUndo = !['restore', 'replaceAll'].includes(command.type)) {
  const operation = countdownActionQueue.then(async () => {
    if (!countdownReady) throw new Error('特殊日尚未加载。');
    const previous = recordUndo ? structuredClone(countdowns) : null;
    const response = await window.calender.mutateCountdown(command);
    if (!response.ok) throw new Error(response.error);
    countdowns = response.items;
    renderCalendar();
    return previous ? pushUndo({ kind: 'countdowns', items: previous }) : null;
  });
  countdownActionQueue = operation.catch(() => {});
  return operation;
}

function syncCountdownKind() {
  const countup = $('countdown-kind').value === 'countup';
  if (countup) $('countdown-repeat').value = 'none';
  $('countdown-repeat-field').hidden = countup;
  $('countdown-repeat').disabled = countup;
  $('countdown-lead-days-field').hidden = countup;
  $('countdown-lead-days').disabled = countup;
}

function openCountdownDialog(item = null) {
  if (!countdownReady || $('countdown-dialog').open) return;
  editingCountdownId = item?.id || null;
  $('countdown-form').reset();
  $('countdown-dialog-title').textContent = item ? '编辑特殊日' : '新建特殊日';
  $('save-countdown').textContent = item ? '保存' : '添加';
  $('delete-countdown').hidden = !item;
  $('countdown-name').value = item?.title || '';
  dateFields.set('countdown-date', item?.date || calendar.date, item?.dateCalendar);
  $('countdown-kind').value = item?.kind || 'countdown';
  $('countdown-repeat').value = item?.repeat || 'none';
  $('countdown-lead-days').value = item?.leadDays ?? '';
  $('countdown-follow-theme').checked = !item?.color;
  $('countdown-color').value = item?.color || window.CalenderTheme.read();
  $('countdown-pinned').checked = item?.pinned || false;
  $('countdown-notes').value = item?.notes || '';
  $('countdown-form-error').textContent = '';
  syncCountdownKind();
  $('countdown-dialog').showModal();
  $('countdown-name').focus();
}

function setCountdownDialogBusy(busy) {
  for (const id of ['save-countdown', 'cancel-countdown', 'delete-countdown']) $(id).disabled = busy;
}

function normalizeTime(value) {
  const cleaned = value.normalize('NFKC').trim();
  const match = cleaned.match(/^(\d{1,2}):(\d{2})$/) || cleaned.match(/^(\d{1,2})(\d{2})$/);
  if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) return null;
  return `${match[1].padStart(2, '0')}:${match[2]}`;
}

function syncAllDay() {
  const allDay = $('event-all-day').checked;
  $('event-form-error').textContent = '';
  $('event-time-fields').hidden = allDay;
  $('event-time-fields').disabled = allDay;
  $('event-start').required = !allDay;
  $('event-end').required = !allDay;
}

function editCalendarEntry(id) {
  const entry = calendarEntries.find(item => item.id === id);
  if (!entry) return;
  if (entry.taskId) {
    const task = state.tasks.find(item => item.id === entry.taskId);
    if (task) openDialog(task, { focus: 'task-plan-date' });
  } else openEventDialog(entry);
}

function openEventDialog(event = null, defaults = {}) {
  if (!calendar.ready) return;
  editingEventId = event?.id || null;
  $('event-form').reset();
  selectCategory(dates.categoryId(event, calendar.categories), event?.color ?? null);
  $('event-dialog-title').textContent = event ? '编辑日程' : '新建日程';
  $('save-event').textContent = event ? '保存' : '添加';
  $('save-event').disabled = false;
  $('cancel-event').disabled = false;
  $('delete-event').hidden = !event;
  $('delete-event').disabled = false;
  $('delete-event').setAttribute('aria-label', event ? `删除日程：${event.title}` : '删除日程');
  $('event-title').value = event?.title || '';
  dateFields.set('event-date', event?.date || defaults.date || calendar.date, event?.dateCalendar);
  $('event-location').value = event?.location || '';
  $('event-notes').value = event?.notes || '';
  $('event-all-day').checked = event?.allDay ?? defaults.allDay ?? false;
  $('event-important').checked = event?.important || false;
  $('event-start').value = event?.startTime || defaults.startTime || '09:00';
  $('event-end').value = event?.endTime || defaults.endTime || '10:00';
  $('event-start-picker').value = $('event-start').value;
  $('event-end-picker').value = $('event-end').value;
  $('event-form-error').textContent = '';
  syncAllDay();
  syncEventTools();
  $('event-dialog').showModal();
  $('event-title').focus();
}

function mutate(command, recordUndo = !['restore', 'replaceAll'].includes(command.type)) {
  const operation = actionQueue.then(async () => {
    if (!state.ready) throw new Error('任务还未加载完成，请稍后重试。');
    const previous = recordUndo ? { tasks: structuredClone(state.tasks), categories: structuredClone(state.categories) } : null;
    $('save-status').textContent = '正在保存…';
    try {
      const response = await window.calender.mutate(command);
      if (!response.ok) throw new Error(response.error);
      state.tasks = response.tasks;
      syncTaskCategories(response.categories);
      if (currentPage === 'settings') renderTaskCategories(true);
      $('save-status').textContent = '已保存到本机';
      render({ layout: true });
      return previous ? pushUndo({ kind: 'tasks', ...previous }) : null;
    } catch (error) {
      $('save-status').textContent = '保存失败，请重试';
      throw error;
    }
  });
  actionQueue = operation.catch(() => {});
  return operation;
}

async function undoLast() {
  if (undoBusy) return;
  undoBusy = true;
  try {
    await Promise.all([actionQueue, eventActionQueue, countdownActionQueue]);
    const entry = undoStack.pop();
    if (!entry) {
      toast('没有可撤销的操作');
      return;
    }
    try {
      if (entry.kind === 'tasks') await mutate({ type: 'replaceAll', tasks: entry.tasks, categories: entry.categories }, false);
      else if (entry.kind === 'countdowns') await mutateCountdown({ type: 'replaceAll', items: entry.items }, false);
      else await mutateEvent({ type: 'replaceAll', events: entry.events, categories: entry.categories }, false);
      toast('已撤销');
    } catch (error) {
      undoStack.push(entry);
      toast('撤销失败：' + error.message);
    }
  } finally {
    undoBusy = false;
  }
}

function toast(message, undoData = null) {
  clearTimeout(toastTimer);
  undo = undoData;
  if (!$('toast').hidden && $('toast-message').textContent !== message) motion.enter($('toast-message'), { y: 3, duration: 150 });
  $('toast-message').textContent = message;
  $('undo-delete').hidden = !undo;
  $('toast').hidden = false;
  toastTimer = setTimeout(() => { $('toast').hidden = true; undo = null; }, undo ? 10000 : 4500);
}

function openDialog(task = null, defaults = {}) {
  if (!state.ready) return;
  editingId = task?.id || null;
  $('task-form').reset();
  $('form-error').textContent = '';
  $('dialog-title').textContent = task ? '编辑任务' : '新建任务';
  $('save-task').textContent = task ? '保存' : '添加';
  $('delete-task').hidden = !task;
  $('delete-task').setAttribute('aria-label', task ? `删除任务：${task.title}` : '删除任务');
  $('task-title').value = task?.title || '';
  $('task-notes').value = task?.notes || '';
  dateFields.set('task-date', task?.dueDate || '', task?.dueCalendar);
  dateFields.set('task-plan-date', task?.plannedDate ?? defaults.plannedDate ?? '', task?.plannedCalendar);
  $('task-plan-start').value = task?.plannedStartTime || '';
  $('task-plan-end').value = task?.plannedEndTime || '';
  $('task-plan-start-picker').value = $('task-plan-start').value;
  $('task-plan-end-picker').value = $('task-plan-end').value;
  setTaskCategorySelection('task-category', task ? task.categoryId : defaults.categoryId ?? state.categoryFilter ?? '');
  $('task-important').checked = task?.important || (!task && currentPage === 'tasks' && state.view === 'important');
  syncTaskTools();
  $('task-dialog').showModal();
  if (defaults.focus === 'task-plan-date') dateFields.focus('task-plan-date');
  else $(defaults.focus || 'task-title').focus();
}

function setTaskDialogBusy(disabled) {
  for (const id of ['save-task', 'cancel-dialog', 'delete-task', 'task-category', 'new-task-category']) $(id).disabled = disabled;
  $('edit-task-category').disabled = disabled || !$('task-category').value;
  syncTaskTools();
}

function setQuickAddDisabled(disabled) {
  for (const id of ['quick-title', 'quick-category', 'quick-date', 'quick-date-button', 'quick-date-picker', 'quick-submit']) $(id).disabled = disabled;
  dateFields.setDisabled('quick-date', disabled);
}

function showCreatedTask(task) {
  if (!matchesTaskView({ ...task, completed: false }, state.view) || !matchesTaskCategory(task)) {
    state.view = 'all';
    state.categoryFilter = null;
    setTaskCategorySelection('quick-category', '');
  }
  state.collapsed.delete(taskGroup(task));
  state.search = '';
  $('search').value = '';
  render({ layout: true });
}

function setTaskLoading(loading) {
  $('task-loading').hidden = !loading;
  if (loading) $('tasks-page').setAttribute('aria-busy', 'true');
  else $('tasks-page').removeAttribute('aria-busy');
}

async function load() {
  setQuickAddDisabled(true);
  setTaskLoading(true);
  $('load-error').hidden = true;
  $('save-status').textContent = '正在加载任务…';
  try {
    const response = await window.calender.read();
    if (!response.ok) throw new Error(response.error);
    state.tasks = response.tasks;
    syncTaskCategories(response.categories);
    state.ready = true;
    $('load-error').hidden = true;
    $('save-status').textContent = '';
    setQuickAddDisabled(false);
  } catch (error) {
    state.ready = false;
    $('load-error-message').textContent = error.message;
    $('load-error').hidden = false;
    $('save-status').textContent = '任务读取失败';
  } finally {
    setTaskLoading(false);
  }
  if (currentPage === 'settings') renderTaskCategories();
  render();
}

document.querySelectorAll('[data-window]').forEach(button => button.addEventListener('click', async () => {
  if (button.dataset.window === 'close') await Promise.all([actionQueue, eventActionQueue]);
  window.calender.control(button.dataset.window);
}));
function showPage(page) {
  calendarSwipe.reset();
  planSwipe.reset();
  motion.crossfade($('workspace-content'), () => updatePage(page));
}

function updatePage(page) {
  const previous = currentPage;
  if (page !== previous && isDayActive()) {
    dailyScroll = { date: planView.date, timeline: dayTimeline.scroll.scrollTop, plans: $('day-task-content').scrollTop };
    if (page === 'calendar') {
      calendar.date = planView.date;
      setCalendarView('day', false);
    } else if (page === 'plan') planView.setView('day', false);
  }
  if (page === 'settings' && previous !== 'settings') settingsReturnPage = previous;
  currentPage = page;
  if (page !== 'calendar') {
    countdownView.setLocation('none');
    calendarScroller.cancelReveal();
    yearView.clearRoll();
    yearView.resetWheel();
  }
  motion.setRegion($('calendar-page'), page === 'calendar');
  motion.setRegion($('tasks-page'), page === 'tasks');
  motion.setRegion($('plan-page'), page === 'plan');
  motion.setRegion($('settings-page'), page === 'settings');
  if (page === 'settings') { renderCategories(); renderTaskCategories(); }
  if (page === 'calendar') { renderCalendar(); if (calendar.view === 'month') calendarScroller.resize(); }
  if (page === 'plan') renderPlan();
  document.querySelectorAll('[data-page]').forEach(link => {
    link.classList.toggle('active', link.dataset.page === page);
    if (link.dataset.page === page) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
  if (page !== previous) document.dispatchEvent(new CustomEvent('calender:page-changed', { detail: { page, previous } }));
}
document.querySelectorAll('[data-page]').forEach(button => button.addEventListener('click', () => showPage(button.dataset.page)));
$('settings-back').addEventListener('click', () => showPage(settingsReturnPage));
document.addEventListener('calender:settings-done', () => showPage(settingsReturnPage));
document.querySelectorAll('[data-view]').forEach(button => button.addEventListener('click', () => selectTaskView(button.dataset.view)));
$('search').addEventListener('input', event => { state.search = event.target.value; state.collapsed.clear(); render(); });
$('sort').addEventListener('change', event => {
  if (state.view === 'completed') {
    event.target.value = 'newest';
    return;
  }
  state.sort = event.target.value;
  render({ layout: true });
});
$('cancel-dialog').addEventListener('click', () => $('task-dialog').close());
$('copy-task').addEventListener('click', copyTaskToClipboard);
$('paste-task').addEventListener('click', pasteTaskFromClipboard);
$('task-dialog').addEventListener('cancel', event => {
  if ($('save-task').disabled) event.preventDefault();
});
$('task-dialog').addEventListener('click', event => {
  if (event.target !== $('task-dialog') || $('save-task').disabled) return;
  const rect = $('task-dialog').getBoundingClientRect();
  if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) $('task-dialog').close();
});
$('task-form').addEventListener('submit', async event => {
  event.preventDefault();
  if ($('save-task').disabled) return;
  $('form-error').textContent = '';
  try {
    const dueDate = dateFields.read('task-date');
    const plannedDate = dateFields.read('task-plan-date');
    for (const [id, label] of [['task-plan-start', '计划开始时间'], ['task-plan-end', '计划结束时间']]) {
      const input = $(id);
      const normalized = input.value.trim() ? normalizeTime(input.value) : '';
      if (normalized === null) {
        input.focus();
        throw new Error(`${label}格式不正确，请输入 09:30 或 0930。`);
      }
      input.value = normalized;
      $(`${id}-picker`).value = normalized;
    }
    setTaskDialogBusy(true);
    const created = !editingId;
    const command = { type: created ? 'create' : 'update', id: editingId, title: $('task-title').value, notes: $('task-notes').value,
      dueDate, plannedDate,
      dueCalendar: dateFields.calendar('task-date'), plannedCalendar: dateFields.calendar('task-plan-date'),
      plannedStartTime: $('task-plan-start').value, plannedEndTime: $('task-plan-end').value,
      categoryId: $('task-category').value, important: $('task-important').checked };
    await mutate(command);
    $('task-dialog').close();
    if (created && currentPage === 'tasks') showCreatedTask(command);
    if ((currentPage === 'plan' || isDayActive()) && plannedDate) planView.selectDate(plannedDate);
  } catch (error) { $('form-error').textContent = error.message; }
  finally { setTaskDialogBusy(false); }
});
$('delete-task').addEventListener('click', async () => {
  if (!editingId || $('save-task').disabled) return;
  const index = state.tasks.findIndex(task => task.id === editingId);
  const task = state.tasks[index];
  if (!task) return;
  setTaskDialogBusy(true);
  $('form-error').textContent = '';
  try {
    const undoEntry = await mutate({ type: 'delete', id: task.id });
    $('task-dialog').close();
    toast('已删除', { task, index, undoEntry });
  } catch (error) { $('form-error').textContent = error.message; }
  finally { setTaskDialogBusy(false); }
});
$('quick-add').addEventListener('submit', async event => {
  event.preventDefault();
  const input = $('quick-title');
  if (input.disabled || !input.value.trim()) return;
  let dueDate;
  try { dueDate = dateFields.read('quick-date'); }
  catch (error) { toast(error.message); return; }
  const command = { type: 'create', title: input.value, dueDate, dueCalendar: dateFields.calendar('quick-date'), categoryId: $('quick-category').value, important: state.view === 'important' };
  setQuickAddDisabled(true);
  try {
    await mutate(command);
    event.target.reset();
    dateFields.set('quick-date', '');
    showCreatedTask(command);
    setTaskCategorySelection('quick-category', state.categoryFilter ?? '');
  } catch (error) { toast(error.message); }
  finally {
    setQuickAddDisabled(false);
    if (currentPage === 'tasks' && (document.activeElement === document.body || $('quick-add').contains(document.activeElement))) input.focus();
  }
});

const taskRegions = [$('tasks-page'), $('task-dialog')];
for (const region of taskRegions) region.addEventListener('pointerdown', () => region.setAttribute('data-pointer-input', ''));
document.addEventListener('keydown', () => {
  for (const region of taskRegions) region.removeAttribute('data-pointer-input');
}, true);

// Wait until a press has finished before moving or removing the controls beneath it.
function releaseTaskPress(press = taskPress) {
  if (taskPress !== press) return;
  taskPress = null;
  if (deferredTaskRender) render();
}

function scheduleTaskPressRelease(event) {
  const press = taskPress;
  if (press?.id === event.pointerId) setTimeout(() => releaseTaskPress(press), 0);
}

function handleTaskListPointerDown(event) {
  if (event.isPrimary && event.button === 0 && event.target.closest('button[data-action]')) taskPress = { id: event.pointerId };
}
$('task-list').addEventListener('pointerdown', handleTaskListPointerDown);
$('recent-completed-list').addEventListener('pointerdown', handleTaskListPointerDown);
window.addEventListener('pointerup', scheduleTaskPressRelease, true);
window.addEventListener('pointercancel', scheduleTaskPressRelease, true);
window.addEventListener('pointermove', event => {
  if (taskPress && !event.buttons) scheduleTaskPressRelease(event);
}, true);
window.addEventListener('blur', () => releaseTaskPress());

async function handleTaskListClick(event) {
  if (taskPress && event.detail > 0) {
    taskPress = null;
    queueMicrotask(() => { if (deferredTaskRender) render(); });
  }
  const button = event.target.closest('button[data-action]');
  if (!button || button.getAttribute('aria-disabled') === 'true') return;
  if (button.dataset.action === 'fold') {
    const heading = button.closest('.task-group-heading');
    const group = heading.dataset.group;
    const collapsed = !state.collapsed.has(group);
    stopCurtain();
    const collapseSnapshot = collapsed ? motion.prepareCurtain(groupRows(heading)) : null;
    if (collapsed) state.collapsed.add(group);
    else state.collapsed.delete(group);
    render();
    const rows = groupRows(heading);
    const followers = [];
    for (let node = (rows.at(-1) || heading).nextElementSibling; node; node = node.nextElementSibling) followers.push(node);
    const snapshot = collapsed ? collapseSnapshot : motion.prepareCurtain(rows);
    activeCurtain = motion.playCurtain(snapshot, { collapse: collapsed, followers });
    return;
  }
  const row = button.closest('.task-row, .recent-task-row');
  if (!row) return;
  const id = row.dataset.id;
  const task = state.tasks.find(item => item.id === id);
  if (!task) return;
  if (button.dataset.action === 'edit') { openDialog(task); return; }
  const toggling = button.dataset.action === 'toggle';
  if (toggling && pendingTaskToggles.has(id)) return;
  const previews = toggling ? Array.from($('task-results').querySelectorAll('.task-row, .recent-task-row')).filter(item => item.dataset.id === id) : [];
  if (toggling) pendingTaskToggles.add(id);
  for (const preview of previews) {
    preview.classList.add('task-toggle-pending');
    preview.querySelector('[data-action="toggle"]').setAttribute('aria-disabled', 'true');
    paintTaskCompletion(preview, !task.completed, task.title);
  }
  button.setAttribute('aria-disabled', 'true');
  try {
    await mutate({ type: button.dataset.action, id });
  } catch (error) {
    const current = state.tasks.find(item => item.id === id);
    if (current) for (const preview of previews) paintTaskCompletion(preview, current.completed, current.title);
    toast(error.message);
  }
  finally {
    if (toggling) pendingTaskToggles.delete(id);
    for (const preview of previews) {
      preview.classList.remove('task-toggle-pending');
      preview.querySelector('[data-action="toggle"]').removeAttribute('aria-disabled');
    }
    button.removeAttribute('aria-disabled');
  }
}
$('task-list').addEventListener('click', handleTaskListClick);
$('recent-completed-list').addEventListener('click', handleTaskListClick);
$('undo-delete').addEventListener('click', async () => {
  if (!undo) return;
  const data = undo; undo = null;
  $('undo-delete').hidden = true;
  try {
    if (data.kind === 'nju-import') {
      const response = await window.calender.njuUndo(data.token);
      if (!response.ok) throw new Error(response.error);
      calendar.events = response.events;
      renderCalendar({ animateEvents: true });
      removeUndoEntry(data.undoEntry);
      clearTimeout(toastTimer);
      $('toast').hidden = true;
      if (response.kept) toast(`已撤销导入，保留 ${response.kept} 条后续修改。`);
      return;
    }
    if (data.kind === 'event') await mutateEvent({ type: 'restore', event: data.event, index: data.index });
    else if (data.kind === 'countdown') await mutateCountdown({ type: 'restore', item: data.item, index: data.index }, false);
    else await mutate({ type: 'restore', task: data.task, index: data.index });
    removeUndoEntry(data.undoEntry);
    clearTimeout(toastTimer);
    $('toast').hidden = true;
  }
  catch (error) { toast(error.message, data); }
});
$('retry-load').addEventListener('click', load);
$('retry-plan').addEventListener('click', load);
$('retry-day-tasks').addEventListener('click', load);
$('retry-plan-events').addEventListener('click', loadEvents);
$('retry-events').addEventListener('click', loadEvents);
$('retry-week-events').addEventListener('click', loadEvents);
$('retry-year-events').addEventListener('click', loadEvents);
$('previous-month').addEventListener('click', () => navigateCalendar(-1));
$('next-month').addEventListener('click', () => navigateCalendar(1));
document.querySelectorAll('[data-calendar-view]').forEach(button => button.addEventListener('click', () => setCalendarView(button.dataset.calendarView)));
$('go-today').addEventListener('click', () => {
  updateDate();
    const differentPeriod = calendar.view === 'year' ? today.slice(0, 4) !== calendar.date.slice(0, 4)
      : calendar.view === 'week' ? dates.startOfWeek(today) !== dates.startOfWeek(calendar.date) : true;
    const direction = differentPeriod ? Math.sign(today.localeCompare(calendar.date)) : 0;
  selectDate(today, false, 'month', { animate: true, direction, pulse: true });
});
$('calendar-days').addEventListener('mousedown', event => {
  // Click selection focuses the date explicitly, without native focus scrolling.
  if (event.button === 0 && event.target.closest('.calendar-day:enabled')) event.preventDefault();
});
$('calendar-days').addEventListener('click', event => {
  const day = event.target.closest('[data-date]');
  if (day && !day.disabled) selectDate(day.dataset.date, true, 'keep');
});
$('calendar-days').addEventListener('keydown', event => {
  const day = event.target.closest('[data-date]');
  if (!day || event.altKey || event.ctrlKey || event.metaKey) return;
  const offsets = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
  let target;
  if (event.key in offsets) target = dates.shiftDay(day.dataset.date, offsets[event.key]);
  else if (event.key === 'PageUp' || event.key === 'PageDown') target = dates.shiftMonth(day.dataset.date, event.key === 'PageUp' ? -1 : 1);
  else if (event.key === 'Home' || event.key === 'End') {
    const weekday = (new Date(`${day.dataset.date}T12:00:00`).getDay() + 6) % 7;
    target = dates.shiftDay(day.dataset.date, event.key === 'Home' ? -weekday : 6 - weekday);
  } else return;
  event.preventDefault();
  selectDate(target, true, event.key === 'PageUp' || event.key === 'PageDown' ? 'month' : 'nearest');
});
$('add-event').addEventListener('click', () => openEventDialog());
$('add-day-event').addEventListener('click', () => openEventDialog(null, { date: planView.date }));
$('cancel-event').addEventListener('click', () => $('event-dialog').close());
$('copy-event').addEventListener('click', copyEventToClipboard);
$('paste-event').addEventListener('click', pasteEventFromClipboard);
$('copy-day').addEventListener('click', copyDayToClipboard);
$('paste-day').addEventListener('click', pasteDayFromClipboard);
$('event-all-day').addEventListener('change', syncAllDay);
for (const id of ['event-start', 'event-end', 'task-plan-start', 'task-plan-end']) {
  const input = $(id);
  const picker = $(`${id}-picker`);
  const error = input.closest('form').querySelector('.form-error');
  input.addEventListener('input', () => {
    picker.value = normalizeTime(input.value) || '';
    error.textContent = '';
  });
  input.addEventListener('blur', () => {
    const normalized = normalizeTime(input.value);
    if (normalized) input.value = normalized;
    picker.value = normalized || '';
  });
  picker.addEventListener('input', () => {
    if (picker.value) {
      input.value = picker.value;
      error.textContent = '';
    }
  });
}
document.querySelectorAll('[data-time-picker]').forEach(button => button.addEventListener('click', () => {
  const input = $(button.dataset.timePicker);
  const picker = $(`${input.id}-picker`);
  picker.value = normalizeTime(input.value) || '';
  try { picker.showPicker(); }
  catch {
    input.focus();
    toast('时间选择器暂不可用，可直接输入时间。');
  }
}));
$('event-form').addEventListener('submit', async event => {
  event.preventDefault();
  $('save-event').disabled = true;
  $('cancel-event').disabled = true;
  syncEventTools();
  $('event-form-error').textContent = '';
  try {
    const selectedDate = dateFields.read('event-date');
    if (!$('event-all-day').checked) {
      for (const [id, label] of [['event-start', '开始时间'], ['event-end', '结束时间']]) {
        const input = $(id);
        const normalized = normalizeTime(input.value);
        if (!normalized) {
          input.focus();
          throw new Error(`${label}格式不正确，请输入 09:30 或 0930。`);
        }
        input.value = normalized;
        $(`${id}-picker`).value = normalized;
      }
    }
    await mutateEvent({
      type: editingEventId ? 'update' : 'create', id: editingEventId,
      title: $('event-title').value, date: selectedDate, dateCalendar: dateFields.calendar('event-date'),
      categoryId: $('event-category').value, color: eventColor,
      location: $('event-location').value, notes: $('event-notes').value,
      allDay: $('event-all-day').checked,
      important: $('event-important').checked,
      startTime: $('event-start').value, endTime: $('event-end').value,
    });
    $('event-dialog').close();
    if (isDayActive()) planView.selectDate(selectedDate);
    else selectDate(selectedDate);
  } catch (error) { $('event-form-error').textContent = error.message; }
  finally { $('save-event').disabled = false; $('cancel-event').disabled = false; syncEventTools(); }
});
$('delete-event').addEventListener('click', async () => {
  if (!editingEventId) return;
  const index = calendar.events.findIndex(item => item.id === editingEventId);
  const item = calendar.events[index];
  if (!item) return;
  $('delete-event').disabled = true;
  $('cancel-event').disabled = true;
  $('save-event').disabled = true;
  syncEventTools();
  $('event-form-error').textContent = '';
  try {
    const undoEntry = await mutateEvent({ type: 'delete', id: editingEventId });
    $('event-dialog').close();
    toast('已删除', { kind: 'event', event: item, index, undoEntry });
  } catch (error) {
    $('event-form-error').textContent = error.message;
    $('delete-event').disabled = false;
    $('cancel-event').disabled = false;
    $('save-event').disabled = false;
    syncEventTools();
  }
});
$('event-dialog').addEventListener('cancel', event => {
  if ($('save-event').disabled) event.preventDefault();
});
$('event-list').addEventListener('click', event => {
  const button = event.target.closest('[data-event-action="edit"]');
  if (!button) return;
  const id = button.closest('.event-row').dataset.id;
  editCalendarEntry(id);
});
$('countdown-kind').addEventListener('change', syncCountdownKind);
$('countdown-color').addEventListener('input', () => { $('countdown-follow-theme').checked = false; });
$('countdown-follow-theme').addEventListener('change', () => {
  if ($('countdown-follow-theme').checked) $('countdown-color').value = window.CalenderTheme.read();
});
$('cancel-countdown').addEventListener('click', () => $('countdown-dialog').close());
$('countdown-dialog').addEventListener('cancel', event => {
  if ($('save-countdown').disabled) event.preventDefault();
});
$('countdown-form').addEventListener('submit', async event => {
  event.preventDefault();
  if ($('save-countdown').disabled) return;
  $('countdown-form-error').textContent = '';
  setCountdownDialogBusy(true);
  try {
    const command = {
      type: editingCountdownId ? 'update' : 'create', id: editingCountdownId,
      title: $('countdown-name').value, date: dateFields.read('countdown-date'), dateCalendar: dateFields.calendar('countdown-date'),
      kind: $('countdown-kind').value, repeat: $('countdown-repeat').value,
      leadDays: $('countdown-lead-days').disabled || $('countdown-lead-days').value === '' ? null : $('countdown-lead-days').valueAsNumber,
      color: $('countdown-follow-theme').checked ? null : $('countdown-color').value,
      pinned: $('countdown-pinned').checked, notes: $('countdown-notes').value,
    };
    await mutateCountdown(command);
    $('countdown-dialog').close();
  } catch (error) { $('countdown-form-error').textContent = error.message; }
  finally { setCountdownDialogBusy(false); }
});
$('delete-countdown').addEventListener('click', async () => {
  const index = countdowns.findIndex(item => item.id === editingCountdownId);
  const item = countdowns[index];
  if (!item || $('save-countdown').disabled) return;
  setCountdownDialogBusy(true);
  $('countdown-form-error').textContent = '';
  try {
    const undoEntry = await mutateCountdown({ type: 'delete', id: item.id });
    $('countdown-dialog').close();
    toast('已删除', { kind: 'countdown', item, index, undoEntry });
  } catch (error) { $('countdown-form-error').textContent = error.message; }
  finally { setCountdownDialogBusy(false); }
});
// The Tab key is intentionally disabled so it cannot move focus or trigger controls.
document.addEventListener('keydown', event => {
  if (event.key === 'Tab' || event.code === 'Tab') event.preventDefault();
}, true);
document.addEventListener('keydown', event => {
  const dialogOpen = Boolean(document.querySelector('dialog[open]'));
  if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'z') {
    event.preventDefault();
    if (!event.repeat) undoLast();
    return;
  }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'n') {
    event.preventDefault();
    if (!dialogOpen) {
      if (currentPage === 'calendar') openEventDialog();
      else if (currentPage === 'tasks') openDialog();
      else if (currentPage === 'plan') openDialog(null, { plannedDate: planView.date, categoryId: '' });
    }
  }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault(); if (!dialogOpen && currentPage === 'tasks') { $('search').focus(); $('search').select(); }
  }
  if (event.key === 'Escape' && document.activeElement === $('search')) {
    $('search').value = ''; state.search = ''; state.collapsed.clear(); render(); $('search').blur();
  }
});
document.addEventListener('calender:courses-imported', event => {
  const { events, counts, undoToken } = event.detail;
  const undoEntry = undoToken
    ? pushUndo({ kind: 'events', events: structuredClone(calendar.events), categories: structuredClone(calendar.categories) })
    : null;
  calendar.events = events;
  renderCalendar({ animateEvents: true });
  toast(`课表已保存：新增 ${counts.added}，更新 ${counts.updated}，移除 ${counts.removed}。`,
    undoToken ? { kind: 'nju-import', token: undoToken, undoEntry } : null);
});
function updateDate() {
  const nextDate = localDate();
  if (nextDate !== today) {
    if (isDayActive() && planView.date === today) { planView.date = nextDate; calendar.date = nextDate; }
    today = nextDate;
    render(); renderCalendar();
  } else {
    if (calendar.view === 'week') weekView.updateTime();
    if (isDayActive()) { dayTimeline.updateTime(); planView.updatePriority(); }
  }
  updateAgendaEnded();
  if (state.ready) renderRecentCompleted();
}
function tickMinute() {
  updateDate();
  setTimeout(tickMinute, 60000 - Date.now() % 60000);
}
setupDayDivider();
tickMinute();
setInterval(advanceLunarCarousels, LUNAR_CAROUSEL_INTERVAL);
window.addEventListener('focus', updateDate);
load();
renderCalendar();
loadEvents();
loadCountdowns();
window.CalenderSyncSettings.mount(window.calender);
window.addEventListener('online', () => window.calender.syncResume());
window.calender.onSyncData(async () => {
  await Promise.all([actionQueue, eventActionQueue, countdownActionQueue]);
  undoStack.length = 0;
  undo = null;
  await Promise.all([load(), loadEvents(), loadCountdowns()]);
});
