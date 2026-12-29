(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.CalenderTaskSelectors = factory();
})(globalThis, function () {
  'use strict';

  const RECENT_COMPLETED_WINDOW_MS = 24 * 60 * 60 * 1000;
  const TASK_VIEWS = [
    ['all', '全部待办'],
    ['upcoming', '7天内到期'],
    ['important', '重要'],
    ['undated', '无截止日期'],
    ['completed', '已完成'],
  ];
  const TASK_GROUPS = [
    ['overdue', '已逾期'],
    ['today', '今天到期'],
    ['upcoming', '未来 7 天'],
    ['later', '更晚'],
    ['undated', '无截止日期'],
  ];
  const SORTS = [
    ['due', '截止日期'],
    ['newest', '最近添加'],
    ['important', '重要程度'],
  ];
  const UNCATEGORIZED = { id: '', name: '未分类', color: '#929da7' };

  function dayNumber(date) {
    if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
    const parsed = Date.parse(`${date}T00:00:00Z`);
    return Number.isFinite(parsed) ? Math.round(parsed / 86400000) : null;
  }

  function deadlineDays(dueDate, baseDate) {
    const due = dayNumber(dueDate);
    const base = dayNumber(baseDate);
    return due === null || base === null ? null : due - base;
  }

  function taskGroup(task, baseDate) {
    const days = deadlineDays(task?.dueDate, baseDate);
    if (days === null) return 'undated';
    if (days < 0) return 'overdue';
    if (days === 0) return 'today';
    return days <= 7 ? 'upcoming' : 'later';
  }

  function matchesTaskView(task, view, baseDate) {
    const normalizedView = view === 'active' ? 'all' : view;
    if (normalizedView === 'completed') return task?.completed === true;
    if (!task || task.completed) return false;
    if (normalizedView === 'upcoming') return ['today', 'upcoming'].includes(taskGroup(task, baseDate));
    if (normalizedView === 'important') return task.important === true;
    if (normalizedView === 'undated') return !task.dueDate;
    return true;
  }

  function matchesTaskCategory(task, categoryFilter) {
    return categoryFilter === null || categoryFilter === undefined || (task.categoryId || '') === categoryFilter;
  }

  function matchesTaskSearch(task, search) {
    const needle = String(search || '').trim().toLocaleLowerCase();
    return !needle || String(task.title || '').toLocaleLowerCase().includes(needle);
  }

  function compareCompletedTasks(a, b) {
    const at = Date.parse(a.completedAt) || 0;
    const bt = Date.parse(b.completedAt) || 0;
    if (bt !== at) return bt - at;
    const ac = Date.parse(a.createdAt) || 0;
    const bc = Date.parse(b.createdAt) || 0;
    return bc - ac || String(a.id).localeCompare(String(b.id));
  }

  function compareTasks(a, b, sort = 'due', completed = false) {
    if (completed || (a.completed && b.completed)) return compareCompletedTasks(a, b);
    const recent = String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
    const important = Number(Boolean(b.important)) - Number(Boolean(a.important));
    if (sort === 'newest') return recent || important || String(a.id).localeCompare(String(b.id));
    if (sort === 'important') return important || recent || String(a.id).localeCompare(String(b.id));
    return (a.dueDate || '9999-99-99').localeCompare(b.dueDate || '9999-99-99') || important || recent ||
      String(a.id).localeCompare(String(b.id));
  }

  function sortTasks(tasks, sort = 'due') {
    return [...tasks].sort((a, b) => compareTasks(a, b, sort, Boolean(a.completed && b.completed)));
  }

  function dueLabel(task, baseDate) {
    const days = deadlineDays(task?.dueDate, baseDate);
    if (!task || task.completed || days === null) return { text: '—', className: '', days: null };
    if (days < 0) return { text: `逾期 ${-days} 天`, className: 'overdue', days };
    if (days === 0) return { text: '今天到期', className: 'near', days };
    return { text: `剩 ${days} 天`, className: days <= 2 ? 'near' : '', days };
  }

  function formatTaskDate(date, today) {
    if (!date) return '—';
    const [year, month, day] = String(date).split('-');
    const currentYear = today ? String(today).slice(0, 4) : '';
    return `${currentYear && year === currentYear ? '' : `${year}年`}${Number(month)}月${Number(day)}日`;
  }

  function completedTimeLabel(iso, today) {
    const date = new Date(iso);
    if (!Number.isFinite(date.getTime())) return '';
    const pad = number => String(number).padStart(2, '0');
    const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
    const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
    if (today && day === today) return `今天 ${time}`;
    if (today) {
      const previous = new Date(`${today}T12:00:00`);
      previous.setDate(previous.getDate() - 1);
      if (day === `${previous.getFullYear()}-${pad(previous.getMonth() + 1)}-${pad(previous.getDate())}`) return `昨天 ${time}`;
    }
    return `${Number(day.slice(5, 7))}月${Number(day.slice(8, 10))}日 ${time}`;
  }

  function recentCompletedTasks(tasks, now = Date.now()) {
    return (tasks || [])
      .filter(task => {
        if (!task.completed || !task.completedAt) return false;
        const time = Date.parse(task.completedAt);
        return Number.isFinite(time) && time <= now && now - time <= RECENT_COMPLETED_WINDOW_MS;
      })
      .sort(compareCompletedTasks);
  }

  // Returns tasks after category/search/view filtering and grouped by deadline.
  // baseDate is always injected so tests and both clients can be deterministic.
  function selectTasks(tasks, { view = 'all', categoryFilter = null, search = '', sort = 'due', baseDate } = {}) {
    const normalizedView = view === 'active' ? 'all' : view;
    const filtered = (tasks || []).filter(task =>
      matchesTaskCategory(task, categoryFilter) && matchesTaskSearch(task, search));
    const active = filtered.filter(task => matchesTaskView(task, normalizedView, baseDate));
    if (normalizedView === 'completed') {
      const items = [...active].sort(compareCompletedTasks);
      return { items, groups: items.length ? [{ key: 'completed', label: '已完成', items }] : [] };
    }
    const groups = TASK_GROUPS.map(([key, label]) => ({
      key, label, items: active.filter(task => taskGroup(task, baseDate) === key).sort((a, b) => compareTasks(a, b, sort)),
    })).filter(group => group.items.length);
    return { items: groups.flatMap(group => group.items), groups };
  }

  function viewCounts(tasks, { categoryFilter = null, search = '', baseDate } = {}) {
    const filtered = (tasks || []).filter(task =>
      matchesTaskCategory(task, categoryFilter) && matchesTaskSearch(task, search));
    return Object.fromEntries(TASK_VIEWS.map(([view]) => [view, filtered.filter(task =>
      matchesTaskView(task, view, baseDate)).length]));
  }

  function categoryCounts(tasks, { search = '' } = {}) {
    const counts = new Map();
    for (const task of tasks || []) {
      if (task.completed || !matchesTaskSearch(task, search)) continue;
      const id = task.categoryId || '';
      counts.set(id, (counts.get(id) || 0) + 1);
    }
    return counts;
  }

  return {
    RECENT_COMPLETED_WINDOW_MS, TASK_VIEWS, TASK_GROUPS, SORTS, UNCATEGORIZED,
    deadlineDays, taskGroup, matchesTaskView, matchesTaskCategory, matchesTaskSearch,
    compareCompletedTasks, compareTasks, sortTasks, dueLabel, formatTaskDate, completedTimeLabel,
    recentCompletedTasks, selectTasks, viewCounts, categoryCounts,
  };
});
