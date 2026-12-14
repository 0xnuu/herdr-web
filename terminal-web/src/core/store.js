export function createStore(initialState = {}) {
  let state = Object.freeze({ ...initialState });
  const subscribers = new Set();
  return Object.freeze({
    getState: () => state,
    setState(patch) {
      const next = typeof patch === 'function' ? patch(state) : { ...state, ...patch };
      if (next === state) return state;
      state = Object.freeze({ ...next });
      for (const subscriber of [...subscribers]) subscriber(state);
      return state;
    },
    subscribe(subscriber) {
      subscribers.add(subscriber);
      return () => subscribers.delete(subscriber);
    },
  });
}

export const runtimeStore = createStore({
  connected: false,
  lastEventAt: 0,
  lastSnapshotAt: 0,
  error: '',
  snapshot: null,
  selectedPaneId: '',
  activePanel: 'agent',
  agentDetailOpen: false,
  terminalMode: 'system',
  systemShellPaneId: '',
  attachments: [],
});
