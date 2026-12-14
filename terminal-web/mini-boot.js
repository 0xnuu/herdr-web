  // All classic feature scripts are loaded now; hash restoration may safely invoke
  // their initializers without racing mini-terminal/mini-command/mini-more.
  if (miniInitialTabFromHash && miniInitialTabFromHash !== currentTab) {
    switchToTab(miniInitialTabFromHash, { fromHistory: true });
  }
  installMiniBackGuard();

  // 默认页进入 Remote，会直接显示 tmux / pane 会话选择界面。
  // 放在脚本末尾执行，确保相关常量/函数都已初始化，避免 TDZ 报错。
  if (currentTab === 'command' && !commandInitialized) {
    syncTerminalChrome();
    initCommandCenter();
    commandInitialized = true;
  } else if (currentTab === 'claude' && !claudeInitialized) {
    syncTerminalChrome();
    initClaude();
    claudeInitialized = true;
  } else if (currentTab === 'term' && !termInitialized) {
    syncTerminalChrome();
    initTerminal();
    termInitialized = true;
  }
  // 初始化 RTT 探测和延迟日志（放在末尾以确保 rttHistory 等 let 绑定已初始化）
  renderRttLog();
  if (!document.hidden) startRttPing();
