export const PRODUCTION_HERDR_PREFIX = 'herdr:remote-code:';

export function isProductionHerdrPaneId(paneId) {
  const value = String(paneId || '');
  return /^core:core:t[0-9a-z]+$/.test(value)
    || (value.startsWith(PRODUCTION_HERDR_PREFIX) && value.length <= 256 && value.length > PRODUCTION_HERDR_PREFIX.length);
}

export function terminalBridgePath(paneId, {cols = 100, rows = 30, takeover = false} = {}) {
  if (!isProductionHerdrPaneId(paneId)) throw new TypeError('production Herdr pane id required');
  const query = new URLSearchParams({cols: String(cols), rows: String(rows)});
  if (takeover) query.set('takeover', 'true');
  return `/files-api/term/runtime/terminal/${encodeURIComponent(paneId)}?${query}`;
}

export function decodeBase64Bytes(encoded, decode = globalThis.atob) {
  const binary = decode(String(encoded || ''));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

export function terminalInputPayload(text, maxBytes = 64 * 1024) {
  const value = String(text ?? '');
  if (new TextEncoder().encode(value).byteLength > maxBytes) throw new RangeError('terminal input exceeds limit');
  return {type: 'terminal.input', text: value};
}
