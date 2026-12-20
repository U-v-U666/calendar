(function () {
  'use strict';
  const holidays = window.CalenderHolidays;
  const DEFAULT_HOUR_HEIGHT = 40;
  const MIN_HOUR_HEIGHT = 20;
  const MAX_HOUR_HEIGHT = 100;
  const MIN_EVENT_HEIGHT = 24;
  const WEEKDAYS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
  const NO_COUNTDOWNS = [];
  const time = minutes => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
  const minutesOf = value => Number(value.slice(0, 2)) * 60 + Number(value.slice(3));

  class WeekView {
    constructor({ element, dates, icon, paintEvent, onChangeWeek, onCreate, onEdit, singleDay = false }) {
      Object.assign(this, { element, dates, icon, paintEvent, onChangeWeek, onCreate, onEdit, singleDay });
      element.innerHTML = '<div class="week-scroll"><div class="week-day-header"></div><div class="week-allday" hidden></div><div class="week-time-grid"></div></div>';
      this.scroll = element.querySelector('.week-scroll');
      this.headers = element.querySelector('.week-day-header');
      this.allDay = element.querySelector('.week-allday');
      this.grid = element.querySelector('.week-time-grid');
      this.nowLine = document.createElement('div');
      this.nowLine.className = 'week-now';
      this.nowLine.setAttribute('aria-hidden', 'true');
      if (singleDay) {
        this.headers.hidden = true;
        this.nowLabel = document.createElement('span');
        this.nowLabel.className = 'day-now-label';
        this.nowLine.append(this.nowLabel);
      }
      this.initializedScroll = false;
      this.hourHeight = DEFAULT_HOUR_HEIGHT;
      this.element.style.setProperty('--week-hour-height', `${this.hourHeight}px`);
      this.timedDays = [];
      // Chromium delivers touchpad pinch gestures as wheel events with ctrlKey set.
      this.scroll.addEventListener('wheel', event => this.zoom(event), { passive: false });
      element.addEventListener('click', event => {
        const button = event.target.closest('button');
        if (!button || button.disabled) return;
        if (button.dataset.weekEvent) { this.onEdit(button.dataset.weekEvent); return; }
        if (button.dataset.newAllDay) { this.onCreate({ date: button.dataset.newAllDay, allDay: true }); return; }
        if (button.dataset.newDate) {
          const start = Number(button.dataset.hour) * 60;
          this.onCreate({ date: button.dataset.newDate, allDay: false, startTime: time(start), endTime: time(Math.min(start + 60, 1439)) });
        }
      });
      element.addEventListener('keydown', event => {
        if (event.altKey || event.ctrlKey || event.metaKey) return;
        const button = event.target.closest('[data-new-date]');
        if (!button) return;
        const directions = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] };
        const direction = directions[event.key];
        if (!direction) return;
        event.preventDefault();
        const date = this.dates.shiftDay(button.dataset.newDate, direction[0]);
        const hour = Number(button.dataset.hour) + direction[1];
        if (!date || hour < 0 || hour > 23) return;
        if (!element.querySelector(`[data-new-date="${date}"]`)) this.onChangeWeek(date);
        element.querySelector(`[data-new-date="${date}"][data-hour="${hour}"]`)?.focus();
      });
    }

    eventButton(event, className) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = `${className}${event.important === true ? ' kind-important' : ''}`;
      button.dataset.weekEvent = event.id;
      this.paintEvent(button, event);
      const range = event.allDay ? '全天' : `${event.startTime}–${event.endTime}`;
      button.setAttribute('aria-label', `编辑日程：${event.title}，${event.date}，${range}${event.important ? '，重要' : ''}${event.location ? '，' + event.location : ''}`);
      const name = document.createElement('span');
      name.className = 'week-event-name'; name.textContent = event.title;
      button.append(name);
      return button;
    }

    detail(className, symbol, text) {
      const span = document.createElement('span');
      span.className = className;
      span.innerHTML = this.icon(symbol);
      span.append(text);
      return span;
    }

    updateTime(now = new Date()) {
      const minutes = now.getHours() * 60 + now.getMinutes();
      this.nowLine.style.top = `calc(${minutes / 60} * var(--week-hour-height))`;
      if (!this.singleDay) return;
      this.nowLabel.textContent = time(minutes);
      const isToday = this.rendered?.week === this.rendered?.today;
      for (const day of this.timedDays) for (const event of day.events) {
        if (event.allDay) continue;
        const button = day.buttons.get(event.id);
        if (!button) continue;
        button.classList.toggle('day-event-ended', isToday && minutes >= minutesOf(event.endTime));
        button.classList.toggle('day-event-active', isToday && minutes >= minutesOf(event.startTime) && minutes < minutesOf(event.endTime));
      }
    }

    revealTime(now = new Date()) {
      const hour = now.getHours() + now.getMinutes() / 60;
      this.scroll.scrollTop = Math.max(0, (hour - 3) * this.hourHeight);
    }

    paintGaps(column, events) {
      const timed = events.filter(event => !event.allDay).sort((a, b) => a.startTime.localeCompare(b.startTime));
      let end = null;
      for (const event of timed) {
        const start = minutesOf(event.startTime);
        if (end !== null && start - end >= 60) {
          const gap = document.createElement('span');
          const duration = start - end;
          const hours = Math.floor(duration / 60), minutes = duration % 60;
          gap.className = 'day-free-time';
          gap.style.top = `calc(${(start + end) / 120} * var(--week-hour-height))`;
          gap.textContent = `空闲 ${hours} 小时${minutes ? ` ${minutes} 分钟` : ''}`;
          column.append(gap);
        }
        end = Math.max(end ?? 0, minutesOf(event.endTime));
      }
    }

    zoom(event) {
      if (!event.ctrlKey) return;
      event.preventDefault();
      const motion = window.CalenderMotion;
      motion.cancelWithin(this.element);
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? this.scroll.clientHeight : 1;
      const nextHeight = Math.max(MIN_HOUR_HEIGHT, Math.min(MAX_HOUR_HEIGHT,
        this.hourHeight * Math.exp(-event.deltaY * unit / 100)));
      if (nextHeight === this.hourHeight) return;

      const gridRect = this.grid.getBoundingClientRect();
      const headerBottom = (this.allDay.hidden ? this.headers : this.allDay).getBoundingClientRect().bottom;
      const visibleTop = Math.max(gridRect.top, headerBottom);
      const visibleBottom = Math.min(gridRect.bottom, this.scroll.getBoundingClientRect().bottom);
      const anchor = Math.max(visibleTop, Math.min(event.clientY, visibleBottom));
      const hour = (anchor - gridRect.top) / this.hourHeight;
      const scrollTop = this.scroll.scrollTop + hour * (nextHeight - this.hourHeight);

      this.hourHeight = nextHeight;
      this.element.style.setProperty('--week-hour-height', `${nextHeight}px`);
      this.element.classList.toggle('dense-hours', nextHeight < 30);
      this.timedDays.forEach(day => this.layoutTimedEvents(day));
      this.scroll.scrollTop = scrollTop;
    }

    layoutTimedEvents({ column, events, buttons }) {
      this.dates.layoutWeekEvents(events, MIN_EVENT_HEIGHT * 60 / this.hourHeight).forEach(item => {
        const event = item.event;
        let button = buttons.get(event.id);
        if (!button) {
          button = this.eventButton(event, 'week-event');
          const range = this.detail('week-event-time', 'clock', event.startTime);
          const end = document.createElement('span');
          end.textContent = `–${event.endTime}`;
          range.append(end);
          const details = this.singleDay ? document.createElement('div') : button;
          if (this.singleDay) { details.className = 'day-event-details'; button.append(details); }
          details.append(range);
          if (event.location) details.append(this.detail('week-event-location', 'pin', event.location));
          buttons.set(event.id, button);
          column.append(button);
        }
        const height = (item.displayEnd - item.displayStart) * this.hourHeight / 60;
        button.classList.toggle('compact', height < 80);
        button.classList.toggle('shared', item.columns > 1);
        button.style.top = `${item.displayStart * this.hourHeight / 60}px`;
        button.style.height = `${height}px`;
        button.style.left = `calc(${item.column / item.columns * 100}% + 3px)`;
        button.style.width = `calc(${100 / item.columns}% - 6px)`;
        button.querySelector('.week-event-time').hidden = height < 44;
        if (event.location) button.querySelector('.week-event-location').hidden = height < 64;
      });
    }

    render({ date, today, events, countdowns = NO_COUNTDOWNS, ready, animateEvents = false, direction = 0 }) {
      const motion = window.CalenderMotion;
      const week = this.singleDay ? date : this.dates.startOfWeek(date);
      const previous = this.rendered;
      if (previous?.week === week && previous.today === today && previous.events === events && previous.countdowns === countdowns && previous.ready === ready) {
        this.updateTime();
        return;
      }
      this.rendered = { week, today, events, countdowns, ready };
      const before = animateEvents && previous?.week === week
        ? motion.capture(this.element, '[data-week-event]', 'weekEvent', this.scroll) : null;
      const scrollTop = this.scroll.scrollTop;
      this.nowLine.remove();
      this.timedDays = [];
      const days = this.singleDay ? [date] : this.dates.weekDays(date);
      const headingCells = [], allDayCells = [], timeColumns = [];
      const blank = document.createElement('div'); blank.className = 'week-axis-heading';
      headingCells.push(blank);
      const allDayLabel = document.createElement('div'); allDayLabel.className = 'week-allday-label'; allDayLabel.textContent = '全天';
      allDayCells.push(allDayLabel);
      const axis = document.createElement('div'); axis.className = 'week-time-axis';
      for (let hour = 0; hour <= 24; hour++) {
        const label = document.createElement('span');
        label.textContent = time(hour * 60);
        label.className = `week-hour-label${hour === 0 ? ' first' : hour === 24 ? ' last' : ''}`;
        if (hour > 0 && hour < 24) label.style.top = `calc(${hour} * var(--week-hour-height))`;
        axis.append(label);
      }
      timeColumns.push(axis);
      days.forEach((day, index) => {
        const heading = document.createElement('div');
        heading.className = 'week-day-heading';
        heading.classList.toggle('is-today', day === today);
        heading.classList.toggle('rest-day', Boolean(day) && holidays.isRestDay(day));
        if (day) {
          heading.dataset.weekDate = day;
          window.paintCountdownMarker(heading, countdowns, day, `${day} ${WEEKDAYS[index]}`);
          if (day === today) heading.setAttribute('aria-current', 'date');
          const weekday = document.createElement('span'); weekday.className = 'week-weekday'; weekday.textContent = WEEKDAYS[index];
          const number = document.createElement('span'); number.className = 'week-date'; number.textContent = Number(day.slice(8));
          heading.append(weekday, number);
        }
        headingCells.push(heading);
        const cell = document.createElement('div'); cell.className = 'week-allday-cell';
        const column = document.createElement('div'); column.className = `week-day-column${index > 4 ? ' weekend' : ''}${day === today ? ' is-today' : ''}`;
        if (!day) { allDayCells.push(cell); timeColumns.push(column); return; }
        column.dataset.weekColumn = day;
        if (day === today) {
          this.updateTime();
          column.append(this.nowLine);
        }
        const add = document.createElement('button'); add.type = 'button'; add.className = 'week-all-day-new';
        add.dataset.newAllDay = day; add.disabled = !ready;
        add.setAttribute('aria-label', `${day} 新建全天日程`); cell.append(add);
        const dailyEvents = events.get(day) || [];
        dailyEvents.filter(event => event.allDay).forEach(event => cell.append(this.eventButton(event, 'week-event-allday')));
        for (let hour = 0; hour < 24; hour++) {
          const slot = document.createElement('button'); slot.type = 'button'; slot.className = 'week-time-cell';
          slot.dataset.newDate = day; slot.dataset.hour = hour; slot.disabled = !ready;
          slot.setAttribute('aria-label', `${day} ${time(hour * 60)} 新建日程`);
          slot.style.top = `calc(${hour} * var(--week-hour-height))`;
          column.append(slot);
        }
        const timedDay = { column, events: dailyEvents, buttons: new Map() };
        this.timedDays.push(timedDay);
        this.layoutTimedEvents(timedDay);
        if (this.singleDay) this.paintGaps(column, dailyEvents);
        allDayCells.push(cell); timeColumns.push(column);
      });
      this.headers.replaceChildren(...headingCells);
      this.allDay.replaceChildren(...allDayCells);
      this.allDay.hidden = !this.singleDay && !days.some(day => (events.get(day) || []).some(event => event.allDay));
      this.grid.replaceChildren(...timeColumns);
      if (this.singleDay && date === today && previous?.week !== date) this.revealTime();
      else this.scroll.scrollTop = this.initializedScroll ? scrollTop : 7 * this.hourHeight - 12;
      this.initializedScroll = true;
      if (this.singleDay) this.updateTime();
      motion.play(this.element, before, { resize: true });
      if (direction && previous?.week !== week && !this.element.closest('[hidden]')) {
        for (const part of [this.headers, this.allDay, this.grid]) {
          if (!part.hidden) motion.enter(part, { x: direction * 14, y: 0, duration: 220 });
        }
      }
    }
  }
  window.CalenderWeekView = WeekView;
})();
