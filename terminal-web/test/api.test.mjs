import assert from 'node:assert/strict';
import test from 'node:test';

import {ApiError, apiFetch} from '../src/core/api.js';


test('runtime 503 preserves safe code and reports Network Error', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({
    detail: {code: 'herdr_socket_unavailable', message: 'Network Error: Herdr Runtime unavailable'},
  }), {status: 503, headers: {'content-type': 'application/json'}});
  try {
    await assert.rejects(
      apiFetch('/files-api/term/runtime/snapshot'),
      error => error instanceof ApiError &&
        error.status === 503 &&
        error.code === 'herdr_socket_unavailable' &&
        error.message === 'Network Error: Herdr Runtime unavailable',
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});
