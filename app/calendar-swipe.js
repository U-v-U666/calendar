(function () {
  'use strict';

  const DEAD_ZONE = 10;
  const AXIS_RATIO = 1.2;
  const IDLE_MS = 140;

  // Native touchpad phases specify when the fingers leave the surface. The
  // wheel-idle fallback is used only when contact information is unavailable.
  class CalendarSwipe {
    constructor({ element, viewport, context, onPreview }) {
      Object.assign(this, { element, viewport, context, onPreview });
      this.wheel = null;
      this.touchpadPhase = null;
      this.nativeGesture = null;
      this.touch = null;
      this.timer = null;
      this.touchTargets = [];
      this.touchEvents = new WeakSet();
      element.addEventListener('wheel', event => this.onWheel(event), { capture: true, passive: false });
      element.addEventListener('touchstart', event => this.onTouchStart(event), { passive: true });
      element.addEventListener('touchmove', event => this.onTouchMove(event), { passive: false });
      element.addEventListener('touchend', event => this.endTouch(event));
      element.addEventListener('touchcancel', event => this.endTouch(event, true));
      element.addEventListener('pointerdown', () => this.reset(), { capture: true });
      element.addEventListener('keydown', () => this.reset(), { capture: true });
      window.addEventListener('blur', () => this.reset());
      window.addEventListener('resize', () => this.reset());
      document.addEventListener('visibilitychange', () => { if (document.hidden) this.reset(); });
    }

    cancel(gesture) { gesture?.preview?.cancel(); }

    reset() {
      clearTimeout(this.timer);
      this.timer = null;
      this.cancel(this.wheel);
      this.cancel(this.touch);
      this.cancel(this.nativeGesture);
      this.wheel = null;
      this.touch = null;
      this.nativeGesture = null;
      if (this.touchpadPhase === 'begin') this.touchpadPhase = 'blocked';
      this.detachTouch();
    }

    onTouchpadPhase({ phase, x, y, dx, dy, pinch }) {
      if (phase === 'begin') {
        clearTimeout(this.timer);
        this.timer = null;
        if (this.wheel && !this.wheel.ended) this.cancel(this.wheel);
        if (this.nativeGesture && !this.nativeGesture.ended) this.cancel(this.nativeGesture);
        this.wheel = null;
        this.touchpadPhase = 'begin';
        const context = this.context();
        this.nativeGesture = context && this.accepts({ clientX: x, clientY: y })
          ? { context, dx: 0, axis: '', direction: 0, preview: null, ended: false, width: this.viewport.clientWidth } : null;
      } else if (phase === 'move') {
        const gesture = this.nativeGesture;
        if (this.touchpadPhase !== 'begin' || !gesture || gesture.ended) return;
        if (gesture.context !== this.context()) { this.reset(); return; }
        // Normalized pad movement maps to viewport pixels; this path uses only
        // physical contact reports, so browser wheel inertia cannot affect it.
        const scale = gesture.width * 1.25;
        gesture.dx = dx * scale;
        gesture.dy = dy * scale;
        const vertical = Math.abs(gesture.dy), spread = pinch * scale;
        if (!gesture.axis || (gesture.context === 'year' && gesture.axis === 'other')) {
          const horizontal = Math.abs(gesture.dx), other = Math.max(vertical, spread);
          const threshold = Math.max(DEAD_ZONE, gesture.width * .02);
          if (!gesture.axis && horizontal >= threshold && horizontal > other * AXIS_RATIO) gesture.axis = 'x';
          else if (gesture.context === 'year' && vertical >= threshold && vertical > Math.max(horizontal, spread) * AXIS_RATIO) gesture.axis = 'y';
          else if (other >= threshold && other > horizontal * AXIS_RATIO) {
            gesture.axis = 'other';
          }
          else return;
        }
        if (gesture.axis === 'x' || gesture.axis === 'y') this.move(gesture);
      } else if (phase === 'release') {
        if (this.touchpadPhase === 'begin') {
          this.finish(this.nativeGesture, true);
        }
        this.touchpadPhase = 'release';
      } else if (phase === 'cancel') {
        this.reset();
        this.touchpadPhase = null;
      } else if (phase === 'abort') {
        this.reset();
        this.touchpadPhase = 'blocked';
      }
    }

    accepts(event) {
      if (event.target && this.viewport.contains(event.target)) return true;
      // A stationary pointer can leave wheel events targeted at an ancestor.
      const point = event.touches?.[0] || event;
      const bounds = this.viewport.getBoundingClientRect();
      return bounds.width > 0 && bounds.height > 0 &&
        point.clientX >= bounds.left && point.clientX <= bounds.right &&
        point.clientY >= bounds.top && point.clientY <= bounds.bottom;
    }

    move(gesture) {
      const vertical = gesture.axis === 'y';
      const size = vertical ? this.viewport.clientHeight : this.viewport.clientWidth;
      const property = vertical ? 'dy' : 'dx';
      if (!size) return;
      gesture[property] = Math.max(-size, Math.min(size, gesture[property]));
      const distance = gesture[property];
      const direction = Math.sign(distance);
      if (direction && direction !== gesture.direction) {
        this.cancel(gesture);
        gesture.direction = direction;
        gesture.preview = this.onPreview(direction, gesture.axis);
        const preview = gesture.preview;
        preview?.ready?.then(() => {
          if (this.wheel === gesture && gesture.preview === preview && !gesture.ended) this.scheduleWheel(gesture);
        });
      }
      gesture.preview?.move(Math.min(.999, Math.abs(distance) / size));
    }

    finish(gesture, physicalRelease = false) {
      if (!gesture || gesture.ended) return;
      if (!physicalRelease && this.wheel === gesture && gesture.preview?.preparing) { this.scheduleWheel(gesture); return; }
      gesture.ended = true;
      const vertical = gesture.axis === 'y';
      const size = vertical ? this.viewport.clientHeight : this.viewport.clientWidth;
      const threshold = Math.min(160, Math.max(64, size * .15));
      gesture.preview?.settle(Math.abs(vertical ? gesture.dy : gesture.dx) >= threshold);
    }

    scheduleWheel(gesture) {
      clearTimeout(this.timer);
      if (this.touchpadPhase !== null) return;
      this.timer = setTimeout(() => { this.timer = null; this.finish(gesture); }, IDLE_MS);
    }

    onWheel(event) {
      if (!this.accepts(event)) return;
      const context = this.context();
      // Chromium represents pinch zoom as Ctrl+wheel; leave it to the timeline.
      if (!context || event.metaKey || event.altKey) { this.reset(); return; }
      if (!event.deltaX && !event.deltaY) return;
      // Native input owns the entire drag and its momentum. Vertical scrolling
      // and pinch zoom still use the ordinary browser events.
      if (this.touchpadPhase !== null) {
        const axis = this.nativeGesture?.axis;
        // Year paging uses both native axes. Even an ambiguous contact must
        // not leak a vertical packet into the older wheel-to-year handler.
        const yearPaging = context === 'year' && !event.ctrlKey;
        if (axis === 'x' || axis === 'y' || yearPaging || (!axis && !event.ctrlKey && Math.abs(event.deltaX) > Math.abs(event.deltaY) * AXIS_RATIO)) {
          event.preventDefault();
          event.stopPropagation();
        }
        return;
      }
      if (event.ctrlKey) { this.reset(); return; }
      let gesture = this.wheel;
      if (gesture && gesture.context !== context) { this.reset(); gesture = null; }
      if (!gesture || gesture.ended) {
        this.finish(gesture);
        gesture = this.wheel = { context, dx: 0, dy: 0, axis: '', direction: 0, preview: null, ended: false };
      }
      clearTimeout(this.timer);
      try {
        const dx = event.deltaX * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? this.viewport.clientWidth : 1);
        const dy = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? this.viewport.clientHeight : 1);
        gesture.dx += dx;
        gesture.dy += dy;
        if (!gesture.axis) {
          if (Math.max(Math.abs(gesture.dx), Math.abs(gesture.dy)) < DEAD_ZONE) {
            if (Math.abs(dx) > Math.abs(dy) * AXIS_RATIO) event.preventDefault();
            return;
          }
          gesture.axis = Math.abs(gesture.dx) > Math.abs(gesture.dy) * AXIS_RATIO ? 'x' : 'other';
        }
        if (gesture.axis !== 'x') return;
        event.preventDefault();
        event.stopPropagation();
        this.move(gesture);
      } finally {
        // Building a neighboring year can take longer than the idle window.
        // Start that window after processing, so queued input stays one drag.
        if (this.wheel === gesture) this.scheduleWheel(gesture);
      }
    }

    measure(touches) {
      const [a, b] = touches;
      return { x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2,
        spread: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) };
    }

    onTouchStart(event) {
      const context = this.context();
      if (event.touches.length !== 2 || !context || !this.accepts(event)) return;
      this.reset();
      this.touch = { ...this.measure(event.touches), context, dx: 0, axis: '', direction: 0, preview: null, ended: false };
      // A preview rebuilds date cells. Keep receiving events from the original
      // touch targets even when those cells have left the live document.
      for (const target of new Set(Array.from(event.touches, touch => touch.target || event.target))) {
        const move = event => this.onTouchMove(event);
        const end = event => this.endTouch(event);
        const cancel = event => this.endTouch(event, true);
        target.addEventListener('touchmove', move, { passive: false });
        target.addEventListener('touchend', end);
        target.addEventListener('touchcancel', cancel);
        this.touchTargets.push({ target, move, end, cancel });
      }
    }

    detachTouch() {
      for (const { target, move, end, cancel } of this.touchTargets) {
        target.removeEventListener('touchmove', move);
        target.removeEventListener('touchend', end);
        target.removeEventListener('touchcancel', cancel);
      }
      this.touchTargets = [];
    }

    endTouch(event, canceled = false) {
      if (this.touchEvents.has(event)) return;
      this.touchEvents.add(event);
      if (event.touches.length >= 2 && !canceled) return;
      if (canceled) this.cancel(this.touch);
      else this.finish(this.touch);
      this.touch = null;
      this.detachTouch();
    }

    onTouchMove(event) {
      if (this.touchEvents.has(event)) return;
      this.touchEvents.add(event);
      const gesture = this.touch;
      if (!gesture) return;
      if (event.touches.length !== 2 || gesture.context !== this.context()) {
        this.cancel(gesture); this.touch = null; this.detachTouch(); return;
      }
      const point = this.measure(event.touches);
      const dx = gesture.x - point.x, dy = gesture.y - point.y;
      if (!gesture.axis) {
        const pinch = Math.abs(point.spread - gesture.spread);
        if (Math.max(Math.abs(dx), Math.abs(dy), pinch) < DEAD_ZONE) return;
        gesture.axis = Math.abs(dx) > Math.abs(dy) * AXIS_RATIO && Math.abs(dx) > pinch * AXIS_RATIO ? 'x' : 'other';
      }
      if (gesture.axis !== 'x') return;
      event.preventDefault();
      gesture.dx = dx;
      this.move(gesture);
    }
  }

  window.CalenderSwipe = CalendarSwipe;
})();
