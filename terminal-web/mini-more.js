  // =============================================
  // MORE PANEL — AI 用量与工具
  // =============================================

  // --- AI Usage 卡片 ---
  function parseUsageWindows(text) {
    // 解析脚本输出中的用量窗口：标题行 + "N% used" + "Resets ..."
    const windows = [];
    const lines = text.split('\n');
    let model = '';
    for (let i = 0; i < lines.length; i++) {
      const raw = lines[i] || '';
      const line = raw.trim();
      if (
        line &&
        !/^(Codex|Claude|Grok|Agy)\s+Usage$/i.test(line) &&
        !/^[-=]+$/.test(line) &&
        !/^\S+\s*=/.test(line) &&
        !/^[·•-]\s*/.test(line) &&
        !/(\d+)%\s*used/i.test(line) &&
        !/^Resets?\s+/i.test(line) &&
        !/^█+$/.test(line)
      ) {
        model = line;
      }
      const pctMatch = raw.match(/(\d+)%\s*used/);
      if (pctMatch) {
        const pct = parseInt(pctMatch[1]);
        // 标题在百分比行的上一行（非空、非分隔线、非元数据行）
        let label = '';
        for (let j = i - 1; j >= 0; j--) {
          const prev = lines[j].trim().replace(/^[·•-]\s*/, '');
          if (prev && !/^[-=]+$/.test(prev) && !/^\S+\s+=/.test(prev) && !/^█/.test(prev)) {
            label = prev; break;
          }
        }
        // 重置时间在百分比行的下一行
        let reset = '';
        if (i + 1 < lines.length) {
          const rm = lines[i + 1].match(/Resets?\s+(.+)/i);
          if (rm) reset = rm[1].trim();
        }
        windows.push({model, label: label || 'Current 5h window', pct, reset});
      }
    }
    return windows;
  }

  function usageModelShort(model) {
    const s = String(model || '').trim();
    if (!s) return '';
    if (/codex\s*\(default\)|^codex$/i.test(s)) return 'codex';
    if (/spark/i.test(s)) return 'Spark';
    return s.replace(/^GPT-/, '').replace(/-Codex-/i, ' ').slice(0, 18);
  }

  function usageShortLabel(label, opts) {
    const zh = opts && opts.zh;
    const s = String(label || '').trim();
    if (/5h|5\s*hour|小时/i.test(s)) return zh ? '5小时窗口' : '5h';
    if (/week|本周/i.test(s)) return zh ? '本周' : 'Week';
    return s.replace(/^Current\s+/i, '').replace(/\s+window$/i, '').slice(0, 22) || (zh ? '窗口' : 'Usage');
  }

  function usageResetShort(reset) {
    const s = String(reset || '').trim();
    if (!s) return '';
    const m = s.match(/([A-Za-z]{3,9})\s+(\d{1,2}),\s+(\d{1,2}):(\d{2})\s*(AM|PM)/i);
    if (!m) return s.replace(/\s*\(.+?\)\s*$/, '').replace(/^Resets?\s+/i, '').slice(0, 22);
    const months = {
      jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3,
      apr: 4, april: 4, may: 5, jun: 6, june: 6, jul: 7, july: 7,
      aug: 8, august: 8, sep: 9, sept: 9, september: 9,
      oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12,
    };
    const month = months[m[1].toLowerCase()] || m[1];
    const day = String(parseInt(m[2], 10));
    let hour = parseInt(m[3], 10);
    const minute = m[4];
    const ap = m[5].toUpperCase();
    if (ap === 'PM' && hour < 12) hour += 12;
    if (ap === 'AM' && hour === 12) hour = 0;
    return month + '/' + day + ' ' + String(hour).padStart(2, '0') + ':' + minute;
  }

  function barColor(pct) {
    if (pct < 50) return 'var(--green)';
    if (pct < 80) return 'var(--yellow)';
    return 'var(--red)';
  }

  function usageFetchUrl(tool) {
    return API + '/usage/' + encodeURIComponent(tool) + '?_=' + Date.now();
  }

  async function fetchUsageData(tool) {
    const resp = await fetch(usageFetchUrl(tool), {
      cache: 'no-store',
      headers: {
        'Cache-Control': 'no-cache',
        'Pragma': 'no-cache',
      },
    });
    const data = await resp.json().catch(() => null);
    if (!resp.ok || !data || (!data.ok && !data.output)) {
      const msg = data && data.error ? data.error : ('HTTP ' + resp.status);
      throw new Error(msg);
    }
    return data;
  }

  function renderUsageWindows(bodyEl, windows) {
    bodyEl.innerHTML = '';
    bodyEl.className = 'mc-body';
    bodyEl.style.display = 'flex';
    if (!windows.length) {
      bodyEl.className = 'mc-body error';
      bodyEl.style.display = 'block';
      bodyEl.textContent = '未解析到用量数据';
      return;
    }
    windows.forEach(w => {
      const div = document.createElement('div');
      div.className = 'usage-window';
      const model = usageModelShort(w.model);
      const label = (model ? model + ' · ' : '') + usageShortLabel(w.label);
      const reset = usageResetShort(w.reset);
      div.innerHTML =
        '<div class="uw-line">' +
          '<div class="uw-label" title="' + esc((w.model ? w.model + ' · ' : '') + w.label) + '">' + esc(label) + '</div>' +
          '<div class="uw-reset" title="' + esc(w.reset || '') + '">' + esc(reset ? ('重置 ' + reset) : '') + '</div>' +
          '<div class="uw-pct">' + w.pct + '%</div>' +
        '</div>' +
        '<div class="uw-bar-wrap">' +
          '<div class="uw-bar-fill" style="width:' + Math.max(w.pct, 1) + '%;background:' + barColor(w.pct) + '"></div>' +
        '</div>';
      bodyEl.appendChild(div);
    });
  }

  function fetchUsage(tool, bodyEl) {
    bodyEl.style.display = 'block';
    bodyEl.className = 'mc-body loading';
    bodyEl.innerHTML = '<div style="padding:10px;border-radius:8px;background:var(--surface)">查询中…</div>';
    fetchUsageData(tool)
      .then(data => {
        const windows = parseUsageWindows(data.output || '');
        renderUsageWindows(bodyEl, windows);
      })
      .catch(err => {
        bodyEl.className = 'mc-body error';
        bodyEl.style.display = 'block';
        bodyEl.textContent = '查询失败: ' + err.message;
      });
  }
  // Account allowances come from an optional local quota endpoint, not token history or model context size.
  var terminalQuotaRows = [];
  var terminalQuotaFetchedAt = 0;
  var terminalQuotaRequest = null;
  var terminalQuotaError = '';
  var terminalQuotaReturnFocus = null;
  function normalizeTerminalQuotas(value) {
    if (!Array.isArray(value)) throw new Error('Invalid quota response');
    var rows = value.slice(0, 100).map(function (q) {
      var stale = !!q.asOf;
      return {
        provider: String(q.provider || '').toLowerCase(), name: String(q.name || q.provider || '服务商'),
        account: String(q.account || ''), plan: String(q.plan || ''), stale: stale, asOf: String(q.asOf || ''), error: !!q.error,
        balance: !stale && !q.error ? String(q.balance || '') : '',
        windows: !stale && !q.error && Array.isArray(q.windows) ? q.windows.slice(0, 20).filter(function (w) {
          return typeof w.used === 'number' && Number.isFinite(w.used);
        }).map(function (w) {
          return { name: String(w.name || '额度'), remaining: Math.round((100 - Math.max(0, Math.min(100, w.used))) * 10) / 10,
            resetsAt: String(w.resetsAt || '') };
        }) : [],
      };
    });
    [['codex','Codex'],['grok','Grok'],['kimi','Kimi'],['opencode','OpenCode'],['claude','Claude'],['cursor','Cursor'],['antigravity','AGY']].forEach(function (entry) {
      if (!rows.some(function (r) { return r.provider === entry[0]; })) rows.push({provider:entry[0],name:entry[1],windows:[],balance:'',missing:true});
    });
    return rows;
  }
  function terminalQuotaSummary(row) {
    if (row.stale || row.error) return '暂不可获取';
    if (row.windows.length) return row.windows.map(function (w) { return w.name + ' 剩余 ' + w.remaining + '%'; }).join(' · ');
    if (row.balance) return '余额 ' + row.balance;
    return row.provider === 'opencode' ? '额度取决于所选模型的服务商' : '暂无可用额度数据';
  }
  // Match by billing provider, never by a model family alone (GPT in Cursor
  // does not consume a Codex subscription).
  function selectTerminalQuota(rows, context) {
    context = context || {};
    var backend = String(context.backend || '').toLowerCase();
    var provider = String(context.provider || '').toLowerCase();
    var model = String(context.model || '');
    var key = provider || ({codex:'codex',grok:'grok',cursor:'cursor',kimi:'kimi',claude:'claude',agy:'antigravity'})[backend] || '';
    if (backend === 'opencode' && !provider) key = '';
    // Proxy gateways can expose explicit provider/model IDs inside Codex as well.
    var routed = /^(grok|deepseek|cursor|kimi|claude|antigravity)\//i.exec(model);
    if (backend === 'codex' && routed) key = routed[1].toLowerCase();
    var matches = rows.filter(function (r) { return r.provider === key && !r.missing; });
    if (backend === 'codex' && key === 'codex') {
      matches = context.account ? matches.filter(function (r) { return r.account === context.account; }) : [];
    }
    var label = model || backend || '当前终端';
    if (!key) return {label:label, rows:[], note:'尚未识别当前模型的额度来源'};
    if (matches.length > 1) return {label:label, rows:[], note:'同一服务商有多个账户，尚未确认当前会话使用的账户'};
    if (!matches.length) return {label:label, rows:[], note:'当前模型暂无可用额度数据'};
    var row = Object.assign({}, matches[0]);
    // Model-specific windows apply only to that model; generic windows are shared.
    row.windows = row.windows.filter(function (w) {
      var family = /sonnet|opus|haiku/i.exec(w.name);
      if (family) return model.toLowerCase().includes(family[0].toLowerCase());
      if (key === 'cursor' && /^(?:Other|Cursor) Models$/i.test(w.name)) {
        return /composer/i.test(model) ? /^Cursor/i.test(w.name) : /^Other/i.test(w.name);
      }
      return true;
    });
    return {label:label, rows:[row], note:'当前模型使用的 ' + row.name + ' 账户共享额度'};
  }
  var terminalQuotaContext = null;
  var terminalQuotaContextRequest = null;
  function terminalQuotaTargetKey() {
    return [herdrTermTargetMode, herdrTermConnectedSession, herdrTermConnectedPaneId].join(':');
  }
  async function refreshTerminalQuotaContext() {
    var key = terminalQuotaTargetKey();
    if (terminalQuotaContextRequest) return terminalQuotaContextRequest;
    if (herdrTermTargetMode === 'system') {
      terminalQuotaContext = {key:key, model:'系统终端'};renderTerminalQuotas();return;
    }
    terminalQuotaContextRequest = (async function () {
      try {
        var target = await resolveTermQueueTarget();
        if (key !== terminalQuotaTargetKey()) return;
        if (!terminalQuotaContext || terminalQuotaContext.paneId !== target.id) {
          terminalQuotaContext = {key:key,paneId:target.id,model:'正在识别当前模型'};renderTerminalQuotas();
        }
        var response = await fetch('/files-api/term/runtime/panes/' + encodeURIComponent(target.id) + '/hud', {
          credentials:'same-origin',cache:'no-store',signal:AbortSignal.timeout(8000),
        });
        if (!response.ok) throw new Error('Network Error');
        var hud = await response.json();
        if (key !== terminalQuotaTargetKey()) return;
        terminalQuotaContext = {key:key,paneId:target.id,backend:hud.backend || target.backend,
          model:hud.model_alias || hud.model || '',provider:hud.provider || hud.model_provider || '',account:hud.quota_account || ''};
      } catch (_) {
        if (key === terminalQuotaTargetKey()) terminalQuotaContext = {key:key,model:'当前模型识别暂不可用'};
      } finally { terminalQuotaContextRequest = null;renderTerminalQuotas(); }
    })();
    return terminalQuotaContextRequest;
  }
  function renderTerminalQuotas() {
    var strip = document.getElementById('term-quota-strip');
    var body = document.getElementById('term-quota-list');
    var status = document.getElementById('term-quota-status');
    if (!strip || !body) return;
    var context = terminalQuotaContext && terminalQuotaContext.key === terminalQuotaTargetKey() ? terminalQuotaContext : null;
    var selected = selectTerminalQuota(terminalQuotaRows, context);
    var active = selected.rows;
    strip.textContent = terminalQuotaError ? '额度 · Network Error（点击查看）' : active.length
      ? selected.label + ' · ' + active.map(terminalQuotaSummary).join(' · ')
      : selected.label + ' · ' + selected.note;
    body.replaceChildren();
    if (terminalQuotaError) { status.textContent = 'Network Error：额度暂时无法获取，请稍后重试。';return; }
    status.textContent = selected.label + ' · ' + selected.note + (terminalQuotaFetchedAt ? ' · 查询于 ' + new Date(terminalQuotaFetchedAt).toLocaleTimeString() : '');
    var accounts = {};
    active.forEach(function (row) {
      accounts[row.provider] = (accounts[row.provider] || 0) + 1;
      var card = document.createElement('div');card.className = 'term-quota-card';
      var title = document.createElement('strong');title.textContent = row.name + (accounts[row.provider] > 1 ? ' · 账户 ' + accounts[row.provider] : '') + (row.plan ? ' · ' + row.plan : '');card.appendChild(title);
      if (row.windows.length) row.windows.forEach(function (w) {
        var line = document.createElement('div');line.textContent = w.name + ' · 剩余 ' + w.remaining + '%';
        var reset = Date.parse(w.resetsAt);
        if (Number.isFinite(reset)) line.textContent += ' · ' + new Date(reset).toLocaleString() + ' 重置';
        card.appendChild(line);
      });
      else { var line = document.createElement('div');line.textContent = terminalQuotaSummary(row);card.appendChild(line); }
      if (row.stale) { var note = document.createElement('small');note.textContent = '返回的是旧数据，未显示为当前剩余额度。';card.appendChild(note); }
      if (row.balance && row.windows.length) { var balance = document.createElement('div');balance.textContent = '余额 ' + row.balance;card.appendChild(balance); }
      body.appendChild(card);
    });
  }
  function refreshTerminalQuotas(force) {
    refreshTerminalQuotaContext();
    if (terminalQuotaRequest) return terminalQuotaRequest;
    if (!force && Date.now() - terminalQuotaFetchedAt < 60000) { renderTerminalQuotas();return Promise.resolve(); }
    var controller = new AbortController();var timer = setTimeout(function () { controller.abort(); }, 25000);
    terminalQuotaError = '';
    terminalQuotaRequest = fetch(API + '/usage/quotas', {credentials:'same-origin',cache:'no-store',signal:controller.signal})
      .then(function (response) { if (!response.ok) throw new Error('Network Error');return response.json(); })
      .then(async function (data) {
        if (!Array.isArray(data)) throw new Error('Invalid quota response');
        await Promise.all(data.map(async function (row) {
          var user = String(row.user || '').trim().toLowerCase();
          if (!user || !user.includes('@')) return;
          var hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(user));
          row.account = Array.from(new Uint8Array(hash)).map(function (v) { return v.toString(16).padStart(2,'0'); }).join('');
        }));
        terminalQuotaRows = normalizeTerminalQuotas(data);
      })
      .catch(function () { terminalQuotaRows = [];terminalQuotaError = 'Network Error'; })
      .finally(function () { clearTimeout(timer);terminalQuotaFetchedAt = Date.now();terminalQuotaRequest = null;renderTerminalQuotas(); });
    renderTerminalQuotas();return terminalQuotaRequest;
  }
  function closeTerminalQuotas() {
    document.getElementById('term-quota-panel').classList.remove('open');
    document.getElementById('term-quota-panel').setAttribute('aria-hidden','true');
    if (terminalQuotaReturnFocus) terminalQuotaReturnFocus.focus({preventScroll:true});
  }
  document.getElementById('term-quota-strip').addEventListener('click', function () {
    terminalQuotaReturnFocus = document.activeElement;
    var panel = document.getElementById('term-quota-panel');panel.classList.add('open');panel.setAttribute('aria-hidden','false');
    refreshTerminalQuotas();document.getElementById('term-quota-close').focus({preventScroll:true});
  });
  document.getElementById('term-quota-refresh').addEventListener('click',function () { refreshTerminalQuotas(true); });
  document.getElementById('term-quota-close').addEventListener('click',closeTerminalQuotas);
  document.getElementById('term-quota-panel').addEventListener('click',function (e) { if (e.target === e.currentTarget) closeTerminalQuotas(); });
  document.getElementById('term-quota-panel').addEventListener('keydown',function (e) {
    if (e.key === 'Escape') { e.preventDefault();closeTerminalQuotas(); }
    if (e.key === 'Tab') {
      var first = document.getElementById('term-quota-close'), last = document.getElementById('term-quota-refresh');
      if (e.shiftKey && document.activeElement === first) {e.preventDefault();last.focus();}
      else if (!e.shiftKey && document.activeElement === last) {e.preventDefault();first.focus();}
    }
  });
  setInterval(function () {
    if (document.visibilityState !== 'hidden' && (document.body.classList.contains('tab-term') || document.getElementById('term-quota-panel').classList.contains('open'))) refreshTerminalQuotas();
  }, 60000);
  setInterval(function () {
    if (document.visibilityState !== 'hidden' && document.body.classList.contains('tab-term')) refreshTerminalQuotaContext();
  }, 3000);
  window.refreshTerminalQuotas = refreshTerminalQuotas;
  window.MiniQuotaModel = {normalize:normalizeTerminalQuotas,summary:terminalQuotaSummary,select:selectTerminalQuota};

  // --- Worktree / tmux / Codex 表盘 ---
  let worktreeDashboardData = null;
  let worktreeDashboardSelectedRoot = '';
  let worktreeDashboardSelectedId = '';
  const worktreeBody = document.getElementById('worktree-dashboard-body');
  const worktreeRefreshBtn = document.getElementById('btn-worktree-refresh');

  function wtShortPath(path) {
    const s = String(path || '');
    return s.replace(/^\/(?:Users|home)\/[^/]+\//, '~/');
  }

  function wtChip(text, cls, title) {
    return '<span class="wt-chip ' + esc(cls || '') + '"' + (title ? ' title="' + esc(title) + '"' : '') + '>' + esc(text) + '</span>';
  }

  function wtRiskLabel(r) {
    const code = r && r.code ? String(r.code) : 'risk';
    const map = {
      'multiple-windows': '多窗口共用',
      'main-repo-in-use': '主仓使用',
      'dirty': '未提交',
      'dirty-shared': '脏 worktree 共用',
      'parent-git-root': '父级 git',
      'scope-unknown': 'scope 未识别',
      'git-status-error': 'git 状态错误',
      'unmatched': '未匹配',
      'none': '暂无风险',
    };
    return map[code] || code;
  }

  function wtRiskChips(risks, limit) {
    const arr = risks || [];
    const shown = [];
    const seen = new Set();
    arr.forEach(r => {
      const code = r && r.code ? String(r.code) : 'risk';
      if (seen.has(code)) return;
      seen.add(code);
      shown.push(r);
    });
    const max = limit || shown.length;
    const chips = shown.slice(0, max).map(r => wtChip(wtRiskLabel(r), r.level || 'warn', (r.code || '') + ' · ' + (r.message || '')));
    if (shown.length > max) chips.push(wtChip('+' + (shown.length - max), 'info', shown.slice(max).map(r => wtRiskLabel(r)).join(' / ')));
    return chips.join('');
  }

  function wtRiskLevelClass(risks) {
    const arr = risks || [];
    if (arr.some(r => r && r.level === 'high')) return 'high';
    if (arr.some(r => r && r.level === 'warn')) return 'warn';
    if (arr.length) return 'info';
    return '';
  }

  function wtStatusText(status) {
    if (status === 'working') return '工作中';
    if (status === 'done') return '已完成';
    if (status === 'idle') return '空闲';
    if (status === 'issue') return '需检查';
    return status || '未知';
  }

  function wtKindLabel(kind) {
    if (kind === 'main-repo') return 'main repo';
    if (kind === 'worktree') return 'worktree';
    if (kind === 'unmatched') return 'unmatched';
    return kind || '未知';
  }

  function wtPluralWindow(n) {
    return String(n || 0) + '窗';
  }

  function wtPathStartsWith(path, root) {
    const p = String(path || '').replace(/\/+$/g, '');
    const r = String(root || '').replace(/\/+$/g, '');
    if (!p || !r) return false;
    return p === r || p.startsWith(r + '/');
  }

  function wtParentDir(path) {
    const s = String(path || '').replace(/\/+$/g, '');
    if (!s || s === '/') return s || '未知目录';
    const idx = s.lastIndexOf('/');
    if (idx <= 0) return '/';
    return s.slice(0, idx);
  }

  function wtBoardDirectoryRoot(board, data) {
    if (board && board.board_type === 'unmatched') return '__unmatched';
    const roots = (data && data.roots) || {};
    const boardPath = (board && board.path) || '';
    const cwd = boardPath || (((board && board.maintainers) || [])[0] || {}).cwd || '';
    if (roots.worktrees && wtPathStartsWith(cwd, roots.worktrees)) return roots.worktrees;
    if (roots.repos && wtPathStartsWith(cwd, roots.repos)) return roots.repos;
    return wtParentDir(cwd) || '其他目录';
  }

  function wtDirectoryLabel(root, data) {
    const roots = (data && data.roots) || {};
    if (root === '__unmatched') return '未匹配 cwd';
    if (root === roots.worktrees) return 'study/worktrees';
    if (root === roots.repos) return 'study/repos';
    const short = wtShortPath(root || '其他目录');
    return short.replace(/^~\/study\//, 'study/');
  }

  function wtDirectoryGroups(data) {
    const roots = (data && data.roots) || {};
    const map = new Map();
    wtBoardItems(data).forEach(board => {
      const root = wtBoardDirectoryRoot(board, data);
      if (!map.has(root)) {
        map.set(root, {
          id: root,
          path: root === '__unmatched' ? 'cwd 未匹配' : root,
          label: wtDirectoryLabel(root, data),
          boards: [],
          risks: [],
          sessions: 0,
          windows: 0,
          dirty_count: 0,
          worktree_count: 0,
        });
      }
      const group = map.get(root);
      group.boards.push(board);
      group.risks.push(...(board.risks || []));
      group.sessions += board.maintainer_count || (board.maintainers || []).length || 0;
      group.windows += board.tmux_window_count || 0;
      group.dirty_count += board.dirty_count || 0;
      group.worktree_count += 1;
    });
    const rank = root => {
      if (root === roots.worktrees) return 0;
      if (root === roots.repos) return 1;
      if (root === '__unmatched') return 99;
      return 20;
    };
    return Array.from(map.values()).sort((a, b) => {
      const ra = rank(a.id);
      const rb = rank(b.id);
      if (ra !== rb) return ra - rb;
      return String(a.label).localeCompare(String(b.label));
    });
  }

  function wtSelectedDirectory(data) {
    const groups = wtDirectoryGroups(data);
    if (!groups.length) return null;
    let selected = groups.find(group => group.id === worktreeDashboardSelectedRoot);
    if (!selected) {
      const roots = (data && data.roots) || {};
      selected = groups.find(group => group.id === roots.worktrees) || groups[0];
      worktreeDashboardSelectedRoot = selected.id;
    }
    return selected;
  }

  function wtDirectoryNavItem(group) {
    const active = group.id === worktreeDashboardSelectedRoot ? ' active' : '';
    const riskCls = wtRiskLevelClass(group.risks || []);
    const badges = [
      '<span class="wt-board-badge">' + esc(group.worktree_count || 0) + '项</span>',
      '<span class="wt-board-badge">' + esc(group.sessions || 0) + '会话</span>',
    ];
    if (group.dirty_count) badges.push('<span class="wt-board-badge warn">dirty ' + esc(group.dirty_count) + '</span>');
    if ((group.risks || []).length) badges.push('<span class="wt-board-badge ' + esc(riskCls) + '">' + esc((group.risks || []).length) + '风险</span>');
    return '<button class="wt-root-item' + active + '" data-wt-root-select="' + esc(group.id || '') + '" title="' + esc(group.path || '') + '">' +
      '<span class="wt-root-icon" aria-hidden="true"></span>' +
      '<span class="wt-root-text">' +
        '<span class="wt-root-name">' + esc(group.label || '目录') + '</span>' +
        '<span class="wt-root-path">' + esc(wtShortPath(group.path || '')) + '</span>' +
        '<span class="wt-root-badges">' + badges.join('') + '</span>' +
      '</span>' +
    '</button>';
  }

  function wtBoardItems(data) {
    const boards = (data && data.worktrees ? data.worktrees : []).map(group => ({
      ...group,
      board_type: 'worktree',
    }));
    const unmatched = data && data.unmatched ? data.unmatched : [];
    if (unmatched.length) {
      boards.push({
        id: '__unmatched',
        name: 'Unmatched',
        path: 'cwd 未匹配',
        repo_name: 'unmatched',
        kind: 'unmatched',
        branch: '',
        dirty: false,
        dirty_count: 0,
        ahead: 0,
        behind: 0,
        stash_count: 0,
        git_scope: '',
        scope: {value: 'unknown'},
        risks: [{level: 'warn', code: 'unmatched', message: '这些 pane 的 cwd 未匹配到 git worktree'}],
        maintainers: unmatched.map(item => ({...item, status: 'issue'})),
        maintainer_count: unmatched.length,
        tmux_window_count: unmatched.length,
        board_type: 'unmatched',
      });
    }
    return boards;
  }

  function wtSelectedBoard(data) {
    const directory = wtSelectedDirectory(data);
    const boards = directory ? directory.boards : [];
    if (!boards.length) return null;
    const selected = boards.find(board => board.id === worktreeDashboardSelectedId) || boards[0];
    worktreeDashboardSelectedId = selected.id;
    return selected;
  }

  function wtBoardNavItem(board) {
    const active = board.id === worktreeDashboardSelectedId ? ' active' : '';
    const count = board.maintainer_count || (board.maintainers || []).length || 0;
    const windowCount = board.tmux_window_count || count;
    const risks = board.risks || [];
    const title = (board.name || 'unknown') + ' · ' + (board.path || '');
    const riskCls = wtRiskLevelClass(risks);
    const pathLabel = board.board_type === 'unmatched' ? 'cwd 未匹配' : wtShortPath(board.path || board.name || 'unknown');
    const subline = wtKindLabel(board.kind) + ' · repo ' + (board.repo_name || '-') + ' · ' + (board.branch || 'unknown');
    const badges = [
      '<span class="wt-board-badge">' + esc(count) + '会话</span>',
      '<span class="wt-board-badge">' + esc(windowCount) + '窗</span>',
    ];
    if (board.dirty) badges.push('<span class="wt-board-badge warn">dirty ' + esc(board.dirty_count || 0) + '</span>');
    if (board.stash_count) badges.push('<span class="wt-board-badge info">stash ' + esc(board.stash_count || 0) + '</span>');
    if (risks.length) badges.push('<span class="wt-board-badge ' + esc(riskCls) + '">' + esc(risks.length) + '风险</span>');
    return '<button class="wt-board-item' + active + '" data-wt-select="' + esc(board.id || '') + '" title="' + esc(title) + '">' +
      '<span class="wt-board-icon" aria-hidden="true"></span>' +
      '<span class="wt-board-text">' +
        '<span class="wt-board-name">' + esc(pathLabel) + '</span>' +
        '<span class="wt-board-subline">' + esc(subline) + '</span>' +
        '<span class="wt-board-badges">' + badges.join('') + '</span>' +
      '</span>' +
    '</button>';
  }

  function wtBoardMetaChips(board) {
    const scope = board.scope || {};
    const scopeValue = scope.value || 'unknown';
    const scopeTitle = Array.isArray(scope.values) && scope.values.length
      ? scope.values.join(' / ')
      : '';
    const chips = [
      wtChip('repo ' + (board.repo_name || '-'), ''),
      wtChip('type ' + wtKindLabel(board.kind), board.kind === 'main-repo' ? 'warn' : 'info'),
      wtChip('branch ' + (board.branch || 'unknown'), ''),
      wtChip('scope ' + scopeValue, scopeValue === 'unknown' ? 'info' : '', scopeTitle),
      wtChip('window ' + (board.tmux_window_count || 0), ''),
    ];
    const latest = board.latest_commit || {};
    if (latest.sha) chips.push(wtChip('sha ' + latest.sha, '', latest.subject || ''));
    if (board.git_scope === 'scoped-project-dir') chips.push(wtChip('父级 git', 'info', board.git_root || ''));
    if (board.dirty) chips.push(wtChip('dirty ' + (board.dirty_count || 0), 'warn'));
    if ((board.ahead || board.behind)) chips.push(wtChip('+' + (board.ahead || 0) + '/-' + (board.behind || 0), 'warn'));
    if (board.stash_count) chips.push(wtChip('stash ' + board.stash_count, 'info'));
    return chips.join('');
  }

  function wtSessionRole(board, m) {
    const scope = (m && m.scope) || (board && board.scope) || {};
    const value = String(scope.value || '');
    if (value && value !== 'unknown') return value;
    if (m && m.tmux_window_name) return 'window:' + m.tmux_window_name;
    if (m && m.backend) return m.backend;
    return '未识别';
  }

  function wtStatusSummary(maintainers) {
    const list = maintainers || [];
    const working = list.filter(m => m.status === 'working').length;
    const done = list.filter(m => m.status === 'done').length;
    const idle = list.filter(m => !m.status || m.status === 'idle' || !['working', 'done', 'issue'].includes(m.status)).length;
    const other = Math.max(0, list.length - working - done - idle);
    const chips = [
      wtChip('Working ' + working, working ? 'info' : ''),
      wtChip('Done ' + done, done ? 'warn' : ''),
      wtChip('Idle ' + idle, idle ? '' : ''),
    ];
    if (other) chips.push(wtChip('Other ' + other, 'info'));
    return chips.join('');
  }

  function wtMaintainerKey(m) {
    if (!m) return '';
    return m.tmux_pane_id || [
      m.tmux_session || '',
      m.tmux_window_index || '',
      m.tmux_pane_index || '',
      m.tmux_window_name || '',
    ].join(':');
  }

  function wtFindMaintainerByKey(key) {
    const boards = wtBoardItems(worktreeDashboardData);
    for (const board of boards) {
      const maintainers = board.maintainers || [];
      for (const m of maintainers) {
        if (wtMaintainerKey(m) === key) return {board, maintainer: m};
      }
    }
    return null;
  }

  function wtFallbackSwitchPrompt(board, m) {
    const role = wtSessionRole(board, m);
    const repo = (board && board.repo_name) || (board && board.name) || 'repo';
    const tmuxId = (m && m.tmux_session ? m.tmux_session : '-') + ':' + (m && m.tmux_window_index ? m.tmux_window_index : '-');
    const windowName = (m && m.tmux_window_name) || '未命名窗口';
    const currentPath = (m && m.cwd) || '';
    const currentWorktree = (board && board.path) || '';
    const scopeSanitized = role.replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g, '').toLowerCase() || 'scope';
    const repoSlug = String(repo || 'repo').replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g, '').toLowerCase() || 'repo';
    const today = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const worktreeTemplate = '~/worktrees/' + repoSlug + '-' + scopeSanitized + '-<topic>';
    const branchTemplate = 'work/' + scopeSanitized + '-<topic>-YYYYMMDD';
    const suggestedWorktree = '~/worktrees/' + repoSlug + '-' + scopeSanitized + '-current-task';
    const suggestedBranch = 'work/' + scopeSanitized + '-current-task-' + today;
    return [
      '当前 tmux 会话 `' + tmuxId + '`，window `' + windowName + '`，当前 cwd 是 `' + currentPath + '`。',
      '目标 scope：`' + role + '`。只有用户明确要求当前任务隔离、切 worktree、或新开 worktree 时才执行；否则保持当前 cwd 并只报告真实归属。',
      '先读取并遵守仓库 AGENTS.md / docs/README.md 等约定。',
      '在当前 cwd 先运行 `git status --short`，记录当前真实归属、branch、dirty 状态；不要把主仓 dirty files 迁移、复制或带入新 worktree。',
      '当前真实归属 worktree：`' + currentWorktree + '`。',
      '如果用户指定了 worktree path：进入该 path，并用 `git rev-parse --show-toplevel` 与 `git worktree list --porcelain` 验证它是当前 repo 的 git worktree；验证失败就停下报告。',
      '如果用户没有指定 path：按 scope + 当前任务提炼简短英文 topic 创建/进入 worktree；topic 不明确时先用简短英文 topic，只有必要时才问用户。',
      '标准 worktree 命名：`' + worktreeTemplate + '`；当前默认示例：`' + suggestedWorktree + '`。',
      '标准 branch 命名：`' + branchTemplate + '`；当前默认示例：`' + suggestedBranch + '`。',
      '创建或进入目标后必须运行：`pwd`、`git branch --show-current`、`git status --short`。',
      '这是 clean check：如果目标 worktree 不是 clean，必须停下并报告，不要开始编辑。',
      '确认 clean 后才开始当前任务编辑；报告 worktree path、branch、scope、owned files/modules。',
      '不要删除 tmux session/window/worktree；不要运行 `git reset --hard`、`git checkout -- <file>`、`git clean`。',
    ].join('\n');
  }

  function wtBuildSwitchGuide(board) {
    if (!board) return '当前没有选中的 worktree。';
    if (board.switch_prompt) return board.switch_prompt;
    const maintainers = board.maintainers || [];
    const lines = [
      '当前 Worktree `' + (board.name || 'unknown') + '` 的真实路径是 `' + (board.path || '') + '`。',
      'Remote/Worktree 表盘按 `tmux pane_current_path` 和 `git worktree` 实时归组；新 worktree 出现或会话 cwd 切换后，刷新表盘会自动移动到对应分组。',
      '默认现有会话可以留在主仓；需要隔离某个任务时，只把对应 tmux/Codex 会话按需切到或创建 worktree。',
      '干净不是表盘自动保证；目标会话必须完成 clean check 后才能开始编辑。',
      '',
      '当前绑定会话：',
    ];
    maintainers.forEach(m => {
      lines.push(
        '- ' + (m.tmux_session || '-') + ':' + (m.tmux_window_index || '-') +
        ' window `' + (m.tmux_window_name || '') + '` scope `' + wtSessionRole(board, m) +
        '` cwd `' + (m.cwd || '') + '`'
      );
    });
    return lines.join('\n');
  }

  async function copyWorktreeSwitchPrompt(key, btn) {
    const found = wtFindMaintainerByKey(key);
    const text = found
      ? (found.maintainer.switch_prompt || wtFallbackSwitchPrompt(found.board, found.maintainer))
      : '未找到对应 session，请刷新 Worktree 表盘后重试。';
    const ok = await copyTextSmart(text);
    if (btn) {
      const old = btn.textContent;
      btn.textContent = ok ? '已复制' : '复制失败';
      setTimeout(() => { btn.textContent = old; }, 1200);
    }
  }

  function wtRenderSessionRow(board, m) {
    const tmuxId = (m.tmux_session || '-') + ':' + (m.tmux_window_index || '-');
    const windowName = m.tmux_window_name || '未命名窗口';
    const codexName = m.codex_session_label || m.codex_session_name || '未识别';
    const status = m.status || 'other';
    const paneLabel = (m.backend || 'agent') + ' · ' + (m.tmux_pane_id || ('pane ' + (m.tmux_pane_index || '-')));
    const maintainerKey = wtMaintainerKey(m);
    return '<div class="wt-session-row">' +
      '<div class="wt-session-cell mono" data-label="会话" title="' + esc(tmuxId) + '">' +
        '<div class="wt-session-main">' + esc(tmuxId) + '</div>' +
        '<div class="wt-session-sub">pane ' + esc(m.tmux_pane_index || '-') + '</div>' +
      '</div>' +
      '<div class="wt-session-cell" data-label="window" title="' + esc(windowName) + '">' +
        '<div class="wt-session-main">' + esc(windowName) + '</div>' +
      '</div>' +
      '<div class="wt-session-cell" data-label="职责" title="' + esc(wtSessionRole(board, m)) + '">' +
        '<div class="wt-session-main">' + esc(wtSessionRole(board, m)) + '</div>' +
      '</div>' +
      '<div class="wt-session-cell mono sub" data-label="Codex / pane" title="' + esc((m.codex_session_name || m.codex_session_id || '') + ' · ' + paneLabel) + '">' +
        '<div class="wt-session-main">Codex · ' + esc(codexName) + '</div>' +
        '<div class="wt-session-sub">' + esc(paneLabel) + '</div>' +
      '</div>' +
      '<div class="wt-session-cell mono path" data-label="工作目录" title="' + esc(m.cwd || '') + '">' + esc(wtShortPath(m.cwd || '')) + '</div>' +
      '<div class="wt-session-cell" data-label="状态"><span class="wt-status ' + esc(status) + '">' + esc(wtStatusText(status)) + '</span></div>' +
      '<div class="wt-session-cell" data-label="按需切换">' +
        '<button class="wt-mini-action" data-wt-switch-prompt="' + esc(maintainerKey) + '" title="复制标准 worktree 切换 Prompt；不直接执行 git/tmux">复制 Prompt</button>' +
      '</div>' +
    '</div>';
  }

  function wtRenderRiskItem(issue) {
    const level = issue && issue.level ? issue.level : 'warn';
    const cls = level === 'high' ? 'high' : (level === 'info' ? 'info' : 'warn');
    return '<div class="wt-risk-item ' + esc(cls) + '">' +
      '<div class="wt-risk-title">' + esc(wtRiskLabel(issue || {})) + '</div>' +
      '<div class="wt-risk-desc">' + esc((issue && issue.message) || '需要检查') + '</div>' +
      (issue && issue.detail ? '<div class="wt-risk-detail">' + esc(issue.detail) + '</div>' : '') +
    '</div>';
  }

  function wtIssueCards(board) {
    const cards = (board.risks || []).map(wtRenderRiskItem);
    if (board.board_type === 'unmatched') {
      (board.maintainers || []).forEach(m => {
        const title = (m.tmux_session || '-') + ':' + (m.tmux_window_index || '-') + ' · ' + (m.tmux_window_name || '未命名窗口');
        cards.push(wtRenderRiskItem({
          level: 'warn',
          code: 'unmatched',
          message: title + ' · ' + (m.reason || 'cwd 未匹配'),
          detail: wtShortPath(m.cwd || ''),
        }));
      });
    }
    return cards;
  }

  function wtRenderSessionPanel(board) {
    const maintainers = board.maintainers || [];
    const rows = maintainers.map(m => wtRenderSessionRow(board, m)).join('');
    return '<div class="wt-section">' +
      '<div class="wt-section-head">' +
        '<div class="wt-section-title">绑定会话</div>' +
        '<div class="wt-section-meta">' + esc(maintainers.length) + ' 个 Codex/tmux pane</div>' +
      '</div>' +
      '<div class="wt-session-table">' +
        '<div class="wt-session-row head">' +
          '<div>session:window</div><div>window name</div><div>scope / 职责</div><div>Codex / pane</div><div>工作目录</div><div>状态</div><div>按需切换</div>' +
        '</div>' +
        (rows || '<div class="wt-session-empty">当前 worktree 没有绑定会话。</div>') +
      '</div>' +
    '</div>';
  }

  function wtRenderRiskPanel(board, issues) {
    const cards = issues && issues.length ? issues.join('') : wtRenderRiskItem({
      level: 'info',
      code: 'none',
      message: '当前 worktree 暂无明显风险',
    });
    return '<aside class="wt-risk-panel">' +
      '<div class="wt-section-head">' +
        '<div class="wt-section-title">当前 Worktree 风险</div>' +
        '<div class="wt-section-meta">' + esc(issues && issues.length ? issues.length : 0) + '</div>' +
      '</div>' +
      '<div class="wt-risk-list">' + cards + '</div>' +
    '</aside>';
  }

  function wtClassifyNote(board) {
    const count = board.maintainer_count || (board.maintainers || []).length || 0;
    if (board.kind === 'main-repo' && count > 1) {
      return '<div class="wt-classify-note">' +
        '<div><strong>当前真实归属：' + esc(wtPluralWindow(count)) + ' 仍在主仓</strong> · ' + esc(wtShortPath(board.path || '')) + '</div>' +
        '<span>主仓共用 + dirty 是风险，不是失败；按需切换后刷新会移动对应 session。</span>' +
      '</div>';
    }
    if (board.kind === 'worktree') {
      return '<div class="wt-classify-note">' +
        '<div><strong>独立 worktree</strong> · ' + esc(wtShortPath(board.path || '')) + '</div>' +
        '<span>这些会话 cwd 已在这里；仍需目标会话 clean check 通过后才能编辑。</span>' +
      '</div>';
    }
    if (board.board_type === 'unmatched') {
      return '<div class="wt-classify-note">' +
        '<div><strong>未匹配 cwd</strong> · 这些窗口没有落在可识别的 git worktree 内</div>' +
        '<span>检查 tmux window 的当前目录或项目 git 配置；刷新后按真实 cwd 归组。</span>' +
      '</div>';
    }
    return '';
  }

  function renderWorktreeDashboard(data) {
    worktreeDashboardData = data;
    const directories = wtDirectoryGroups(data);
    const selectedDirectory = wtSelectedDirectory(data);
    const boards = selectedDirectory ? selectedDirectory.boards : [];
    const selected = wtSelectedBoard(data);
    const s = data.summary || {};
    worktreeBody.className = 'mc-body wt-body';
    worktreeBody.style.display = 'block';
    if (!selected) {
      worktreeBody.innerHTML = '<div class="wt-empty">没有发现当前 tmux/Codex 与 git worktree 的关系。</div>';
      return;
    }
    const allRisks = [];
    (data.worktrees || []).forEach(g => (g.risks || []).forEach(r => allRisks.push(r)));
    (data.unmatched || []).forEach(u => allRisks.push({level: 'warn', code: 'unmatched', message: u.reason || 'cwd 未匹配'}));
    const maintainers = selected.maintainers || [];
    const issues = wtIssueCards(selected);
    const latest = selected.latest_commit || {};
    const branchLine = (selected.branch || 'unknown') + (latest.sha ? ' · ' + latest.sha + ' · ' + (latest.subject || '') : '');
    const selectedRisks = selected.risks && selected.risks.length
      ? wtRiskChips(selected.risks, 6)
      : wtChip('这个 board 暂无风险标签', 'info');
    worktreeBody.innerHTML =
      '<div class="wt-shell">' +
        '<aside class="wt-sidebar">' +
          '<div class="wt-sidebar-head">' +
            '<div class="wt-sidebar-title">目录</div>' +
            '<div class="wt-sidebar-count" title="目录数">' + esc(directories.length) + '</div>' +
          '</div>' +
          '<div class="wt-root-list">' + directories.map(wtDirectoryNavItem).join('') + '</div>' +
          '<div class="wt-sidebar-subhead">' + esc((selectedDirectory && selectedDirectory.label) || '当前目录') + ' 下的 worktree</div>' +
          '<div class="wt-board-list">' + boards.map(wtBoardNavItem).join('') + '</div>' +
        '</aside>' +
        '<section class="wt-main">' +
          '<div class="wt-main-head">' +
            '<div>' +
              '<div class="wt-board-kicker">目录 ' + esc((selectedDirectory && selectedDirectory.label) || '-') + ' · 当前 Worktree · ' + esc(wtKindLabel(selected.kind)) + ' · ' + esc(maintainers.length) + ' 会话 / ' + esc(selected.tmux_window_count || 0) + ' window</div>' +
              '<div class="wt-board-title" title="' + esc(selected.name || '') + '">' + esc(selected.name || 'unknown worktree') + '</div>' +
              '<div class="wt-board-sub path-full" title="' + esc(selected.path || '') + '">工作目录 ' + esc(selected.path || '') + '</div>' +
              '<div class="wt-board-sub" title="' + esc(branchLine) + '">' + esc(branchLine) + '</div>' +
              '<div class="wt-board-meta">' + wtBoardMetaChips(selected) + '</div>' +
            '</div>' +
            '<div class="wt-board-summary">' +
              '<div class="wt-stat"><div class="k">绑定会话</div><div class="v">' + esc(maintainers.length) + '</div></div>' +
              '<div class="wt-stat"><div class="k">tmux window</div><div class="v">' + esc(selected.tmux_window_count || 0) + '</div></div>' +
              '<div class="wt-stat"><div class="k">dirty</div><div class="v">' + esc(selected.dirty_count || 0) + '</div></div>' +
              '<div class="wt-stat"><div class="k">stash</div><div class="v">' + esc(selected.stash_count || 0) + '</div></div>' +
            '</div>' +
          '</div>' +
          '<div class="wt-board-toolbar">' +
            '<div>' +
              '<div class="wt-status-summary">' + wtStatusSummary(maintainers) + '</div>' +
              '<div class="wt-risk-strip" style="margin-top:6px">' + selectedRisks + '</div>' +
              '<div class="wt-live-note">表盘保证实时显示 cwd 归属和标准切换 Prompt；干净不是自动保证，目标会话完成 clean check 后才能编辑。</div>' +
            '</div>' +
            '<div class="wt-actions">' +
              '<button class="wt-action" data-wt-copy="switch-guide">复制按需切换说明</button>' +
              '<button class="wt-action" data-wt-copy="json">复制 JSON</button>' +
              '<button class="wt-action" data-wt-copy="markdown">复制 AI 上下文</button>' +
            '</div>' +
          '</div>' +
          wtClassifyNote(selected) +
          '<div class="wt-content">' +
            wtRenderSessionPanel(selected) +
            wtRenderRiskPanel(selected, issues) +
          '</div>' +
          '<div class="wt-footer">' +
            '<div>全局：' + esc(directories.length) + ' 目录 · ' + esc(s.worktrees || 0) + ' worktree · ' + esc(s.tmux_ai_panes || 0) + ' AI pane · ' + esc(s.risks || 0) + ' 风险 · 快照 <span title="' + esc((data.export_files || {}).json || '') + '">' + esc(wtShortPath((data.export_files || {}).json)) + '</span></div>' +
            '<div title="' + esc(data.generated_at || '') + '">' + (data.cache && data.cache.hit ? '短缓存' : '新扫描') + ' · 只读</div>' +
          '</div>' +
        '</section>' +
      '</div>';
  }

  async function readNativeWorktreeDashboard(read) {
    const inventory = await read('/term/runtime/herdr-sessions?include_snapshot=true');
    const data = {runtime: 'herdr', worktrees: [], errors: []};
    for (const session of inventory.sessions || []) {
      if (!session.running) continue;
      if (!session.available) {
        data.errors.push({session: session.name, message: 'Network Error: Session 暂不可用'});
        continue;
      }
      const seen = new Set();
      for (const workspace of session.workspaces || []) {
        if (workspace.is_system || !workspace.cwd) continue;
        const key = workspace.repo_root || workspace.cwd;
        if (seen.has(key)) continue;
        seen.add(key);
        try {
          const params = new URLSearchParams({workspace_id: workspace.id, runtime_session: session.name});
          const result = await read('/term/runtime/worktrees?' + params);
          for (const item of result.worktrees || []) {
            data.worktrees.push({...item, session: session.name, repo_root: result.source?.repo_root || key});
          }
        } catch (error) {
          data.errors.push({session: session.name, workspace: workspace.label || workspace.id,
            message: error.message || '无法读取 Worktree'});
        }
      }
    }
    return data;
  }

  function renderNativeWorktreeDashboard(data) {
    worktreeDashboardData = data;
    worktreeBody.className = 'mc-body wt-body';
    worktreeBody.style.display = 'block';
    worktreeBody.replaceChildren();
    const summary = document.createElement('p');
    summary.textContent = 'Herdr Worktree · ' + data.worktrees.length + ' 项。分支和打开状态来自当前运行时。';
    worktreeBody.append(summary);
    const actions = document.createElement('div');
    for (const [kind, label] of [['json', '复制 JSON'], ['md', '复制 Markdown']]) {
      const button = document.createElement('button');
      button.type = 'button'; button.className = 'wt-mini-action';
      button.dataset.wtCopy = kind; button.textContent = label; actions.append(button);
    }
    worktreeBody.append(actions);
    for (const item of data.worktrees) {
      const card = document.createElement('section'); card.className = 'wt-section';
      const title = document.createElement('strong');
      title.textContent = item.session + ' · ' + (item.branch || 'detached');
      const detail = document.createElement('p');
      detail.style.cssText = 'white-space:pre-wrap;overflow-wrap:anywhere';
      detail.textContent = item.path + '\n' + (item.open_workspace_id ? '已打开：' + item.open_workspace_id : '未打开')
        + (item.locked ? ' · 已锁定' : '');
      card.append(title, detail); worktreeBody.append(card);
    }
    if (!data.worktrees.length && !data.errors.length) {
      const empty = document.createElement('p'); empty.textContent = '当前运行中的项目没有 Worktree。'; worktreeBody.append(empty);
    }
    for (const error of data.errors) {
      const message = document.createElement('p'); message.className = 'wt-risk-item warn';
      message.textContent = [error.session, error.workspace, error.message].filter(Boolean).join(' · ');
      worktreeBody.append(message);
    }
  }

  async function loadWorktreeDashboard(force) {
    if (!worktreeBody || worktreeBody.dataset.loading === '1') return;
    worktreeBody.dataset.loading = '1';
    worktreeDashboardData = null;
    worktreeBody.className = 'mc-body loading';
    worktreeBody.textContent = '正在读取 Herdr Session 与 Git Worktree…';
    if (worktreeRefreshBtn) worktreeRefreshBtn.textContent = '扫描中';
    try {
      const data = await readNativeWorktreeDashboard(async path => {
        const response = await fetch(API + path, {cache: 'no-store'});
        if (!response.ok) throw new Error('HTTP ' + response.status);
        return response.json();
      });
      renderNativeWorktreeDashboard(data);
    } catch (error) {
      worktreeBody.className = 'mc-body error';
      worktreeBody.style.display = 'block';
      worktreeBody.textContent = '扫描失败: ' + error.message;
    } finally {
      delete worktreeBody.dataset.loading;
      if (worktreeRefreshBtn) worktreeRefreshBtn.textContent = '扫描';
    }
  }

  async function copyWorktreeDashboard(kind, btn) {
    if (!worktreeDashboardData) await loadWorktreeDashboard(false);
    if (!worktreeDashboardData) throw new Error('请先成功扫描再复制');
    const data = worktreeDashboardData;
    const text = kind === 'json' ? JSON.stringify(data, null, 2)
      : ['# Herdr Worktree', ...data.worktrees.map(item =>
          '- ' + item.session + ' · ' + (item.branch || 'detached') + '\n  ' + item.path),
          ...data.errors.map(error => '- 未完成：' + [error.session, error.workspace, error.message].filter(Boolean).join(' · '))].join('\n');
    const ok = await copyTextSmart(text);
    if (btn) {
      const old = btn.textContent; btn.textContent = ok ? '已复制' : '复制失败';
      setTimeout(() => { btn.textContent = old; }, 1200);
    }
  }

  if (worktreeRefreshBtn) {
    worktreeRefreshBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      logEvent('worktree_dashboard_scan');
      loadWorktreeDashboard(true);
    });
  }
  if (worktreeBody) {
    worktreeBody.addEventListener('click', (e) => {
      const rootBtn = e.target && e.target.closest ? e.target.closest('[data-wt-root-select]') : null;
      if (rootBtn) {
        e.preventDefault();
        worktreeDashboardSelectedRoot = rootBtn.getAttribute('data-wt-root-select') || '';
        worktreeDashboardSelectedId = '';
        if (worktreeDashboardData) renderWorktreeDashboard(worktreeDashboardData);
        return;
      }
      const selectBtn = e.target && e.target.closest ? e.target.closest('[data-wt-select]') : null;
      if (selectBtn) {
        e.preventDefault();
        worktreeDashboardSelectedId = selectBtn.getAttribute('data-wt-select') || '';
        if (worktreeDashboardData) renderWorktreeDashboard(worktreeDashboardData);
        return;
      }
      const switchBtn = e.target && e.target.closest ? e.target.closest('[data-wt-switch-prompt]') : null;
      if (switchBtn) {
        e.preventDefault();
        copyWorktreeSwitchPrompt(switchBtn.getAttribute('data-wt-switch-prompt') || '', switchBtn).catch(err => {
          const old = switchBtn.textContent;
          switchBtn.textContent = '复制失败';
          setTimeout(() => { switchBtn.textContent = old; }, 1200);
          console.error(err);
        });
        return;
      }
      const btn = e.target && e.target.closest ? e.target.closest('[data-wt-copy]') : null;
      if (!btn) return;
      e.preventDefault();
      copyWorktreeDashboard(btn.getAttribute('data-wt-copy'), btn).catch(err => {
        const old = btn.textContent;
        btn.textContent = '复制失败';
        setTimeout(() => { btn.textContent = old; }, 1200);
        console.error(err);
      });
    });
  }

  function agentThemeVariables(css, presetId) {
    const colors = css || {};
    const purple = colors['--purple'] || colors['--mauve'] || colors['--blue'];
    const kakuText = presetId === 'kaku-light-day';
    return {
      '--agent-canvas': colors['--bg'],
      '--agent-surface': colors['--surface'],
      '--agent-raised': colors['--card'],
      '--agent-hover': `color-mix(in srgb, ${colors['--blue']} 10%, ${colors['--surface']})`,
      '--agent-line': colors['--border'],
      '--agent-line-strong': `color-mix(in srgb, ${colors['--text']} 24%, ${colors['--border']})`,
      '--agent-text': colors['--text'],
      '--agent-muted': colors['--sub'],
      '--agent-faint': `color-mix(in srgb, ${colors['--sub']} 72%, ${colors['--bg']})`,
      '--agent-sage': colors['--green'],
      '--agent-sage-strong': kakuText
        ? '#5C7508'
        : `color-mix(in srgb, ${colors['--green']} 82%, ${colors['--text']})`,
      '--agent-blue': colors['--blue'],
      '--agent-cyan': kakuText ? '#1F766F' : (colors['--cyan'] || colors['--green']),
      '--agent-purple': purple,
      '--agent-amber': kakuText ? '#8F6A00' : colors['--yellow'],
      '--agent-danger': colors['--red'],
      '--agent-code-bg': colors['--bg'],
      '--agent-code-text': colors['--text'],
      '--agent-code-accent': kakuText ? '#1F766F' : (colors['--cyan'] || colors['--green']),
    };
  }

  let zoomLevel = parseInt(localStorage.getItem(window.MiniDevicePrefs ? window.MiniDevicePrefs.key('terminal') : 'term_zoom')) || 14;
  const DISPLAY_STYLE_KEY = 'mini_display_style';
  const STYLE_PRESETS = {
    'termius-green': {
      label: 'termius-green',
      css: {
        '--bg': '#0b0f0c',
        '--surface': '#0f1713',
        '--card': '#15221b',
        '--border': '#244636',
        '--text': '#baf8ce',
        '--sub': '#80c7a0',
        '--green': '#6dffab',
        '--blue': '#5cc8ff',
        '--cyan': '#5cc8ff',
        '--purple': '#c084fc',
        '--mauve': '#c084fc',
        '--red': '#ff7c8f',
        '--yellow': '#ffd169',
      },
      termTheme: {background:'#0b0f0c', foreground:'#baf8ce', cursor:'#6dffab'},
      termFontFamily: '"Source Code Pro Medium","FiraCode Nerd Font Mono",Menlo,Monaco,"Courier New",monospace',
    },
    'popular-2025-tokyo-night': {
      label: 'popular-2025-tokyo-night',
      css: {
        '--bg': '#1a1b26',
        '--surface': '#16161e',
        '--card': '#24283b',
        '--border': '#414868',
        '--text': '#c0caf5',
        '--sub': '#9aa5ce',
        '--green': '#9ece6a',
        '--blue': '#7aa2f7',
        '--cyan': '#7dcfff',
        '--purple': '#bb9af7',
        '--mauve': '#bb9af7',
        '--red': '#f7768e',
        '--yellow': '#e0af68',
      },
      termTheme: {background:'#1a1b26', foreground:'#c0caf5', cursor:'#7aa2f7'},
      termFontFamily: '"JetBrains Mono","FiraCode Nerd Font Mono","Source Code Pro",Menlo,Monaco,"Courier New",monospace',
    },
    'kaku-light-day': {
      label: 'kaku-light-day',
      css: {
        '--bg': '#FFFCF0',
        '--surface': '#F2F0EB',
        '--card': '#FFFCF0',
        '--border': '#B8B7AD',
        '--text': '#100F0F',
        '--sub': '#575653',
        '--green': '#66800B',
        '--blue': '#205EA6',
        '--cyan': '#24837B',
        '--purple': '#A02F6F',
        '--mauve': '#A02F6F',
        '--red': '#AF3029',
        '--yellow': '#AD8301',
      },
      termTheme: {
        background:'#FFFCF0', foreground:'#100F0F', cursor:'#343331',
        cursorAccent:'#FFFCF0',
        selectionBackground:'#E8E6DB',
        black:'#100F0F', red:'#AF3029', green:'#66800B', yellow:'#AD8301',
        blue:'#205EA6', magenta:'#A02F6F', cyan:'#24837B', white:'#575653',
        brightBlack:'#6F6E69', brightRed:'#C03E35', brightGreen:'#768D21', brightYellow:'#BE9207',
        brightBlue:'#3171B2', brightMagenta:'#B74583', brightCyan:'#2F968D', brightWhite:'#403E3C',
      },
      termFontFamily: '"Source Code Pro Medium","JetBrains Mono","FiraCode Nerd Font Mono",Menlo,Monaco,"Courier New",monospace',
    },
    // 从 Grok CLI Dark Knight 截图采样：近纯黑底 + 淡紫标题强调 + 状态栏橄榄绿
    'grok-dark-knight': {
      label: 'grok-dark-knight',
      css: {
        '--bg': '#030304',
        '--surface': '#0a0a0e',
        '--card': '#121218',
        '--border': '#252530',
        '--text': '#e4e4e4',
        '--sub': '#8b8b9a',
        '--green': '#9ccc20',
        '--blue': '#70bae0',
        '--cyan': '#70bae0',
        '--purple': '#9a7ece',
        '--mauve': '#9a7ece',
        '--red': '#e05a5c',
        '--yellow': '#e0c070',
      },
      termTheme: {
        background: '#030304',
        foreground: '#e4e4e4',
        cursor: '#9a7ece',
        cursorAccent: '#030304',
        selectionBackground: '#252530',
        black: '#0a0a0e',
        red: '#e05a5c',
        green: '#9ccc20',
        yellow: '#e0c070',
        blue: '#70bae0',
        magenta: '#9a7ece',
        cyan: '#70bae0',
        white: '#e4e4e4',
        brightBlack: '#8b8b9a',
        brightRed: '#ff7a7c',
        brightGreen: '#b8f040',
        brightYellow: '#f0d080',
        brightBlue: '#90d0f0',
        brightMagenta: '#b89ce8',
        brightCyan: '#90d0f0',
        brightWhite: '#f5f5f5',
      },
      termFontFamily: '"JetBrains Mono","FiraCode Nerd Font Mono","Source Code Pro",Menlo,Monaco,"Courier New",monospace',
    },
    'sage-day': {
      label: '淡绿护眼',
      colorScheme: 'light',
      css: {
        '--bg': '#E8F0E5',
        '--surface': '#DFE9DC',
        '--card': '#F0F5ED',
        '--border': '#A9BBA5',
        '--text': '#293B30',
        '--sub': '#52664F',
        '--green': '#346840',
        '--blue': '#32615C',
        '--cyan': '#32665E',
        '--purple': '#71546D',
        '--mauve': '#71546D',
        '--red': '#A03F38',
        '--yellow': '#785B21',
      },
      termTheme: {"background": "#E8F0E5", "foreground": "#293B30", "cursor": "#346840", "cursorAccent": "#E8F0E5", "selectionBackground": "#BDCFB7", "black": "#293B30", "brightBlack": "#52664F", "red": "#A03F38", "brightRed": "#A03F38", "green": "#346840", "brightGreen": "#346840", "yellow": "#785B21", "brightYellow": "#785B21", "blue": "#32615C", "brightBlue": "#32615C", "magenta": "#71546D", "brightMagenta": "#71546D", "cyan": "#32665E", "brightCyan": "#32665E", "white": "#52664F", "brightWhite": "#52664F"},
      termFontFamily: '"Source Code Pro Medium","JetBrains Mono",Menlo,Monaco,monospace',
    },
    'comfort-night': {
      label: '舒适夜间',
      colorScheme: 'dark',
      css: {
        '--bg': '#202724',
        '--surface': '#262E2A',
        '--card': '#303A34',
        '--border': '#526057',
        '--text': '#D5DDD1',
        '--sub': '#A6B3A2',
        '--green': '#A3BE98',
        '--blue': '#9AB9AD',
        '--cyan': '#9CBDB3',
        '--purple': '#BAABC0',
        '--mauve': '#BAABC0',
        '--red': '#E0A09A',
        '--yellow': '#D0BC8D',
      },
      termTheme: {"background": "#202724", "foreground": "#D5DDD1", "cursor": "#A3BE98", "cursorAccent": "#202724", "selectionBackground": "#46574A", "black": "#202724", "brightBlack": "#A6B3A2", "red": "#E0A09A", "brightRed": "#E0A09A", "green": "#A3BE98", "brightGreen": "#A3BE98", "yellow": "#D0BC8D", "brightYellow": "#D0BC8D", "blue": "#9AB9AD", "brightBlue": "#9AB9AD", "magenta": "#BAABC0", "brightMagenta": "#BAABC0", "cyan": "#9CBDB3", "brightCyan": "#9CBDB3", "white": "#D5DDD1", "brightWhite": "#D5DDD1"},
      termFontFamily: '"Source Code Pro Medium","JetBrains Mono",Menlo,Monaco,monospace',
    },
  };
  window.STYLE_PRESETS = STYLE_PRESETS;
  window.getMiniDisplayStylePreset = () => (
    STYLE_PRESETS[window.displayStyleId]
    || STYLE_PRESETS['termius-green']
  );
  let displayStyleId = window.MiniPrefs
    ? window.MiniPrefs.getTheme({defaultTheme: 'termius-green'})
    : (localStorage.getItem(DISPLAY_STYLE_KEY) || 'termius-green');

  // --- Display fonts (3 coding-oriented sets; local woff2 only, CSP font-src 'self') ---
  // 1 default: system UI + SF Mono/Menlo
  // 2 maple: MiniMapleCN = Maple Mono CN (中英编程混排，中文会变)
  // 3 sarasa: MiniSarasaMono = Sarasa Mono SC 更纱黑体等宽（中文编程标配）
  // Legacy: jetbrains / wenkai map to sarasa (jetbrains has almost no CJK → looked "unchanged")
  const DISPLAY_FONT_KEY = 'mini_display_font';
  const FONT_PRESETS = {
    default: {
      id: 'default',
      label: '系统默认',
      ui: '-apple-system,system-ui,"Segoe UI","PingFang SC","Hiragino Sans GB","Noto Sans SC",sans-serif',
      mono: 'ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace',
      termFontFamily: '"Source Code Pro Medium","FiraCode Nerd Font Mono",Menlo,Monaco,"Courier New",monospace',
      loadFamilies: [],
    },
    maple: {
      id: 'maple',
      label: 'Maple 中文编程等宽',
      ui: '"MiniMapleCN","Maple Mono CN","PingFang SC","Noto Sans SC",system-ui,sans-serif',
      mono: '"MiniMapleCN","Maple Mono CN",ui-monospace,Menlo,monospace',
      termFontFamily: '"MiniMapleCN","Maple Mono CN",Menlo,Monaco,monospace',
      loadFamilies: ['MiniMapleCN'],
    },
    sarasa: {
      id: 'sarasa',
      label: '更纱黑体等宽',
      ui: '"MiniSarasaMono","Sarasa Mono SC","PingFang SC","Noto Sans SC",system-ui,sans-serif',
      mono: '"MiniSarasaMono","Sarasa Mono SC",ui-monospace,Menlo,monospace',
      termFontFamily: '"MiniSarasaMono","Sarasa Mono SC",Menlo,Monaco,monospace',
      loadFamilies: ['MiniSarasaMono'],
    },
  };
  window.FONT_PRESETS = FONT_PRESETS;
  window.getMiniDisplayFontPreset = () => (
    FONT_PRESETS[window.displayFontId] || FONT_PRESETS.default
  );
  let displayFontId = localStorage.getItem(DISPLAY_FONT_KEY) || 'default';
  if (!FONT_PRESETS[displayFontId]) displayFontId = 'default';
  window.displayFontId = displayFontId;
  const fontCurrentEl = document.getElementById('font-current');

  function preloadDisplayFontFamilies(families) {
    if (!families || !families.length || !document.fonts || !document.fonts.load) {
      return Promise.resolve();
    }
    // Warm local woff2 faces so mobile/desktop paint with the real family, not fallbacks.
    return Promise.all(
      families.map((family) => {
        const name = String(family || '').trim();
        if (!name) return Promise.resolve();
        return document.fonts.load('16px "' + name + '"').catch(() => null);
      })
    );
  }

  function measurePreviewWidth(text, family, sizePx) {
    const el = document.createElement('span');
    el.style.cssText = 'position:absolute;left:-9999px;white-space:nowrap;font:600 '
      + (sizePx || 18) + 'px ' + family;
    el.textContent = text;
    document.body.appendChild(el);
    const width = el.getBoundingClientRect().width;
    el.remove();
    return Math.round(width);
  }

  function refreshFontLivePreview(preset) {
    const sample = document.getElementById('font-live-sample');
    const label = document.getElementById('font-live-label')
      || document.querySelector('#font-live-preview .lbl');
    const fp = document.getElementById('font-live-fp');
    if (sample) {
      sample.style.setProperty('font-family', preset.mono, 'important');
      // Force a layout tick so mobile Safari repaints the face after font load.
      const t = sample.textContent;
      sample.textContent = '';
      sample.textContent = t;
    }
    if (label) {
      label.textContent = '实时预览 · ' + preset.label + '（下方指纹必须跟着变）';
    }
    if (fp) {
      const mono = preset.mono;
      const latin = measurePreviewWidth('HelloCode0O1lI', mono, 18);
      const cjk = measurePreviewWidth('你好世界编程远程', mono, 18);
      const primary = String(mono).split(',')[0].replace(/["']/g, '').trim();
      fp.textContent = '实际字体：' + primary
        + ' · 英文宽 ' + latin + 'px'
        + ' · 中文宽 ' + cjk + 'px'
        + ' · data-mini-font=' + (document.documentElement.dataset.miniFont || '');
      fp.style.setProperty('font-family', mono, 'important');
    }
  }

  function applyDisplayFont(id, save) {
    const requested = String(id || 'default');
    // Migrate old presets: wenkai/jetbrains → sarasa (CJK coding mono users can actually see).
    const normalized = (requested === 'wenkai' || requested === 'jetbrains')
      ? 'sarasa'
      : requested;
    const resolved = FONT_PRESETS[normalized] ? normalized : 'default';
    const preset = FONT_PRESETS[resolved];
    const root = document.documentElement;
    root.dataset.miniFont = resolved;
    root.style.setProperty('--mini-font-ui', preset.ui);
    root.style.setProperty('--mini-font-mono', preset.mono);
    displayFontId = resolved;
    window.displayFontId = resolved;
    if (save || requested === 'wenkai' || requested === 'jetbrains') {
      localStorage.setItem(DISPLAY_FONT_KEY, resolved);
      if (window.MiniUiPrefs && typeof window.MiniUiPrefs.persistAll === 'function') {
        window.MiniUiPrefs.persistAll();
      }
    }
    if (fontCurrentEl) fontCurrentEl.textContent = '当前：' + preset.label;
    document.querySelectorAll('.font-item').forEach((btn) => {
      const active = btn.dataset.font === resolved;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    refreshFontLivePreview(preset);
    // Keep xterm on the same family when a Terminal instance exists.
    const applyTermFace = () => {
      if (typeof term === 'undefined' || !term) return;
      try {
        const stylePreset = window.getMiniDisplayStylePreset
          ? window.getMiniDisplayStylePreset()
          : null;
        term.options.fontFamily = preset.termFontFamily
          || (stylePreset && stylePreset.termFontFamily)
          || term.options.fontFamily;
        if (typeof fitAddon !== 'undefined' && fitAddon) fitAddon.fit();
        if (typeof wsResize === 'function') wsResize();
      } catch (_) {}
      refreshFontLivePreview(preset);
    };
    applyTermFace();
    preloadDisplayFontFamilies(preset.loadFamilies).then(applyTermFace);
    return resolved;
  }

  applyDisplayFont(displayFontId, false);
  document.querySelectorAll('.font-item').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.font;
      applyDisplayFont(id, true);
      if (typeof logEvent === 'function') logEvent('display_font_switch', {font: id});
      if (typeof showToast === 'function') {
        showToast('字体：' + (FONT_PRESETS[id]?.label || id));
      }
    });
  });

  const encoder = new TextEncoder();
  const decoder = new TextDecoder('utf-8',{fatal:false});
  const preferCopySheet = (
    (window.matchMedia && window.matchMedia('(pointer: coarse)').matches) ||
    /iPhone|iPad|iPod|Android/i.test(navigator.userAgent || '')
  );

  function renderZoomLabel() {
    if (zoomValueEl) zoomValueEl.textContent = zoomLevel + 'px';
  }

  function setZoom(level) {
    const next = Math.max(8, Math.min(24, level));
    zoomLevel = next;
    localStorage.setItem(window.MiniDevicePrefs ? window.MiniDevicePrefs.key('terminal') : 'term_zoom', String(zoomLevel));
    if (window.MiniUiPrefs && typeof window.MiniUiPrefs.persistAll === 'function') {
      window.MiniUiPrefs.persistAll();
    }
    renderZoomLabel();
    if (term) {
      term.options.fontSize = zoomLevel;
      fitAddon.fit();
      wsResize();
    }
  }

  zoomOutSettingBtn?.addEventListener('click', () => setZoom(zoomLevel - 2));
  zoomInSettingBtn?.addEventListener('click', () => setZoom(zoomLevel + 2));
  renderZoomLabel();
  // Page zoom (desktop + mobile). APIs live on window from mini-viewport.js.
  const pageZoomStep = () => Number(window.MINI_PAGE_ZOOM_STEP) || 0.05;
  const pageZoomGet = () => (typeof window.miniPageZoom === 'number' ? window.miniPageZoom : 1);
  pageZoomOutSettingBtn?.addEventListener('click', () => {
    if (typeof window.setMiniPageZoom === 'function') window.setMiniPageZoom(pageZoomGet() - pageZoomStep());
  });
  pageZoomInSettingBtn?.addEventListener('click', () => {
    if (typeof window.setMiniPageZoom === 'function') window.setMiniPageZoom(pageZoomGet() + pageZoomStep());
  });
  pageZoomResetSettingBtn?.addEventListener('click', () => {
    // Unified default is 100% on all platforms (see mini-viewport.js v4).
    const def = (typeof window.defaultMiniPageZoom === 'function')
      ? window.defaultMiniPageZoom()
      : 1;
    if (typeof window.setMiniPageZoom === 'function') window.setMiniPageZoom(def);
  });
  if (typeof window.renderMiniPageZoomLabel === 'function') window.renderMiniPageZoomLabel();
  if (typeof window.applyMiniPageZoom === 'function') window.applyMiniPageZoom();
  window.addEventListener('resize', () => {
    if (typeof window.applyMiniPageZoom === 'function') window.applyMiniPageZoom();
  }, {passive:true});

  function applyDisplayStyle(id, save) {
    const requested = id || 'termius-green';
    let resolved = STYLE_PRESETS[requested] ? requested : 'termius-green';
    let shared = null;
    if (window.MiniPrefs) {
      shared = window.MiniPrefs.applyTheme(requested, {persist: save, presets: STYLE_PRESETS});
      resolved = shared.resolvedTheme;
    }
    const preset = STYLE_PRESETS[resolved] || STYLE_PRESETS['termius-green'];
    Object.entries(agentThemeVariables(preset.css, resolved)).forEach(([key, value]) => {
      document.documentElement.style.setProperty(key, value);
    });
    document.documentElement.style.colorScheme = preset.colorScheme || (resolved === 'kaku-light-day' ? 'light' : 'dark');
    displayStyleId = (STYLE_PRESETS[requested] || requested === 'system') ? requested : 'termius-green';
    window.displayStyleId = resolved;
    if (!shared) {
      Object.entries(preset.css).forEach(([k, v]) => document.documentElement.style.setProperty(k, v));
      if (save) localStorage.setItem(DISPLAY_STYLE_KEY, displayStyleId);
    }
    if (styleCurrentEl) {
      styleCurrentEl.textContent = '当前：' + (displayStyleId === 'system' ? ('system / ' + preset.label) : preset.label);
    }
    document.querySelectorAll('.style-item').forEach(btn => {
      const active = btn.dataset.style === displayStyleId || btn.dataset.style === resolved;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
    // 同步浏览器地址栏/standalone 状态条底色
    try {
      const meta = document.querySelector('meta[name="theme-color"]');
      if (meta && preset.css && preset.css['--bg']) meta.setAttribute('content', preset.css['--bg']);
    } catch (_) {}
    if (term) {
      term.options.theme = preset.termTheme;
      // Font pack wins over theme term face so Settings → 界面字体 stays sticky.
      const fontPreset = (window.getMiniDisplayFontPreset && window.getMiniDisplayFontPreset())
        || null;
      term.options.fontFamily = (fontPreset && fontPreset.termFontFamily)
        || preset.termFontFamily;
      fitAddon.fit();
      wsResize();
      focusTerminal();
    }
  }

  applyDisplayStyle(displayStyleId, false);
  window.addEventListener('mini:prefs', (e) => {
    const detail = (e && e.detail) || {};
    if (detail.source !== 'sync') return;
    if (detail.theme && detail.theme !== displayStyleId) applyDisplayStyle(detail.theme, false);
    if (detail.font && detail.font !== displayFontId) applyDisplayFont(detail.font, false);
  });
  const systemThemeQuery = window.matchMedia
    ? window.matchMedia('(prefers-color-scheme: light)')
    : null;
  if (systemThemeQuery && typeof systemThemeQuery.addEventListener === 'function') {
    systemThemeQuery.addEventListener('change', () => {
      if (displayStyleId === 'system') applyDisplayStyle('system', false);
    });
  }
  document.querySelectorAll('.style-item').forEach(btn => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.style;
      applyDisplayStyle(id, true);
      logEvent('display_style_switch', {style: id});
      showToast('已切换到 ' + (STYLE_PRESETS[id]?.label || id));
    });
  });
