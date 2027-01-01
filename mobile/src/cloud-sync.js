import { registerPlugin } from '@capacitor/core';
import { native } from './storage.js';
import syncModule from '../../app/core/webdav-sync.cjs';
const bridge = registerPlugin('CalenderSync');
export function createCloudSync(repository, { canSync, onData }) {
  const listeners = new Set();
  let ready;
  const controller = new syncModule.WebDavSync({ repository, canSync, onData,
    settings: { load: () => bridge.getConfig(), save: input => bridge.saveConfig(input) },
    request: input => bridge.request(input),
    onStatus: state => { for (const listener of listeners) listener(state); },
  });
  const unavailable = { available: false, phase: 'disabled', config: { enabled: false, folder: 'CalenderSync' }, conflicts: [] };
  const ensureReady = () => {
    if (!ready) {
      ready = controller.start(); ready.catch(() => {});
      repository.onChange = () => controller.changed();
    }
    return ready;
  };
  const call = action => async input => {
    if (!native) return { ok: true, state: unavailable };
    try { await ensureReady(); return { ok: true, state: await action(input) }; }
    catch (error) { return { ok: false, error: error.message }; }
  };
  return {
    start() { if (native) ensureReady(); },
    changed: () => { if (native) controller.changed(); },
    resume: () => { if (native) controller.resume(); },
    syncStatus: call(() => controller.publicState()), syncConfigure: call(input => controller.configure(input)),
    syncNow: call(() => controller.sync()), syncResolve: call(input => controller.resolve(input)),
    syncEditing: editing => { if (!editing && native) controller.changed(); },
    onSyncState: listener => { listeners.add(listener); return () => listeners.delete(listener); },
  };
}
