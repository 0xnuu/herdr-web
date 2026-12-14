import { apiFetch } from './api.js';
import {
  RUNTIME_EVENTS_PATH,
  RUNTIME_FALLBACK_MS,
  RUNTIME_RECONNECT_MAX_MS,
  RUNTIME_SNAPSHOT_PATH,
} from './config.js';
import { runtimeStore } from './store.js';

const EVENT_TYPES = Object.freeze([
  'runtime.snapshot_invalidated',
  'runtime.connected',
  'runtime.disconnected',
  'runtime.degraded',
  'pane.created',
  'pane.updated',
  'pane.closed',
  'agent.status_changed',
  'transcript.changed',
]);

export class RuntimeEventScheduler {
  constructor({
    EventSourceImpl = globalThis.EventSource,
    setTimeoutImpl = globalThis.setTimeout,
    clearTimeoutImpl = globalThis.clearTimeout,
    fetchSnapshot = () => apiFetch(RUNTIME_SNAPSHOT_PATH),
    documentObject = globalThis.document,
    onSnapshot = () => {},
    onEvent = () => {},
    onError = () => {},
  } = {}) {
    this.EventSourceImpl = EventSourceImpl;
    this.setTimeoutImpl = setTimeoutImpl;
    this.clearTimeoutImpl = clearTimeoutImpl;
    this.fetchSnapshot = fetchSnapshot;
    this.documentObject = documentObject;
    this.onSnapshot = onSnapshot;
    this.onEvent = onEvent;
    this.onError = onError;
    this.source = null;
    this.fallbackTimer = null;
    this.reconnectTimer = null;
    this.reconnectDelay = 1_000;
    this.ready = false;
    this.pendingEvents = [];
    this.started = false;
    this.stopped = false;
    this.visibilityHandler = () => this.onVisibilityChange();
  }

  start() {
    if (this.started) return;
    this.started = true;
    this.stopped = false;
    this.documentObject?.addEventListener('visibilitychange', this.visibilityHandler);
    if (!this.documentObject?.hidden) this.connect();
  }

  stop() {
    this.stopped = true;
    this.started = false;
    this.documentObject?.removeEventListener('visibilitychange', this.visibilityHandler);
    this.source?.close();
    this.source = null;
    this.clearFallback();
    if (this.reconnectTimer) this.clearTimeoutImpl(this.reconnectTimer);
    this.reconnectTimer = null;
  }

  onVisibilityChange() {
    if (this.documentObject?.hidden) {
      this.source?.close();
      this.source = null;
      this.clearFallback();
      return;
    }
    this.revalidate('visible').finally(() => this.connect());
  }

  connect() {
    if (this.stopped || this.source || !this.EventSourceImpl || this.documentObject?.hidden) return;
    const source = new this.EventSourceImpl(RUNTIME_EVENTS_PATH, { withCredentials: true });
    this.source = source;
    source.onopen = async () => {
      if (this.source !== source || this.stopped) return;
      this.reconnectDelay = 1_000;
      runtimeStore.setState({ connected: true, error: '', lastEventAt: Date.now() });
      this.clearFallback();
      await this.revalidate('connected');
      if (this.source !== source || this.stopped) return;
      this.ready = true;
      for (const [event, type] of this.pendingEvents.splice(0)) this.consume(event, type);
    };
    source.onmessage = event => this.consume(event);
    for (const type of EVENT_TYPES) source.addEventListener?.(type, event => this.consume(event, type));
    source.onerror = () => this.disconnect('Network Error: Herdr event stream unavailable');
  }

  consume(event, forcedType = '') {
    if (!this.ready) {
      this.pendingEvents.push([event, forcedType]);
      if (this.pendingEvents.length > 256) this.pendingEvents.shift();
      return;
    }
    let detail;
    try {
      detail = JSON.parse(event?.data || '{}');
    } catch {
      this.disconnect('Network Error: invalid Herdr event');
      return;
    }
    const eventType = forcedType || detail.event_type || event?.type || 'message';
    runtimeStore.setState({ connected: true, lastEventAt: Date.now(), error: '' });
    this.onEvent({ ...detail, type: eventType });
    if (eventType === 'runtime.snapshot_invalidated') this.revalidate('event');
  }

  disconnect(message) {
    this.source?.close();
    this.source = null;
    this.ready = false;
    this.pendingEvents.length = 0;
    runtimeStore.setState({ connected: false, error: message, lastEventAt: Date.now() });
    this.onError(message);
    this.armFallback();
    if (this.reconnectTimer || this.stopped || this.documentObject?.hidden) return;
    const delay = this.reconnectDelay;
    this.reconnectDelay = Math.min(RUNTIME_RECONNECT_MAX_MS, delay * 2);
    this.reconnectTimer = this.setTimeoutImpl(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }

  armFallback() {
    if (this.fallbackTimer || this.stopped || this.documentObject?.hidden) return;
    this.fallbackTimer = this.setTimeoutImpl(async () => {
      this.fallbackTimer = null;
      await this.revalidate('fallback');
      if (!runtimeStore.getState().connected) this.armFallback();
    }, RUNTIME_FALLBACK_MS);
  }

  clearFallback() {
    if (this.fallbackTimer) this.clearTimeoutImpl(this.fallbackTimer);
    this.fallbackTimer = null;
  }

  async revalidate(reason) {
    try {
      const snapshot = await this.fetchSnapshot();
      runtimeStore.setState({ snapshot, lastSnapshotAt: Date.now(), error: '' });
      this.onSnapshot(snapshot, reason);
      return snapshot;
    } catch (error) {
      const message = error?.message || 'Network Error: Herdr snapshot unavailable';
      runtimeStore.setState({ connected: false, error: message });
      this.onError(message);
      this.armFallback();
      return null;
    }
  }
}
