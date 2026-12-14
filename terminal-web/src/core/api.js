import { REQUEST_TIMEOUT_MS } from './config.js';

export class ApiError extends Error {
  constructor(message, { status = 0, code = 'network_error', cause = null } = {}) {
    super(message, cause ? { cause } : undefined);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

export async function apiFetch(path, options = {}) {
  const controller = new AbortController();
  const timeoutMs = Number(options.timeoutMs || REQUEST_TIMEOUT_MS);
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(path, {
      ...options,
      timeoutMs: undefined,
      cache: options.cache || 'no-store',
      credentials: 'same-origin',
      signal: options.signal || controller.signal,
    });
    if (!response.ok) {
      let payload = null;
      try {
        payload = (response.headers.get('content-type') || '').includes('application/json')
          ? await response.json()
          : null;
      } catch {}
      const detail = payload && payload.detail;
      const detailMessage = typeof detail === 'string'
        ? detail
        : (detail && typeof detail === 'object' ? detail.message : '');
      const code = response.status === 401
        ? 'unauthorized'
        : ((detail && typeof detail === 'object' && detail.code) || 'http_error');
      const message = detailMessage || (response.status >= 500
        ? 'Network Error: service unavailable'
        : `HTTP ${response.status}`);
      throw new ApiError(message, { status: response.status, code });
    }
    const type = response.headers.get('content-type') || '';
    return type.includes('application/json') ? response.json() : response.text();
  } catch (error) {
    if (error instanceof ApiError) throw error;
    const timeout = error && error.name === 'AbortError';
    throw new ApiError(timeout ? 'Network Error: request timed out' : 'Network Error: request failed', {
      code: timeout ? 'timeout' : 'network_error',
      cause: error,
    });
  } finally {
    clearTimeout(timer);
  }
}
