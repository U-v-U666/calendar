(() => {
  let revision;
  let pending = false;
  const refresh = () => {
    if (!pending || document.querySelector('dialog[open]')) return;
    document.dispatchEvent(new Event('calender:preview-reload'));
    location.reload();
  };
  const events = new EventSource('/__preview_events');
  events.onmessage = event => {
    const update = JSON.parse(event.data);
    if (revision !== undefined && update.revision !== revision) { pending = true; refresh(); }
    revision = update.revision;
  };
  // Do not discard a form while the user is typing.
  document.addEventListener('close', refresh, true);
})();
