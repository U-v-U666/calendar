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
    constructor(id, label, normalizeDate, today, onError) {
      this.input = $(id);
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

      this.mode.addEventListener('change', () => {
        const error = this.input.closest('dialog')?.querySelector('.form-error');
        const message = '请选择公历 1900–2100 年范围内的有效日期后切换农历。';
        if (error?.textContent === message) error.textContent = '';
        if (this.mode.value === 'solar') { this.sync(); return; }
        const date = normalizeDate(this.input.value);
        if (date === null || (date && !lunar.getLunar(date))) {
          this.mode.value = 'solar';
          this.sync();
          if (error) error.textContent = message;
          else onError(message);
          this.input.focus();
          return;
        }
        this.set(date || (this.input.required ? today() : ''), 'lunar');
      });
      this.lunarButton.addEventListener('click', () => picker.open(this));
      this.sync();
    }

    set(date, mode = 'solar') {
      this.input.value = date || '';
      this.mode.value = mode === 'lunar' && (!date || lunar.getLunar(date)) ? 'lunar' : 'solar';
      this.sync();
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

  function init({ normalizeDate, today, onError }) {
    picker = new LunarPicker(today);
    for (const [id, label] of [['event-date', '日期'], ['countdown-date', '日期'], ['quick-date', '截止日期'], ['task-date', '截止日期'], ['task-plan-date', '计划日期'], ['nju-start', '第一教学周周一']]) {
      fields.set(id, new DateField(id, label, normalizeDate, today, onError));
    }
  }

  window.CalenderDateFields = {
    init,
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
