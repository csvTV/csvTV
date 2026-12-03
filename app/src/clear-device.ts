import { restorableTables } from './dropbox-backup.ts';
import { unsyncedCount } from './dropbox-sync.ts';
import { prepareExport } from './export-data.ts';
import { openPersonalDialog } from './personal-dialog.ts';
import { downloadLinks, releaseLinks } from './recovery-downloads.ts';
import type { RecoveryActions } from './recovery-screen.ts';
import type { ScreenContext } from './screen-context.ts';
import { StaleSnapshotError } from './storage.ts';

export function mountClearDevice(root: HTMLElement, ctx: ScreenContext, actions: RecoveryActions) {
  const doc = root.ownerDocument, store = ctx.service.store;
  const button = (label: string, click: () => void) => {
    const node = doc.createElement('button'); node.type = 'button'; node.textContent = label; node.onclick = click; return node;
  };
  const nodes = (tag: string, label: string) => { const node = doc.createElement(tag); node.textContent = label; return node; };
  const erase = doc.createElement('button'), result = doc.createElement('p');
  const wait = nodes('p', 'Waiting for Dropbox to finish before you can clear this device.');
  wait.setAttribute('role', 'status'); wait.dataset.deviceWait = '';
  erase.type = 'button'; erase.dataset.clearDevice = ''; erase.textContent = 'Clear this device…';
  result.setAttribute('role','status'); result.dataset.deviceResult = '';
  const controls = root.querySelector('.offline-actions') ?? root;
  controls.append(erase);
  root.append(wait, result);
  let erasePending = false, alive = true, closeDialog: (()=>void)|undefined, refreshDialog: (()=>void)|undefined;
  const refresh = () => {
    erase.disabled = erasePending || store.role !== 'writer' || actions.busy;
    wait.hidden = erasePending || store.role !== 'writer' || !actions.busy;
    refreshDialog?.();
  };
  const showError = (error: unknown) => { if (alive) result.textContent = error instanceof StaleSnapshotError
    ? 'The record or Dropbox sign-in changed. Open Clear this device again to review it.' : error instanceof Error && error.name === 'Error' &&
    error.message.length < 180 ? error.message : 'Could not clear this device. Review the record and try again.'; };
  erase.onclick = async () => {
    if (actions.busy || erasePending || erase.disabled) return;
    erase.disabled = erasePending = true;
    result.textContent = '';
    let ownDialog: ReturnType<typeof openPersonalDialog> | undefined;
    const events = new AbortController();
    try {
      const s = await store.snapshot(), changes = restorableTables.map(t => unsyncedCount(s, t));
      if (!alive) return;
      const panel = openPersonalDialog(root, 'Clear this device?', () => {
        events.abort();
        if (ownDialog) releaseLinks(ownDialog.body);
        if (closeDialog === ownDialog?.close) { closeDialog = undefined; refreshDialog = undefined; }
        erasePending = false;
        refresh();
        return alive && !erase.disabled ? erase : null;
      });
      ownDialog = panel;
      closeDialog = panel.close;
      panel.body.className = 'clear-device-review';
      const total = changes.reduce<number>((n, v) => n + (v ?? 0), 0);
      panel.body.append(nodes('p', (changes.includes(null) ? 'Some unsynced changes cannot be counted.' :
        total + (total === 1 ? ' unsynced change.' : ' unsynced changes.')) + ' Clearing removes this device’s record, settings and sign-in. Dropbox files stay in your account. On a shared browser, also sign out of dropbox.com.'));
      const pending = Object.values(s.sync).some(file => file?.pending);
      if (pending) panel.body.append(nodes('p', 'An upload with an unknown outcome may have arrived or may still arrive in Dropbox.'));
      let preparing = !(ctx.service.environment.now() < (s.local.dropboxSession?.signInDeadline ?? 0)) ||
        !ctx.service.environment.online() || pending || total > 0 || changes.includes(null);
      let saving = false, wasBusy = false, checked = false, check = 0;
      const status = nodes('p', ''); status.setAttribute('role', 'status');
      const confirm = button('Clear this device', () => void (async () => {
        if (saving || !alive || !panel.dialog.open || confirm.disabled) return;
        if (actions.busy || store.role !== 'writer') { await checkReview(); return; }
        saving = confirm.disabled = true;
        panel.setSaving(true, 'Clearing this device…');
        try { await actions.erase(s.revision); ctx.clearUndo(); result.textContent = 'Device data erased.'; }
        catch (error) { showError(error); }
        finally { panel.close(); }
      })());
      function updateControls() {
        confirm.disabled = saving || wasBusy || preparing || !checked;
        const message = wasBusy ? 'Waiting for Dropbox to finish…' : preparing ? 'Preparing backup downloads…' :
          checked ? '' : 'Checking the record…';
        if (status.textContent !== message) status.textContent = message;
        status.hidden = !message;
      }
      async function checkReview() {
        if (saving || !alive || !panel.dialog.open) return;
        const id = ++check;
        checked = false;
        try {
          if (store.role !== 'writer') throw new Error('Open Settings in the active csvTV tab to clear this device.');
          wasBusy = actions.busy;
          updateControls();
          if (wasBusy) return;
          const state = await store.dropboxState();
          if (id !== check || !alive || !panel.dialog.open) return;
          if (state.revision !== s.revision || state.accountId !== (s.local.syncAccountId ?? null) ||
              state.session?.accountId !== s.local.dropboxSession?.accountId ||
              state.session?.instanceId !== s.local.dropboxSession?.instanceId) throw new StaleSnapshotError();
          checked = true;
          updateControls();
        } catch (error) {
          if (id !== check || !alive || !panel.dialog.open) return;
          showError(error); panel.close();
        }
      }
      refreshDialog = () => { if (wasBusy !== actions.busy) void checkReview(); };
      for (const event of ['recordchange', 'dropboxchange', 'rolechange']) {
        store.addEventListener(event, checkReview, {signal:events.signal});
      }
      confirm.className = 'destructive';
      confirm.disabled = true;
      const buttons = doc.createElement('div');
      buttons.className = 'actions';
      buttons.append(button('Cancel', panel.close), confirm);
      panel.body.append(status, buttons);
      void checkReview();
      if (preparing && panel.dialog.open) {
        const backup = await prepareExport(ctx.service, 'record', events.signal);
        if (!alive || !panel.dialog.open) return;
        status.before(nodes('p', 'Download the current record before erasing.'), downloadLinks(doc, backup.files));
        preparing = false;
        updateControls();
      }
    } catch (error) {
      if (!alive || (ownDialog && !ownDialog.dialog.open)) return;
      if (ownDialog) ownDialog.close();
      else { erasePending = false; erase.disabled = store.role !== 'writer' || actions.busy; }
      showError(error);
    }
  };

  actions.changed.addEventListener('change',refresh);
  refresh();
  return {refresh, dispose() { alive = false; closeDialog?.(); actions.changed.removeEventListener('change',refresh); }};
}
