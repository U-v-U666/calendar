(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  let catalog = null;
  let preview = null;
  let baseline = null;
  let busy = false;
  let committing = false;
  let initializedPeriods = false;
  let generation = 0;

  function setStatus(message, visible = true) {
    $('nju-status').textContent = message;
    $('nju-status').hidden = !visible || !message;
  }

  function setError(message) {
    setStatus('');
    if ($('nju-error').textContent !== message) $('nju-error').textContent = message;
  }

  function showFeedback(state) {
    if (state.phase === 'error') setError(state.message);
    else {
      $('nju-error').textContent = '';
      setStatus(state.message, state.phase === 'loading');
    }
  }

  function controls() {
    const ready = Boolean(catalog?.semesters.length);
    $('nju-options').disabled = busy || !ready;
    $('nju-preview').disabled = busy || !ready;
    $('nju-refresh').disabled = busy;
    $('nju-cancel').disabled = committing;
    $('nju-commit').disabled = busy || !preview || !['added', 'updated', 'removed'].some(key => preview.counts[key] > 0);
  }

  function invalidate() {
    preview = null;
    $('nju-preview-panel').hidden = true;
    $('nju-error').textContent = '';
    controls();
  }

  function selectSemester() {
    const semester = catalog?.semesters.find(item => item.id === $('nju-semester').value);
    window.CalenderDateFields.set('nju-start', semester?.startDate || '');
    invalidate();
  }

  function showState(state) {
    catalog = state;
    showFeedback(state);
    const previous = $('nju-semester').value;
    const selected = state.semesters.some(item => item.id === previous) ? previous :
      state.semesters.some(item => item.id === state.currentId) ? state.currentId : state.semesters[0]?.id || '';
    $('nju-semester').replaceChildren(...state.semesters.map(semester => {
      const option = document.createElement('option');
      option.value = semester.id; option.textContent = semester.label;
      return option;
    }));
    $('nju-semester').value = selected;
    if (previous !== selected || !$('nju-start').value) {
      window.CalenderDateFields.set('nju-start', state.semesters.find(item => item.id === selected)?.startDate || '');
    }
    if (!initializedPeriods) {
      $('nju-periods').replaceChildren(...state.periods.map((period, index) => {
        const row = document.createElement('div');
        row.className = 'period-row';
        const label = document.createElement('span'); label.textContent = String(index + 1);
        row.append(label);
        period.forEach((time, field) => {
          const input = document.createElement('input');
          input.type = 'text'; input.className = 'text-field'; input.value = time;
          input.maxLength = 5; input.required = true;
          input.pattern = '(?:[01]\\d|2[0-3]):[0-5]\\d';
          input.setAttribute('aria-label', `第${index + 1}节${field ? '结束' : '开始'}时间`);
          row.append(input);
        });
        return row;
      }));
      initializedPeriods = true;
    }
    baseline = {
      semester: selected,
      start: $('nju-start').value,
      periods: (state.periods || []).flat(),
      replace: true,
    };
    controls();
  }

  function restoreBaseline() {
    if (baseline) {
      $('nju-semester').value = baseline.semester;
      window.CalenderDateFields.set('nju-start', baseline.start);
      Array.from($('nju-periods').querySelectorAll('input')).forEach((input, index) => {
        if (baseline.periods[index] !== undefined) input.value = baseline.periods[index];
      });
      $('nju-replace').checked = baseline.replace;
    }
    invalidate();
    if (catalog) showFeedback(catalog);
  }

  function renderPreview(result) {
    preview = result;
    $('nju-summary').textContent = `${result.courseCount} 门课程，共 ${result.events.length} 次上课`;
    const c = result.counts;
    $('nju-counts').textContent = `新增 ${c.added} · 更新 ${c.updated} · 移除 ${c.removed} · 未变 ${c.unchanged}`;
    $('nju-replace').checked = result.replace;
    $('nju-replace-note').hidden = result.warnings.length === 0;
    $('nju-warnings').hidden = result.warnings.length === 0;
    $('nju-warning-title').textContent = `${result.warnings.length} 条安排未导入`;
    $('nju-warning-list').replaceChildren(...result.warnings.map(message => {
      const item = document.createElement('li'); item.textContent = message; return item;
    }));
    $('nju-preview-rows').replaceChildren(...result.events.slice(0, 500).map(event => {
      const row = document.createElement('tr');
      for (const value of [event.date, `${event.startTime}–${event.endTime}`, event.title, event.location]) {
        const cell = document.createElement('td'); cell.textContent = value; row.append(cell);
      }
      return row;
    }));
    $('nju-preview-limit').hidden = result.events.length <= 500;
    $('nju-preview-limit').textContent = `预览显示前 500 次上课，确认后将处理全部 ${result.events.length} 次。`;
    $('nju-preview-panel').hidden = false;
    controls();
  }

  async function enterPage() {
    const run = ++generation;
    invalidate();
    setStatus('正在读取登录状态…');
    try {
      const result = await window.calender.njuStatus();
      if (run !== generation || $('settings-page').hidden) return;
      if (!result.ok) throw new Error(result.error);
      showState(result.state);
    } catch (error) {
      if (run === generation && !$('settings-page').hidden) {
        setError(error.message);
      }
    }
  }

  function leavePage() {
    generation++;
    catalog = null;
    preview = null;
    busy = false;
    committing = false;
    invalidate();
    window.calender.njuCancel();
  }

  window.calender.onNjuState(showState);
  document.addEventListener('calender:page-changed', event => {
    const { page, previous } = event.detail;
    if (page === 'settings' && previous !== 'settings') enterPage();
    else if (previous === 'settings' && page !== 'settings') leavePage();
  });
  $('nju-refresh').addEventListener('click', async () => {
    const run = generation;
    invalidate(); busy = true; controls();
    try {
      const result = await window.calender.njuCatalog();
      if (run !== generation || $('settings-page').hidden) return;
      if (!result.ok) throw new Error(result.error);
      showState(result.state);
    } catch (error) { if (run === generation && !$('settings-page').hidden) setError(error.message); }
    finally { busy = false; controls(); }
  });
  $('nju-semester').addEventListener('change', selectSemester);
  $('nju-options').addEventListener('input', invalidate);
  $('nju-form').addEventListener('submit', async event => {
    event.preventDefault();
    const run = generation;
    invalidate();
    try {
      const startDate = window.CalenderDateFields.read('nju-start');
      busy = true; controls();
      setStatus('正在读取课表…');
      const periods = Array.from($('nju-periods').children).map(row => Array.from(row.querySelectorAll('input')).map(input => input.value.trim()));
      const result = await window.calender.njuPreview({
        semesterId: $('nju-semester').value, startDate,
        periods, replace: $('nju-replace').checked,
      });
      if (run !== generation || $('settings-page').hidden) return;
      if (!result.ok) throw new Error(result.error);
      renderPreview(result);
      setStatus('');
    } catch (error) {
      if (run === generation && !$('settings-page').hidden) {
        setError(error.message);
      }
    } finally { busy = false; controls(); }
  });
  $('nju-commit').addEventListener('click', async () => {
    if (!preview) return;
    busy = committing = true; controls();
    $('nju-error').textContent = '';
    try {
      const result = await window.calender.njuCommit(preview.token);
      if (!result.ok) throw new Error(result.error);
      preview = null;
      document.dispatchEvent(new CustomEvent('calender:courses-imported', { detail: result }));
      document.dispatchEvent(new CustomEvent('calender:settings-done'));
    } catch (error) { preview = null; setError(error.message); }
    finally { busy = committing = false; controls(); }
  });
  $('nju-cancel').addEventListener('click', () => {
    if (committing) return;
    generation++;
    window.calender.njuCancel();
    restoreBaseline();
  });
})();
