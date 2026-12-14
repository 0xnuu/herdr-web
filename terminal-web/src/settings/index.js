import { byId, setText } from '../core/dom.js';
import { health, terminalStatus } from '../runtime/actions.js';
import { herdrRuntime } from '../runtime/backend-panel.js';

export async function refreshSystem() {
  try {
    const [healthResult, bridgeResult] = await Promise.all([health(), terminalStatus()]);
    const runtime = herdrRuntime(healthResult);
    const ready = runtime.health?.available === true && runtime.health?.connected === true;
    setText(byId('system-runtime-state'), ready ? 'Herdr 已连接' : 'Herdr 不可用');
    setText(byId('system-runtime-message'), runtime.health?.message || `mode: ${runtime.health?.mode || 'unknown'}`);
    setText(byId('system-scope'), ready ? 'Herdr production' : '不可用');
    setText(byId('system-bridge'), bridgeResult.enabled === false ? '未启用' : `${bridgeResult.clients || 0} 个连接`);
  } catch (error) {
    setText(byId('system-runtime-state'), 'Network Error');
    setText(byId('system-runtime-message'), error?.message || '系统状态不可用');
    setText(byId('system-scope'), '不可用');
    setText(byId('system-bridge'), '不可用');
  }
}
