import { App } from '@capacitor/app';
import dates from '../../app/calendar.js';
import lunar from '../../app/lunar.js';
import holidays from '../../app/holidays.js';
import repositoryModule from '../repository.cjs';
import backupModule from '../../app/core/backup.cjs';
import { createStorage, native, saveBackup } from './storage.js';

const { MobileRepository } = repositoryModule;
const { MAX_BACKUP_BYTES } = backupModule;
const repository = new MobileRepository(createStorage());
const $ = id => document.getElementById(id);
const today = () => dates.dateKey(new Date());
let selectedDate = today();
let monthDate = selectedDate;
let page = 'calendar';
let filter = 'active';
let documents;
let editing;
let busy = false;
let undoAction;
let toastTimer;
const expandedNoteKeys = new Set();
let noteFoldSequence = 0;

// Only the computer preview includes this block; APK builds remove it.
let restorePreviewView = () => null;
if (__CALENDER_PREVIEW__) {
  const PREVIEW_VIEW_KEY = 'calender-preview-view';
  document.addEventListener('calender:preview-reload', () => {
    try {
      sessionStorage.setItem(PREVIEW_VIEW_KEY, JSON.stringify({
        selectedDate, monthDate, page, filter, search: $('task-search').value, scroll: window.scrollY,
      }));
    } catch {}
  });
  restorePreviewView = () => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(PREVIEW_VIEW_KEY) || 'null');
      sessionStorage.removeItem(PREVIEW_VIEW_KEY);
      if (!saved) return null;
      const validDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && dates.shiftDay(value, 0) === value;
      if (validDate(saved.selectedDate)) selectedDate = saved.selectedDate;
      if (validDate(saved.monthDate)) monthDate = saved.monthDate;
      if (['active', 'important', 'completed', 'all'].includes(saved.filter)) filter = saved.filter;
      $('task-search').value = typeof saved.search === 'string' ? saved.search.slice(0, 200) : '';
      document.querySelectorAll('[data-filter]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.filter === filter)));
      return saved;
    } catch { return null; }
  };
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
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
function noteFold(kind, item) {
  const key = `${kind}:${item.id}`;
  const fold = element('details', 'note-fold');
  fold.dataset.noteFold = '';
  fold.dataset.noteKey = key;
  fold.dataset.noteTitle = item.title;
  const summary = element('summary', 'note-toggle', '备注');
  const content = element('div', 'note-content');
  content.id = `note-content-${++noteFoldSequence}`;
  summary.setAttribute('aria-controls', content.id);
  const body = element('div', 'note-body');
  body.append(element('span', 'note-text', item.notes));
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
function notify(message, undo) {
  clearTimeout(toastTimer);
  $('toast-message').textContent = message;
  undoAction = undo;
  $('undo').hidden = !undo;
  $('toast').hidden = false;
  toastTimer = setTimeout(() => { $('toast').hidden = true; undoAction = null; }, undo ? 10000 : 5000);
}
function showError(id, error) {
  $(id).textContent = error.message || String(error);
  $(id).hidden = false;
}
function category(kind, item) {
  const items = documents[kind].categories;
  const id = kind === 'events' ? dates.categoryId(item, items) : item.categoryId;
  return items.find(value => value.id === id);
}
function categoryLabel(kind, item) {
  const found = category(kind, item);
  const node = element('span');
  const dot = element('span', 'category-dot');
  dot.style.backgroundColor = item.color || found?.color || '#929da7';
  node.append(dot, document.createTextNode(found?.name || '未分类'));
  return node;
}
function switchPage(next) {
  if (busy) return;
  page = next;
  for (const name of ['calendar', 'tasks', 'settings']) $(name + '-page').hidden = name !== page;
  document.querySelectorAll('[data-page]').forEach(button => {
    if (button.dataset.page === page) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  });
  $('go-today').hidden = page === 'settings';
  window.scrollTo(0, 0);
}
function renderCalendar() {
  const [year, month] = monthDate.split('-').map(Number);
  $('month-title').textContent = `${year}年 ${month}月`;
  $('previous-month').disabled = !dates.shiftMonth(monthDate, -1);
  $('next-month').disabled = !dates.shiftMonth(monthDate, 1);
  const occupied = new Set(documents.events.events.map(item => item.date));
  for (const task of documents.tasks.tasks) if (task.plannedDate) occupied.add(task.plannedDate);
  const cells = dates.monthGrid(year, month).map(day => {
    const button = element('button', 'calendar-day');
    button.type = 'button';
    button.dataset.date = day.date;
    button.disabled = day.disabled;
    button.classList.toggle('outside', !day.inMonth);
    button.classList.toggle('selected', day.date === selectedDate);
    button.classList.toggle('today', day.date === today());
    button.classList.toggle('rest', holidays.isRestDay(day.date));
    button.setAttribute('aria-pressed', String(day.date === selectedDate));
    const label = lunar.getLabels(day.date)[0]?.text || '';
    button.setAttribute('aria-label', `${day.date} ${label}${occupied.has(day.date) ? '，有安排' : ''}`);
    button.append(element('span', 'day-number', String(day.day)), element('span', 'day-lunar', label));
    if (occupied.has(day.date)) button.append(element('span', 'day-dot'));
    button.addEventListener('click', () => {
      selectedDate = monthDate = day.date;
      renderCalendar();
    });
    return button;
  });
  $('month-grid').replaceChildren(...cells);
  const date = new Date(selectedDate + 'T12:00:00');
  $('day-title').textContent = `${Number(selectedDate.slice(5, 7))}月${Number(selectedDate.slice(8))}日 · ${['周日', '周一', '周二', '周三', '周四', '周五', '周六'][date.getDay()]}`;
  const events = dates.sortEvents(documents.events.events.filter(item => item.date === selectedDate));
  const planned = documents.tasks.tasks.filter(item => item.plannedDate === selectedDate);
  $('day-subtitle').textContent = `${events.length} 项日程 · ${planned.filter(item => !item.completed).length} 项待办`;
  $('agenda').replaceChildren(...events.map(eventCard));
  $('day-tasks-section').hidden = false;
  $('day-tasks').replaceChildren(...sortTasks(planned).map(taskCard));
}
function eventCard(item) {
  const card = element('article', 'event-card');
  const time = element('div', 'event-time', item.allDay ? '全天' : item.startTime);
  if (!item.allDay) time.append(element('small', '', item.endTime));
  const body = element('button', 'record-body');
  body.type = 'button';
  body.setAttribute('aria-label', `编辑日程：${item.title}`);
  body.append(element('span', 'record-title', `${item.important ? '◆ ' : ''}${item.title}`));
  const meta = element('span', 'record-meta');
  meta.append(categoryLabel('events', item));
  if (item.location) meta.append(document.createTextNode(` · ${item.location}`));
  body.append(meta);
  const main = element('div', 'record-main');
  main.append(body);
  if (item.notes) main.append(noteFold('events', item));
  body.addEventListener('click', () => openEditor('events', item));
  card.append(time, main, element('span', 'edit-hint', '›'));
  return card;
}
function sortTasks(items) {
  return [...items].sort((a, b) => Number(a.completed) - Number(b.completed) ||
    (a.completed ? String(b.completedAt).localeCompare(a.completedAt) :
      (a.dueDate || '9999-12-31').localeCompare(b.dueDate || '9999-12-31') || Number(b.important) - Number(a.important)));
}
function taskCard(item) {
  const card = element('article', `task-card${item.completed ? ' completed' : ''}`);
  card.dataset.id = item.id;
  const check = element('button', 'task-check', item.completed ? '☑' : '○');
  check.type = 'button';
  check.setAttribute('aria-label', `${item.completed ? '恢复任务' : '完成任务'}：${item.title}`);
  check.setAttribute('aria-pressed', String(item.completed));
  check.addEventListener('click', () => change('tasks', { type: 'toggle', id: item.id }));
  const body = element('button', 'record-body');
  body.type = 'button';
  body.setAttribute('aria-label', `编辑任务：${item.title}`);
  body.append(element('span', 'record-title', item.title));
  const meta = element('span', 'record-meta');
  meta.append(categoryLabel('tasks', item));
  if (item.dueDate) {
    const due = element('span', !item.completed && item.dueDate < today() ? 'overdue' : '', ` · 截止 ${item.dueDate}`);
    meta.append(due);
  }
  body.append(meta);
  if (item.plannedDate) body.append(element('span', 'record-meta', `计划 ${item.plannedDate}${item.plannedStartTime ? ` ${item.plannedStartTime}–${item.plannedEndTime}` : ''}`));
  const main = element('div', 'record-main');
  main.append(body);
  if (item.notes) main.append(noteFold('tasks', item));
  body.addEventListener('click', () => openEditor('tasks', item));
  const star = element('button', 'task-star', item.important ? '★' : '☆');
  star.type = 'button';
  star.setAttribute('aria-label', `重要任务：${item.title}`);
  star.setAttribute('aria-pressed', String(item.important));
  star.addEventListener('click', () => change('tasks', { type: 'star', id: item.id }));
  card.append(check, main, star);
  return card;
}
function renderTasks() {
  const search = $('task-search').value.trim().toLocaleLowerCase();
  const tasks = documents.tasks.tasks;
  const shown = sortTasks(tasks.filter(item => (filter === 'all' || (filter === 'completed' ? item.completed : !item.completed)) &&
    (filter !== 'important' || item.important) && (!search || item.title.toLocaleLowerCase().includes(search))));
  $('task-summary').textContent = `${tasks.filter(item => !item.completed).length} 项待办 · ${tasks.filter(item => item.completed).length} 项已完成`;
  $('task-list').replaceChildren(...shown.map(taskCard));
}
function render() { renderCalendar(); renderTasks(); }
async function change(kind, command) {
  if (busy) return false;
  busy = true;
  try {
    documents = await repository.mutate(kind, command);
    render();
    return true;
  } catch (error) { notify(error.message); return false; }
  finally { busy = false; }
}
function openEditor(kind, item, defaults = {}) {
  if (busy || !documents) return;
  editing = { kind, item };
  const event = kind === 'events';
  $('editor-form').reset();
  $('editor-error').hidden = true;
  $('editor-title').textContent = `${item ? '编辑' : '新建'}${event ? '日程' : '任务'}`;
  $('delete-record').hidden = !item;
  $('record-title').value = item?.title || '';
  $('record-important').checked = item?.important || false;
  for (const id of ['event-date-field', 'all-day-field', 'location-field']) $(id).hidden = !event;
  for (const id of ['due-date-field', 'planned-date-field', 'task-time-fields']) $(id).hidden = event;
  $('event-date').required = event;
  $('event-date').value = event ? item?.date || selectedDate : '';
  $('event-all-day').checked = item?.allDay || false;
  $('event-start').value = item?.startTime || '09:00';
  $('event-end').value = item?.endTime || '10:00';
  $('event-location').value = item?.location || '';
  $('record-notes').value = item?.notes || '';
  $('task-due').value = item?.dueDate || '';
  $('task-planned').value = item?.plannedDate || defaults.plannedDate || '';
  $('task-start').value = item?.plannedStartTime || '';
  $('task-end').value = item?.plannedEndTime || '';
  const options = documents[kind].categories.map(value => new Option(value.name, value.id));
  if (!event) options.unshift(new Option('未分类', ''));
  $('record-category').replaceChildren(...options);
  $('record-category').value = item ? category(kind, item)?.id || '' : (event ? documents.events.categories.find(value => value.id === 'personal')?.id || options[0].value : '');
  updateTimeFields();
  $('editor').showModal();
}
function updateTimeFields() {
  const timedEvent = editing?.kind === 'events' && !$('event-all-day').checked;
  $('event-time-fields').hidden = !timedEvent;
  $('event-start').required = $('event-end').required = timedEvent;
  const hasPlan = Boolean($('task-planned').value);
  $('task-start').disabled = $('task-end').disabled = !hasPlan;
}
async function submitEditor(event) {
  event.preventDefault();
  if (busy) return;
  busy = true;
  $('save-record').disabled = true;
  $('editor-error').hidden = true;
  try {
    const command = {
      type: editing.item ? 'update' : 'create', id: editing.item?.id,
      title: $('record-title').value, notes: $('record-notes').value,
      categoryId: $('record-category').value,
      important: $('record-important').checked,
    };
    if (editing.kind === 'events') Object.assign(command, {
      date: $('event-date').value, allDay: $('event-all-day').checked,
      startTime: $('event-start').value, endTime: $('event-end').value,
      location: $('event-location').value,
    });
    else Object.assign(command, {
      dueDate: $('task-due').value, plannedDate: $('task-planned').value,
      plannedStartTime: $('task-planned').value ? $('task-start').value : '',
      plannedEndTime: $('task-planned').value ? $('task-end').value : '',
    });
    documents = await repository.mutate(editing.kind, command);
    if (editing.kind === 'events') selectedDate = monthDate = command.date;
    render();
    $('editor').close();
    notify('已保存在本机');
  } catch (error) { showError('editor-error', error); }
  finally { busy = false; $('save-record').disabled = false; }
}
async function deleteRecord() {
  if (busy || !editing.item) return;
  const { kind, item } = editing;
  const index = documents[kind][kind].findIndex(value => value.id === item.id);
  if (await change(kind, { type: 'delete', id: item.id })) {
    $('delete-dialog').close();
    $('editor').close();
    notify('已删除', async () => change(kind, kind === 'tasks'
      ? { type: 'restore', task: item, index }
      : { type: 'restore', event: item, index }));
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
    $('import-summary').textContent = `将新增 ${counts.events} 项日程、${counts.tasks} 项任务；跳过 ${counts.skippedEvents + counts.skippedTasks} 项已有记录。`;
    $('import-error').hidden = true;
    $('confirm-import').disabled = counts.events + counts.tasks === 0;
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
    render();
    $('import-dialog').close();
    notify('备份已导入，日程和任务已保存到本机');
  } catch (error) { showError('import-error', error); }
  finally { busy = false; $('confirm-import').disabled = false; }
}
async function exportBackup() {
  if (busy) return;
  busy = true;
  $('export-backup').disabled = true;
  try {
    const result = await saveBackup(await repository.exportBackup());
    if (result.saved) notify('备份已导出');
  } catch (error) { notify(error.message); }
  finally { busy = false; $('export-backup').disabled = false; }
}
function closeDialog(id) { if (!busy) $(id).close(); }
async function initialize() {
  $('load-error').hidden = true;
  $('loading').hidden = false;
  try {
    documents = await repository.read();
    const previewView = restorePreviewView();
    render();
    $('content').hidden = false;
    if (previewView) {
      if (['calendar', 'tasks', 'settings'].includes(previewView.page)) switchPage(previewView.page);
      if (Number.isFinite(previewView.scroll)) window.scrollTo(0, previewView.scroll);
    }
  } catch (error) { showError('load-error-text', error); $('load-error').hidden = false; }
  finally { $('loading').hidden = true; }
}

document.querySelectorAll('[data-page]').forEach(button => button.addEventListener('click', () => switchPage(button.dataset.page)));
document.querySelectorAll('[data-filter]').forEach(button => button.addEventListener('click', () => {
  filter = button.dataset.filter;
  document.querySelectorAll('[data-filter]').forEach(value => value.setAttribute('aria-pressed', String(value === button)));
  if (documents) renderTasks();
}));
$('task-search').addEventListener('input', renderTasks);
$('go-today').addEventListener('click', () => { selectedDate = monthDate = today(); switchPage('calendar'); if (documents) renderCalendar(); });
for (const [id, offset] of [['previous-month', -1], ['next-month', 1]]) $(id).addEventListener('click', () => {
  const next = dates.shiftMonth(monthDate, offset);
  if (next) { selectedDate = monthDate = next; renderCalendar(); }
});
$('add-event').addEventListener('click', () => openEditor('events'));
$('add-task').addEventListener('click', () => openEditor('tasks'));
$('add-day-task').addEventListener('click', () => openEditor('tasks', null, { plannedDate: selectedDate }));
$('close-editor').addEventListener('click', () => closeDialog('editor'));
$('event-all-day').addEventListener('change', updateTimeFields);
$('task-planned').addEventListener('change', updateTimeFields);
$('editor-form').addEventListener('submit', submitEditor);
$('delete-record').addEventListener('click', () => { if (!busy) $('delete-dialog').showModal(); });
$('cancel-delete').addEventListener('click', () => closeDialog('delete-dialog'));
$('confirm-delete').addEventListener('click', deleteRecord);
$('choose-backup').addEventListener('click', () => $('backup-files').click());
$('backup-files').addEventListener('change', chooseFiles);
$('cancel-import').addEventListener('click', () => { if (!busy) { repository.cancelImport(); $('import-dialog').close(); } });
$('confirm-import').addEventListener('click', confirmImport);
$('export-backup').addEventListener('click', exportBackup);
$('retry').addEventListener('click', initialize);
$('undo').addEventListener('click', async () => {
  if (busy || !undoAction) return;
  const action = undoAction;
  if (await action()) notify('已撤销删除');
});
for (const dialog of document.querySelectorAll('dialog')) dialog.addEventListener('cancel', event => {
  if (busy) event.preventDefault();
  else if (dialog.id === 'import-dialog') repository.cancelImport();
});
if (native) {
  App.addListener('backButton', () => {
    if (busy) return;
    const dialog = [...document.querySelectorAll('dialog[open]')].at(-1);
    if (dialog) { if (dialog.id === 'import-dialog') repository.cancelImport(); dialog.close(); }
    else if (page !== 'calendar') switchPage('calendar');
    else App.minimizeApp();
  }).catch(error => notify(error.message));
}
initialize();
