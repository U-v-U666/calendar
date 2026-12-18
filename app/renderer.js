'use strict';

const paths = {
  star: '<path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-3-5.6 3 1.1-6.2L3 9.6l6.2-.9L12 3Z"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
};
const icon = name => `<svg viewBox="0 0 24 24" aria-hidden="true">${paths[name] || ''}</svg>`;
const $ = id => document.getElementById(id);

const state = { tasks: [], view: 'all', status: 'pending', search: '', sort: 'newest', ready: false };
let editingId = null;
let undo = null;
let toastTimer;
let actionQueue = Promise.resolve();
let today = localDate();

function localDate(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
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

function mutate(command) {
  const operation = actionQueue.then(async () => {
    if (!state.ready) throw new Error('任务还未加载完成，请稍后重试。');
    $('save-status').textContent = '正在保存…';
    try {
      const response = await window.calender.mutate(command);
      if (!response.ok) throw new Error(response.error);
      state.tasks = response.tasks;
      $('save-status').textContent = '已保存到本机';
      render();
    } catch (error) {
      $('save-status').textContent = '保存失败，请重试';
      throw error;
    }
  });
  actionQueue = operation.catch(() => {});
  return operation;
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
  if (button.dataset.window === 'close') await actionQueue;
  window.calender.control(button.dataset.window);
}));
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
    await mutate({ type: button.dataset.action, id });
    if (button.dataset.action === 'delete') toast('已删除', { task, index });
  } catch (error) { toast(error.message); button.disabled = false; }
});
$('undo-delete').addEventListener('click', async () => {
  if (!undo) return;
  const data = undo; undo = null;
  $('undo-delete').hidden = true;
  try {
    await mutate({ type: 'restore', ...data });
    clearTimeout(toastTimer);
    $('toast').hidden = true;
  }
  catch (error) { toast(error.message, data); }
});
$('retry-load').addEventListener('click', load);
document.addEventListener('keydown', event => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'n') {
    event.preventDefault(); if (!$('task-dialog').open) openDialog();
  }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault(); if (!$('task-dialog').open) { $('search').focus(); $('search').select(); }
  }
  if (event.key === 'Escape' && document.activeElement === $('search')) {
    $('search').value = ''; state.search = ''; render(); $('search').blur();
  }
});
function updateDate() {
  const nextDate = localDate();
  if (nextDate !== today) { today = nextDate; render(); }
}
setInterval(updateDate, 60000);
window.addEventListener('focus', updateDate);
load();
