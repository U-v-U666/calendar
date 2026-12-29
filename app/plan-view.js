'use strict';

(function () {
  const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'];
  const shortDay = new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric', weekday: 'short' });

  function node(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  function validDate(date) {
    return typeof date === 'string' && date >= '1900-01-01' && date <= '9999-12-31';
  }

  class CalenderPlanView {
    constructor({ element, dates, motion, icon, renderTask, taskCategory, compareTasks, formatTaskDate, onMutate, onCreate, onEditTask, onError, onChange, onDayToday }) {
      Object.assign(this, { element, dates, motion, icon, renderTask, taskCategory, compareTasks, formatTaskDate, onMutate, onCreate, onEditTask, onError, onChange, onDayToday });
      this.view = 'week';
      try {
        const saved = localStorage.getItem('calender-plan-view');
        if (['day', 'week', 'month'].includes(saved)) this.view = saved;
      } catch {}
      this.date = null;
      this.pagePreview = null;
      this.pending = new Set();
      this.draggedTask = null;
      this.dragTarget = null;
      this.deferredPaint = false;
      this.poolExpanded = false;
      const workspace = element.parentElement;
      const inPlan = event => event.target.closest('#plan-page, #day-panel');
      workspace.addEventListener('click', event => { if (inPlan(event)) this.click(event); });
      workspace.addEventListener('dragstart', event => { if (inPlan(event)) this.dragStart(event); });
      workspace.addEventListener('dragover', event => { if (inPlan(event)) this.dragOver(event); });
      workspace.addEventListener('dragleave', event => {
        if (this.dragTarget && !this.dragTarget.contains(event.relatedTarget)) this.clearDragTarget();
      });
      workspace.addEventListener('drop', event => { if (inPlan(event)) this.drop(event); });
      workspace.addEventListener('dragend', () => this.endDrag());
    }

    get(id) { return document.getElementById(id); }

    render(data) {
      this.data = data;
      if (!this.date) this.date = data.today;
      if (this.draggedTask) { this.deferredPaint = true; return; }
      this.paint();
    }

    selectDate(date, focus = false) {
      if (!validDate(date) || !this.data) return;
      this.date = date;
      if (this.view === 'day') this.onChange();
      else this.paint();
      if (focus) this.element.querySelector(`[data-plan-select="${date}"].plan-date-button`)?.focus({ preventScroll: true });
    }

    setView(view, notify = true) {
      if (!['day', 'week', 'month'].includes(view) || view === this.view) return;
      this.view = view;
      try { localStorage.setItem('calender-plan-view', view); } catch {}
      if (notify) this.onChange(true);
    }

    navigationDate(direction) {
      if (this.view === 'month') return this.dates.shiftMonth(this.date, direction);
      if (this.view === 'day') return this.dates.shiftDay(this.date, direction);
      const week = this.dates.weekDays(this.date).filter(Boolean);
      const boundary = direction > 0 ? week.at(-1) : week[0];
      const next = this.dates.shiftDay(boundary, direction);
      return next && (this.dates.shiftDay(this.date, direction * 7) || next);
    }

    previewPage(direction) {
      this.motion.finishRegion();
      const target = this.navigationDate(direction);
      if (!target) return null;
      const region = this.get('plan-content');
      const previous = this.date;
      const preview = {};
      this.pagePreview = preview;
      const selectors = ['.plan-main', '#plan-day-list', '#plan-pool-list', '.week-scroll', '.week-allday-cell', '.day-task-content'];
      const positions = selectors.flatMap(selector => Array.from(region.querySelectorAll(selector), (element, index) =>
        ({ selector, index, top: element.scrollTop, left: element.scrollLeft })));
      return this.motion.dragPages(region, () => this.selectDate(target), () => {
        if (this.pagePreview === preview) this.pagePreview = null;
        this.selectDate(previous);
        for (const { selector, index, top, left } of positions) {
          const element = region.querySelectorAll(selector)[index];
          if (element) { element.scrollTop = top; element.scrollLeft = left; }
        }
      }, () => {
        if (this.pagePreview === preview) this.pagePreview = null;
        this.paintHeader();
      }, direction);
    }

    weekday(date) { return shortDay.format(new Date(`${date}T12:00:00`)); }

    paintHeader() {
      // Keep the current period in the header until the drag settles.
      if (this.pagePreview) return;
      const [year, month, day] = this.date.split('-').map(Number);
      let title = `${year}年${month}月${day}日`;
      if (this.view === 'month') title = `${year}年${month}月`;
      if (this.view === 'week') {
        const week = this.dates.weekDays(this.date).filter(Boolean);
        const [y1, m1, d1] = week[0].split('-').map(Number);
        const [y2, m2, d2] = week.at(-1).split('-').map(Number);
        title = `${y1}年${m1}月${d1}日–${y2 !== y1 ? `${y2}年` : ''}${m2 !== m1 || y2 !== y1 ? `${m2}月` : ''}${d2}日`;
      }
      this.get('plan-title').textContent = title;
      this.get('plan-week-number').hidden = this.view === 'month';
      this.get('plan-week-number').textContent = this.view === 'week' ? `第 ${this.dates.isoWeekNumber(this.date)} 周` :
        new Intl.DateTimeFormat('zh-CN', { weekday: 'long' }).format(new Date(`${this.date}T12:00:00`));
      this.get('plan-today-icon-date').textContent = Number(this.data.today.slice(8));
      const unit = { day: '天', week: '周', month: '月' }[this.view];
      for (const [id, direction, label] of [['plan-previous', -1, `上一${unit}`], ['plan-next', 1, `下一${unit}`]]) {
        const button = this.get(id);
        button.disabled = !this.navigationDate(direction);
        button.title = label;
        button.setAttribute('aria-label', label);
      }
      this.get('add-plan-task').disabled = !this.data.ready;
      this.element.querySelectorAll('[data-plan-view]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.planView === this.view)));
    }

    paint() {
      if (!this.data) return;
      const { ready, tasks, today, taskError } = this.data;
      const dailyMode = this.view === 'day';
      // 日视图的剩余天数以当前选中的日期为基准，其它视图仍按系统今天计算。
      const remainingBase = dailyMode ? this.date : today;
      this.paintHeader();
      this.get('plan-load-error').hidden = dailyMode || !taskError;
      this.get('plan-load-error-message').textContent = taskError || '';
      this.get('day-task-error').hidden = !dailyMode || !taskError;
      this.get('day-task-error-message').textContent = taskError || '';
      const detail = this.get('plan-day-detail');
      const pool = this.get('plan-pool');
      const parent = this.get(dailyMode ? 'day-task-content' : 'plan-sidebar');
      if (detail.parentElement !== parent) parent.append(detail, pool);
      this.get('add-day-task').hidden = !dailyMode;
      this.get('add-day-task').disabled = !ready;
      this.get('plan-pool-title').hidden = dailyMode;
      const poolToggle = this.get('toggle-plan-pool');
      const poolCount = this.get('plan-pool-count');
      poolToggle.hidden = !dailyMode;
      const countParent = dailyMode ? poolToggle : poolToggle.parentElement;
      if (poolCount.parentElement !== countParent) countParent.append(poolCount);
      this.syncPoolExpansion();

      const byDate = new Map(), unplanned = [];
      if (ready) for (const task of tasks) {
        if (!task.plannedDate) {
          if (!task.completed) unplanned.push(task);
        } else {
          if (!byDate.has(task.plannedDate)) byDate.set(task.plannedDate, []);
          byDate.get(task.plannedDate).push(task);
        }
      }
      const sort = (a, b) => Number(a.completed) - Number(b.completed) || this.compareTasks(a, b, 'due', a.completed && b.completed);
      byDate.forEach(list => list.sort(sort));
      unplanned.sort(sort);
      const daily = byDate.get(this.date) || [];
      if (!dailyMode) this.paintOverview(byDate, ready);
      detail.dataset.planDrop = this.date;
      this.get('plan-day-title').textContent = dailyMode ? '待办事项' : this.weekday(this.date);
      this.get('plan-day-count').textContent = ready ? this.countLabel(daily) : '';
      this.get('plan-pool-count').textContent = ready ? unplanned.length : '';
      this.get('plan-day-empty').hidden = !ready || daily.length > 0;
      this.get('plan-pool-empty').hidden = !ready || unplanned.length > 0;
      this.motion.updateList(this.get('plan-day-list'), daily, (task, previous) => this.taskRow(task, previous, false, remainingBase), task => JSON.stringify([task, this.taskCategory(task.categoryId), today, remainingBase]));
      this.motion.updateList(this.get('plan-pool-list'), unplanned, (task, previous) => this.taskRow(task, previous, true, remainingBase), task => JSON.stringify([task, this.taskCategory(task.categoryId), today, this.date, remainingBase]));

      this.updatePriority();
    }

    syncPoolExpansion() {
      const collapsed = this.view === 'day' && !this.poolExpanded;
      this.get('toggle-plan-pool').setAttribute('aria-expanded', String(this.poolExpanded));
      const content = this.get('plan-pool-content');
      content.classList.toggle('collapsed', collapsed);
      content.inert = collapsed;
    }

    updatePriority(now = new Date()) {
      if (!this.data) return;
      const { today, events, eventsReady } = this.data;
      const time = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
      const free = this.view === 'day' && this.date === today && eventsReady && !events.some(event =>
        event.date === this.date && !event.allDay && event.startTime <= time && time < event.endTime);
      const list = this.get('plan-day-list');
      const priority = free ? list.querySelector('.plan-task-row:not(.completed)') : null;
      for (const row of list.querySelectorAll('.plan-task-row')) row.classList.toggle('recommended', row === priority);
    }

    countLabel(tasks) { return `${tasks.filter(task => task.completed).length}/${tasks.length} 项`; }

    paintOverview(byDate, ready) {
      const weekly = this.view === 'week';
      const [year, month] = this.date.split('-').map(Number);
      let cells;
      if (weekly) cells = this.dates.weekDays(this.date).map(date => ({ date, disabled: !date, inMonth: true, day: date ? Number(date.slice(8)) : '' }));
      else {
        const monthCells = this.dates.monthGrid(year, month);
        const last = monthCells.findLastIndex(cell => cell.inMonth);
        cells = monthCells.slice(0, Math.ceil((last + 1) / 7) * 7);
      }
      const periodTasks = cells.filter(cell => !cell.disabled && cell.inMonth).flatMap(cell => byDate.get(cell.date) || []);
      this.get('plan-period-count').textContent = ready ? `${this.countLabel(periodTasks)}已完成` : '';
      const signature = JSON.stringify([this.view, this.date, this.data.today, ready, cells.map(cell => [cell.date, (byDate.get(cell.date) || []).map(task => [task, this.taskCategory(task.categoryId)])])]);
      if (signature === this.overviewSignature) return;
      this.overviewSignature = signature;
      const grid = node('div', weekly ? 'plan-week-grid' : 'plan-month-grid');
      grid.setAttribute('aria-label', weekly ? '周计划' : '月计划');
      cells.forEach((cell, index) => {
        const tasks = byDate.get(cell.date) || [];
        grid.append(weekly ? this.weekDay(cell, tasks, index) : this.monthDay(cell, tasks));
      });
      if (weekly) this.get('plan-grid').replaceChildren(grid);
      else {
        const headings = node('div', 'plan-month-weekdays');
        headings.setAttribute('aria-hidden', 'true');
        headings.append(...WEEKDAYS.map(day => node('span', '', day)));
        this.get('plan-grid').replaceChildren(headings, grid);
      }
    }

    prepareDateButton(button, cell, tasks) {
      button.type = 'button';
      button.disabled = cell.disabled;
      if (cell.disabled) return;
      button.dataset.planSelect = cell.date;
      button.setAttribute('aria-pressed', String(cell.date === this.date));
      button.setAttribute('aria-label', `${this.weekday(cell.date)}，${tasks.length} 项计划，${tasks.filter(task => task.completed).length} 项已完成`);
    }

    decorateDay(element, cell) {
      if (cell.disabled) return;
      element.dataset.planDrop = cell.date;
      element.classList.toggle('selected', cell.date === this.date);
      element.classList.toggle('is-today', cell.date === this.data.today);
    }

    weekDay(cell, tasks, index) {
      const day = node('section', 'plan-week-day');
      this.decorateDay(day, cell);
      const heading = node('button', 'plan-week-heading plan-date-button');
      this.prepareDateButton(heading, cell, tasks);
      heading.append(node('span', 'week-weekday', `周${WEEKDAYS[index]}`), node('span', 'week-date', cell.day), node('span', 'plan-date-count', tasks.length ? `${tasks.filter(task => task.completed).length}/${tasks.length}` : ''));
      const list = node('div', 'plan-week-tasks');
      for (const task of tasks) list.append(this.preview(task, cell.date, true));
      day.append(heading, list);
      return day;
    }

    monthDay(cell, tasks) {
      const day = node('button', 'plan-month-day plan-date-button');
      this.prepareDateButton(day, cell, tasks);
      this.decorateDay(day, cell);
      day.classList.toggle('outside', !cell.inMonth);
      const heading = node('span', 'plan-month-heading');
      heading.append(node('span', 'plan-month-number', cell.day), node('span', 'plan-date-count', tasks.length ? `${tasks.filter(task => task.completed).length}/${tasks.length}` : ''));
      day.append(heading, ...tasks.slice(0, 2).map(task => this.preview(task, cell.date, false)));
      if (tasks.length > 2) day.append(node('span', 'plan-month-more', `+${tasks.length - 2}`));
      return day;
    }

    preview(task, date, weekly) {
      const item = node(weekly ? 'button' : 'span', `${weekly ? 'plan-week-task' : 'plan-month-task'} plan-preview`);
      if (weekly) { item.type = 'button'; item.dataset.planSelect = date; }
      item.draggable = true;
      item.dataset.planTask = task.id;
      item.title = task.title;
      item.classList.toggle('completed', task.completed);
      item.setAttribute('aria-label', `${task.title}${task.completed ? '，已完成' : ''}`);
      item.style.setProperty('--stripe', this.taskCategory(task.categoryId)?.color || '#929da7');
      item.append(node('span', 'plan-marker'), node('span', 'plan-preview-name', task.title));
      return item;
    }

    taskRow(task, previous, pool, baseDate) {
      const row = this.renderTask(task, previous, baseDate);
      if (!previous) {
        row.classList.replace('task-row', 'plan-task-row');
        row.draggable = true;
        row.dataset.planTask = task.id;
        const action = node('button', 'task-edit plan-task-action');
        action.type = 'button';
        action.dataset.action = pool ? 'assign' : 'unplan';
        action.innerHTML = this.icon(pool ? 'plus' : 'unschedule');
        const actions = row.querySelector('.task-actions');
        actions.insertBefore(action, actions.querySelector('.star-button'));
      }
      const action = row.querySelector('.plan-task-action');
      action.title = pool ? `安排至${this.formatTaskDate(this.date)}` : '移至待安排';
      action.setAttribute('aria-label', `${action.title}：${task.title}`);
      const date = row.querySelector('.task-meta');
      date.textContent = task.dueDate ? `截止 ${this.formatTaskDate(task.dueDate)}` : '';
      row.querySelector('.task-remaining').hidden = !task.dueDate || task.completed;
      if (!pool) row.querySelector('.task-edit').title = '编辑任务 / 改期';
      return row;
    }

    click(event) {
      const button = event.target.closest('button');
      if (button?.disabled || button?.getAttribute('aria-disabled') === 'true') return;
      if (button?.id === 'plan-previous' || button?.id === 'plan-next') {
        this.selectDate(this.navigationDate(button.id === 'plan-previous' ? -1 : 1));
      } else if (button?.id === 'plan-today') {
        this.selectDate(this.data.today);
        if (this.view === 'day') this.onDayToday();
      } else if (button?.id === 'add-plan-task' || button?.id === 'add-day-task') this.onCreate(this.date);
      else if (button?.id === 'toggle-plan-pool') {
        this.poolExpanded = !this.poolExpanded;
        this.syncPoolExpansion();
      }
      else if (button?.dataset.planView) this.setView(button.dataset.planView);
      else if (button?.dataset.action) {
        const row = button.closest('[data-plan-task]');
        const task = this.data.tasks.find(item => item.id === row?.dataset.planTask);
        if (!task) return;
        const action = button.dataset.action;
        if (action === 'edit') this.onEditTask(task, Boolean(task.plannedDate));
        else if (action === 'assign' || action === 'unplan') this.schedule(task.id, action === 'assign' ? this.date : '', button);
        else if (action === 'toggle') {
          const inPool = Boolean(row.closest('#plan-pool-list'));
          const command = { type: action, id: task.id };
          // Completing a pool task lands it on the selected date as a completed plan item, same as schedule-then-toggle.
          if (inPool && !task.completed) command.plannedDate = this.date;
          this.changeTask(task.id, command, button);
        }
        else if (action === 'star') this.changeTask(task.id, { type: action, id: task.id }, button);
      } else {
        const date = event.target.closest('[data-plan-select]')?.dataset.planSelect;
        const day = date || event.target.closest('.plan-week-day')?.dataset.planDrop;
        if (day) this.selectDate(day, Boolean(event.detail === 0));
      }
    }

    async changeTask(id, command, button) {
      if (!this.data.ready || this.pending.has(id)) return false;
      this.pending.add(id);
      button?.setAttribute('aria-disabled', 'true');
      try { await this.onMutate(command); return true; }
      catch (error) { this.onError(error.message); return false; }
      finally { this.pending.delete(id); button?.removeAttribute('aria-disabled'); }
    }

    async schedule(id, date, button) {
      const task = this.data.tasks.find(item => item.id === id);
      if (!task || (date && !validDate(date))) return;
      if (task.plannedDate === date) { if (date) this.selectDate(date); return; }
      if (await this.changeTask(id, { type: 'schedule', id, plannedDate: date }, button) && date) this.selectDate(date);
    }

    dragStart(event) {
      const item = event.target.closest('[data-plan-task]');
      if (!item || !this.data.ready || this.pending.has(item.dataset.planTask)) return;
      this.draggedTask = item.dataset.planTask;
      event.dataTransfer.setData('text/plain', this.draggedTask);
      event.dataTransfer.effectAllowed = 'move';
    }

    dragOver(event) {
      const target = event.target.closest('[data-plan-drop]');
      if (!this.draggedTask || !target) { this.clearDragTarget(); return; }
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      if (target !== this.dragTarget) {
        this.clearDragTarget();
        this.dragTarget = target;
        target.classList.add('plan-drop-target');
      }
    }

    drop(event) {
      const target = event.target.closest('[data-plan-drop]');
      if (!this.draggedTask || !target) return;
      event.preventDefault();
      const id = this.draggedTask, date = target.dataset.planDrop;
      this.endDrag();
      this.schedule(id, date);
    }

    clearDragTarget() {
      this.dragTarget?.classList.remove('plan-drop-target');
      this.dragTarget = null;
    }

    endDrag() {
      this.draggedTask = null;
      this.clearDragTarget();
      if (this.deferredPaint) { this.deferredPaint = false; this.paint(); }
    }
  }

  window.CalenderPlanView = CalenderPlanView;
})();
