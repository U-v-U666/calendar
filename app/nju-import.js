(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  let catalog = null;
  let preview = null;
  let busy = false;
  let committing = false;
  let initializedPeriods = false;

  function controls() {
    const ready = Boolean(catalog?.semesters.length);
    $('nju-options').disabled = busy || !ready;
    $('nju-preview').disabled = busy || !ready;
    $('nju-login').disabled = busy;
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
    $('nju-start').value = semester?.startDate || '';
    invalidate();
  }

  function showState(state) {
    catalog = state;
    $('nju-status').textContent = state.message;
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
      $('nju-start').value = state.semesters.find(item => item.id === selected)?.startDate || '';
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
    controls();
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

  window.calender.onNjuState(showState);
  $('import-nju').addEventListener('click', async () => {
    invalidate();
    $('nju-dialog').showModal();
    try {
      const result = await window.calender.njuStatus();
      if (!result.ok) throw new Error(result.error);
      showState(result.state);
      if (!result.state.semesters.length) {
        const opened = await window.calender.njuOpen();
        if (!opened.ok) throw new Error(opened.error);
        showState(opened.state);
      }
    } catch (error) { $('nju-error').textContent = error.message; }
  });
  $('nju-login').addEventListener('click', async () => {
    invalidate();
    const result = await window.calender.njuOpen();
    if (result.ok) showState(result.state); else $('nju-error').textContent = result.error;
  });
  $('nju-refresh').addEventListener('click', async () => {
    invalidate(); busy = true; controls();
    try {
      const result = await window.calender.njuCatalog();
      if (!result.ok) throw new Error(result.error);
      showState(result.state);
    } catch (error) { $('nju-status').textContent = '课表读取未完成，请检查登录状态后重试。'; $('nju-error').textContent = error.message; }
    finally { busy = false; controls(); }
  });
  $('nju-semester').addEventListener('change', selectSemester);
  $('nju-options').addEventListener('input', invalidate);
  $('nju-form').addEventListener('submit', async event => {
    event.preventDefault();
    invalidate(); busy = true; controls();
    $('nju-status').textContent = '正在读取所选学期课表…';
    try {
      const periods = Array.from($('nju-periods').children).map(row => Array.from(row.querySelectorAll('input')).map(input => input.value.trim()));
      const result = await window.calender.njuPreview({
        semesterId: $('nju-semester').value, startDate: $('nju-start').value,
        periods, replace: $('nju-replace').checked,
      });
      if (!result.ok) throw new Error(result.error);
      if (!$('nju-dialog').open) return;
      renderPreview(result);
      $('nju-status').textContent = '请核对课程日期、时间和地点，再确认导入。';
    } catch (error) { $('nju-status').textContent = '课表读取未完成，请检查登录状态后重试。'; $('nju-error').textContent = error.message; }
    finally { busy = false; controls(); }
  });
  $('nju-commit').addEventListener('click', async () => {
    if (!preview) return;
    busy = committing = true; controls();
    $('nju-error').textContent = '';
    try {
      const result = await window.calender.njuCommit(preview.token);
      if (!result.ok) throw new Error(result.error);
      $('nju-dialog').close();
      document.dispatchEvent(new CustomEvent('calender:courses-imported', { detail: result }));
    } catch (error) { preview = null; $('nju-error').textContent = error.message; }
    finally { busy = committing = false; controls(); }
  });
  $('nju-cancel').addEventListener('click', () => $('nju-dialog').close());
  $('nju-dialog').addEventListener('cancel', event => { if (committing) event.preventDefault(); });
  $('nju-dialog').addEventListener('close', () => { preview = null; window.calender.njuCancel(); });
})();
