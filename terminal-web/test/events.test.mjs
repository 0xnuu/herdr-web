import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html>', { url: 'https://example.test/' });
Object.defineProperty(dom.window.document, 'hidden', { configurable: true, value: false });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
const { RuntimeEventScheduler } = await import('../src/core/events.js');

class FakeEventSource {
  static instances = [];
  constructor(url) {
    this.url = url;
    this.listeners = new Map();
    FakeEventSource.instances.push(this);
  }
  addEventListener(type, callback) { this.listeners.set(type, callback); }
  close() { this.closed = true; }
  emit(type, data) { this.listeners.get(type)?.({ data: JSON.stringify(data), type }); }
}

test('one EventSource and one fallback timer survive repeated failures', () => {
  FakeEventSource.instances = [];
  let timerId = 0;
  const timers = new Map();
  const scheduler = new RuntimeEventScheduler({
    EventSourceImpl: FakeEventSource,
    setTimeoutImpl(callback, delay) { const id = ++timerId; timers.set(id, { callback, delay }); return id; },
    clearTimeoutImpl(id) { timers.delete(id); },
    fetchSnapshot: async () => ({ runtimes: [] }),
    documentObject: dom.window.document,
  });
  scheduler.start();
  assert.equal(FakeEventSource.instances.length, 1);
  FakeEventSource.instances[0].onerror();
  FakeEventSource.instances[0].onerror();
  assert.ok(scheduler.fallbackTimer);
  assert.ok(scheduler.reconnectTimer);
  assert.equal([...timers.values()].filter(timer => timer.delay === 30_000).length, 1);
  scheduler.stop();
  assert.equal(timers.size, 0);
});

test('snapshot precedes queued Herdr events and callbacks stay module-local', async () => {
  FakeEventSource.instances = [];
  const order = [];
  const scheduler = new RuntimeEventScheduler({
    EventSourceImpl: FakeEventSource,
    fetchSnapshot: async () => { order.push('snapshot'); return { runtimes: [] }; },
    documentObject: dom.window.document,
    onSnapshot() { order.push('snapshot-callback'); },
    onEvent(event) { order.push(event.type); },
  });
  scheduler.start();
  const source = FakeEventSource.instances.at(-1);
  source.emit('transcript.changed', { resource_id: 'herdr:remote-code:p1' });
  await source.onopen();
  assert.deepEqual(order, ['snapshot', 'snapshot-callback', 'transcript.changed']);
  scheduler.stop();
});
