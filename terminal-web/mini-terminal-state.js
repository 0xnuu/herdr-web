  // =============================================
  // TERMINAL PANEL (lazy init)
  // =============================================
  let term, fitAddon, ws, connecting=false, ctrlOn=false;
  let msgCount=0, byteCount=0, paused=false, pendingBytes=0;
  let lastInputTime=0, pingTimer=null, pingTime=0, rttSamples=[], firstPayloadAfterOpen=false;

  // === RTT 主动探测 + 历史日志 ===
  // 每 3 秒 fetch /files-api/ping，用 fetch roundtrip 当连接延迟。
  // ttyd 协议没有 ping/pong，传统 ESC[6n 探针会污染 shell 命令行；HTTP ping 走同一
  // Nginx 同一网络，反映的延迟基本等价，但完全不影响终端会话。
  const RTT_PING_INTERVAL_MS = 3000;
  const RTT_HISTORY_MAX = 60;
  let rttHistory = [];   // 每项: {ms, ts}
  let rttPingTimer = null;
  try {
    const stored = localStorage.getItem('_rtt_history');
    if (stored) rttHistory = JSON.parse(stored).slice(-RTT_HISTORY_MAX);
  } catch(_) {}
  function persistRttHistory() {
    try { localStorage.setItem('_rtt_history', JSON.stringify(rttHistory)); } catch(_) {}
  }
  function pushRttSample(ms) {
    rttHistory.push({ms, ts: Date.now()});
    if (rttHistory.length > RTT_HISTORY_MAX) rttHistory.shift();
    persistRttHistory();
    if (typeof renderRttLog === 'function') renderRttLog();
  }
  async function pingRttOnce() {
    if (document.hidden) return;
    const t0 = performance.now();
    try {
      const r = await fetch('/files-api/ping?_=' + t0, {cache: 'no-store', credentials: 'same-origin'});
      if (!r.ok) return;
      await r.text();
      const ms = Math.round(performance.now() - t0);
      pushRttSample(ms);
      updateRttDisplay(ms);
    } catch(_) {}
  }
  function startRttPing() {
    if (rttPingTimer) return;
    pingRttOnce();
    rttPingTimer = setInterval(pingRttOnce, RTT_PING_INTERVAL_MS);
  }
  function stopRttPing() {
    if (rttPingTimer) { clearInterval(rttPingTimer); rttPingTimer = null; }
  }
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stopRttPing();
    else startRttPing();
  });
