(function () {
  'use strict';
  const holidays = window.CalenderHolidays;
  const WEEKDAYS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
  const WEEKDAY_SHORT = ['一', '二', '三', '四', '五', '六', '日'];

  function durationLabel(minutes) {
    if (!minutes) return '0 分钟';
    const hours = Math.floor(minutes / 60), rest = minutes % 60;
    if (!hours) return `${rest} 分钟`;
    return rest ? `${hours} 小时 ${rest} 分钟` : `${hours} 小时`;
  }

  function percentLabel(minutes, ratio) {
    if (!minutes) return '0%';
    const percent = ratio * 100;
    return percent < 1 ? `${percent.toFixed(1)}%` : `${Math.round(percent)}%`;
  }

  const DOUBLE_CLICK_MS = 450;
  const GESTURE_IDLE_MS = 140;
  const REVERSE_DISTANCE = 16;
  const YEAR_ROLL_MS = 220;
  const FIRST_YEAR = 1900;
  const LAST_YEAR = 9999;
  const validYear = year => year >= FIRST_YEAR && year <= LAST_YEAR;
  const position = offset => `translate3d(0, ${offset * 100}%, 0)`;

  function parseColor(value) {
    const match = /^#([0-9a-f]{6})$/i.exec(value.trim());
    return match ? [0, 2, 4].map(index => parseInt(match[1].slice(index, index + 2), 16)) : null;
  }

  function themeCoverage() {
    const style = getComputedStyle(document.documentElement);
    const raw = name => style.getPropertyValue(name).trim().toLowerCase();
    const key = [raw('--surface'), raw('--heat'), raw('--text'), raw('--year-inverse')].join('|');
    return {
      key,
      palette: {
        from: parseColor(raw('--surface')) || undefined,
        to: parseColor(raw('--heat')) || undefined,
        text: parseColor(raw('--text')) || undefined,
        inverse: parseColor(raw('--year-inverse')) || undefined,
      },
    };
  }

  class YearView {
    constructor({ element, dates, onSelect, onOpenDay, onChangeYear }) {
      Object.assign(this, { element, dates, onSelect, onOpenDay, onChangeYear });
      this.initialElement = element;
      this.track = element.parentElement;
      this.stage = this.track.parentElement;
      this.pages = new Map();
      this.lastClick = { date: '', at: 0 };
      this.gesture = null;
      this.wheelTimer = null;
      this.wheelCommit = false;
      this.offset = 0;
      this.previewDirection = 0;
      this.turnDirection = 0;
      this.animation = null;
      this.outgoing = null;
      this.stage.addEventListener('wheel', event => this.onWheel(event), { passive: false });
      this.stage.addEventListener('click', event => {
        const day = event.target.closest('[data-year-date]');
        if (!day || day.disabled || !this.element.contains(day)) return;
        // A click also settles any uncommitted wheel preview.
        if (this.offset && !this.turnDirection) { this.consumeWheel(); this.clearRoll(); }
        const date = day.dataset.yearDate, now = performance.now();
        if (date === this.lastClick.date && now - this.lastClick.at <= DOUBLE_CLICK_MS) {
          this.lastClick = { date: '', at: 0 };
          this.onOpenDay(date);
          return;
        }
        this.lastClick = { date, at: now };
        this.onSelect(date);
      });
      this.stage.addEventListener('keydown', event => {
        if (event.altKey || event.ctrlKey || event.metaKey) return;
        const day = event.target.closest('[data-year-date]');
        if (!day || !this.element.contains(day)) return;
        const offsets = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
        const offset = offsets[event.key];
        if (!offset) return;
        const target = this.dates.shiftDay(day.dataset.yearDate, offset);
        const button = target && this.element.querySelector(`[data-year-date="${target}"]`);
        if (!button) return;
        event.preventDefault();
        button.focus();
      });
    }

    onWheel(event) {
      if (!this.rendered || this.stage.closest('[hidden]') || event.ctrlKey || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
      const height = this.stage.clientHeight;
      if (!height) return;
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? height : 1;
      const delta = event.deltaY * unit;
      if (!delta) return;
      const now = performance.now();
      const direction = Math.sign(delta);
      const magnitude = Math.abs(delta);
      // Line/page input and the common Windows wheel increments are discrete.
      // Any finer input in the same burst makes it a continuous gesture.
      const ticks = Math.abs(event.wheelDeltaY || 0);
      const discrete = event.deltaMode !== 0 || (ticks >= 120 && ticks % 120 === 0) ||
        (magnitude >= 100 && (magnitude % 100 === 0 || magnitude % 120 === 0));
      if (this.gesture && now - this.gesture.lastAt >= GESTURE_IDLE_MS) this.endGesture();
      if (!this.gesture) this.gesture = { lastAt: now, discrete, native: false, committed: false, reverse: 0 };
      const gesture = this.gesture;
      gesture.lastAt = now;
      gesture.discrete &&= discrete;
      clearTimeout(this.wheelTimer);
      this.wheelTimer = setTimeout(() => this.endGesture(), GESTURE_IDLE_MS);

      if (this.outgoing) this.clearRoll();
      if (this.turnDirection && this.animation) {
        event.preventDefault();
        gesture.committed = true;
        gesture.reverse = direction === -this.turnDirection ? gesture.reverse + magnitude : 0;
        if (gesture.reverse >= REVERSE_DISTANCE || (discrete && gesture.reverse > 0)) {
          this.commitWheel(direction);
        }
        return;
      }

      // Inertia from a completed touchpad swipe belongs to that same page.
      // A fresh discrete notch may turn again once the previous page has settled.
      if (gesture.committed) {
        if (!gesture.discrete || this.animation) { event.preventDefault(); return; }
        gesture.committed = false;
      }

      if (!this.offset && !this.animation) {
        const { scrollTop, scrollHeight, clientHeight } = this.element;
        const canScroll = direction > 0 ? scrollTop + clientHeight < scrollHeight - 1 : scrollTop > 1;
        if (canScroll) { gesture.native = true; return; }
        // Reaching the edge within a scroll gesture must not turn the year.
        if (gesture.native) { event.preventDefault(); return; }
      }

      event.preventDefault();
      if (this.animation) this.stopRoll();
      const threshold = Math.max(48, Math.min(80, height * .11));
      const limit = threshold / height;
      let offset = Math.max(-limit, Math.min(limit, this.offset - delta / height));
      const targetDirection = -Math.sign(offset);
      if (targetDirection && !validYear(this.rendered.year + targetDirection)) offset = 0;
      if (offset && targetDirection !== this.previewDirection) {
        this.previewDirection = targetDirection;
        const page = this.pages.get(this.rendered.year + targetDirection)?.element;
        if (page) page.scrollTop = targetDirection > 0 ? 0 : page.scrollHeight - page.clientHeight;
      }
      this.setOffset(offset);
      if (offset && (gesture.discrete || Math.abs(offset) >= limit - .0001)) this.commitWheel(targetDirection);
    }

    commitWheel(direction) {
      if (!validYear(this.rendered.year + direction)) return;
      if (this.gesture) {
        this.gesture.committed = true;
        this.gesture.reverse = 0;
      }
      this.wheelCommit = true;
      try { this.onChangeYear(direction); } finally { this.wheelCommit = false; }
    }

    endGesture() {
      this.resetWheel();
      if (!this.animation && this.offset) this.settle(false);
    }

    resetWheel() {
      clearTimeout(this.wheelTimer);
      this.wheelTimer = null;
      this.gesture = null;
      this.previewDirection = 0;
    }

    consumeWheel() {
      if (!this.gesture || performance.now() - this.gesture.lastAt >= GESTURE_IDLE_MS) { this.resetWheel(); return; }
      Object.assign(this.gesture, { committed: true, discrete: false, reverse: 0 });
      this.previewDirection = 0;
    }

    setOffset(offset) {
      this.offset = offset;
      this.track.style.transform = position(window.CalenderMotion.enabled() ? offset : 0);
    }

    stopRoll() {
      if (!this.animation) return this.offset;
      const height = this.stage.clientHeight;
      const transform = getComputedStyle(this.track).transform;
      const offset = height && transform !== 'none' ? new DOMMatrixReadOnly(transform).m42 / height : 0;
      const animation = this.animation;
      this.animation = null;
      animation.cancel();
      this.setOffset(offset);
      return offset;
    }

    clearRoll() {
      if (!this.animation && !this.offset && !this.outgoing) return;
      this.stopRoll();
      this.finishRoll();
    }

    finishRoll() {
      this.animation = null;
      this.turnDirection = 0;
      this.previewDirection = 0;
      this.outgoing = null;
      this.setOffset(0);
      if (this.rendered) this.syncPages();
    }

    settle(turning) {
      const from = this.stopRoll();
      const motion = window.CalenderMotion;
      if (!motion.enabled() || Math.abs(from) < .001 || this.stage.closest('[hidden]')) { this.finishRoll(); return; }
      const duration = turning ? Math.max(140, Math.min(240, YEAR_ROLL_MS * Math.abs(from))) : 150;
      this.track.style.transform = position(0);
      const animation = motion.animate(this.track, [{ transform: position(from) }, { transform: position(0) }],
        { duration, easing: 'cubic-bezier(.2,.7,.25,1)' }, 'yearRoll');
      if (!animation) { this.finishRoll(); return; }
      this.animation = animation;
      const done = () => { if (this.animation === animation) this.finishRoll(); };
      animation.finished.then(done, done);
    }

    render({ year, today, selected, events, countdowns, ready, direction = 0 }) {
      const yearText = String(year).padStart(4, '0');
      const selectedKey = selected && selected.startsWith(`${yearText}-`) ? selected
        : today.startsWith(`${yearText}-`) ? today : `${yearText}-01-01`;
      const previous = this.rendered;
      this.rendered = { year, today, events, countdowns, ready, selectedKey };
      if (!previous || previous.year === year) {
        this.syncPages();
        if (previous && previous.selectedKey !== selectedKey) window.CalenderMotion.animate(this.element.querySelector('.year-day.is-selected'), [{ scale: '.95' }, { scale: '1' }], { duration: 160 }, 'select');
        return;
      }

      if (!this.wheelCommit) this.consumeWheel();
      this.lastClick = { date: '', at: 0 };
      const wasMoving = Boolean(this.animation);
      const offset = this.stopRoll();
      const difference = year - previous.year;
      const step = Math.sign(difference);
      const returning = wasMoving && step === -Math.sign(offset);
      const canAnimate = direction && window.CalenderMotion.enabled() && !this.stage.closest('[hidden]');
      if (canAnimate) {
        // Rearrange the real pages around the new current year and compensate
        // the track offset in the same frame. Reversals keep the visible pixels.
        if (Math.abs(difference) === 1 && !this.outgoing && Math.abs(offset + difference) <= 2) {
          this.setOffset(offset + difference);
        } else {
          this.outgoing = { year: previous.year, slot: -step };
          this.setOffset(step);
        }
        this.turnDirection = step;
        this.syncPages();
        if (!this.wheelCommit && !returning) this.element.scrollTop = 0;
        this.settle(true);
      } else {
        this.finishRoll();
        if (!this.wheelCommit) this.element.scrollTop = 0;
      }
    }

    syncPages() {
      const { year, selectedKey } = this.rendered;
      const slots = new Map();
      const first = this.offset > 1 ? -2 : -1;
      const last = this.offset < -1 ? 2 : 1;
      for (let slot = first; slot <= last; slot++) {
        if (validYear(year + slot)) slots.set(year + slot, slot);
      }
      if (this.outgoing) {
        slots.delete(year + this.outgoing.slot);
        slots.set(this.outgoing.year, this.outgoing.slot);
      }
      for (const [key, page] of this.pages) {
        if (!slots.has(key)) {
          page.element.remove();
          if (!this.turnDirection || Math.abs(key - year) > 2) this.pages.delete(key);
        }
      }
      if (this.element !== this.pages.get(year)?.element) this.element.removeAttribute('id');
      for (const [key, slot] of slots) {
        let page = this.pages.get(key);
        if (!page) {
          // The page beyond the destination is prepared when the animation
          // settles, so wheel input never builds an extra offscreen calendar.
          if (this.turnDirection && slot !== 0 && Math.sign(slot) !== -Math.sign(this.offset)) continue;
          page = this.createPage(key);
          this.pages.set(key, page);
        }
        const active = slot === 0;
        page.element.style.setProperty('--year-position', `${slot * 100}%`);
        page.element.inert = !active;
        if (active) {
          page.element.id = 'year-view';
          page.element.removeAttribute('aria-hidden');
          this.element = page.element;
        } else page.element.setAttribute('aria-hidden', 'true');
        this.updatePage(page, active ? selectedKey : null);
        if (page.element.parentElement !== this.track) this.track.append(page.element);
      }
    }

    createPage(year) {
      const element = this.initialElement || document.createElement('div');
      this.initialElement = null;
      element.className = 'year-view';
      element.dataset.yearPage = String(year);
      const months = document.createElement('div');
      months.className = 'year-months';

      for (const month of this.dates.yearMonths(year)) {
        const section = document.createElement('section');
        section.className = 'year-month';
        section.dataset.yearMonth = month.key;
        const heading = document.createElement('h2');
        heading.id = `year-month-${month.key}`;
        heading.textContent = `${month.month}月`;
        section.setAttribute('aria-labelledby', heading.id);

        const weekdays = document.createElement('div');
        weekdays.className = 'year-weekdays';
        weekdays.setAttribute('aria-hidden', 'true');
        for (const label of WEEKDAY_SHORT) {
          const span = document.createElement('span');
          span.textContent = label;
          weekdays.append(span);
        }

        const grid = document.createElement('div');
        grid.className = 'year-days';
      month.cells.forEach(cell => {
          if (!cell) {
            const blank = document.createElement('span');
            blank.className = 'year-day-blank';
            blank.setAttribute('aria-hidden', 'true');
            grid.append(blank);
            return;
          }
          const button = document.createElement('button');
          button.type = 'button';
          button.className = 'year-day';
          button.dataset.yearDate = cell.date;
          button.textContent = String(cell.day);
          grid.append(button);
        });

        section.append(heading, weekdays, grid);
        months.append(section);
      }
      element.replaceChildren(months);
      return { element };
    }

    updatePage(page, selected) {
      const { today, events, countdowns, ready } = this.rendered;
      const coverage = themeCoverage();
      if (page.today !== today || page.events !== events || page.countdowns !== countdowns || page.ready !== ready || page.heat !== coverage.key) {
        const currentMonth = today.slice(0, 7);
        for (const section of page.element.querySelectorAll('.year-month')) {
          section.classList.toggle('is-current', section.dataset.yearMonth === currentMonth);
          Array.from(section.querySelector('.year-days').children).forEach((button, index) => {
            if (button.dataset.yearDate) this.paintDay(button, index, today, selected, events, countdowns, ready, coverage.palette);
          });
        }
      } else if (page.selected !== selected) {
        const old = page.element.querySelector('.year-day.is-selected');
        const next = selected && page.element.querySelector(`[data-year-date="${selected}"]`);
        if (old) this.paintSelection(old, false);
        if (next) this.paintSelection(next, true);
      }
      Object.assign(page, { today, events, countdowns, ready, selected, heat: coverage.key });
    }

    refreshTheme() {
      if (!this.rendered) return;
      for (const [year, page] of this.pages) {
        this.updatePage(page, year === this.rendered.year ? this.rendered.selectedKey : null);
      }
    }

    revealToday() {
      this.consumeWheel();
      if (this.offset && !this.turnDirection) this.clearRoll();
      const day = this.element.querySelector('.year-day.is-today');
      if (!day) return;
      const view = this.element.getBoundingClientRect(), rect = day.getBoundingClientRect();
      let top = this.element.scrollTop;
      if (rect.top < view.top) top += rect.top - view.top;
      else if (rect.bottom > view.bottom) top += rect.bottom - view.bottom;
      this.element.scrollTo({ top, behavior: window.CalenderMotion.enabled() && !this.animation ? 'smooth' : 'instant' });
      window.CalenderMotion.pulse(day);
    }

    paintSelection(button, selected) {
      button.classList.toggle('is-selected', selected);
      button.setAttribute('aria-pressed', String(selected));
    }

    paintDay(button, index, today, selected, events, countdowns, ready, palette) {
      const date = button.dataset.yearDate;
      const { minutes, ratio } = this.dates.dayCoverage(events.get(date) || []);
      const shade = this.dates.coverageShade(ratio, palette);
      button.dataset.minutes = String(minutes);
      button.dataset.ratio = String(ratio);
      button.style.setProperty('--ratio', String(ratio));
      button.classList.toggle('is-inverse', shade.inverse);
      button.classList.toggle('has-coverage', minutes > 0);
      button.classList.toggle('is-today', date === today);
      button.classList.toggle('rest-day', holidays.isRestDay(date));
      if (minutes > 0) button.style.setProperty('--heat-mix', `${shade.mix}%`);
      else button.style.removeProperty('--heat-mix');
      button.style.backgroundColor = minutes > 0 ? shade.hex : '';
      button.disabled = !ready;
      this.paintSelection(button, date === selected);
      if (date === today) button.setAttribute('aria-current', 'date');
      else button.removeAttribute('aria-current');
      const weekday = WEEKDAYS[index % 7];
      window.paintCountdownMarker(button, countdowns, date, minutes
        ? `${date} ${weekday} · 当天日程时长 ${durationLabel(minutes)}，占 16 小时的 ${percentLabel(minutes, ratio)}`
        : `${date} ${weekday} · 当天无日程`);
    }
  }
  window.CalenderYearView = YearView;
})();
