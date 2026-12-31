// Content keeps a fixed layout until commit(). A permanent, isolated shell
// paints the same border, corners and shadow at every stage of the gesture.
export function createDayCalendarMotion({ element, clip, viewport, track, handle, contentScrollElement, getRows, getContentLayout = () => null, overshoot = 40 }) {
  let scene = null;
  const surface = document.createElement('div');
  surface.className = 'day-cal-motion-surface';
  surface.setAttribute('aria-hidden', 'true');
  element.prepend(surface);

  function saveStyles(node, properties) {
    if (!node) return () => {};
    const saved = properties.map(name => [name, node.style.getPropertyValue(name), node.style.getPropertyPriority(name)]);
    return () => {
      for (const [name, value, priority] of saved) {
        if (value) node.style.setProperty(name, value, priority);
        else node.style.removeProperty(name);
      }
    };
  }

  function prepare(from, visuals) {
    // An interrupted animation keeps this same scene and its scroll range.
    if (scene) return;
    const rows = getRows();
    const panel = contentScrollElement?.closest('#day-panel');
    const host = element.parentElement;
    const hostBox = host?.getBoundingClientRect();
    const rootBox = element.getBoundingClientRect();
    const viewportBox = clip.getBoundingClientRect();
    const handleBox = handle.getBoundingClientRect();
    const panelBox = panel?.getBoundingClientRect();
    const panelHeight = panelBox?.height || 0;
    const style = getComputedStyle(element);
    const borderX = parseFloat(style.borderLeftWidth) || 0;
    const borderY = parseFloat(style.borderTopWidth) || 0;
    const paddingBottom = contentScrollElement ? parseFloat(getComputedStyle(contentScrollElement).paddingBottom) || 0 : 0;
    const minHeight = Math.min(from.viewportHeight, ...visuals.map(value => value.viewportHeight), 20);
    const maxHeight = Math.max(from.viewportHeight, ...visuals.map(value => value.viewportHeight)) + overshoot;
    const contentHeight = Math.max(from.rowHeight, ...visuals.map(value => value.rowHeight));
    const extraHeight = Math.max(0, from.viewportHeight - minHeight);
    scene = {
      fromHeight: from.viewportHeight,
      fromAgendaGap: from.agendaGap || 0,
      chromeHeight: rootBox.height - from.viewportHeight,
      maxHeight, contentHeight, panel, host,
      scrollTop: contentScrollElement?.scrollTop || 0,
      restore: [
        saveStyles(element, ['height']),
        saveStyles(surface, ['height']),
        saveStyles(clip, ['position', 'top', 'left', 'width', 'height']),
        saveStyles(viewport, ['height', 'transform', 'will-change']),
        saveStyles(track, ['transform', 'will-change']),
        saveStyles(handle, ['position', 'top', 'left', 'width', 'transform', 'will-change']),
        saveStyles(panel, ['position', 'top', 'left', 'width', 'flex', 'height', 'visibility', 'pointer-events', 'transform', 'will-change']),
        saveStyles(contentScrollElement, ['padding-bottom']),
      ],
    };

    // All geometry reads above precede the preparation writes below.
    element.classList.add('is-moving');
    host?.classList.add('is-day-moving');
    element.style.height = `${rootBox.height}px`;
    Object.assign(clip.style, {
      position: 'absolute',
      top: `${viewportBox.top - rootBox.top - borderY}px`,
      left: `${viewportBox.left - rootBox.left - borderX}px`,
      width: `${viewportBox.width}px`,
      height: `${maxHeight}px`,
    });
    viewport.style.height = `${maxHeight}px`;
    viewport.style.willChange = track.style.willChange = 'transform';
    Object.assign(handle.style, {
      position: 'absolute',
      top: `${handleBox.top - rootBox.top - borderY}px`,
      left: `${handleBox.left - rootBox.left - borderX}px`,
      width: `${handleBox.width}px`,
      willChange: 'transform',
    });
    if (panel) {
      // Only the agenda is clipped at the host's bottom. Clipping the host
      // itself used to remove the calendar shadow as soon as dragging began.
      const agendaClip = document.createElement('div');
      agendaClip.className = 'day-cal-agenda-clip';
      panel.replaceWith(agendaClip);
      agendaClip.append(panel);
      scene.agendaClip = agendaClip;
      Object.assign(panel.style, {
        position: 'absolute',
        top: `${panelBox.top - hostBox.top}px`,
        left: `${panelBox.left - hostBox.left}px`,
        width: `${panelBox.width}px`,
      });
      panel.style.flex = 'none';
      panel.style.height = `${panelHeight + extraHeight}px`;
      panel.style.willChange = 'transform';
      // Growing the temporary scrollport must not clamp an existing bottom
      // scroll position. This padding keeps its original scroll range intact.
      contentScrollElement.style.paddingBottom = `${paddingBottom + extraHeight}px`;
    }
    track.style.height = `${rows.length * contentHeight}px`;
    for (const row of rows) {
      row.node.style.height = `${contentHeight}px`;
      row.node.style.willChange = 'transform';
      row.markers.style.willChange = 'opacity';
    }
    viewport.scrollTop = 0;
    if (contentScrollElement) contentScrollElement.scrollTop = scene.scrollTop;
  }

  function render(visual) {
    const rows = getRows();
    const offset = visual.translateY - (visual.scrollTop || 0);
    const layout = getContentLayout();
    let contentTop, slotsTop;
    if (layout) {
      // The date and its fixed time-slot matrix form one centered group. Only
      // transforms change during a gesture; the row's prepared layout stays fixed.
      const visibleMarkers = Math.max(0, Math.min(1, visual.markerOpacity || 0));
      const groupHeight = layout.dateContentHeight
        + visibleMarkers * (layout.dateMarkerGap + layout.markerGridHeight);
      const innerHeight = visual.rowHeight - layout.cellPaddingY - layout.markerBottom;
      const top = layout.cellPaddingY + Math.max(0, (innerHeight - groupHeight) / 2);
      contentTop = `${top}px`;
      slotsTop = `${top + layout.dateContentHeight + layout.dateMarkerGap}px`;
    }
    for (let index = 0; index < rows.length; index++) {
      const row = rows[index];
      row.node.style.transform = `translate3d(0, ${index * visual.rowHeight + offset}px, 0)`;
      if (layout) {
        row.node.style.setProperty('--day-content-top', contentTop);
        row.node.style.setProperty('--day-slots-top', slotsTop);
      }
      row.markers.style.opacity = String(visual.markerOpacity);
    }
    if (!scene) return;
    const delta = visual.viewportHeight - scene.fromHeight;
    const agendaDelta = delta + (visual.agendaGap || 0) - scene.fromAgendaGap;
    const totalHeight = scene.chromeHeight + visual.viewportHeight;
    // Intersect two fixed overflow boxes. Opposite translations leave the
    // dates unscaled and stationary, while their visible bottom edge moves.
    // This avoids animating either height or clip-path (which can repaint).
    const crop = Math.max(0, scene.maxHeight - visual.viewportHeight);
    viewport.style.transform = `translate3d(0, ${-crop}px, 0)`;
    track.style.transform = `translate3d(0, ${crop}px, 0)`;
    handle.style.transform = `translate3d(0, ${delta}px, 0)`;
    if (scene.panel) scene.panel.style.transform = `translate3d(0, ${agendaDelta}px, 0)`;
    surface.style.height = `${totalHeight}px`;
  }

  function commit(visual) {
    const previous = scene;
    scene = null;
    if (previous) {
      if (previous.agendaClip) previous.agendaClip.replaceWith(previous.panel);
      previous.restore.forEach(restore => restore());
      element.classList.remove('is-moving');
      previous.host?.classList.remove('is-day-moving');
    }
    element.style.setProperty('--day-row-h', `${visual.rowHeight}px`);
    // Stable-only compatibility value. Animated opacity lives on row layers.
    element.style.setProperty('--day-marker-opacity', String(visual.markerOpacity));
    track.style.height = `${getRows().length * visual.rowHeight}px`;
    for (const row of getRows()) {
      row.node.style.height = '';
      row.node.style.willChange = '';
      row.markers.style.willChange = '';
    }
    render({ ...visual, scrollTop: 0 });
    viewport.style.height = `${visual.viewportHeight}px`;
    clip.style.height = `${visual.viewportHeight}px`;
    viewport.classList.toggle('is-scrollable', Boolean(visual.scrollable));
    viewport.scrollTop = visual.scrollTop || 0;
    if (previous && contentScrollElement) contentScrollElement.scrollTop = previous.scrollTop;
  }

  return { prepare, render, commit, isActive: () => Boolean(scene) };
}
