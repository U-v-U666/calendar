(function (root) {
  function mount(api) {
    const section = document.getElementById('cloud-sync-settings');
    if (!section) return;
    section.innerHTML = `<h2>坚果云自动同步</h2>
      <p>同步日程、任务、特殊日及分类。应用打开时每 45 秒检查更新，离线修改会在联网后补传。</p>
      <form id="cloud-sync-form" class="cloud-sync-form">
        <label class="cloud-sync-enable"><input id="cloud-sync-enabled" type="checkbox">启用自动同步</label>
        <label>坚果云账号<input id="cloud-sync-username" type="text" autocomplete="username" maxlength="200" placeholder="注册坚果云的邮箱"></label>
        <label>第三方应用密码<input id="cloud-sync-password" type="password" autocomplete="new-password" maxlength="1000" placeholder="在坚果云安全选项中生成"></label>
        <label>同步目录<input id="cloud-sync-folder" type="text" value="CalenderSync" maxlength="160" spellcheck="false"></label>
        <p>两端填写同一个账号和目录。密码只保存在本机；已有密码时可留空。修改账号或目录会重新合并当前本地数据。</p>
        <div class="cloud-sync-actions"><button id="cloud-sync-save" type="submit">保存配置</button><button id="cloud-sync-now" type="button">立即同步</button></div>
      </form><p id="cloud-sync-status" role="status" aria-live="polite">正在读取同步配置…</p>
      <div id="cloud-sync-conflicts"></div>`;
    const $ = id => document.getElementById(id);
    let current, conflictKey = '', submitting = false;
    function paint(state, fill = false) {
      current = state;
      const config = state.config || {};
      if (fill) {
        $('cloud-sync-enabled').checked = !!config.enabled;
        $('cloud-sync-username').value = config.username || '';
        $('cloud-sync-folder').value = config.folder || 'CalenderSync';
        $('cloud-sync-password').value = '';
        $('cloud-sync-password').placeholder = config.hasPassword ? '已安全保存，留空保持原密码' : '在坚果云安全选项中生成';
      }
      const phases = { disabled: '自动同步未启用', waiting: '等待自动同步', syncing: '正在与坚果云同步…', idle: '已同步', error: state.error || '同步失败，将自动重试' };
      let label = phases[state.phase] || '等待同步';
      if (state.lastSuccess) label += ` · 上次成功：${new Date(state.lastSuccess).toLocaleString()}`;
      if (state.conflicts?.length) label += ` · ${state.conflicts.length} 项冲突待选择`;
      $('cloud-sync-status').textContent = state.available === false ? '浏览器预览不连接坚果云。请在 Windows 应用或安卓安装包中配置。' : label;
      $('cloud-sync-now').disabled = submitting || !config.enabled || state.phase === 'syncing' || state.available === false;
      $('cloud-sync-save').disabled = submitting || state.available === false;
      if (state.available === false) for (const input of section.querySelectorAll('input')) input.disabled = true;
      const signature = JSON.stringify(state.conflicts || []);
      if (signature === conflictKey) return;
      conflictKey = signature;
      const container = $('cloud-sync-conflicts'); container.replaceChildren();
      const labels = { tasks: '任务', events: '日程', countdowns: '特殊日', taskCategories: '任务分类', eventCategories: '日程种类' };
      for (const conflict of state.conflicts || []) {
        const details = document.createElement('details'); details.className = 'cloud-sync-conflict';
        const summary = document.createElement('summary');
        const title = conflict.versions.find(version => version.value)?.value;
        summary.textContent = `${labels[conflict.kind]}冲突：${title?.title || title?.name || '已删除的记录'}`;
        details.append(summary);
        for (const [index, version] of conflict.versions.entries()) {
          const item = document.createElement('div');
          const text = document.createElement('p');
          const value = version.value;
          text.textContent = value ? `版本 ${index + 1}：${value.title || value.name} ${value.date || value.dueDate || ''} ${value.startTime || value.plannedStartTime || ''}${value.completed ? ' · 已完成' : ''}${value.color ? ' · ' + value.color : ''}` : '此版本已删除该记录';
          item.append(text);
          if (value) {
            const description = document.createElement('p');
            description.textContent = [value.location, value.notes, value.plannedDate ? `计划日期：${value.plannedDate}` : '', value.endTime ? `结束时间：${value.endTime}` : '', value.important ? '重要' : ''].filter(Boolean).join(' · ');
            item.append(description);
          }
          const button = document.createElement('button'); button.type = 'button'; button.textContent = value ? '采用此版本' : '确认删除';
          button.addEventListener('click', async () => {
            button.disabled = true;
            try { const result = await api.syncResolve({ kind: conflict.kind, id: conflict.id, vector: version.vector }); if (!result.ok) throw new Error(result.error); paint(result.state); }
            catch (error) { $('cloud-sync-status').textContent = error.message; button.disabled = false; }
          });
          item.append(button); details.append(item);
        }
        container.append(details);
      }
    }
    $('cloud-sync-form').addEventListener('submit', async event => {
      event.preventDefault(); submitting = true;
      $('cloud-sync-save').disabled = true;
      try {
        const result = await api.syncConfigure({ enabled: $('cloud-sync-enabled').checked, username: $('cloud-sync-username').value,
          password: $('cloud-sync-password').value, folder: $('cloud-sync-folder').value });
        if (!result.ok) throw new Error(result.error);
        submitting = false; paint(result.state, true);
      } catch (error) { submitting = false; $('cloud-sync-save').disabled = false; $('cloud-sync-status').textContent = error.message; }
    });
    $('cloud-sync-now').addEventListener('click', async () => {
      $('cloud-sync-now').disabled = true;
      try { const result = await api.syncNow(); if (!result.ok) throw new Error(result.error); paint(result.state); }
      catch (error) { $('cloud-sync-status').textContent = error.message; $('cloud-sync-now').disabled = false; }
    });
    api.onSyncState?.(state => paint(state));
    api.syncStatus().then(result => { if (!result.ok) throw new Error(result.error); paint(result.state, true); }).catch(error => { $('cloud-sync-status').textContent = error.message; });
    let editing;
    const observe = () => {
      const next = !!document.querySelector('dialog[open]');
      if (next !== editing) { editing = next; api.syncEditing?.(next); }
    };
    new MutationObserver(observe).observe(document.body, { attributes: true, attributeFilter: ['open'], subtree: true }); observe();
    return { paint, get state() { return current; } };
  }
  const api = { mount };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.CalenderSyncSettings = api;
})(typeof globalThis === 'undefined' ? this : globalThis);
