(function (global) {
  'use strict';

  const REWIND_NAVIGATION = Object.freeze({
    Up: Object.freeze({action: 'rewind_prev', label: '↑', pending: '↑'}),
    Down: Object.freeze({action: 'rewind_next', label: '↓', pending: '↓'}),
    Enter: Object.freeze({action: 'rewind_confirm', label: '确认', pending: '确认'}),
    Escape: Object.freeze({action: 'rewind_cancel', label: '取消', pending: '取消'}),
  });
  const CONTROL_REQUEST_TTL_MS = 45000;

  const REMOTE_BACKENDS = {
    claude: {
      id: 'claude',
      label: 'Claude',
      color: 'orange',
      transcript: '/term/claude/transcript',
      // 注意：/term/claude/sessions 已被「列 tmux panes」占用，按 cwd 列会话走 cwd-sessions
      sessions: '/term/claude/cwd-sessions',
      allSessions: '/term/claude/all-sessions',
      projects: '/term/claude/projects',
      commands: '/term/claude/commands',
      paneSig: '/term/claude/pane-sig',
      organize: '/term/claude/organize-active-sessions',
      organizeActive: '/term/claude/organize-active-sessions',
      usage: '/usage/claude',
      launchers: [
        { id: 'claude-s', label: 'claude-s', command: 'claude-s' },
      ],
      sigils: ['/'],
      queueSupported: true,
      control: {
        stopAction: 'stop_turn',
        rewindAction: 'open_rewind',
        supportsRewind: true,
        stopStates: ['thinking', 'streaming', 'tools', 'working', 'cancelling'],
        stopLabel: '停止 Claude 输出',
        rewindLabel: '打开 Claude 回退选择',
        rewindNavigation: REWIND_NAVIGATION,
        confirmStrategy: 'explicit-second-click',
        cancelTimeoutMs: 8000,
        requestTtlMs: CONTROL_REQUEST_TTL_MS,
      },
    },
    codex: {
      id: 'codex',
      label: 'Codex',
      color: 'blue',
      transcript: '/term/codex/transcript',
      sessions: '/term/codex/sessions',
      allSessions: '/term/codex/all-sessions',
      projects: '/term/codex/projects',
      commands: '/term/codex/commands',
      paneSig: '/term/codex/pane-sig',
      organize: '/term/codex/organize-active-sessions',
      organizeActive: '/term/codex/organize-active-sessions',
      usage: '/usage/codex',
      launchers: [
        { id: 'codex', label: 'codex', command: 'codex' },
        { id: 'codex-s', label: 'codex-s', command: 'codex-s' },
      ],
      sigils: ['/', '$'],
      queueSupported: true,
      control: {
        stopAction: 'stop_turn',
        rewindAction: 'open_rewind',
        supportsRewind: true,
        stopStates: ['thinking', 'streaming', 'tools', 'working', 'cancelling'],
        stopLabel: '停止 Codex 输出',
        rewindLabel: '编辑上一条消息并从该处继续',
        rewindNavigation: REWIND_NAVIGATION,
        confirmStrategy: 'explicit-second-click',
        cancelTimeoutMs: 8000,
        requestTtlMs: CONTROL_REQUEST_TTL_MS,
      },
    },
    grok: {
      id: 'grok',
      label: 'Grok',
      color: 'purple',
      transcript: '/term/grok/transcript',
      sessions: '/term/grok/sessions',
      allSessions: '/term/grok/all-sessions',
      projects: '/term/grok/projects',
      commands: '/term/grok/commands',
      paneSig: '/term/grok/pane-sig',
      organize: '/term/grok/organize-active-sessions',
      organizeActive: '/term/grok/organize-active-sessions',
      usage: '/usage/grok',
      launchers: [
        { id: 'grok', label: 'grok', command: 'grok' },
        { id: 'grok-continue', label: 'grok --continue', command: 'grok --continue' },
      ],
      sigils: ['/', '$'],
      queueSupported: true,
      control: {
        stopAction: 'stop_turn',
        rewindAction: 'open_rewind',
        supportsRewind: true,
        stopStates: ['thinking', 'streaming', 'tools', 'working', 'cancelling'],
        stopLabel: '停止 Grok 输出',
        rewindLabel: '打开 Grok Rewind',
        rewindNavigation: REWIND_NAVIGATION,
        confirmStrategy: 'explicit-second-click',
        cancelTimeoutMs: 8000,
        requestTtlMs: CONTROL_REQUEST_TTL_MS,
      },
    },
  };

  const REMOTE_BACKEND_ORDER = ['claude', 'codex', 'grok'];

  function backendMeta(id) {
    return REMOTE_BACKENDS[id] || null;
  }

  function backendLabel(id) {
    const meta = backendMeta(id);
    return meta ? meta.label : (id || 'Agent');
  }

  function isRemoteBackend(id) {
    return !!REMOTE_BACKENDS[id];
  }

  function supportsTranscript(id) {
    return isRemoteBackend(id);
  }

  function controlPolicy(id) {
    const meta = backendMeta(id);
    return meta && meta.control ? meta.control : null;
  }

  function canStop(id, state) {
    const policy = controlPolicy(id);
    const normalized = String(state || '').toLowerCase();
    return !!(policy && policy.stopStates.includes(normalized));
  }

  function canRequestRewind(id, context) {
    const policy = controlPolicy(id);
    const value = context || {};
    return !!(
      policy && policy.supportsRewind &&
      String(value.state || '').toLowerCase() === 'idle' &&
      value.pendingSend !== true &&
      value.stale !== true
    );
  }

  function canRewind(id, context) {
    return canRequestRewind(id, context) && (context || {}).composerEmpty === true;
  }

  function makeControlConfirmToken(paneId, backend, action, timeoutMs, now) {
    const issuedAt = Number.isFinite(Number(now)) ? Number(now) : Date.now();
    const duration = Math.max(0, Number(timeoutMs) || 0);
    return Object.freeze({
      paneId: String(paneId || ''),
      backend: String(backend || '').toLowerCase(),
      action: String(action || '').toLowerCase(),
      until: issuedAt + duration,
    });
  }

  function controlConfirmMatches(token, paneId, backend, action, now) {
    if (!token || typeof token !== 'object') return false;
    const checkedAt = Number.isFinite(Number(now)) ? Number(now) : Date.now();
    return token.paneId === String(paneId || '') &&
      token.backend === String(backend || '').toLowerCase() &&
      token.action === String(action || '').toLowerCase() &&
      Number(token.until) >= checkedAt;
  }

  function controlObservationMatches(entry, current) {
    entry = entry || {};
    current = current || {};
    const pairs = [
      [String(entry.paneId || ''), String(current.paneId || '')],
      [String(entry.backend || '').toLowerCase(), String(current.backend || '').toLowerCase()],
      [String(entry.panePid || ''), String(current.panePid || '')],
      [String(entry.sessionId || ''), String(current.sessionId || '')],
    ];
    return pairs.every(([bound, observed]) => !bound || (!!observed && bound === observed));
  }

  function evaluateStopConfirmation(entry, observation) {
    entry = entry || {};
    observation = observation || {};
    const status = String(observation.status || 'unknown').toLowerCase();
    const baselineEtag = String(entry.baselineEtag || '');
    const currentEtag = String(observation.currentEtag || '');
    const transcriptChanged = !!(
      baselineEtag && currentEtag && baselineEtag !== currentEtag
    );
    const etagBoundaryAvailable = !!(baselineEtag && currentEtag);
    const interruptedAfterRequest = observation.interruptedAfterRequest === true;
    const newInterrupted = observation.newInterrupted === true;
    const eventBoundaryFresh = interruptedAfterRequest;
    const observedBusy = canStop(entry.backend, status) && (
      entry.baselineLoaded !== true || !etagBoundaryAvailable || transcriptChanged
    );
    const confirmedByEvent = newInterrupted && eventBoundaryFresh;
    const confirmedByTransition = status === 'idle' &&
      entry.observedBusyAfterRequest === true &&
      (!etagBoundaryAvailable || transcriptChanged);
    return {
      confirmed: confirmedByEvent || confirmedByTransition,
      observedBusy,
      transcriptChanged,
      reason: confirmedByEvent ? 'system_event' : (confirmedByTransition ? 'busy_to_idle' : ''),
    };
  }

  function retryStateAfterControlError(previous, error) {
    const state = Object.assign({}, previous || {});
    const value = error || {};
    const code = String(value.code || '');
    const status = Number(value.status || 0);
    if (['retry_source_missing', 'retry_source_mismatch', 'retry_already_used'].includes(code)) {
      return Object.assign(state, {mode: 'remove'});
    }
    if (code === 'tmux_send_failed' || status === 409) {
      return Object.assign(state, {
        mode: 'retryable',
        retryUsed: false,
        retryAttemptAt: 0,
        status: 'unconfirmed',
        confirmed: false,
      });
    }
    return Object.assign(state, {
      mode: 'exhausted',
      retryUsed: true,
      status: 'exhausted',
      confirmed: false,
    });
  }

  function transcriptPageRequestMatches(request, current, response) {
    request = request || {};
    current = current || {};
    const hasResponse = response != null;
    response = response || {};
    if (String(request.paneId || '') !== String(current.paneId || '')) return false;
    if (String(request.backend || '') !== String(current.backend || '')) return false;
    if (String(request.cwd || '') !== String(current.cwd || '')) return false;
    if (Boolean(request.includeTools) !== Boolean(current.includeTools)) return false;
    const requestSession = String(request.session || '');
    if (!requestSession) return true;
    if (requestSession !== String(current.session || '')) return false;
    if (!hasResponse) return true;
    return requestSession === String(response.session_id || '');
  }

  /**
   * Production older-history fetch gate (main loadOlderTranscript).
   * Non-2xx / error body: identity only — never require success envelope session_id
   * (FastAPI 409 is often `{detail: ...}` with no session_id).
   * 2xx: identity + response session envelope when request had a session.
   */
  function acceptOlderHistoryFetch(request, current, fetchResult, isCurrentRequest) {
    if (typeof isCurrentRequest === 'function' && !isCurrentRequest()) {
      return { accept: false, reason: 'stale_request', forRecovery: false };
    }
    fetchResult = fetchResult || {};
    const status = Number(fetchResult.status) || 0;
    const body = fetchResult.body;
    const ok = status >= 200 && status < 300;
    // Identity without body first (works for both ok and error).
    if (!transcriptPageRequestMatches(request, current || {}, null)) {
      return { accept: false, reason: 'identity_mismatch', forRecovery: false, status, body };
    }
    if (!ok) {
      return { accept: true, reason: 'error', forRecovery: true, status, body };
    }
    if (!transcriptPageRequestMatches(request, current || {}, body)) {
      return { accept: false, reason: 'response_session_mismatch', forRecovery: false, status, body };
    }
    return { accept: true, reason: 'ok', forRecovery: false, status, body };
  }

  /** Read structured API error code from FastAPI body (`detail.code` or top-level `code`). */
  function transcriptErrorCode(body) {
    if (!body || typeof body !== 'object') return '';
    if (body.detail && typeof body.detail === 'object' && body.detail.code != null) {
      return String(body.detail.code);
    }
    if (body.code != null) return String(body.code);
    return '';
  }

  /** Only structured cursor-invalid 409 may clear cursors and snapshot-recover. */
  function isTranscriptCursorInvalid409(errOrBody, statusHint) {
    const status = Number(
      (errOrBody && errOrBody.status != null) ? errOrBody.status : (statusHint != null ? statusHint : 409)
    ) || 0;
    if (status !== 409) return false;
    const body = (errOrBody && Object.prototype.hasOwnProperty.call(errOrBody, 'body'))
      ? errOrBody.body
      : errOrBody;
    return transcriptErrorCode(body) === 'transcript_cursor_invalid';
  }

  /**
   * Production adapter: one-shot typed-409 recovery for older history (main × all backends).
   * - only `transcript_cursor_invalid` clears cursors + one snapshot
   * - other 409s are error display only (snapshotCalls=0, store/cursors unchanged)
   * - re-check isCurrentRequest AFTER await fetchSnapshot; stale => no banner/poll/render
   * - snapshot rejection settles safely (no unhandled rejection)
   */
  async function recoverOlderTranscriptOnError(opts) {
    opts = opts || {};
    const err = opts.err || {};
    const status = Number(err.status) || 0;
    const body = err.body || {};
    const isCurrentRequest = typeof opts.isCurrentRequest === 'function'
      ? opts.isCurrentRequest
      : () => true;
    let snapshotCalls = 0;
    let bannerCalls = 0;
    if (!isCurrentRequest()) {
      return { advanced: false, snapshotCalls: 0, bannerCalls: 0, aborted: true, handled: true };
    }
    if (status !== 409) {
      if (typeof opts.onErrorBanner === 'function') {
        bannerCalls += 1;
        opts.onErrorBanner(err);
      }
      return { advanced: false, snapshotCalls: 0, bannerCalls, handled: false, aborted: false };
    }
    // Ordinary pane/cwd/etc 409: surface error only — do not clear cursors or snapshot.
    if (!isTranscriptCursorInvalid409({ status, body })) {
      if (typeof opts.onErrorBanner === 'function') {
        bannerCalls += 1;
        opts.onErrorBanner(err);
      }
      return {
        advanced: false,
        snapshotCalls: 0,
        bannerCalls,
        handled: true,
        aborted: false,
        retry: false,
        reason: 'non_cursor_409',
      };
    }
    const plan = planTranscript409Recovery({
      backend: opts.backend,
      body: body,
      store: opts.store || {},
      alreadyRetried: opts.alreadyRetried === true,
    });
    if (typeof opts.applyPlan === 'function') opts.applyPlan(plan);
    if (plan.retry && typeof opts.fetchSnapshot === 'function') {
      snapshotCalls += 1;
      let snapResult = null;
      try {
        snapResult = await opts.fetchSnapshot(plan);
      } catch (snapErr) {
        // Snapshot failure must not escape as unhandled rejection.
        if (!isCurrentRequest()) {
          return {
            advanced: false,
            snapshotCalls,
            bannerCalls: 0,
            aborted: true,
            handled: true,
            plan,
            retry: !!plan.retry,
            recovered: false,
            snapshotError: true,
          };
        }
        if (typeof opts.onErrorBanner === 'function') {
          bannerCalls += 1;
          opts.onErrorBanner(snapErr || err);
        }
        return {
          advanced: false,
          snapshotCalls,
          bannerCalls,
          plan,
          handled: true,
          aborted: false,
          retry: !!plan.retry,
          recovered: false,
          snapshotError: true,
          snapshotResult: null,
        };
      }
      // Critical: post-await lifecycle check after snapshot settles.
      if (!isCurrentRequest()) {
        return {
          advanced: false,
          snapshotCalls,
          bannerCalls: 0,
          aborted: true,
          handled: true,
          plan,
          retry: !!plan.retry,
          recovered: false,
          snapshotResult: snapResult,
        };
      }
      // Explicit failure: false / {ok:false}. Bare undefined (legacy void resolve)
      // still counts as success only when no validateSnapshot is provided; production
      // loadTranscript always returns {ok:true|false}.
      const explicitFail = (
        snapResult === false ||
        (typeof snapResult === 'object' && snapResult !== null && snapResult.ok === false)
      );
      const explicitOk = !explicitFail;
      let validated = explicitOk;
      if (validated && typeof opts.validateSnapshot === 'function') {
        try {
          validated = !!opts.validateSnapshot(snapResult, plan);
        } catch (_) {
          validated = false;
        }
      }
      if (!validated) {
        if (typeof opts.onErrorBanner === 'function') {
          bannerCalls += 1;
          opts.onErrorBanner(err);
        }
        return {
          advanced: false,
          snapshotCalls,
          bannerCalls,
          plan,
          handled: true,
          aborted: false,
          retry: !!plan.retry,
          recovered: false,
          snapshotError: true,
          snapshotResult: snapResult,
        };
      }
      // Success recovery: do NOT re-surface the original 409 as an error banner.
      return {
        advanced: false,
        snapshotCalls,
        bannerCalls: 0,
        plan,
        handled: true,
        aborted: false,
        retry: !!plan.retry,
        recovered: true,
        snapshotResult: snapResult,
      };
    }
    // No snapshot (already_retried / missing fetcher): still-current shows final error once.
    if (!isCurrentRequest()) {
      return {
        advanced: false,
        snapshotCalls,
        bannerCalls: 0,
        aborted: true,
        handled: true,
        plan,
        retry: !!plan.retry,
        recovered: false,
      };
    }
    if (typeof opts.onErrorBanner === 'function') {
      bannerCalls += 1;
      opts.onErrorBanner(err);
    }
    return {
      advanced: false,
      snapshotCalls,
      bannerCalls,
      plan,
      handled: true,
      aborted: false,
      retry: !!plan.retry,
      recovered: false,
    };
  }

  /** Bump request/view/nav generations so in-flight split work becomes stale. */
  function invalidateSplitLifecycleState(st) {
    if (!st) return null;
    st.viewGeneration = (Number(st.viewGeneration) || 0) + 1;
    st.requestSeq = (Number(st.requestSeq) || 0) + 1;
    st.navGeneration = (Number(st.navGeneration) || 0) + 1;
    return st;
  }

  /**
   * Plan split panel remap by pane identity.
   * Unchanged pane@slot pairs are kept; moved/removed/replaced slots are invalidated.
   */
  function planSplitPanelRemap(prevSlots, nextSlots) {
    prevSlots = prevSlots || {};
    nextSlots = nextSlots || {};
    const prevPaneToSlot = {};
    const nextPaneToSlot = {};
    Object.keys(prevSlots).forEach((slot) => {
      const paneId = String(prevSlots[slot] || '').trim();
      if (paneId) prevPaneToSlot[paneId] = slot;
    });
    Object.keys(nextSlots).forEach((slot) => {
      const paneId = String(nextSlots[slot] || '').trim();
      if (paneId) nextPaneToSlot[paneId] = slot;
    });
    const keep = [];
    const move = [];
    const remove = [];
    const invalidateSlots = new Set();
    Object.keys(prevPaneToSlot).forEach((paneId) => {
      const from = prevPaneToSlot[paneId];
      const to = nextPaneToSlot[paneId];
      if (!to) {
        remove.push({ slot: from, paneId });
        invalidateSlots.add(from);
      } else if (to !== from) {
        move.push({ from, to, paneId });
        invalidateSlots.add(from);
      } else {
        keep.push({ slot: from, paneId });
      }
    });
    // Slot replaced by a different pane also invalidates that slot's old work.
    Object.keys(prevSlots).forEach((slot) => {
      const prevPane = String(prevSlots[slot] || '').trim();
      const nextPane = String(nextSlots[slot] || '').trim();
      if (prevPane && nextPane && prevPane !== nextPane) invalidateSlots.add(slot);
      if (prevPane && !nextPane) invalidateSlots.add(slot);
    });
    return {
      keep,
      move,
      remove,
      invalidateSlots: Array.from(invalidateSlots),
    };
  }

  /**
   * Split previous-question still-current check.
   * Requires: enabled, map identity, navGeneration, pane, store.
   */
  function splitNavigationStillCurrent(capture, live) {
    if (!capture || !live) return false;
    if (live.enabled !== true) return false;
    if (capture.stateRef != null && live.mapEntry != null && capture.stateRef !== live.mapEntry) {
      return false;
    }
    if (Number(live.navGeneration) !== Number(capture.navGeneration)) return false;
    if (String(live.paneId || '') !== String(capture.paneId || '')) return false;
    if (capture.storeRef && live.storeRef && capture.storeRef !== live.storeRef) return false;
    if (capture.viewGeneration != null &&
        live.viewGeneration != null &&
        Number(live.viewGeneration) !== Number(capture.viewGeneration)) {
      return false;
    }
    return true;
  }

  function systemEventEquivalenceKey(message) {
    if (!message || message.kind !== 'system_event') return '';
    const backend = String(message.backend || '').trim().toLowerCase();
    const family = String(message.event_family || '').trim().toLowerCase();
    let turnKey = String(message.turn_key || '').trim();
    if (String(message.source || '') === 'pane_capture') {
      turnKey = turnKey.replace(/^%[0-9A-Za-z_-]{1,30}:/, '');
    }
    if (!backend || !family || !turnKey) return '';
    const discriminator = String(message.event_discriminator || '')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
    return [backend, turnKey, family, discriminator].join('\x1f');
  }

  function preferStructuredSystemEvents(messages) {
    const list = Array.isArray(messages) ? messages : [];
    const structuredKeys = new Set();
    list.forEach(message => {
      if (!message || String(message.source || '') === 'pane_capture') return;
      const key = systemEventEquivalenceKey(message);
      if (key) structuredKeys.add(key);
    });
    return list.filter(message => {
      if (!message || String(message.source || '') !== 'pane_capture') return true;
      const key = systemEventEquivalenceKey(message);
      return !key || !structuredKeys.has(key);
    });
  }

  function filterPanes(panes, filter) {
    const list = Array.isArray(panes) ? panes : [];
    if (!filter || filter === 'all') {
      return list.filter(p => isRemoteBackend(p.backend) || p.is_claude_candidate);
    }
    return list.filter(p => p.backend === filter);
  }

  // ── Protocol v2 keyed transcript store (pure, Node/fake-DOM testable) ────
  const INTERNAL_TEXT_RE = new RegExp(
    [
      '<recommended_plugins\\b',
      '<system-reminder\\b',
      '<system_prompt\\b',
      '<command-name\\b',
      '<command-message\\b',
      '<user-prompt-submit-hook\\b',
      '<local-command-stdout\\b',
      '<ip_reminder\\b',
      '</?system-prompt\\b',
      'project_instructions',
      'synthetic_reason',
      'MINI_QUEUE_ITEM_',
      '__internal__',
      '/root/\\.claude',
      'BEGIN RSA PRIVATE KEY',
      'sk-[A-Za-z0-9]{16,}',
      'api[_-]?key\\s*[:=]',
      'password\\s*[:=]',
    ].join('|'),
    'i'
  );
  const TOOL_KINDS = new Set(['tool_use', 'tool_result']);
  const KNOWN_SYSTEM_EVENT_CODES = new Set([
    'interrupted', 'turn_aborted', 'authentication_failed', 'compacted', 'error',
    'rate_limit', 'session_end', 'system_event', 'queue_item_done', 'queue_item_failed',
    'queue_finished', 'stop', 'esc', 'rewound', 'cancelled', 'needs_review',
    'infrastructure_blocked', 'summary_failed', 'permission_denied',
  ]);

  function deepTextBlob(value, depth) {
    if (depth > 8 || value == null) return '';
    const t = typeof value;
    if (t === 'string' || t === 'number' || t === 'boolean') return String(value);
    if (Array.isArray(value)) {
      return value.map(item => deepTextBlob(item, depth + 1)).filter(Boolean).join('\n');
    }
    if (t === 'object') {
      try {
        return Object.keys(value).map(key => {
          if (key === 'parent' || key === 'window' || key === 'ownerDocument') return '';
          return key + ':' + deepTextBlob(value[key], depth + 1);
        }).filter(Boolean).join('\n');
      } catch (_) {
        return '';
      }
    }
    return '';
  }

  function messageTextBlob(msg) {
    if (!msg || typeof msg !== 'object') return '';
    // Values only — never include property names (e.g. "synthetic_reason:") in the scan blob.
    const parts = [
      msg.text,
      msg.summary,
      msg.raw_text,
      msg.raw_type,
      msg.tool,
      msg.code,
      msg.event_family,
      msg.input,
      msg.output,
      msg.result,
    ].map(value => deepTextBlob(value, 0)).filter(Boolean);
    return parts.join('\n');
  }

  function hasInternalMarkers(text) {
    return !!(text && INTERNAL_TEXT_RE.test(String(text)));
  }

  function isKnownSanitizedSystemEvent(msg) {
    if (!msg || msg.kind !== 'system_event') return false;
    const code = String(msg.code || msg.event_family || 'system_event').toLowerCase();
    if (!KNOWN_SYSTEM_EVENT_CODES.has(code) && !/interrupt|error|compact|queue|stop|esc|auth|fail|abort|cancel/.test(code)) {
      return false;
    }
    const blob = messageTextBlob(msg);
    if (hasInternalMarkers(blob)) return false;
    return true;
  }

  function isSyntheticOrInternalMessage(msg) {
    if (!msg || typeof msg !== 'object') return true;
    if (msg.kind === 'system_event') {
      return !isKnownSanitizedSystemEvent(msg);
    }
    if (msg.synthetic === true || msg.is_synthetic === true) return true;
    if (String(msg.synthetic_reason || '').trim()) return true;
    const source = String(msg.source || '').toLowerCase();
    if (source === 'system_prompt' || source === 'internal' || source === 'synthetic') return true;
    const kind = String(msg.kind || '').toLowerCase();
    const rawType = String(msg.raw_type || '').toLowerCase();
    if (kind === 'system_prompt' || rawType === 'system_prompt' || rawType === 'system-reminder') return true;
    const blob = messageTextBlob(msg);
    if (hasInternalMarkers(blob)) return true;
    return false;
  }

  function filterVisibleTranscriptMessages(messages) {
    const list = Array.isArray(messages) ? messages : [];
    return list.filter(msg => !isSyntheticOrInternalMessage(msg));
  }

  function fnv1a(str) {
    let h = 0x811c9dc5;
    const s = String(str || '');
    for (let i = 0; i < s.length; i += 1) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(16);
  }

  // Never use page-relative index: tail windows must keep stable keys.
  function stableEventId(msg) {
    if (!msg || typeof msg !== 'object') return 'evt:empty';
    if (msg.event_id) return String(msg.event_id);
    if (msg.fingerprint) return 'fp:' + String(msg.fingerprint);
    if (msg.uuid) return 'uuid:' + String(msg.uuid);
    const seed = [
      msg.ts || '',
      msg.role || '',
      msg.kind || '',
      msg.tool_use_id || '',
      msg.tool || '',
      msg.turn_id || '',
      msg.revision != null ? String(msg.revision) : '',
      messageTextBlob(msg).slice(0, 240),
    ].join('\x1f');
    return 'syn:' + fnv1a(seed) + ':' + seed.length;
  }

  function normalizeSupersedes(value) {
    if (value == null || value === '') return [];
    if (Array.isArray(value)) {
      return value.map(item => String(item || '').trim()).filter(Boolean);
    }
    if (typeof value === 'string') {
      const raw = value.trim();
      if (!raw) return [];
      if (raw[0] === '[') {
        try {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) return normalizeSupersedes(parsed);
        } catch (_) {}
      }
      return raw.split(/[,\s]+/).map(part => part.trim()).filter(Boolean);
    }
    return [String(value)];
  }

  function semanticDedupeKey(msg) {
    if (!msg || typeof msg !== 'object') return '';
    if (msg.semantic_key) return String(msg.semantic_key);
    if (msg.kind === 'system_event') return systemEventEquivalenceKey(msg);
    if (msg.tool_use_id) return 'tool:' + String(msg.tool_use_id) + ':' + String(msg.kind || '');
    // Content-derived provisional key for legacy rows (non-destructive).
    if (!msg.event_id && !msg.uuid && !msg.fingerprint) {
      return 'legacy:' + fnv1a([
        msg.role || '', msg.kind || '', msg.tool_use_id || '', msg.turn_id || '',
        messageTextBlob(msg).slice(0, 160),
      ].join('\x1f'));
    }
    return '';
  }

  function sourceRank(msg) {
    const explicit = Number(msg && msg.source_rank);
    if (Number.isFinite(explicit)) return explicit;
    const source = String((msg && msg.source) || '').toLowerCase();
    if (source === 'jsonl' || source === 'structured' || source === 'session') return 100;
    if (source === 'pane_capture') return 10;
    if (source === 'provisional' || (msg && msg.provisional)) return 1;
    return 50;
  }

  function normalizeTranscriptMessage(msg) {
    if (!msg || typeof msg !== 'object') return null;
    const eventId = stableEventId(msg);
    const turnId = String(msg.turn_id || msg.turn_key || '');
    const supersedes = normalizeSupersedes(msg.supersedes);
    const provisional = msg.provisional === true || (!msg.event_id && !msg.uuid && !msg.fingerprint);
    const insertBefore = msg.insert_before_event_id != null
      ? String(msg.insert_before_event_id)
      : (msg.insert_before != null ? String(msg.insert_before) : '');
    const out = Object.assign({}, msg, {
      event_id: eventId,
      turn_id: turnId,
      source: String(msg.source || ''),
      source_rank: sourceRank(msg),
      provisional: provisional,
      revision: msg.revision != null ? msg.revision : null,
      semantic_key: semanticDedupeKey(msg) || String(msg.semantic_key || ''),
      supersedes: supersedes,
      user_boundary: msg.user_boundary === true || (msg.role === 'user' && (msg.kind === 'text' || !msg.kind)),
      insert_before_event_id: insertBefore,
    });
    return out;
  }

  function messageContentSignature(msg) {
    if (!msg) return '';
    return [
      msg.event_id || '',
      msg.turn_id || '',
      msg.role || '',
      msg.kind || '',
      msg.revision != null ? String(msg.revision) : '',
      msg.status || msg.state || '',
      msg.is_error ? '1' : '0',
      msg.provisional ? '1' : '0',
      msg.source || '',
      msg.source_rank != null ? String(msg.source_rank) : '',
      msg.tool || '',
      msg.tool_use_id || '',
      msg.code || '',
      msg.severity || '',
      messageTextBlob(msg),
    ].join('\x1f');
  }

  function createTranscriptStore(opts) {
    opts = opts || {};
    return {
      paneId: String(opts.paneId || ''),
      backend: String(opts.backend || ''),
      streamId: String(opts.streamId || ''),
      sessionId: String(opts.sessionId || ''),
      source: String(opts.source || ''),
      generation: String(opts.generation || opts.source_generation || ''),
      protocolVersion: Number(opts.protocolVersion || 0) || 0,
      order: [],
      events: Object.create(null),
      // eventId → insert_before anchor id while anchor is not yet in the store
      pendingByEventId: Object.create(null),
      // Durable placement constraints (survive content revisions that omit insert_before)
      placementBefore: Object.create(null),
      // Store-owned segment identities (event_id → durable group key)
      segmentByEvent: Object.create(null),
      segmentMeta: Object.create(null),
      segmentTopologyRev: 0,
      segmentTopologyAssignedRev: -1,
      visibleRenderRev: 0,
      beforeCursor: opts.beforeCursor || null,
      afterCursor: opts.afterCursor || null,
      hasMoreBefore: opts.hasMoreBefore === true,
      loadedHistoryBoundary: opts.loadedHistoryBoundary || null,
      uiOpenState: Object.assign(Object.create(null), opts.uiOpenState || {}),
      userBoundaryIndex: Array.isArray(opts.userBoundaryIndex) ? opts.userBoundaryIndex.slice() : [],
      prevUserFrom: Number.isFinite(opts.prevUserFrom) ? opts.prevUserFrom : null,
      // Stable previous-question frontier (event id of last landed user boundary)
      navFrontierEventId: opts.navFrontierEventId ? String(opts.navFrontierEventId) : null,
      historyError: '',
      historyLoading: false,
      resetCount: 0,
      applyCount: 0,
      lastMutation: {inserted: 0, updated: 0, removed: 0, upgraded: 0, kept: 0, skipped: 0},
    };
  }

  /** Comparable revision/update_seq clock; missing legacy clocks are null (never invent). */
  function messageRevisionClock(msg) {
    if (!msg || typeof msg !== 'object') return { rev: null, seq: null };
    const revRaw = msg.revision != null ? Number(msg.revision) : NaN;
    const seqRaw = msg.update_seq != null
      ? Number(msg.update_seq)
      : (msg.updateSeq != null ? Number(msg.updateSeq) : NaN);
    return {
      rev: Number.isFinite(revRaw) ? revRaw : null,
      seq: Number.isFinite(seqRaw) ? seqRaw : null,
    };
  }

  /**
   * Same-generation / same-rank monotonic gate.
   * Higher source_rank may upgrade; lower rank may not downgrade non-provisional rows.
   * Protocol-v2 fail-closed: once an event has a valid revision/update_seq, an equal-trust
   * incoming event missing that required clock cannot overwrite it.
   */
  function isStaleMessageUpdate(existing, next, storeOrOpts) {
    if (!existing || !next) return false;
    const store = storeOrOpts && storeOrOpts.events != null
      ? storeOrOpts
      : (storeOrOpts && storeOrOpts.store) || null;
    const protocolVersion = Number(
      (store && store.protocolVersion) ||
      (storeOrOpts && storeOrOpts.protocolVersion) || 0
    ) || 0;
    const isV2 = protocolVersion >= 2;
    const nextRank = sourceRank(next);
    const prevRank = sourceRank(existing);
    if (nextRank > prevRank) return false;
    if (nextRank < prevRank && existing.provisional !== true) return true;
    const prev = messageRevisionClock(existing);
    const neu = messageRevisionClock(next);
    if (isV2) {
      // Equal source trust: missing required clocks fail closed against known clocks.
      if (prev.rev != null && neu.rev == null) return true;
      if (prev.seq != null && neu.seq == null) return true;
    }
    if (prev.rev != null && neu.rev != null) {
      if (neu.rev < prev.rev) return true;
      if (neu.rev > prev.rev) return false;
    } else if (prev.rev != null && neu.rev == null) {
      // Legacy protocol<2: missing revision alone is not always stale unless seq also missing.
      if (!isV2 && prev.seq != null && neu.seq == null) return true;
      if (!isV2) return false;
    } else if (prev.rev == null && neu.rev != null) {
      return false;
    }
    if (prev.seq != null && neu.seq != null) {
      if (neu.seq < prev.seq) return true;
      if (neu.seq > prev.seq) return false;
    }
    return false;
  }

  function notePendingAnchor(store, eventId, anchor) {
    if (!store) return;
    if (!store.pendingByEventId) store.pendingByEventId = Object.create(null);
    if (!store.placementBefore) store.placementBefore = Object.create(null);
    const id = String(eventId || '');
    const a = String(anchor || '').trim();
    if (!id) return;
    if (a) {
      store.pendingByEventId[id] = a;
      store.placementBefore[id] = a;
    } else {
      delete store.pendingByEventId[id];
      delete store.placementBefore[id];
    }
  }

  /** Preserve placement when a revision omits insert_before (means unchanged, never cancel). */
  function preservePlacementOnRevision(store, eventId, existing, msg) {
    if (!store || !eventId || !msg) return msg;
    const incoming = String(msg.insert_before_event_id || '').trim();
    if (incoming) return msg;
    const prior = (
      (store.placementBefore && store.placementBefore[eventId]) ||
      (store.pendingByEventId && store.pendingByEventId[eventId]) ||
      (existing && existing.insert_before_event_id) ||
      ''
    );
    const priorAnchor = String(prior || '').trim();
    if (!priorAnchor) return msg;
    msg.insert_before_event_id = priorAnchor;
    if (!store.pendingByEventId) store.pendingByEventId = Object.create(null);
    if (!store.placementBefore) store.placementBefore = Object.create(null);
    store.placementBefore[eventId] = priorAnchor;
    // Keep pending while anchor is still absent from the order.
    if (store.order.indexOf(priorAnchor) < 0) {
      store.pendingByEventId[eventId] = priorAnchor;
    }
    return msg;
  }

  /**
   * insert_before is a precedence constraint (event must appear before successor),
   * not permanent adjacency. Move only when the event is currently AFTER the anchor.
   */
  function relocateEventBeforeAnchor(store, eventId, anchor) {
    if (!store || !store.order) return false;
    const from = store.order.indexOf(eventId);
    const to = store.order.indexOf(anchor);
    if (from < 0 || to < 0) return false;
    // Any position before the anchor already satisfies the relation.
    if (from < to) return false;
    store.order.splice(from, 1);
    const nextTo = store.order.indexOf(anchor);
    if (nextTo < 0) {
      store.order.push(eventId);
      return true;
    }
    store.order.splice(nextTo, 0, eventId);
    return true;
  }

  function placementSatisfied(store, eventId, anchor) {
    if (!store || !store.order) return false;
    const from = store.order.indexOf(eventId);
    const to = store.order.indexOf(anchor);
    if (from < 0 || to < 0) return false;
    return from < to;
  }

  /** Binary min-heap for O((V+E) log V) stable Kahn topo. */
  function _minHeapPush(heap, cmp, value) {
    const a = heap;
    a.push(value);
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (cmp(a[i], a[p]) >= 0) break;
      const tmp = a[i];
      a[i] = a[p];
      a[p] = tmp;
      i = p;
    }
  }
  function _minHeapPop(heap, cmp) {
    const a = heap;
    if (!a.length) return undefined;
    const top = a[0];
    const last = a.pop();
    if (a.length) {
      a[0] = last;
      let i = 0;
      for (;;) {
        const l = i * 2 + 1;
        const r = l + 1;
        let s = i;
        if (l < a.length && cmp(a[l], a[s]) < 0) s = l;
        if (r < a.length && cmp(a[r], a[s]) < 0) s = r;
        if (s === i) break;
        const tmp = a[i];
        a[i] = a[s];
        a[s] = tmp;
        i = s;
      }
    }
    return top;
  }

  /**
   * Stable topological order for precedence edges (before → after).
   * Preserves original relative order among ready nodes (batch-canonical).
   * O(V + E log V) via heap; positions pre-indexed (no per-edge indexOf).
   * On cycle, returns cycle:true and does not invent an order.
   */
  function stableTopoSort(baseOrder, edges) {
    const nodes = Array.isArray(baseOrder) ? baseOrder.slice() : [];
    const n = nodes.length;
    const origIdx = new Map();
    for (let i = 0; i < n; i += 1) origIdx.set(nodes[i], i);
    const nodeSet = new Set(nodes);
    const succs = new Map();
    const indeg = new Map();
    for (let i = 0; i < n; i += 1) {
      succs.set(nodes[i], []);
      indeg.set(nodes[i], 0);
    }
    const edgeList = [];
    const edgeSeen = new Set();
    const edgeArr = edges || [];
    for (let e = 0; e < edgeArr.length; e += 1) {
      const pair = edgeArr[e];
      const a = pair && pair[0];
      const b = pair && pair[1];
      if (!a || !b || a === b) continue;
      if (!nodeSet.has(a) || !nodeSet.has(b)) continue;
      const ek = a + '\x1f' + b;
      if (edgeSeen.has(ek)) continue;
      edgeSeen.add(ek);
      succs.get(a).push(b);
      indeg.set(b, (indeg.get(b) || 0) + 1);
      edgeList.push([a, b]);
    }
    const cmpIdx = (x, y) => origIdx.get(x) - origIdx.get(y);
    const ready = [];
    for (let i = 0; i < n; i += 1) {
      if ((indeg.get(nodes[i]) || 0) === 0) _minHeapPush(ready, cmpIdx, nodes[i]);
    }
    const result = [];
    while (ready.length) {
      const node = _minHeapPop(ready, cmpIdx);
      result.push(node);
      const nexts = succs.get(node) || [];
      for (let i = 0; i < nexts.length; i += 1) {
        const m = nexts[i];
        const d = (indeg.get(m) || 0) - 1;
        indeg.set(m, d);
        if (d === 0) _minHeapPush(ready, cmpIdx, m);
      }
    }
    if (result.length !== n) {
      const inResult = new Set(result);
      const remaining = [];
      for (let i = 0; i < n; i += 1) {
        if (!inResult.has(nodes[i])) remaining.push(nodes[i]);
      }
      const remainingSet = new Set(remaining);
      const unresolved = Object.create(null);
      for (let i = 0; i < edgeList.length; i += 1) {
        const a = edgeList[i][0];
        const b = edgeList[i][1];
        if (remainingSet.has(a) || remainingSet.has(b)) unresolved[a] = b;
      }
      return { order: null, cycle: true, remaining: remaining, unresolved: unresolved };
    }
    return { order: result, cycle: false, remaining: [], unresolved: null };
  }

  /**
   * Reconcile the entire durable precedence graph to a deterministic fixed point.
   * - Full placementBefore graph, not a one-shot pending work set.
   * - Acyclic: stable topo order in one assignment (no greedy multi-pass thrash).
   * - Cyclic: freeze order, retain diagnosable unresolved, zero empty-poll moves.
   * - Linear/log-linear: pre-index positions; skip topo when already satisfied.
   */
  function reconcilePendingAnchors(store) {
    if (!store) return 0;
    if (!store.pendingByEventId) store.pendingByEventId = Object.create(null);
    if (!store.placementBefore) store.placementBefore = Object.create(null);

    // Drop placement for deleted events.
    Object.keys(store.placementBefore).forEach(eventId => {
      if (!store.events[eventId]) {
        delete store.placementBefore[eventId];
        delete store.pendingByEventId[eventId];
      }
    });

    const baseOrder = store.order ? store.order.slice() : [];
    const pos = new Map();
    for (let i = 0; i < baseOrder.length; i += 1) pos.set(baseOrder[i], i);

    const edges = [];
    const missingPending = Object.create(null);
    let violated = false;
    Object.keys(store.placementBefore).forEach(eventId => {
      const anchor = store.placementBefore[eventId];
      if (!anchor || !store.events[eventId]) return;
      if (!pos.has(eventId)) return;
      if (!store.events[anchor] || !pos.has(anchor)) {
        missingPending[eventId] = anchor;
        return;
      }
      edges.push([eventId, anchor]);
      if (pos.get(eventId) > pos.get(anchor)) violated = true;
    });

    // Refresh pending map: missing anchors only (cycles handled below).
    Object.keys(store.pendingByEventId).forEach(k => { delete store.pendingByEventId[k]; });
    Object.keys(missingPending).forEach(k => { store.pendingByEventId[k] = missingPending[k]; });

    if (!edges.length) {
      if (store.pendingUnresolved) delete store.pendingUnresolved;
      return 0;
    }

    // Already a fixed point and no cycle risk from unsatisfied edges: O(E) empty poll.
    if (!violated) {
      // Still detect cycles among present constraints (satisfied order can hide cycles? No:
      // if every edge a<b in positions, graph is acyclic). Clear unresolved.
      if (store.pendingUnresolved) delete store.pendingUnresolved;
      return 0;
    }

    const sorted = stableTopoSort(baseOrder, edges);
    if (sorted.cycle) {
      // Freeze order — never alternate on empty polls.
      store.pendingUnresolved = sorted.unresolved || Object.create(null);
      Object.keys(store.pendingUnresolved).forEach(eventId => {
        store.pendingByEventId[eventId] = store.pendingUnresolved[eventId];
      });
      return 0;
    }

    if (store.pendingUnresolved) delete store.pendingUnresolved;
    const nextOrder = sorted.order;
    let moves = 0;
    if (nextOrder.join('\x1f') !== baseOrder.join('\x1f')) {
      for (let i = 0; i < nextOrder.length; i += 1) {
        if (nextOrder[i] !== baseOrder[i]) moves += 1;
      }
      if (moves === 0) moves = 1;
      store.order = nextOrder;
    }

    // After material reorder, re-evaluate durable constraints with O(1) position map.
    const pos2 = new Map();
    for (let i = 0; i < store.order.length; i += 1) pos2.set(store.order[i], i);
    Object.keys(store.placementBefore).forEach(eventId => {
      const anchor = store.placementBefore[eventId];
      if (!anchor || !store.events[eventId]) return;
      if (!store.events[anchor] || !pos2.has(anchor) || !pos2.has(eventId)) {
        store.pendingByEventId[eventId] = anchor;
        return;
      }
      if (pos2.get(eventId) < pos2.get(anchor)) {
        delete store.pendingByEventId[eventId];
      } else {
        store.pendingByEventId[eventId] = anchor;
      }
    });
    return moves;
  }

  function messageSemanticRole(msg) {
    if (!msg) return 'assistant';
    if (msg.kind === 'tool_use' || msg.kind === 'tool_result' || msg.role === 'tool') return 'assistant';
    if (msg.kind === 'thinking') return 'assistant';
    if (msg.kind === 'system_event' || msg.role === 'system') return 'system';
    return msg.role || 'assistant';
  }

  function mintSegmentId(role, turnId, seed) {
    const s = String(seed || 'x');
    return turnId
      ? ('group:' + role + ':turn:' + turnId + ':sid:' + s)
      : ('group:' + role + ':sid:' + s);
  }

  /**
   * Transfer only event identity positions defined by the UI key grammar.
   * Event ids are opaque and may themselves contain ':' or '/', so never
   * tokenize them. Covers exact thinking/run keys and run:<id>:<item-key>.
   */
  function transferUiOpenStateExact(store, fromId, toId) {
    if (!store || !store.uiOpenState) return;
    const from = String(fromId);
    const to = String(toId);
    if (!from || from === to) return;
    const keys = Object.keys(store.uiOpenState);
    for (let i = 0; i < keys.length; i += 1) {
      const key = keys[i];
      let nextKey = '';
      if (key === 'think:' + from) {
        nextKey = 'think:' + to;
      } else if (key === 'split-think:' + from) {
        nextKey = 'split-think:' + to;
      } else {
        const runFrom = 'run:' + from;
        if (key === runFrom) {
          nextKey = 'run:' + to;
        } else if (key.startsWith(runFrom + ':')) {
          // Preserve the item suffix verbatim after the complete opaque id.
          nextKey = 'run:' + to + key.slice(runFrom.length);
        }
      }
      if (!nextKey) continue;
      if (nextKey === key) continue;
      if (!Object.prototype.hasOwnProperty.call(store.uiOpenState, nextKey)) {
        store.uiOpenState[nextKey] = store.uiOpenState[key];
      }
    }
  }

  /**
   * Transfer durable segment identity from superseded event to its replacement
   * before the old event is deleted (source upgrade / semantic twin).
   */
  function transferSegmentIdentity(store, fromId, toId) {
    if (!store || !fromId || !toId || fromId === toId) return;
    if (!store.segmentByEvent) store.segmentByEvent = Object.create(null);
    if (!store.segmentMeta) store.segmentMeta = Object.create(null);
    const sid = store.segmentByEvent[fromId];
    if (sid) {
      store.segmentByEvent[toId] = sid;
      const meta = store.segmentMeta[sid];
      if (meta && meta.anchor === fromId) meta.anchor = toId;
    }
    transferUiOpenStateExact(store, fromId, toId);
  }

  /**
   * Rebuild current contiguous role runs and assign durable segment ids.
   * Never mutates shared segmentMeta while ownership is still tentative.
   * Ownership is resolved first; only the final unique owner may update meta.
   */
  function assignSegmentIdsForMessages(store, messages) {
    if (!store) return;
    if (!store.segmentByEvent) store.segmentByEvent = Object.create(null);
    if (!store.segmentMeta) store.segmentMeta = Object.create(null);
    const list = Array.isArray(messages) ? messages : [];
    const present = new Set();
    for (let i = 0; i < list.length; i += 1) {
      const m = list[i];
      const id = m && String(m.event_id || m.uuid || '');
      if (id) present.add(id);
    }
    Object.keys(store.segmentByEvent).forEach(id => {
      if (!present.has(id)) delete store.segmentByEvent[id];
    });

    const runs = [];
    let i = 0;
    while (i < list.length) {
      const msg = list[i];
      if (!msg) {
        i += 1;
        continue;
      }
      const role = messageSemanticRole(msg);
      const turnId = String(msg.turn_id || msg.turn_key || '');
      let j = i + 1;
      while (j < list.length) {
        const n = list[j];
        if (!n) break;
        if (messageSemanticRole(n) !== role) break;
        const nTurn = String(n.turn_id || n.turn_key || '');
        if (turnId && nTurn && nTurn !== turnId) break;
        j += 1;
      }
      const ids = [];
      for (let k = i; k < j; k += 1) {
        const id = String(list[k].event_id || list[k].uuid || '');
        if (id) ids.push(id);
      }
      runs.push({ role: role, turnId: turnId, ids: ids });
      i = j;
    }

    // Snapshot prior mappings for ownership decisions (do not rewrite meta yet).
    const priorSid = Object.create(null);
    Object.keys(store.segmentByEvent).forEach(id => {
      priorSid[id] = store.segmentByEvent[id];
    });

    const runSid = new Array(runs.length);
    for (let ri = 0; ri < runs.length; ri += 1) {
      const run = runs[ri];
      let preferred = null;
      // Prefer sid whose durable anchor still lives in this run and role matches.
      for (let k = 0; k < run.ids.length && !preferred; k += 1) {
        const sid = priorSid[run.ids[k]] || store.segmentByEvent[run.ids[k]];
        if (!sid) continue;
        const meta = store.segmentMeta[sid];
        if (!meta || meta.role !== run.role) continue;
        if (run.turnId && meta.turnId && meta.turnId !== run.turnId) continue;
        if (meta.anchor && run.ids.indexOf(meta.anchor) >= 0) preferred = sid;
      }
      // Merge case: role-compatible sid on a member (no meta mutation yet).
      if (!preferred) {
        const candidates = [];
        for (let k = 0; k < run.ids.length; k += 1) {
          const sid = priorSid[run.ids[k]] || store.segmentByEvent[run.ids[k]];
          if (!sid) continue;
          const meta = store.segmentMeta[sid];
          if (meta && meta.role === run.role) candidates.push(sid);
        }
        if (candidates.length) {
          candidates.sort();
          preferred = candidates[0];
        }
      }
      if (!preferred) {
        const seed = run.ids[0] || ('idx:' + ri);
        preferred = mintSegmentId(run.role, run.turnId, seed);
        // New mint: meta can be created immediately (unique seed).
        if (!store.segmentMeta[preferred]) {
          store.segmentMeta[preferred] = { role: run.role, turnId: run.turnId, anchor: seed };
        }
      }
      runSid[ri] = preferred;
    }

    // Resolve ownership BEFORE any shared meta.anchor rewrite.
    const sidRuns = Object.create(null);
    for (let ri = 0; ri < runSid.length; ri += 1) {
      const sid = runSid[ri];
      if (!sidRuns[sid]) sidRuns[sid] = [];
      sidRuns[sid].push(ri);
    }
    Object.keys(sidRuns).forEach(sid => {
      const owners = sidRuns[sid];
      if (owners.length <= 1) return;
      const meta = store.segmentMeta[sid] || {};
      // Durable anchor owner wins; never steal identity from the anchor run.
      let keep = -1;
      for (let o = 0; o < owners.length; o += 1) {
        const ri = owners[o];
        if (meta.anchor && runs[ri].ids.indexOf(meta.anchor) >= 0) {
          keep = ri;
          break;
        }
      }
      if (keep < 0) keep = owners[0];
      for (let o = 0; o < owners.length; o += 1) {
        const ri = owners[o];
        if (ri === keep) continue;
        const seed = runs[ri].ids[0] || ('r' + ri);
        let neu = mintSegmentId(runs[ri].role, runs[ri].turnId, seed);
        let n = 0;
        while (sidRuns[neu] || store.segmentMeta[neu]) {
          n += 1;
          neu = mintSegmentId(runs[ri].role, runs[ri].turnId, seed + ':r' + n);
        }
        store.segmentMeta[neu] = {
          role: runs[ri].role,
          turnId: runs[ri].turnId,
          anchor: seed,
        };
        runSid[ri] = neu;
        sidRuns[neu] = [ri];
      }
      sidRuns[sid] = [keep];
    });

    // Final unique assignment + meta updates only for sole owners.
    for (let ri = 0; ri < runs.length; ri += 1) {
      const sid = runSid[ri];
      const run = runs[ri];
      if (!store.segmentMeta[sid]) {
        store.segmentMeta[sid] = {
          role: run.role,
          turnId: run.turnId,
          anchor: run.ids[0] || sid,
        };
      } else {
        const meta = store.segmentMeta[sid];
        if (!meta.turnId && run.turnId) meta.turnId = run.turnId;
        // Keep durable anchor if it still lives in this (sole-owner) run.
        if (meta.anchor && run.ids.indexOf(meta.anchor) >= 0) {
          // unchanged
        } else if (!meta.anchor || present.has(meta.anchor) === false) {
          meta.anchor = run.ids[0] || meta.anchor;
        }
        // If anchor still exists elsewhere, leave it (should not happen after ownership resolve).
      }
      for (let k = 0; k < run.ids.length; k += 1) {
        store.segmentByEvent[run.ids[k]] = sid;
      }
    }
    store.segmentTopologyAssignedRev = Number(store.segmentTopologyRev) || 0;
  }

  /** Bump topology revision so next assign/render can detect invalidation. */
  function bumpSegmentTopology(store) {
    if (!store) return;
    store.segmentTopologyRev = (Number(store.segmentTopologyRev) || 0) + 1;
  }

  /**
   * Unique stable group identity per contiguous role segment.
   * Render path is lookup-only O(1) when store segment map is current.
   * Does NOT scan/reassign the full message list.
   */
  function stableTranscriptGroupKey(semanticRole, msg, messages, startIndex, store) {
    const role = String(semanticRole || 'assistant');
    const list = Array.isArray(messages) ? messages : [];
    const start = Number.isFinite(startIndex) ? startIndex : 0;
    if (store && store.segmentByEvent) {
      const eid = msg && (msg.event_id || msg.uuid || msg.fingerprint);
      if (eid && store.segmentByEvent[String(eid)]) {
        return store.segmentByEvent[String(eid)];
      }
    }
    // Fallback without current store map: local run seed only (no full-list reassignment).
    const turnId = String((msg && (msg.turn_id || msg.turn_key)) || '');
    let runStart = start;
    while (runStart > 0) {
      const prev = list[runStart - 1];
      if (!prev || messageSemanticRole(prev) !== role) break;
      const pTurn = String(prev.turn_id || prev.turn_key || '');
      if (turnId && pTurn && pTurn !== turnId) break;
      runStart -= 1;
    }
    const seedMsg = list[runStart] || msg;
    const seed = String((seedMsg && (seedMsg.event_id || seedMsg.uuid || seedMsg.fingerprint)) || ('idx:' + runStart));
    if (turnId) return 'group:' + role + ':turn:' + turnId + ':sid:' + seed;
    return 'group:' + role + ':sid:' + seed;
  }

  function descendantNodeKey(node) {
    if (!node) return '';
    const uiKey = (node.dataset && node.dataset.uiKey)
      || (typeof node.getAttribute === 'function' ? node.getAttribute('data-ui-key') : null);
    if (uiKey) return 'ui:' + String(uiKey);
    const eventId = (node.dataset && node.dataset.eventId)
      || (typeof node.getAttribute === 'function' ? node.getAttribute('data-event-id') : null);
    if (eventId) return 'evt:' + String(eventId);
    const renderKey = (node.dataset && node.dataset.renderKey)
      || (typeof node.getAttribute === 'function' ? node.getAttribute('data-render-key') : null);
    if (renderKey) return 'rk:' + String(renderKey);
    return '';
  }

  /**
   * Patch an existing keyed group root in place.
   * Unchanged keyed descendants (data-ui-key / data-event-id) keep object identity;
   * only changed/new descendants are replaced. O(changes) within the group.
   */
  function patchTranscriptGroupNode(existing, neu) {
    if (!existing) return neu || null;
    if (!neu || existing === neu) return existing;

    const prevKids = Array.prototype.slice.call(
      existing.children || existing.childNodes || []
    );
    const nextKids = Array.prototype.slice.call(
      neu.children || neu.childNodes || []
    );
    const byKey = new Map();
    prevKids.forEach(child => {
      const k = descendantNodeKey(child);
      if (k) byKey.set(k, child);
    });

    // Clear root children without discarding keyed nodes we will reattach.
    if (typeof existing.removeChild === 'function') {
      while (existing.firstChild || (existing.childNodes && existing.childNodes.length)) {
        const c = existing.firstChild || existing.childNodes[0];
        if (!c) break;
        existing.removeChild(c);
      }
    } else if (existing.children) {
      existing.children = [];
      existing.childNodes = [];
      existing.firstChild = null;
      existing.lastChild = null;
    }

    const used = new Set();
    nextKids.forEach(nextChild => {
      if (!nextChild) return;
      const k = descendantNodeKey(nextChild);
      const keep = k ? byKey.get(k) : null;
      if (keep) {
        used.add(k);
        // Preserve open/expanded: prefer previously open true.
        const wasOpen = keep.open === true;
        const keepSig = (keep.dataset && keep.dataset.contentSig)
          || (typeof keep.getAttribute === 'function' ? keep.getAttribute('data-content-sig') : '');
        const nextSig = (nextChild.dataset && nextChild.dataset.contentSig)
          || (typeof nextChild.getAttribute === 'function' ? nextChild.getAttribute('data-content-sig') : '');
        const keepText = String(keep.textContent || '');
        const nextText = String(nextChild.textContent || '');
        const needsContent = keep !== nextChild && (
          String(keepSig || '') !== String(nextSig || '') || keepText !== nextText
        );
        if (needsContent && typeof keep.removeChild === 'function' && typeof keep.appendChild === 'function') {
          // Same keyed root, updated content: replace keep's descendants from nextChild.
          while (keep.firstChild || (keep.childNodes && keep.childNodes.length)) {
            const c = keep.firstChild || keep.childNodes[0];
            if (!c) break;
            keep.removeChild(c);
          }
          const incoming = Array.prototype.slice.call(nextChild.childNodes || nextChild.children || []);
          if (incoming.length) {
            incoming.forEach(c => { if (c) keep.appendChild(c); });
          } else if (nextChild.textContent != null) {
            keep.textContent = nextChild.textContent;
          }
          if (nextChild.className != null) keep.className = nextChild.className;
          if (nextSig && keep.dataset) keep.dataset.contentSig = nextSig;
          if (nextSig && typeof keep.setAttribute === 'function') {
            keep.setAttribute('data-content-sig', nextSig);
          }
        }
        if (keep.open != null) {
          keep.open = wasOpen || !!(nextChild && nextChild.open);
        }
        if (typeof existing.appendChild === 'function') existing.appendChild(keep);
        else if (existing.children) {
          existing.children.push(keep);
          existing.childNodes = existing.children.slice();
        }
      } else if (typeof existing.appendChild === 'function') {
        existing.appendChild(nextChild);
      } else if (existing.children) {
        existing.children.push(nextChild);
        existing.childNodes = existing.children.slice();
      }
    });

    if (neu.className != null) existing.className = neu.className;
    if (neu.dataset && existing.dataset) {
      Object.keys(neu.dataset).forEach(k => {
        if (k === 'renderKey' || k === 'contentSig') return;
        existing.dataset[k] = neu.dataset[k];
      });
    }
    return existing;
  }

  function syncNavFrontierIndex(store) {
    if (!store) return;
    if (store.navFrontierEventId && store.events[store.navFrontierEventId]) {
      const idx = store.order.indexOf(store.navFrontierEventId);
      if (idx >= 0) {
        store.prevUserFrom = idx;
        return;
      }
    }
  }

  function navSearchFrom(store) {
    if (!store) return 0;
    if (store.navFrontierEventId && store.events[store.navFrontierEventId]) {
      const idx = store.order.indexOf(store.navFrontierEventId);
      if (idx >= 0) return idx;
    }
    if (Number.isFinite(store.prevUserFrom)) return Number(store.prevUserFrom);
    return store.order ? store.order.length : 0;
  }

  function rebuildUserBoundaryIndex(store) {
    const index = [];
    store.order.forEach((id, i) => {
      const msg = store.events[id];
      if (msg && msg.user_boundary) index.push(i);
    });
    store.userBoundaryIndex = index;
    return index;
  }

  function orderedMessages(store) {
    return (store && store.order ? store.order : []).map(id => store.events[id]).filter(Boolean);
  }

  function nextSessionIdFromPage(page) {
    if (!page || typeof page !== 'object') return '';
    return String(page.session_id || page.root_session_id || '').trim();
  }

  function shouldResetForSessionChange(store, page) {
    if (!store || !page) return false;
    const prev = String(store.sessionId || '').trim();
    const next = nextSessionIdFromPage(page);
    // null/empty → known: promote capture, never reset.
    if (!prev && next) return false;
    // known → different known: hard reset.
    if (prev && next && prev !== next) return true;
    return false;
  }

  function pageSourceGeneration(page) {
    if (!page || typeof page !== 'object') return '';
    const pageObj = page.page || {};
    if (page.source_generation != null && String(page.source_generation) !== '') {
      return String(page.source_generation);
    }
    if (pageObj.source_generation != null && String(pageObj.source_generation) !== '') {
      return String(pageObj.source_generation);
    }
    if (page.generation != null && String(page.generation) !== '') {
      return String(page.generation);
    }
    return '';
  }

  function shouldResetStore(store, page) {
    if (!page) return false;
    if (shouldResetForSessionChange(store, page)) return true;
    const pageObj = page.page || {};
    // Explicit reset is authoritative even when source_generation is unchanged, absent, or equal.
    const resetRequired = pageObj.reset_required === true || page.reset_required === true;
    if (resetRequired) return true;
    // Different non-empty source_generation = new source instance; never mix with prior store.
    const nextGen = pageSourceGeneration(page);
    const prevGen = store && store.generation != null ? String(store.generation) : '';
    if (nextGen && prevGen && nextGen !== prevGen) return true;
    return false;
  }

  function clearTranscriptStore(store, opts) {
    opts = opts || {};
    if (!store) return store;
    const uiOpenState = opts.keepUi ? (store.uiOpenState || Object.create(null)) : Object.create(null);
    const paneId = store.paneId;
    const backend = store.backend;
    Object.keys(store.events || {}).forEach(k => { delete store.events[k]; });
    store.order = [];
    store.events = store.events || Object.create(null);
    store.pendingByEventId = Object.create(null);
    store.placementBefore = Object.create(null);
    store.segmentByEvent = Object.create(null);
    store.segmentMeta = Object.create(null);
    store.segmentTopologyRev = (Number(store.segmentTopologyRev) || 0) + 1;
    store.segmentTopologyAssignedRev = -1;
    if (store.pendingUnresolved) delete store.pendingUnresolved;
    store.beforeCursor = null;
    store.afterCursor = null;
    store.hasMoreBefore = false;
    store.loadedHistoryBoundary = null;
    store.prevUserFrom = null;
    store.navFrontierEventId = null;
    store.userBoundaryIndex = [];
    store.historyError = '';
    store.historyLoading = false;
    store.visibleRenderRev = 0;
    // Navigation cursor is store-local only; nothing global to clear here.
    store.uiOpenState = uiOpenState;
    store.paneId = paneId;
    store.backend = backend;
    store.sessionId = opts.sessionId != null ? String(opts.sessionId) : '';
    store.generation = opts.generation != null ? String(opts.generation) : '';
    store.resetCount = (store.resetCount || 0) + 1;
    store.lastMutation = {inserted: 0, updated: 0, removed: 0, upgraded: 0, kept: 0, skipped: 0};
    return store;
  }

  function removeEventId(store, eventId) {
    if (!eventId || !store.events[eventId]) return false;
    delete store.events[eventId];
    store.order = store.order.filter(id => id !== eventId);
    if (store.pendingByEventId) delete store.pendingByEventId[eventId];
    if (store.placementBefore) delete store.placementBefore[eventId];
    if (store.segmentByEvent) delete store.segmentByEvent[eventId];
    if (store.navFrontierEventId === eventId) store.navFrontierEventId = null;
    return true;
  }

  /**
   * When accepted replacement R supersedes old ids, rebind all placement/pending
   * references targeting those old ids to R before deletion.
   */
  function rebindPlacementTargets(store, fromIds, toId) {
    if (!store || !toId) return;
    const targets = Array.isArray(fromIds) ? fromIds : [fromIds];
    const to = String(toId);
    targets.forEach(rawOld => {
      const oldId = String(rawOld || '').trim();
      if (!oldId || oldId === to) return;
      if (store.pendingByEventId) {
        Object.keys(store.pendingByEventId).forEach(eventId => {
          if (String(store.pendingByEventId[eventId]) === oldId) {
            store.pendingByEventId[eventId] = to;
          }
        });
      }
      if (store.placementBefore) {
        Object.keys(store.placementBefore).forEach(eventId => {
          if (String(store.placementBefore[eventId]) === oldId) {
            store.placementBefore[eventId] = to;
          }
        });
      }
      Object.keys(store.events || {}).forEach(eid => {
        const ev = store.events[eid];
        if (ev && String(ev.insert_before_event_id || '').trim() === oldId) {
          ev.insert_before_event_id = to;
        }
      });
    });
  }

  function applyAcceptedSupersedes(store, supersedes, replacementId) {
    let removed = 0;
    const list = supersedes || [];
    if (replacementId && list.length) {
      rebindPlacementTargets(store, list, replacementId);
      list.forEach(id => { transferSegmentIdentity(store, id, replacementId); });
    }
    list.forEach(id => {
      if (removeEventId(store, id)) removed += 1;
    });
    return removed;
  }

  function notePlacementConstraint(store, eventId, anchor) {
    const a = String(anchor || '').trim();
    if (!a) return;
    // Record durable placement only. Satisfied/pending cleanup and ordering are
    // deferred to reconcilePendingAnchors (avoids O(n) indexOf per note in large pages).
    notePendingAnchor(store, eventId, a);
  }

  function upsertMessage(store, raw, mode) {
    let msg = normalizeTranscriptMessage(raw);
    if (!msg) return {action: 'skip'};
    if (isSyntheticOrInternalMessage(msg)) return {action: 'skip', reason: 'internal'};
    const eventId = msg.event_id;
    const supersedes = normalizeSupersedes(msg.supersedes);

    const existing = store.events[eventId];
    if (existing) {
      // Acceptance BEFORE any supersedes deletion / order / pending side effects.
      if (isStaleMessageUpdate(existing, msg, store)) {
        return {action: 'keep', eventId, removed: 0, reason: 'stale_revision'};
      }
      const nextRank = sourceRank(msg);
      const prevRank = sourceRank(existing);
      if (nextRank < prevRank && existing.provisional !== true) {
        return {action: 'keep', eventId, removed: 0};
      }
      msg = preservePlacementOnRevision(store, eventId, existing, msg);
      const removed = applyAcceptedSupersedes(store, supersedes, eventId);
      store.events[eventId] = Object.assign({}, existing, msg, {
        provisional: msg.provisional === true ? true : (msg.provisional === false ? false : existing.provisional),
        supersedes: supersedes,
        insert_before_event_id: msg.insert_before_event_id || existing.insert_before_event_id || '',
      });
      const anchor = String(store.events[eventId].insert_before_event_id || '').trim();
      // Do not relocate mid-batch — applyTranscriptPage ends with full-graph fixed-point reconcile.
      if (anchor) notePlacementConstraint(store, eventId, anchor);
      return {action: 'update', eventId, removed};
    }

    const sem = msg.semantic_key;
    if (sem) {
      for (let i = 0; i < store.order.length; i += 1) {
        const id = store.order[i];
        const other = store.events[id];
        if (!other || other.semantic_key !== sem || id === eventId) continue;
        // Only upgrade matching provisional/semantic twins; never delete unrelated rows.
        if (isStaleMessageUpdate(other, msg, store)) {
          return {action: 'keep', eventId: id, removed: 0, reason: 'stale_revision'};
        }
        const nextRank = sourceRank(msg);
        const prevRank = sourceRank(other);
        if (nextRank < prevRank) return {action: 'keep', eventId: id, removed: 0};
        if (!(other.provisional || msg.source_rank > other.source_rank || other.source === 'pane_capture')) {
          continue;
        }
        // Accepted semantic upgrade: supersedes + replacement are one atomic order operation.
        // Capture index BEFORE any deletion so unrelated rows (e.g. keep) remain.
        const replacedId = id;
        let insertPos = store.order.indexOf(replacedId);
        const supersedeSet = new Set(supersedes.concat([replacedId]));
        rebindPlacementTargets(store, Array.from(supersedeSet), eventId);
        // Transfer placement + durable segment identity from replaced twin first.
        if (store.pendingByEventId && store.pendingByEventId[replacedId]) {
          store.pendingByEventId[eventId] = store.pendingByEventId[replacedId];
          delete store.pendingByEventId[replacedId];
        }
        if (store.placementBefore && store.placementBefore[replacedId]) {
          store.placementBefore[eventId] = store.placementBefore[replacedId];
          delete store.placementBefore[replacedId];
        }
        transferSegmentIdentity(store, replacedId, eventId);
        Array.from(supersedeSet).forEach(oid => {
          if (oid !== replacedId) transferSegmentIdentity(store, oid, eventId);
        });
        let removed = 0;
        // Remove superseded ids (including twin), adjusting insertPos for earlier removals.
        store.order.slice().forEach(oid => {
          if (!supersedeSet.has(oid)) return;
          const at = store.order.indexOf(oid);
          if (at < 0) return;
          if (at < insertPos) insertPos -= 1;
          if (removeEventId(store, oid)) removed += 1;
        });
        store.events[eventId] = msg;
        if (insertPos < 0) insertPos = store.order.length;
        if (insertPos > store.order.length) insertPos = store.order.length;
        store.order.splice(insertPos, 0, eventId);
        const anchor = String(msg.insert_before_event_id || store.placementBefore && store.placementBefore[eventId] || '').trim();
        if (anchor) notePlacementConstraint(store, eventId, anchor);
        return {action: 'upgrade', eventId, replaced: replacedId, removed};
      }
    }

    // New insert accepted: rebind+remove supersedes then place.
    const removed = applyAcceptedSupersedes(store, supersedes, eventId);
    store.events[eventId] = msg;
    if (mode === 'prepend') {
      // Keep chronological order: older pages are prepended as a block.
      store.order.unshift(eventId);
      const anchor = String(msg.insert_before_event_id || '').trim();
      if (anchor) notePlacementConstraint(store, eventId, anchor);
      return {action: 'insert', eventId, removed};
    }
    // Canonical after-delta insertion: place before server anchor when present.
    // Process messages in server order so multiple events sharing an anchor stay in order.
    const anchor = String(msg.insert_before_event_id || '').trim();
    if (anchor) {
      const idx = store.order.indexOf(anchor);
      if (idx >= 0) {
        store.order.splice(idx, 0, eventId);
        notePlacementConstraint(store, eventId, anchor);
        return {action: 'insert', eventId, removed, before: anchor};
      }
      // Anchor not yet present: retain event + placement intent; rebind when supersedes arrives.
      store.order.push(eventId);
      notePlacementConstraint(store, eventId, anchor);
      return {action: 'insert', eventId, removed, pendingAnchor: anchor};
    }
    store.order.push(eventId);
    return {action: 'insert', eventId, removed};
  }

  function applyTranscriptPage(store, page, opts) {
    opts = opts || {};
    if (!store) store = createTranscriptStore();
    page = page || {};
    store.applyCount = (store.applyCount || 0) + 1;
    const pageMeta = page.page || {};
    const kind = String(pageMeta.kind || opts.kind || page.kind || 'snapshot').toLowerCase();
    const messages = Array.isArray(page.messages) ? page.messages : [];
    const nextGen = pageSourceGeneration(page) || String(store.generation || '');
    const mutation = {inserted: 0, updated: 0, removed: 0, upgraded: 0, kept: 0, skipped: 0, rejected: 0};
    const pageKind = kind; // snapshot | before | after | history

    // Stale after/before from an older generation must not mix into a newer store.
    const pageGenOnly = pageSourceGeneration(page);
    if (
      pageGenOnly &&
      store.generation &&
      pageGenOnly !== String(store.generation) &&
      (pageKind === 'after' || pageKind === 'before' || pageKind === 'history') &&
      !(pageMeta.reset_required === true || page.reset_required === true)
    ) {
      mutation.rejected = 1;
      store.lastMutation = Object.assign({}, mutation, {reason: 'stale_generation'});
      return store;
    }

    // Capture pre-apply length before any upsert so partial-tail detection cannot
    // treat "snapshot grew the store by one" as an already-loaded older prefix.
    const orderLenBeforeApply = store.order ? store.order.length : 0;
    const preApplyHasMoreBefore = !!store.hasMoreBefore;
    const preApplyLoadedBoundary = store.loadedHistoryBoundary || null;

    if (shouldResetStore(store, page)) {
      clearTranscriptStore(store, {
        keepUi: true,
        sessionId: nextSessionIdFromPage(page),
        generation: nextGen || pageGenOnly || '',
      });
    } else if (pageGenOnly && !store.generation) {
      store.generation = pageGenOnly;
    }

    if (page.protocol_version != null) store.protocolVersion = Number(page.protocol_version) || store.protocolVersion;
    if (page.backend) store.backend = String(page.backend);
    if (page.pane_id) store.paneId = String(page.pane_id);
    if (page.stream_id) store.streamId = String(page.stream_id);
    const nextSession = nextSessionIdFromPage(page);
    if (nextSession) {
      // Promote null → known without wiping; known→known handled by shouldResetStore.
      store.sessionId = nextSession;
    }
    if (page.source) store.source = String(page.source);

    // pageKind drives cursor policy; insertMode drives event order only.
    // Bug (attempt7): mode collapsed 'after' → 'append', so after-cursor policy never ran.
    const insertMode = (pageKind === 'before' || pageKind === 'history' || opts.prepend === true)
      ? 'prepend'
      : 'append';
    let prependedCount = 0;
    if (insertMode === 'prepend') {
      // Older history pages become a chronological prefix; acceptance matches upsertMessage
      // (stale checks before supersedes / order / pending side effects).
      const existingIds = new Set(store.order);
      const newPrefix = [];
      for (let i = 0; i < messages.length; i += 1) {
        let msg = normalizeTranscriptMessage(messages[i]);
        if (!msg || isSyntheticOrInternalMessage(msg)) {
          mutation.skipped += 1;
          continue;
        }
        const id = msg.event_id;
        const supersedes = normalizeSupersedes(msg.supersedes);
        if (store.events[id]) {
          if (isStaleMessageUpdate(store.events[id], msg, store)) {
            mutation.kept += 1;
            continue;
          }
          const nextRank = sourceRank(msg);
          const prevRank = sourceRank(store.events[id]);
          if (nextRank < prevRank && store.events[id].provisional !== true) {
            mutation.kept += 1;
            continue;
          }
          msg = preservePlacementOnRevision(store, id, store.events[id], msg);
          mutation.removed += applyAcceptedSupersedes(store, supersedes, id);
          store.events[id] = Object.assign({}, store.events[id], msg, {
            insert_before_event_id: msg.insert_before_event_id || store.events[id].insert_before_event_id || '',
          });
          mutation.updated += 1;
          if (!existingIds.has(id) && !newPrefix.includes(id) && !store.order.includes(id)) {
            newPrefix.push(id);
          }
          const anchor = String(store.events[id].insert_before_event_id || '').trim();
          if (anchor) notePlacementConstraint(store, id, anchor);
        } else {
          mutation.removed += applyAcceptedSupersedes(store, supersedes, id);
          store.events[id] = msg;
          newPrefix.push(id);
          mutation.inserted += 1;
          const anchor = String(msg.insert_before_event_id || '').trim();
          if (anchor) notePlacementConstraint(store, id, anchor);
        }
      }
      if (newPrefix.length) {
        prependedCount = newPrefix.length;
        store.order = newPrefix.concat(store.order.filter(id => !newPrefix.includes(id)));
        if (store.navFrontierEventId) {
          syncNavFrontierIndex(store);
        } else if (Number.isFinite(store.prevUserFrom)) {
          store.prevUserFrom = Number(store.prevUserFrom) + prependedCount;
        }
      }
    } else {
      for (let i = 0; i < messages.length; i += 1) {
        const result = upsertMessage(store, messages[i], 'append');
        if (result.action === 'insert') mutation.inserted += 1;
        else if (result.action === 'update') mutation.updated += 1;
        else if (result.action === 'upgrade') mutation.upgraded += 1;
        else if (result.action === 'keep') mutation.kept += 1;
        else mutation.skipped += 1;
        if (result.removed) mutation.removed += result.removed;
      }
    }

    // De-dupe order while preserving first occurrence.
    const seen = new Set();
    store.order = store.order.filter(id => {
      if (!id || seen.has(id) || !store.events[id]) return false;
      seen.add(id);
      return true;
    });

    // Pending anchors: relocate once anchors arrive (after or before pages).
    mutation.anchorMoves = reconcilePendingAnchors(store);

    // Cursor policy by pageKind (NOT insertMode):
    // - after: only advance afterCursor; never touch hasMoreBefore/beforeCursor
    // - before: may update before-side metadata
    // - snapshot: may set both sides
    // - nullable after_cursor means unchanged
    // Same-generation non-reset snapshot/after is a TAIL merge only:
    // upsert/append messages, never treat absence from the page as deletion.
    // If the store already held a longer loaded prefix before this page, do not
    // let a shorter tail snapshot rewrite before-side paging as if the prefix
    // never existed. Compare against pre-apply length (not post-upsert).
    const sameGenTailMerge = !!(
      pageGenOnly &&
      store.generation &&
      pageGenOnly === String(store.generation) &&
      !(pageMeta.reset_required === true || page.reset_required === true) &&
      (pageKind === 'snapshot' || pageKind === 'after')
    );
    const pageMsgCount = messages.length;
    const hasLoadedPrefix = sameGenTailMerge && orderLenBeforeApply > pageMsgCount && pageMsgCount > 0;
    const preserveBeforeSide = hasLoadedPrefix || (
      sameGenTailMerge &&
      pageKind === 'snapshot' &&
      preApplyHasMoreBefore === false &&
      orderLenBeforeApply > 0 &&
      !!preApplyLoadedBoundary
    );

    if (pageKind === 'after') {
      if (Object.prototype.hasOwnProperty.call(pageMeta, 'after_cursor')) {
        if (pageMeta.after_cursor != null) store.afterCursor = pageMeta.after_cursor;
      } else if (page.after_cursor != null) {
        store.afterCursor = page.after_cursor;
      }
      // hasMoreBefore / beforeCursor intentionally untouched on after pages.
    } else if (pageKind === 'before' || pageKind === 'history' || insertMode === 'prepend') {
      if (pageMeta.has_more_before != null) store.hasMoreBefore = !!pageMeta.has_more_before;
      else if (page.has_more != null) store.hasMoreBefore = !!page.has_more;
      if (pageMeta.before_cursor != null) store.beforeCursor = pageMeta.before_cursor;
      else if (page.next_before_ts != null) store.beforeCursor = page.next_before_ts;
      else if (page.next_cursor != null) store.beforeCursor = page.next_cursor;
      else if (page.oldest_ts != null) store.beforeCursor = page.oldest_ts;
      if (Object.prototype.hasOwnProperty.call(pageMeta, 'after_cursor') && pageMeta.after_cursor != null) {
        store.afterCursor = pageMeta.after_cursor;
      } else if (page.after_cursor != null) {
        store.afterCursor = page.after_cursor;
      }
    } else {
      // snapshot — tail merge when prefix already loaded
      if (!preserveBeforeSide) {
        if (pageMeta.has_more_before != null) store.hasMoreBefore = !!pageMeta.has_more_before;
        else if (page.has_more != null) store.hasMoreBefore = !!page.has_more;
        if (pageMeta.before_cursor != null) store.beforeCursor = pageMeta.before_cursor;
        else if (page.next_before_ts != null) store.beforeCursor = page.next_before_ts;
        else if (page.next_cursor != null) store.beforeCursor = page.next_cursor;
        else if (page.oldest_ts != null) store.beforeCursor = page.oldest_ts;
      }
      if (Object.prototype.hasOwnProperty.call(pageMeta, 'after_cursor')) {
        if (pageMeta.after_cursor != null) store.afterCursor = pageMeta.after_cursor;
      } else if (page.after_cursor != null) {
        store.afterCursor = page.after_cursor;
      }
    }
    if (pageGenOnly) store.generation = pageGenOnly;
    else if (nextGen) store.generation = nextGen;
    // Preserve earliest loaded boundary across tail snapshots; only advance/set from order[0]
    // after prepend/reset, never move the boundary forward due to a shorter tail page.
    if (store.order.length) {
      if (!store.loadedHistoryBoundary || !store.events[store.loadedHistoryBoundary]) {
        store.loadedHistoryBoundary = store.order[0];
      } else if (store.order[0] !== store.loadedHistoryBoundary) {
        // Prepend may move order[0] older — that is the new boundary.
        const prevIdx = store.order.indexOf(store.loadedHistoryBoundary);
        if (prevIdx < 0 || store.order.indexOf(store.order[0]) < prevIdx) {
          store.loadedHistoryBoundary = store.order[0];
        }
      }
    }
    // Rebase numeric frontier from stable event identity after any insertion/relocation.
    syncNavFrontierIndex(store);
    store.lastMutation = Object.assign({}, mutation, {prependedCount: prependedCount});
    // Advance store-local visible render revision only for accepted visible/order mutations.
    const visibleDelta = (mutation.inserted || 0) + (mutation.updated || 0) + (mutation.removed || 0)
      + (mutation.upgraded || 0) + (mutation.anchorMoves || 0) + (prependedCount || 0);
    if (visibleDelta > 0) {
      store.visibleRenderRev = (Number(store.visibleRenderRev) || 0) + 1;
    }
    rebuildUserBoundaryIndex(store);
    // Topology settled: bump rev and assign segment ids exactly once for this apply.
    bumpSegmentTopology(store);
    assignSegmentIdsForMessages(store, orderedMessages(store));
    return store;
  }

  function processTranscriptResponse(store, response, opts) {
    opts = opts || {};
    const next = applyTranscriptPage(store, response || {}, opts);
    const messages = filterVisibleTranscriptMessages(orderedMessages(next));
    return {
      store: next,
      messages,
      mutation: next.lastMutation || {},
      generation: next.generation,
      beforeCursor: next.beforeCursor,
      afterCursor: next.afterCursor,
      hasMoreBefore: next.hasMoreBefore,
      protocolVersion: Number((response && response.protocol_version) || next.protocolVersion || 0) || 0,
    };
  }

  function buildTranscriptRequestParams(ctx) {
    ctx = ctx || {};
    const params = {};
    const store = ctx.store || null;
    const protocolVersion = Number(
      ctx.protocolVersion != null ? ctx.protocolVersion
        : (store && store.protocolVersion) || 0
    ) || 0;
    const mode = String(ctx.mode || 'snapshot').toLowerCase();
    if (ctx.cwd) params.cwd = String(ctx.cwd);
    if (ctx.limit != null) params.limit = String(ctx.limit);
    if (ctx.paneId) params.pane_id = String(ctx.paneId);
    if (ctx.session) params.session = String(ctx.session);
    if (ctx.includeTools === false) params.include_tools = '0';
    if (ctx.includeSessions === false) params.include_sessions = '0';
    if (ctx.captureLines != null) params.capture_lines = String(ctx.captureLines);
    if (ctx.fastCwd) params.fast_cwd = '1';
    if (ctx.allowStale) params.allow_stale = '1';

    if (protocolVersion >= 2) {
      const generation = String(
        (store && store.generation) || ctx.clientGeneration || ctx.sourceGeneration || ''
      );
      if (mode === 'after') {
        if (store && store.afterCursor) params.after_cursor = String(store.afterCursor);
      } else if (mode === 'before') {
        if (store && store.beforeCursor) params.before_cursor = String(store.beforeCursor);
      }
      // Snapshots and directional polls all advertise current client_generation when known.
      if (generation) {
        params.client_generation = generation;
        params.source_generation = generation;
      }
      // Never send both directions together.
      if (params.after_cursor && params.before_cursor) {
        if (mode === 'before') delete params.after_cursor;
        else delete params.before_cursor;
      }
      return params;
    }

    // Legacy fallback only for protocol_version < 2.
    if (mode === 'before') {
      if (ctx.beforeTs) params.before_ts = String(ctx.beforeTs);
      else if (store && store.beforeCursor) params.before_ts = String(store.beforeCursor);
      if (ctx.beforeCursor) params.before_cursor = String(ctx.beforeCursor);
    }
    return params;
  }

  function setUiOpenState(store, key, open) {
    if (!store || !key) return store;
    store.uiOpenState[String(key)] = !!open;
    return store;
  }

  function getUiOpenState(store, key, fallback) {
    if (!store || !key) return !!fallback;
    if (Object.prototype.hasOwnProperty.call(store.uiOpenState, String(key))) {
      return !!store.uiOpenState[String(key)];
    }
    return !!fallback;
  }

  function toolSemanticLabel(msg) {
    const tool = String((msg && (msg.tool || msg.name)) || '').toLowerCase();
    const summary = String((msg && (msg.summary || msg.text)) || '');
    if (msg && msg.is_error) return '失败';
    if (/edit|patch|apply_patch|write|diff|str_replace|file_edit/.test(tool) || /\bEdited\b|\bdiff\b/i.test(summary)) {
      return 'Edited';
    }
    if (/send_message|message|notify|telegram|slack/.test(tool)) return 'send_message';
    if (/bash|shell|exec|command|terminal|run_terminal/.test(tool)) return 'exec';
    if (/web_search|search|browse|fetch/.test(tool)) return 'search';
    if (/read|cat|open|view|glob|grep/.test(tool)) return 'read';
    return tool || 'tool';
  }

  function groupToolActivityByTurn(messages, opts) {
    opts = opts || {};
    const list = Array.isArray(messages) ? messages : [];
    const includeTools = opts.includeTools !== false;
    const nodes = [];
    const renderedTurns = new Set();
    for (let i = 0; i < list.length; i += 1) {
      const msg = list[i];
      if (!msg || isSyntheticOrInternalMessage(msg)) continue;
      const isTool = TOOL_KINDS.has(String(msg.kind || ''));
      if (!includeTools && isTool) continue;
      if (isTool) {
        const turnId = String(msg.turn_id || '');
        // Stable group identity: turn_id, else first tool event_id in contiguous run (not array index).
        let adjSeed = msg.event_id || stableEventId(msg);
        if (!turnId) {
          for (let k = i; k < list.length; k += 1) {
            if (!TOOL_KINDS.has(String(list[k].kind || ''))) break;
            if (list[k].turn_id) {
              adjSeed = 'turn:' + String(list[k].turn_id);
              break;
            }
            if (k === i) adjSeed = list[k].event_id || stableEventId(list[k]);
          }
        }
        const groupKey = turnId || ('adj:' + adjSeed);
        if (renderedTurns.has(groupKey)) continue;
        renderedTurns.add(groupKey);
        const items = [];
        const toolUseById = new Map();
        const visit = (candidate, idx) => {
          if (!candidate || !TOOL_KINDS.has(String(candidate.kind || ''))) return;
          if (turnId && String(candidate.turn_id || '') !== turnId) return;
          if (!turnId && idx !== i && String(candidate.turn_id || '')) return;
          const id = String(candidate.tool_use_id || '');
          if (candidate.kind === 'tool_use') {
            const item = {
              key: id || ('tool-' + stableEventId(candidate)),
              eventId: candidate.event_id || stableEventId(candidate),
              tool: String(candidate.tool || 'tool'),
              label: toolSemanticLabel(candidate),
              use: candidate,
              results: [],
              status: candidate.is_error ? 'error' : String(candidate.status || 'unknown'),
              contentSig: messageContentSignature(candidate),
            };
            items.push(item);
            if (id) toolUseById.set(id, item);
          } else {
            let item = id ? toolUseById.get(id) : null;
            if (!item) {
              item = {
                key: id || ('result-' + stableEventId(candidate)),
                eventId: candidate.event_id || stableEventId(candidate),
                tool: String(candidate.tool || 'tool'),
                label: toolSemanticLabel(candidate),
                use: null,
                results: [],
                status: candidate.is_error ? 'error' : 'done',
                contentSig: messageContentSignature(candidate),
              };
              items.push(item);
            }
            item.results.push(candidate);
            item.contentSig += '\x1e' + messageContentSignature(candidate);
            if (candidate.is_error) item.status = 'error';
            else if (item.status === 'unknown') item.status = 'done';
          }
        };
        if (turnId) {
          for (let j = 0; j < list.length; j += 1) visit(list[j], j);
        } else {
          let j = i;
          while (j < list.length && TOOL_KINDS.has(String(list[j].kind || ''))) {
            visit(list[j], j);
            j += 1;
          }
        }
        const counts = {total: items.length, done: 0, running: 0, error: 0, attention: 0, unknown: 0};
        items.forEach(item => {
          const status = String(item.status || 'unknown');
          if (counts[status] == null) counts.unknown += 1;
          else counts[status] += 1;
        });
        const status = counts.error ? 'error' : (counts.running ? 'running' : (counts.attention ? 'attention' : 'done'));
        nodes.push({
          type: 'tool_group',
          key: 'turn:' + groupKey,
          turnId: turnId,
          eventIds: items.map(it => it.eventId),
          items,
          counts,
          status,
          openDefault: status === 'error' || status === 'running' || status === 'attention',
          contentSig: items.map(it => it.contentSig).join('\x1e') + '\x1f' + status + '\x1f' + counts.total,
        });
        continue;
      }
      nodes.push({
        type: 'message',
        key: msg.event_id || stableEventId(msg),
        eventId: msg.event_id || stableEventId(msg),
        turnId: String(msg.turn_id || ''),
        message: msg,
        contentSig: messageContentSignature(msg),
      });
    }
    return nodes;
  }

  function computeScrollAnchorAfterPrepend(prevScrollHeight, prevScrollTop, nextScrollHeight) {
    const delta = Number(nextScrollHeight) - Number(prevScrollHeight);
    const nextTop = Math.max(0, Number(prevScrollTop) + (Number.isFinite(delta) ? delta : 0));
    return {
      delta: Number.isFinite(delta) ? delta : 0,
      scrollTop: nextTop,
    };
  }

  /**
   * Container-relative top for a node. Prefer getBoundingClientRect delta so nested
   * `.cl-msg-group` offsetTop is not mistaken for transcript-relative coordinates.
   */
  function nodeOffsetInScrollContainer(container, node) {
    if (!container || !node) return 0;
    if (typeof node.getBoundingClientRect === 'function' && typeof container.getBoundingClientRect === 'function') {
      const cRect = container.getBoundingClientRect();
      const nRect = node.getBoundingClientRect();
      const scrollTop = Number(container.scrollTop) || 0;
      return (nRect.top - cRect.top) + scrollTop;
    }
    // Deterministic test seam / minimal DOM without layout rects.
    if (node._offsetTop != null) return Number(node._offsetTop) || 0;
    let top = 0;
    let el = node;
    while (el && el !== container) {
      top += Number(el.offsetTop) || 0;
      el = el.offsetParent || el.parentNode;
      if (el === container) break;
      // Avoid walking outside when offsetParent is null in minimal elements.
      if (!el || el === el.parentNode) break;
    }
    return top;
  }

  /**
   * Capture the first visible stable event + pixel offset inside a scroll container.
   * Used when middle/pending-anchor insertions would invalidate raw scrollTop.
   */
  function captureScrollEventAnchor(container) {
    if (!container) return null;
    const scrollTop = Number(container.scrollTop) || 0;
    const children = container.querySelectorAll
      ? container.querySelectorAll('[data-event-id]')
      : [];
    let best = null;
    for (let i = 0; i < children.length; i += 1) {
      const node = children[i];
      const eventId = String(
        (node.dataset && node.dataset.eventId) ||
        (typeof node.getAttribute === 'function' ? node.getAttribute('data-event-id') : '') ||
        ''
      );
      if (!eventId) continue;
      const top = nodeOffsetInScrollContainer(container, node);
      const height = Number(
        (typeof node.getBoundingClientRect === 'function' && node.getBoundingClientRect().height) ||
        node.offsetHeight ||
        node._offsetHeight ||
        24
      ) || 24;
      if (top + height <= scrollTop) continue;
      best = { eventId: eventId, offset: scrollTop - top, scrollTop: scrollTop };
      break;
    }
    if (!best) {
      return { eventId: '', offset: 0, scrollTop: scrollTop };
    }
    return best;
  }

  function restoreScrollEventAnchor(container, anchor) {
    if (!container || !anchor) return false;
    if (!anchor.eventId) {
      if (Number.isFinite(anchor.scrollTop)) {
        container.scrollTop = Math.max(0, Number(anchor.scrollTop));
        return true;
      }
      return false;
    }
    const sel = '[data-event-id="' + String(anchor.eventId).replace(/"/g, '\\"') + '"]';
    const node = container.querySelector ? container.querySelector(sel) : null;
    if (!node) {
      if (Number.isFinite(anchor.scrollTop)) {
        container.scrollTop = Math.max(0, Number(anchor.scrollTop));
      }
      return false;
    }
    const top = nodeOffsetInScrollContainer(container, node);
    const offset = Number.isFinite(anchor.offset) ? Number(anchor.offset) : 0;
    container.scrollTop = Math.max(0, top + offset);
    return true;
  }

  function findPreviousUserBoundary(store, fromIndex) {
    const index = store && Array.isArray(store.userBoundaryIndex) ? store.userBoundaryIndex : [];
    if (!index.length) {
      if (store && store.hasMoreBefore) {
        return {
          orderIndex: -1,
          eventId: '',
          message: null,
          nextSearchFrom: Number.isFinite(fromIndex) ? fromIndex : 0,
          needsHistory: true,
        };
      }
      return null;
    }
    const start = Number.isFinite(fromIndex) ? fromIndex : (store.order ? store.order.length : 0);
    for (let i = index.length - 1; i >= 0; i -= 1) {
      if (index[i] < start) {
        const orderIndex = index[i];
        const eventId = store.order[orderIndex];
        return {
          orderIndex,
          eventId,
          message: store.events[eventId] || null,
          nextSearchFrom: orderIndex,
          needsHistory: false,
        };
      }
    }
    if (store && store.hasMoreBefore) {
      // Preserve the logical frontier so prepend can shift and continue (not restart).
      return {
        orderIndex: -1,
        eventId: '',
        message: null,
        nextSearchFrom: start,
        needsHistory: true,
      };
    }
    return null;
  }

  function historyProgressToken(store) {
    if (!store) return '';
    const head = store.order && store.order.length ? String(store.order[0]) : '';
    const tail = store.order && store.order.length ? String(store.order[store.order.length - 1]) : '';
    return [
      store.order ? store.order.length : 0,
      head,
      tail,
      store.beforeCursor == null ? '' : String(store.beforeCursor),
      store.hasMoreBefore ? '1' : '0',
      store.generation || '',
      store.sessionId || '',
    ].join('\x1f');
  }

  /**
   * Shared previous-question navigator used by main + every split slot.
   * Cursor state lives ONLY on the given store (store.prevUserFrom). No global map.
   * After loadOlder/prepend, continues from the shifted frontier — never restarts at order.length.
   *
   * Loop stops ONLY when:
   * - no more needsHistory / hasMoreBefore is false
   * - loadOlder returns false
   * - loadOlder throws (caught; safe stop)
   * - historyProgressToken is unchanged after a successful load
   * - optional AbortSignal aborted or isCurrent() === false (view/session cancel)
   *
   * No fixed page/iteration budget of any kind.
   */
  function stepPreviousUserBoundary(store, opts) {
    opts = opts || {};
    if (!store) return Promise.resolve(null);
    const loadOlder = opts.loadOlder;
    const signal = opts.signal || null;
    const isCurrent = typeof opts.isCurrent === 'function' ? opts.isCurrent : null;
    const run = async () => {
      syncNavFrontierIndex(store);
      let from = navSearchFrom(store);
      let hit = findPreviousUserBoundary(store, from);
      while (hit && hit.needsHistory && store.hasMoreBefore) {
        if (signal && signal.aborted) break;
        if (isCurrent && isCurrent() === false) break;
        // Persist numeric frontier; stable event frontier is set when a real hit lands.
        store.prevUserFrom = Number.isFinite(hit.nextSearchFrom) ? hit.nextSearchFrom : from;
        from = store.prevUserFrom;
        if (typeof loadOlder !== 'function') break;
        const tokenBefore = historyProgressToken(store);
        let ok = false;
        try {
          ok = await loadOlder();
        } catch (_) {
          // Loader error: stop safely without unhandled rejection.
          break;
        }
        if (!ok) break;
        if (signal && signal.aborted) break;
        if (isCurrent && isCurrent() === false) break;
        const tokenAfter = historyProgressToken(store);
        // Loader claimed success but store/cursor/hasMore did not advance → stop.
        if (tokenAfter === tokenBefore) break;
        // Rebase from stable frontier identity after prepend/middle inserts.
        syncNavFrontierIndex(store);
        from = navSearchFrom(store);
        hit = findPreviousUserBoundary(store, from);
      }
      if (!hit || !hit.eventId) return null;
      store.prevUserFrom = hit.nextSearchFrom;
      store.navFrontierEventId = hit.eventId;
      return hit;
    };
    return run();
  }

  function resetPreviousUserNavigation(store) {
    if (!store) return store;
    store.prevUserFrom = null;
    store.navFrontierEventId = null;
    return store;
  }

  /** Capture identity for an in-flight split request (slot + pane + store + seq). */
  function beginSplitRequest(st, slot) {
    if (!st) return null;
    st.requestSeq = (Number(st.requestSeq) || 0) + 1;
    return {
      slot: String(slot || ''),
      paneId: String(st.paneId || ''),
      sessionId: String((st.transcriptStore && st.transcriptStore.sessionId) || st.sessionId || ''),
      requestSeq: st.requestSeq,
      storeRef: st.transcriptStore || null,
      viewGeneration: Number(st.viewGeneration) || 0,
    };
  }

  function splitRequestStillCurrent(captured, st, slot, liveMeta) {
    liveMeta = liveMeta || {};
    if (!captured || !st) return false;
    if (liveMeta.enabled === false) return false;
    if (liveMeta.mapEntry != null && liveMeta.mapEntry !== st) return false;
    if (String(slot || '') !== String(captured.slot || '')) return false;
    if (String(st.paneId || '') !== String(captured.paneId || '')) return false;
    if (Number(st.requestSeq) !== Number(captured.requestSeq)) return false;
    if (Number(st.viewGeneration || 0) !== Number(captured.viewGeneration || 0)) return false;
    if (captured.storeRef && st.transcriptStore && captured.storeRef !== st.transcriptStore) return false;
    const liveSession = String((st.transcriptStore && st.transcriptStore.sessionId) || st.sessionId || '');
    if (captured.sessionId && liveSession && captured.sessionId !== liveSession) return false;
    return true;
  }

  /**
   * Single typed-409 recovery plan (main live / older / split × all backends).
   * ONLY status=409 with code transcript_cursor_invalid may retry or clear.
   * Ordinary pane/cwd/generation-string 409 → retry=false, all clear*=false.
   */
  function planTranscript409Recovery(opts) {
    opts = opts || {};
    const body = opts.body || {};
    const store = opts.store || {};
    const page = body.page || {};
    const status = Number(opts.status != null ? opts.status : 409) || 409;
    const alreadyRetried = opts.alreadyRetried === true;
    // Typed gate lives here so every production consumer shares one criterion.
    if (!isTranscriptCursorInvalid409({ status: status, body: body })) {
      return {
        mode: 'error',
        retry: false,
        clearAfterCursor: false,
        clearBeforeCursor: false,
        clearStore: false,
        clearEtag: false,
        clearHistoryCursors: false,
        fixedWaitMs: 0,
        loop: false,
        reason: 'non_cursor_409',
      };
    }
    const nextSession = String(body.session_id || body.root_session_id || '').trim();
    const prevSession = String(store.sessionId || '').trim();
    const resetRequired = page.reset_required === true || body.reset_required === true;
    const sessionChanged = !!(prevSession && nextSession && prevSession !== nextSession);
    if (alreadyRetried) {
      // End only this recovery cycle. Do NOT clear hasMore / destroy history availability
      // merely because the one-shot budget was used — a later independent click may retry.
      return {
        mode: 'stop',
        retry: false,
        clearAfterCursor: false,
        clearBeforeCursor: false,
        clearStore: false,
        clearEtag: false,
        clearHistoryCursors: false,
        fixedWaitMs: 0,
        loop: false,
        reason: 'already_retried',
      };
    }
    return {
      mode: 'snapshot',
      retry: true,
      clearAfterCursor: true,
      clearBeforeCursor: true,
      clearStore: !!(resetRequired || sessionChanged),
      clearEtag: true,
      clearHistoryCursors: true,
      fixedWaitMs: 0,
      loop: false,
      reason: resetRequired ? 'reset_required' : (sessionChanged ? 'session_change' : 'stale_cursor'),
      nextGeneration: body.source_generation || (page.source_generation) || store.generation || '',
      nextSession: nextSession || prevSession || '',
    };
  }

  function snapshotStore(store) {
    return {
      paneId: store.paneId,
      backend: store.backend,
      generation: store.generation,
      order: store.order.slice(),
      eventIds: store.order.slice(),
      count: store.order.length,
      beforeCursor: store.beforeCursor,
      afterCursor: store.afterCursor,
      hasMoreBefore: store.hasMoreBefore,
      resetCount: store.resetCount || 0,
      applyCount: store.applyCount || 0,
      userBoundaryIndex: (store.userBoundaryIndex || []).slice(),
      messages: orderedMessages(store),
      lastMutation: Object.assign({}, store.lastMutation || {}),
    };
  }

  function getNodeRenderKey(node) {
    if (!node) return '';
    if (node.dataset && node.dataset.renderKey) return String(node.dataset.renderKey);
    if (typeof node.getAttribute === 'function') {
      return String(node.getAttribute('data-render-key') || '');
    }
    return '';
  }

  function getNodeContentSig(node) {
    if (!node) return '';
    if (node.dataset && node.dataset.contentSig) return String(node.dataset.contentSig);
    if (typeof node.getAttribute === 'function') {
      return String(node.getAttribute('data-content-sig') || '');
    }
    return '';
  }

  function setNodeKeySig(node, key, sig) {
    if (!node) return node;
    if (!node.dataset) node.dataset = {};
    node.dataset.renderKey = key;
    node.dataset.contentSig = sig;
    if (typeof node.setAttribute === 'function') {
      node.setAttribute('data-render-key', key);
      node.setAttribute('data-content-sig', sig);
    }
    return node;
  }

  // True keyed reconciliation: keep identity for unchanged keys, O(changes) churn.
  function reconcileKeyedChildren(parent, items, opts) {
    opts = opts || {};
    const stats = {kept: 0, created: 0, updated: 0, removed: 0, moved: 0};
    if (!parent) return stats;
    const list = Array.isArray(items) ? items : [];
    const prevChildren = Array.prototype.slice.call(parent.children || parent.childNodes || []);
    const byKey = new Map();
    prevChildren.forEach(node => {
      const key = getNodeRenderKey(node);
      if (key) byKey.set(key, node);
    });
    const nextKeys = new Set(list.map(item => item && item.key).filter(Boolean));
    prevChildren.forEach(node => {
      const key = getNodeRenderKey(node);
      if (key && !nextKeys.has(key)) {
        if (typeof parent.removeChild === 'function') parent.removeChild(node);
        stats.removed += 1;
        byKey.delete(key);
      }
    });

    for (let index = 0; index < list.length; index += 1) {
      const item = list[index];
      if (!item || !item.key) continue;
      const desiredAt = (parent.children && parent.children[index]) || null;
      const existing = byKey.get(item.key);
      const sameSig = existing && getNodeContentSig(existing) === String(item.contentSig || '');
      if (existing && sameSig) {
        stats.kept += 1;
        if (existing !== desiredAt) {
          if (typeof parent.insertBefore === 'function') {
            parent.insertBefore(existing, desiredAt || null);
            stats.moved += 1;
          }
        }
        if (typeof item.preserve === 'function') item.preserve(existing);
        continue;
      }
      let node = null;
      if (typeof item.mount === 'function') node = item.mount(existing && !sameSig ? existing : null);
      if (!node && existing && typeof item.update === 'function') {
        node = item.update(existing) || existing;
      }
      if (!node) {
        // Fallback lightweight node for pure tests.
        node = createMinimalElement('div');
        node.textContent = String(item.contentSig || item.key);
      }
      setNodeKeySig(node, item.key, String(item.contentSig || ''));
      if (existing && existing.parentNode === parent && existing !== node) {
        if (typeof parent.replaceChild === 'function') parent.replaceChild(node, existing);
        else if (typeof parent.insertBefore === 'function') {
          parent.insertBefore(node, existing);
          parent.removeChild(existing);
        }
        stats.updated += 1;
      } else if (!existing) {
        if (typeof parent.insertBefore === 'function') parent.insertBefore(node, desiredAt || null);
        else if (typeof parent.appendChild === 'function') parent.appendChild(node);
        stats.created += 1;
      } else {
        stats.updated += 1;
      }
      byKey.set(item.key, node);
      // Ensure order after create/update.
      const at = (parent.children && parent.children[index]) || null;
      if (node !== at && typeof parent.insertBefore === 'function') {
        parent.insertBefore(node, at || null);
        if (existing && sameSig) stats.moved += 1;
      }
    }
    if (opts.onStats) opts.onStats(stats);
    return stats;
  }

  function createMinimalElement(tagName) {
    const el = {
      nodeType: 1,
      tagName: String(tagName || 'div').toUpperCase(),
      childNodes: [],
      children: [],
      dataset: {},
      className: '',
      textContent: '',
      open: false,
      parentNode: null,
      style: {},
      _attrs: Object.create(null),
    };
    const syncChildren = () => {
      el.children = el.childNodes.filter(child => child && child.nodeType === 1);
      el.firstChild = el.childNodes[0] || null;
      el.lastChild = el.childNodes[el.childNodes.length - 1] || null;
      for (let i = 0; i < el.childNodes.length; i += 1) {
        const child = el.childNodes[i];
        child.previousSibling = el.childNodes[i - 1] || null;
        child.nextSibling = el.childNodes[i + 1] || null;
        child.parentNode = el;
      }
    };
    el.setAttribute = function setAttribute(name, value) {
      el._attrs[String(name)] = String(value);
      if (name === 'data-render-key') el.dataset.renderKey = String(value);
      if (name === 'data-content-sig') el.dataset.contentSig = String(value);
      if (name === 'data-event-id') el.dataset.eventId = String(value);
      if (name === 'data-turn-id') el.dataset.turnId = String(value);
    };
    el.getAttribute = function getAttribute(name) {
      return el._attrs[String(name)] != null ? el._attrs[String(name)] : null;
    };
    el.appendChild = function appendChild(child) {
      if (!child) return child;
      if (child.parentNode && child.parentNode !== el) child.parentNode.removeChild(child);
      el.childNodes.push(child);
      syncChildren();
      return child;
    };
    el.removeChild = function removeChild(child) {
      const idx = el.childNodes.indexOf(child);
      if (idx >= 0) {
        el.childNodes.splice(idx, 1);
        child.parentNode = null;
        syncChildren();
      }
      return child;
    };
    el.insertBefore = function insertBefore(child, ref) {
      if (!child) return child;
      if (child.parentNode && child.parentNode !== el) child.parentNode.removeChild(child);
      if (child.parentNode === el) {
        const cur = el.childNodes.indexOf(child);
        if (cur >= 0) el.childNodes.splice(cur, 1);
      }
      if (!ref) el.childNodes.push(child);
      else {
        const idx = el.childNodes.indexOf(ref);
        if (idx < 0) el.childNodes.push(child);
        else el.childNodes.splice(idx, 0, child);
      }
      syncChildren();
      return child;
    };
    el.replaceChild = function replaceChild(neu, old) {
      const idx = el.childNodes.indexOf(old);
      if (idx < 0) return el.appendChild(neu);
      if (neu.parentNode && neu.parentNode !== el) neu.parentNode.removeChild(neu);
      if (neu.parentNode === el) {
        const cur = el.childNodes.indexOf(neu);
        if (cur >= 0) el.childNodes.splice(cur, 1);
      }
      const at = el.childNodes.indexOf(old);
      el.childNodes.splice(at, 1, neu);
      old.parentNode = null;
      syncChildren();
      return old;
    };
    el.querySelectorAll = function querySelectorAll() { return []; };
    syncChildren();
    return el;
  }

  function firstDefined() {
    for (let i = 0; i < arguments.length; i += 1) {
      const value = arguments[i];
      if (value !== undefined && value !== null && value !== '') return value;
    }
    return null;
  }

  function finiteNonNeg(value) {
    if (value === null || value === undefined || value === '') return null;
    if (typeof value === 'boolean') return null;
    const n = Number(value);
    if (!Number.isFinite(n) || n < 0) return null;
    return n;
  }

  function formatHudTokens(n) {
    if (n === null || n === undefined) return null;
    const value = Number(n);
    if (!Number.isFinite(value) || value < 0) return null;
    if (value < 1000) return String(Math.round(value));
    if (value < 10000) return (value / 1000).toFixed(1).replace(/\.0$/, '') + 'k';
    if (value < 1_000_000) return Math.round(value / 1000) + 'k';
    return (value / 1_000_000).toFixed(2).replace(/\.00$/, '') + 'M';
  }

  function objectText(value) {
    if (value == null || value === '') return '';
    if (Array.isArray(value)) return '';
    if (typeof value === 'object') {
      const nested = firstDefined(
        value.label, value.id, value.name, value.display_name, value.alias, value.slug
      );
      if (nested == null || nested === '') return '';
      const text = String(nested).trim();
      return isInvalidModelText(text) ? '' : text;
    }
    const text = String(value).trim();
    return isInvalidModelText(text) ? '' : text;
  }

  function isInvalidModelText(text) {
    if (text == null) return true;
    const t = String(text).trim();
    if (!t) return true;
    // Reject exact or embedded "[object <Type>]" shapes (any case / spacing).
    // e.g. "gpt [object Object]", "[Object  Array]", "x [OBJECT foo] y"
    if (/\[\s*object(?:\s+[^\]]+)?\s*\]/i.test(t)) return true;
    // secret-shaped / credential-like model strings must never surface in HUD.
    if (/(api[_-]?key|secret|password|passwd|token[=:\s]|bearer\s|authorization[=:\s])/i.test(t)) return true;
    if (/^(sk|pk|rk|key)-[A-Za-z0-9_\-]{8,}$/i.test(t)) return true;
    if (/^[A-Za-z0-9_\-+/=]{48,}$/.test(t) && /[A-Za-z]/.test(t) && /\d/.test(t)) return true;
    return false;
  }

  function containsForbiddenHudFragment(text) {
    const t = String(text == null ? '' : text);
    if (!t) return false;
    if (/\[\s*object(?:\s+[^\]]+)?\s*\]/i.test(t)) return true;
    if (/0\s*\/\s*372/i.test(t)) return true;
    return false;
  }

  function sanitizeHudFragment(text) {
    if (text == null) return '';
    const t = String(text).trim();
    if (!t) return '';
    if (containsForbiddenHudFragment(t)) return '';
    return t;
  }

  function sanitizeModelCandidate(value) {
    if (value == null || value === '') return '';
    if (typeof value === 'object') return objectText(value);
    return objectText(value);
  }

  function resolveModelText(hud, runtime) {
    const model = (runtime && runtime.model && typeof runtime.model === 'object')
      ? runtime.model
      : null;
    if (model) {
      if (model.available === false) {
        return { text: '', available: false, source: model.source || null };
      }
      const text = objectText(model);
      return { text, available: !!text, source: model.source || null };
    }
    // Legacy flat fields only when runtime.model is absent (not explicitly unavailable).
    const legacy = sanitizeModelCandidate(firstDefined(
      hud && hud.model_alias,
      hud && hud.model,
      runtime && runtime.model_alias,
      runtime && runtime.model,
      runtime && runtime.model_id
    ));
    return { text: legacy, available: !!legacy, source: legacy ? 'legacy' : null };
  }

  function resolveContextUsage(hud, runtime) {
    const context = (runtime && runtime.context && typeof runtime.context === 'object')
      ? runtime.context
      : null;
    if (context && context.available === false) {
      return {
        used: null,
        total: null,
        pct: null,
        lastOutput: finiteNonNeg(context.output_tokens),
        available: false,
        source: context.source || null,
      };
    }
    const used = finiteNonNeg(firstDefined(
      context && context.used_tokens,
      context && context.used,
      hud && hud.context_used
    ));
    const total = finiteNonNeg(firstDefined(
      context && context.limit_tokens,
      context && context.total,
      hud && hud.context_total
    ));
    let pct = finiteNonNeg(firstDefined(
      context && context.percent,
      context && context.pct,
      hud && hud.context_pct
    ));
    if (pct !== null) pct = Math.max(0, Math.min(100, pct));
    else if (used !== null && total !== null && total > 0) {
      pct = Math.max(0, Math.min(100, (used / total) * 100));
    }
    const lastOutput = finiteNonNeg(firstDefined(
      context && context.output_tokens,
      hud && hud.last_output,
      hud && hud.last_output_tokens
    ));

    const hasUsed = used !== null; // includes explicit 0
    const hasUsedLimit = used !== null && total !== null && total > 0;
    const hasPct = pct !== null;
    // total-only / output-only never count as displayable progress.
    let available = false;
    if (context && context.available === true) {
      // Structured runtime: used-only OR pct-only (or used+limit) is enough.
      available = hasPct || hasUsed;
    } else {
      // Legacy / unmarked context still requires used+limit.
      available = hasUsedLimit;
    }
    if (available && hasUsedLimit && pct === null) {
      pct = Math.max(0, Math.min(100, (used / total) * 100));
    }

    return {
      // Preserve used-only: used=4200, total=null, pct=null when only used_tokens is real.
      used: available ? used : null,
      total: available ? total : null,
      pct: available ? pct : null,
      lastOutput,
      available,
      source: (context && context.source) || (available ? (context ? 'runtime' : 'legacy') : null),
    };
  }

  function resolveUsageWindows(runtime) {
    const usage = (runtime && runtime.usage && typeof runtime.usage === 'object')
      ? runtime.usage
      : null;
    if (!usage || usage.available === false) {
      return { available: false, windows: [] };
    }
    const defs = [
      { key: 'five_hour', label: '5小时', fallbackMinutes: 300 },
      { key: 'week', label: '本周', fallbackMinutes: 10080 },
    ];
    const windows = [];
    defs.forEach((def) => {
      const raw = usage[def.key];
      if (!raw || typeof raw !== 'object') return;
      // reset-only / explicitly unavailable: keep available=false, no fake percent.
      if (raw.available === false) {
        windows.push({
          key: def.key,
          label: def.label,
          used_percent: null,
          window_minutes: finiteNonNeg(raw.window_minutes) ?? def.fallbackMinutes,
          resets_at: raw.resets_at || null,
          available: false,
        });
        return;
      }
      const pct = finiteNonNeg(raw.used_percent);
      // Explicit 0 is valid when available is not false.
      const available = pct !== null && pct <= 100;
      windows.push({
        key: def.key,
        label: def.label,
        used_percent: available ? Math.max(0, Math.min(100, pct)) : null,
        window_minutes: finiteNonNeg(raw.window_minutes) ?? def.fallbackMinutes,
        resets_at: raw.resets_at || null,
        available,
      });
    });
    return {
      available: windows.some((w) => w.available),
      windows,
    };
  }

  function resolveRuntimeStatus(hud, runtime, state) {
    const allowed = [
      'thinking', 'working', 'streaming', 'tools',
      'idle', 'error', 'reconnecting', 'compacted',
    ];
    let status = String(
      (state && state.status) ||
      (runtime && runtime.status) ||
      (runtime && runtime.state) ||
      (hud && hud.status) ||
      'idle'
    ).toLowerCase().trim();
    if (allowed.includes(status)) return status;
    if (/error|fail/.test(status)) return 'error';
    if (/reconnect/.test(status)) return 'reconnecting';
    if (/compact/.test(status)) return 'compacted';
    if (/tool/.test(status)) return 'tools';
    if (/stream|generat|reply/.test(status)) return 'streaming';
    if (/think|reason/.test(status)) return 'thinking';
    if (/work|run|busy/.test(status)) return 'working';
    return 'idle';
  }

  function contextDisplayText(ctx) {
    if (!ctx || !ctx.available) return null;
    const usedText = ctx.used != null ? formatHudTokens(ctx.used) : null;
    const totalText = ctx.total != null && ctx.total > 0 ? formatHudTokens(ctx.total) : null;
    if (usedText && totalText) return usedText + ' / ' + totalText;
    if (ctx.pct != null) return Number(ctx.pct).toFixed(1) + '%';
    // used-only: compact real token value (e.g. 4.2k), never fake percent.
    if (usedText) return usedText;
    return null;
  }

  function hudRuntimePresentation(hud, backend, state) {
    hud = hud && typeof hud === 'object' ? hud : {};
    const runtime = (hud.runtime && typeof hud.runtime === 'object') ? hud.runtime : {};
    const model = resolveModelText(hud, runtime);
    const ctx = resolveContextUsage(hud, runtime);
    const usage = resolveUsageWindows(runtime);
    const status = resolveRuntimeStatus(hud, runtime, state);
    const usedText = ctx.available && ctx.used != null ? formatHudTokens(ctx.used) : null;
    const totalText = ctx.available && ctx.total != null ? formatHudTokens(ctx.total) : null;
    const hasRealPct = ctx.available && ctx.pct !== null;
    const pctText = hasRealPct ? Number(ctx.pct).toFixed(1) + '%' : null;
    const contextText = contextDisplayText(ctx);
    const metaParts = [];
    if (ctx.available && contextText) metaParts.push(contextText);
    if (ctx.lastOutput != null) {
      const outText = formatHudTokens(ctx.lastOutput);
      if (outText) metaParts.push('out ' + outText);
    }
    if (model.available && model.text) metaParts.push(model.text);
    if (status && status !== 'idle') metaParts.push(status);
    if (usage.available) {
      usage.windows.filter((w) => w.available && w.used_percent != null).forEach((w) => {
        metaParts.push(w.label + ' ' + Math.round(w.used_percent) + '%');
      });
    }
    return {
      hasContext: !!ctx.available,
      pct: hasRealPct ? ctx.pct : null,
      // pctText is only a real percentage string; used-only uses contextText instead.
      pctText: pctText || '—',
      contextText: contextText || null,
      modelText: model.available ? model.text : '',
      modelAvailable: !!model.available,
      used: ctx.available ? ctx.used : null,
      total: ctx.available ? ctx.total : null,
      lastOutput: ctx.lastOutput,
      status,
      usage,
      metaText: metaParts.join(' · ') || 'CTX',
      safe: {
        noZeroWhenMissing: !ctx.available,
        noObjectLeak: !model.text || model.text !== '[object Object]',
        noFakePercent: !(ctx.available && ctx.pct == null && pctText && pctText !== '—'),
      },
    };
  }

  /**
   * Pure split HUD chrome builder. mini-agent updateClaudeSplitHud must call this
   * (via applySplitHudPresentation) so tl/tr slots share one truthful formatter.
   */
  function formatSplitHudChrome(view, opts) {
    // Production presentation: never throw on malformed user/runtime-derived strings.
    // Structured sanitize at the input boundary; omit bad fragments and keep valid fields.
    opts = opts || {};
    view = view && typeof view === 'object' ? view : {};
    const parts = [];
    const rawModel = view.modelAvailable ? view.modelText : '';
    const modelText = (!isInvalidModelText(rawModel) && sanitizeHudFragment(rawModel))
      ? String(rawModel).trim()
      : '';
    if (modelText) parts.push(modelText);
    // Prefer compact contextText (used/total, pct, or used-only tokens like 4.2k).
    let ctxLabel = sanitizeHudFragment(view.contextText)
      || (view.hasContext && view.pct != null && view.pctText && view.pctText !== '—'
        ? sanitizeHudFragment(view.pctText)
        : '');
    // used-only must not surface a fabricated 0% progress label.
    if (view.hasContext && view.used != null && view.pct == null && /^0%$/.test(ctxLabel)) {
      const usedLabel = sanitizeHudFragment(formatHudTokens(view.used));
      ctxLabel = usedLabel || '';
    }
    if (view.hasContext && ctxLabel) {
      parts.push('CTX ' + ctxLabel);
    } else {
      parts.push('CTX —');
    }
    const status = sanitizeHudFragment(String(view.status || 'idle').toLowerCase());
    if (status && status !== 'idle') parts.push(status);
    const windows = (view.usage && Array.isArray(view.usage.windows)) ? view.usage.windows : [];
    windows.forEach((w) => {
      if (!w || !w.available || w.used_percent == null) return;
      const pct = Number(w.used_percent);
      if (!Number.isFinite(pct) || pct < 0) return;
      const label = sanitizeHudFragment(w.label || w.key || 'usage');
      if (!label) return;
      parts.push(label + ' ' + Math.round(pct) + '%');
    });
    // Drop any residual forbidden fragments without throwing.
    const safeParts = parts.filter((part) => part && !containsForbiddenHudFragment(part));
    let text = safeParts.join(' · ').trim();
    if (!text || containsForbiddenHudFragment(text)) {
      text = (view.hasContext && ctxLabel && !containsForbiddenHudFragment(ctxLabel))
        ? ('CTX ' + ctxLabel)
        : 'CTX —';
    }
    if (containsForbiddenHudFragment(text) || !text) text = 'CTX —';
    return {
      text,
      title: text,
      ariaLabel: text,
      unavailable: !view.hasContext,
      status: status || 'idle',
      modelText,
      pctText: view.hasContext && view.pct != null ? (sanitizeHudFragment(view.pctText) || '—') : '—',
      contextText: view.hasContext ? (ctxLabel || null) : null,
    };
  }

  function applySplitHudPresentation(hudLine, hud, backend, state) {
    if (!hudLine) return null;
    const view = hudRuntimePresentation(hud || {}, backend, state || null);
    const chrome = formatSplitHudChrome(view, { hasHud: !!hud });
    if (typeof hudLine.textContent !== 'undefined') hudLine.textContent = chrome.text;
    if (typeof hudLine.title !== 'undefined') hudLine.title = chrome.title;
    if (typeof hudLine.setAttribute === 'function') {
      hudLine.setAttribute('aria-label', chrome.ariaLabel);
    }
    if (hudLine.classList && typeof hudLine.classList.toggle === 'function') {
      hudLine.classList.toggle('is-unavailable', !!chrome.unavailable);
    } else if (hudLine.className != null) {
      const has = String(hudLine.className).split(/\s+/).filter(Boolean);
      const next = has.filter((c) => c !== 'is-unavailable');
      if (chrome.unavailable) next.push('is-unavailable');
      hudLine.className = next.join(' ');
    }
    if (hudLine.dataset) {
      hudLine.dataset.agentState = chrome.status || 'idle';
      if (chrome.modelText) hudLine.dataset.model = chrome.modelText;
      else delete hudLine.dataset.model;
    }
    return chrome;
  }


  /**
   * Account/header usage source gate.
   * Live minute-refresh always wins once available; session/transcript HUD
   * may only degrade when live has never succeeded.
   */
  function selectAccountUsageWindows(opts) {
    opts = opts || {};
    const liveWindows = Array.isArray(opts.liveWindows) ? opts.liveWindows : [];
    const sessionWindows = Array.isArray(opts.sessionWindows) ? opts.sessionWindows : [];
    const liveOk = !!opts.liveOk;
    if (liveOk) {
      return {
        items: liveWindows.slice(),
        source: 'live',
        // Explicit: session/transcript must not replace live after success.
        blockedSessionOverride: true,
      };
    }
    if (sessionWindows.length) {
      return {
        items: sessionWindows.slice(),
        source: 'session',
        blockedSessionOverride: false,
      };
    }
    return {
      items: liveWindows.slice(),
      source: liveWindows.length ? 'live' : 'none',
      blockedSessionOverride: false,
    };
  }

  function sanitizeActivityExtra(extra) {
    if (extra == null || extra === '') return '';
    if (typeof extra === 'boolean') return '';
    if (typeof extra === 'number' && !Number.isFinite(extra)) return '';
    if (typeof extra === 'object') {
      // Prefer common string fields; never String(object) / "true".
      if (typeof extra.message === 'string') return sanitizeActivityExtra(extra.message);
      if (typeof extra.error === 'string') return sanitizeActivityExtra(extra.error);
      return '';
    }
    const s = String(extra).trim();
    if (!s || s === 'true' || s === 'false' || s === '[object Object]') return '';
    return s;
  }

  /**
   * Activity bar presentation plan for transcript states.
   * error/compacted: statically visible, non-busy, no 100ms spinner, no stop hint.
   * thinking/working/streaming/tools/reconnecting: may spin.
   */
  function planActivityStateRender(state, opts) {
    opts = opts || {};
    const backend = String(opts.backend || '').toLowerCase();
    const status = String((state && state.status) || 'idle').toLowerCase();
    if (!state || state.stale || !status || status === 'idle') {
      return {
        show: false,
        status: 'idle',
        label: '',
        extra: '',
        spin: false,
        stopHint: false,
        busy: false,
        terminalStatic: false,
      };
    }
    const terminalStatic = (status === 'error' || status === 'compacted');
    const busy = (
      status === 'thinking' || status === 'working' || status === 'streaming' ||
      status === 'tools' || status === 'reconnecting'
    );
    let label = '';
    let extra = '';
    if (status === 'tools') {
      label = '调用工具';
      extra = sanitizeActivityExtra(state.tool);
    } else if (status === 'thinking') {
      label = backend === 'grok' ? 'Grok 推理中' : '思考中';
    } else if (status === 'streaming') {
      label = backend === 'grok' ? 'Grok 回复中' : '生成中';
    } else if (status === 'error') {
      label = '错误';
      extra = sanitizeActivityExtra(
        (state && (state.error != null ? state.error : state.message))
      );
    } else if (status === 'reconnecting') {
      label = '重连中';
    } else if (status === 'compacted') {
      label = '已压缩';
    } else if (status === 'working') {
      label = (opts.agentLabel ? String(opts.agentLabel) : 'Agent') + ' 工作中';
      extra = sanitizeActivityExtra(state.tool);
    } else {
      label = (opts.agentLabel ? String(opts.agentLabel) : 'Agent') + ' 工作中';
      extra = sanitizeActivityExtra(state.tool);
    }
    if (backend === 'claude' && status === 'thinking' && state.context === 'after-tool') {
      label = '处理工具结果';
    }
    // Terminal static states: visible but never busy/stoppable/spinner.
    const spin = busy && !terminalStatic;
    const stopHint = spin && !!opts.agentTui && status !== 'reconnecting';
    return {
      show: true,
      status,
      label,
      extra,
      spin,
      stopHint,
      busy: spin,
      terminalStatic,
      staticGlyph: terminalStatic ? (status === 'error' ? '!' : '✓') : '',
    };
  }

  global.MiniRemoteBackends = {
    REMOTE_BACKENDS,
    REMOTE_BACKEND_ORDER,
    backendMeta,
    backendLabel,
    isRemoteBackend,
    supportsTranscript,
    controlPolicy,
    canStop,
    canRequestRewind,
    canRewind,
    makeControlConfirmToken,
    controlConfirmMatches,
    controlObservationMatches,
    evaluateStopConfirmation,
    retryStateAfterControlError,
    transcriptPageRequestMatches,
    preferStructuredSystemEvents,
    filterPanes,
    // protocol v2 transcript reconciliation
    isSyntheticOrInternalMessage,
    isKnownSanitizedSystemEvent,
    filterVisibleTranscriptMessages,
    stableEventId,
    normalizeSupersedes,
    normalizeTranscriptMessage,
    messageContentSignature,
    createTranscriptStore,
    applyTranscriptPage,
    processTranscriptResponse,
    buildTranscriptRequestParams,
    shouldResetStore,
    shouldResetForSessionChange,
    clearTranscriptStore,
    nextSessionIdFromPage,
    orderedMessages,
    setUiOpenState,
    getUiOpenState,
    toolSemanticLabel,
    groupToolActivityByTurn,
    computeScrollAnchorAfterPrepend,
    captureScrollEventAnchor,
    restoreScrollEventAnchor,
    messageRevisionClock,
    isStaleMessageUpdate,
    reconcilePendingAnchors,
    notePendingAnchor,
    preservePlacementOnRevision,
    rebindPlacementTargets,
    placementSatisfied,
    stableTopoSort,
    assignSegmentIdsForMessages,
    transferSegmentIdentity,
    transferUiOpenStateExact,
    bumpSegmentTopology,
    stableTranscriptGroupKey,
    messageSemanticRole,
    patchTranscriptGroupNode,
    nodeOffsetInScrollContainer,
    navSearchFrom,
    syncNavFrontierIndex,
    findPreviousUserBoundary,
    historyProgressToken,
    stepPreviousUserBoundary,
    resetPreviousUserNavigation,
    beginSplitRequest,
    splitRequestStillCurrent,
    planTranscript409Recovery,
    acceptOlderHistoryFetch,
    recoverOlderTranscriptOnError,
    transcriptErrorCode,
    isTranscriptCursorInvalid409,
    invalidateSplitLifecycleState,
    planSplitPanelRemap,
    splitNavigationStillCurrent,
    snapshotStore,
    rebuildUserBoundaryIndex,
    reconcileKeyedChildren,
    createMinimalElement,
    hudRuntimePresentation,
    planActivityStateRender,
    sanitizeActivityExtra,
    selectAccountUsageWindows,
    formatSplitHudChrome,
    applySplitHudPresentation,
    isInvalidModelText,
    sanitizeModelCandidate,
    deepTextBlob,
  };
})(typeof window !== 'undefined' ? window : globalThis);
