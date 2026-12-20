'use strict';

(function () {
  const model = window.CalenderCountdown;
  const $ = id => document.getElementById(id);
  const HOURGLASS = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 4h12M6 20h12M7 4v3a5 5 0 0 0 2 4l3 1-3 2a5 5 0 0 0-2 4v2m10-16v3a5 5 0 0 1-2 4l-3 1 3 2a5 5 0 0 1 2 4v2"/></svg>';

  function node(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  function savePreference(key, value) {
    try { localStorage.setItem(key, String(value)); } catch {}
  }

  function paintCountdownMarker(element, items, date, label) {
    const matches = model.forDate(items, date);
    const titles = matches.map(item => item.title).join('、');
    element.classList.toggle('has-countdown', Boolean(matches.length));
    if (titles) element.title = `特殊日：${titles}`;
    else element.removeAttribute('title');
    element.setAttribute('aria-label', titles ? `${label}，特殊日 ${titles}` : label);
  }

  class CountdownView {
    constructor({ icon, onCreate, onEdit, onPin, onSelect, onError, onRetry }) {
      Object.assign(this, { icon, onCreate, onEdit, onPin, onSelect, onError });
      this.panel = $('countdown-panel');
      this.divider = $('countdown-divider');
      this.sidebar = $('calendar-sidebar');
      this.daySlot = $('day-countdown-slot');
      this.popover = $('countdown-popover');
      this.toolbar = $('countdown-toolbar');
      this.content = $('countdown-content');
      this.list = $('countdown-list');
      this.mode = 'normal';
      this.ratio = .38;
      this.location = 'month';
      try {
        const mode = localStorage.getItem('calender-countdown-mode');
        if (['normal', 'collapsed', 'expanded'].includes(mode)) this.mode = mode;
        const ratio = Number(localStorage.getItem('calender-countdown-split'));
        if (ratio > 0 && ratio < 1) this.ratio = ratio;
      } catch {}
      $('add-countdown').addEventListener('click', () => this.onCreate());
      $('retry-countdowns').addEventListener('click', onRetry);
      $('countdown-collapse').addEventListener('click', () => {
        if (this.location === 'popover') this.closePopover(true);
        else this.setMode(this.mode === 'collapsed' ? 'normal' : 'collapsed');
      });
      $('countdown-expand').addEventListener('click', () => this.setMode(this.mode === 'expanded' ? 'normal' : 'expanded'));
      this.toolbar.addEventListener('click', () => this.popover.hidden ? this.openPopover() : this.closePopover());
      this.list.addEventListener('click', event => this.click(event));
      $('agenda-countdowns').addEventListener('click', event => {
        const button = event.target.closest('[data-countdown-edit]');
        const item = this.data?.items.find(entry => entry.id === button?.dataset.countdownEdit);
        if (item) this.onEdit(item);
      });
      document.addEventListener('pointerdown', event => {
        if (!this.popover.hidden && !this.popover.contains(event.target) && !this.toolbar.contains(event.target) && !$('countdown-dialog').open) this.closePopover();
      });
      document.addEventListener('keydown', event => {
        if (event.key === 'Escape' && !this.popover.hidden && !$('countdown-dialog').open) this.closePopover(true);
      });
      this.setupDivider();
      const observer = new ResizeObserver(() => this.applyHeight());
      observer.observe(this.sidebar);
      observer.observe($('day-plans'));
    }

    setMode(mode) {
      this.mode = mode;
      savePreference('calender-countdown-mode', mode);
      this.syncLayout();
    }

    setLocation(location) {
      if (location === this.location) return;
      this.closePopover();
      this.location = location;
      this.daySlot.hidden = location !== 'day';
      this.toolbar.hidden = location !== 'popover';
      if (location === 'day') this.daySlot.append(this.panel, this.divider);
      else if (location === 'popover') {
        this.popover.append(this.panel);
        this.sidebar.prepend(this.divider);
      } else this.sidebar.prepend(this.panel, this.divider);
      this.syncLayout();
    }

    openPopover() {
      this.popover.hidden = false;
      this.popover.inert = false;
      this.toolbar.setAttribute('aria-expanded', 'true');
    }

    closePopover(focus = false) {
      this.popover.inert = true;
      this.popover.hidden = true;
      this.toolbar.setAttribute('aria-expanded', 'false');
      if (focus) this.toolbar.focus();
    }

    syncLayout() {
      const floating = this.location === 'popover';
      const collapsed = !floating && this.mode === 'collapsed';
      const empty = Boolean(this.data?.ready && !this.list.childElementCount);
      const error = Boolean(this.data?.error);
      this.panel.classList.toggle('is-collapsed', collapsed);
      this.panel.classList.toggle('is-empty', empty && !error);
      this.content.hidden = (collapsed && !error) || empty;
      const heading = $('countdown-collapse');
      heading.disabled = empty && !floating;
      heading.setAttribute('aria-expanded', String(!collapsed));
      heading.title = floating ? '关闭特殊日' : collapsed ? '展开特殊日' : '收起特殊日';
      const expand = $('countdown-expand');
      expand.hidden = floating || empty || !this.data?.ready;
      expand.setAttribute('aria-pressed', String(this.mode === 'expanded'));
      expand.title = this.mode === 'expanded' ? '恢复高度' : '展开全部';
      expand.setAttribute('aria-label', expand.title);
      this.divider.hidden = floating || collapsed || empty || this.location === 'none' || !this.data?.ready;
      this.divider.setAttribute('aria-controls', `countdown-panel ${this.location === 'day' ? 'day-task-content' : 'agenda-list-panel'}`);
      this.divider.setAttribute('aria-label', this.location === 'day' ? '调整特殊日与待办高度' : '调整特殊日与日程高度');
      this.applyHeight();
    }

    dimensions() {
      if (this.divider.hidden) return null;
      const bounds = (this.location === 'day' ? $('day-plans') : this.sidebar).getBoundingClientRect();
      const available = bounds.height - this.divider.offsetHeight - 5;
      if (available <= 0) return null;
      return { bounds, available, min: Math.min(.30, 110 / available), max: Math.max(.45, Math.min(.78, 1 - 105 / available)) };
    }

    applyHeight(ratio = this.drag?.ratio ?? (this.mode === 'expanded' ? .78 : this.ratio), dimensions = this.dimensions()) {
      if (!dimensions) {
        this.panel.style.removeProperty('--countdown-height');
        return null;
      }
      const value = Math.max(dimensions.min, Math.min(dimensions.max, ratio));
      this.panel.style.setProperty('--countdown-height', `${Math.round(value * dimensions.available)}px`);
      this.divider.setAttribute('aria-valuemin', Math.round(dimensions.min * 100));
      this.divider.setAttribute('aria-valuemax', Math.round(dimensions.max * 100));
      this.divider.setAttribute('aria-valuenow', Math.round(value * 100));
      return value;
    }

    saveHeight(value) {
      if (value === null) return;
      this.ratio = value;
      savePreference('calender-countdown-split', value);
      this.setMode('normal');
    }

    setupDivider() {
      const divider = this.divider;
      divider.addEventListener('pointerdown', event => {
        if (this.drag || !event.isPrimary || event.button !== 0) return;
        this.drag = { id: event.pointerId, offset: event.clientY - divider.getBoundingClientRect().top, ratio: null };
        divider.classList.add('dragging');
        divider.setPointerCapture(event.pointerId);
        divider.focus({ preventScroll: true });
        event.preventDefault();
      });
      divider.addEventListener('pointermove', event => {
        if (this.drag?.id !== event.pointerId) return;
        const dimensions = this.dimensions();
        if (dimensions) this.drag.ratio = this.applyHeight((event.clientY - dimensions.bounds.top - this.drag.offset) / dimensions.available, dimensions);
      });
      const finish = event => {
        if (this.drag?.id !== event.pointerId) return;
        const { ratio } = this.drag;
        this.drag = null;
        divider.classList.remove('dragging');
        if (divider.hasPointerCapture(event.pointerId)) divider.releasePointerCapture(event.pointerId);
        this.saveHeight(ratio);
      };
      for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) divider.addEventListener(type, finish);
      divider.addEventListener('keydown', event => {
        if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
        const dimensions = this.dimensions();
        if (!dimensions) return;
        event.preventDefault();
        const current = this.panel.getBoundingClientRect().height / dimensions.available;
        const value = event.key === 'Home' ? dimensions.min : event.key === 'End' ? dimensions.max : current + (event.key === 'ArrowUp' ? -.04 : .04);
        this.saveHeight(this.applyHeight(value, dimensions));
      });
    }

    row(record) {
      const { item, date, days, label } = record;
      const row = node('div', `countdown-row${days === 0 ? ' is-today' : ''}`);
      row.dataset.countdownId = item.id;
      row.dataset.countdownDate = date;
      if (item.color) {
        row.classList.add('has-color');
        row.style.setProperty('--countdown-color', item.color);
      }
      const entry = node('button', 'countdown-entry');
      entry.type = 'button';
      entry.dataset.action = 'select';
      entry.title = `${item.title} · ${label} · ${date}`;
      entry.setAttribute('aria-label', `${entry.title}，前往日历`);
      const info = node('span', 'countdown-entry-info');
      const lunarDate = item.dateCalendar === 'lunar' && window.CalenderLunar.getLunar(date);
      const dateLabel = lunarDate ? `农历 ${lunarDate.year}年${lunarDate.monthName}${lunarDate.dayName}` : date.replaceAll('-', '.');
      info.append(node('span', 'countdown-entry-title', item.title), node('span', 'countdown-entry-date', dateLabel));
      const value = node('span', 'countdown-value');
      if (days === 0) value.append(node('span', 'countdown-number', label));
      else {
        if (days < 0) value.append(node('span', 'countdown-unit', '已'));
        value.append(node('span', 'countdown-number', String(Math.abs(days))), node('span', 'countdown-unit', '天'));
      }
      entry.append(info, value);
      const actions = node('div', 'countdown-actions');
      for (const [action, symbol, title] of [['pin', 'star', item.pinned ? '取消置顶' : '置顶'], ['edit', 'edit', '编辑特殊日']]) {
        const button = node('button', `day-tool-button${action === 'pin' && item.pinned ? ' is-pinned' : ''}`);
        button.type = 'button';
        button.dataset.action = action;
        button.title = title;
        button.setAttribute('aria-label', `${title}：${item.title}`);
        if (action === 'pin') button.setAttribute('aria-pressed', String(item.pinned));
        button.innerHTML = this.icon(symbol);
        actions.append(button);
      }
      row.append(entry, actions);
      return row;
    }

    click(event) {
      const button = event.target.closest('[data-action]');
      const row = button?.closest('[data-countdown-id]');
      const item = this.data?.items.find(entry => entry.id === row?.dataset.countdownId);
      if (!item) return;
      if (button.dataset.action === 'select') {
        this.closePopover();
        this.onSelect(row.dataset.countdownDate);
      } else if (button.dataset.action === 'edit') this.onEdit(item);
      else if (button.dataset.action === 'pin') {
        button.disabled = true;
        this.onPin(item.id).catch(error => this.onError(error.message)).finally(() => { button.disabled = false; });
      }
    }

    render(data) {
      const previous = this.data;
      this.data = data;
      this.setLocation(data.page !== 'calendar' ? 'none' : ['week', 'year'].includes(data.view) ? 'popover' : data.view);
      $('add-countdown').disabled = !data.ready;
      $('countdown-error').hidden = !data.error;
      $('countdown-error-message').textContent = data.error || '';
      if (previous?.items !== data.items || previous?.selected !== data.selected || previous?.ready !== data.ready) {
        const records = model.ordered(data.items, data.selected);
        this.list.replaceChildren(...records.map(record => this.row(record)));
      }
      const matches = model.forDate(data.items, data.selected);
      const matchingIds = new Set(matches.map(item => item.id));
      for (const row of this.list.querySelectorAll('[data-countdown-id]')) row.classList.toggle('is-selected', matchingIds.has(row.dataset.countdownId));
      if (previous?.items !== data.items || previous?.selected !== data.selected) {
        const agenda = $('agenda-countdowns');
        agenda.replaceChildren(...matches.map(item => {
          const button = node('button', '');
          button.type = 'button';
          button.dataset.countdownEdit = item.id;
          button.title = `编辑特殊日：${item.title}`;
          button.innerHTML = HOURGLASS;
          button.append(node('span', '', item.title));
          return button;
        }));
        agenda.hidden = !matches.length;
      }
      this.syncLayout();
    }
  }

  window.CalenderCountdownView = CountdownView;
  window.paintCountdownMarker = paintCountdownMarker;
})();
