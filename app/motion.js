(function () {
  'use strict';

  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const easing = 'cubic-bezier(.2,.75,.25,1)';
  const animations = new WeakMap();
  const running = new Set();
  const exits = new Set();
  const maxVisibleItems = 48;
  let regionTransition = null;

  function enabled() { return !reduced.matches && !document.hidden; }

  function runRegionUpdates(entry) {
    const pending = entry.pending;
    entry.pending = null;
    if (pending) for (const { update } of pending) update();
  }

  function clearRegionTransition(entry) {
    if (regionTransition !== entry) return;
    regionTransition = null;
    entry.region.classList.remove('motion-region', 'motion-slide');
    document.documentElement.style.removeProperty('--region-fade-duration');
    document.documentElement.style.removeProperty('--region-slide-x');
    document.documentElement.style.removeProperty('--region-slide-y');
    document.documentElement.style.removeProperty('--region-slide-ease');
  }

  function stopRegionTransition() {
    const entry = regionTransition;
    if (!entry) return;
    entry.transition.skipTransition();
    clearRegionTransition(entry);
    runRegionUpdates(entry);
    entry.drag?.abort();
  }

  function crossfade(region, update, duration = 180, direction = 0, axis = 'x') {
    if (!enabled() || !document.startViewTransition) {
      stopRegionTransition();
      update();
      return;
    }

    // The incoming snapshot is live. Further selections in the same region
    // can update it while the original outgoing frame continues fading.
    const active = regionTransition;
    if (!direction && !active?.direction && active?.region.contains(region)) {
      if (active.pending) {
        const next = { region, update };
        if (active.pending.at(-1)?.region === region) active.pending[active.pending.length - 1] = next;
        else active.pending.push(next);
      } else update();
      return;
    }

    // A page switch can supersede a smaller, nested view transition.
    stopRegionTransition();
    if (region.closest('[hidden]')) { update(); return; }

    const entry = { region, pending: [{ region, update }], transition: null, direction };
    regionTransition = entry;
    region.classList.add('motion-region');
    region.classList.toggle('motion-slide', Boolean(direction));
    document.documentElement.style.setProperty('--region-fade-duration', `${duration}ms`);
    if (direction) document.documentElement.style.setProperty(`--region-slide-${axis}`, `${Math.sign(direction) * 100}%`);
    entry.transition = document.startViewTransition(() => runRegionUpdates(entry));
    // Skipping an obsolete snapshot rejects ready, but still runs the update.
    entry.transition.ready.catch(() => {});
    entry.transition.updateCallbackDone.catch(() => {});
    entry.transition.finished.then(() => clearRegionTransition(entry), error => {
      clearRegionTransition(entry);
      reportError(error);
    });
  }

  function dragPages(region, update, rollback, commit, direction, axis = 'x') {
    cancelWithin(region);
    crossfade(region, () => { update(); cancelWithin(region); }, 1000, direction, axis);
    const entry = regionTransition;
    let progress = 0, decision = null, done = false, slides = null;
    const complete = () => {
      if (done) return;
      done = true;
      if (decision === true) commit();
      else rollback();
    };
    const apply = () => {
      if (slides && !done) for (const animation of slides) animation.currentTime = progress * 1000;
    };
    const settle = () => {
      if (!slides || done || decision === null) return;
      const destination = decision ? 1 : 0;
      const distance = Math.abs(destination - progress);
      const duration = Math.max(140, Math.min(260, 160 + distance * 100));
      for (const animation of slides) {
        const incoming = animation.animationName === 'region-slide-in';
        const position = value => direction * (incoming ? 1 - value : -value) * 100;
        const transform = value => `translate${axis === 'y' ? 'Y' : 'X'}(${position(value)}%)`;
        animation.effect.setKeyframes([
          { transform: transform(progress) },
          { transform: transform(destination) },
        ]);
        animation.effect.updateTiming({ duration, easing, fill: 'both' });
        animation.currentTime = 0;
        animation.play();
      }
    };
    const handle = {
      preparing: Boolean(entry && entry.region === region),
      ready: null,
      move(value) { if (decision === null) { progress = Math.max(0, Math.min(.999, value)); apply(); } },
      settle(value) {
        if (done || decision !== null) return;
        decision = value;
        if (!entry || entry.region !== region) complete();
        else settle();
      },
      cancel() {
        if (done) return;
        if (decision !== true) decision = false;
        if (regionTransition === entry) stopRegionTransition();
        else complete();
      },
      abort: complete,
    };
    if (!entry || entry.region !== region) { handle.ready = Promise.resolve(); return handle; }
    entry.drag = handle;
    document.documentElement.style.setProperty('--region-slide-ease', 'linear');
    handle.ready = entry.transition.ready.then(() => {
      handle.preparing = false;
      if (done) return;
      slides = document.getAnimations().filter(animation =>
        animation.animationName === 'region-slide-in' || animation.animationName === 'region-slide-out');
      for (const animation of slides) animation.pause();
      apply();
      settle();
    }, () => { handle.preparing = false; if (!done) complete(); });
    entry.transition.finished.then(complete, complete);
    return handle;
  }

  function cancel(element, channel = 'motion') {
    animations.get(element)?.get(channel)?.cancel();
  }

  function cancelWithin(container) {
    for (const animation of running) {
      const target = animation.effect?.target;
      if (target && container.contains(target)) animation.cancel();
    }
    for (const exit of exits) if (container.contains(exit.container)) exit.animation.cancel();
  }

  function animate(element, frames, options = {}, channel = 'motion') {
    if (!element) return;
    cancel(element, channel);
    if (!enabled()) return;
    const animation = element.animate(frames, { duration: 200, easing, ...options });
    let channels = animations.get(element);
    if (!channels) animations.set(element, channels = new Map());
    channels.set(channel, animation);
    running.add(animation);
    const cleanup = () => {
      running.delete(animation);
      if (channels.get(channel) === animation) channels.delete(channel);
    };
    animation.finished.then(cleanup, cleanup);
    return animation;
  }

  reduced.addEventListener('change', () => {
    if (reduced.matches) {
      stopRegionTransition();
      running.forEach(animation => animation.cancel());
    }
  });
  document.addEventListener('visibilitychange', () => { if (document.hidden) stopRegionTransition(); });

  function enter(element, { x = 0, y = 5, scale = 1, duration = 200 } = {}) {
    return animate(element, [
      { opacity: .2, transform: `translate(${x}px, ${y}px) scale(${scale})` },
      { opacity: 1, transform: 'none' },
    ], { duration });
  }

  function pulse(element) {
    if (!element || element.closest('[hidden]') || !enabled()) return;
    const shadow = getComputedStyle(element).boxShadow;
    const ring = value => `${shadow === 'none' ? '' : shadow + ', '}${value}`;
    const primary = getComputedStyle(document.documentElement).getPropertyValue('--primary').trim();
    const match = /^#([0-9a-f]{6})$/i.exec(primary);
    const rgb = match ? [0, 2, 4].map(index => parseInt(match[1].slice(index, index + 2), 16)) : [39, 116, 87];
    const halo = alpha => `rgb(${rgb.join(' ')} / ${alpha})`;
    return animate(element, [
      { scale: '1', boxShadow: ring(`0 0 0 0 ${halo('30%')}`) },
      { scale: '1.09', boxShadow: ring(`0 0 0 4px ${halo('14%')}`), offset: .4 },
      { scale: '1', boxShadow: ring(`0 0 0 8px ${halo('0%')}`) },
    ], { duration: 420 }, 'pulse');
  }

  function setRegion(element, visible) {
    if (!visible && !element.hidden) {
      for (const exit of exits) if (element.contains(exit.container)) exit.animation.cancel();
    }
    if (element.inert !== !visible) element.inert = !visible;
    if (element.hidden !== !visible) element.hidden = !visible;
  }

  // Capture only visible records. Offscreen rows and large imports should not
  // create animations or force a geometry read for every item in the dataset.
  function visible(rect, bounds) {
    return rect.width > 0 && rect.height > 0 && rect.bottom > bounds.top &&
      rect.top < bounds.bottom && rect.right > bounds.left && rect.left < bounds.right;
  }

  function checkAppearance(element) {
    const button = element.querySelector('[data-action="toggle"]');
    const svg = button?.querySelector('svg');
    if (!svg) return null;
    const { backgroundColor, borderColor, color } = getComputedStyle(button);
    const title = getComputedStyle(element.querySelector('.task-title, .recent-task-title'));
    return {
      button: { backgroundColor, borderColor, color },
      title: { color: title.color, textDecorationColor: title.textDecorationColor },
      strokeDashoffset: getComputedStyle(svg).strokeDashoffset,
    };
  }

  function capture(container, selector, key, viewport = container) {
    if (!enabled() || container.closest('[hidden]')) return null;
    const bounds = viewport.getBoundingClientRect();
    const records = new Map();
    const sticky = key === 'weekEvent' ? (viewport.querySelector('.week-allday:not([hidden])') || viewport.querySelector('.week-day-header')) : null;
    const contentTop = sticky ? Math.max(bounds.top, sticky.getBoundingClientRect().bottom) : bounds.top;
    const timedBounds = { left: bounds.left, right: bounds.right, top: contentTop, bottom: bounds.bottom,
      width: bounds.width, height: Math.max(0, bounds.bottom - contentTop) };
    for (const element of container.querySelectorAll(selector)) {
      const rect = element.getBoundingClientRect();
      if (key !== 'weekEvent' && rect.top >= bounds.bottom) break;
      const clip = element.classList.contains('week-event') ? timedBounds : bounds;
      if (!visible(rect, clip) || !visible(rect, { top: 0, left: 0, right: innerWidth, bottom: innerHeight })) continue;
      if (records.size >= maxVisibleItems) break;
      records.set(element.dataset[key], { element, rect, bounds: clip, stripe: element.style.getPropertyValue('--stripe'), starred: element.querySelector('.star-button')?.classList.contains('starred'), check: element.classList.contains('task-toggle-pending') ? checkAppearance(element) : null });
    }
    return { records, bounds, viewport, selector, key };
  }

  function exit(container, id, record, bounds, fadeRows) {
    const { element, rect } = record;
    if (record.bounds) bounds = record.bounds;
    const ghost = document.createElement('div');
    ghost.className = 'motion-ghost';
    ghost.inert = true;
    ghost.setAttribute('aria-hidden', 'true');
    Object.assign(ghost.style, {
      left: `${bounds.left}px`, top: `${bounds.top}px`,
      width: `${bounds.width}px`, height: `${bounds.height}px`,
    });
    const copy = element.cloneNode(true);
    for (const node of [copy, ...copy.querySelectorAll('[id], [data-id], [data-week-event], [data-task-motion]')]) {
      node.removeAttribute('id');
      node.removeAttribute('data-id');
      node.removeAttribute('data-week-event');
      node.removeAttribute('data-task-motion');
    }
    Object.assign(copy.style, {
      position: 'absolute', margin: '0', left: `${rect.left - bounds.left}px`, top: `${rect.top - bounds.top}px`,
      width: `${rect.width}px`, height: `${rect.height}px`, transform: 'none',
      transformOrigin: 'top center', pointerEvents: 'none',
    });
    ghost.append(copy);
    document.body.append(ghost);
    if (fadeRows) {
      copy.style.backgroundColor = 'var(--canvas)';
      if (record.check) {
        const target = checkAppearance(copy);
        const button = copy.querySelector('[data-action="toggle"]');
        animate(button, [record.check.button, target.button], { duration: 110 }, 'check');
        animate(button.querySelector('svg'), [{ strokeDashoffset: record.check.strokeDashoffset }, { strokeDashoffset: target.strokeDashoffset }], { duration: 110 }, 'check');
        animate(copy.querySelector('.task-title, .recent-task-title'), [record.check.title, target.title], { duration: 110 }, 'check');
      }
    }
    const animation = fadeRows
      ? animate(copy, [{ opacity: 1 }, { opacity: 1, offset: record.check ? .22 : 0 }, { opacity: 0 }], { duration: 180, easing: 'ease-out' })
      : animate(copy, [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(-3px) scale(.97,.82)' }], { duration: 160 });
    if (animation) {
      const entry = { container, id, animation };
      exits.add(entry);
      const cleanup = () => { exits.delete(entry); ghost.remove(); };
      animation.finished.then(cleanup, cleanup);
    }
    else ghost.remove();
  }

  // Capture a vertical slice of rows (e.g. a task group) for a height-clip
  // reveal. The snapshot is independent from the live nodes, so callers may
  // update the list between prepareCurtain() and playCurtain().
  function prepareCurtain(rows) {
    if (!enabled() || !rows?.length || rows[0].closest('[hidden]')) return null;
    const rects = rows.map(row => row.getBoundingClientRect());
    const top = rects[0].top;
    const bottom = rects[rects.length - 1].bottom;
    const height = bottom - top;
    if (!(height > 0) || !(rects[0].width > 0)) return null;
    const ghost = document.createElement('div');
    ghost.className = 'motion-ghost motion-curtain';
    ghost.inert = true;
    ghost.setAttribute('aria-hidden', 'true');
    for (const row of rows) {
      const copy = row.cloneNode(true);
      for (const node of [copy, ...copy.querySelectorAll('[id], [data-id], [data-group], [data-task-motion]')]) {
        node.removeAttribute('id');
        node.removeAttribute('data-id');
        node.removeAttribute('data-group');
        node.removeAttribute('data-task-motion');
      }
      ghost.append(copy);
    }
    return { rows, ghost, top, left: rects[0].left, width: rects[0].width, height };
  }

  // Reveal top-to-bottom (expand) or retract bottom-to-top (collapse) by
  // animating the clip height while following siblings slide in lockstep.
  // No scaling or fading is involved, and the live layout never changes.
  function playCurtain(snapshot, { collapse = false, followers = [], duration = 240 } = {}) {
    if (!snapshot || !enabled()) return null;
    const { rows, ghost, top, left, width, height } = snapshot;
    Object.assign(ghost.style, {
      left: `${left}px`, top: `${top}px`, width: `${width}px`,
      height: `${collapse ? height : 0}px`,
    });
    document.body.append(ghost);
    if (!collapse) for (const row of rows) if (row.isConnected) row.style.visibility = 'hidden';
    const delta = collapse ? height : -height;
    const animations = [];
    for (const follower of followers) {
      if (!follower.isConnected) continue;
      const rect = follower.getBoundingClientRect();
      if (!rect.width && !rect.height) continue;
      if (rect.top > innerHeight + height || rect.bottom < -height) continue;
      animations.push(animate(follower, [
        { transform: `translateY(${delta}px)` },
        { transform: 'none' },
      ], { duration }, 'curtain'));
    }
    animations.push(animate(ghost, [
      { height: `${collapse ? height : 0}px` },
      { height: `${collapse ? 0 : height}px` },
    ], { duration }, 'curtain'));
    let finished = false;
    const cleanup = () => {
      if (finished) return;
      finished = true;
      ghost.remove();
      if (!collapse) for (const row of rows) row.style.visibility = '';
    };
    const last = animations.filter(Boolean).at(-1);
    if (last) last.finished.then(cleanup, cleanup);
    else cleanup();
    return {
      cancel() {
        if (finished) return;
        for (const animation of animations) animation?.cancel();
        cleanup();
      },
    };
  }

  function play(container, before, { resize = false, animateLayout = true, fadeRows = false } = {}) {
    if (!before || !enabled() || container.closest('[hidden]')) return;
    const { records, bounds, viewport, selector, key } = before;
    const after = new Map(Array.from(container.querySelectorAll(selector), element => [element.dataset[key], element]));
    for (const exit of exits) if (exit.container === container && after.has(exit.id)) exit.animation.cancel();
    // Read all new positions before starting any animations.
    const changes = [];
    const currentBounds = viewport.getBoundingClientRect();
    for (const [id, element] of after) {
      if (records.get(id)?.element === element) cancel(element);
    }
    for (const [id, element] of after) {
      const old = records.get(id);
      const rect = element.getBoundingClientRect();
      if (key !== 'weekEvent' && rect.top >= currentBounds.bottom) break;
      if (!visible(rect, currentBounds) || !visible(rect, { top: 0, left: 0, right: innerWidth, bottom: innerHeight })) continue;
      if (changes.length >= maxVisibleItems) break;
      changes.push({ id, element, rect, old });
    }
    for (const [id, record] of records) {
      if (animateLayout && !after.has(id)) exit(container, id, record, bounds, fadeRows);
    }
    for (const { id, element, rect, old } of changes) {
      if (!old) {
        if (fadeRows) animate(element, [{ opacity: 0 }, { opacity: 1 }], { duration: 180 });
        else enter(element, { y: animateLayout ? 6 : 0, scale: animateLayout ? .98 : 1, duration: 210 });
        continue;
      }
      const x = old.rect.left - rect.left, y = old.rect.top - rect.top;
      const sx = resize ? old.rect.width / rect.width : 1;
      const sy = resize ? old.rect.height / rect.height : 1;
      if (animateLayout && (Math.abs(x) > .5 || Math.abs(y) > .5 || Math.abs(sx - 1) > .01 || Math.abs(sy - 1) > .01)) {
        animate(element, [
          { transform: `translate(${x}px, ${y}px) scale(${sx}, ${sy})`, transformOrigin: 'top left' },
          { transform: 'none', transformOrigin: 'top left' },
        ], { duration: fadeRows ? 200 : 240 });
      }
      const stripe = element.style.getPropertyValue('--stripe');
      if (old.stripe && stripe && old.stripe !== stripe) {
        animate(element, [{ '--stripe': old.stripe }, { '--stripe': stripe }], { duration: 180 }, 'color');
      }
      const star = element.querySelector('.star-button');
      if (star && old.starred !== undefined && star.classList.contains('starred') !== old.starred) {
        const selected = star.classList.contains('starred');
        animate(star.querySelector('svg'), [{ scale: '1' },
          { scale: selected ? '1.22' : '.92', offset: .42 }, { scale: '1' }],
          { duration: 220 }, 'star');
      }
    }
  }

  function updateList(container, items, create, signature, { layout = false, viewport = container, animateLayout = true } = {}) {
    const previous = new Map(Array.from(container.children, row => [row.dataset.id, row]));
    const entries = items.map(item => ({ item, key: signature(item), old: previous.get(item.id) }));
    if (entries.length === previous.size && entries.every(({ old, key }, index) => old?.renderKey === key && old === container.children[index])) return;
    if (!layout) for (const exit of exits) if (exit.container === container) exit.animation.cancel();
    const before = layout ? capture(container, '[data-id]', 'id', viewport) : null;
    const active = document.activeElement;
    const focused = active?.closest('[data-id]');
    const action = active?.dataset.action || active?.dataset.eventAction;
    const focusVisible = active?.matches(':focus-visible');
    const rows = entries.map(({ item, key, old }) => {
      if (old?.renderKey === key) return old;
      const row = create(item, old);
      row.renderKey = key;
      if (old?.querySelector('details')?.open && row.querySelector('details')) row.querySelector('details').open = true;
      return row;
    });
    // Keep unchanged controls mounted so an update cannot interrupt a user's click.
    const wanted = new Set(rows);
    for (const row of Array.from(container.children)) if (!wanted.has(row)) row.remove();
    let next = container.firstElementChild;
    for (const row of rows) {
      if (row === next) next = next.nextElementSibling;
      else container.insertBefore(row, next);
    }
    if (focused && action && document.activeElement !== active && previous.get(focused.dataset.id) === focused) {
      const row = rows.find(item => item.dataset.id === focused.dataset.id);
      row?.querySelector(`[data-action="${action}"], [data-event-action="${action}"]`)?.focus({ preventScroll: true, focusVisible });
    }
    play(container, before, { animateLayout });
  }

  window.CalenderMotion = { enabled, animate, cancel, cancelWithin, crossfade, finishRegion: stopRegionTransition, dragPages, enter, pulse, setRegion, capture, play, updateList, prepareCurtain, playCurtain };
})();
