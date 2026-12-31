const { test } = require('node:test');
const assert = require('node:assert/strict');
const model = require('../mobile/src/day-view-model.cjs');
const dates = require('../app/calendar.js');

const { DAY_CALENDAR_LEVEL, DAY_GESTURE, DAY_LAYOUT } = model;

test('three calendar levels stay bounded while drags can cross both intervals', () => {
  assert.deepEqual(DAY_CALENDAR_LEVEL, { WEEK: 0, MONTH_COMPACT: 1, MONTH_OCCUPANCY: 2 });
  assert.equal(model.stepLevel(0, -1), 0);
  assert.equal(model.stepLevel(0, 1), 1);
  assert.equal(model.stepLevel(1, 1), 2);
  assert.equal(model.stepLevel(2, 1), 2);
  assert.equal(model.stepLevel(2, -1), 1);
  assert.equal(model.stepLevel(1, -1), 0);
  assert.equal(model.stepLevel(1, 99), 2);

  const visuals = [
    { rowHeight: 44, viewportHeight: 44, translateY: -88 },
    { rowHeight: 44, viewportHeight: 220, translateY: 0 },
    { rowHeight: 56, viewportHeight: 280, translateY: 0 },
  ];
  assert.equal(model.resolveVerticalGesture({ startLevel: 0, deltaY: 44, velocityY: 0, visuals, rows: 5 }).reason, 'bounce');
  assert.equal(model.resolveVerticalGesture({ startLevel: 0, deltaY: 80, velocityY: 0, visuals, rows: 5 }).targetLevel, 1);
  assert.equal(model.resolveVerticalGesture({ startLevel: 1, deltaY: 240, velocityY: 2, visuals, rows: 5 }).targetLevel, 2);
  assert.equal(model.resolveVerticalGesture({ startLevel: 1, deltaY: -240, velocityY: -2, visuals, rows: 5 }).targetLevel, 0);
  assert.equal(model.resolveVerticalGesture({ startLevel: 2, deltaY: 240, velocityY: 2, visuals, rows: 5 }).changed, false);
  assert.equal(model.resolveVerticalGesture({ startLevel: 0, deltaY: -240, velocityY: -2, visuals, rows: 5 }).changed, false);

  assert.equal(model.resolveVerticalGesture({ startLevel: 1, deltaY: 20, velocityY: 0.1, visuals, rows: 5 }).reason, 'bounce');
  assert.equal(model.resolveVerticalGesture({ startLevel: 1, deltaY: 16, velocityY: 0.5, visuals, rows: 5 }).targetLevel, 2);
  assert.equal(model.resolveVerticalGesture({ startLevel: 1, deltaY: 15, velocityY: 2, visuals, rows: 5 }).reason, 'bounce');
  assert.equal(model.resolveVerticalGesture({ startLevel: 1, deltaY: 44, velocityY: -1, visuals, rows: 5 }).targetLevel, 1, 'recent reverse velocity controls release');
  assert.equal(model.resolveVerticalGesture({ startLevel: 0, deltaY: 300, visuals, rows: 5 }).targetLevel, 2);
  assert.equal(model.resolveVerticalGesture({ startLevel: 2, deltaY: -300, visuals, rows: 5 }).targetLevel, 0);
  assert.equal(model.resolveVerticalGesture({ startLevel: 0, deltaY: 0, visuals, rows: 5 }).reason, 'none');
  assert.equal(model.resolveVerticalGesture({ startLevel: 0, deltaY: 100, motionDirection: -1, visuals, rows: 5 }).targetLevel, 1, 'small pullback retains completed expansion distance');
  assert.equal(model.resolveVerticalGesture({ startLevel: 0, deltaY: 100, snapLevel: 1, visuals, rows: 5 }).targetLevel, 0, 'after crossing compact, a full reverse can settle week');
});

test('one continuous coordinate retraces every stage and confines markers to the second interval', () => {
  for (const rows of [4, 5, 6]) {
    for (const occupancy of [56, 68]) {
      const visuals = [
        { rowHeight: 44, viewportHeight: 44, agendaGap: 16, translateY: -(rows - 1) * 44, markerOpacity: 0 },
        { rowHeight: 44, viewportHeight: rows * 44, agendaGap: 16, translateY: 0, markerOpacity: 0 },
        { rowHeight: occupancy, viewportHeight: rows * occupancy, agendaGap: 0, translateY: 0, markerOpacity: 1 },
      ];
      const stops = model.calendarStops(visuals, rows);
      const forward = stops.flatMap((stop, index) => index ? [(stops[index - 1] + stop) / 2, stop] : [stop]);
      const snapshots = forward.map(position => model.calendarVisualAtPosition(visuals, position, rows));
      const backward = [...forward].reverse().map(position => model.calendarVisualAtPosition(visuals, position, rows));
      assert.deepEqual(backward, [...snapshots].reverse(), 'reversal uses exactly the same geometry');
      assert.equal(snapshots[1].markerOpacity, 0);
      assert.equal(snapshots[2].rowHeight, 44);
      assert.equal(snapshots[2].markerOpacity, 0);
      assert.equal(snapshots[3].markerOpacity, 0.5);
      assert.equal(snapshots[3].agendaGap, 8, 'agenda spacing retracts with the grid instead of jumping at the boundary');
      assert.equal(snapshots[4].agendaGap, 0);
      assert.equal(snapshots[4].markerOpacity, 1);
      assert.ok(model.calendarVisualAtPosition(visuals, stops[2] + 100, rows).viewportHeight > visuals[2].viewportHeight);
      assert.ok(model.calendarVisualAtPosition(visuals, stops[2] + 100, rows).viewportHeight < visuals[2].viewportHeight + DAY_GESTURE.MAX_OVERSHOOT);
      const interrupted = snapshots[3];
      assert.equal(model.calendarPositionForVisual(visuals, interrupted, rows), forward[3]);
      assert.equal(model.resolveVerticalGesture({
        startLevel: 0, startPosition: 0, position: stops[1] + 5,
        deltaY: stops[1] + 5, motionDirection: -1, visuals, rows,
      }).targetLevel, 1, 'a return from occupancy settles compact despite positive net displacement');
      assert.equal(model.resolveVerticalGesture({
        startLevel: 0, deltaY: 16, velocityY: 100, visuals, rows,
      }).targetLevel, 1, 'a short fling cannot skip an untouched interval');
    }
  }
});

test('equal-height and fully equal geometry retain a finite continuous path', () => {
  const visuals = [
    { rowHeight: 44, viewportHeight: 44, translateY: -88, markerOpacity: 0 },
    { rowHeight: 44, viewportHeight: 100, translateY: 0, markerOpacity: 0 },
    { rowHeight: 56, viewportHeight: 100, translateY: 0, markerOpacity: 1 },
  ];
  assert.deepEqual(model.calendarStops(visuals, 5), [0, 88, 148]);
  const middle = model.calendarVisualAtPosition(visuals, 118, 5);
  assert.equal(middle.viewportHeight, 100);
  assert.equal(middle.rowHeight, 50);
  assert.equal(middle.markerOpacity, 0.5);
  visuals[2] = { ...visuals[1], markerOpacity: 1 };
  assert.deepEqual(model.calendarStops(visuals, 5), [0, 88, 184]);
  const onlyMarkers = model.calendarVisualAtPosition(visuals, 136, 5);
  delete onlyMarkers.position;
  assert.ok(Math.abs(model.calendarPositionForVisual(visuals, onlyMarkers, 5) - 136) < 0.001);
});

test('geometry-based snapping removes dead zones and supports interruption and equal-height levels', () => {
  assert.equal(model.geometrySwitchDistance(24), 20);
  assert.equal(model.geometrySwitchDistance(120), 42);
  assert.equal(model.geometrySwitchDistance(400), 80);
  const visuals = [
    { rowHeight: 44, viewportHeight: 44, translateY: 0 },
    { rowHeight: 44, viewportHeight: 264, translateY: 0 },
    { rowHeight: 48, viewportHeight: 288, translateY: 0 },
  ];
  const current = { rowHeight: 48, viewportHeight: 288, translateY: 0 };
  const reached = model.resolveVerticalGesture({
    startLevel: 1, deltaY: 24, velocityY: 0, visuals,
    fromVisual: visuals[1], currentVisual: current, rows: 1,
  });
  assert.equal(reached.targetLevel, 2, '24px adjacent expansion does not still require the old 44px');
  const pulledBack = model.resolveVerticalGesture({
    startLevel: 1, deltaY: -60, velocityY: 0, visuals,
    fromVisual: { rowHeight: 46, viewportHeight: 276, translateY: 0 }, currentVisual: visuals[1], rows: 1,
  });
  assert.equal(pulledBack.targetLevel, 1, 'returning to the original stable level cancels rather than advancing backward');

  const equalViewport = [visuals[0],
    { rowHeight: 44, viewportHeight: 100, translateY: 0 },
    { rowHeight: 56, viewportHeight: 100, translateY: 0 }];
  assert.equal(model.adjacentGeometryDistance(equalViewport[1], equalViewport[2], 5), 60);
  const fallback = model.resolveVerticalGesture({
    startLevel: 1, deltaY: 30, velocityY: 0, visuals: equalViewport,
    fromVisual: equalViewport[1], currentVisual: { rowHeight: 50, viewportHeight: 100, translateY: 0 }, rows: 5,
  });
  assert.equal(fallback.targetLevel, 2, 'row spacing resolves a zero viewport-height delta');
  assert.equal(model.nearestVisualLevel(visuals, { rowHeight: 46, viewportHeight: 270, translateY: 0 }, 1), 1);
  assert.ok(model.snapDuration(visuals[1], visuals[2], visuals[1], 1) >= 140);
  assert.ok(model.snapDuration(visuals[1], visuals[2], visuals[1], 1) <= 220);
  assert.equal(model.visualProgress(visuals[1], visuals[2], current, 1), 1);
});

test('handle taps cycle 0 → 1 → 2 → 1 → 0 and remember the last direction', () => {
  let level = 0;
  let direction = 1;
  const levels = [];
  for (let index = 0; index < 5; index++) {
    const next = model.toggleLevel(level, direction);
    levels.push(next.level);
    level = next.level;
    direction = next.direction;
  }
  assert.deepEqual(levels, [1, 2, 1, 0, 1]);
  assert.equal(model.toggleLevel(1, 1).level, 2);
  assert.equal(model.toggleLevel(1, -1).level, 0);
});

test('axis lock requires a clear dominant direction before switching gesture type', () => {
  assert.equal(model.gestureDirection(5, -5), null);
  assert.equal(model.gestureDirection(10, 0), 'horizontal');
  assert.equal(model.gestureDirection(0, 10), 'vertical');
  assert.equal(model.gestureDirection(10, 8), null);
  assert.equal(model.gestureDirection(13, 10), 'horizontal');
  assert.equal(model.gestureDirection(10, 13), 'vertical');
  assert.equal(model.gestureDirection(-40, 4), 'horizontal');
  assert.equal(model.gestureDirection(4, -40), 'vertical');
});

test('horizontal swipes resolve to one week or month step and short drags bounce', () => {
  assert.equal(model.resolveHorizontalSwipe({ deltaX: -50 }), 1);
  assert.equal(model.resolveHorizontalSwipe({ deltaX: 50 }), -1);
  assert.equal(model.resolveHorizontalSwipe({ deltaX: -20, velocityX: -0.5 }), 1);
  assert.equal(model.resolveHorizontalSwipe({ deltaX: -15, velocityX: -0.5 }), 0);
  assert.equal(model.resolveHorizontalSwipe({ deltaX: -20, velocityX: 0 }), 0);
  assert.equal(model.resolveHorizontalSwipe({ deltaX: 0 }), 0);
});

test('visible month weeks preserve the shared 42-cell contract and expose only intersecting weeks', () => {
  assert.equal(dates.monthGrid(2026, 12).length, 42);
  for (const [month, rowCount, lastDate] of [
    ['2021-02', 4, '2021-02-28'],
    ['2026-12', 5, '2027-01-03'],
    ['2026-03', 6, '2026-04-05'],
  ]) {
    const derived = model.visibleMonthWeeks(month);
    assert.equal(derived.rowCount, rowCount);
    assert.equal(derived.weeks.length, rowCount);
    assert.ok(derived.weeks.every(week => week.length === 7 && week.some(day => day.inMonth)));
    assert.equal(derived.weeks.at(-1).at(-1).date, lastDate);
    assert.strictEqual(model.visibleMonthWeeks(month), derived, 'row geometry is cached and reused');
  }
  assert.equal(model.visibleMonthWeeks('2026-12').weeks.flat().some(day => day.date === '2027-01-05'), false);
  assert.equal(model.rowIndexOfDate('2027-01-05', '2026-12'), -1);

  const gridDates = ['2026-12-01', '2026-12-08', '2026-12-15', '2026-12-22', '2026-12-29'];
  gridDates.forEach((selected, row) => {
    assert.equal(model.rowIndexOfDate(selected, '2026-12'), row);
    const anchor = model.collapseAnchor(selected);
    assert.equal(anchor.month, selected.slice(0, 7));
    assert.equal(anchor.rowIndex, row);
    const visual = model.calendarVisual(DAY_CALENDAR_LEVEL.WEEK, {
      rowIndex: anchor.rowIndex, rowHeightCompact: 44, rows: 5,
    });
    assert.equal(visual.translateY, -row * 44);
    assert.equal(visual.viewportHeight, 44);
    assert.equal(visual.rowHeight, 44);
  });
  assert.equal(model.collapseAnchor('2027-01-05').month, '2027-01');
  assert.equal(model.rowIndexOfDate('2026-12-31', '2027-01'), 0);
  assert.equal(model.gridMonthForLevel(DAY_CALENDAR_LEVEL.WEEK, '2026-12-31', '2026-09'), '2026-12');
  assert.equal(model.gridMonthForLevel(DAY_CALENDAR_LEVEL.MONTH_COMPACT, '2026-12-31', '2026-09'), '2026-09');
  assert.equal(model.gridMonthForLevel(DAY_CALENDAR_LEVEL.MONTH_OCCUPANCY, '2026-12-31', '2026-09'), '2026-09');
});

test('browsing months leaves the selected date untouched while week navigation moves seven days', () => {
  const monthStep = model.calendarNavigation(DAY_CALENDAR_LEVEL.MONTH_COMPACT, '2026-12-31', '2026-12', 1);
  assert.deepEqual(monthStep, {
    type: 'month', selectedDate: '2026-12-31', browseMonth: '2027-01', direction: 1,
  });
  const weekStep = model.calendarNavigation(DAY_CALENDAR_LEVEL.WEEK, '2026-12-31', '2026-12', 1);
  assert.deepEqual(weekStep, {
    type: 'week', selectedDate: '2027-01-07', browseMonth: '2027-01', direction: 1,
  });
  // Selecting a month-edge filler cell anchors the browse month to its real month.
  assert.deepEqual(model.selectionForCell('2027-01-03'), { selectedDate: '2027-01-03', browseMonth: '2027-01' });
  assert.deepEqual(model.selectionForCell('2026-12-20'), { selectedDate: '2026-12-20', browseMonth: '2026-12' });
  assert.deepEqual(model.todaySelection('2026-12-18'), { selectedDate: '2026-12-18', browseMonth: '2026-12' });
  assert.deepEqual(model.calendarNavigation(DAY_CALENDAR_LEVEL.MONTH_OCCUPANCY, '2026-12-18', '2026-01', -1).browseMonth, '2025-12');
});

test('month and week navigation handle year ends, leap years and supported date limits', () => {
  assert.equal(model.shiftMonthKey('2026-01', -1), '2025-12');
  assert.equal(model.shiftMonthKey('2026-12', 1), '2027-01');
  assert.equal(model.shiftMonthKey('2024-02', 1), '2024-03');
  assert.equal(model.shiftMonthKey('1900-01', -1), null);
  assert.equal(model.shiftMonthKey('9999-12', 1), null);
  assert.equal(model.shiftMonthKey('bad', 1), null);

  assert.equal(model.calendarNavigation(DAY_CALENDAR_LEVEL.MONTH_COMPACT, '2024-02-29', '2024-02', 0), null);
  assert.equal(model.calendarNavigation(DAY_CALENDAR_LEVEL.MONTH_COMPACT, '9999-12-31', '9999-12', 1), null);
  assert.equal(model.calendarNavigation(DAY_CALENDAR_LEVEL.WEEK, '1900-01-01', '1900-01', -1), null);
  assert.equal(model.calendarNavigation(DAY_CALENDAR_LEVEL.WEEK, '9999-12-31', '9999-12', 1), null);
  assert.equal(model.calendarNavigation(DAY_CALENDAR_LEVEL.WEEK, '2024-02-29', '2024-02', 1).selectedDate, '2024-03-07');
  assert.equal(model.collapseAnchor('9999-12-31').rowIndex >= 0, true);
});

test('density layout chooses eight, four or degraded based on measured space and marker bounds', () => {
  const base = {
    viewportHeight: 852, panelTop: 52, bottomOverlap: 60, regionGap: 8,
    summaryHeight: 44, listPreviewHeight: 128, chromeHeight: 100, cellWidth: 50,
    fontSize: 18, markerSize: 6, markerGap: 4, minMarkerGap: 2,
    rowHeight4: 64, rowHeight8: 76,
  };
  const roomy = model.computeOccupancyLayout(base);
  assert.equal(roomy.slotCount, 8);
  assert.equal(roomy.degraded, false);
  assert.equal(roomy.rowHeight, 76);
  assert.equal(roomy.rowHeightCompact, 52);
  assert.equal(roomy.lunarLineHeight, 14.3);
  assert.equal(roomy.markerGap, 4);
  assert.equal(roomy.dayReserve, 172);
  assert.equal(roomy.markerColumns, 4);

  const four = model.computeOccupancyLayout({ ...base, viewportHeight: 740, panelTop: 40, bottomOverlap: 40, regionGap: 0 });
  assert.equal(four.availableHeight, 660);
  assert.equal(four.dayReserve, 172);
  assert.equal(four.calendarBudget, 488);
  assert.equal(four.required4, 484);
  assert.equal(four.required8, 556);
  assert.equal(four.slotCount, 4);
  assert.equal(four.degraded, false);
  assert.equal(four.rowHeight, 64);

  const short = model.computeOccupancyLayout({ ...base, viewportHeight: 360, panelTop: 40, bottomOverlap: 40, regionGap: 0 });
  assert.equal(short.dayReserve >= 168, true);
  assert.equal(short.slotCount, 4);
  assert.equal(short.degraded, true);
  assert.ok(short.gridBudget < short.required4 - short.chromeHeight);

  // At 320px the four-column marker row fits only after shrinking the gap to 2px.
  const narrow = model.computeOccupancyLayout({ ...base, cellWidth: 41.14 });
  assert.equal(narrow.markerGap, 2);
  assert.equal(narrow.markersFitWidth, true);
  assert.equal(narrow.slotCount, 8);
  const tooNarrow = model.computeOccupancyLayout({ ...base, cellWidth: 39 });
  assert.equal(tooNarrow.markersFitWidth, true);
  assert.equal(tooNarrow.slotCount, 4);
  assert.equal(tooNarrow.markerColumns, 2);
  assert.equal(tooNarrow.markerRows, 2);
  assert.equal(tooNarrow.degraded, false, 'horizontal pressure uses 4-slot 2×2 rather than vertical degradation');
  assert.ok(tooNarrow.rowHeight4 >= 76, 'the lunar line and second 2×2 marker row are included in height');
});

test('layout re-measures enlarged fonts and agenda preview without relying on event counts', () => {
  const metrics = { availableHeight: 700, chromeHeight: 100, cellWidth: 50, summaryHeight: 44, listPreviewHeight: 128, fontSize: 18 };
  const normal = model.computeOccupancyLayout(metrics);
  const large = model.computeOccupancyLayout({ ...metrics, fontSize: 28 });
  assert.ok(large.rowHeight8 > normal.rowHeight8);
  assert.ok(large.rowHeightCompact >= normal.rowHeightCompact);
  const measured = model.computeOccupancyLayout({ ...metrics, measuredDateRowHeight: 34 });
  assert.ok(measured.rowHeight8 > normal.rowHeight8, 'measured date row feeds the row budget without a today/all-day middle placeholder');
  assert.equal(measured.rowHeightCompact, 61, 'compact rows reserve both the enlarged date row and lunar line');
  const largeLunar = model.computeOccupancyLayout({ ...metrics, lunarFontSize: 22 });
  assert.ok(largeLunar.rowHeightCompact > normal.rowHeightCompact, 'enlarged lunar text grows compact rows');
  assert.ok(largeLunar.rowHeight8 > normal.rowHeight8, 'enlarged lunar text cannot overlap occupancy markers');
  const measuredLunar = model.computeOccupancyLayout({ ...metrics, measuredLunarRowHeight: 28 });
  assert.ok(measuredLunar.rowHeight8 > normal.rowHeight8, 'actual lunar line height participates in density decisions');
  const summary = model.computeOccupancyLayout({ ...metrics, availableHeight: 300, summaryHeight: 82, listPreviewHeight: 140 });
  assert.equal(summary.dayReserve, 222);
  assert.equal(summary.calendarBudget, 78);
  assert.equal(summary.degraded, true);
  // The decision function has no event input; only measured space/metrics matter.
  assert.equal(model.computeOccupancyLayout({ ...metrics, availableHeight: 400 }).slotCount, 4);
  assert.equal(model.computeOccupancyLayout({ ...metrics, availableHeight: 400 }).slotCount, 4);
});

test('upgrade hysteresis avoids chatter at the 4/8 boundary while degradation is immediate', () => {
  const base = { chromeHeight: 100, cellWidth: 50, rowHeight4: 64, rowHeight8: 76, summaryHeight: 44, listPreviewHeight: 128, availableHeight: 0 };
  // availableHeight 728 → reserve 172 → calendarBudget 556.
  // An existing 8 layout still fits; a 4 layout needs an additional 8px
  // upgrade margin before switching up.
  assert.equal(model.computeOccupancyLayout({ ...base, availableHeight: 728, currentSlotCount: 8 }).slotCount, 8);
  assert.equal(model.computeOccupancyLayout({ ...base, availableHeight: 728, currentSlotCount: 4 }).slotCount, 4);
  assert.equal(model.computeOccupancyLayout({ ...base, availableHeight: 736, currentSlotCount: 4 }).slotCount, 8);
  // Four pixels below required8 forces an immediate downgrade even from 8.
  assert.equal(model.computeOccupancyLayout({ ...base, availableHeight: 724, currentSlotCount: 8 }).slotCount, 4);
});

test('calendar visual keeps thirty-six or six rows readable and scrolls only in the degraded budget', () => {
  const compact = model.calendarVisual(DAY_CALENDAR_LEVEL.MONTH_COMPACT, {
    rowHeightCompact: 46, rowHeightOccupancy: 60, gridViewportHeight: 300,
  });
  assert.equal(compact.viewportHeight, 276);
  assert.equal(compact.scrollable, false);
  const occupancy = model.calendarVisual(DAY_CALENDAR_LEVEL.MONTH_OCCUPANCY, {
    rowHeightCompact: 46, rowHeightOccupancy: 60, gridViewportHeight: 300,
  });
  assert.equal(occupancy.viewportHeight, 360);
  assert.equal(occupancy.scrollable, false);
  const degradedOccupancy = model.calendarVisual(DAY_CALENDAR_LEVEL.MONTH_OCCUPANCY, {
    rowHeightCompact: 46, rowHeightOccupancy: 60, degraded: true, gridViewportHeight: 100,
  });
  assert.equal(degradedOccupancy.viewportHeight, 100);
  assert.equal(degradedOccupancy.scrollable, true);
  assert.equal(degradedOccupancy.rowHeight, 60);
  const degradedCompact = model.calendarVisual(DAY_CALENDAR_LEVEL.MONTH_COMPACT, {
    rowHeightCompact: 46, rowHeightOccupancy: 60, degraded: true, gridViewportHeight: 100,
  });
  assert.equal(degradedCompact.viewportHeight, 100);
  assert.equal(degradedCompact.scrollable, true);
  const zeroBudget = model.calendarVisual(DAY_CALENDAR_LEVEL.MONTH_COMPACT, {
    rowHeightCompact: 44, rowHeightOccupancy: 56, degraded: true, gridViewportHeight: 0, rows: 5,
  });
  assert.equal(zeroBudget.viewportHeight, 44, 'zero remaining budget still keeps one readable week instead of expanding under the nav');
  assert.equal(zeroBudget.scrollable, true);
  const week = model.calendarVisual(DAY_CALENDAR_LEVEL.WEEK, { rowIndex: 3, rowHeightCompact: 46, degraded: true });
  assert.equal(week.viewportHeight, 46);
  assert.equal(week.translateY, -138);
  assert.equal(week.scrollable, false);
});

test('fullscreen budget removes agenda reserve and fills each actual 4/5/6-week month', () => {
  for (const [month, rows] of [['2021-02', 4], ['2026-12', 5], ['2026-08', 6]]) {
    assert.equal(model.visibleMonthWeeks(month).rowCount, rows);
    const metrics = {
      availableHeight: 720, regionGap: 16, chromeHeight: 100, cellWidth: 50,
      summaryHeight: 44, listPreviewHeight: 128, rows,
    };
    const normal = model.computeOccupancyLayout(metrics);
    const legacyDefault = model.computeOccupancyLayout({ ...metrics, reserveAgenda: true, fillAvailable: false });
    assert.deepEqual(normal, legacyDefault, 'the explicit normal options retain the legacy budget');
    assert.equal(normal.dayReserve, 172);
    assert.equal(normal.agendaGap, 16);

    const full = model.computeOccupancyLayout({ ...metrics, reserveAgenda: false, fillAvailable: true });
    assert.equal(full.availableHeight, 720);
    assert.equal(full.summaryHeight, 0);
    assert.equal(full.listPreviewHeight, 0);
    assert.equal(full.dayReserve, 0);
    assert.equal(full.agendaGap, 0);
    assert.equal(full.gridBudget, 620);
    assert.equal(full.rowHeight, Math.max(full.minimumRowHeight, 620 / rows));
    const visual = model.calendarVisual(DAY_CALENDAR_LEVEL.MONTH_OCCUPANCY, {
      rowHeightCompact: full.rowHeightCompact,
      rowHeightOccupancy: full.rowHeight,
      degraded: full.degraded,
      gridViewportHeight: full.gridBudget,
      fillAvailable: full.fillAvailable,
      agendaGap: full.agendaGap,
      rows,
    });
    assert.equal(visual.viewportHeight, 620);
    assert.equal(visual.agendaGap, 0);
    assert.equal(visual.scrollable, false);
    assert.ok(Math.abs(visual.rowHeight * rows - visual.viewportHeight) < 1e-9,
      `${month}: fractional row heights fill the grid without a rounded leftover row`);
  }
});

test('fullscreen short screens preserve minimum readable rows and scroll only the date grid', () => {
  const full = model.computeOccupancyLayout({
    availableHeight: 180, chromeHeight: 100, cellWidth: 50,
    summaryHeight: 44, listPreviewHeight: 128, rows: 6,
    reserveAgenda: false, fillAvailable: true,
  });
  assert.equal(full.gridBudget, 80);
  assert.equal(full.dayReserve, 0);
  assert.equal(full.degraded, true);
  assert.equal(full.rowHeight, full.minimumRowHeight);
  const visual = model.calendarVisual(DAY_CALENDAR_LEVEL.MONTH_OCCUPANCY, {
    rowHeightCompact: full.rowHeightCompact,
    rowHeightOccupancy: full.rowHeight,
    degraded: full.degraded,
    gridViewportHeight: full.gridBudget,
    fillAvailable: true,
    rows: 6,
  });
  assert.equal(visual.viewportHeight, 80);
  assert.equal(visual.scrollable, true);
  assert.ok(visual.rowHeight * 6 > visual.viewportHeight);

  const zero = model.calendarVisual(DAY_CALENDAR_LEVEL.MONTH_OCCUPANCY, {
    rowHeightCompact: 52, rowHeightOccupancy: 76, degraded: true,
    gridViewportHeight: 0, fillAvailable: true, rows: 6,
  });
  assert.equal(zero.viewportHeight, 0, 'an exhausted fullscreen budget never pushes the handle below navigation');
  assert.equal(zero.rowHeight, 76);
  assert.equal(zero.scrollable, true);
});

test('agenda gap is a continuous geometry axis even when all other stop geometry matches', () => {
  const visuals = [
    { rowHeight: 52, viewportHeight: 52, agendaGap: 16, translateY: 0, markerOpacity: 0 },
    { rowHeight: 52, viewportHeight: 260, agendaGap: 16, translateY: 0, markerOpacity: 0 },
    { rowHeight: 52, viewportHeight: 260, agendaGap: 0, translateY: 0, markerOpacity: 1 },
  ];
  assert.deepEqual(model.calendarStops(visuals, 5), [0, 208, 224]);
  const middle = model.calendarVisualAtPosition(visuals, 216, 5);
  assert.equal(middle.agendaGap, 8);
  assert.equal(middle.markerOpacity, 0.5);
  assert.equal(model.calendarPositionForVisual(visuals, middle, 5), 216);
});

test('gesture constants are centralized for device tuning', () => {
  assert.equal(DAY_GESTURE.DIRECTION_THRESHOLD, 10);
  assert.equal(DAY_GESTURE.DISTANCE_RATIO, 0.35);
  assert.equal(DAY_GESTURE.SWITCH_DISTANCE_MIN, 20);
  assert.equal(DAY_GESTURE.SWITCH_DISTANCE_MAX, 80);
  assert.equal(DAY_GESTURE.FLING_DISTANCE, 16);
  assert.equal(DAY_GESTURE.FLING_VELOCITY, 0.45);
  assert.ok(DAY_GESTURE.VELOCITY_WINDOW >= 60 && DAY_GESTURE.VELOCITY_WINDOW <= 100);
  assert.equal(DAY_GESTURE.SNAP_DURATION_MIN, 140);
  assert.equal(DAY_GESTURE.SNAP_DURATION_MAX, 220);
});
