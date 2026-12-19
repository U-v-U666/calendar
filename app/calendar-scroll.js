(function () {
  'use strict';

  const BUFFER_WEEKS = 18;
  const EDGE_WEEKS = 8;
  const FIRST_WEEK = '1900-01-01';
  const LAST_WEEK = '9999-12-27';

  // The browser handles wheel and precision touchpad input. Extra weeks are
  // loaded before an edge is reached, and distant rows are removed after idle.
  class CalendarScroller {
    constructor({ viewport, grid, dates, createDay, paintDay, onMonthChange }) {
      Object.assign(this, { viewport, grid, dates, createDay, paintDay, onMonthChange });
      this.rowHeight = 0;
      this.month = '';
      this.frame = 0;
      this.revealFrame = 0;
      this.idleTimer = null;
      for (const type of ['wheel', 'pointerdown', 'touchstart']) {
        viewport.addEventListener(type, () => {
          if (this.revealFrame) { this.cancelReveal(); this.handleScroll(); }
        }, { passive: true });
      }
      viewport.addEventListener('scroll', () => {
        if (!this.frame) this.frame = requestAnimationFrame(() => {
          this.frame = 0;
          this.handleScroll();
        });
        clearTimeout(this.idleTimer);
        this.idleTimer = setTimeout(() => this.trim(), 200);
      }, { passive: true });
      this.resizeObserver = new ResizeObserver(() => this.resize());
      this.resizeObserver.observe(viewport);
    }

    createWeek(week) {
      const row = document.createElement('div');
      row.className = 'calendar-week';
      row.dataset.week = week;
      row.setAttribute('role', 'row');
      for (let day = 0; day < 7; day++) {
        const cell = document.createElement('div');
        cell.className = 'calendar-cell';
        cell.setAttribute('role', 'gridcell');
        const date = this.dates.shiftDay(week, day);
        if (date) cell.append(this.createDay(date));
        else cell.setAttribute('aria-disabled', 'true');
        row.append(cell);
      }
      return row;
    }

    measureRowHeight() {
      const row = this.grid.firstElementChild;
      // Scroll offsets use layout pixels, even while the viewport is scaled.
      return row ? Number.parseFloat(getComputedStyle(row).height) || 0 : 0;
    }

    rebuild(week) {
      const first = this.dates.shiftDay(week, -BUFFER_WEEKS * 7) || FIRST_WEEK;
      const rows = [];
      let next = first;
      for (let index = 0; index < BUFFER_WEEKS * 2 + 6 && next; index++) {
        rows.push(this.createWeek(next));
        next = this.dates.shiftDay(next, 7);
      }
      this.grid.replaceChildren(...rows);
      this.rowHeight = this.measureRowHeight();
    }

    cancelReveal() {
      if (this.revealFrame) cancelAnimationFrame(this.revealFrame);
      this.revealFrame = 0;
    }

    reveal(date, align = 'nearest', { animate = false, done } = {}) {
      this.cancelReveal();
      if (align === 'month') this.month = '';
      const target = align === 'month' ? `${date.slice(0, 7)}-01` : date;
      const week = this.dates.startOfWeek(target);
      const rebuilt = !this.grid.children.length || !this.grid.querySelector(`[data-week="${week}"]`);
      if (rebuilt) this.rebuild(week);
      this.resize(false);
      const rows = Array.from(this.grid.children);
      const index = rows.findIndex(row => row.dataset.week === week);
      const top = index * this.rowHeight;
      let destination = this.viewport.scrollTop;
      if (align === 'month' || top < this.viewport.scrollTop) destination = top;
      else if (top + this.rowHeight > this.viewport.scrollTop + this.viewport.clientHeight) {
        destination = top + this.rowHeight - this.viewport.clientHeight;
      }
      destination = Math.max(0, Math.min(destination, this.viewport.scrollHeight - this.viewport.clientHeight));
      const start = this.viewport.scrollTop, distance = destination - start;
      const smooth = animate && window.CalenderMotion.enabled() && this.viewport.clientHeight > 0;
      if (!smooth || rebuilt || Math.abs(distance) > this.viewport.clientHeight * 2 || Math.abs(distance) < 1) {
        this.viewport.scrollTop = destination;
        this.handleScroll();
        if (smooth && (rebuilt || Math.abs(distance) > this.viewport.clientHeight * 2)) window.CalenderMotion.enter(this.viewport, { y: 0 });
        done?.();
        return;
      }
      // Suspend buffer maintenance during a short programmatic reveal. Wheel
      // input can immediately take over, and buffer offsets stay stable.
      const started = performance.now();
      const duration = 240;
      this.month = '';
      const step = now => {
        const progress = window.CalenderMotion.enabled() ? Math.min(1, (now - started) / duration) : 1;
        this.viewport.scrollTop = start + distance * (1 - (1 - progress) ** 3);
        if (progress < 1) this.revealFrame = requestAnimationFrame(step);
        else {
          this.revealFrame = 0;
          this.handleScroll();
          done?.();
        }
      };
      this.revealFrame = requestAnimationFrame(step);
    }

    resize(update = true) {
      const height = this.measureRowHeight();
      if (!height || !this.viewport.clientHeight || this.viewport.closest('[hidden]')) return;
      if (this.rowHeight && Math.abs(height - this.rowHeight) > 0.1) {
        this.cancelReveal();
        const position = this.viewport.scrollTop / this.rowHeight;
        this.rowHeight = height;
        this.viewport.scrollTop = position * height;
      } else this.rowHeight = height;
      if (update) this.handleScroll();
    }

    handleScroll() {
      if (this.revealFrame || this.viewport.closest('[hidden]') || !this.viewport.clientHeight || !this.rowHeight || !this.grid.children.length) return;
      let changed = false;
      if (this.viewport.scrollTop < this.rowHeight * EDGE_WEEKS) {
        let week = this.grid.firstElementChild.dataset.week;
        const before = [];
        for (let index = 0; index < BUFFER_WEEKS; index++) {
          week = this.dates.shiftDay(week, -7);
          if (!week) break;
          before.unshift(this.createWeek(week));
        }
        if (before.length) {
          const top = this.viewport.scrollTop;
          this.grid.prepend(...before);
          this.viewport.scrollTop = top + before.length * this.rowHeight;
          changed = true;
        }
      }
      if (this.viewport.scrollTop + this.viewport.clientHeight > this.viewport.scrollHeight - this.rowHeight * EDGE_WEEKS) {
        let week = this.grid.lastElementChild.dataset.week;
        const after = [];
        for (let index = 0; index < BUFFER_WEEKS; index++) {
          week = this.dates.shiftDay(week, 7);
          if (!week || week > LAST_WEEK) break;
          after.push(this.createWeek(week));
        }
        if (after.length) { this.grid.append(...after); changed = true; }
      }
      this.updateMonth();
      if (changed) this.refresh();
    }

    updateMonth() {
      const index = Math.min(this.grid.children.length - 1,
        Math.floor((this.viewport.scrollTop + this.viewport.clientHeight / 2) / this.rowHeight));
      const week = this.grid.children[index]?.dataset.week;
      if (!week) return;
      const month = (this.dates.shiftDay(week, 3) || week).slice(0, 7);
      if (month !== this.month) {
        this.month = month;
        this.onMonthChange(month);
        this.refresh();
      }
    }

    refresh() {
      this.grid.querySelectorAll('[data-date]').forEach(button => this.paintDay(button));
    }

    trim() {
      if (this.revealFrame || this.viewport.closest('[hidden]') || !this.rowHeight || !this.viewport.clientHeight) return;
      const rows = Array.from(this.grid.children);
      const top = this.viewport.scrollTop;
      const first = Math.max(0, Math.floor(top / this.rowHeight) - BUFFER_WEEKS);
      const last = Math.min(rows.length, Math.ceil((top + this.viewport.clientHeight) / this.rowHeight) + BUFFER_WEEKS);
      if (first === 0 && last === rows.length) return;
      rows.slice(last).forEach(row => row.remove());
      rows.slice(0, first).forEach(row => row.remove());
      this.viewport.scrollTop = top - first * this.rowHeight;
    }
  }

  window.CalenderScroller = CalendarScroller;
})();
