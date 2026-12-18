'use strict';

const paths = {
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  pin: '<path d="M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0Z"/><circle cx="12" cy="10" r="2.6"/>',
  star: '<path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-3-5.6 3 1.1-6.2L3 9.6l6.2-.9L12 3Z"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  edit: '<path d="M17 3a2.85 2.85 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/><path d="m15 5 4 4"/>',
};
const icon = name => `<svg viewBox="0 0 24 24" aria-hidden="true">${paths[name] || ''}</svg>`;
const $ = id => document.getElementById(id);

const state = { tasks: [], view: 'all', status: 'pending', search: '', sort: 'newest', ready: false };
let editingId = null;
let undo = null;
let toastTimer;
let actionQueue = Promise.resolve();
let today = localDate();
let savedCalendarView = 'month';
try { if (localStorage.getItem('calender-calendar-view') === 'week') savedCalendarView = 'week'; } catch {}
const calendar = { events: [], date: today, month: today.slice(0, 7), ready: false, view: savedCalendarView };
const dates = window.CalenderDates;
const EVENT_KIND_LABELS = { course: '课程', personal: '个人日程', important: '重要' };
let calendarEvents = new Map();
const calendarScroller = new window.CalenderScroller({
  viewport: $('calendar-scroll'), grid: $('calendar-days'), dates,
  createDay: createCalendarDay, paintDay: paintCalendarDay,
  onMonthChange: month => { calendar.month = month; renderMonthHeading(); },
});
const weekView = new window.CalenderWeekView({
  element: $('week-view'), dates, icon, paintEvent,
  onChangeWeek: date => selectDate(date),
  onCreate: defaults => openEventDialog(null, defaults),
  onEdit: id => { const event = calendar.events.find(item => item.id === id); if (event) openEventDialog(event); },
});
let currentPage = 'calendar';
let settingsReturnPage = 'calendar';
let editingEventId = null;
let eventActionQueue = Promise.resolve();
const EVENT_CLIPBOARD_KEY = 'calender-event-clipboard';
const DAY_CLIPBOARD_KEY = 'calender-day-clipboard';
let eventClipboard = readEventClipboard();
let dayClipboard = readDayClipboard();
let dayActionBusy = false;
const MAX_UNDO_STEPS = 100;
const undoStack = [];
let undoBusy = false;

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
  $('copy-day').title = hasEvents ? '复制当天日程' : '当天暂无日程';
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

function viewTasks() {
  return state.tasks.filter(task => {
    if (state.view === 'today') return task.dueDate === today || (!task.completed && task.dueDate && task.dueDate < today);
    if (state.view === 'important') return task.important;
    if (state.view === 'completed') return task.completed;
    return true;
  });
}

function render() {
  const headings = {
    all: '全部任务',
    today: '今天',
    important: '重要',
    completed: '已完成',
  };
  $('view-title').textContent = headings[state.view];
  const inView = viewTasks();
  $('list-tabs').hidden = state.view === 'completed';
  document.querySelectorAll('[data-view]').forEach(button => {
    const selected = button.dataset.view === state.view;
    button.classList.toggle('active', selected);
    if (selected) button.setAttribute('aria-current', 'page'); else button.removeAttribute('aria-current');
  });
  document.querySelectorAll('[data-status]').forEach(button => {
    button.classList.toggle('selected', button.dataset.status === state.status);
    button.setAttribute('aria-pressed', String(button.dataset.status === state.status));
  });
  const query = state.search.trim().toLocaleLowerCase();
  const filtered = inView.filter(task => task.completed === (state.status === 'done') && task.title.toLocaleLowerCase().includes(query));
  filtered.sort((a, b) => {
    if (state.sort === 'important' && a.important !== b.important) return Number(b.important) - Number(a.important);
    if (state.sort === 'due') {
      const due = (a.dueDate || '9999-99-99').localeCompare(b.dueDate || '9999-99-99');
      if (due) return due;
    }
    return (state.status === 'done' ? b.completedAt.localeCompare(a.completedAt) : b.createdAt.localeCompare(a.createdAt));
  });
  $('task-list').replaceChildren(...filtered.map(renderTask));
  $('empty-state').hidden = filtered.length > 0 || !state.ready;
  $('empty-state').textContent = query ? '无匹配任务' : '暂无任务';
}

function dueLabel(task) {
  if (!task.dueDate) return { text: '', className: '' };
  if (task.dueDate === today) return { text: '今天', className: task.completed ? '' : 'today' };
  const tomorrow = new Date(); tomorrow.setDate(tomorrow.getDate() + 1);
  if (task.dueDate === localDate(tomorrow)) return { text: '明天', className: '' };
  const date = new Date(`${task.dueDate}T12:00:00`);
  const formatted = new Intl.DateTimeFormat('zh-CN', {
    ...(date.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}), month: 'long', day: 'numeric',
  }).format(date);
  return { text: task.dueDate < today && !task.completed ? `${formatted} · 已逾期` : formatted, className: task.dueDate < today && !task.completed ? 'overdue' : '' };
}

function renderTask(task) {
  const row = document.createElement('article');
  row.className = `task-row${task.completed ? ' completed' : ''}`;
  row.dataset.id = task.id;
  row.innerHTML = `<button class="task-check" data-action="toggle">${icon('check')}</button><button class="task-text" data-action="edit"><span class="task-title"></span><span class="task-meta"></span></button><div class="task-actions"><button class="star-button" data-action="star">${icon('star')}</button><button class="delete-button" data-action="delete">删除</button></div>`;
  row.querySelector('.task-title').textContent = task.title;
  const due = dueLabel(task);
  row.querySelector('.task-meta').textContent = due.text;
  row.querySelector('.task-meta').hidden = !due.text;
  if (due.className) row.querySelector('.task-meta').classList.add(due.className);
  row.querySelector('[data-action="toggle"]').setAttribute('aria-label', `${task.completed ? '恢复待办' : '完成任务'}：${task.title}`);
  row.querySelector('[data-action="toggle"]').setAttribute('aria-pressed', String(task.completed));
  row.querySelector('[data-action="edit"]').setAttribute('aria-label', `编辑任务：${task.title}`);
  const star = row.querySelector('[data-action="star"]');
  star.classList.toggle('starred', task.important);
  star.setAttribute('aria-label', task.important ? '取消重要标记' : '标记为重要');
  star.setAttribute('aria-pressed', String(task.important));
  star.title = task.important ? '取消重要标记' : '标记为重要';
  row.querySelector('[data-action="delete"]').setAttribute('aria-label', `删除任务：${task.title}`);
  row.querySelector('[data-action="delete"]').title = '删除任务';
  return row;
}

function selectDate(date, focus = false, align = 'nearest') {
  if (!date || date < '1900-01-01' || date > '9999-12-31') return;
  calendar.date = date;
  renderCalendar();
  if (calendar.view === 'month') {
    calendarScroller.reveal(date, align);
    if (focus) document.querySelector('.calendar-day.selected')?.focus({ preventScroll: true });
  }
}

function renderMonthHeading() {
  $('week-number').hidden = calendar.view !== 'week';
  if (calendar.view === 'week') {
    $('week-number').textContent = `第 ${dates.isoWeekNumber(calendar.date)} 周`;
    const days = dates.weekDays(calendar.date).filter(Boolean);
    const [year, month, day] = days[0].split('-').map(Number);
    const [lastYear, lastMonth, lastDay] = days.at(-1).split('-').map(Number);
    $('month-title').textContent = `${year}年${month}月${day}日–${lastYear !== year ? `${lastYear}年` : ''}${lastMonth !== month || lastYear !== year ? `${lastMonth}月` : ''}${lastDay}日`;
    $('previous-month').disabled = !dates.shiftDay(days[0], -7);
    $('next-month').disabled = !dates.shiftDay(days[0], 7);
  } else {
    const [year, month] = calendar.month.split('-').map(Number);
    $('month-title').textContent = `${year}年${month}月`;
    $('previous-month').disabled = !dates.shiftMonth(`${calendar.month}-01`, -1);
    $('next-month').disabled = !dates.shiftMonth(`${calendar.month}-01`, 1);
  }
  $('today-icon-date').textContent = Number(today.slice(8));
  for (const [id, label] of [['previous-month', calendar.view === 'week' ? '上一周' : '上个月'], ['next-month', calendar.view === 'week' ? '下一周' : '下个月'], ['go-today', '回到今天']]) {
    const button = $(id);
    button.setAttribute('aria-label', label);
    if (calendar.view === 'week') button.removeAttribute('title');
    else button.title = label;
  }
}

function setCalendarView(view) {
  if (!['month', 'week'].includes(view) || calendar.view === view) return;
  calendar.view = view;
  try { localStorage.setItem('calender-calendar-view', view); } catch {}
  renderCalendar();
  if (view === 'month') { calendarScroller.reveal(calendar.date, 'month'); calendarScroller.resize(); }
}

function navigateCalendar(direction) {
  if (calendar.view === 'month') { navigateMonth(direction); return; }
  if (!dates.shiftDay(dates.startOfWeek(calendar.date), direction * 7)) return;
  selectDate(dates.shiftDay(calendar.date, direction * 7) || (direction > 0 ? '9999-12-31' : '1900-01-01'));
}

function navigateMonth(direction) {
  const [year, month] = calendar.date.split('-').map(Number);
  const [viewYear, viewMonth] = calendar.month.split('-').map(Number);
  const offset = (viewYear - year) * 12 + viewMonth - month + direction;
  selectDate(dates.shiftMonth(calendar.date, offset), false, 'month');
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
  button.classList.toggle('outside-month', date.slice(0, 7) !== calendar.month);
  button.classList.toggle('selected', date === calendar.date);
  button.classList.toggle('is-today', date === today);
  if (date === today) button.setAttribute('aria-current', 'date');
  else button.removeAttribute('aria-current');
  button.parentElement?.setAttribute('aria-selected', String(date === calendar.date));
  const events = calendarEvents.get(date) || [];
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
  button.setAttribute('aria-label', `${date}${count ? `，${count} 项日程，占用 ${occupied} 个时段` : ''}`);
}

function renderCalendar() {
  const weekly = calendar.view === 'week';
  $('calendar-page').classList.toggle('week-mode', weekly);
  $('month-content').hidden = weekly;
  document.querySelector('.agenda-panel').hidden = weekly;
  $('week-panel').hidden = !weekly;
  document.querySelectorAll('[data-calendar-view]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.calendarView === calendar.view)));
  calendarEvents = new Map();
  calendar.events.forEach(event => {
    if (!calendarEvents.has(event.date)) calendarEvents.set(event.date, []);
    calendarEvents.get(event.date).push(event);
  });
  calendarEvents.forEach((events, date) => calendarEvents.set(date, dates.sortEvents(events, true)));
  if (weekly) weekView.render({ date: calendar.date, today, events: calendarEvents, ready: calendar.ready });
  else {
    if (!$('calendar-days').children.length) calendarScroller.reveal(calendar.date, 'month');
    calendarScroller.refresh();
  }
  renderMonthHeading();
  $('agenda-title').textContent = new Intl.DateTimeFormat('zh-CN', {
    month: 'long', day: 'numeric', weekday: 'short',
  }).format(new Date(`${calendar.date}T12:00:00`));
  const events = dates.sortEvents(calendar.events.filter(event => event.date === calendar.date));
  $('event-list').replaceChildren(...events.map(renderEvent));
  $('events-empty').hidden = !calendar.ready || events.length > 0;
  syncAgendaTools();
}

function renderEvent(event) {
  const row = document.createElement('article');
  row.className = 'event-row'; row.dataset.id = event.id;
  paintEvent(row, event);
  row.classList.toggle('important', event.important === true);
  row.innerHTML = `<span class="event-time"></span><div class="event-body"><div class="event-content"><span class="event-title"></span></div></div><button class="event-edit" data-event-action="edit" title="编辑日程">${icon('edit')}</button>`;
  row.querySelector('.event-time').textContent = event.allDay ? '全天' : `${event.startTime}–${event.endTime}`;
  row.querySelector('.event-title').textContent = event.title;
  const content = row.querySelector('.event-content');
  const foldCourseNotes = event.origin?.kind === 'nju' && event.notes === event.origin.sourceNotes;
  for (const [field, className] of [['location', 'event-location'], ['notes', 'event-notes']]) {
    if (!event[field]) continue;
    const detail = document.createElement('span');
    detail.className = className; detail.textContent = event[field];
    if (field === 'notes' && foldCourseNotes) {
      const extra = document.createElement('details');
      extra.className = 'event-extra';
      const summary = document.createElement('summary');
      summary.textContent = '课程信息';
      summary.setAttribute('aria-label', `${event.title}的课程信息`);
      extra.append(summary, detail);
      row.querySelector('.event-body').append(extra);
    } else content.append(detail);
  }
  row.querySelector('.event-edit').setAttribute('aria-label', `编辑日程：${event.title}`);
  return row;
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

function renderCategories() {
  $('add-category').disabled = !calendar.ready;
  if (!calendar.ready) return;
  const counts = new Map();
  for (const event of calendar.events) {
    const id = dates.categoryId(event, calendar.categories);
    counts.set(id, (counts.get(id) || 0) + 1);
  }
  $('category-list').replaceChildren(...calendar.categories.map(category => {
    const row = document.createElement('div');
    row.className = 'category-line';
    row.style.setProperty('--stripe', category.color);
    const count = counts.get(category.id) || 0;
    const name = document.createElement('span');
    name.className = 'category-label';
    name.textContent = category.name;
    const total = document.createElement('span');
    total.textContent = count + ' 项';
    const edit = document.createElement('button');
    edit.type = 'button';
    edit.title = '编辑种类';
    edit.setAttribute('aria-label', '编辑' + category.name);
    edit.innerHTML = icon('edit');
    edit.onclick = () => openCategory(category);
    row.append(name, total, edit);
    if (calendar.categories.length > 1) {
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'remove-kind';
      remove.title = '删除种类';
      remove.setAttribute('aria-label', '删除' + category.name);
      remove.append($('delete-event').querySelector('svg').cloneNode(true));
      remove.onclick = () => {
        $('remove-category-form').dataset.id = category.id;
        $('remove-category-title').textContent = '删除“' + category.name + '”？';
        $('transfer-row').hidden = !count;
        $('transfer-label').textContent = count + ' 项日程移至';
        $('transfer-category').replaceChildren(...calendar.categories.filter(item => item.id !== category.id)
          .map(item => new Option(item.name, item.id)));
        $('remove-error').textContent = '';
        $('remove-category').showModal();
      };
      row.append(remove);
    }
    return row;
  }));
}
$('add-category').onclick = () => openCategory();
$('cancel-remove').onclick = () => $('remove-category').close();
$('remove-category').oncancel = event => { if ($('confirm-remove').disabled) event.preventDefault(); };
$('remove-category-form').onsubmit = async event => {
  event.preventDefault();
  if ($('confirm-remove').disabled) return;
  $('confirm-remove').disabled = $('cancel-remove').disabled = true;
  try {
    await mutateEvent({ type: 'deleteCategory', id: event.currentTarget.dataset.id, targetId: $('transfer-category').value });
    $('remove-category').close();
  } catch (error) {
    $('remove-error').textContent = error.message;
  } finally {
    $('confirm-remove').disabled = $('cancel-remove').disabled = false;
  }
};

function openCategory(category) {
  editingCategoryId = category?.id ?? null;
  $('category-heading').textContent = category ? '编辑种类' : '新建种类';
  $('category-name').value = category?.name || '';
  $('category-error').textContent = '';
  showColor('category', category?.color || '#ce6d8e');
  $('category-dialog').showModal();
  $('category-name').focus();
}
$('new-category').addEventListener('click', () => openCategory());
$('edit-category').addEventListener('click', () => openCategory(categoryById($('event-category').value)));
$('cancel-category').addEventListener('click', () => $('category-dialog').close());
$('category-dialog').addEventListener('cancel', event => {
  if ($('save-category').disabled) event.preventDefault();
});
$('category-form').addEventListener('submit', async event => {
  event.preventDefault();
  if ($('save-category').disabled) return;
  $('save-category').disabled = $('cancel-category').disabled = true;
  try {
    await mutateEvent({ type: 'saveCategory', id: editingCategoryId, name: $('category-name').value, color: $('category-color').value });
    if ($('event-dialog').open) selectCategory(editingCategoryId ?? calendar.categories.at(-1).id, eventColor);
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
      if (currentPage === 'settings') renderCategories();
      $('save-status').textContent = '已保存到本机';
      renderCalendar();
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
    $('add-event').disabled = false;
  } catch (error) {
    calendar.ready = false;
    $('events-load-error-message').textContent = error.message;
    $('week-events-load-error-message').textContent = error.message;
    $('events-load-error').hidden = false;
    $('week-events-load-error').hidden = false;
  }
  $('calendar-page').setAttribute('aria-busy', 'false');
  if (currentPage === 'settings') renderCategories();
  renderCalendar();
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
  $('event-date').value = event?.date || defaults.date || calendar.date;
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
    const previous = recordUndo ? structuredClone(state.tasks) : null;
    $('save-status').textContent = '正在保存…';
    try {
      const response = await window.calender.mutate(command);
      if (!response.ok) throw new Error(response.error);
      state.tasks = response.tasks;
      $('save-status').textContent = '已保存到本机';
      render();
      return previous ? pushUndo({ kind: 'tasks', tasks: previous }) : null;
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
    await Promise.all([actionQueue, eventActionQueue]);
    const entry = undoStack.pop();
    if (!entry) {
      toast('没有可撤销的操作');
      return;
    }
    try {
      if (entry.kind === 'tasks') await mutate({ type: 'replaceAll', tasks: entry.tasks }, false);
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
  $('toast-message').textContent = message;
  $('undo-delete').hidden = !undo;
  $('toast').hidden = false;
  toastTimer = setTimeout(() => { $('toast').hidden = true; undo = null; }, undo ? 10000 : 4500);
}

function openDialog(task = null) {
  if (!state.ready) return;
  editingId = task?.id || null;
  $('task-form').reset();
  $('form-error').textContent = '';
  $('dialog-title').textContent = task ? '编辑任务' : '新建任务';
  $('save-task').textContent = task ? '保存' : '添加';
  $('task-title').value = task?.title || '';
  $('task-date').value = task?.dueDate || (state.view === 'today' ? today : '');
  $('task-important').checked = task?.important || (!task && state.view === 'important');
  $('task-dialog').showModal();
  $('task-title').focus();
}

async function load() {
  $('quick-title').disabled = true;
  $('save-status').textContent = '正在加载任务…';
  try {
    const response = await window.calender.read();
    if (!response.ok) throw new Error(response.error);
    state.tasks = response.tasks;
    state.ready = true;
    $('load-error').hidden = true;
    $('save-status').textContent = '';
    $('quick-title').disabled = false;
  } catch (error) {
    state.ready = false;
    $('load-error-message').textContent = error.message;
    $('load-error').hidden = false;
    $('save-status').textContent = '任务读取失败';
  }
  render();
}

document.querySelectorAll('[data-window]').forEach(button => button.addEventListener('click', async () => {
  if (button.dataset.window === 'close') await Promise.all([actionQueue, eventActionQueue]);
  window.calender.control(button.dataset.window);
}));
function showPage(page) {
  const previous = currentPage;
  if (page === 'settings' && previous !== 'settings') settingsReturnPage = previous;
  currentPage = page;
  $('calendar-page').hidden = page !== 'calendar';
  $('tasks-page').hidden = page !== 'tasks';
  $('settings-page').hidden = page !== 'settings';
  if (page === 'settings') renderCategories();
  if (page === 'calendar') { renderCalendar(); if (calendar.view === 'month') calendarScroller.resize(); }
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
document.querySelectorAll('[data-view]').forEach(button => button.addEventListener('click', () => {
  state.view = button.dataset.view;
  state.status = state.view === 'completed' ? 'done' : 'pending';
  render();
}));
document.querySelectorAll('[data-status]').forEach(button => button.addEventListener('click', () => { state.status = button.dataset.status; render(); }));
$('search').addEventListener('input', event => { state.search = event.target.value; render(); });
$('sort').addEventListener('change', event => { state.sort = event.target.value; render(); });
$('cancel-dialog').addEventListener('click', () => $('task-dialog').close());
$('task-dialog').addEventListener('click', event => {
  if (event.target !== $('task-dialog')) return;
  const rect = $('task-dialog').getBoundingClientRect();
  if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) $('task-dialog').close();
});
$('task-form').addEventListener('submit', async event => {
  event.preventDefault();
  $('save-task').disabled = true;
  $('form-error').textContent = '';
  try {
    const created = !editingId;
    await mutate({ type: editingId ? 'update' : 'create', id: editingId, title: $('task-title').value, dueDate: $('task-date').value, important: $('task-important').checked });
    $('task-dialog').close();
    if (created) {
      state.status = 'pending';
      if (state.view === 'completed') state.view = 'all';
      state.search = ''; $('search').value = '';
      render();
    }
  } catch (error) { $('form-error').textContent = error.message; }
  finally { $('save-task').disabled = false; }
});
$('quick-add').addEventListener('submit', async event => {
  event.preventDefault();
  const input = $('quick-title');
  if (!input.value.trim()) return;
  input.disabled = true;
  try {
    await mutate({ type: 'create', title: input.value, dueDate: state.view === 'today' ? today : '', important: state.view === 'important' });
    input.value = '';
    state.status = 'pending';
    if (state.view === 'completed') state.view = 'all';
    state.search = ''; $('search').value = '';
    render();
  } catch (error) { toast(error.message); }
  finally { input.disabled = false; input.focus(); }
});
$('task-list').addEventListener('click', async event => {
  const button = event.target.closest('[data-action]');
  if (!button) return;
  const id = button.closest('.task-row').dataset.id;
  const index = state.tasks.findIndex(task => task.id === id);
  const task = state.tasks[index];
  if (!task) return;
  if (button.dataset.action === 'edit') { openDialog(task); return; }
  button.disabled = true;
  try {
    const undoEntry = await mutate({ type: button.dataset.action, id });
    if (button.dataset.action === 'delete') toast('已删除', { task, index, undoEntry });
  } catch (error) { toast(error.message); button.disabled = false; }
});
$('undo-delete').addEventListener('click', async () => {
  if (!undo) return;
  const data = undo; undo = null;
  $('undo-delete').hidden = true;
  try {
    if (data.kind === 'nju-import') {
      const response = await window.calender.njuUndo(data.token);
      if (!response.ok) throw new Error(response.error);
      calendar.events = response.events;
      renderCalendar();
      removeUndoEntry(data.undoEntry);
      clearTimeout(toastTimer);
      $('toast').hidden = true;
      if (response.kept) toast(`已撤销导入，保留 ${response.kept} 条后续修改。`);
      return;
    }
    if (data.kind === 'event') await mutateEvent({ type: 'restore', event: data.event, index: data.index });
    else await mutate({ type: 'restore', task: data.task, index: data.index });
    removeUndoEntry(data.undoEntry);
    clearTimeout(toastTimer);
    $('toast').hidden = true;
  }
  catch (error) { toast(error.message, data); }
});
$('retry-load').addEventListener('click', load);
$('retry-events').addEventListener('click', loadEvents);
$('retry-week-events').addEventListener('click', loadEvents);
$('previous-month').addEventListener('click', () => navigateCalendar(-1));
$('next-month').addEventListener('click', () => navigateCalendar(1));
document.querySelectorAll('[data-calendar-view]').forEach(button => button.addEventListener('click', () => setCalendarView(button.dataset.calendarView)));
$('go-today').addEventListener('click', () => { updateDate(); selectDate(today, false, 'month'); });
$('calendar-days').addEventListener('click', event => {
  const day = event.target.closest('[data-date]');
  if (day && !day.disabled) selectDate(day.dataset.date, true);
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
$('cancel-event').addEventListener('click', () => $('event-dialog').close());
$('copy-event').addEventListener('click', copyEventToClipboard);
$('paste-event').addEventListener('click', pasteEventFromClipboard);
$('copy-day').addEventListener('click', copyDayToClipboard);
$('paste-day').addEventListener('click', pasteDayFromClipboard);
$('event-all-day').addEventListener('change', syncAllDay);
for (const id of ['event-start', 'event-end']) {
  const input = $(id);
  const picker = $(`${id}-picker`);
  input.addEventListener('input', () => {
    picker.value = normalizeTime(input.value) || '';
    $('event-form-error').textContent = '';
  });
  input.addEventListener('blur', () => {
    const normalized = normalizeTime(input.value);
    if (normalized) input.value = normalized;
    picker.value = normalized || '';
  });
  picker.addEventListener('input', () => {
    if (picker.value) {
      input.value = picker.value;
      $('event-form-error').textContent = '';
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
  const selectedDate = $('event-date').value;
  try {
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
      title: $('event-title').value, date: selectedDate,
      categoryId: $('event-category').value, color: eventColor,
      location: $('event-location').value, notes: $('event-notes').value,
      allDay: $('event-all-day').checked,
      important: $('event-important').checked,
      startTime: $('event-start').value, endTime: $('event-end').value,
    });
    $('event-dialog').close();
    selectDate(selectedDate);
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
  const item = calendar.events.find(entry => entry.id === id);
  if (item) openEventDialog(item);
});
document.addEventListener('keydown', event => {
  const dialogOpen = $('task-dialog').open || $('event-dialog').open;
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
    }
  }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault(); if (!dialogOpen && currentPage === 'tasks') { $('search').focus(); $('search').select(); }
  }
  if (event.key === 'Escape' && document.activeElement === $('search')) {
    $('search').value = ''; state.search = ''; render(); $('search').blur();
  }
});
document.addEventListener('calender:courses-imported', event => {
  const { events, counts, undoToken } = event.detail;
  const undoEntry = undoToken
    ? pushUndo({ kind: 'events', events: structuredClone(calendar.events), categories: structuredClone(calendar.categories) })
    : null;
  calendar.events = events;
  renderCalendar();
  toast(`课表已保存：新增 ${counts.added}，更新 ${counts.updated}，移除 ${counts.removed}。`,
    undoToken ? { kind: 'nju-import', token: undoToken, undoEntry } : null);
});
function updateDate() {
  const nextDate = localDate();
  if (nextDate !== today) { today = nextDate; render(); renderCalendar(); }
  else if (calendar.view === 'week') weekView.updateTime();
}
function tickMinute() {
  updateDate();
  setTimeout(tickMinute, 60000 - Date.now() % 60000);
}
tickMinute();
window.addEventListener('focus', updateDate);
load();
renderCalendar();
loadEvents();
