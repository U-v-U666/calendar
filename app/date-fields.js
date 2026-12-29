'use strict';

(function () {
  const lunar = window.CalenderLunar;
  const $ = id => document.getElementById(id);
  const fields = new Map();
  const calendarIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="5" width="16" height="16" rx="2"/><path d="M8 3v4m8-4v4M4 10h16"/></svg>';
  let picker;

  function option(value, label) {
    const element = document.createElement('option');
    element.value = value;
    element.textContent = label;
    return element;
  }

  const monthKey = month => `${month.month}${month.isLeapMonth ? 'L' : ''}`;

  class LunarPicker {
    constructor(today) {
      this.today = today;
      this.dialog = $('lunar-date-dialog');
      this.year = $('lunar-picker-year');
      this.month = $('lunar-picker-month');
      this.day = $('lunar-picker-day');
      const [first, last] = lunar.LUNAR_YEARS;
      this.year.replaceChildren(...Array.from({ length: last - first + 1 }, (_, index) => option(first + index, `${first + index}年`)));
      this.year.addEventListener('change', () => this.paintMonths(this.month.value, Number(this.day.value)));
      this.month.addEventListener('change', () => this.paintDays(Number(this.day.value)));
      this.day.addEventListener('change', () => this.paintEquivalent());
      $('lunar-picker-cancel').addEventListener('click', () => this.dialog.close());
      $('lunar-picker-clear').addEventListener('click', () => this.commit(''));
      $('lunar-picker-form').addEventListener('submit', event => {
        event.preventDefault();
        const date = this.selectedDate();
        if (date) this.commit(date);
      });
    }

    open(field) {
      this.field = field;
      const initial = lunar.getLunar(field.input.value) || lunar.getLunar(this.today()) || lunar.getLunar('2100-12-31');
      this.year.value = String(initial.year);
      this.paintMonths(monthKey(initial), initial.day);
      $('lunar-picker-clear').hidden = field.input.required;
      this.dialog.showModal();
      this.year.focus();
    }

    solar(month, day) {
      return lunar.getSolar({ year: Number(this.year.value), month: month.month, day, isLeapMonth: month.isLeapMonth });
    }

    paintMonths(preferred, day) {
      this.months = lunar.getMonths(Number(this.year.value)).filter(month => this.solar(month, 1) || this.solar(month, month.days));
      this.month.replaceChildren(...this.months.map(month => option(monthKey(month), month.monthName)));
      this.month.value = this.months.some(month => monthKey(month) === preferred) ? preferred :
        this.months.some(month => monthKey(month) === preferred.replace('L', '')) ? preferred.replace('L', '') : monthKey(this.months[0]);
      this.paintDays(day);
    }

    paintDays(preferred) {
      const month = this.months.find(month => monthKey(month) === this.month.value);
      const days = Array.from({ length: month.days }, (_, index) => index + 1).filter(day => this.solar(month, day));
      this.day.replaceChildren(...days.map(day => option(day, lunar.formatLunarDay(day))));
      const selected = Math.max(days[0], Math.min(days.at(-1), preferred || 1));
      this.day.value = String(selected);
      this.paintEquivalent();
    }

    selectedDate() {
      return this.solar(this.months.find(month => monthKey(month) === this.month.value), Number(this.day.value));
    }

    paintEquivalent() {
      const date = this.selectedDate();
      $('lunar-picker-equivalent').textContent = date ? `阳历 ${date}` : '';
      $('lunar-picker-save').disabled = !date;
    }

    commit(date) {
      this.field.set(date, 'lunar');
      this.field.input.dispatchEvent(new Event('input', { bubbles: true }));
      this.dialog.close();
      this.field.lunarButton.focus();
    }
  }

  class DateField {
    constructor(id, label, today, onError) {
      this.label = label;
      this.today = today;
      this.referenceDate = null;
      this.onError = onError;
      this.input = $(id);
      this.nativePicker = $(`${id}-picker`);
      this.pickerButton = document.querySelector(`[data-date-picker="${id}"]`);
      this.error = this.input.closest('dialog')?.querySelector('.form-error') || (this.input.form?.id === 'nju-form' ? $('nju-error') : null);
      this.input.maxLength = 64;
      this.solarControl = this.input.closest('.date-input') || this.input;
      this.wrapper = document.createElement('div');
      this.wrapper.className = 'date-calendar-field';
      this.solarControl.before(this.wrapper);

      this.mode = document.createElement('select');
      this.mode.id = `${id}-calendar`;
      this.mode.className = 'text-field date-calendar-mode';
      this.mode.setAttribute('aria-label', `${label}历法`);
      this.mode.append(option('solar', '阳历'), option('lunar', '农历'));
      this.mode.disabled = this.input.disabled;

      this.lunarButton = document.createElement('button');
      this.lunarButton.id = `${id}-lunar-button`;
      this.lunarButton.type = 'button';
      this.lunarButton.className = 'text-field lunar-date-button';
      this.lunarButton.setAttribute('aria-label', `选择农历${label}`);
      this.lunarButton.innerHTML = `<span></span>${calendarIcon}`;
      this.lunarButton.disabled = this.input.disabled;
      const value = document.createElement('div');
      value.className = 'date-calendar-value';
      value.append(this.solarControl, this.lunarButton);
      this.wrapper.append(this.mode, value);

      this.hint = document.createElement('span');
      this.hint.id = `${id}-hint`;
      this.hint.className = 'date-input-hint';
      this.hint.textContent = '支持 2026.12.19、12/19、明天、下周一；省略年份按今年，相对日期按系统今天计算。';
      this.hint.hidden = true;
      this.wrapper.append(this.hint);
      this.input.setAttribute('aria-describedby', this.hint.id);
      this.input.addEventListener('focus', () => {
        this.referenceDate ||= today();
        this.hint.hidden = false;
      });
      this.input.addEventListener('input', () => {
        if (!this.input.value.trim()) this.referenceDate = today();
        this.clearError();
      });
      this.input.addEventListener('blur', () => {
        this.hint.hidden = true;
        this.normalize();
      });
      this.nativePicker.addEventListener('input', () => {
        this.set(this.nativePicker.value);
        // Keep course previews in sync when the native picker changes the text field.
        this.input.dispatchEvent(new Event('input', { bubbles: true }));
      });
      this.pickerButton.addEventListener('click', () => {
        this.nativePicker.value = this.parse().date || '';
        try { this.nativePicker.showPicker(); }
        catch {
          this.input.focus();
          onError('日期选择器暂不可用，可直接输入日期。');
        }
      });
      this.mode.addEventListener('change', () => {
        this.clearError();
        if (this.mode.value === 'solar') { this.sync(); return; }
        const result = this.parse();
        const date = result.date || (this.input.required ? today() : '');
        if (result.date === null || (date && !lunar.getLunar(date))) {
          this.mode.value = 'solar';
          this.sync();
          this.showError(result.date === null ? `请输入有效的${label}。${result.error}` : '请选择公历 1900–2100 年范围内的有效日期后切换农历。');
          this.input.focus();
          return;
        }
        this.set(date, 'lunar');
      });
      this.lunarButton.addEventListener('click', () => picker.open(this));
      this.sync();
    }

    set(date, mode = 'solar') {
      this.referenceDate = null;
      this.clearError();
      this.input.value = date || '';
      this.nativePicker.value = date || '';
      this.mode.value = mode === 'lunar' && (!date || lunar.getLunar(date)) ? 'lunar' : 'solar';
      this.sync();
    }

    parse() {
      this.referenceDate ||= this.today();
      return window.CalenderDateInput.parseDateInput(this.input.value, { today: this.referenceDate });
    }

    normalize() {
      const result = this.parse();
      if (result.date !== null) {
        this.input.value = result.date;
        this.nativePicker.value = result.date;
        this.clearError();
      }
      return result;
    }

    read(label = this.label) {
      const result = this.normalize();
      if (result.date === null || (!result.date && this.input.required)) {
        const message = result.date === null ? `请输入有效的${label}。${result.error}` : `请填写${label}。`;
        this.showError(message, false);
        this.focus();
        throw new Error(message);
      }
      return result.date;
    }

    showError(message, notify = true) {
      this.lastError = message;
      this.input.setAttribute('aria-invalid', 'true');
      if (this.error) this.error.textContent = message;
      else if (notify) this.onError(message);
    }

    clearError() {
      if (this.lastError && this.error?.textContent === this.lastError) this.error.textContent = '';
      this.lastError = '';
      this.input.removeAttribute('aria-invalid');
    }

    sync() {
      const lunarMode = this.mode.value === 'lunar';
      this.solarControl.hidden = lunarMode;
      this.lunarButton.hidden = !lunarMode;
      const value = lunarMode && lunar.getLunar(this.input.value);
      const label = value ? `${value.year}年${value.monthName}${value.dayName}` : '';
      this.lunarButton.querySelector('span').textContent = label || '选择日期';
      this.lunarButton.title = label;
    }

    focus() {
      (this.mode.value === 'lunar' ? this.lunarButton : this.input).focus();
    }
  }

  function init({ today, onError }) {
    picker = new LunarPicker(today);
    for (const [id, label] of [['event-date', '日期'], ['countdown-date', '日期'], ['quick-date', '截止日期'], ['task-date', '截止日期'], ['task-plan-date', '计划日期'], ['nju-start', '第一教学周周一']]) {
      fields.set(id, new DateField(id, label, today, onError));
    }
  }

  window.CalenderDateFields = {
    init,
    read: (id, label) => fields.get(id).read(label),
    set: (id, date, mode) => fields.get(id).set(date, mode),
    calendar: id => fields.get(id).mode.value,
    focus: id => fields.get(id).focus(),
    setDisabled: (id, disabled) => {
      const field = fields.get(id);
      field.mode.disabled = disabled;
      field.lunarButton.disabled = disabled;
    },
  };
})();
