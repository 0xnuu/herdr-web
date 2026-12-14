import { RuntimeEventScheduler } from './core/events.js';
import { initShell, initToast, updateConnection } from './core/shell.js';
import { runtimeStore } from './core/store.js';
import { initFiles, loadFiles } from './files/index.js';
import { refreshSystem } from './settings/index.js';
import { initComposer, syncComposer } from './runtime/composer.js';
import { initCreateDialog } from './runtime/create-dialog.js';
import { loadTranscript, showNoSelection } from './runtime/transcript.js';
import { initTerminalPanel } from './runtime/terminal-panel.js';
import { currentPane, initWorkspaceView, renderWorkspaceSnapshot } from './runtime/workspace-view.js';
import { findSystemShellPane } from './runtime/backend-panel.js';

function applySnapshot(snapshot) {
  const systemPane = findSystemShellPane(snapshot);
  if (systemPane?.id) runtimeStore.setState({ systemShellPaneId: systemPane.id });
  renderWorkspaceSnapshot(snapshot);
  updateConnection(runtimeStore.getState());
}

const scheduler = new RuntimeEventScheduler({
  onSnapshot: applySnapshot,
  onEvent(event) {
    const selected = currentPane();
    if (event.type === 'transcript.changed' && selected && event.resource_id === selected.id) {
      loadTranscript(selected, { quiet: true });
      return;
    }
    if (event.type.startsWith('pane.') || event.type.startsWith('runtime.') || event.type === 'agent.status_changed') {
      scheduler.revalidate('event-detail');
    }
  },
  onError() { updateConnection(runtimeStore.getState()); },
});

async function refreshRuntime() {
  return scheduler.revalidate('manual');
}

initToast();
initShell();
initFiles();
initWorkspaceView({
  onSelected(pane, options) {
    if (pane) loadTranscript(pane, options);
    else showNoSelection();
    syncComposer();
  },
  onRefresh: refreshRuntime,
});
initComposer({
  getPane: currentPane,
  onSent: pane => setTimeout(() => loadTranscript(pane, { quiet: true }), 500),
});
initCreateDialog({
  onCompleted: async result => {
    await refreshRuntime();
    if (result?.pane) await loadTranscript(result.pane);
  },
});
initTerminalPanel({
  getPane: currentPane,
  onRefreshSnapshot: async () => {
    await refreshRuntime();
    return runtimeStore.getState().snapshot;
  },
});

document.addEventListener('app:panel', event => {
  if (event.detail?.name === 'files') loadFiles();
  if (event.detail?.name === 'system') refreshSystem();
});

runtimeStore.subscribe(updateConnection);
scheduler.start();

window.addEventListener('pagehide', () => scheduler.stop(), { once: true });
