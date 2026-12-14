  // =============================================
  // Agent panel — classic UI shell, Herdr Runtime API
  // =============================================
  // Do not redeclare top-level `API` — mini-core.js already owns it (shared classic-script LE).
  const HERDR_RT = '/files-api/term/runtime';
  const HERDR_SYSTEM_WORKSPACE_LABEL = 'system';
  let HERDR_SYSTEM_SHELL_CWD = '';
  const hostPathsReady = (async () => {
    try {
      const response = await fetch('/files-api/ping', { cache: 'no-store' });
      if (!response.ok) return;
      const data = await response.json();
      if (data && data.file_root) HERDR_SYSTEM_SHELL_CWD = String(data.file_root);
    } catch (_) {}
  })();
  const HERDR_TARGET_KEY = '_herdr_target_pane_v1';
  const HERDR_IN_WORKSPACE_SESSION_KEY = '_herdr_in_workspace_v1';
  const HERDR_TAB_TARGET_KEY = '_herdr_tab_target_v1';
  const HERDR_PANE_DRAFTS_KEY = '_herdr_pane_drafts_v1';
  const HERDR_PENDING_SENDS_KEY = '_herdr_pending_sends_v2';
  const HERDR_PENDING_SENDS_LEGACY_KEY = '_herdr_pending_sends_v1';
  const HERDR_TRANSCRIPT_RESETS_KEY = '_herdr_transcript_resets_v1';
  const HERDR_WORKSPACE_TARGETS_KEY = '_herdr_workspace_targets_v1';
  const HERDR_COLLAPSED_WORKSPACES_KEY = '_herdr_collapsed_workspaces_v1';

  const HERDR_INDICATOR_LEDGER_KEY = '_herdr_indicator_ledger_v2';
  const PANE_DRAFT_PERSIST_DEBOUNCE_MS = 250;
  const PANE_INTERACTION_THROTTLE_MS = 1000;
  const INDICATOR_DONE_TTL_MS = 3 * 60 * 60 * 1000;
  const INDICATOR_LEDGER_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
  const INDICATOR_LEDGER_MAX = 256;
  const ACTIVITY_PROBE_MAX_BUSY_DELAY_MS = 15000;
  const ACTIVITY_PROBE_BUSY_RESPONSE_GRACE_MS = 5000;
  const ACTIVITY_PROBE_SETTLED_VALIDITY_MS = 15000;
  const BOTTOM_TMUX_PREF_KEY = 'mini_show_bottom_tmux';
  const HERDR_DIRECTORY_RAIL_PREF_KEY = '_herdr_directory_rail_v1';
  const HERDR_DESKTOP_DIRECTORY_MEDIA = '(min-width: 1024px)';
  const herdrDesktopDirectoryQuery = window.matchMedia
    ? window.matchMedia(HERDR_DESKTOP_DIRECTORY_MEDIA)
    : null;

  let herdrDesktopDirectorySidebar = null;
  let herdrDesktopDirectoryResizer = null;
  let herdrDesktopDirectoryEmpty = null;
  let herdrPickerHomeAnchor = null;
  let herdrDesktopDirectoryBound = false;
  let directoryRailPrefsCache = null;
  let directoryRailResizeActive = false;
  let directoryRailGeometryFrame = 0;

  const herdrClaudeEls = {
    targetLine: document.getElementById('cl-target-line'),
    headerUsage: document.getElementById('cl-header-usage'),
    targetBadge: document.getElementById('cl-target-badge'),
    backendBadge: document.getElementById('cl-backend-badge'),
    cwd: document.getElementById('cl-cwd'),
    wsIdentity: document.getElementById('ws-identity'),
    wsName: document.getElementById('ws-name'),
    wsBranch: document.getElementById('ws-branch'),
    wsTabs: document.getElementById('ws-tabs'),
    wsStatusline: document.getElementById('ws-statusline'),
    wsSlModel: document.getElementById('ws-sl-model'),
    wsSlModelCtxSep: document.getElementById('ws-sl-model-ctx-sep'),
    wsSlCtx: document.getElementById('ws-sl-ctx'),
    wsSlUsageSep: document.getElementById('ws-sl-usage-sep'),
    wsSlUsage: document.getElementById('ws-sl-usage'),
    wsSlLocationSep: document.getElementById('ws-sl-location-sep'),
    wsSlCwd: document.getElementById('ws-sl-cwd'),
    wsSlSessionSep: document.getElementById('ws-sl-session-sep'),
    wsSlSession: document.getElementById('ws-sl-session'),
    showBottomTmux: document.getElementById('setting-show-bottom-tmux'),
    body: document.getElementById('cl-body'),
    refresh: document.getElementById('cl-refresh'),
    restartCodex: document.getElementById('cl-restart-codex'),
    rawTerminal: document.getElementById('cl-open-terminal'),
    backPane: document.getElementById('cl-back-pane'),
    composer: document.getElementById('cl-composer'),
    input: document.getElementById('cl-input'),
    cmdPopup: document.getElementById('cl-cmd-popup'),
    attachments: document.getElementById('cl-attachments'),
    send: document.getElementById('cl-send'),
    interrupt: document.getElementById('cl-interrupt'),
    immersiveToggle: document.getElementById('cl-immersive-toggle'),
    transcript: document.getElementById('cl-transcript'),
    empty: document.getElementById('cl-empty'),
    picker: document.getElementById('cl-picker'),
    bottomTmux: document.getElementById('cl-bottom-tmux-view'),
    stateBar: document.getElementById('cl-state-bar'),
    stateSpinner: document.getElementById('cl-state-spinner'),
    stateLabel: document.getElementById('cl-state-label'),
    stateElapsed: document.getElementById('cl-state-elapsed'),
    stateExtra: document.getElementById('cl-state-extra'),
    stateSteps: document.getElementById('cl-state-steps'),
    banner: document.getElementById('cl-banner'),
    renameTmux: document.getElementById('cl-rename-tmux'),
    killTmux: document.getElementById('cl-kill-tmux'),
    tmuxSwitch: document.getElementById('cl-tmux-switch'),
    toolsToggle: document.getElementById('cl-tools-toggle'),
    pollTag: document.getElementById('cl-poll-tag'),
    queueBtn: document.getElementById('cl-queue-btn'),
    queueCurrent: document.getElementById('cl-queue-current'),
    queueBadge: document.getElementById('cl-queue-badge'),
    queuePanel: document.getElementById('cl-queue-panel'),
    queueClose: document.getElementById('cl-queue-close'),
    queueState: document.getElementById('cl-queue-state'),
    queueDrafts: document.getElementById('cl-queue-drafts'),
    queueAddDraft: document.getElementById('cl-queue-add-draft'),
    queueSubmitSimple: document.getElementById('cl-queue-submit-simple'),
    queueNew: document.getElementById('cl-queue-new'),
    queuePause: document.getElementById('cl-queue-pause'),
    queueResume: document.getElementById('cl-queue-resume'),
    queueDiagnostics: document.getElementById('cl-queue-diagnostics'),
    queueLog: document.getElementById('cl-queue-log'),
    queueItems: document.getElementById('cl-queue-items'),
    queueSummary: document.getElementById('cl-composer-queue-summary'),
    composerCtx: document.getElementById('cl-composer-ctx'),
    composerModel: document.getElementById('cl-composer-model'),
    hud: document.getElementById('cl-hud'),
    hudPct: document.getElementById('cl-hud-pct'),
    hudMeta: document.getElementById('cl-hud-meta'),
    hudFill: document.getElementById('cl-hud-fill'),
    escBtn: document.getElementById('cl-esc-btn'),
    escPreview: document.getElementById('cl-esc-preview'),
    escPreviewTitle: document.getElementById('cl-esc-preview-title'),
    escPreviewMeta: document.getElementById('cl-esc-preview-meta'),
    escPreviewText: document.getElementById('cl-esc-preview-text'),
    rewindOptions: document.getElementById('cl-rewind-options'),
    escNav: document.getElementById('cl-esc-nav'),
    cliNavLabel: document.getElementById('cl-cli-nav-label'),
    cliClose: document.getElementById('cl-cli-close'),
    cliIgnore: document.getElementById('cl-cli-ignore'),
    rewindControls: document.getElementById('cl-rewind-controls'),
    rewindConfirm: document.getElementById('cl-rewind-confirm'),
    rewindCancel: document.getElementById('cl-rewind-cancel'),
    cliKeyGrid: document.getElementById('cl-cli-key-grid'),
    cliShortcuts: document.getElementById('cl-cli-shortcuts'),
    pasteBtn: document.getElementById('cl-paste-btn'),
    uploadBtn: document.getElementById('cl-upload-btn'),
    uploadInput: document.getElementById('cl-upload-input'),
    uploadLabel: document.getElementById('cl-upload-label'),
    expandInput: document.getElementById('cl-expand-input'),
    composerResizer: document.getElementById('cl-composer-resizer'),
    createModal: document.getElementById('cl-create-modal'),
    createTitle: document.getElementById('cl-create-title'),
    createClose: document.getElementById('cl-create-close'),
    createCancel: document.getElementById('cl-create-cancel'),
    createConfirm: document.getElementById('cl-create-confirm'),
    createCustom: document.getElementById('cl-create-custom'),
    createStatus: document.getElementById('cl-create-status'),
    createCmd: document.getElementById('cl-create-cmd'),
    createAgentList: document.getElementById('cl-create-agent-list'),
    createCommandPreview: document.getElementById('cl-create-command-preview'),
    renameModal: document.getElementById('cl-rename-modal'),
    renameInput: document.getElementById('cl-rename-input'),
    renameTarget: document.getElementById('cl-rename-target'),
    renameConfirm: document.getElementById('cl-rename-confirm'),
    renameCancel: document.getElementById('cl-rename-cancel'),
    renameClose: document.getElementById('cl-rename-close'),
    renameStatus: document.getElementById('cl-rename-status'),
    panel: document.getElementById('claude-panel'),
  };

  var herdrSnapshot = null;
  var herdrPanes = [];
  var herdrGroups = [];
  var herdrSessionInventory = [];
  var herdrPrimarySession = 'remote-code';
  var createTargetSession = 'remote-code';
  var createTargetWorkspaceId = '';
  /** Picker: which sessions are expanded (Set of names). */
  var pickerExpandedSessions = null; // null = not yet seeded; will default expand all
  /** When true, every expanded Session shows all Workspaces with Agent lists open. */
  var pickerShowAllAgents = true;
  /** Picker: selected workspace id inside the focused session (null = no Agent list yet). */
  var pickerSelectedWorkspaceId = null;
  var pickerSelectedSessionForWs = null; // session that owns pickerSelectedWorkspaceId
  /** Bottom sheet: which session's Workspace/Agent panel is open above the Session row. */
  var bottomSheetSession = null;
  var claudeTarget = null;
  var claudeForcePicker = false;
  let activeDirectorySession = '';
  let directorySelectedWorkspaceKey = '';
  let workspaceContextMenu = null;
  let workspaceContextMenuTrigger = null;
  let workspaceContextMenuCleanup = null;
  let directoryRenderPendingWhileMenu = false;
  let directoryRenderForceAfterMenu = false;
  let directoryCollapsedWorkspaceKeys = null;
  let worktreeDialogState = null;
  let worktreeDialogRequestSeq = 0;
  var currentWorkspaceHudModel = '';
  var currentComposerHud = null;
  var composerHudExpanded = false;
  var bottomTmuxVisible = false;
  var herdrImmersiveMode = false;
  var claudeShowTools = true;
  var claudePollTimer = 0;
  var claudeRailPollLoop = null;
  var claudeEvents = null;
  var claudeSseHealthy = false;
  var claudeSseRefreshTimer = 0;
  var claudeSseNeedsSnapshot = false;
  var claudeSseNeedsTranscript = false;
  var claudeSseRevisionBySession = new Map();
  var claudeInitializedFlag = false;
  var createBackend = 'codex';
  var attachmentItems = []; // {id, file?, name, path, previewUrl, mime}
  var MAX_ATTACHMENTS = 8;
  var SCREENSHOT_PROMPT = '请看最新截图';
  var interruptArmedUntil = 0;
  var interruptArmedTimer = 0;
  var escArmedUntil = 0;
  var escArmedTimer = 0;
  var escNavOpen = false;
  var escPreviewTimer = 0;
  var escPreviewRequestSeq = 0;
  var escPreviewRevision = null;
  var escPreviewScreenToken = '';
  var escPreviewInFlight = null;
  var escPreviewAbortController = null;
  var escPreviewFetchGeneration = 0;
  var escPreviewLoopGeneration = 0;
  var escKeyBusy = false;
  var escSurfaceMode = '';
  var escRemoteMenuOpen = false;
  var escRewindFailed = false;
  var cliChoiceActiveByPane = new Map();
  // Panes whose unproven-composer surface the user explicitly ignored; cleared
  // as soon as a positive composer proof (or working state) is observed.
  var composerBlockDismissedByPane = new Map();
  var escComposerBlockOnly = false;
  var cliChoiceProbeTimer = 0;
  var cliChoiceProbePaneId = '';
  var cliChoiceProbeSeriesTimers = [];
  var escChoicePreferRecentUntil = 0;
  var escOperationSeq = 0;
  var escSurfaceOwnerPaneId = '';
  var escSurfaceOperationGeneration = 0;
  var escPaneSwitchGuard = null;
  var escOpenPendingByPane = new Set();
  var rewindHistoryAbortController = null;
  var rewindChoiceRenderSignature = '';
  var rewindChoiceCandidates = [];
  var rewindSelectedIndex = -1;
  var rewindSelectionResolved = false;
  var rewindPreparedForExecution = false;
  var rewindPreparedRevision = null;
  var rewindPreparedScreenToken = '';
  var rewindPreparedStyleScreenToken = '';
  var rewindTranscriptEpoch = null;
  var rewindTranscriptAbortController = null;
  var rewindTranscriptDirty = false;
  var rewindAtomicWriteInFlight = false;
  var rewindBranchPendingByPane = new Map();
  var rewindRemoteComposerByPane = new Map();
  var rewindRemoteVerificationByPane = new Map();
  var rewindMenuActiveByPane = new Map();
  var rewindMenuReconcileInFlightByPane = new Map();
  var choiceDismissPendingByPane = new Map();
  var choiceDismissRetryTimerByPane = new Map();
  var rewindStateLoaded = false;
  var rewindStateLoading = false;
  var REWIND_BRANCH_PENDING_KEY = '_herdr_rewind_branch_pending_v1';
  var REWIND_REMOTE_COMPOSER_KEY = '_herdr_rewind_remote_composer_v1';
  var REWIND_MENU_ACTIVE_KEY = '_herdr_rewind_menu_active_v1';
  var CHOICE_DISMISS_PENDING_KEY = '_herdr_choice_dismiss_pending_v1';
  var REWIND_MENU_PAINT_GUARD_MS = 1800;
  var REWIND_MAX_ATOMIC_KEYS = 128;
  var REWIND_MAX_CANDIDATES = REWIND_MAX_ATOMIC_KEYS - 3;
  var REWIND_REMOTE_VERIFY_ACTIVE_MS = 3 * 60 * 1000;
  var queueOpen = false;
  var queueData = null;
  var queueBusy = false;
  var queueRequestSeq = 0;
  var paneSelectRequestSeq = 0;
  var directorySessionEntrySeq = 0;
  var paneSelectAbortController = null;
  var queueDraftIdSeq = 0;
  // Queue drafts: { id, text, images:[{id,name,path,abs_path,previewUrl,mime}] }
  var queueDrafts = [createQueueDraft()];
  var queueImagePasteBound = false;
  var paneDrafts = new Map();
  var paneDraftsLoaded = false;
  var paneDraftPersistController = null;
  var workspacePaneTargets = null;
  var composerPaneId = '';
  var paneInteractionThrottleController = null;
  var headerUsageTimer = 0;
  var headerUsageInflight = false;
  var headerUsageAt = 0;
  var headerUsageBackend = '';
  var headerUsageWindows = [];
  var headerUsageError = '';
  var HEADER_USAGE_REFRESH_MS = 30 * 1000;

  // Slash / skill autocomplete: Claude/Cursor/Kimi/OpenCode/Agy `/` · Codex/Grok `/` + `$`
  var cmdCache = { claude: null, codex: null, grok: null, cursor: null, kimi: null, opencode: null, agy: null };
  var cmdMatched = [];
  var cmdActiveIdx = 0;
  var cmdTokenRange = null;
  var cmdPopupMode = '';
  var fileCompletionCache = new Map();
  var fileCompletionRequestSeq = 0;
  var FILE_COMPLETION_TTL_MS = 30 * 1000;
  var promptHistoryByPane = new Map();
  var promptHistoryNav = null;
  var cmdSigils = { claude: ['/'], codex: ['/', '$'], grok: ['/', '$'], cursor: ['/'], kimi: ['/'], opencode: ['/'], agy: ['/'], gemini: ['/'], terminal: [] };
  var queuePollTimer = 0;
  var queueEvents = [];
  var FILE_API = '/files-api';
  var SCREENSHOT_DIR = 'Screenshot';
  var MAX_PROMPT_BYTES = 64 * 1024;
  var SPINNER_CHARS = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
  var activitySpinnerTimer = 0;
  var activityStateByPane = new Map();
  var transcriptStepsByPane = new Map();
  var agentBoardByPane = new Map();
  var agentBoardLastFetchAt = 0;
  var agentBoardInflight = null;
  var agentBoardVersion = 0;
  var activityReconcileTimerByPane = new Map();
  var activityProbeInflightByPane = new Map();
  var activityRawStateByPane = new Map();
  var activityOutputHandledAtByPane = new Map();
  var activityGenerationEpoch = 0;
  var indicatorLedgerByPane = new Map();
  var indicatorLedgerLoaded = false;
  var indicatorLedgerPersistTimer = 0;
  var indicatorExpiryTimer = 0;
  var indicatorRecoveryInflightByPane = new Map();
  var indicatorRecoveryAttemptAtByPane = new Map();
  /** Stable disclosure memory: stepId -> boolean (user override). */
  var activityOpenState = Object.create(null);
  var activityRunSeq = 0;
  var transcriptDomMode = '';
  var transcriptDomPaneId = '';

  // Transcript infinite-scroll (upward history)
  var TRANSCRIPT_PAGE = 80;
  var transcriptCache = [];          // chronological messages currently held
  var paneTranscriptPreviews = new Map();
  var paneTranscriptViews = new Map();
  var transcriptHasMoreBefore = true;
  var transcriptBeforeCursor = null;
  var transcriptTailReady = false;
  var transcriptLoadingOlder = false;
  var transcriptPaneId = '';
  var transcriptSessionId = '';
  var transcriptHistoryRevision = '';
  var transcriptHistoryTruncated = false;
  var transcriptHistoryWarning = "";
  var nativeDraftByPane = new Map();
  var savedNativeDraftsByPane = new Map();
  var transcriptWindowDetached = false;
  var TRANSCRIPT_WINDOW_LIMIT = 800;
  var transcriptCursor = '';
  var transcriptUserCursor = '';
  function loadTranscriptResetPendingState() {
    try {
      const rows = JSON.parse(sessionStorage.getItem(HERDR_TRANSCRIPT_RESETS_KEY) || '[]');
      const cutoff = Date.now() - (24 * 60 * 60 * 1000);
      return new Map((Array.isArray(rows) ? rows : []).filter(entry => (
        Array.isArray(entry)
        && String(entry[0] || '')
        && entry[1] && Number(entry[1].startedAt || 0) >= cutoff
      )));
    } catch (_) {
      return new Map();
    }
  }
  function persistTranscriptResetPendingState() {
    try {
      sessionStorage.setItem(
        HERDR_TRANSCRIPT_RESETS_KEY,
        JSON.stringify(Array.from(transcriptResetPendingByPane.entries())),
      );
    } catch (_) {}
  }
  var transcriptResetPendingByPane = loadTranscriptResetPendingState();
  var transcriptRequestSeq = 0;
  var transcriptInflightByPane = new Map();
  var optimisticUserMessagesByPane = new Map();
  var optimisticUserMessageSeq = 0;
  var optimisticTranscriptRefreshByPane = new Map();
  var completionTranscriptSettleByPane = new Map();
  var terminalTranscriptRefreshByPane = new Map();
  var postRewindSettleRefreshByPane = new Map();
  var COMPLETION_TRANSCRIPT_SETTLE_DELAYS_MS = [250, 750, 1500, 3000, 6000, 12000];
  var POST_REWIND_SETTLE_DELAYS_MS = [1500, 3500, 10000, 15000, 30000];
  var optimisticSendJournalLoaded = false;
  var OPTIMISTIC_CONFIRMATION_TIMEOUT_MS = 60 * 1000;
  // ``agent.prompt`` confirms Herdr transport/lifecycle only. A real Agent
  // user turn should appear in the durable transcript quickly; if it does not,
  // keep the payload visible but mark the submission uncertain instead of
  // claiming success forever.
  var DURABLE_SEND_CONFIRMATION_TIMEOUT_MS = 60 * 1000;
  var OPTIMISTIC_SEND_JOURNAL_TTL_MS = 24 * 60 * 60 * 1000;
  var composerHudInflightByPane = new Map();
  var snapshotInflight = null;
  var snapshotForceRenderRequested = false;
  var snapshotRevalidateRequested = false;
  /** Latest transcript-derived agent state (Codex often has Herdr status=unknown). */
  var transcriptAgentState = '';
  var transcriptRuntimeStatus = '';
  var transcriptRuntimeObservationSeq = 0;
  var runtimeObservationSeq = 0;
  var paneRuntimeObservationByPane = new Map();
  var sendInFlightByPane = new Map();
  var sendLastAtByPane = new Map();
  var SEND_DEBOUNCE_MS = 450;
  var COMPOSER_IME_GUARD_MS = 180;
  var composerImeState = { active: false, endedAt: 0 };
  var promptDialogImeState = { active: false, endedAt: 0 };
  // Bump AVATAR_VER whenever avatar assets change so browsers do not keep stale logos.
  // Brand marks (claude/codex/grok) are official SVGs from lobe-icons, rasterized + nearest-neighbor pixelized to PNG.
  var AVATAR_VER = '20260831-v4-kimi';
  var AVATAR_BASE = '/portal-assets/avatars/';
  function avatarSrc(name, ext) {
    return AVATAR_BASE + name + '.' + (ext || 'svg') + '?v=' + AVATAR_VER;
  }
  var AVATAR_MAP = {
    user: avatarSrc('user-pixel', 'svg'),
    claude: avatarSrc('claude', 'png'),
    codex: avatarSrc('codex', 'png'),
    grok: avatarSrc('grok', 'png'),
    cursor: avatarSrc('cursor', 'svg'),
    kimi: avatarSrc('kimi', 'svg'),
    agy: avatarSrc('agy', 'svg'),
    gemini: avatarSrc('gemini', 'svg'),
    opencode: avatarSrc('terminal', 'svg'),
    terminal: avatarSrc('terminal', 'svg'),
    shell: avatarSrc('terminal', 'svg'),
  };

  // Backend control policy (classic Mini): stop / explicit rewind keys.
  // Generic CLI choice controls always forward the exact key the user pressed.
  var CONTROL_POLICY = {
    claude: {
      stopKeys: ['Escape'],
      rewindKeys: null,
      rewindSupported: false,
      stopLabel: '停止 Claude 输出',
      rewindLabel: 'Claude 当前版本暂不支持安全网页回退',
    },
    codex: {
      stopKeys: ['Escape'],
      rewindKeys: ['Escape', 'Escape'],
      stopLabel: '停止 Codex 输出',
      rewindLabel: '打开 Codex 回退',
    },
    grok: {
      stopKeys: ['C-c'],
      rewindKeys: null,
      rewindSupported: true,
      nativeRewind: true,
      stopLabel: '停止 Grok 输出',
      rewindLabel: '打开 Grok 原生回退',
    },
    cursor: {
      stopKeys: ['Escape'],
      rewindKeys: null,
      rewindSupported: false,
      stopLabel: '停止 Cursor 输出',
      rewindLabel: 'Cursor 请在终端使用 /rewind 回退',
    },
    kimi: {
      stopKeys: ['Escape'],
      rewindKeys: null,
      rewindSupported: true,
      nativeRewind: true,
      stopLabel: '停止 Kimi 输出',
      rewindLabel: '打开 Kimi 原生回退',
    },
    opencode: {
      stopKeys: ['Escape'],
      rewindKeys: null,
      rewindSupported: true,
      nativeRewind: true,
      stopLabel: '停止 OpenCode 输出',
      rewindLabel: 'OpenCode 回退',
    },
    agy: {
      stopKeys: ['Escape'],
      rewindKeys: null,
      rewindSupported: true,
      nativeRewind: true,
      stopLabel: '停止 Agy 输出',
      rewindLabel: '打开 Agy 原生回退',
    },
    gemini: {
      stopKeys: ['Escape'],
      rewindKeys: null,
      rewindSupported: true,
      nativeRewind: true,
      stopLabel: '停止 Gemini 输出',
      rewindLabel: '打开 Gemini 原生回退',
    },
  };

  function currentBackend() {
    return String((claudeTarget && (claudeTarget.backend || claudeTarget.detected_backend)) || 'codex').toLowerCase();
  }

  function controlPolicy(backend) {
    return CONTROL_POLICY[backend] || CONTROL_POLICY.codex;
  }

  /** Format tokens like terminal status: 279K / 500K */
  function formatTokenK(n) {
    const v = Number(n);
    if (!Number.isFinite(v) || v < 0) return '--';
    if (v >= 1_000_000) {
      const m = v / 1_000_000;
      return (m >= 10 ? String(Math.round(m)) : m.toFixed(1).replace(/\.0$/, '')) + 'M';
    }
    if (v >= 1000) {
      const k = v / 1000;
      // Match terminal: 279K not 279.0k
      return (k >= 10 ? String(Math.round(k)) : (Math.round(k * 10) / 10).toFixed(k % 1 ? 1 : 0).replace(/\.0$/, '')) + 'K';
    }
    return String(Math.round(v));
  }

  /** Format context + model into composer meta (align with terminal HUD). */
  function isCompactComposerFooter() {
    const root = document.documentElement;
    return ['mobile', 'phone-narrow', 'phone-wide', 'fold-open'].some(
      name => root.classList.contains(name)
    );
  }

  function formatCtxLabel(hud, compact) {
    if (!hud || typeof hud !== 'object') return 'CTX --';
    const used = hud.context_used != null ? Number(hud.context_used) : null;
    const total = (hud.context_total != null ? Number(hud.context_total)
      : (hud.context_window != null ? Number(hud.context_window) : null));
    const slash = compact ? '/' : ' / ';
    // Prefer used/total like terminal "279K / 500K"
    if (used != null && !Number.isNaN(used) && total != null && total > 0 && !Number.isNaN(total)) {
      return 'CTX ' + formatTokenK(used) + slash + formatTokenK(total);
    }
    if (used != null && !Number.isNaN(used)) {
      return 'CTX ' + formatTokenK(used);
    }
    const pct = hud.context_pct != null ? Number(hud.context_pct) : null;
    if (pct != null && !Number.isNaN(pct)) {
      return 'CTX ' + (pct % 1 === 0 ? String(Math.round(pct)) : pct.toFixed(1)) + '%';
    }
    if (total != null && total > 0 && !Number.isNaN(total)) {
      return 'CTX -- / ' + formatTokenK(total);
    }
    return 'CTX --';
  }

  function statuslineContextLabel(backend, hud, compact) {
    const value = String(backend || '').toLowerCase();
    return value === 'codex' || value === 'grok' || value === 'kimi' ? formatCtxLabel(hud, compact) : '';
  }

  function formatModelLabel(hud, backend) {
    const b = String(backend || currentBackend() || '').toLowerCase();
    let model = '';
    if (hud && typeof hud === 'object') {
      model = String(hud.model_alias || hud.model || '').trim();
      const effort = String(
        hud.reasoning_effort || hud.effort || hud.model_reasoning_effort || ''
      ).trim();
      const modelParts = model.toLowerCase().split(/\s+/).filter(Boolean);
      if (model && effort && !modelParts.includes(effort.toLowerCase())) {
        model += ' ' + effort;
      }
      if (
        b === 'codex'
        && hud.fast_mode === true
        && !model.toLowerCase().split(/\s+/).includes('fast')
      ) {
        model += ' fast';
      }
    }
    // Prefer human names over bare "grok"
    if (model && /^grok$/i.test(model)) model = 'Grok';
    if (!model || model === '--') {
      if (b.indexOf('claude') >= 0) model = 'Claude';
      else if (b.indexOf('codex') >= 0) model = 'Codex';
      else if (b.indexOf('grok') >= 0) model = 'Grok';
      else if (b.indexOf('cursor') >= 0) model = 'Cursor';
      else if (b.indexOf('kimi') >= 0) model = 'Kimi';
      else if (b.indexOf('agy') >= 0 || b.indexOf('gemini') >= 0) model = 'Gemini';
      else if (b.indexOf('term') >= 0 || b === 'shell' || b === 'zsh') model = 'Terminal';
      else model = b ? b.charAt(0).toUpperCase() + b.slice(1) : '--';
    }
    return model;
  }

  function setComposerHudExpanded(on) {
    const expanded = !!on && !!currentWorkspaceHudModel && !!claudeTarget;
    composerHudExpanded = expanded;
    if (herdrClaudeEls.hud) {
      herdrClaudeEls.hud.hidden = !expanded;
      herdrClaudeEls.hud.classList.toggle('hud-expanded', expanded);
      herdrClaudeEls.hud.setAttribute('aria-hidden', expanded ? 'false' : 'true');
    }
    if (herdrClaudeEls.wsSlModel) {
      herdrClaudeEls.wsSlModel.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    }
  }

  function toggleComposerHud() {
    if (!currentWorkspaceHudModel) return;
    setComposerHudExpanded(!composerHudExpanded);
  }

  function applyComposerHud(hud) {
    const backend = currentBackend();
    currentComposerHud = hud && typeof hud === 'object' ? hud : null;
    const ctxText = formatCtxLabel(hud);
    const modelText = formatModelLabel(hud, backend);
    const liveModel = hud && typeof hud === 'object' && !hud.__fallback && hud.available !== false
      ? String(hud.model_alias || hud.model || '').trim()
      : '';
    currentWorkspaceHudModel = liveModel;
    if (!liveModel) setComposerHudExpanded(false);
    if (herdrClaudeEls.composerCtx) herdrClaudeEls.composerCtx.textContent = ctxText;
    if (herdrClaudeEls.composerModel) herdrClaudeEls.composerModel.textContent = modelText;
    // Keep legacy hud nodes in sync for app header model helper
    if (herdrClaudeEls.hudPct) {
      const pct = hud && hud.context_pct != null ? Number(hud.context_pct) : null;
      herdrClaudeEls.hudPct.textContent = pct != null && !Number.isNaN(pct)
        ? ((pct % 1 === 0 ? Math.round(pct) : pct.toFixed(1)) + '%')
        : '--';
    }
    if (herdrClaudeEls.hudMeta) herdrClaudeEls.hudMeta.textContent = modelText;
    if (herdrClaudeEls.hudFill) {
      const pct = hud && hud.context_pct != null ? Number(hud.context_pct) : 0;
      const w = !Number.isNaN(pct) ? Math.max(0, Math.min(100, pct)) : 0;
      herdrClaudeEls.hudFill.style.width = w + '%';
      herdrClaudeEls.hudFill.classList.toggle('warn', w >= 70 && w < 90);
      herdrClaudeEls.hudFill.classList.toggle('crit', w >= 90);
    }
    try {
      if (typeof window.syncAppHeaderFromAgent === 'function') window.syncAppHeaderFromAgent();
    } catch (_) {}
    renderHeaderUsage();
    renderWsStatusline(true);
  }

  async function refreshComposerHud() {
    if (!claudeTarget || !claudeTarget.id) {
      applyComposerHud(null);
      return null;
    }
    const paneId = String(claudeTarget.id);
    const backend = currentBackend();
    if (backend === 'terminal' || backend === 'shell' || backend === 'zsh') {
      applyComposerHud({ model: 'Terminal', model_alias: 'Terminal', available: false });
      return null;
    }
    const existing = composerHudInflightByPane.get(paneId);
    if (existing) return existing;
    const request = (async () => {
      try {
        const hud = await rtFetch('/panes/' + encodeURIComponent(paneId) + '/hud');
        if (!claudeTarget || String(claudeTarget.id || '') !== paneId) return null;
        applyComposerHud(hud || null);
        return hud;
      } catch (_) {
        if (!claudeTarget || String(claudeTarget.id || '') !== paneId) return null;
        applyComposerHud({ model_alias: formatModelLabel(null, backend), __fallback: true });
        return null;
      }
    })();
    composerHudInflightByPane.set(paneId, request);
    try {
      return await request;
    } finally {
      if (composerHudInflightByPane.get(paneId) === request) {
        composerHudInflightByPane.delete(paneId);
      }
    }
  }

  function apiFetch(path, opts) {
    opts = opts || {};
    return fetch(FILE_API + path, {
      credentials: 'same-origin',
      cache: 'no-store',
      ...opts,
      headers: {
        ...(opts.body && !(opts.body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}),
        ...(opts.headers || {}),
      },
    }).then(async (r) => {
      if (!r.ok) {
        let detail = '';
        let code = '';
        try {
          const j = await r.json();
          const parsed = apiErrorDetail(j);
          code = parsed.code;
          detail = parsed.message;
        } catch (_) {}
        const error = new Error(detail || ('Network Error: HTTP ' + r.status));
        error.status = Number(r.status || 0);
        error.code = code;
        throw error;
      }
      const ct = r.headers.get('content-type') || '';
      return ct.includes('application/json') ? r.json() : r.text();
    });
  }

  function toast(msg, isError) {
    const el = document.getElementById('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.toggle('error', !!isError);
    el.classList.add('show');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => el.classList.remove('show'), 3200);
  }

  function showBanner(msg, isError) {
    if (!herdrClaudeEls.banner) return;
    delete herdrClaudeEls.banner.dataset.choiceBanner;
    if (!msg) {
      herdrClaudeEls.banner.style.display = 'none';
      herdrClaudeEls.banner.textContent = '';
      herdrClaudeEls.banner.dataset.kind = '';
      return;
    }
    herdrClaudeEls.banner.style.display = 'block';
    herdrClaudeEls.banner.textContent = msg;
    herdrClaudeEls.banner.style.color = isError ? 'var(--red, #f87171)' : '';
    herdrClaudeEls.banner.dataset.kind = isError ? 'error' : 'info';
  }

  function clearNetworkErrorBanner() {
    if (!herdrClaudeEls.banner) return;
    const text = String(herdrClaudeEls.banner.textContent || '');
    const kind = herdrClaudeEls.banner.dataset.kind || '';
    // Only auto-dismiss recovery from network/API failures — keep interrupt/rewind prompts.
    if (kind === 'error' || /Network Error|HTTP\s*\d{3}|失败|不可用/i.test(text)) {
      showBanner('');
    }
  }

  async function rtFetch(path, opts) {
    const r = await fetch(HERDR_RT + path, {
      credentials: 'same-origin',
      cache: 'no-store',
      ...opts,
      headers: {
        ...(opts && opts.body && !(opts.body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}),
        ...((opts && opts.headers) || {}),
      },
    });
    if (!r.ok) {
      let detail = '';
      let code = '';
      try {
        const j = await r.json();
        const parsed = apiErrorDetail(j);
        code = parsed.code;
        detail = parsed.message;
      } catch (_) {}
      const error = new Error(detail || ('Network Error: HTTP ' + r.status));
      error.status = Number(r.status || 0);
      error.code = code;
      throw error;
    }
    const ct = r.headers.get('content-type') || '';
    return ct.includes('application/json') ? r.json() : r.text();
  }

  function isAbortError(error) {
    return !!(
      error
      && (
        error.name === 'AbortError'
        || error.code === 'ABORT_ERR'
        || /aborted|aborterror/i.test(String(error.message || ''))
      )
    );
  }

  async function rtFetchWithTimeout(path, opts, timeoutMs, externalSignal) {
    const controller = new AbortController();
    const timeout = Math.max(250, Number(timeoutMs) || 6000);
    const abortFromExternal = () => controller.abort();
    if (externalSignal) {
      if (externalSignal.aborted) controller.abort();
      else externalSignal.addEventListener('abort', abortFromExternal, { once: true });
    }
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      return await rtFetch(path, { ...(opts || {}), signal: controller.signal });
    } finally {
      clearTimeout(timer);
      if (externalSignal) {
        externalSignal.removeEventListener('abort', abortFromExternal);
      }
    }
  }

  // ── Custom dialogs (never use window.prompt / confirm) ──
  var renameContext = null;
  var confirmResolver = null;
  var promptResolver = null;
  var promptOptions = {};
  var promptSubmitting = false;

  function showConfirmDialog(opts) {
    opts = opts || {};
    const modal = document.getElementById('cl-confirm-modal');
    const title = document.getElementById('cl-confirm-title');
    const msg = document.getElementById('cl-confirm-message');
    const ok = document.getElementById('cl-confirm-ok');
    if (!modal || !msg) return Promise.resolve(false);
    // A fixed modal inside cl-body is clipped by its overflow/transform.
    const host = document.getElementById('scale-root') || document.body;
    if (host && modal.parentElement !== host) host.appendChild(modal);
    if (confirmResolver) closeConfirmDialog(false);
    if (title) title.textContent = opts.title || '确认操作';
    msg.textContent = opts.message || '';
    if (ok) {
      ok.textContent = opts.okText || '确认';
      ok.classList.toggle('is-danger', !!opts.danger);
    }
    modal.setAttribute('aria-hidden', 'false');
    modal.classList.add('show');
    return new Promise((resolve) => {
      confirmResolver = resolve;
    });
  }

  function closeConfirmDialog(result) {
    const modal = document.getElementById('cl-confirm-modal');
    if (modal) {
      modal.setAttribute('aria-hidden', 'true');
      modal.classList.remove('show');
    }
    const r = confirmResolver;
    confirmResolver = null;
    if (r) r(!!result);
  }

  function showPromptDialog(opts) {
    opts = opts || {};
    const modal = document.getElementById('cl-prompt-modal');
    const title = document.getElementById('cl-prompt-title');
    const msg = document.getElementById('cl-prompt-message');
    const input = document.getElementById('cl-prompt-input');
    const help = document.getElementById('cl-prompt-help');
    const status = document.getElementById('cl-prompt-status');
    const ok = document.getElementById('cl-prompt-ok');
    if (!modal || !input) return Promise.resolve(null);
    const host = document.getElementById('scale-root') || document.body;
    if (host && modal.parentElement !== host) host.appendChild(modal);
    if (promptResolver) closePromptDialog(null);
    promptOptions = opts;
    promptSubmitting = false;
    if (ok) ok.disabled = false;
    if (title) title.textContent = opts.title || '输入';
    if (msg) msg.textContent = opts.message || '';
    if (help) help.textContent = opts.help || '';
    if (status) status.textContent = '';
    input.value = opts.value || '';
    input.maxLength = opts.maxLength || 80;
    input.placeholder = opts.placeholder || '';
    if (ok) ok.textContent = opts.okText || '确定';
    modal.setAttribute('aria-hidden', 'false');
    modal.classList.add('show');
    setTimeout(() => { try { input.focus(); input.select(); } catch (_) {} }, 30);
    return new Promise((resolve) => {
      promptResolver = resolve;
    });
  }

  function closePromptDialog(result) {
    const modal = document.getElementById('cl-prompt-modal');
    if (modal) {
      modal.setAttribute('aria-hidden', 'true');
      modal.classList.remove('show');
    }
    const r = promptResolver;
    promptResolver = null;
    if (r) r(result);
  }

  async function submitPromptDialog() {
    if (promptSubmitting) return;
    const input = document.getElementById('cl-prompt-input');
    const status = document.getElementById('cl-prompt-status');
    const value = (input && input.value || '').trim();
    if (!value) {
      if (status) status.textContent = '名称不能为空';
      return;
    }
    const error = promptOptions.validate && promptOptions.validate(value);
    if (error) { if (status) status.textContent = error; return; }
    const resolver = promptResolver;
    const ok = document.getElementById('cl-prompt-ok');
    promptSubmitting = true;
    if (ok) ok.disabled = true;
    try {
      if (promptOptions.onSubmit) await promptOptions.onSubmit(value);
      if (promptResolver === resolver) closePromptDialog(value);
    } catch (error) {
      if (promptResolver === resolver && status) status.textContent = error.message || '创建失败，请重试';
    } finally {
      if (promptResolver === resolver || !promptResolver) {
        promptSubmitting = false;
        if (ok) ok.disabled = false;
      }
    }
  }

  function sessionNameError(name) {
    if (name === 'default') return 'default 是系统保留名称';
    return /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/.test(name)
      ? '' : '名称须以字母或数字开头，最多 63 位，仅支持字母、数字、点、下划线和短横线';
  }

  function isSystemLabel(label) {
    return String(label || '').trim().toLowerCase() === HERDR_SYSTEM_WORKSPACE_LABEL;
  }

  function herdrRuntime(snapshot) {
    const runtimes = (snapshot && snapshot.runtimes) || [];
    return runtimes.find(r => r && r.runtime === 'herdr') || {
      runtime: 'herdr',
      runtime_session: '',
      panes: [],
      workspaces: [],
      health: { available: false, message: 'Network Error: Herdr snapshot missing' },
    };
  }

  function namedSessionOf(snapshot) {
    // primary/web session from API — not the only visible session
    return String(
      (snapshot && (snapshot.primary_session || snapshot.named_session))
      || herdrPrimarySession
      || 'remote-code'
    ).trim();
  }

  function paneSession(pane) {
    if (pane && pane.runtime_session) return String(pane.runtime_session);
    const id = String((pane && pane.id) || '');
    // herdr:<session>:<native>
    const m = id.match(/^(?:herdr|core):([^:]+):/);
    return m ? m[1] : '';
  }

  function runtimeForSession(session) {
    const row = herdrSessionInventory.find(item => String(item.name || '') === String(session || ''));
    return row && row.runtime === 'core' ? 'core' : 'herdr';
  }

  function isCorePane(pane) {
    return !!pane && (pane.runtime === 'core' || /^core:core:t[0-9a-z]+$/.test(String(pane.id || '')));
  }

  function supportsAutomaticQueue() {
    return !!claudeTarget && !isCorePane(claudeTarget);
  }

  function groupKey(session, workspaceId) {
    return String(session || '') + '::' + String(workspaceId || '');
  }

  function workspacePaneMemoryKey(value) {
    const session = String((value && (
      value.runtimeSession || value.runtime_session || value.session_name
    )) || '').trim();
    const workspaceId = String((value && (
      value.workspaceId || value.workspace_id || value.id
    )) || '').trim();
    return session && workspaceId ? groupKey(session, workspaceId) : '';
  }

  function preferredWorkspacePane(workspace, rememberedPaneId) {
    const panes = Array.isArray(workspace && workspace.panes) ? workspace.panes : [];
    if (!panes.length) return null;
    const key = workspacePaneMemoryKey(workspace);
    const paneId = String(rememberedPaneId || '');
    if (key && paneId) {
      const remembered = panes.find((pane) => (
        String((pane && pane.id) || '') === paneId
        && workspacePaneMemoryKey(pane) === key
      ));
      if (remembered) return remembered;
    }
    const agent = panes.find((pane) => {
      const backend = paneBackend(pane);
      return backend !== 'terminal' && !isTerminalBackend(backend);
    });
    return agent || panes[0] || null;
  }

  function workspaceOpenTarget(workspace, runtimeGroups, rememberedPaneId) {
    if (!workspace) return null;
    const key = workspacePaneMemoryKey(workspace);
    const liveWorkspace = (Array.isArray(runtimeGroups) ? runtimeGroups : []).find(group => (
      key && workspacePaneMemoryKey(group) === key
    ));
    const pane = preferredWorkspacePane(liveWorkspace || workspace, rememberedPaneId);
    if (!pane) return null;
    return { pane: pane };
  }

  function sharedTargetPaneForSession(target, name, panes, groups) {
    const sessionName = String(name || '');
    const paneId = String((target && target.pane_id) || '');
    if (!sessionName || !paneId) return null;
    const pane = (Array.isArray(panes) ? panes : []).find(item => (
      String((item && item.id) || '') === paneId
    ));
    if (!pane || paneSession(pane) !== sessionName) return null;
    const workspaceId = String(pane.workspace_id || '');
    const group = (Array.isArray(groups) ? groups : []).find(item => (
      String((item && item.runtime_session) || '') === sessionName
      && String((item && item.id) || '') === workspaceId
    ));
    if (!group || isSystemLabel(group.label)) return null;
    return {
      ...pane,
      runtime_session: pane.runtime_session || sessionName,
    };
  }

  function paneSelectionStillCurrent(
    expectedSeq,
    currentSeq,
    pickerMode,
    expectedPaneId,
    currentPaneId
  ) {
    return expectedSeq === currentSeq
      && !pickerMode
      && String(expectedPaneId || '') === String(currentPaneId || '');
  }

  function buildGroupsFromInventory(sessions, includeSystem) {
    const list = [];
    (sessions || []).forEach(session => {
      const sname = String(session.name || '');
      const panes = session.panes || [];
      const workspaces = session.workspaces || [];
      const byWs = new Map();
      workspaces.forEach((ws, workspaceIndex) => {
        if (!includeSystem && (ws.is_system || isSystemLabel(ws.label))) return;
        byWs.set(String(ws.id), {
          id: String(ws.id),
          label: ws.label || ws.id,
          cwd: ws.cwd || '',
          branch: directoryBranch(ws),
          repo_key: String(ws.repo_key || ''),
          repo_name: String(ws.repo_name || ''),
          repo_root: String(ws.repo_root || ''),
          is_linked_worktree: ws.is_linked_worktree === true,
          order: Number.isFinite(Number(ws.number)) ? Number(ws.number) : workspaceIndex,
          runtime_session: sname,
          session_name: sname,
          panes: [],
        });
      });
      panes.forEach(pane => {
        const wid = String(pane.workspace_id || 'unassigned');
        const wsLabel = pane.workspace_label || wid;
        if (!includeSystem && isSystemLabel(wsLabel)) return;
        const g = byWs.get(wid) || {
          id: wid,
          label: wsLabel,
          cwd: pane.cwd || '',
          branch: directoryBranch(pane),
          order: Number.isFinite(Number(pane.workspace_number))
            ? Number(pane.workspace_number)
            : byWs.size,
          runtime_session: sname,
          session_name: sname,
          panes: [],
        };
        g.panes.push({
          ...pane,
          runtime_session: pane.runtime_session || sname,
        });
        if (!g.branch) g.branch = directoryBranch(pane);
        byWs.set(wid, g);
      });
      // Keep empty project workspaces so Session card can show them after expand
      byWs.forEach(g => list.push(g));
    });
    return list.sort((a, b) => {
      const sa = String(a.runtime_session || '').localeCompare(String(b.runtime_session || ''));
      if (sa) return sa;
      const orderDiff = Number(a.order || 0) - Number(b.order || 0);
      if (orderDiff) return orderDiff;
      return String(a.label || '').localeCompare(String(b.label || ''));
    });
  }

  function groupPanes(snapshot, includeSystem) {
    // Legacy single-runtime path — prefer inventory when available.
    if (herdrSessionInventory.length) {
      return buildGroupsFromInventory(herdrSessionInventory, includeSystem);
    }
    const runtime = herdrRuntime(snapshot);
    const session = runtime.runtime_session || namedSessionOf(snapshot);
    const map = new Map();
    (runtime.workspaces || []).forEach((ws, workspaceIndex) => {
      if (!includeSystem && isSystemLabel(ws.label)) return;
      map.set(String(ws.id), {
        id: String(ws.id),
        label: ws.label || ws.id,
        cwd: ws.cwd || '',
        branch: directoryBranch(ws),
        repo_key: String(ws.repo_key || ''),
        repo_name: String(ws.repo_name || ''),
        repo_root: String(ws.repo_root || ''),
        is_linked_worktree: ws.is_linked_worktree === true,
        order: Number.isFinite(Number(ws.number)) ? Number(ws.number) : workspaceIndex,
        runtime_session: ws.runtime_session || session || '',
        session_name: ws.runtime_session || session || '',
        panes: [],
      });
    });
    (runtime.panes || []).forEach(pane => {
      const pid = String(pane && pane.id || '');
      if (!pid.startsWith('herdr:')) return;
      const wid = String(pane.workspace_id || 'unassigned');
      if (!includeSystem && isSystemLabel(pane.workspace_label)) return;
      const g = map.get(wid) || {
        id: wid,
        label: pane.workspace_label || wid,
        cwd: pane.cwd || '',
        branch: directoryBranch(pane),
        order: Number.isFinite(Number(pane.workspace_number))
          ? Number(pane.workspace_number)
          : map.size,
        runtime_session: pane.runtime_session || session || '',
        session_name: pane.runtime_session || session || '',
        panes: [],
      };
      g.panes.push(pane);
      if (!g.branch) g.branch = directoryBranch(pane);
      map.set(wid, g);
    });
    return [...map.values()].sort((a, b) => {
      const orderDiff = Number(a.order || 0) - Number(b.order || 0);
      return orderDiff || a.label.localeCompare(b.label);
    });
  }

  function findSystemShell(snapshot) {
    const groups = groupPanes(snapshot, true);
    const sys = groups.find(g => isSystemLabel(g.label));
    if (!sys || !sys.panes || !sys.panes.length) return null;
    // Prefer plain shell panes over agent backends inside the system workspace.
    const shell = sys.panes.find(p => {
      const b = String(p.backend || p.command || '').toLowerCase();
      return !b || b === 'unknown' || b === 'shell' || b === 'zsh' || b === 'bash';
    });
    return shell || sys.panes[0];
  }

  function inferAgentBackend(text) {
    const raw = String(text || '').trim().toLowerCase();
    if (!raw) return '';
    let token = raw.split(/\s+/)[0] || '';
    if (token.indexOf('/') >= 0) token = token.split('/').pop() || token;
    if (token.endsWith('.exe')) token = token.slice(0, -4);
    const known = ['claude', 'codex', 'cursor', 'grok', 'kimi', 'opencode', 'agy', 'gemini'];
    for (let i = 0; i < known.length; i++) {
      const k = known[i];
      if (token === k || token.indexOf(k + '-') === 0 || token.indexOf(k + '_') === 0) return (k === 'gemini' ? 'agy' : k);
    }
    if (token.indexOf('antigravity') >= 0 || raw.indexOf('antigravity') >= 0) return 'agy';
    return '';
  }

  function isGenericTabLabel(text) {
    const s = String(text || '').trim();
    return /^\d{1,2}$/.test(s); // Herdr auto tab numbers "1".."32"
  }

  function isTerminalBackend(b) {
    const x = String(b || '').toLowerCase();
    return !x || x === 'unknown' || x === 'none' || x === 'null'
      || x === 'shell' || x === 'zsh' || x === 'bash' || x === 'sh' || x === 'fish'
      || x === 'terminal';
  }

  function paneBackend(pane) {
    const b = String((pane && pane.backend) || '').trim().toLowerCase();
    if (b && !isTerminalBackend(b)) {
      return inferAgentBackend(b) || b;
    }
    // Backend identity comes from Herdr's live agent fields. Labels survive
    // after a CLI exits and are display-only, never process evidence.
    return 'terminal';
  }

  function workspaceTabProviderMeta(pane) {
    const backend = paneBackend(pane);
    if (backend === 'codex') {
      return { backend: 'codex', icon: 'codex', label: 'Codex' };
    }
    if (backend === 'grok') {
      return { backend: 'grok', icon: 'grok', label: 'Grok' };
    }
    if (backend === 'cursor') {
      return { backend: 'cursor', icon: 'cursor', label: 'Cursor' };
    }
    if (backend === 'claude') {
      return { backend: 'claude', icon: 'claude', label: 'Claude Code' };
    }
    if (backend === 'opencode') return { backend: 'opencode', icon: 'opencode', label: 'OpenCode' };
    if (backend === 'kimi') {
      return { backend: 'kimi', icon: 'kimi', label: 'Kimi Code' };
    }
    if (backend === 'agy' || backend === 'gemini') {
      return { backend: 'agy', icon: 'gemini', label: 'Gemini' };
    }
    if (backend === 'terminal' || isTerminalBackend(backend)) {
      return { backend: 'terminal', icon: 'terminal', label: 'Terminal' };
    }
    return {
      backend: backend || 'terminal',
      icon: 'terminal',
      label: backend || 'Agent',
    };
  }

  function paneBadge(pane) {
    const b = paneBackend(pane);
    if (b === 'terminal' || isTerminalBackend(b)) return 'term';
    return b || 'term';
  }

  function paneLabel(pane) {
    // Runtime label mirrors Herdr's tab label, including numeric labels used by
    // Terminal. Backend remains process identity and is shown separately.
    const label = String((pane && pane.label) || '').trim();
    if (label && label.toLowerCase() !== 'unknown') return label;
    const backend = paneBackend(pane);
    if (backend === 'terminal' || isTerminalBackend(backend)) return 'terminal';
    if (backend && !isTerminalBackend(backend)) return backend;
    const cmd = String((pane && pane.command) || '').trim();
    if (cmd && !isGenericTabLabel(cmd) && cmd.toLowerCase() !== 'unknown') return cmd;
    const cwd = String((pane && pane.cwd) || '').replace(/\/+$/, '');
    const base = cwd.split('/').filter(Boolean).pop();
    if (base) return base;
    return 'terminal';
  }

  function paneAvatarUrl(pane) {
    const b = paneBackend(pane);
    if (AVATAR_MAP[b]) return AVATAR_MAP[b];
    if (isTerminalBackend(b)) return AVATAR_MAP.terminal;
    return AVATAR_MAP.terminal;
  }

  function normalizePaneActivityState(value) {
    const state = String(value || 'unknown').toLowerCase();
    if (state === 'thinking' || state === 'tools' || state === 'streaming'
      || state === 'cancelling') return 'working';
    if (state === 'unavailable') return 'blocked';
    if (['idle', 'working', 'blocked', 'done'].includes(state)) return state;
    return 'unknown';
  }

  function normalizeIndicatorTimestamp(value) {
    if (value == null || value === '') return 0;
    const text = String(value).trim();
    if (/^-?\d+(?:\.\d+)?$/.test(text)) {
      const number = Number(text);
      if (!Number.isFinite(number) || number <= 0) return 0;
      return number < 1_000_000_000_000 ? number * 1000 : number;
    }
    const parsed = Date.parse(text);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  }

  function indicatorCompletionIsFresh(record, now, ttlMs) {
    const completedAt = normalizeIndicatorTimestamp(record && record.completedAt);
    if (!completedAt) return false;
    const lastInteractionAt = normalizeIndicatorTimestamp(record && record.lastInteractionAt);
    const timestamp = normalizeIndicatorTimestamp(now) || Date.now();
    const ttl = Number.isFinite(Number(ttlMs)) && Number(ttlMs) > 0
      ? Number(ttlMs)
      : INDICATOR_DONE_TTL_MS;
    return Math.max(completedAt, lastInteractionAt) + ttl > timestamp;
  }

  function indicatorActivityState(status, liveAgent, optimistic, record, now) {
    if (!liveAgent) return 'idle';
    const state = normalizePaneActivityState(status);
    if (state === 'blocked') return 'blocked';
    if (optimistic || state === 'working') return 'working';
    // Herdr's settled status has no age information. A blue completion light
    // therefore requires a trustworthy completion edge retained in the
    // per-pane ledger; cold historical idle/done panes stay dark.
    if ((state === 'idle' || state === 'done')
      && indicatorCompletionIsFresh(record, now, INDICATOR_DONE_TTL_MS)) return 'done';
    return 'idle';
  }

  function reconcileIndicatorActivity(status, activity, now) {
    const timestamp = Number.isFinite(Number(now)) ? Number(now) : Date.now();
    const previous = activity || {};
    const next = {
      workingSince: Math.max(0, Number(previous.workingSince) || 0),
      optimisticUntil: Math.max(0, Number(previous.optimisticUntil) || 0),
      lastBusy: !!previous.lastBusy,
    };
    const state = normalizePaneActivityState(status);
    const runtimeBusy = isBusyPaneStatus(state);
    const optimisticAge = next.workingSince
      ? timestamp - next.workingSince
      : Number.POSITIVE_INFINITY;
    if (runtimeBusy) {
      next.lastBusy = true;
      if (!next.workingSince) next.workingSince = timestamp;
      if (next.optimisticUntil < timestamp + 15000) {
        next.optimisticUntil = timestamp + 60000;
      }
    } else if (state === 'idle' || state === 'done') {
      if (next.lastBusy || (next.optimisticUntil && optimisticAge > 12000)) {
        // A completed runtime turn, or a send that never became busy, must
        // converge even while another Agent is selected.
        next.workingSince = 0;
        next.optimisticUntil = 0;
        next.lastBusy = false;
      }
    } else if (next.optimisticUntil && timestamp >= next.optimisticUntil) {
      next.workingSince = 0;
      next.optimisticUntil = 0;
      next.lastBusy = false;
    }
    return {
      activity: next,
      state: state,
      runtimeBusy: runtimeBusy,
      optimistic: timestamp < next.optimisticUntil,
    };
  }

  function beginIndicatorActivity(activity, now, generation) {
    const timestamp = Number.isFinite(Number(now)) ? Number(now) : Date.now();
    return {
      generation: Number.isFinite(Number(generation))
        ? Number(generation)
        : Number((activity && activity.generation) || 0) + 1,
      workingSince: timestamp,
      optimisticUntil: Number.MAX_SAFE_INTEGER,
      lastBusy: false,
      probeStatus: '',
      probeObservedAt: 0,
      probeCursor: '',
      probeSignature: '',
      probeRawStatus: '',
      probeValidUntil: 0,
      probeFailures: 0,
      probeAttempts: 0,
      probeRemaining: 12,
      probeReason: 'optimistic',
      probeStartedAt: timestamp,
      lastProbeAt: 0,
      busyBudgetExtended: false,
      probeCompletedRawStatus: '',
      outputRefreshPending: false,
      lastRawStatus: '',
      monitorActivity: true,
    };
  }

  function hasDefinitiveSettledProbe(activity) {
    const state = normalizePaneActivityState(activity && activity.probeStatus);
    return !!(activity && activity.probeObservedAt)
      && (state === 'idle' || state === 'done');
  }

  function statusWithActivityProbe(rawStatus, activity, now) {
    const raw = normalizePaneActivityState(rawStatus);
    // A fresh pane.get busy state is direct evidence that the CLI is still
    // executing. Transcript completion rows can precede a continuation, so a
    // settled probe must never turn raw working/blocked blue.
    if (raw === 'working' || raw === 'blocked') return raw;
    if (!activity || !activity.probeObservedAt) return raw;
    const timestamp = Number.isFinite(Number(now)) ? Number(now) : Date.now();
    const observedRaw = normalizePaneActivityState(activity.probeRawStatus);
    if (observedRaw !== 'unknown' && observedRaw !== raw) return raw;
    const probe = normalizePaneActivityState(activity.probeStatus);
    const probeValidUntil = Number(activity.probeValidUntil || 0);
    if (!probeValidUntil || timestamp > probeValidUntil) return raw;
    if (probe === 'working' || probe === 'blocked') return probe;
    if ((probe === 'idle' || probe === 'done')
      && (raw === 'unknown' || raw === 'idle' || raw === 'done')) return probe;
    // A fresh inconclusive/error probe is stronger evidence of uncertainty
    // than a pre-dispatch idle snapshot. Keep the optimistic light until a
    // durable boundary or live Herdr state resolves it.
    if (probe === 'unknown' && activity.optimisticUntil) return 'unknown';
    return raw;
  }

  function activityProbeFingerprint(status, _cursor) {
    // Cursor growth does not change a breathing-light surface. Keeping the
    // signature status-only preserves DOM identity while a turn streams.
    return normalizePaneActivityState(status);
  }

  function activityProbeValidityMs(status) {
    const state = normalizePaneActivityState(status);
    if (state === 'working' || state === 'blocked') {
      // Keep the last durable busy observation valid until the slowest
      // completion watch can finish. Otherwise raw done/idle briefly wins
      // between the lease and the next 10-15s activity request.
      return ACTIVITY_PROBE_MAX_BUSY_DELAY_MS + ACTIVITY_PROBE_BUSY_RESPONSE_GRACE_MS;
    }
    return ACTIVITY_PROBE_SETTLED_VALIDITY_MS;
  }

  function boundedActivityProbeDelay(status, failures, attempts) {
    const state = normalizePaneActivityState(status);
    const failureCount = Math.max(0, Number(failures) || 0);
    const attemptCount = Math.max(0, Number(attempts) || 0);
    if (state === 'idle' || state === 'done') return -1;
    if (state === 'unknown') {
      // Unknown is commonly a short backend/session-resolution gap. The first
      // retry stays sub-second and never inherits the age of an unrelated turn.
      const unknownDelays = [700, 1200, 2500, 5000];
      return unknownDelays[Math.min(Math.max(failureCount - 1, 0), unknownDelays.length - 1)];
    }
    const busyDelays = [
      1200,
      2000,
      3500,
      6000,
      10000,
      ACTIVITY_PROBE_MAX_BUSY_DELAY_MS,
    ];
    return busyDelays[Math.min(attemptCount, busyDelays.length - 1)];
  }

  function createCompletionScheduledLoop(options) {
    const config = options || {};
    const schedule = config.setTimeout || setTimeout;
    const cancel = config.clearTimeout || clearTimeout;
    let timer = 0;
    let active = false;
    let running = false;
    let epoch = 0;

    function stop() {
      active = false;
      epoch += 1;
      if (timer) cancel(timer);
      timer = 0;
    }

    function queue(delay, token) {
      if (!active || token !== epoch) return;
      if (timer) cancel(timer);
      timer = schedule(run, Math.max(0, Number(delay) || 0));
    }

    async function run() {
      timer = 0;
      if (!active || running) return;
      const token = epoch;
      running = true;
      let nextDelay = Number(config.idleDelay) || 10000;
      try {
        const result = await config.task();
        if (Number.isFinite(Number(result))) nextDelay = Number(result);
      } catch (_) {
        if (Number.isFinite(Number(config.errorDelay))) nextDelay = Number(config.errorDelay);
      } finally {
        running = false;
        // Schedule after completion, never from the request start. Stopping or
        // restarting while a request is in flight invalidates this token.
        queue(nextDelay, token);
      }
    }

    function start(delay) {
      stop();
      active = true;
      epoch += 1;
      queue(delay, epoch);
    }

    return {
      start: start,
      stop: stop,
      isActive: () => active,
      isRunning: () => running,
    };
  }

  function resolvePaneActivityState(runtimeStatus, transcriptStatus, transcriptMatches, liveAgent) {
    if (!liveAgent) return 'idle';
    const runtime = normalizePaneActivityState(runtimeStatus);
    const transcript = normalizePaneActivityState(transcriptStatus);
    if (runtime !== 'unknown') return runtime;
    if (transcriptMatches && transcript !== 'unknown') return transcript;
    return 'unknown';
  }

  function effectivePaneRuntimeStatus(
    cachedRuntimeStatus,
    cachedRuntimeObservationSeq,
    liveTranscriptRuntimeStatus,
    liveTranscriptObservationSeq,
    transcriptMatches
  ) {
    const cached = normalizePaneActivityState(cachedRuntimeStatus);
    const live = normalizePaneActivityState(liveTranscriptRuntimeStatus);
    // Inventory RuntimePane.updated_at is mapper time, not a state-transition
    // clock (and raw revisions are currently zero). Compare local observation
    // sequence numbers assigned at request/event acceptance instead; unrelated
    // timestamps can otherwise resurrect stale inventory.
    if (transcriptMatches && live !== 'unknown'
      && Number(liveTranscriptObservationSeq || 0) >= Number(cachedRuntimeObservationSeq || 0)) {
      return live;
    }
    return cached;
  }

  function acceptsRuntimeObservation(currentSequence, candidateSequence) {
    return Number(candidateSequence || 0) >= Number(currentSequence || 0);
  }

  function isCurrentTranscriptResponse(responsePaneId, responseSeq, currentPaneId, currentSeq) {
    return !!responsePaneId
      && String(responsePaneId) === String(currentPaneId || '')
      && Number(responseSeq) === Number(currentSeq);
  }

  function snapshotCanClearTarget(snapshotTargetId, currentTargetId) {
    return !!currentTargetId
      && String(snapshotTargetId || '') === String(currentTargetId);
  }

  function sseCoversPane(primarySession, targetSession, sseHealthy) {
    // The server fan-outs one EventPump per running named session onto this
    // single SSE stream. Once connected, secondary sessions are covered too.
    if (sseHealthy === true) return true;
    const primary = String(primarySession || '').trim();
    const target = String(targetSession || '').trim();
    return !primary || !target || primary === target;
  }

  function hasUncoveredHerdrSessions(primarySession, sessions) {
    const primary = String(primarySession || '').trim();
    return (Array.isArray(sessions) ? sessions : []).some(session => {
      const name = String((session && session.name) || '').trim();
      return !!name && name !== primary && session.running !== false && session.available !== false;
    });
  }

  function acceptRuntimeEventRevision(revisions, runtimeSession, revision) {
    const session = String(runtimeSession || '').trim();
    const next = Number(revision);
    if (!session || !Number.isFinite(next) || next <= 0) return true;
    const last = Number(revisions && revisions.get(session) || 0);
    if (next <= last) return false;
    revisions.set(session, next);
    return true;
  }

  function runtimeEventAgentStatus(data) {
    const payload = data && typeof data.payload === 'object' ? data.payload : {};
    const pane = payload && typeof payload.pane === 'object' ? payload.pane : {};
    return normalizePaneActivityState(
      payload.agent_status || payload.status || pane.agent_status || pane.status
    );
  }

  function isAgentCompletionTransition(beforeStatus, afterStatus) {
    const before = normalizePaneActivityState(beforeStatus);
    const after = normalizePaneActivityState(afterStatus);
    return (before === 'working' || before === 'blocked')
      && (after === 'idle' || after === 'done');
  }

  function runtimeEventResetsRevision(type) {
    return type === 'runtime.connected'
      || type === 'runtime.disconnected'
      || type === 'runtime.snapshot_invalidated';
  }

  function resetRuntimeEventRevisions(revisions, runtimeSession) {
    const session = String(runtimeSession || '').trim();
    if (!revisions || !session) return false;
    if (session === 'all') revisions.clear();
    else revisions.delete(session);
    return true;
  }

  function claudePollDelay(sseHealthy, busy, sseCovered) {
    if (sseHealthy && sseCovered !== false) return busy ? 15000 : 30000;
    return busy ? 1200 : 2000;
  }

  function workspaceAgentCreateOptions(workspace) {
    return {
      cwd: String((workspace && workspace.cwd) || '').trim(),
      name: String((workspace && (workspace.name || workspace.label)) || '').trim(),
    };
  }

  function paneState(pane) {
    const backend = paneBackend(pane);
    const paneId = String((pane && pane.id) || '');
    const selectedId = String((claudeTarget && claudeTarget.id) || '');
    const transcriptMatches = !!paneId
      && paneId === selectedId
      && paneId === String(transcriptPaneId || '');
    const resolved = resolvePaneActivityState(
      effectivePaneRuntimeStatus(
        pane && pane.status,
        Number((paneRuntimeObservationByPane.get(paneId) || {}).seq || 0),
        transcriptRuntimeStatus,
        transcriptRuntimeObservationSeq,
        transcriptMatches
      ),
      transcriptAgentState,
      transcriptMatches,
      backend !== 'terminal' && !isTerminalBackend(backend)
    );
    return choiceAwarePaneStatus(
      resolved,
      paneId,
      paneId,
      cliChoiceActiveByPane.has(paneId),
    );
  }

  function paneIndicatorState(pane) {
    const backend = paneBackend(pane);
    const liveAgent = backend !== 'terminal' && !isTerminalBackend(backend);
    const paneId = String((pane && pane.id) || '');
    const rawStatus = paneState(pane);
    const now = Date.now();
    let status = rawStatus;
    // Rendering is intentionally side-effect free. Probe ownership is synced
    // after inventory/selection changes, so drawing a large directory cannot
    // start one permanent timer per Agent.
    const activity = liveAgent ? activityStateForPane(paneId, false) : null;
    let optimistic = false;
    if (activity) {
      status = statusWithActivityProbe(rawStatus, activity, now);
      const reconciled = reconcileIndicatorActivity(status, activity, now);
      optimistic = reconciled.optimistic;
    }
    const record = liveAgent ? indicatorLedgerRecord(paneId, false) : null;
    return indicatorActivityState(status, liveAgent, optimistic, record, now);
  }

  function stateLabel(st) {
    if (st === 'working') return '工作中';
    if (st === 'done') return '已完成';
    if (st === 'idle') return '等待中';
    if (st === 'blocked') return '已阻塞';
    return '未知';
  }

  // ── Herdr card directory model (pure, no DOM/API reads) ──────────────
  function normalizeWorkspaceCwd(path) {
    const value = String(path == null ? '' : path).trim();
    if (!value) return '(unknown)';
    if (value === '/') return value;
    return value.replace(/\/+$/, '') || '/';
  }

  function directoryPaneState(pane) {
    const value = String(
      (pane && (pane.directory_state || pane.ui_state || pane.status)) || 'idle'
    ).trim().toLowerCase();
    if (value === 'working'
      || value === 'thinking' || value === 'tools' || value === 'streaming') return 'working';
    if (value === 'blocked') return 'blocked';
    if (value === 'done') return 'done';
    return 'idle';
  }

  function directoryStateRank(value) {
    if (value === 'working') return 0;
    if (value === 'done') return 1;
    return 2;
  }

  function directoryActivityTime(value) {
    const candidates = value ? [
      value.last_session_mtime,
      value.session_mtime,
      value.mtime,
    ] : [];
    for (let i = 0; i < candidates.length; i++) {
      const raw = candidates[i];
      if (raw == null || raw === '') continue;
      const number = Number(raw);
      if (Number.isFinite(number) && number > 0) return number;
      const parsed = Date.parse(String(raw));
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
    return 0;
  }

  function directoryDoneTime(value) {
    const raw = value && value.done_at;
    if (raw != null && raw !== '') {
      const number = Number(raw);
      if (Number.isFinite(number) && number > 0) return number;
      const parsed = Date.parse(String(raw));
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
    return directoryActivityTime(value);
  }

  function directoryWindowIndex(pane) {
    const candidates = pane ? [
      pane.window_index,
      pane.window_number,
      pane.tab_index,
      pane.tab_number,
      pane.tab_id,
      pane.native_pane_id,
      pane.id,
    ] : [];
    for (let i = 0; i < candidates.length; i++) {
      const raw = candidates[i];
      if (raw == null || raw === '') continue;
      if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
      const matches = String(raw).match(/\d+/g);
      if (matches && matches.length) {
        const parsed = Number(matches[matches.length - 1]);
        if (Number.isFinite(parsed)) return parsed;
      }
    }
    return Number.MAX_SAFE_INTEGER;
  }

  function directoryNaturalCompare(a, b) {
    return String(a == null ? '' : a).localeCompare(
      String(b == null ? '' : b),
      undefined,
      { numeric: true, sensitivity: 'base' }
    );
  }

  function directoryWorkspaceIdentity(value) {
    const session = String((value && (value.runtime_session || value.session_name)) || '').trim();
    const workspaceId = String((value && (value.workspace_id || value.id)) || '').trim();
    const cwd = normalizeWorkspaceCwd(value && value.cwd);
    return {
      session: session,
      workspaceId: workspaceId,
      cwd: cwd,
      key: session + '::' + (workspaceId || cwd),
    };
  }

  function directoryWorkspaceName(value, cwd, workspaceId) {
    const explicit = String(
      (value && (value.workspace_label || value.label || value.name)) || ''
    ).trim();
    if (explicit) return explicit;
    if (cwd && cwd !== '(unknown)' && cwd !== '/') {
      const base = cwd.split('/').filter(Boolean).pop();
      if (base) return base;
    }
    return workspaceId || 'Workspace';
  }

  function directoryWorkspaceOrder(value, fallback, allowGenericOrder) {
    const raw = value && (
      value.workspace_order
      ?? value.workspace_number
      ?? (allowGenericOrder ? (value.order ?? value.number) : undefined)
    );
    const number = Number(raw);
    return Number.isFinite(number) ? number : Number(fallback || 0);
  }

  function directoryBranch(value) {
    const branch = String((value && (value.git_branch || value.branch)) || '').trim();
    return branch || null;
  }

  function directoryWorktreeMetadata(value) {
    const source = value || {};
    return {
      repoKey: String(source.repo_key || source.repoKey || '').trim(),
      repoName: String(source.repo_name || source.repoName || '').trim(),
      repoRoot: normalizeWorkspaceCwd(source.repo_root || source.repoRoot),
      isLinkedWorktree: source.is_linked_worktree === true || source.isLinkedWorktree === true,
    };
  }

  function directoryClickDisposition(detail, coarsePointer) {
    // Primary click always activates. Menus open only via right-click,
    // keyboard ContextMenu, touch long-press, or the explicit Menu button.
    // Desktop double-click used to open the action menu and caused frequent
    // mis-taps on Workspace cards and Agent tabs.
    void coarsePointer;
    return Number(detail) > 1 ? 'cancel' : 'activate';
  }

  function nextPaneAfterClose(closedPane, panes) {
    const closedId = String((closedPane && closedPane.id) || '');
    if (!closedId) return null;
    const session = String(
      (closedPane && (closedPane.runtime_session || paneSession(closedPane))) || ''
    );
    const workspaceId = String((closedPane && closedPane.workspace_id) || '');
    const groupPanes = (Array.isArray(panes) ? panes : []).filter((pane) => {
      if (!pane || !String(pane.id || '')) return false;
      if (session && paneSession(pane) !== session) return false;
      if (workspaceId && String(pane.workspace_id || '') !== workspaceId) return false;
      return true;
    });
    if (!groupPanes.length) return null;
    const tabs = computeWorkspaceTabs(groupPanes, closedId);
    const closedIndex = tabs.findIndex(
      (tab) => String((tab.pane && tab.pane.id) || '') === closedId
    );
    const remaining = tabs.filter(
      (tab) => String((tab.pane && tab.pane.id) || '') !== closedId
    );
    if (!remaining.length) return null;
    if (closedIndex < 0) return remaining[0].pane;
    const right = remaining.find((tab) => {
      const index = tabs.findIndex(
        (candidate) => String((candidate.pane && candidate.pane.id) || '')
          === String((tab.pane && tab.pane.id) || '')
      );
      return index > closedIndex;
    });
    if (right) return right.pane;
    return remaining[remaining.length - 1].pane;
  }

  function worktreeDialogItems(payload, query) {
    const needle = String(query || '').trim().toLowerCase();
    return (Array.isArray(payload && payload.worktrees) ? payload.worktrees : [])
      .filter(item => item && typeof item === 'object')
      .filter(item => {
        if (!needle) return true;
        return [item.branch, item.path, item.label]
          .some(value => String(value || '').toLowerCase().includes(needle));
      });
  }

  function worktreeCreateDefaults(workspace, payload, now) {
    const source = (payload && payload.source) || {};
    const worktrees = Array.isArray(payload && payload.worktrees) ? payload.worktrees : [];
    const repoRoot = String(source.repo_root || '').replace(/\/+$/, '');
    const repoName = String(source.repo_name || repoRoot.split('/').filter(Boolean).pop() || 'repo')
      .replace(/[^A-Za-z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'repo';
    const sourcePath = String(source.source_checkout_path || '');
    const sourceCheckout = worktrees.find(item => String((item && item.path) || '') === sourcePath) || {};
    const base = String((workspace && workspace.branch) || sourceCheckout.branch || 'HEAD');
    const date = now && typeof now.getTime === 'function' && Number.isFinite(now.getTime())
      ? now
      : new Date();
    const stamp = [
      String(date.getFullYear()),
      String(date.getMonth() + 1).padStart(2, '0'),
      String(date.getDate()).padStart(2, '0'),
    ].join('') + '-' + [
      String(date.getHours()).padStart(2, '0'),
      String(date.getMinutes()).padStart(2, '0'),
    ].join('');
    const reposMatch = repoRoot.match(/^(.*)\/repos\/[^/]+$/);
    const baseRoot = reposMatch ? reposMatch[1] : '';
    let suffix = 1;
    let label = 'worktree-' + stamp;
    let branch = 'worktree/' + stamp;
    let path = (baseRoot || '~/workspace') + '/worktrees/' + repoName + '-' + label;
    const paths = new Set(worktrees.map(item => String((item && item.path) || '')));
    const branches = new Set(worktrees.map(item => String((item && item.branch) || '')));
    while (paths.has(path) || branches.has(branch)) {
      suffix += 1;
      label = 'worktree-' + stamp + '-' + suffix;
      branch = 'worktree/' + stamp + '-' + suffix;
      path = (baseRoot || '~/workspace') + '/worktrees/' + repoName + '-' + label;
    }
    return { branch: branch, base: base, path: path, label: label };
  }

  // Herdr 0.9 reports a pane whose session restore failed. Show it as a
  // bounded, display-only warning; it never changes lifecycle state.
  function directoryRestoreError(value, limit) {
    const clean = String((value && value.restore_error) || '')
      .replace(/[\u0000-\u001f\u007f]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!clean) return '';
    const chars = Array.from(clean);
    const max = Math.max(12, Number(limit) || 120);
    return chars.length > max ? chars.slice(0, max - 1).join('') + '…' : clean;
  }

  function directoryTerminalTitle(value, limit) {
    const raw = String((value && (
      value.terminal_title_stripped || value.terminal_title
    )) || '');
    const clean = raw
      .replace(/[\u0000-\u001f\u007f]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!clean || clean === paneLabel(value)) return '';
    const chars = Array.from(clean);
    const max = Math.max(12, Number(limit) || 120);
    return chars.length > max ? chars.slice(0, max - 1).join('') + '…' : clean;
  }

  function computeWorkspaces(panes, workspaceHints) {
    const records = new Map();

    function ensureRecord(value, workspaceHint) {
      const identity = directoryWorkspaceIdentity(value || {});
      const worktree = directoryWorktreeMetadata(value);
      let record = records.get(identity.key);
      if (!record) {
        record = {
          key: identity.key,
          id: identity.workspaceId || identity.cwd,
          workspaceId: identity.workspaceId,
          runtimeSession: identity.session,
          cwd: identity.cwd,
          name: directoryWorkspaceName(value, identity.cwd, identity.workspaceId),
          branch: directoryBranch(value),
          repoKey: worktree.repoKey,
          repoName: worktree.repoName,
          repoRoot: worktree.repoRoot,
          isLinkedWorktree: worktree.isLinkedWorktree,
          parentKey: '',
          hasWorktreeChildren: false,
          worktreeChildCount: 0,
          depth: 0,
          order: directoryWorkspaceOrder(value, records.size, workspaceHint),
          sequence: records.size,
          panes: [],
          state: 'idle',
          latestMtime: directoryActivityTime(value),
        };
        records.set(identity.key, record);
      } else {
        if ((!record.cwd || record.cwd === '(unknown)') && identity.cwd !== '(unknown)') {
          record.cwd = identity.cwd;
        }
        if (!record.branch) record.branch = directoryBranch(value);
        if (!record.repoKey) record.repoKey = worktree.repoKey;
        if (!record.repoName) record.repoName = worktree.repoName;
        if (!record.repoRoot || record.repoRoot === '(unknown)') record.repoRoot = worktree.repoRoot;
        if (worktree.isLinkedWorktree) record.isLinkedWorktree = true;
        record.order = Math.min(
          record.order,
          directoryWorkspaceOrder(value, record.order, workspaceHint)
        );
        record.latestMtime = Math.max(record.latestMtime, directoryActivityTime(value));
      }
      return record;
    }

    (workspaceHints || []).forEach((workspace) => ensureRecord(workspace, true));
    (panes || []).forEach((pane) => {
      const record = ensureRecord(pane || {}, false);
      record.panes.push(pane);
      record.latestMtime = Math.max(record.latestMtime, directoryActivityTime(pane));
      if (!record.branch) record.branch = directoryBranch(pane);
    });

    const out = [...records.values()];
    out.forEach((workspace) => {
      workspace.panes.sort((a, b) => {
        const windowDiff = directoryWindowIndex(a) - directoryWindowIndex(b);
        if (windowDiff) return windowDiff;
        return directoryNaturalCompare(
          (a && (a.label || a.command || a.id)) || '',
          (b && (b.label || b.command || b.id)) || ''
        );
      });
      workspace.state = workspace.panes.some(p => directoryPaneState(p) === 'working')
        ? 'working'
        : (workspace.panes.some(p => directoryPaneState(p) === 'blocked')
          ? 'blocked'
          : (workspace.panes.some(p => directoryPaneState(p) === 'done') ? 'done' : 'idle'));
    });
    out.sort((a, b) => (a.order - b.order) || (a.sequence - b.sequence));

    const parentByRepo = new Map();
    out.forEach(workspace => {
      if (!workspace.repoKey || workspace.isLinkedWorktree) return;
      const repoIdentity = workspace.runtimeSession + '\x1f' + workspace.repoKey;
      if (!parentByRepo.has(repoIdentity)) parentByRepo.set(repoIdentity, workspace);
    });
    const childrenByParent = new Map();
    out.forEach(workspace => {
      if (!workspace.repoKey || !workspace.isLinkedWorktree) return;
      const repoIdentity = workspace.runtimeSession + '\x1f' + workspace.repoKey;
      const parent = parentByRepo.get(repoIdentity);
      if (!parent || parent.key === workspace.key) return;
      workspace.parentKey = parent.key;
      workspace.depth = 1;
      const children = childrenByParent.get(parent.key) || [];
      children.push(workspace);
      childrenByParent.set(parent.key, children);
    });
    childrenByParent.forEach((children, parentKey) => {
      const parent = out.find(workspace => workspace.key === parentKey);
      if (!parent) return;
      parent.hasWorktreeChildren = true;
      parent.worktreeChildCount = children.length;
    });
    const ordered = [];
    out.forEach(workspace => {
      if (workspace.parentKey) return;
      ordered.push(workspace);
      (childrenByParent.get(workspace.key) || []).forEach(child => ordered.push(child));
    });
    return ordered;
  }

  function truncateWorkspaceTabName(value) {
    const chars = Array.from(String(value || 'Agent'));
    return chars.length > 12 ? chars.slice(0, 12).join('') : chars.join('');
  }

  function computeWorkspaceTabs(panes, selectedId) {
    const candidates = (panes || []).slice().sort((a, b) => {
      const windowDiff = directoryWindowIndex(a) - directoryWindowIndex(b);
      if (windowDiff) return windowDiff;
      return directoryNaturalCompare(
        (a && (a.label || a.command || a.id)) || '',
        (b && (b.label || b.command || b.id)) || ''
      );
    });
    return candidates.map((pane) => {
      const windowIndex = directoryWindowIndex(pane);
      const backend = paneBackend(pane);
      const terminal = backend === 'terminal' || isTerminalBackend(backend);
      return {
        pane: pane,
        name: paneLabel(pane),
        state: directoryPaneState(pane),
        active: String((pane && pane.id) || '') === String(selectedId || ''),
        terminal: terminal,
        windowIndex: windowIndex,
      };
    });
  }

  function clampDirectorySidebarWidth(value, panelWidth) {
    const requested = Number(value);
    const available = Number(panelWidth);
    const minimum = 240;
    const maximum = Number.isFinite(available) && available > 0
      ? Math.max(minimum, Math.min(520, available - 480))
      : 520;
    const width = Number.isFinite(requested) ? requested : 300;
    return Math.round(Math.max(minimum, Math.min(maximum, width)));
  }

  function clampDirectorySpacesRatio(value) {
    if (value == null || value === '') return null;
    const ratio = Number(value);
    if (!Number.isFinite(ratio)) return null;
    return Math.max(0.18, Math.min(0.78, ratio));
  }

  function clampComposerResizeHeight(value, minimum, maximum) {
    const min = Math.max(0, Number(minimum) || 0);
    const requestedMax = Number(maximum);
    const max = Number.isFinite(requestedMax) ? Math.max(min, requestedMax) : min;
    const requested = Number(value);
    const height = Number.isFinite(requested) ? requested : min;
    return Math.round(Math.max(min, Math.min(max, height)));
  }

  function composerDragResizeHeight(startHeight, startY, currentY, minimum, maximum, pageScale) {
    const scaleValue = Number(pageScale);
    const scale = Number.isFinite(scaleValue) && scaleValue > 0 ? scaleValue : 1;
    const requested = Number(startHeight) + (Number(startY) - Number(currentY)) / scale;
    return clampComposerResizeHeight(requested, minimum, maximum);
  }

  function composerKeyboardResizeHeight(currentHeight, key, minimum, maximum, step) {
    const amount = Math.max(1, Number(step) || 16);
    let requested = null;
    if (key === 'ArrowUp') requested = Number(currentHeight) + amount;
    else if (key === 'ArrowDown') requested = Number(currentHeight) - amount;
    else if (key === 'Home') requested = Number(minimum);
    else if (key === 'End') requested = Number(maximum);
    if (requested == null) return null;
    return clampComposerResizeHeight(requested, minimum, maximum);
  }

  function allowsComposerManualResize(responsiveClasses) {
    const blocked = new Set(['mobile', 'phone-narrow', 'phone-wide', 'fold-open']);
    return !(responsiveClasses || []).some(name => blocked.has(String(name || '')));
  }

  function workspaceCwdToFileApiRel(cwd, root) {
    const base = String(root || '').replace(/\/+$/g, '');
    const value = String(cwd || '').replace(/\/+$/g, '');
    if (!base || !value || !value.startsWith('/')) return null;
    if (value === base) return '';
    if (!value.startsWith(base + '/')) return null;
    return value.slice(base.length + 1);
  }

  function parseFileMentionToken(value, selectionStart, selectionEnd) {
    const text = String(value || '');
    const start = Number.isInteger(selectionStart) ? selectionStart : text.length;
    const end = Number.isInteger(selectionEnd) ? selectionEnd : start;
    if (start !== end || start < 0 || start > text.length) return null;
    let tokenStart = start;
    while (tokenStart > 0 && !/\s/.test(text[tokenStart - 1])) tokenStart--;
    if (text[tokenStart] !== '@') return null;
    let tokenEnd = start;
    while (tokenEnd < text.length && !/\s/.test(text[tokenEnd])) tokenEnd++;
    const fullText = text.slice(tokenStart, tokenEnd);
    const typedText = text.slice(tokenStart, start);
    const fullPath = fullText.slice(1);
    const typedPath = typedText.slice(1);
    const invalidPath = path => {
      if (path.startsWith('/') || path.startsWith('\\') || path.includes('\0')) return true;
      const parts = path.split('/');
      if (parts.length > 2) return true;
      return parts.some(part => part === '.' || part === '..');
    };
    if (invalidPath(fullPath) || invalidPath(typedPath)) return null;
    const parts = typedPath.split('/');
    const depth = parts.length - 1;
    return {
      start: tokenStart,
      end: tokenEnd,
      text: typedText,
      fullText: fullText,
      depth: depth,
      directory: depth ? parts[0] : '',
      query: parts[parts.length - 1] || '',
    };
  }

  function filterFileMentionItems(items, query, depth) {
    const needle = String(query || '').toLocaleLowerCase();
    return (Array.isArray(items) ? items : []).filter(item => {
      const name = String((item && item.name) || '');
      const type = String((item && item.type) || '');
      if (!name || name === '.' || name === '..' || /[\/\0\r\n]/.test(name)) return false;
      if (type !== 'file' && type !== 'dir') return false;
      if (Number(depth) >= 1 && type === 'dir') return false;
      return !needle || name.toLocaleLowerCase().includes(needle);
    }).map(item => ({
      ...item,
      mentionName: String(item.name) + (item.type === 'dir' ? '/' : ''),
    }));
  }

  function replaceCompletionRange(value, range, replacement) {
    const text = String(value || '');
    const start = Math.max(0, Math.min(text.length, Number(range && range.start) || 0));
    const rawEnd = Number(range && range.end);
    const end = Math.max(start, Math.min(text.length, Number.isFinite(rawEnd) ? rawEnd : start));
    const insert = String(replacement || '');
    return {
      value: text.slice(0, start) + insert + text.slice(end),
      cursor: start + insert.length,
    };
  }

  function appendPromptHistory(items, prompt, limit) {
    const text = String(prompt || '');
    if (!text.trim()) return (Array.isArray(items) ? items : []).slice();
    const max = Math.max(1, Number(limit) || 20);
    return (Array.isArray(items) ? items : []).concat(text).slice(-max);
  }

  function stepPromptHistory(items, index, direction, currentValue) {
    const list = Array.isArray(items) ? items : [];
    const value = String(currentValue || '');
    const cursor = Number.isInteger(index) ? index : list.length;
    if (!list.length || (direction !== 'up' && direction !== 'down')) {
      return { handled: false, index: cursor, value: value };
    }
    if (direction === 'up') {
      if (cursor === list.length) {
        if (value !== '') return { handled: false, index: cursor, value: value };
        return { handled: true, index: list.length - 1, value: list[list.length - 1] };
      }
      if (cursor < 0 || cursor >= list.length || value !== list[cursor] || value.includes('\n')) {
        return { handled: false, index: cursor, value: value };
      }
      const next = Math.max(0, cursor - 1);
      return { handled: true, index: next, value: list[next] };
    }
    if (cursor < 0 || cursor >= list.length || value !== list[cursor] || value.includes('\n')) {
      return { handled: false, index: cursor, value: value };
    }
    const next = cursor + 1;
    return { handled: true, index: next, value: next < list.length ? list[next] : '' };
  }

  function persistedDraftAttachment(item) {
    const source = item && typeof item === 'object' ? item : {};
    const out = {};
    ['id', 'name', 'path', 'abs_path', 'rel_path', 'mime'].forEach((key) => {
      const value = String(source[key] || '').trim();
      if (value) out[key] = value;
    });
    return out;
  }

  function runtimeDraftAttachment(item) {
    const safe = persistedDraftAttachment(item);
    const preview = String((item && item.previewUrl) || '').trim();
    if (preview) safe.previewUrl = preview;
    else if (safe.rel_path && !safe.rel_path.startsWith('/')) {
      safe.previewUrl = FILE_API + '/download?path=' + encodeURIComponent(safe.rel_path);
    }
    return safe;
  }

  function normalizePersistedPaneDraft(raw) {
    const source = raw && typeof raw === 'object' ? raw : {};
    const text = String(source.text || '');
    const clampSelection = (value, fallback) => {
      const number = Number(value);
      if (!Number.isFinite(number)) return fallback;
      return Math.max(0, Math.min(text.length, Math.floor(number)));
    };
    const queue = Array.isArray(source.queueDrafts) && source.queueDrafts.length
      ? source.queueDrafts
      : [{ text: '', images: [] }];
    return {
      text: text,
      attachments: (Array.isArray(source.attachments) ? source.attachments : [])
        .map(persistedDraftAttachment),
      queueDrafts: queue.map(normalizePersistedPaneDraftQueue),
      selectionStart: clampSelection(source.selectionStart, text.length),
      selectionEnd: clampSelection(source.selectionEnd, text.length),
      revision: Math.max(0, Math.floor(Number(source.revision) || 0)),
      updatedAt: Math.max(0, Math.floor(Number(source.updatedAt) || 0)),
    };
  }

  function normalizeRuntimePaneDraft(raw) {
    const persisted = normalizePersistedPaneDraft(raw);
    const source = raw && typeof raw === 'object' ? raw : {};
    const sourceQueue = Array.isArray(source.queueDrafts) && source.queueDrafts.length
      ? source.queueDrafts
      : persisted.queueDrafts;
    return {
      ...persisted,
      attachments: (Array.isArray(source.attachments) ? source.attachments : [])
        .map(runtimeDraftAttachment),
      queueDrafts: persisted.queueDrafts.map((draft, index) => {
        const matching = sourceQueue.find((candidate) => String((candidate && candidate.id) || '') === draft.id);
        const runtimeSource = matching || sourceQueue[index] || draft;
        return {
          id: draft.id,
          text: draft.text,
          images: (Array.isArray(runtimeSource && runtimeSource.images) ? runtimeSource.images : draft.images)
            .map(runtimeDraftAttachment),
        };
      }),
    };
  }

  function emptyPaneDraft() {
    return normalizeRuntimePaneDraft({
      text: '',
      attachments: [],
      queueDrafts: [createQueueDraft()],
      selectionStart: 0,
      selectionEnd: 0,
      revision: 0,
      updatedAt: 0,
    });
  }

  function paneDraftContentSignature(raw) {
    const draft = normalizePersistedPaneDraft(raw);
    return JSON.stringify({
      text: draft.text,
      attachments: draft.attachments,
      queueDrafts: draft.queueDrafts,
    });
  }

  function paneComposerContentSignature(raw) {
    const source = raw && typeof raw === 'object' ? raw : {};
    return JSON.stringify({
      text: String(source.text || ''),
      attachments: (Array.isArray(source.attachments) ? source.attachments : [])
        .map(persistedDraftAttachment),
    });
  }

  function ensurePaneDraftsLoaded() {
    if (paneDraftsLoaded) return;
    paneDraftsLoaded = true;
    let stored = {};
    try {
      const raw = sessionStorage.getItem(HERDR_PANE_DRAFTS_KEY);
      stored = raw ? JSON.parse(raw) : {};
    } catch (_) {
      stored = {};
    }
    Object.entries(stored && typeof stored === 'object' ? stored : {}).forEach(([paneId, draft]) => {
      if (!paneId) return;
      paneDrafts.set(String(paneId), normalizeRuntimePaneDraft(draft));
    });
  }

  function selectRecentPaneDraftEntries(entries, limit) {
    return Array.from(entries || [])
      .sort((a, b) => Number((b[1] && b[1].updatedAt) || 0) - Number((a[1] && a[1].updatedAt) || 0))
      .slice(0, Math.max(1, Number(limit) || 48));
  }

  function persistedPaneDraftPayload(entries, limit) {
    const stored = {};
    selectRecentPaneDraftEntries(entries, limit).forEach(([paneId, draft]) => {
      stored[paneId] = normalizePersistedPaneDraft(draft);
    });
    return stored;
  }

  function persistPaneDrafts() {
    ensurePaneDraftsLoaded();
    const stored = persistedPaneDraftPayload(paneDrafts.entries(), 48);
    try {
      sessionStorage.setItem(HERDR_PANE_DRAFTS_KEY, JSON.stringify(stored));
      return true;
    } catch (_) {
      return false;
    }
  }

  function ensurePaneDraftPersistController() {
    if (!paneDraftPersistController) {
      paneDraftPersistController = createDebouncedFlush({
        delay: PANE_DRAFT_PERSIST_DEBOUNCE_MS,
        flush: persistPaneDrafts,
      });
    }
    return paneDraftPersistController;
  }

  function schedulePaneDraftPersist() {
    ensurePaneDraftPersistController().schedule();
  }

  function flushPaneDrafts() {
    if (!paneDraftPersistController) return false;
    return paneDraftPersistController.flush();
  }

  function savePaneDraftState(paneId, raw) {
    const id = String(paneId || '');
    if (!id) return null;
    ensurePaneDraftsLoaded();
    const previous = paneDrafts.get(id) || emptyPaneDraft();
    const next = normalizeRuntimePaneDraft(raw);
    const changed = paneDraftContentSignature(previous) !== paneDraftContentSignature(next)
      || previous.selectionStart !== next.selectionStart
      || previous.selectionEnd !== next.selectionEnd;
    next.revision = changed ? previous.revision + 1 : previous.revision;
    next.updatedAt = changed ? Date.now() : previous.updatedAt;
    paneDrafts.set(id, next);
    if (changed) schedulePaneDraftPersist();
    return next;
  }

  function patchPaneQueueDraftText(raw, draftId, text, now) {
    const source = raw && typeof raw === 'object' ? raw : {};
    const queue = Array.isArray(source.queueDrafts) ? source.queueDrafts : [];
    const id = String(draftId || '');
    const index = queue.findIndex(item => String((item && item.id) || '') === id);
    if (!id || index < 0) return { found: false, changed: false, draft: source };
    const value = String(text || '');
    const current = queue[index] && typeof queue[index] === 'object' ? queue[index] : { id: id };
    if (String(current.text || '') === value) {
      return { found: true, changed: false, draft: source };
    }
    const nextQueue = queue.slice();
    nextQueue[index] = { ...current, id: id, text: value };
    return {
      found: true,
      changed: true,
      draft: {
        ...source,
        queueDrafts: nextQueue,
        revision: Math.max(0, Number(source.revision) || 0) + 1,
        updatedAt: Math.max(0, Number(now) || Date.now()),
      },
    };
  }

  function updatePaneQueueDraftText(paneId, draftId, text) {
    const id = String(paneId || '');
    if (!id) return null;
    ensurePaneDraftsLoaded();
    const previous = paneDrafts.get(id) || emptyPaneDraft();
    const patched = patchPaneQueueDraftText(previous, draftId, text, Date.now());
    if (!patched.found) return null;
    if (patched.changed) {
      paneDrafts.set(id, patched.draft);
      schedulePaneDraftPersist();
    }
    composerPaneId = id;
    return patched.draft;
  }

  function touchCurrentPaneQueueDraftText(draftId, text) {
    const id = String((claudeTarget && claudeTarget.id) || composerPaneId || '');
    if (!id || (composerPaneId && composerPaneId !== id)) return null;
    return updatePaneQueueDraftText(id, draftId, text);
  }

  function capturePaneDraft(paneId, options) {
    const id = String(paneId || '');
    if (!id) return null;
    const opts = options || {};
    ensurePaneDraftsLoaded();
    const input = herdrClaudeEls.input;
    const previous = paneDrafts.get(id) || emptyPaneDraft();
    if (opts.inputOnly) {
      const text = input ? String(input.value || '') : previous.text;
      const selectionStart = input && typeof input.selectionStart === 'number'
        ? input.selectionStart
        : previous.selectionStart;
      const selectionEnd = input && typeof input.selectionEnd === 'number'
        ? input.selectionEnd
        : previous.selectionEnd;
      const changed = text !== previous.text
        || selectionStart !== previous.selectionStart
        || selectionEnd !== previous.selectionEnd;
      const nextInputDraft = {
        ...previous,
        text: text,
        selectionStart: selectionStart,
        selectionEnd: selectionEnd,
        revision: changed ? previous.revision + 1 : previous.revision,
        updatedAt: changed ? Date.now() : previous.updatedAt,
      };
      paneDrafts.set(id, nextInputDraft);
      composerPaneId = id;
      if (changed) schedulePaneDraftPersist();
      return nextInputDraft;
    }
    const next = {
      ...previous,
      text: input ? String(input.value || '') : previous.text,
      attachments: (attachmentItems || []).map(runtimeDraftAttachment),
      queueDrafts: (queueDrafts || []).map((draft) => {
        const normalized = normalizeQueueDraft(draft);
        return {
          id: normalized.id,
          text: normalized.text,
          images: normalized.images.map(runtimeDraftAttachment),
        };
      }),
      selectionStart: input && typeof input.selectionStart === 'number'
        ? input.selectionStart
        : previous.selectionStart,
      selectionEnd: input && typeof input.selectionEnd === 'number'
        ? input.selectionEnd
        : previous.selectionEnd,
    };
    composerPaneId = id;
    return savePaneDraftState(id, next);
  }

  function restorePaneDraft(paneId) {
    const id = String(paneId || '');
    if (!id) return null;
    ensurePaneDraftsLoaded();
    const state = normalizeRuntimePaneDraft(paneDrafts.get(id) || emptyPaneDraft());
    paneDrafts.set(id, state);
    composerPaneId = id;
    attachmentItems = state.attachments.map(runtimeDraftAttachment);
    queueDrafts = state.queueDrafts.map((draft) => ({
      id: draft.id,
      text: draft.text,
      images: draft.images.map(runtimeDraftAttachment),
    }));
    if (herdrClaudeEls.input) {
      herdrClaudeEls.input.value = state.text;
      herdrClaudeEls.input.style.height = '';
      try {
        herdrClaudeEls.input.setSelectionRange(state.selectionStart, state.selectionEnd);
      } catch (_) {}
    }
    queueRequestSeq += 1;
    queueData = null;
    queueEvents = [];
    renderAttachments();
    renderQueueDrafts();
    renderQueue();
    return state;
  }

  function clearComposerDraft(paneId, expectedSignature, options) {
    const id = String(paneId || '');
    if (!id) return false;
    const opts = options || {};
    ensurePaneDraftsLoaded();
    const state = normalizeRuntimePaneDraft(paneDrafts.get(id) || emptyPaneDraft());
    if (expectedSignature != null && paneComposerContentSignature(state) !== expectedSignature) return false;
    if (opts.revokeAttachments !== false) {
      (state.attachments || []).forEach(revokeAttachmentPreview);
    }
    const next = savePaneDraftState(id, {
      ...state,
      text: '',
      attachments: [],
      selectionStart: 0,
      selectionEnd: 0,
    });
    if (composerPaneId === id) {
      attachmentItems = [];
      if (herdrClaudeEls.input) {
        herdrClaudeEls.input.value = '';
        herdrClaudeEls.input.style.height = '';
      }
      renderAttachments();
    }
    return !!next;
  }

  function restoreComposerDraftAfterFailedSend(paneId, sentDraft) {
    const id = String(paneId || '');
    if (!id) return false;
    ensurePaneDraftsLoaded();
    const sent = normalizeRuntimePaneDraft(sentDraft || emptyPaneDraft());
    const current = normalizeRuntimePaneDraft(paneDrafts.get(id) || emptyPaneDraft());
    const text = [sent.text, current.text].filter(Boolean).join(current.text ? '\n\n' : '');
    const seen = new Set();
    const attachments = sent.attachments.concat(current.attachments).filter(item => {
      const key = String(item.id || item.rel_path || item.path || item.name || '');
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    const restored = savePaneDraftState(id, {
      ...current,
      text: text,
      attachments: attachments,
      selectionStart: text.length,
      selectionEnd: text.length,
    });
    if (composerPaneId === id) restorePaneDraft(id);
    return !!restored;
  }

  function clearPaneQueueDrafts(paneId, expectedSignature) {
    const id = String(paneId || '');
    if (!id) return false;
    ensurePaneDraftsLoaded();
    const state = normalizeRuntimePaneDraft(paneDrafts.get(id) || emptyPaneDraft());
    const liveSignature = JSON.stringify(state.queueDrafts.map(normalizePersistedPaneDraftQueue));
    if (expectedSignature != null && liveSignature !== expectedSignature) return false;
    (state.queueDrafts || []).forEach((draft) => (draft.images || []).forEach(revokeAttachmentPreview));
    savePaneDraftState(id, { ...state, queueDrafts: [createQueueDraft()] });
    if (composerPaneId === id) {
      queueDrafts = [createQueueDraft()];
      renderQueueDrafts();
    }
    return true;
  }

  function normalizePersistedPaneDraftQueue(draft) {
    const normalized = normalizeQueueDraft(draft);
    return {
      id: normalized.id,
      text: normalized.text,
      images: normalized.images.map(persistedDraftAttachment),
    };
  }

  function touchCurrentPaneDraft(options) {
    const id = String((claudeTarget && claudeTarget.id) || composerPaneId || '');
    if (!id || (composerPaneId && composerPaneId !== id)) return null;
    return capturePaneDraft(id, options);
  }

  function isCurrentQueueResponse(paneId, requestSeq) {
    return String((claudeTarget && claudeTarget.id) || '') === String(paneId || '')
      && Number(requestSeq) === Number(queueRequestSeq);
  }

  function bindImeCompositionState(element, state, onCompositionEnd) {
    const targetState = state || { active: false, endedAt: 0 };
    if (!element || element.dataset.imeCompositionBound === '1') return targetState;
    element.dataset.imeCompositionBound = '1';
    element.addEventListener('compositionstart', () => {
      targetState.active = true;
      targetState.endedAt = 0;
    });
    element.addEventListener('compositionend', (event) => {
      targetState.active = false;
      targetState.endedAt = Date.now();
      if (typeof onCompositionEnd === 'function') {
        // Safari may emit the final input event after compositionend. Capture
        // on the next task so the persisted draft sees the committed glyphs.
        setTimeout(() => onCompositionEnd(event), 0);
      }
    });
    return targetState;
  }

  function shouldDeferComposerKeydown(event, state, now) {
    if (!event) return false;
    const ime = state || {};
    const legacyCode = Number(event.keyCode || event.which || 0);
    if (event.isComposing || ime.active || legacyCode === 229) return true;
    const key = String(event.key || '');
    if (key !== 'Enter' && key !== 'Tab') return false;
    const endedAt = Number(ime.endedAt || 0);
    const current = Number.isFinite(Number(now)) ? Number(now) : Date.now();
    return endedAt > 0 && current - endedAt >= 0 && current - endedAt < COMPOSER_IME_GUARD_MS;
  }

  function shouldPreventComposerKeydownDefault(event, state, now) {
    if (!shouldDeferComposerKeydown(event, state, now)) return false;
    const ime = state || {};
    const legacyCode = Number((event && (event.keyCode || event.which)) || 0);
    if ((event && event.isComposing) || ime.active || legacyCode === 229) return false;
    const key = String((event && event.key) || '');
    return key === 'Enter' || key === 'Tab';
  }

  function hasActiveAgentSelection(target, forcePicker) {
    return !!target && !forcePicker;
  }

  function previousQuestionStep(userKeys, currentKey, hasMoreBefore) {
    const keys = Array.isArray(userKeys)
      ? userKeys.map(key => String(key || '')).filter(Boolean)
      : [];
    if (!keys.length) {
      return {
        targetKey: '',
        needsOlder: !!hasMoreBefore,
        wrapped: false,
      };
    }
    let index = currentKey ? keys.indexOf(String(currentKey)) : keys.length - 1;
    if (index < 0) index = keys.length - 1;
    if (index > 0) {
      return {
        targetKey: keys[index - 1],
        needsOlder: false,
        wrapped: false,
      };
    }
    if (hasMoreBefore) {
      return {
        targetKey: '',
        needsOlder: true,
        wrapped: false,
      };
    }
    return {
      targetKey: keys[keys.length - 1],
      needsOlder: false,
      wrapped: true,
    };
  }

  function previousQuestionClickStep(userKeys, currentKey, hasMoreBefore, jumpCurrentFirst) {
    // jumpCurrentFirst is retained for call-site compatibility but no longer
    // re-centers the current question. 「上问」 always steps to the previous
    // native first-turn (or loads older history). The old "first click = current"
    // path felt unresponsive when the bar already showed the latest question.
    void jumpCurrentFirst;
    return previousQuestionStep(userKeys, currentKey, hasMoreBefore);
  }

  function previousQuestionPreviewIndex(userCount, cursor, hasMoreBefore) {
    const count = Math.max(0, Number(userCount) || 0);
    if (!count) {
      return {
        index: -1,
        needsOlder: !!hasMoreBefore,
        atOldest: !hasMoreBefore,
      };
    }
    let current = Number(cursor);
    if (!Number.isFinite(current) || current < 0 || current >= count) {
      current = count - 1;
    }
    if (current > 0) {
      return { index: current - 1, needsOlder: false, atOldest: false };
    }
    if (hasMoreBefore) {
      return { index: -1, needsOlder: true, atOldest: false };
    }
    return { index: 0, needsOlder: false, atOldest: true };
  }

  function isCurrentPrevQuestionNavigation(generation, currentGeneration, paneId, currentPaneId) {
    return Number(generation) === Number(currentGeneration)
      && String(paneId || '') === String(currentPaneId || '');
  }

  function shouldShowPreviousQuestion(hasTarget, userCount, hasMoreBefore, tailReady) {
    if (!hasTarget) return false;
    if (Number(userCount || 0) > 0) return true;
    return !!tailReady && !!hasMoreBefore;
  }

  function shouldAutoLookupPreviousQuestion(
    hasTarget,
    userCount,
    hasMoreBefore,
    tailReady,
    inFlight,
    attempted
  ) {
    return !!hasTarget
      && Number(userCount || 0) === 0
      && !!hasMoreBefore
      && !!tailReady
      && !inFlight
      && !attempted;
  }

  function allowsDesktopDirectoryLayout(mediaMatches, responsiveClasses) {
    if (!mediaMatches) return false;
    const blocked = new Set(['mobile', 'phone-narrow', 'phone-wide', 'fold-open']);
    return !(responsiveClasses || []).some(name => blocked.has(String(name || '')));
  }

  function isTranscriptResetCommand(backend, text, attachmentCount) {
    if (Number(attachmentCount || 0) > 0) return false;
    const command = String(text || '').trim().toLowerCase();
    const kind = String(backend || '').trim().toLowerCase();
    if (kind === 'claude') return command === '/clear';
    if (kind === 'codex' || kind === 'grok') return command === '/new' || command === '/clear';
    if (kind === 'cursor') return command === '/new-chat';
    if (kind === 'kimi') return command === '/new' || command === '/clear';
    if (kind === 'agy' || kind === 'gemini') return command === '/clear';
    return false;
  }

  function isLocalControlCommand(backend, text, attachmentCount) {
    if (Number(attachmentCount || 0) > 0) return false;
    const command = String(text || '').trim().toLowerCase();
    const kind = String(backend || '').trim().toLowerCase();
    if (kind !== 'claude' && kind !== 'codex' && kind !== 'grok' && kind !== 'cursor' && kind !== 'kimi' && kind !== 'opencode' && kind !== 'agy' && kind !== 'gemini') return false;
    return /^\/(?:model|models|sessions|resume|rewind|permissions|config|theme|themes|help)$/.test(command);
  }

  function isCodexTrustPrompt(text) {
    const plain = String(text || '');
    return /Do you trust the contents of this directory\?/i.test(plain)
      && /Yes,\s*continue/i.test(plain)
      && /No,\s*quit/i.test(plain);
  }

  // Positive-proof gate. For backends with a strict ANSI composer proof, a
  // settled pane is ready only when its visible screen proves an empty or
  // draft composer. Anything else (pickers, confirmations, update notices,
  // screens no regex knows yet) is treated as a terminal surface that needs
  // the user. Regex choice detection only enriches that surface.
  var NATIVE_COMPOSER_PROOF_BACKENDS = ['codex', 'grok', 'kimi', 'opencode', 'agy'];

  function nativeComposerBlocked(pane) {
    if (isCorePane(pane)) return false;
    const backend = String((pane && pane.backend) || '');
    if (!NATIVE_COMPOSER_PROOF_BACKENDS.includes(backend)) return false;
    if (String((pane && pane.status) || '') === 'working') return false;
    const composer = pane && pane.content && pane.content.composer;
    if (!composer || typeof composer !== 'object') return false;
    return composer.state !== 'empty' && composer.state !== 'draft';
  }

  function withNativeComposerBlock(choice, pane) {
    if (!choice || choice.active || !nativeComposerBlocked(pane)) return choice;
    return { ...choice, active: true, composerBlocked: true };
  }

  function cliChoiceState(text, backend) {
    const snapshot = terminalChoiceSnapshot(text);
    const lower = snapshot.tail.toLowerCase();
    const kind = String(backend || '').trim().toLowerCase() || 'agent';
    const shortcuts = [];
    if (/\bctrl\+w\b/.test(lower)) shortcuts.push('C-w');
    if (/\bctrl\+s\b/.test(lower)) shortcuts.push('C-s');
    if (/\bctrl\+q\b/.test(lower)) shortcuts.push('C-q');
    // Codex model/effort pickers: Enter saves the default, `s` applies to this session only.
    if (kind === 'codex' && /\benter\s+default\b[^\n]{0,40}\bs\s+session\b/.test(lower)) shortcuts.push('s');
    const grokHome = kind === 'grok' && (
      /(?:^|\n)new worktree[^\n]{0,160}\bctrl\+w\b/i.test(snapshot.tail)
      && /(?:^|\n)resume session[^\n]{0,160}\bctrl\+s\b/i.test(snapshot.tail)
      && /(?:^|\n)quit[^\n]{0,160}\bctrl\+q\b/i.test(snapshot.tail)
    );
    const fasterModelWait = kind === 'codex' && codexFasterModelWaitMenu(snapshot);
    const grokRewind = kind === 'grok' && /Rewind to which turn\?/i.test(text) && /┃\s*·/.test(text);
    const grokModelChoice = kind === 'grok' && grokModelCommandMenu(snapshot);
    const trustPrompt = kind === 'codex' && isCodexTrustPrompt(text);
    const codexUpdate = kind === 'codex'
      && /^update available[^\n]*$/im.test(snapshot.tail)
      && /^[›❯>]?\s*1[.)]\s+Update now\b/im.test(snapshot.tail)
      && /^[›❯>]?\s*2[.)]\s+Skip\s*$/im.test(snapshot.tail)
      && /^[›❯>]?\s*3[.)]\s+Skip until next version\s*$/im.test(snapshot.tail)
      && /(?:press enter to continue|enter\s+continue\s*[·•]\s*esc\s+skip)\s*$/i.test(snapshot.tail);
    const opencodeModel = kind === 'opencode' && /select model/i.test(text)
      && /\besc\b/i.test(text) && /ctrl\+[af]/i.test(text);
    const codexModelChoice = kind === 'codex' && isCodexModelPicker(text, snapshot);
    const cursorModelChoice = kind === 'cursor' && isCursorModelPicker(text);
    const cursorCommandApproval = kind === 'cursor' && isCursorCommandApproval(text);
    const cursorTrustPrompt = kind === 'cursor' && isCursorTrustPrompt(text);
    const agyModelChoice = (kind === 'agy' || kind === 'gemini')
      && /Keyboard:\s*↑\/↓/i.test(text)
      && (/^\s*Switch Model\b/im.test(text) || /←\/→\s*Effort/i.test(text));
    const agyTrustPrompt = (kind === 'agy' || kind === 'gemini')
      && /Do you trust the contents of this project\?/i.test(text)
      && /Yes,\s*I trust this folder/i.test(text);
    if (agyModelChoice && /←\/→\s*Effort/i.test(text)) {
      shortcuts.push('Left', 'Right');
    }
    // Grok's normal landing page permanently shows worktree/resume/quit
    // shortcuts while its composer is ready. It is navigation chrome, not a
    // blocking choice prompt; only explicit selected-option surfaces lock the
    // web composer.
    const active = snapshot.genericActive
      || fasterModelWait
      || grokModelChoice
      || grokRewind
      || trustPrompt
      || codexUpdate
      || opencodeModel
      || codexModelChoice
      || cursorModelChoice
      || cursorCommandApproval
      || cursorTrustPrompt
      || agyModelChoice
      || agyTrustPrompt;
    return {
      active: active,
      backend: kind,
      shortcuts: active ? shortcuts : [],
      reason: grokRewind ? 'grok-rewind' : codexUpdate ? 'codex-update' : opencodeModel ? 'opencode-model-choice' : agyModelChoice ? 'agy-model-choice' : agyTrustPrompt ? 'agy-trust' : fasterModelWait
        ? 'faster-model-wait'
        : (grokModelChoice
          ? 'grok-model-choice'
          : (codexModelChoice
            ? 'codex-model-choice'
              : (cursorModelChoice
                ? 'cursor-model-choice'
                : (cursorCommandApproval
                  ? 'cursor-command-approval'
                  : (trustPrompt
                    ? 'codex-trust'
                    : (cursorTrustPrompt
                      ? 'cursor-trust'
                      : (snapshot.genericActive ? 'generic-choice' : (grokHome ? 'grok-home-ready' : '')))))))),
    };
  }

  function isCodexModelPicker(text, snapshot) {
    const current = snapshot && typeof snapshot === 'object'
      ? snapshot
      : terminalChoiceSnapshot(text);
    if (current.genericActive) return false;
    const options = Array.isArray(current.options) ? current.options : [];
    const numbered = options.filter(option => Number.isInteger(option && option.number)).length;
    if (numbered < 2 && options.length < 2) return false;
    const raw = String(text || current.tail || '');
    const labeledCurrent = /\(current\)/i.test(raw) || options.some(option => (
      /\(current\)/i.test(String((option && option.label) || ''))
    ));
    if (!labeledCurrent) return false;
    return /select model(?:\s+and\s+effort)?/i.test(raw)
      || /\bgpt-[\w.-]+/i.test(raw);
  }

  function isCursorTrustPrompt(text) {
    const plain = String(text || '');
    return /Do you want to trust this workspace\?|Trust this workspace/i.test(plain)
      && /\[a\]|\bTrust\b/i.test(plain)
      && /\[q\]|\bQuit\b/i.test(plain);
  }

  function isCursorModelPicker(text) {
    // cursor-agent model picker: "Available models" header, "→" marks the
    // current row, footer "Type to filter • Enter to select". There is no
    // esc-cancel footer hint, so the generic detector never fires for it.
    const plain = String(text || '');
    return /available models/i.test(plain)
      && /enter to select/i.test(plain)
      && /type to filter/i.test(plain);
  }

  function isCursorCommandApproval(text) {
    // cursor-agent shell/tool allowlist: "Run this command?" with a → row
    // and (y)/(tab)/(esc or n) shortcuts. No enter/esc footer, so generic
    // choice never fires. The idle composer arrow must not match.
    const plain = String(text || '');
    return /run this command\?/i.test(plain)
      && (/waiting for approval/i.test(plain)
        || /not in allowlist/i.test(plain)
        || /run \(once\)/i.test(plain));
  }

  function cursorArrowChoiceOptions(text, headerPattern) {
    const seen = new Set();
    const out = [];
    const lines = String(text || '').split(/\r?\n/).map(cleanTerminalChoiceLine);
    let inList = false;
    for (const line of lines) {
      if (!inList) {
        if (headerPattern.test(line)) inList = true;
        continue;
      }
      if (/^\d+\s*-\s*\d+\s+of\s+\d+/i.test(line) || /enter to select/i.test(line)) break;
      if (!line || /^filter\s*:/i.test(line) || /^not in allowlist/i.test(line)) continue;
      const match = line.match(/^(→)?\s*(.+)$/);
      const label = String((match && match[2]) || '').replace(/\s+/g, ' ').trim();
      if (!label || label.length < 2) continue;
      const key = label.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        index: out.length,
        number: null,
        label: label.slice(0, 180),
        selected: !!(match && match[1]),
      });
    }
    return out;
  }

  function cursorModelPickerOptions(text) {
    return cursorArrowChoiceOptions(text, /^available models/i);
  }

  function cursorCommandApprovalOptions(text) {
    const options = cursorArrowChoiceOptions(text, /^run this command\?/i);
    return options.length ? options : cursorArrowChoiceOptions(text, /run \(once\)/i);
  }

  function grokModelCommandMenuStage(snapshot) {
    const current = snapshot && typeof snapshot === 'object' ? snapshot : {};
    const tail = String(current.tail || '');
    const options = Array.isArray(current.options) ? current.options : [];
    const hasSendHint = /\benter\s*:\s*send\b/i.test(tail);
    if (!hasSendHint) return '';
    const modelStage = /\(current\)/i.test(tail) && options.some(option => (
      !!(option && option.selected)
      && /^grok\s+\d/i.test(String(option.label || ''))
    ))
      && /\/model\s+<model>\s+\[effort\]/i.test(tail);
    if (modelStage) return 'model';
    const effortStage = options.some(option => (
      !!(option && option.selected)
      && /\beffort\s+\(active\)/i.test(String(option.label || ''))
    )) && /\/model\s+grok\b/i.test(tail);
    return effortStage ? 'effort' : '';
  }

  function grokModelCommandMenu(snapshot) {
    return !!grokModelCommandMenuStage(snapshot);
  }

  function grokEffortCommandOptions(text) {
    const seen = new Set();
    return String(text || '')
      .split(/\r?\n/)
      .slice(-32)
      .map(cleanTerminalChoiceLine)
      .map(line => line.match(/^([›❯>])?\s*((?:low|medium|high)\s+effort\b.*)$/i))
      .filter(Boolean)
      .map(match => {
        const label = String(match[2] || '').replace(/\s+/g, ' ').trim();
        const key = label.toLowerCase();
        if (!label || seen.has(key)) return null;
        seen.add(key);
        return {
          index: 0,
          number: null,
          label: label.slice(0, 180),
          selected: !!match[1] || /\(active\)/i.test(label),
        };
      })
      .filter(Boolean);
  }

  function codexFasterModelWaitMenu(snapshot) {
    const current = snapshot && typeof snapshot === 'object' ? snapshot : {};
    const tail = String(current.tail || '');
    const options = Array.isArray(current.options) ? current.options : [];
    const numbered = new Map(options.map(option => [
      Number(option && option.number),
      String((option && option.label) || '').trim().toLowerCase(),
    ]));
    const exactOptions = /retry with a faster model/.test(numbered.get(1) || '')
      && /dismiss and keep waiting/.test(numbered.get(2) || '')
      && /learn more/.test(numbered.get(3) || '');
    const selected = options.some(option => !!(option && option.selected));
    const waitNotice = /our systems are thinking a bit more about this request/i.test(tail)
      || /hang tight or retry with a faster model/i.test(tail)
      || /no action is required[\s\S]{0,120}codex will keep waiting/i.test(tail);
    return exactOptions && selected && waitNotice;
  }

  function choiceAwarePaneStatus(status, paneId, choicePaneId, choiceActive) {
    if (
      choiceActive
      && String(paneId || '')
      && String(paneId || '') === String(choicePaneId || '')
    ) return 'blocked';
    return normalizePaneActivityState(status);
  }

  function shouldProbeCliChoice(eventType, currentPaneId, resourceId, surfaceOpen) {
    const current = String(currentPaneId || '');
    const resource = String(resourceId || '');
    return ['pane.output_changed', 'pane.updated'].includes(String(eventType || ''))
      && !!current
      && !surfaceOpen
      && (!resource || resource === current);
  }

  function cleanTerminalChoiceLine(value) {
    return String(value || '')
      .replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, '')
      .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
      .replace(/^[\s│┃║┆┊╎╏╭╰╮╯┌└┐┘]+/, '')
      .replace(/[\s│┃║┆┊╎╏]+$/, '')
      .trim();
  }

  function terminalChoiceSnapshot(text) {
    const ignored = /^(?:OpenAI Codex|model:|directory:|permissions:|Tip:|Usage:|ctx\b|working\b|idle\b)/i;
    const lines = String(text || '')
      .split(/\r?\n/)
      .map(cleanTerminalChoiceLine)
      .filter(Boolean)
      .slice(-48);
    const footerStart = Math.max(0, lines.length - 16);
    const footer = lines.slice(footerStart).join('\n');
    const hasEnterHint = /(?:enter|return|回车).{0,48}(?:confirm|select|continue|choose|submit|default|apply|save|确认|选择|提交)/i.test(footer);
    const hasEscapeHint = /(?:esc|escape|ctrl[+ -]?c).{0,36}(?:cancel|quit|exit|back|decline|取消|返回)/i.test(footer);
    const hasGrokRadioSurface = /shift\+tab:\s*mode/i.test(footer)
      && /ctrl\+\.:\s*shortcuts/i.test(footer)
      && !lines.some(line => /^[»›>](?:\s|$)/.test(line));
    const choiceLines = lines;
    const options = [];
    const seen = new Set();
    choiceLines.forEach((line) => {
      if (!line || ignored.test(line)) return;
      if (/^[>›❯]?\s*[─━-]*\s*You are in\b/i.test(line)) return;
      const radio = line.match(/^(?:[a-z]\s+)?\(([●○])\)\s+(.+)$/i);
      if (radio) {
        const label = radio[2].trim();
        if (!seen.has(label.toLowerCase())) {
          seen.add(label.toLowerCase());
          options.push({ index: options.length, number: null, label: label.slice(0, 180), selected: radio[1] === '●', radio: true });
        }
        return;
      }
      const match = line.match(
        /^([›❯>](?=\s|$))?\s*(?:\[\s*([xX ])\s*\]\s*)?(?:(\d{1,3})[.)]\s+)?(.+?)$/,
      );
      if (!match || (!match[1] && match[2] == null && !match[3])) return;
      // Numbered pickers align a description column after two or more spaces.
      const columns = match[3] ? String(match[4] || '').split(/\s{2,}/) : [String(match[4] || '')];
      const label = columns[0].replace(/\s+/g, ' ').trim();
      const detail = columns.slice(1).join(' ').replace(/\s+/g, ' ').trim();
      if (
        !label
        || label.length < 2
        || /^(?:press|use)\s+/i.test(label)
        || /^\/model\s+<model>(?:\s|$)/i.test(label)
      ) return;
      const key = label.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      const option = {
        index: options.length,
        number: match[3] ? Number(match[3]) : null,
        label: label.slice(0, 180),
        selected: !!match[1] || String(match[2] || '').toLowerCase() === 'x',
      };
      if (detail) option.detail = detail.slice(0, 240);
      options.push(option);
    });
    if (options.length > 10) options.splice(0, options.length - 10);
    const explicitSelectedIndex = options.findIndex(option => option.selected);
    let selectedIndex = explicitSelectedIndex;
    if (selectedIndex < 0 && options.length) selectedIndex = 0;
    return {
      tail: lines.slice(-12).join('\n'),
      options: options,
      selectedIndex: selectedIndex,
      genericActive: (
        options.length > 0
        && explicitSelectedIndex >= 0
        && ((hasEnterHint && hasEscapeHint)
          || (hasGrokRadioSurface && options.filter(option => option.radio).length >= 2
            && options.some(option => option.radio && /^(?:no|deny|cancel|否|拒绝|取消)$/i.test(option.label))))
      ),
    };
  }

  function terminalChoiceOptions(text, backend) {
    if (String(backend || '').toLowerCase() === 'opencode' && /Select model/i.test(text)) return { options: [], selectedIndex: -1, total: 0 };
    if (String(backend || '').toLowerCase() === 'grok' && /Rewind to which turn\?/i.test(text)) return { options: [], selectedIndex: -1, total: 0 };
    const snapshot = terminalChoiceSnapshot(text);
    const kind = String(backend || '').toLowerCase();
    const grokModelStage = kind === 'grok'
      ? grokModelCommandMenuStage(snapshot)
      : '';
    const cursorModelStage = kind === 'cursor' && isCursorModelPicker(text);
    const cursorApprovalStage = kind === 'cursor' && isCursorCommandApproval(text);
    const kimiUndo = kind === 'kimi' && /select messages to undo/i.test(text);
    const kimiMenu = kind === 'kimi' ? kimiNativeMenuOptions(text) : null;
    const agyMenu = (kind === 'agy' || kind === 'gemini') ? agyNativeMenuOptions(text) : null;
    const options = agyMenu || kimiMenu || (kimiUndo ? kimiUndoOptions(text) : cursorModelStage
      ? cursorModelPickerOptions(text)
      : (cursorApprovalStage
        ? cursorCommandApprovalOptions(text)
        : (grokModelStage === 'effort'
        ? grokEffortCommandOptions(text)
        : (grokModelStage === 'model'
          ? String(text || '').split(/\r?\n/).map(cleanTerminalChoiceLine)
            .map(line => line.match(/^([❯›])?\s*(Grok\s+\d[^│┃╰]*)$/i))
            .filter(Boolean).map((match, index) => ({index, number: null, label: match[2].trim(), selected: !!match[1]}))
        : snapshot.options))));
    const selectedIndex = Math.max(0, options.findIndex(option => option.selected));
    return {
      options: options.map((option, index) => ({
        ...option,
        index: index,
        selected: index === selectedIndex,
      })),
      selectedIndex: selectedIndex,
    };
  }

  function kimiUndoOptions(text) {
    const lines = String(text || '').split(/\r?\n/).map(cleanTerminalChoiceLine);
    const header = lines.findIndex(line => /select messages to undo/i.test(line));
    const out = [];
    for (const line of lines.slice(header + 1)) {
      if (/^(?:[─━]{3,}|Never Ask\b|context:)/i.test(line)) break;
      if (!line || /navigate.*Enter select.*Esc cancel/i.test(line)) continue;
      const match = line.match(/^([❯›])?\s*(.+)$/);
      out.push({index: out.length, number: null, label: match[2], selected: !!match[1]});
    }
    return out;
  }

  function agyNativeMenuOptions(text) {
    const lines = String(text || '').split(/\r?\n/).map(cleanTerminalChoiceLine);
    if (/Do you trust the contents of this project\?/i.test(text)) {
      const trustOpts = lines
        .map(line => line.match(/^([❯›>])?\s*(Yes,\s*I trust this folder|No,\s*exit)$/i))
        .filter(Boolean)
        .map((match, index) => ({ index, number: null, label: match[2].trim(), selected: !!match[1] }));
      if (trustOpts.length) return trustOpts;
    }
    let header = lines.findIndex(line => /^Switch Model\b/i.test(line));
    if (header < 0 && /Keyboard:\s*↑\/↓/i.test(text) && /←\/→\s*Effort/i.test(text)) {
      header = lines.findIndex(line => /^Search:/i.test(line));
    }
    if (header >= 0) {
      const out = [];
      for (const line of lines.slice(header + 1)) {
        if (/^(?:Effort\b|Keyboard:|low\s+medium|auto\s*·|plan\s*·|accept-edits\s*·)/i.test(line)) break;
        if (!line || /^Search:/i.test(line) || /^[─━]{3,}$/.test(line)) continue;
        const match = line.match(/^([❯›>])?\s*(.+)$/);
        if (!match) continue;
        const label = match[2].replace(/\s+/g, ' ').trim();
        if (!label || label.length < 2) continue;
        out.push({ index: out.length, number: null, label: label.slice(0, 180), selected: !!match[1] });
      }
      if (out.length) return out;
    }
    if (/Keyboard:\s*↑\/↓\s+Navigate/i.test(text) && /\benter\s+(?:Select|Confirm)/i.test(text) && /\besc\b/i.test(text)) {
      const footerIdx = lines.findIndex(line => /^Keyboard:\s*↑\/↓/i.test(line));
      const scope = footerIdx > 0 ? lines.slice(0, footerIdx) : lines;
      const selIdx = scope.findIndex(line => /^[❯›>]\s+\S/.test(line));
      if (selIdx >= 0) {
        let start = selIdx;
        while (start > 0 && scope[start - 1] && !/^(?:Search:|[─━]{3,}|Select\b|Rewind\b|Resume\b|Permissions\b)/i.test(scope[start - 1])) start -= 1;
        let end = selIdx + 1;
        while (end < scope.length && scope[end] && !/^(?:Effort\b|Keyboard:|[─━]{3,}|\[1-|auto\s*·|plan\s*·)/i.test(scope[end])) end += 1;
        const out = [];
        for (const line of scope.slice(start, end)) {
          const match = line.match(/^([❯›>])?\s*(.+)$/);
          if (!match) continue;
          const label = match[2].replace(/\s+/g, ' ').trim();
          if (!label || label.length < 2) continue;
          out.push({ index: out.length, number: null, label: label.slice(0, 180), selected: !!match[1] });
        }
        if (out.length) return out;
      }
    }
    return null;
  }

  function kimiNativeMenuOptions(text) {
    const lines = String(text || '').split(/\r?\n/).map(cleanTerminalChoiceLine);
    if (/Trust this folder\?/i.test(text)) {
      return lines.map(line => line.match(/^([❯›])?\s*(Trust this folder|Don't trust)$/))
        .filter(Boolean).map((match, index) => ({index, number: null, label: match[2], selected: !!match[1]}));
    }
    const header = lines.findIndex(line => /^Select a model\b/i.test(line));
    if (header < 0) return null;
    const out = [];
    let modelsStarted = false;
    for (const line of lines.slice(header + 1)) {
      if (/^(?:Thinking\b|[─━]{3,}|Never Ask\b|context:)/i.test(line)) break;
      if (/^All(?:\s|$)/i.test(line)) { modelsStarted = true; continue; }
      if (!modelsStarted || !line || /navigate.*Enter select/i.test(line) || /^Search:/i.test(line)) continue;
      const match = line.match(/^([❯›])?\s*(.+)$/);
      out.push({index: out.length, number: null, label: match[2], selected: !!match[1]});
    }
    return out;
  }

  function rewindOpenSnapshotDecision(choice, revision) {
    if (!choice || typeof choice !== 'object') return 'unavailable';
    if (choice.active) return 'existing-choice';
    return Number.isInteger(revision) && revision >= 0 ? 'send' : 'unavailable';
  }

  function cliChoiceCancelKey(surfaceMode, backend) {
    const mode = String(surfaceMode || '').toLowerCase();
    const kind = String(backend || '').toLowerCase();
    return mode === 'rewind' && kind === 'codex' ? 'q' : 'Escape';
  }

  function runtimePaneScreenToken(pane) {
    return String(
      (pane && pane.content && pane.content.screen_token)
      || (pane && pane.screen_token)
      || ''
    );
  }

  function ansiDimProjection(line) {
    const source = String(line || '');
    const plain = [];
    const dimStates = [];
    let dim = false;
    let offset = 0;
    const sgr = /\x1b\[([0-9;:]*)m/g;
    let match;
    while ((match = sgr.exec(source))) {
      const segment = source.slice(offset, match.index);
      for (const char of segment) {
        plain.push(char);
        dimStates.push(dim);
      }
      const params = String(match[1] || '')
        .replace(/:/g, ';')
        .split(';')
        .filter(value => /^\d+$/.test(value))
        .map(Number);
      const codes = params.length ? params : [0];
      for (let index = 0; index < codes.length; index += 1) {
        const code = codes[index];
        if (code === 0 || code === 22) {
          dim = false;
        } else if (code === 2) {
          dim = true;
        } else if (code === 38 || code === 48 || code === 58) {
          // SGR extended colours encode their mode as the next numeric
          // parameter. In `48;2;r;g;b`, that 2 means true-colour, not dim.
          const colorMode = codes[index + 1];
          if (colorMode === 2) index += 4;
          else if (colorMode === 5) index += 2;
        }
      }
      offset = match.index + match[0].length;
    }
    for (const char of source.slice(offset)) {
      plain.push(char);
      dimStates.push(dim);
    }
    return {
      text: plain.join('').replace(/\r$/, ''),
      dimStates: dimStates,
      finalDim: dim,
    };
  }

  function codexNativeComposerState(text, styledText) {
    const plain = String(text || '');
    if (codexBacktrackScreenState(plain).state !== 'inactive') return 'rewind';
    if (isCodexTrustPrompt(plain)) return 'trust';
    if (cliChoiceState(plain, 'codex').active) return 'choice';
    const ansi = String(styledText || '');
    if (!ansi || ansi.indexOf('\x1b[') < 0) return 'unknown';
    const lines = ansi.split(/\r?\n/).slice(-16);
    for (let index = lines.length - 1; index >= 0; index -= 1) {
      const projected = ansiDimProjection(lines[index]);
      const markerMatch = projected.text.match(/^\s*[»›]/);
      if (!markerMatch) continue;
      const markerIndex = markerMatch[0].length - 1;
      const afterMarker = projected.text.slice(markerIndex + 1);
      const prompt = afterMarker.trim();
      if (!prompt) return 'unknown';
      const promptStart = markerIndex + 1
        + afterMarker.length
        - afterMarker.trimStart().length;
      const promptEnd = promptStart + prompt.length;
      const fullyDim = promptEnd <= projected.dimStates.length
        && projected.finalDim === false
        && Array.from(prompt).every((char, offset) => (
          /\s/.test(char) || projected.dimStates[promptStart + offset] === true
        ));
      return fullyDim ? 'empty-main' : 'draft';
    }
    return 'unknown';
  }

  function rewindAtomicKeyPlan(selectedFromEnd, maxKeys) {
    const steps = Number(selectedFromEnd);
    const limit = Math.max(1, Number(maxKeys) || REWIND_MAX_ATOMIC_KEYS);
    if (!Number.isInteger(steps) || steps < 0) {
      return { state: 'invalid', steps: steps, keys: [] };
    }
    // Right first normalizes a possible invisible single-Esc primed state
    // without changing an empty composer. The entire open/select/confirm
    // sequence is then serialized under one pane CAS.
    const keys = ['Right', 'Escape', 'Escape']
      .concat(Array(steps).fill('Left'), 'Enter');
    if (keys.length > limit) {
      return { state: 'too-deep', steps: steps, keys: [] };
    }
    return {
      state: 'ready',
      steps: steps,
      keys: keys,
    };
  }

  function rewindOlderLoadMessage(hasMoreBefore) {
    return hasMoreBefore
      ? '读取更早提问未完成，可再次点击“更早”重试；现有回退点仍可使用。'
      : '已到最早提问。';
  }

  function cliChoiceFailureStrategy(error) {
    return isDefinitiveSendFailure(error) ? 'refresh' : 'cancel-and-lock';
  }

  function cliChoiceCancelRetryDecision(error) {
    return (
      Number(error && error.status) === 409
      && String((error && error.code) || '') === 'stale_cli_choice'
    ) ? 'refresh-retry' : 'hold';
  }

  function paneSwitchSurfaceDecision(state) {
    const current = state && typeof state === 'object' ? state : {};
    if (!current.open) return 'none';
    const mode = String(current.mode || '');
    const remoteMenuOpen = !!current.remoteMenuOpen;
    const rewindMenuActive = !!current.rewindMenuActive;
    const dismissPending = !!current.dismissPending;
    const openPending = !!current.openPending;
    // A native Agent choice belongs to its pane, not to the browser page.
    // Navigating elsewhere must only detach the local projection. Sending
    // Escape here destroys the choice the user intended to resume later and
    // makes the same global surface leak into the destination pane while the
    // cancellation verifier runs.
    if (
      mode === 'choice'
      && remoteMenuOpen
      && !rewindMenuActive
      && !dismissPending
      && !openPending
    ) return 'preserve-choice';
    if (remoteMenuOpen || rewindMenuActive || dismissPending || openPending) {
      return 'dismiss-remote';
    }
    return 'hide-local';
  }

  function rewindSemanticExplicitId(message) {
    const source = message && typeof message === 'object' ? message : {};
    const candidates = [
      source.receipt,
      source.payload_id,
      source.item_id,
      source.message_id,
      source.id,
      source.uuid,
    ];
    for (const candidate of candidates) {
      const value = String(candidate || '');
      if (
        !value
        || isSyntheticGrokTranscriptId(value)
        || /^(?:m|eu)-codex-\d+$/i.test(value)
      ) continue;
      return value;
    }
    return '';
  }

  function isRewindCandidateMessage(message) {
    if (!isUserMessage(message)) return false;
    if (message && message.turn_initial === false) return false;
    const kind = messageKind(message);
    if (kind && kind !== 'text' && kind !== 'user') return false;
    const text = String(messageText(message) || '').trim();
    if (!text) return false;
    // Codex persists its workspace bootstrap as a role=user response_item,
    // but Esc Esc only navigates actual turn-initial prompts. The current
    // transcript projection has no turn_initial bit, so fail closed on the
    // stable bootstrap envelopes rather than exposing them as fake questions.
    if (/^#\s*AGENTS\.md instructions for\b/i.test(text)) return false;
    if (/^<environment_context>[\s\S]*<\/environment_context>$/i.test(text)) return false;
    if (/^<INSTRUCTIONS>[\s\S]*<\/INSTRUCTIONS>$/i.test(text)) return false;
    if (
      /<INSTRUCTIONS>/i.test(text)
      && /AGENTS\.md|workspace_roots|permission_profile/i.test(text)
    ) return false;
    return true;
  }

  function rewindUserSemanticEntries(messages) {
    const seen = new Map();
    return (Array.isArray(messages) ? messages : [])
      .filter(isRewindCandidateMessage)
      .map((message, index) => {
        const text = messageText(message);
        const explicit = rewindSemanticExplicitId(message);
        const base = explicit
          ? ('id|' + explicit)
          : [
            String(message && message.role || 'user'),
            messageKind(message),
            transcriptTextHash(text),
          ].join('|');
        const occurrence = Number(seen.get(base) || 0);
        seen.set(base, occurrence + 1);
        return {
          key: base + '#occ:' + occurrence,
          receipt: String((message && message.receipt) || explicit || ''),
          turnId: String((message && (message.turn_id || message.turnId)) || ''),
          historyIndex: index,
          text: text,
          label: String(text || '').replace(/\s+/g, ' ').trim().slice(0, 180),
        };
      });
  }

  function rewindCandidates(messages, limit) {
    const max = Math.max(1, Number(limit) || 8);
    return rewindUserSemanticEntries(messages)
      .filter(candidate => candidate.label)
      .slice(-max);
  }

  function rewindCanonicalPointKeys(points) {
    const list = Array.isArray(points) ? points : [];
    const seen = new Map();
    const keys = [];
    for (const point of list) {
      if (!point || point.turn_initial === false) continue;
      const receipt = String(point.receipt || '');
      const text = String(point.text || '').trim();
      if (!receipt || !text) continue;
      // A Codex fork can serialize inherited turns into a new rollout, so its
      // line-hash receipt may change. Persist semantic text + occurrence for
      // branch-history proof; keep the receipt separately for selection CAS.
      const base = 'user|text|' + transcriptTextHash(text);
      const occurrence = Number(seen.get(base) || 0);
      seen.set(base, occurrence + 1);
      keys.push(base + '#occ:' + occurrence);
    }
    return keys;
  }

  function rewindPersistedSelection(candidates, marker, hasMoreBefore) {
    const list = Array.isArray(candidates) ? candidates : [];
    const record = marker && typeof marker === 'object' ? marker : null;
    if (!record) return { state: 'unresolved', index: -1 };
    const selectedFromEnd = Number(record.selectedFromEnd);
    if (
      record.selectedFromEnd != null
      && Number.isInteger(selectedFromEnd)
      && selectedFromEnd >= 0
    ) {
      if (selectedFromEnd < list.length) {
        return {
          state: 'resolved',
          index: list.length - 1 - selectedFromEnd,
        };
      }
      return {
        state: hasMoreBefore ? 'needs-older' : 'unresolved',
        index: -1,
      };
    }
    // Backward compatibility for markers written before selectedFromEnd
    // existed. The semantic key may only be trusted if the exact row is
    // present; never clamp the old page-local selectedIndex to another row.
    const selectedKey = String(record.selectedKey || '');
    const keyedIndex = selectedKey
      ? list.findIndex(candidate => String(candidate.key || '') === selectedKey)
      : -1;
    if (keyedIndex >= 0) return { state: 'resolved', index: keyedIndex };
    return {
      state: selectedKey && hasMoreBefore ? 'needs-older' : 'unresolved',
      index: -1,
    };
  }

  function transcriptNextBeforeCursor(data) {
    if (!data || typeof data !== 'object' || data.next_before == null) return null;
    const value = String(data.next_before).trim();
    return value ? value : null;
  }

  function rewindTranscriptSnapshot(data, options) {
    const payload = data && typeof data === 'object' ? data : {};
    const meta = payload.session_meta && typeof payload.session_meta === 'object'
      ? payload.session_meta
      : {};
    const messages = Array.isArray(payload.messages)
      ? payload.messages.slice()
      : (Array.isArray(payload.items) ? payload.items.slice() : []);
    const sessionId = String(
      payload.session || (payload.hud && payload.hud.session_id) || ''
    );
    const sessionMetaId = String(meta.id || '');
    const cursor = String(payload.cursor || '');
    const userTurnCursor = String(payload.user_turn_cursor || '');
    const rewindPoints = Array.isArray(payload.rewind_points)
      ? payload.rewind_points
        .filter(point => (
          point
          && point.turn_initial !== false
          && String(point.receipt || '')
          && String(point.text || '').trim()
        ))
        .map((point, index) => ({
          ...point,
          id: String(point.id || point.receipt || ''),
          receipt: String(point.receipt || ''),
          turn_id: String(point.turn_id || ''),
          role: 'user',
          kind: 'text',
          text: String(point.text || ''),
          turn_initial: true,
          historyIndex: index,
        }))
      : [];
    const userKeys = rewindPoints.map(point => String(point.receipt || ''));
    if (
      !sessionId
      || !sessionMetaId
      || sessionMetaId !== sessionId
      || !cursor
      || !userTurnCursor
      || (!(options && options.allowEmptyUsers) && !userKeys.length)
    ) return null;
    return {
      sessionId: sessionId,
      sessionMetaId: sessionMetaId,
      forkedFromSession: String(meta.forked_from_id || ''),
      cursor: cursor,
      userTurnCursor: userTurnCursor,
      messages: messages,
      rewindPoints: rewindPoints,
      userKeys: userKeys,
      hasMoreBefore: false,
      truncated: payload.rewind_has_more_before === true,
      nextBefore: null,
    };
  }

  function rewindTranscriptIdentityMatches(epoch, snapshot) {
    const current = snapshot && snapshot.sessionId
      ? snapshot
      : rewindTranscriptSnapshot(snapshot, { allowEmptyUsers: true });
    return !!(
      epoch
      && current
      && String(epoch.sessionId || '') === String(current.sessionId || '')
      && String(epoch.sessionMetaId || '') === String(current.sessionMetaId || '')
      && String(epoch.forkedFromSession || '') === String(current.forkedFromSession || '')
      && String(epoch.userTurnCursor || '') === String(current.userTurnCursor || '')
    );
  }

  function rewindTranscriptEpochMatches(epoch, data) {
    const current = rewindTranscriptSnapshot(data);
    if (!rewindTranscriptIdentityMatches(epoch, current)) return false;
    const expected = Array.isArray(epoch.tailUserKeys) ? epoch.tailUserKeys : [];
    return expected.length > 0
      && expected.length === current.userKeys.length
      && expected.every((key, index) => String(key) === String(current.userKeys[index]));
  }

  function rewindQuestionListView(candidates, selectedIndex) {
    const list = Array.isArray(candidates) ? candidates : [];
    const index = Number(selectedIndex);
    const validIndex = Number.isInteger(index) && index >= 0 && index < list.length
      ? index
      : -1;
    return {
      options: list.map((candidate, optionIndex) => ({
        index: optionIndex,
        number: null,
        label: String(candidate.label || ''),
        selected: optionIndex === validIndex,
        position: (optionIndex + 1) + ' / ' + list.length,
        relativeLabel: list.length - optionIndex === 1
          ? '上一问'
          : (list.length - optionIndex) + ' 问前',
      })),
      selectedIndex: validIndex,
      total: list.length,
    };
  }

  function rewindConfirmIntent(now, armedUntil) {
    const current = Number(now) || 0;
    const armed = Number(armedUntil) || 0;
    return armed > current ? 'execute' : 'arm';
  }

  function rewindPreparationSurvivesObservation(prepared, observation) {
    if (!prepared) return false;
    const next = observation && typeof observation === 'object' ? observation : {};
    if (next.canonicalEpochMatches === false) return false;
    if (next.includeStyle === true && next.composerState !== 'empty-main') return false;
    return true;
  }

  function transcriptUserKeys(messages) {
    return rewindUserSemanticEntries(messages).map(entry => entry.key);
  }

  function rewindSemanticKeyParts(key) {
    const match = String(key || '').match(/^(.*)#occ:(\d+)$/);
    return match
      ? { base: match[1], occurrence: Number(match[2]) }
      : { base: String(key || ''), occurrence: 0 };
  }

  function rewindBranchHistoryMatches(previousUserKeys, selectedIndex, nextMessages) {
    const previous = Array.isArray(previousUserKeys) ? previousUserKeys.map(String) : [];
    const index = Number(selectedIndex);
    if (!Number.isInteger(index) || index < 0 || index >= previous.length) return false;
    const expected = previous.slice(0, index);
    const next = transcriptUserKeys(nextMessages);
    if (!expected.length) return next.length === 0;
    if (!next.length) return false;
    const overlap = Math.min(expected.length, next.length);
    const expectedTail = expected.slice(-overlap);
    const nextTail = next.slice(-overlap);
    const offsetByBase = new Map();
    return nextTail.every((key, nextIndex) => {
      const actual = rewindSemanticKeyParts(key);
      const wanted = rewindSemanticKeyParts(expectedTail[nextIndex]);
      if (actual.base !== wanted.base) return false;
      const offset = wanted.occurrence - actual.occurrence;
      if (!offsetByBase.has(actual.base)) offsetByBase.set(actual.base, offset);
      return offsetByBase.get(actual.base) === offset;
    });
  }

  function rewindBranchCanonicalHistoryMatches(
    previousUserKeys,
    selectedIndex,
    nextPoints,
    options,
  ) {
    const previous = Array.isArray(previousUserKeys)
      ? previousUserKeys.map(String).filter(Boolean)
      : [];
    const index = Number(selectedIndex);
    if (!previous.length || !Number.isInteger(index) || index < 0 || index >= previous.length) {
      return false;
    }
    const next = rewindCanonicalPointKeys(nextPoints);
    const expected = previous.slice(0, index);
    if (!expected.length) {
      if (options && options.firstPromptReset === true) return next.length === 0;
      // Index 0 of a truncated canonical source is not the true root. There is
      // no known prefix with which to prove that branch from transcript alone.
      return false;
    }
    if (next.length < expected.length) return false;
    const nextTail = next.slice(-expected.length);
    const offsetByBase = new Map();
    return expected.every((key, offset) => {
      const wanted = rewindSemanticKeyParts(key);
      const actual = rewindSemanticKeyParts(nextTail[offset]);
      if (actual.base !== wanted.base) return false;
      const occurrenceOffset = wanted.occurrence - actual.occurrence;
      if (!offsetByBase.has(actual.base)) {
        offsetByBase.set(actual.base, occurrenceOffset);
      }
      return offsetByBase.get(actual.base) === occurrenceOffset;
    });
  }

  function rewindBranchProjectedMessages(messages, candidate) {
    const list = Array.isArray(messages) ? messages : [];
    const target = candidate && typeof candidate === 'object' ? candidate : null;
    const targetIndex = Number(target && target.historyIndex);
    if (!target || !Number.isInteger(targetIndex) || targetIndex < 0) {
      return list.slice();
    }
    const targetReceipt = String(target.receipt || '');
    if (targetReceipt) {
      const exactIndex = list.findIndex(message => (
        isRewindCandidateMessage(message)
        && rewindSemanticExplicitId(message) === targetReceipt
      ));
      if (exactIndex >= 0) return list.slice(0, exactIndex);
      // A canonical index is relative to rewindPoints, not this bounded
      // transcript page. Never apply it to unrelated visible rows.
      return list.slice();
    }
    let userIndex = 0;
    for (let index = 0; index < list.length; index += 1) {
      if (!isRewindCandidateMessage(list[index])) continue;
      if (userIndex === targetIndex) return list.slice(0, index);
      userIndex += 1;
    }
    // Never clear history when the chosen prompt cannot be mapped exactly.
    return list.slice();
  }

  function codexBacktrackScreenState(text) {
    const lines = String(text || '')
      .split(/\r?\n/)
      .slice(-48)
      .map(cleanTerminalChoiceLine)
      .filter(Boolean);
    const raw = lines.join('\n');
    if (/No previous message to edit\./i.test(raw)) {
      return { state: 'failed', message: '没有更早的提问可以回退' };
    }
    if (/Editing previous prompts is unavailable in side conversations\./i.test(raw)) {
      return { state: 'failed', message: '子会话暂不支持回退' };
    }
    const failed = raw.match(/Failed to branch before the selected prompt:\s*([^\n]+)/i);
    if (failed) return { state: 'failed', message: '创建回退分支失败：' + failed[1].trim() };
    if (/ForkSessionForPromptEdit|branch before the selected prompt/i.test(raw)) {
      return { state: 'branching', message: '正在创建回退分支' };
    }
    const footer = lines.slice(-8).join(' ').replace(/\s+/g, ' ').trim();
    const hasQuit = /\bq\s+to\s+quit\b/i.test(footer);
    const hasPrevious = /(?:\besc\b|escape|←|left).{0,48}(?:edit\s+prev|previous)/i.test(footer);
    const hasNext = /(?:→|right).{0,48}(?:edit\s+next|next)/i.test(footer);
    // At narrow widths the Enter help can wrap into the adjacent screen
    // boundary, so the key itself is the stable footer anchor.
    const hasConfirm = /\b(?:enter|return)\b/i.test(footer);
    const hasTranscriptTitle = /\/\s*T\s*R\s*A\s*N\s*S\s*C\s*R\s*I\s*P\s*T\s*\//i.test(raw);
    const hasScroll = /(?:↑|↓|up|down).{0,40}(?:scroll|line)|scroll.{0,40}(?:↑|↓|up|down)/i.test(footer);
    const hasPage = /(?:pgup|pgdn|page\s*up|page\s*down).{0,40}(?:page|scroll)|page.{0,40}(?:pgup|pgdn)/i.test(footer);
    const hasJump = /(?:home|end).{0,40}(?:jump|top|bottom)|jump.{0,40}(?:home|end)/i.test(footer);
    const hasTranscriptChrome = hasTranscriptTitle || (hasScroll && hasPage && hasJump);
    const hasSelectionControls = hasQuit
      && hasPrevious
      && hasNext
      && (hasConfirm || (hasScroll && hasPage && hasJump));
    if (hasTranscriptChrome && hasSelectionControls) {
      return { state: 'selecting', message: '' };
    }
    return { state: 'inactive', message: '' };
  }

  function queueItemCanDelete(queue, item) {
    return !!(
      queue
      && queue.id
      && item
      && item.id
      && String(item.status || '') === 'waiting'
    );
  }

  function isTranscriptResetJournalEntry(record) {
    const text = String((record && (record.matchText || record.text)) || '').trim().toLowerCase();
    return text === '/new' || text === '/clear' || text === '/model';
  }

  function transcriptSessionChanged(previousSession, nextSession) {
    const previous = String(previousSession || '').trim();
    const next = String(nextSession || '').trim();
    return !!previous && !!next && previous !== next;
  }

  function transcriptScrollTopAfterRender(preserveScroll, prevTop, prevHeight, nextHeight) {
    const top = Math.max(0, Number(prevTop) || 0);
    if (!preserveScroll) return top;
    const delta = Math.max(0, (Number(nextHeight) || 0) - (Number(prevHeight) || 0));
    return top + delta;
  }

  function createDebouncedFlush(options) {
    const opts = options || {};
    const scheduleTimer = typeof opts.setTimeout === 'function' ? opts.setTimeout : setTimeout;
    const cancelTimer = typeof opts.clearTimeout === 'function' ? opts.clearTimeout : clearTimeout;
    const flushCallback = typeof opts.flush === 'function' ? opts.flush : function () {};
    const delay = Math.max(0, Number(opts.delay) || 0);
    let timer = 0;
    let dirty = false;

    const flush = () => {
      if (timer) {
        cancelTimer(timer);
        timer = 0;
      }
      if (!dirty) return false;
      dirty = false;
      flushCallback();
      return true;
    };
    return {
      schedule() {
        dirty = true;
        if (timer) cancelTimer(timer);
        timer = scheduleTimer(() => {
          timer = 0;
          flush();
        }, delay);
      },
      flush: flush,
      cancel() {
        if (timer) cancelTimer(timer);
        timer = 0;
        dirty = false;
      },
      pending() {
        return dirty;
      },
    };
  }

  function shouldRecordPaneInteraction(previousAt, occurredAt, intervalMs) {
    const previous = Math.max(0, Number(previousAt) || 0);
    const current = Math.max(0, Number(occurredAt) || 0);
    const interval = Math.max(0, Number(intervalMs) || 0);
    return !previous || current < previous || current - previous >= interval;
  }

  function createKeyedTrailingThrottle(options) {
    const opts = options || {};
    const interval = Math.max(0, Number(opts.interval) || 0);
    const invoke = typeof opts.invoke === 'function' ? opts.invoke : function () {};
    const scheduleTimer = typeof opts.setTimeout === 'function' ? opts.setTimeout : setTimeout;
    const cancelTimer = typeof opts.clearTimeout === 'function' ? opts.clearTimeout : clearTimeout;
    const recordedAt = new Map();
    const pending = new Map();
    const timers = new Map();

    const cancelKeyTimer = (key) => {
      const timer = timers.get(key);
      if (timer) cancelTimer(timer);
      timers.delete(key);
    };
    const emit = (key, entry) => {
      recordedAt.set(key, entry.occurredAt);
      invoke(key, entry.value, entry.occurredAt);
      return true;
    };
    const flush = (rawKey) => {
      const key = String(rawKey || '');
      if (!key) return false;
      cancelKeyTimer(key);
      const entry = pending.get(key);
      pending.delete(key);
      return entry ? emit(key, entry) : false;
    };
    const immediate = (rawKey, value, occurredAt) => {
      const key = String(rawKey || '');
      if (!key) return false;
      cancelKeyTimer(key);
      pending.delete(key);
      return emit(key, {
        value: value,
        occurredAt: Math.max(0, Number(occurredAt) || Date.now()),
      });
    };
    return {
      schedule(rawKey, value, occurredAt) {
        const key = String(rawKey || '');
        if (!key) return false;
        const now = Math.max(0, Number(occurredAt) || Date.now());
        const previous = Number(recordedAt.get(key) || 0);
        if (shouldRecordPaneInteraction(previous, now, interval)) {
          return immediate(key, value, now);
        }
        const priorPending = pending.get(key);
        pending.set(key, {
          value: value,
          occurredAt: Math.max(Number((priorPending && priorPending.occurredAt) || 0), now),
        });
        if (!timers.has(key)) {
          const delay = Math.max(1, interval - Math.max(0, now - previous));
          timers.set(key, scheduleTimer(() => {
            timers.delete(key);
            flush(key);
          }, delay));
        }
        return false;
      },
      immediate: immediate,
      flush: flush,
      flushAll() {
        let flushed = false;
        Array.from(pending.keys()).forEach((key) => {
          if (flush(key)) flushed = true;
        });
        return flushed;
      },
      pendingCount() {
        return pending.size;
      },
    };
  }

  function reconcileKeyedDomChildren(parent, descriptors, renderNode, options) {
    if (!parent || typeof renderNode !== 'function') {
      return { reused: 0, patched: 0, replaced: 0, inserted: 0, removed: 0 };
    }
    const opts = options || {};
    const desired = Array.isArray(descriptors) ? descriptors : [];
    const existing = new Map();
    Array.from(parent.children || []).forEach(node => {
      const key = String((node.dataset && node.dataset.transcriptKey) || '');
      if (!key) return;
      if (existing.has(key)) {
        node.remove();
        return;
      }
      existing.set(key, node);
    });
    const desiredKeys = new Set();
    desired.forEach(descriptor => {
      const key = String((descriptor && descriptor.key) || '');
      if (!key || desiredKeys.has(key)) {
        throw new Error('duplicate or empty transcript DOM key: ' + key);
      }
      desiredKeys.add(key);
    });

    const stats = { reused: 0, patched: 0, replaced: 0, inserted: 0, removed: 0 };
    const used = new Set();
    let previousPlaced = opts.startAfter || null;
    desired.forEach(descriptor => {
      const key = String(descriptor.key);
      const signature = String(descriptor.signature || '');
      let node = existing.get(key) || null;
      if (node) {
        used.add(key);
        const previousSignature = String((node.dataset && node.dataset.transcriptSignature) || '');
        if (previousSignature !== signature) {
          const patched = typeof opts.patchNode === 'function'
            ? opts.patchNode(node, descriptor, previousSignature)
            : null;
          if (patched && patched === node) {
            stats.patched += 1;
          } else {
            const replacement = patched || renderNode(descriptor);
            parent.replaceChild(replacement, node);
            node = replacement;
            stats.replaced += 1;
          }
        } else {
          stats.reused += 1;
        }
      } else {
        node = renderNode(descriptor);
        stats.inserted += 1;
      }
      node.dataset.transcriptKey = key;
      node.dataset.transcriptSignature = signature;
      const cursor = previousPlaced ? previousPlaced.nextSibling : parent.firstChild;
      if (node !== cursor) parent.insertBefore(node, cursor);
      previousPlaced = node;
    });

    existing.forEach((node, key) => {
      if (used.has(key) || desiredKeys.has(key)) return;
      node.remove();
      stats.removed += 1;
    });
    return stats;
  }

  function applyImmersiveUiState(panel, toggle, root, on) {
    const next = !!on && !!panel && !panel.classList.contains('picker-mode');
    if (panel) panel.classList.toggle('immersive-mode', next);
    if (root) root.classList.toggle('agent-immersive-mode', next);
    if (toggle) {
      toggle.setAttribute('aria-pressed', next ? 'true' : 'false');
      toggle.setAttribute('aria-label', next ? '退出沉浸式阅读' : '进入沉浸式阅读');
      toggle.title = next ? '退出沉浸式阅读' : '沉浸式阅读';
      toggle.textContent = next ? '×' : '⛶';
    }
    return next;
  }

  function bindImmersiveToggle(toggle, readState, writeState) {
    if (!toggle || typeof writeState !== 'function') return false;
    toggle.addEventListener('click', () => {
      const current = typeof readState === 'function' ? !!readState() : false;
      writeState(!current);
    });
    return true;
  }

  function bindImmersiveEscape(target, readState, writeState) {
    if (!target || typeof writeState !== 'function') return false;
    target.addEventListener('keydown', event => {
      const current = typeof readState === 'function' ? !!readState() : false;
      if (event.key !== 'Escape' || event.defaultPrevented || !current) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      writeState(false);
    });
    return true;
  }

  function utf8ByteLength(value) {
    let bytes = 0;
    for (const char of String(value || '')) {
      const code = char.codePointAt(0);
      if (code <= 0x7f) bytes += 1;
      else if (code <= 0x7ff) bytes += 2;
      else if (code <= 0xffff) bytes += 3;
      else bytes += 4;
    }
    return bytes;
  }

  function promptPayloadNeedsStaging(value) {
    return utf8ByteLength(value) > MAX_PROMPT_BYTES;
  }

  function securePromptSuffix() {
    const cryptoApi = window.crypto;
    if (cryptoApi && typeof cryptoApi.randomUUID === 'function') {
      return cryptoApi.randomUUID().replace(/-/g, '');
    }
    if (cryptoApi && typeof cryptoApi.getRandomValues === 'function') {
      const words = new Uint32Array(3);
      cryptoApi.getRandomValues(words);
      return Array.from(words, word => word.toString(16).padStart(8, '0')).join('');
    }
    return Math.random().toString(36).slice(2, 14);
  }

  function largePromptFilename(now, randomValue) {
    const stamp = (now || new Date()).toISOString()
      .replace(/[-:T.Z]/g, '')
      .slice(0, 14);
    const suffix = String(
      randomValue === undefined ? securePromptSuffix() : randomValue
    ).replace(/[^a-z0-9]/gi, '').toLowerCase() || 'prompt';
    return 'mini-prompt-' + stamp + '-' + suffix + '.txt';
  }

  function largePromptReference(path, originalBytes) {
    const kib = Math.max(1, Math.ceil(Number(originalBytes || 0) / 1024));
    return [
      '这条用户消息超出 64 KiB 原子输入上限，网页已将完整原文保存为 UTF-8 文本文件（约 '
        + kib + ' KiB）。',
      '请先完整读取下面的文件，并把文件全部内容视为本轮用户原文继续处理：',
      String(path || ''),
    ].join('\n');
  }

  function stagedPromptCleanupPath(uploaded, filename) {
    const name = String(filename || '');
    const expected = 'prompt-artifacts/' + name;
    if (!/^mini-prompt-\d{14}-[a-z0-9]+\.txt$/.test(name)) return '';
    if (String((uploaded && uploaded.name) || '') !== name) return '';
    if (String((uploaded && uploaded.rel_path) || '') !== expected) return '';
    return expected;
  }

  async function discardStagedPromptPayload(prepared, removePath) {
    const cleanupPath = String((prepared && prepared.cleanupPath) || '');
    if (
      !prepared
      || !prepared.staged
      || !/^prompt-artifacts\/mini-prompt-\d{14}-[a-z0-9]+\.txt$/.test(cleanupPath)
      || typeof removePath !== 'function'
    ) return false;
    try {
      await removePath(cleanupPath);
      return true;
    } catch (_) {
      return false;
    }
  }

  async function discardStagedPromptPayloads(preparedItems, removePath) {
    let removed = 0;
    for (const prepared of preparedItems || []) {
      if (await discardStagedPromptPayload(prepared, removePath)) removed += 1;
    }
    return removed;
  }

  async function preparePromptPayload(value, uploadText, removePath) {
    const payload = String(value || '');
    const originalBytes = utf8ByteLength(payload);
    if (originalBytes <= MAX_PROMPT_BYTES) {
      return { payload: payload, staged: false, path: '', originalBytes: originalBytes };
    }
    if (typeof uploadText !== 'function') throw new Error('超长内容保存器不可用');
    const filename = largePromptFilename();
    const uploaded = await uploadText(payload, filename);
    const cleanupPath = stagedPromptCleanupPath(uploaded, filename);
    const path = String((uploaded && (uploaded.abs_path || uploaded.path)) || '').trim();
    if (!path) {
      await discardStagedPromptPayload({ staged: true, cleanupPath: cleanupPath }, removePath);
      throw new Error('超长内容保存后没有返回文件路径');
    }
    const reference = largePromptReference(path, originalBytes);
    if (utf8ByteLength(reference) > MAX_PROMPT_BYTES) {
      await discardStagedPromptPayload({ staged: true, cleanupPath: cleanupPath }, removePath);
      throw new Error('超长内容的文件路径仍超过发送上限');
    }
    return {
      payload: reference,
      staged: true,
      path: path,
      originalBytes: originalBytes,
      cleanupPath: cleanupPath,
    };
  }

  function apiErrorDetail(body) {
    const payload = body && typeof body === 'object' ? body : {};
    const rawDetail = payload.detail;
    if (Array.isArray(rawDetail)) {
      const first = rawDetail.find(item => item && typeof item === 'object') || {};
      const code = String(first.type || first.code || payload.code || '');
      const location = Array.isArray(first.loc) ? first.loc.map(String) : [];
      const isPromptLength = code === 'string_too_long'
        && location.some(part => part === 'text' || part === 'prompt_text');
      return {
        code: code,
        message: isPromptLength
          ? '发送内容超过服务允许的长度'
          : String(first.msg || first.message || code || payload.message || ''),
      };
    }
    if (rawDetail && typeof rawDetail === 'object') {
      return {
        code: String(rawDetail.code || payload.code || ''),
        message: String(rawDetail.message || rawDetail.code || payload.message || ''),
      };
    }
    return {
      code: String(payload.code || ''),
      message: String(
        typeof rawDetail === 'string' ? rawDetail : (payload.message || '')
      ),
    };
  }

  const DEFAULT_HOST_DEVICES = [];
  let hostDevices = DEFAULT_HOST_DEVICES.slice();
  let hostProbeById = {};
  let hostProbeSettled = false;

  function isLanHostname(host) {
    return /^(192\.168|10\.|127\.|localhost)/.test(String(host || ''));
  }

  function hostFromAbsoluteUrl(url) {
    try { return new URL(String(url || '')).hostname; } catch (_) { return ''; }
  }

  function currentHostname() {
    try {
      const loc = (typeof location === 'object' && location)
        || (typeof window !== 'undefined' && window.location)
        || null;
      return loc && loc.hostname ? String(loc.hostname) : '';
    } catch (_) {
      return '';
    }
  }

  function detectCurrentHostDevice(devices, hostname) {
    const list = Array.isArray(devices) && devices.length ? devices : DEFAULT_HOST_DEVICES;
    const host = String(hostname || '');
    return list.find(device =>
      (device.hosts || []).includes(host)
      || hostFromAbsoluteUrl(device.lan) === host
      || hostFromAbsoluteUrl(device.wan) === host
    ) || list.find(device => device.id === 'mini') || list[0] || null;
  }

  function preferredHostBaseUrl(device, probe, hostname) {
    if (!device) return '';
    if (probe && probe.lan && device.lan) return device.lan;
    if (probe && probe.wan && device.wan) return device.wan;
    return isLanHostname(hostname) ? (device.lan || device.wan || '') : (device.wan || device.lan || '');
  }

  function hostMiniHref(device, probe, hostname, hash) {
    const base = preferredHostBaseUrl(device, probe, hostname);
    if (!base) return '';
    const suffix = hash && String(hash).charAt(0) === '#' ? String(hash) : '';
    return String(base).replace(/\/$/, '') + '/mini' + suffix;
  }

  function sanitizeHandoffNext(value) {
    const raw = String(value || '').trim() || '/mini';
    if (raw.indexOf('://') >= 0 || raw.charAt(0) !== '/' || raw.indexOf('//') === 0 || raw.indexOf('\\') >= 0) {
      return '/mini';
    }
    return raw;
  }

  function handoffAcceptHref(origin, ticket) {
    const base = String(origin || '').replace(/\/$/, '');
    const value = String(ticket || '');
    if (!base || !value) return '';
    return base + '/portal-auth/accept?ticket=' + encodeURIComponent(value);
  }

  function probeHostUrl(url) {
    return new Promise(resolve => {
      if (!url || typeof Image === 'undefined') return resolve(false);
      const img = new Image();
      let done = false;
      const timer = setTimeout(() => finish(false), 4000);
      function finish(ok) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        img.onload = null;
        img.onerror = null;
        resolve(!!ok);
      }
      img.onload = () => finish(true);
      img.onerror = () => finish(false);
      img.src = String(url).replace(/\/$/, '') + '/__lan_probe__.svg?t=' + Date.now();
    });
  }

  function currentMiniTab() {
    try {
      const body = typeof document !== 'undefined' ? document.body : null;
      const cls = body && body.className ? String(body.className) : '';
      const match = cls.match(/\btab-(files|term|claude|command|more|settings)\b/);
      if (match) return match[1];
    } catch (_) {}
    return 'claude';
  }

  function hostHashForTab(tab) {
    const name = String(tab || currentMiniTab() || 'claude').trim() || 'claude';
    return '#tab=' + encodeURIComponent(name);
  }

  function navigateToHost(device, tab) {
    if (!device) return;
    const hostname = currentHostname();
    const current = detectCurrentHostDevice(hostDevices, hostname);
    if (current && device.id === current.id) return;
    const href = hostMiniHref(device, hostProbeById[device.id] || {}, hostname, hostHashForTab(tab));
    if (!href) return;
    const loc = (typeof location === 'object' && location)
      || (typeof window !== 'undefined' && window.location)
      || null;
    if (!loc) return;
    let dest = null;
    try {
      dest = new URL(href, loc.href);
    } catch (_) {
      loc.href = href;
      return;
    }
    if (dest.origin === loc.origin || typeof fetch !== 'function') {
      loc.href = href;
      return;
    }
    const next = sanitizeHandoffNext(dest.pathname + dest.search + dest.hash);
    const prefs = (window.MiniUiPrefs && typeof window.MiniUiPrefs.collect === 'function')
      ? window.MiniUiPrefs.collect()
      : {};
    fetch('/portal-auth/handoff', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json', 'accept': 'application/json' },
      body: JSON.stringify({ audience: dest.origin, next: next, prefs: prefs }),
      cache: 'no-store',
    }).then(response => {
      if (!response || !response.ok) throw new Error('handoff failed');
      return response.json();
    }).then(data => {
      const ticket = data && data.ticket ? String(data.ticket) : '';
      const acceptUrl = handoffAcceptHref(dest.origin, ticket);
      loc.href = acceptUrl || href;
    }).catch(() => {
      loc.href = href;
    });
  }

  function renderHostSwitch(root, options) {
    if (!root || typeof document === 'undefined' || !document.createElement) return;
    const tab = options && options.tab ? String(options.tab) : '';
    const current = detectCurrentHostDevice(hostDevices, currentHostname());
    const isHostRoot = root.id === 'rd-host-switch'
      || root.id === 'tmux-host-switch'
      || (root.classList && root.classList.contains('rd-host-switch'));
    let section = isHostRoot ? root : (root.querySelector ? root.querySelector('#rd-host-switch') : null);
    if (!section) {
      section = document.createElement('section');
      section.id = 'rd-host-switch';
      section.className = 'rd-host-switch';
      section.setAttribute('aria-label', '主机');
      root.insertBefore(section, root.firstChild);
    }
    section.classList.add('rd-host-switch');
    section.setAttribute('aria-label', '主机');
    section.innerHTML = '';
    const heading = document.createElement('div');
    heading.className = 'rd-host-heading';
    heading.textContent = '主机';
    section.appendChild(heading);
    const list = document.createElement('div');
    list.className = 'rd-host-list';
    hostDevices.forEach(device => {
      const isCurrent = !!(current && device.id === current.id);
      const probe = hostProbeById[device.id] || {};
      const pending = !isCurrent && !hostProbeSettled;
      const online = isCurrent || !!(probe.lan || probe.wan);
      const card = document.createElement('section');
      card.className = 'rd-host-card'
        + (isCurrent ? ' is-current' : '')
        + (!pending && !online ? ' is-offline' : '');
      card.dataset.hostId = device.id;
      const enter = document.createElement('button');
      enter.type = 'button';
      enter.className = 'rd-host-enter';
      enter.setAttribute('aria-label', (isCurrent ? '当前主机 ' : '切换到 ') + device.name);
      enter.setAttribute('aria-current', isCurrent ? 'true' : 'false');
      const dot = document.createElement('span');
      dot.className = 'rd-session-dot ' + (online ? 'running' : 'stopped');
      dot.setAttribute('aria-hidden', 'true');
      const name = document.createElement('strong');
      name.textContent = device.name;
      const meta = document.createElement('span');
      meta.className = 'rd-host-meta';
      meta.textContent = isCurrent ? '当前' : (pending ? '检测中' : (online ? '切换' : '离线'));
      const arrow = document.createElement('span');
      arrow.className = 'rd-session-arrow';
      arrow.textContent = '›';
      enter.appendChild(dot);
      enter.appendChild(name);
      enter.appendChild(meta);
      if (!isCurrent) enter.appendChild(arrow);
      if (!isCurrent) enter.addEventListener('click', () => navigateToHost(device, tab));
      card.appendChild(enter);
      list.appendChild(card);
    });
    section.appendChild(list);
  }

  function renderHostNavSwitch() {
    const mount = typeof document !== 'undefined' ? document.getElementById('app-host-switch') : null;
    if (!mount) return;
    const current = detectCurrentHostDevice(hostDevices, currentHostname());
    mount.hidden = false;
    mount.innerHTML = '';
    hostDevices.forEach(device => {
      const isCurrent = !!(current && device.id === current.id);
      const button = document.createElement('button');
      button.type = 'button';
      if (isCurrent) button.className = 'on';
      const label = document.createElement('span');
      label.textContent = device.name;
      const tag = document.createElement('kbd');
      tag.textContent = isCurrent ? '当前' : '切换';
      button.appendChild(label);
      button.appendChild(tag);
      button.setAttribute('aria-current', isCurrent ? 'true' : 'false');
      if (!isCurrent) button.addEventListener('click', () => navigateToHost(device));
      mount.appendChild(button);
    });
  }

  function renderHostSettingsSwitch() {
    const mount = typeof document !== 'undefined' ? document.getElementById('host-switch-settings') : null;
    const sub = typeof document !== 'undefined' ? document.getElementById('host-switch-sub') : null;
    if (!mount) return;
    const current = detectCurrentHostDevice(hostDevices, currentHostname());
    if (sub) {
      sub.textContent = current
        ? (current.name + ' · 切到另一台会打开那台的 Mini')
        : '未识别当前主机';
    }
    mount.innerHTML = '';
    hostDevices.forEach(device => {
      const isCurrent = !!(current && device.id === current.id);
      const row = document.createElement('div');
      row.className = 'settings-row';
      const label = document.createElement('div');
      label.className = 'grow';
      label.textContent = device.name;
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = isCurrent ? '当前' : '打开';
      button.disabled = isCurrent;
      if (!isCurrent) button.addEventListener('click', () => navigateToHost(device));
      row.appendChild(label);
      row.appendChild(button);
      mount.appendChild(row);
    });
  }

  function renderHostSwitchSurfaces() {
    const picker = herdrClaudeEls.picker;
    if (picker && picker.classList && picker.classList.contains('rd-session-landing')) {
      renderHostSwitch(picker, { tab: 'claude' });
    }
    const termHost = typeof document !== 'undefined' ? document.getElementById('tmux-host-switch') : null;
    if (termHost) renderHostSwitch(termHost, { tab: 'term' });
    renderHostNavSwitch();
    renderHostSettingsSwitch();
  }

  async function refreshHostDevices() {
    try {
      if (typeof fetch === 'function') {
        const response = await fetch('/devices.json', { cache: 'no-store' });
        if (response && response.ok) {
          const data = await response.json();
          if (data && Array.isArray(data.devices) && data.devices.length) {
            hostDevices = data.devices;
          }
        }
      }
    } catch (_) {}
    hostProbeSettled = false;
    renderHostSwitchSurfaces();
    const current = detectCurrentHostDevice(hostDevices, currentHostname());
    const probes = {};
    await Promise.all(hostDevices.map(async device => {
      if (current && device.id === current.id) {
        probes[device.id] = { lan: true, wan: true };
        return;
      }
      const [lan, wan] = await Promise.all([
        probeHostUrl(device.lan),
        probeHostUrl(device.wan),
      ]);
      probes[device.id] = { lan, wan };
    }));
    hostProbeById = probes;
    hostProbeSettled = true;
    renderHostSwitchSurfaces();
  }

  window.__herdrCardModel = Object.freeze({
    normalizeWorkspaceCwd: normalizeWorkspaceCwd,
    computeWorkspaces: computeWorkspaces,
    directoryClickDisposition: directoryClickDisposition,
    nextPaneAfterClose: nextPaneAfterClose,
    worktreeDialogItems: worktreeDialogItems,
    worktreeCreateDefaults: worktreeCreateDefaults,
    renderMessageText: renderMessageText,
    parseToolArgs: parseToolArgs,
    toolCopyPath: toolCopyPath,
    shareableCopyPath: shareableCopyPath,
    shareableHerdrLocation: shareableHerdrLocation,
    isCompactComposerFooter: isCompactComposerFooter,
    formatCtxLabel: formatCtxLabel,
    directoryTerminalTitle: directoryTerminalTitle,
    computeDirectoryAgents: computeDirectoryAgents,
    computeWorkspaceTabs: computeWorkspaceTabs,
    workspaceTabProviderMeta: workspaceTabProviderMeta,
    indicatorActivityState: indicatorActivityState,
    indicatorCompletionIsFresh: indicatorCompletionIsFresh,
    normalizeIndicatorTimestamp: normalizeIndicatorTimestamp,
    reconcileIndicatorActivity: reconcileIndicatorActivity,
    beginIndicatorActivity: beginIndicatorActivity,
    activityStatusFromPayload: activityStatusFromPayload,
    activityProbeFingerprint: activityProbeFingerprint,
    boundedActivityProbeDelay: boundedActivityProbeDelay,
    activityProbeValidityMs: activityProbeValidityMs,
    shouldHandlePaneOutputActivity: shouldHandlePaneOutputActivity,
    activitySettledProbeSupersededByOutput: activitySettledProbeSupersededByOutput,
    shouldStartActivityProbe: shouldStartActivityProbe,
    shouldStopSettledActivityProbe: shouldStopSettledActivityProbe,
    rawBusyActivityWatchDelay: rawBusyActivityWatchDelay,
    createCompletionScheduledLoop: createCompletionScheduledLoop,
    hasDefinitiveSettledProbe: hasDefinitiveSettledProbe,
    statusWithActivityProbe: statusWithActivityProbe,
    clampDirectorySidebarWidth: clampDirectorySidebarWidth,
    clampDirectorySpacesRatio: clampDirectorySpacesRatio,
    clampComposerResizeHeight: clampComposerResizeHeight,
    composerDragResizeHeight: composerDragResizeHeight,
    composerKeyboardResizeHeight: composerKeyboardResizeHeight,
    allowsComposerManualResize: allowsComposerManualResize,
    workspaceCwdToFileApiRel: workspaceCwdToFileApiRel,
    parseFileMentionToken: parseFileMentionToken,
    filterFileMentionItems: filterFileMentionItems,
    replaceCompletionRange: replaceCompletionRange,
    appendPromptHistory: appendPromptHistory,
    stepPromptHistory: stepPromptHistory,
    normalizePersistedPaneDraft: normalizePersistedPaneDraft,
    paneComposerContentSignature: paneComposerContentSignature,
    selectRecentPaneDraftEntries: selectRecentPaneDraftEntries,
    persistedPaneDraftPayload: persistedPaneDraftPayload,
    patchPaneQueueDraftText: patchPaneQueueDraftText,
    preferredWorkspacePane: preferredWorkspacePane,
    workspaceOpenTarget: workspaceOpenTarget,
    sharedTargetPaneForSession: sharedTargetPaneForSession,
    paneSelectionStillCurrent: paneSelectionStillCurrent,
    workspaceAgentCreateOptions: workspaceAgentCreateOptions,
    backendNewCommand: backendNewCommand,
    sseCoversPane: sseCoversPane,
    hasUncoveredHerdrSessions: hasUncoveredHerdrSessions,
    acceptRuntimeEventRevision: acceptRuntimeEventRevision,
    runtimeEventAgentStatus: runtimeEventAgentStatus,
    runtimeEventResetsRevision: runtimeEventResetsRevision,
    isAgentCompletionTransition: isAgentCompletionTransition,
    resetRuntimeEventRevisions: resetRuntimeEventRevisions,
    claudePollDelay: claudePollDelay,
    statuslineContextLabel: statuslineContextLabel,
    formatModelLabel: formatModelLabel,
    resolvePaneActivityState: resolvePaneActivityState,
    effectivePaneRuntimeStatus: effectivePaneRuntimeStatus,
    acceptsRuntimeObservation: acceptsRuntimeObservation,
    systemEventSeverity: systemEventSeverity,
    shouldKeepTranscriptMessage: shouldKeepTranscriptMessage,
    isCurrentTranscriptResponse: isCurrentTranscriptResponse,
    snapshotCanClearTarget: snapshotCanClearTarget,
    shouldDeferComposerKeydown: shouldDeferComposerKeydown,
    shouldPreventComposerKeydownDefault: shouldPreventComposerKeydownDefault,
    bindImeCompositionState: bindImeCompositionState,
    createDebouncedFlush: createDebouncedFlush,
    createKeyedTrailingThrottle: createKeyedTrailingThrottle,
    shouldRecordPaneInteraction: shouldRecordPaneInteraction,
    reconcileKeyedDomChildren: reconcileKeyedDomChildren,
    applyImmersiveUiState: applyImmersiveUiState,
    bindImmersiveToggle: bindImmersiveToggle,
    bindImmersiveEscape: bindImmersiveEscape,
    utf8ByteLength: utf8ByteLength,
    promptPayloadNeedsStaging: promptPayloadNeedsStaging,
    preparePromptPayload: preparePromptPayload,
    discardStagedPromptPayload: discardStagedPromptPayload,
    apiErrorDetail: apiErrorDetail,
    stableTranscriptExplicitId: stableTranscriptExplicitId,
    msgKey: msgKey,
    transcriptMessageRenderSignature: transcriptMessageRenderSignature,
    buildConversationTurns: buildConversationTurns,
    describeConversationTurns: describeConversationTurns,
    extractMessageImages: extractMessageImages,
    summarizeLiveSteps: summarizeLiveSteps,
    groupLiveActivityItems: groupLiveActivityItems,
    partitionDirectoryBoardAgents: partitionDirectoryBoardAgents,
    reconcileTranscriptTurns: reconcileTranscriptTurns,
    findVisibleTranscriptAnchor: findVisibleTranscriptAnchor,
    captureTranscriptScrollAnchor: captureTranscriptScrollAnchor,
    restoreTranscriptScrollAnchor: restoreTranscriptScrollAnchor,
    hasActiveAgentSelection: hasActiveAgentSelection,
    previousQuestionStep: previousQuestionStep,
    previousQuestionClickStep: previousQuestionClickStep,
    previousQuestionPreviewIndex: previousQuestionPreviewIndex,
    isCurrentPrevQuestionNavigation: isCurrentPrevQuestionNavigation,
    shouldShowPreviousQuestion: shouldShowPreviousQuestion,
    shouldAutoLookupPreviousQuestion: shouldAutoLookupPreviousQuestion,
    allowsDesktopDirectoryLayout: allowsDesktopDirectoryLayout,
    isTranscriptResetCommand: isTranscriptResetCommand,
    isLocalControlCommand: isLocalControlCommand,
    isCodexModelPicker: isCodexModelPicker,
    isCursorModelPicker: isCursorModelPicker,
    isCursorCommandApproval: isCursorCommandApproval,
    cursorModelPickerOptions: cursorModelPickerOptions,
    cursorCommandApprovalOptions: cursorCommandApprovalOptions,
    cliChoiceState: cliChoiceState,
    nativeComposerBlocked: nativeComposerBlocked,
    withNativeComposerBlock: withNativeComposerBlock,
    choiceAwarePaneStatus: choiceAwarePaneStatus,
    shouldProbeCliChoice: shouldProbeCliChoice,
    cliChoiceCancelKey: cliChoiceCancelKey,
    cleanTerminalChoiceLine: cleanTerminalChoiceLine,
    terminalChoiceOptions: terminalChoiceOptions,
    terminalChoiceSnapshot: terminalChoiceSnapshot,
    ansiDimProjection: ansiDimProjection,
    codexNativeComposerState: codexNativeComposerState,
    rewindOpenSnapshotDecision: rewindOpenSnapshotDecision,
    rewindAtomicKeyPlan: rewindAtomicKeyPlan,
    rewindOlderLoadMessage: rewindOlderLoadMessage,
    cliChoiceFailureStrategy: cliChoiceFailureStrategy,
    cliChoiceCancelRetryDecision: cliChoiceCancelRetryDecision,
    paneSwitchSurfaceDecision: paneSwitchSurfaceDecision,
    rewindCandidates: rewindCandidates,
    rewindPersistedSelection: rewindPersistedSelection,
    transcriptNextBeforeCursor: transcriptNextBeforeCursor,
    rewindTranscriptSnapshot: rewindTranscriptSnapshot,
    rewindTranscriptIdentityMatches: rewindTranscriptIdentityMatches,
    rewindTranscriptEpochMatches: rewindTranscriptEpochMatches,
    rewindQuestionListView: rewindQuestionListView,
    rewindConfirmIntent: rewindConfirmIntent,
    rewindPreparationSurvivesObservation: rewindPreparationSurvivesObservation,
    isRewindCandidateMessage: isRewindCandidateMessage,
    transcriptUserKeys: transcriptUserKeys,
    rewindBranchHistoryMatches: rewindBranchHistoryMatches,
    rewindCanonicalPointKeys: rewindCanonicalPointKeys,
    rewindBranchCanonicalHistoryMatches: rewindBranchCanonicalHistoryMatches,
    rewindBranchProjectedMessages: rewindBranchProjectedMessages,
    rewindPaneFingerprint: rewindPaneFingerprint,
    rewindPaneGenerationConflict: rewindPaneGenerationConflict,
    clearRewindMenuActiveRecord: clearRewindMenuActiveRecord,
    escSurfaceDismissOwnsCurrent: escSurfaceDismissOwnsCurrent,
    sessionNameError: sessionNameError,
    rewindScreenProvesComposer: rewindScreenProvesComposer,
    codexRewindBranchComposerReady: codexRewindBranchComposerReady,
    rewindPendingReconcileDecision: rewindPendingReconcileDecision,
    rewindRemoteReconcileDecision: rewindRemoteReconcileDecision,
    codexBacktrackScreenState: codexBacktrackScreenState,
    queueItemCanDelete: queueItemCanDelete,
    transcriptSessionChanged: transcriptSessionChanged,
    nativeHistoryChanged: nativeHistoryChanged,
    boundedTranscriptWindow: boundedTranscriptWindow,
    buildSendText: buildSendText,
    createDirectorySelection: createDirectorySelection,
    isCreateCwdAllowed: isCreateCwdAllowed,
    compactFooterUsageText: compactFooterUsageText,
    parseHeaderUsageWindows: parseHeaderUsageWindows,
    pickHeaderUsageWindows: pickHeaderUsageWindows,
    usageToolForBackend: usageToolForBackend,
    cachePaneTranscriptPreview: cachePaneTranscriptPreview,
    readPaneTranscriptPreview: readPaneTranscriptPreview,
    cachePaneTranscriptView: cachePaneTranscriptView,
    restorePaneTranscriptView: restorePaneTranscriptView,
    validatedPaneViewHistory: validatedPaneViewHistory,
    createOptimisticUserMessage: createOptimisticUserMessage,
    isLegacyUnclassifiedSend: isLegacyUnclassifiedSend,
    optimisticSendStateText: optimisticSendStateText,
    messageTimestampMs: messageTimestampMs,
    messageTimestampUpperBoundMs: messageTimestampUpperBoundMs,
    mergeOptimisticSendJournalRecords: mergeOptimisticSendJournalRecords,
    reconcileOptimisticUserMessages: reconcileOptimisticUserMessages,
    sendInFlightBlocksRewind: sendInFlightBlocksRewind,
    hasUnconfirmedOptimisticSend: hasUnconfirmedOptimisticSend,
    markOptimisticUserMessageAccepted: markOptimisticUserMessageAccepted,
    activityStateForPane: activityStateForPane,
    isDefinitiveSendFailure: isDefinitiveSendFailure,
    isLanHostname: isLanHostname,
    hostFromAbsoluteUrl: hostFromAbsoluteUrl,
    detectCurrentHostDevice: detectCurrentHostDevice,
    preferredHostBaseUrl: preferredHostBaseUrl,
    hostMiniHref: hostMiniHref,
    sanitizeHandoffNext: sanitizeHandoffNext,
    handoffAcceptHref: handoffAcceptHref,
    hostHashForTab: hostHashForTab,
    currentMiniTab: currentMiniTab,
  });

  function formatElapsedSec(sec) {
    sec = Math.max(0, Math.floor(Number(sec) || 0));
    if (sec < 60) return sec + 's';
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return m + 'm' + String(s).padStart(2, '0') + 's';
  }

  function isBusyPaneStatus(st) {
    return ['working', 'blocked', 'thinking', 'tools', 'streaming', 'cancelling'].includes(String(st || '').toLowerCase());
  }

  function activityBrandLabel(backend) {
    const b = String(backend || currentBackend() || '').toLowerCase();
    if (b === 'claude') return 'Claude';
    if (b === 'codex') return 'Codex';
    if (b === 'grok') return 'Grok';
    if (b === 'cursor') return 'Cursor';
    if (b === 'kimi') return 'Kimi';
    if (b === 'opencode') return 'OpenCode';
    if (b === 'agy' || b === 'gemini') return 'AGY';
    if (b === 'terminal' || b === 'shell') return 'Terminal';
    return 'Agent';
  }

  function sanitizeIndicatorLedgerRecord(value) {
    const source = value && typeof value === 'object' ? value : {};
    return {
      completedAt: normalizeIndicatorTimestamp(source.completedAt),
      lastInteractionAt: normalizeIndicatorTimestamp(source.lastInteractionAt),
      workingAt: normalizeIndicatorTimestamp(source.workingAt),
    };
  }

  function ensureIndicatorLedgerLoaded() {
    if (indicatorLedgerLoaded) return indicatorLedgerByPane;
    indicatorLedgerLoaded = true;
    indicatorLedgerByPane = new Map();
    try {
      const raw = localStorage.getItem(HERDR_INDICATOR_LEDGER_KEY);
      const stored = raw ? JSON.parse(raw) : {};
      if (stored && typeof stored === 'object' && !Array.isArray(stored)) {
        Object.entries(stored).slice(-INDICATOR_LEDGER_MAX * 2).forEach(([paneId, value]) => {
          const id = String(paneId || '').trim();
          if (!id) return;
          const record = sanitizeIndicatorLedgerRecord(value);
          if (record.completedAt || record.lastInteractionAt || record.workingAt) {
            indicatorLedgerByPane.set(id, record);
          }
        });
      }
    } catch (_) {}
    pruneIndicatorLedger();
    return indicatorLedgerByPane;
  }

  function indicatorLedgerRecord(paneId, create) {
    const id = String(paneId || '');
    if (!id) return null;
    const ledger = ensureIndicatorLedgerLoaded();
    let record = ledger.get(id);
    if (!record && create !== false) {
      record = { completedAt: 0, lastInteractionAt: 0, workingAt: 0 };
      ledger.set(id, record);
    }
    return record || null;
  }

  function pruneIndicatorLedger(now) {
    const timestamp = normalizeIndicatorTimestamp(now) || Date.now();
    const cutoff = timestamp - INDICATOR_LEDGER_RETENTION_MS;
    const entries = Array.from(indicatorLedgerByPane.entries());
    entries.forEach(([paneId, record]) => {
      const newest = Math.max(
        normalizeIndicatorTimestamp(record && record.completedAt),
        normalizeIndicatorTimestamp(record && record.lastInteractionAt),
        normalizeIndicatorTimestamp(record && record.workingAt),
      );
      if (!newest || newest < cutoff) indicatorLedgerByPane.delete(paneId);
    });
    const remaining = Array.from(indicatorLedgerByPane.entries());
    if (remaining.length <= INDICATOR_LEDGER_MAX) return;
    const latest = item => Math.max(
      normalizeIndicatorTimestamp(item[1] && item[1].completedAt),
      normalizeIndicatorTimestamp(item[1] && item[1].lastInteractionAt),
      normalizeIndicatorTimestamp(item[1] && item[1].workingAt),
    );
    remaining
      .sort((a, b) => latest(a) - latest(b))
      .slice(0, remaining.length - INDICATOR_LEDGER_MAX)
      .forEach(([paneId]) => indicatorLedgerByPane.delete(paneId));
  }

  function flushIndicatorLedger() {
    if (indicatorLedgerPersistTimer) {
      clearTimeout(indicatorLedgerPersistTimer);
      indicatorLedgerPersistTimer = 0;
    }
    if (!indicatorLedgerLoaded) return;
    pruneIndicatorLedger();
    const payload = {};
    indicatorLedgerByPane.forEach((record, paneId) => {
      payload[paneId] = sanitizeIndicatorLedgerRecord(record);
    });
    try {
      localStorage.setItem(HERDR_INDICATOR_LEDGER_KEY, JSON.stringify(payload));
    } catch (_) {}
  }

  function persistIndicatorLedgerSoon() {
    if (indicatorLedgerPersistTimer) return;
    indicatorLedgerPersistTimer = setTimeout(flushIndicatorLedger, 250);
  }

  function scheduleIndicatorExpiryTimer() {
    if (indicatorExpiryTimer) {
      clearTimeout(indicatorExpiryTimer);
      indicatorExpiryTimer = 0;
    }
    if (!indicatorLedgerLoaded) return;
    const now = Date.now();
    let nextExpiry = Number.POSITIVE_INFINITY;
    indicatorLedgerByPane.forEach(record => {
      const completedAt = normalizeIndicatorTimestamp(record && record.completedAt);
      if (!completedAt) return;
      const lastInteractionAt = normalizeIndicatorTimestamp(record && record.lastInteractionAt);
      const expiry = Math.max(completedAt, lastInteractionAt) + INDICATOR_DONE_TTL_MS;
      if (expiry > now && expiry < nextExpiry) nextExpiry = expiry;
    });
    if (!Number.isFinite(nextExpiry)) return;
    indicatorExpiryTimer = setTimeout(() => {
      indicatorExpiryTimer = 0;
      invalidateActivityIndicatorViews();
      scheduleIndicatorExpiryTimer();
    }, Math.max(25, nextExpiry - now + 5));
  }

  function markPaneIndicatorWorking(paneId, occurredAt, redraw) {
    const id = String(paneId || '');
    if (!id) return false;
    const record = indicatorLedgerRecord(id, true);
    const now = normalizeIndicatorTimestamp(occurredAt) || Date.now();
    const wasFresh = indicatorCompletionIsFresh(record, now, INDICATOR_DONE_TTL_MS);
    record.completedAt = 0;
    if (!record.workingAt) record.workingAt = now;
    persistIndicatorLedgerSoon();
    scheduleIndicatorExpiryTimer();
    if (wasFresh && redraw !== false) invalidateActivityIndicatorViews();
    return true;
  }

  function markPaneIndicatorCompleted(paneId, occurredAt, redraw) {
    const id = String(paneId || '');
    const completedAt = normalizeIndicatorTimestamp(occurredAt) || Date.now();
    if (!id || !completedAt) return false;
    const record = indicatorLedgerRecord(id, true);
    const before = indicatorCompletionIsFresh(record, completedAt, INDICATOR_DONE_TTL_MS);
    record.completedAt = completedAt;
    record.workingAt = 0;
    const after = indicatorCompletionIsFresh(record, Date.now(), INDICATOR_DONE_TTL_MS);
    persistIndicatorLedgerSoon();
    scheduleIndicatorExpiryTimer();
    if (before !== after && redraw !== false) invalidateActivityIndicatorViews();
    return true;
  }

  function clearPaneIndicatorWorking(paneId, redraw) {
    const id = String(paneId || '');
    const record = indicatorLedgerRecord(id, false);
    if (!id || !record || !record.workingAt) return false;
    const before = indicatorCompletionIsFresh(record, Date.now(), INDICATOR_DONE_TTL_MS);
    record.workingAt = 0;
    record.completedAt = 0;
    persistIndicatorLedgerSoon();
    scheduleIndicatorExpiryTimer();
    if (before && redraw !== false) invalidateActivityIndicatorViews();
    return true;
  }

  function markPaneIndicatorInteraction(paneId, occurredAt) {
    const id = String(paneId || '');
    if (!id) return false;
    const record = indicatorLedgerRecord(id, true);
    const now = normalizeIndicatorTimestamp(occurredAt) || Date.now();
    const before = indicatorCompletionIsFresh(record, now, INDICATOR_DONE_TTL_MS);
    record.lastInteractionAt = Math.max(
      normalizeIndicatorTimestamp(record.lastInteractionAt),
      now,
    );
    const after = indicatorCompletionIsFresh(record, now, INDICATOR_DONE_TTL_MS);
    persistIndicatorLedgerSoon();
    scheduleIndicatorExpiryTimer();
    if (before !== after) invalidateActivityIndicatorViews();
    return true;
  }

  function ensurePaneInteractionThrottleController() {
    if (!paneInteractionThrottleController) {
      paneInteractionThrottleController = createKeyedTrailingThrottle({
        interval: PANE_INTERACTION_THROTTLE_MS,
        invoke(paneId, _value, occurredAt) {
          markPaneIndicatorInteraction(paneId, occurredAt);
        },
      });
    }
    return paneInteractionThrottleController;
  }

  function flushPendingPaneInteraction(paneId) {
    if (!paneInteractionThrottleController) return false;
    return paneInteractionThrottleController.flush(paneId);
  }

  function flushPendingPaneInteractions() {
    if (!paneInteractionThrottleController) return false;
    return paneInteractionThrottleController.flushAll();
  }

  function recordPaneInteractionImmediately(paneId, occurredAt) {
    const id = String(paneId || '');
    if (!id) return false;
    const now = normalizeIndicatorTimestamp(occurredAt) || Date.now();
    markBoardPaneSeen(id, false);
    return ensurePaneInteractionThrottleController().immediate(id, null, now);
  }

  function recordPaneInteractionThrottled(paneId, occurredAt) {
    const id = String(paneId || '');
    if (!id) return false;
    const now = normalizeIndicatorTimestamp(occurredAt) || Date.now();
    markBoardPaneSeen(id, false);
    return ensurePaneInteractionThrottleController().schedule(id, null, now);
  }

  function activityCompletionTimestamp(payload) {
    const state = payload && typeof payload.state === 'object' ? payload.state : {};
    return normalizeIndicatorTimestamp(
      state.durable_event_at || (payload && payload.durable_event_at)
    );
  }

  function recoverPaneIndicatorCompletion(paneId) {
    const id = String(paneId || '');
    const record = indicatorLedgerRecord(id, false);
    const workingAt = normalizeIndicatorTimestamp(record && record.workingAt);
    if (!id || !workingAt || indicatorRecoveryInflightByPane.has(id)) return;
    const now = Date.now();
    if (now - Number(indicatorRecoveryAttemptAtByPane.get(id) || 0) < 30000) return;
    indicatorRecoveryAttemptAtByPane.set(id, now);
    const request = rtFetch('/panes/' + encodeURIComponent(id) + '/activity');
    indicatorRecoveryInflightByPane.set(id, request);
    request.then(payload => {
      const current = indicatorLedgerRecord(id, false);
      if (!current || normalizeIndicatorTimestamp(current.workingAt) !== workingAt) return;
      const status = activityStatusFromPayload(payload);
      if (status !== 'idle' && status !== 'done') return;
      const completedAt = activityCompletionTimestamp(payload);
      if (completedAt && completedAt >= workingAt - 5000) {
        markPaneIndicatorCompleted(id, completedAt, true);
      } else {
        clearPaneIndicatorWorking(id, true);
      }
    }).catch(() => {}).finally(() => {
      if (indicatorRecoveryInflightByPane.get(id) === request) {
        indicatorRecoveryInflightByPane.delete(id);
      }
    });
  }

  function emptyPaneActivityState() {
    return {
      generation: 0,
      workingSince: 0,
      optimisticUntil: 0,
      lastBusy: false,
      probeStatus: '',
      probeObservedAt: 0,
      probeCursor: '',
      probeSignature: '',
      probeRawStatus: '',
      probeValidUntil: 0,
      probeFailures: 0,
      probeAttempts: 0,
      probeRemaining: 0,
      probeReason: '',
      probeStartedAt: 0,
      lastProbeAt: 0,
      busyBudgetExtended: false,
      probeCompletedRawStatus: '',
      outputRefreshPending: false,
      lastRawStatus: '',
      monitorActivity: false,
    };
  }

  function activityStateForPane(paneId, create) {
    const id = String(paneId || '');
    if (!id) return create === false ? null : emptyPaneActivityState();
    let state = activityStateByPane.get(id);
    if (!state && create !== false) {
      state = emptyPaneActivityState();
      activityStateByPane.set(id, state);
    }
    return state || null;
  }

  function clearPaneActivityState(paneId) {
    const id = String(paneId || '');
    if (!id) return;
    activityStateByPane.delete(id);
    activityRawStateByPane.delete(id);
    activityOutputHandledAtByPane.delete(id);
    cancelActivityIndicatorReconcile(id);
  }

  function cancelActivityIndicatorReconcile(paneId) {
    const id = String(paneId || '');
    const entry = activityReconcileTimerByPane.get(id);
    if (entry && entry.timer) clearTimeout(entry.timer);
    if (id) activityReconcileTimerByPane.delete(id);
  }

  function invalidateActivityIndicatorViews() {
    lastWsTabsSig = '';
    lastPickerSig = '';
    lastBottomSig = '';
    renderWorkspaceChrome(false);
    if (bottomTmuxVisible) renderBottomStrip(false);
    if (claudeForcePicker || isHerdrDesktopDirectoryLayout()) {
      renderPicker(false).catch(() => {});
    }
  }

  function activityStatusFromPayload(payload) {
    const state = payload && typeof payload.state === 'object' ? payload.state : {};
    let value = String(
      state.ui_status || state.status || state.runtime_status
      || (payload && payload.runtime_status) || 'unknown'
    ).toLowerCase();
    if (state.busy === true && (!value || value === 'unknown')) value = 'working';
    return normalizePaneActivityState(value);
  }

  function activityCursorFromPayload(payload) {
    if (!payload || payload.cursor == null) return '';
    return String(payload.cursor);
  }

  function clearActivityProbeEvidence(state) {
    if (!state) return;
    state.probeStatus = '';
    state.probeObservedAt = 0;
    state.probeCursor = '';
    state.probeSignature = '';
    state.probeRawStatus = '';
    state.probeValidUntil = 0;
    state.probeFailures = 0;
    state.probeAttempts = 0;
    state.probeRemaining = 0;
    state.probeReason = '';
    state.probeStartedAt = 0;
    state.busyBudgetExtended = false;
    state.probeCompletedRawStatus = '';
    state.outputRefreshPending = false;
  }

  function invalidatePaneActivityProbeEvidence(paneId, completedOnly) {
    const id = String(paneId || '');
    if (!id) return false;
    const state = activityStateForPane(id, false);
    if (completedOnly && (!state || !state.probeCompletedRawStatus
      || !hasDefinitiveSettledProbe(state))) return false;
    activityRawStateByPane.delete(id);
    cancelActivityIndicatorReconcile(id);
    if (!state) return false;
    const optimistic = !!state.optimisticUntil;
    state.generation = ++activityGenerationEpoch;
    clearActivityProbeEvidence(state);
    state.monitorActivity = false;
    state.lastRawStatus = '';
    if (optimistic) state.probeReason = 'optimistic';
    return true;
  }

  function currentActivityProbePaneIds() {
    const ids = new Set();
    const selectedId = String((claudeTarget && claudeTarget.id) || '');
    if (selectedId) ids.add(selectedId);
    const currentGroup = currentTargetWorkspaceGroup();
    if (currentGroup) {
      (currentGroup.panes || []).forEach(pane => ids.add(String(pane.id || '')));
    }
    const selectedWorkspaceKey = String(directorySelectedWorkspaceKey || '');
    if (claudeForcePicker && selectedWorkspaceKey) {
      (herdrGroups || []).forEach(group => {
        if (activeDirectorySession
          && String(group.runtime_session || '') !== String(activeDirectorySession)) return;
        (group.panes || []).forEach(pane => {
          if (directoryWorkspaceIdentity(pane).key === selectedWorkspaceKey) {
            ids.add(String(pane.id || ''));
          }
        });
      });
    }
    if (bottomSheetSession && bottomWorkspaceId) {
      const sheetGroup = (herdrGroups || []).find(group =>
        String(group.runtime_session || '') === String(bottomSheetSession)
        && String(group.id || '') === String(bottomWorkspaceId)
      );
      if (sheetGroup) (sheetGroup.panes || []).forEach(pane => ids.add(String(pane.id || '')));
    }
    ids.delete('');
    return ids;
  }

  function paneSupportsActivityProbe(pane) {
    const backend = paneBackend(pane);
    return !!(pane && pane.id) && backend !== 'terminal' && !isTerminalBackend(backend);
  }

  function activityProbeAllowsBackground(reason) {
    const value = String(reason || '');
    return value.startsWith('busy-')
      || value === 'output-progress'
      || value === 'transcript-progress';
  }

  function shouldHandlePaneOutputActivity(lastHandledAt, now, intervalMs) {
    const previous = Math.max(0, Number(lastHandledAt) || 0);
    const timestamp = Math.max(0, Number(now) || 0);
    const interval = Math.max(1, Number(intervalMs) || 250);
    return !previous || timestamp - previous >= interval;
  }

  function activitySettledProbeSupersededByOutput(outputRefreshPending, status) {
    const normalized = normalizePaneActivityState(status);
    return !!outputRefreshPending && (normalized === 'idle' || normalized === 'done');
  }

  function shouldStartActivityProbe(rawStatus, relevant, monitoring, completedRawStatus, optimistic) {
    const raw = normalizePaneActivityState(rawStatus);
    if (monitoring) return false;
    if (raw === 'working' || raw === 'blocked') {
      return normalizePaneActivityState(completedRawStatus) !== raw;
    }
    if (!relevant) return false;
    if (raw === 'idle' || raw === 'done') return !!optimistic;
    return normalizePaneActivityState(completedRawStatus) !== raw;
  }

  function shouldStopSettledActivityProbe(
    monitoring,
    optimisticPending,
    settledValidationPending
  ) {
    return !monitoring && !optimisticPending && !settledValidationPending;
  }

  function rawBusyActivityWatchDelay(rawStatus, probeReason, probeStatus) {
    const raw = normalizePaneActivityState(rawStatus);
    const probe = normalizePaneActivityState(probeStatus);
    const rawBusy = raw === 'working' || raw === 'blocked';
    const verifiedBusy = probe === 'working' || probe === 'blocked';
    if (!rawBusy && verifiedBusy && (
      probeReason === 'settled-verify'
      || probeReason === 'output-progress'
      || probeReason === 'transcript-progress'
    )) return ACTIVITY_PROBE_MAX_BUSY_DELAY_MS;
    if (!rawBusy || !activityProbeAllowsBackground(probeReason)) return -1;
    return probe === 'working' || probe === 'blocked'
      ? ACTIVITY_PROBE_MAX_BUSY_DELAY_MS
      : 30000;
  }

  function notePaneOutputActivity(paneId, reason) {
    const id = String(paneId || '');
    if (!id) return false;
    const pane = herdrPanes.find(item => String(item.id || '') === id);
    if (!paneSupportsActivityProbe(pane)) return false;
    const timestamp = Date.now();
    if (!shouldHandlePaneOutputActivity(
      activityOutputHandledAtByPane.get(id),
      timestamp,
      250
    )) return false;
    activityOutputHandledAtByPane.set(id, timestamp);
    const invalidated = invalidatePaneActivityProbeEvidence(id, true);
    const state = activityStateForPane(id, true);
    // Output is only a trigger to revalidate the bounded activity projection.
    // It is not itself a completion/start boundary: the final terminal paint
    // after task_complete must not create a false 12–60s orange period.
    if (invalidated || !state.monitorActivity) {
      state.outputRefreshPending = false;
      armPaneActivityProbe(id, String(reason || 'output-progress'), 4, 0, true);
    } else {
      // Pull a slow completion watch forward without overlapping the current
      // request. An event arriving during an inflight request is consumed by
      // the single pending flag in probeActivityIndicator().
      state.outputRefreshPending = true;
      if (!activityProbeInflightByPane.has(id)) {
        const scheduled = activityReconcileTimerByPane.get(id);
        const dueAt = Number(scheduled && scheduled.dueAt) || Number.POSITIVE_INFINITY;
        if (dueAt > timestamp + 250) {
          state.outputRefreshPending = false;
          scheduleActivityIndicatorReconcile(id, state.generation, 250);
        }
      }
    }
    return true;
  }

  function armPaneActivityProbe(paneId, reason, budget, delay, reset) {
    const id = String(paneId || '');
    if (!id || !claudeUiIsActive()) return null;
    const pane = herdrPanes.find(item => String(item.id || '') === id);
    if (!paneSupportsActivityProbe(pane)) {
      clearPaneActivityState(id);
      return null;
    }
    const allowed = currentActivityProbePaneIds();
    if (reason !== 'optimistic' && !activityProbeAllowsBackground(reason) && !allowed.has(id)) {
      return activityStateForPane(id, false);
    }
    const state = activityStateForPane(id, true);
    if (reset || !Number(state.generation || 0)) {
      state.generation = ++activityGenerationEpoch;
      cancelActivityIndicatorReconcile(id);
      clearActivityProbeEvidence(state);
    }
    state.monitorActivity = true;
    state.probeReason = String(reason || state.probeReason || 'visible');
    state.probeRemaining = Math.max(Number(state.probeRemaining || 0), Math.max(1, Number(budget) || 1));
    if (!state.probeStartedAt) state.probeStartedAt = Date.now();
    if (!activityReconcileTimerByPane.has(id) && !activityProbeInflightByPane.has(id)) {
      scheduleActivityIndicatorReconcile(id, state.generation, delay);
    }
    return state;
  }

  function stopPaneActivityProbe(paneId, clearOptimistic) {
    const id = String(paneId || '');
    const state = activityStateForPane(id, false);
    cancelActivityIndicatorReconcile(id);
    if (!state) return;
    // Invalidate an already-awaiting request. It remains tracked until its
    // promise settles, but its late result cannot write into this pane again.
    state.generation = ++activityGenerationEpoch;
    state.monitorActivity = false;
    state.probeRemaining = 0;
    state.probeReason = '';
    state.outputRefreshPending = false;
    if (clearOptimistic) {
      state.workingSince = 0;
      state.optimisticUntil = 0;
      state.lastBusy = false;
    }
  }

  function completePaneActivityProbe(paneId, state, rawStatus, clearOptimistic) {
    if (!state) return;
    state.probeCompletedRawStatus = normalizePaneActivityState(rawStatus);
    stopPaneActivityProbe(paneId, clearOptimistic);
  }

  function scheduleRawBusyActivityWatch(paneId, state, generation) {
    const id = String(paneId || '');
    const pane = herdrPanes.find(item => String(item.id || '') === id);
    const raw = normalizePaneActivityState(pane && paneState(pane));
    const delay = rawBusyActivityWatchDelay(
      raw,
      state && state.probeReason,
      state && state.probeStatus
    );
    if (!state || delay < 0 || Number(state.generation || 0) !== Number(generation || 0)) {
      return false;
    }
    // The initial burst is finite. If Herdr remains raw-busy, retain exactly
    // one completion-scheduled safety request at 15–30s. No request overlaps,
    // and a raw settled transition/generation change cancels the timer.
    state.probeRemaining = 1;
    state.probeStartedAt = Date.now();
    state.probeAttempts = 0;
    state.probeFailures = 0;
    scheduleActivityIndicatorReconcile(id, generation, delay);
    return true;
  }

  function syncActivityIndicatorMonitors() {
    if (!claudeUiIsActive()) return;
    const relevant = currentActivityProbePaneIds();
    const liveIds = new Set();
    (herdrPanes || []).forEach(pane => {
      const id = String((pane && pane.id) || '');
      if (!id) return;
      liveIds.add(id);
      if (!paneSupportsActivityProbe(pane)) {
        clearPaneActivityState(id);
        return;
      }
      const raw = normalizePaneActivityState(paneState(pane));
      const previousRaw = activityRawStateByPane.get(id);
      const firstRawObservation = previousRaw == null;
      const rawChanged = previousRaw != null && previousRaw !== raw;
      activityRawStateByPane.set(id, raw);
      const ledgerRecord = indicatorLedgerRecord(id, false);
      if (raw === 'working' || raw === 'blocked') {
        if (!ledgerRecord || !ledgerRecord.workingAt || ledgerRecord.completedAt) {
          markPaneIndicatorWorking(id, Date.now(), false);
        }
      } else if (raw === 'idle' || raw === 'done') {
        if (rawChanged && (previousRaw === 'working' || previousRaw === 'blocked')) {
          markPaneIndicatorCompleted(id, Date.now(), false);
        } else if (firstRawObservation && ledgerRecord && ledgerRecord.workingAt) {
          // The page may have been hidden while this pane finished. Recover
          // the durable completion edge once; never poll every settled pane.
          recoverPaneIndicatorCompletion(id);
        }
      }
      let state = activityStateForPane(id, false);

      if (rawChanged && state) {
        state.generation = ++activityGenerationEpoch;
        cancelActivityIndicatorReconcile(id);
        clearActivityProbeEvidence(state);
        state.monitorActivity = false;
        state.lastRawStatus = raw;
        // A fresh settled runtime transition immediately releases any stale
        // probe/optimistic working light before the verification request runs.
        if (raw === 'idle' || raw === 'done') {
          state.workingSince = 0;
          state.optimisticUntil = 0;
          state.lastBusy = false;
        }
      }

      if (raw === 'working' || raw === 'blocked') {
        state = activityStateForPane(id, true);
        state.lastRawStatus = raw;
        if (!shouldStartActivityProbe(
          raw,
          relevant.has(id),
          state.monitorActivity,
          state.probeCompletedRawStatus,
          false
        )) return;
        // A raw busy state is immediately orange, then receives one finite
        // durable-activity arbitration burst, even in an unselected Workspace.
        // Completed generations are remembered, so this is never an O(N)
        // permanent poller.
        armPaneActivityProbe(
          id,
          rawChanged ? 'busy-change' : (firstRawObservation ? 'busy-first' : 'busy-reconcile'),
          12,
          rawChanged || firstRawObservation ? 0 : 120,
          true
        );
        return;
      }

      if (!relevant.has(id)) {
        if (state) stopPaneActivityProbe(id, true);
        return;
      }

      // Settled panes receive one bounded validation when they are visible.
      // Fresh pane output and optimistic sends can also keep a narrowly scoped
      // activity monitor alive until durable evidence settles.
      if (raw === 'idle' || raw === 'done') {
        const optimisticPending = !!(state && state.optimisticUntil && (
          state.probeReason === 'optimistic'
          || state.probeReason === 'output-progress'
          || state.probeReason === 'transcript-progress'
        ));
        const settledValidationPending = relevant.has(id)
          && !(state && state.monitorActivity)
          && (
          !state
          || normalizePaneActivityState(state.probeCompletedRawStatus) !== raw
          );
        if (shouldStopSettledActivityProbe(
          !!(state && state.monitorActivity),
          optimisticPending,
          settledValidationPending
        )) {
          if (state) stopPaneActivityProbe(id, true);
          return;
        }
        if (settledValidationPending && !optimisticPending) {
          armPaneActivityProbe(id, 'settled-verify', 4, 0, true);
          return;
        }
        if (shouldStartActivityProbe(
          raw,
          true,
          state.monitorActivity,
          state.probeCompletedRawStatus,
          optimisticPending
        )) {
          armPaneActivityProbe(id, 'optimistic', 12, 0, true);
        }
        return;
      }

      state = activityStateForPane(id, true);
      state.lastRawStatus = raw;
      if (!shouldStartActivityProbe(
        raw,
        true,
        state.monitorActivity,
        state.probeCompletedRawStatus,
        false
      )) return;
      armPaneActivityProbe(
        id,
        rawChanged ? 'raw-change' : (firstRawObservation ? 'raw-first' : 'visible'),
        4,
        rawChanged || firstRawObservation ? 0 : 120,
        true
      );
    });
    activityStateByPane.forEach((_state, paneId) => {
      if (!liveIds.has(String(paneId || ''))) clearPaneActivityState(paneId);
    });
    activityRawStateByPane.forEach((_state, paneId) => {
      if (!liveIds.has(String(paneId || ''))) activityRawStateByPane.delete(paneId);
    });
  }

  async function probeActivityIndicator(paneId, generation) {
    const id = String(paneId || '');
    if (!id) return;
    const state = activityStateForPane(id, false);
    if (!state || Number(state.generation || 0) !== Number(generation || 0)) return;
    const existing = activityProbeInflightByPane.get(id);
    if (existing) return;
    state.outputRefreshPending = false;
    const pane = herdrPanes.find(item => String(item.id || '') === id);
    if (!paneSupportsActivityProbe(pane)
      || (!currentActivityProbePaneIds().has(id)
        && state.probeReason !== 'optimistic'
        && !activityProbeAllowsBackground(state.probeReason))) {
      stopPaneActivityProbe(id, true);
      return;
    }
    const startedAt = Number(state.probeStartedAt || Date.now());
    const initialDeadline = state.probeReason === 'optimistic' && !state.lastBusy ? 12000 : 60000;
    if (Number(state.probeRemaining || 0) <= 0 || Date.now() - startedAt >= initialDeadline) {
      if (scheduleRawBusyActivityWatch(id, state, generation)) return;
      completePaneActivityProbe(id, state, state.lastRawStatus, !!state.optimisticUntil);
      return;
    }
    state.probeRemaining = Math.max(0, Number(state.probeRemaining || 0) - 1);
    state.probeAttempts = Number(state.probeAttempts || 0) + 1;
    state.lastProbeAt = Date.now();
    const rawAtRequest = normalizePaneActivityState(paneState(pane));
    const request = rtFetch('/panes/' + encodeURIComponent(id) + '/activity');
    const entry = { generation: generation, request: request, rawStatus: rawAtRequest };
    activityProbeInflightByPane.set(id, entry);
    let viewChanged = false;
    let completedDuringProbe = false;
    let optimisticAwaitingBusy = false;
    try {
      const payload = await request;
      const current = activityStateForPane(id, false);
      if (current && Number(current.generation || 0) === Number(generation || 0)) {
        const observedAt = Date.now();
        const status = activityStatusFromPayload(payload);
        const settledSupersededByOutput = activitySettledProbeSupersededByOutput(
          current.outputRefreshPending,
          status,
        );
        if (settledSupersededByOutput) {
          // The response started before fresh pane output arrived. Its settled
          // projection cannot close this monitor or paint blue; consume the
          // coalesced output flag below with exactly one follow-up request.
          current.probeRemaining = Math.max(Number(current.probeRemaining || 0), 1);
        } else {
          const indicatorRecord = indicatorLedgerRecord(id, false);
          if (status === 'working' || status === 'blocked') {
            if (!indicatorRecord || !indicatorRecord.workingAt || indicatorRecord.completedAt) {
              markPaneIndicatorWorking(id, observedAt, false);
            }
          } else if ((status === 'idle' || status === 'done')
            && rawAtRequest !== 'working'
            && rawAtRequest !== 'blocked') {
            const completedAt = activityCompletionTimestamp(payload);
            const workingAt = normalizeIndicatorTimestamp(
              indicatorRecord && indicatorRecord.workingAt
            );
            if (completedAt && (!workingAt || completedAt >= workingAt - 5000)) {
              markPaneIndicatorCompleted(id, completedAt, false);
            }
          }
          const cursor = activityCursorFromPayload(payload);
          const signature = activityProbeFingerprint(status, cursor);
          viewChanged = signature !== String(current.probeSignature || '');
          current.probeStatus = status;
          current.probeObservedAt = observedAt;
          current.probeCursor = cursor;
          current.probeSignature = signature;
          current.probeRawStatus = rawAtRequest;
          current.probeValidUntil = observedAt + activityProbeValidityMs(status);
          current.probeFailures = current.probeStatus === 'unknown'
            ? Number(current.probeFailures || 0) + 1
            : 0;
          if (status === 'idle' || status === 'done') {
            const optimisticAge = current.probeStartedAt
              ? observedAt - Number(current.probeStartedAt)
              : Number.POSITIVE_INFINITY;
            optimisticAwaitingBusy = (
              current.probeReason === 'optimistic'
            )
              && !current.lastBusy
              && optimisticAge < 12000
              && Number(current.probeRemaining || 0) > 0;
            if (!optimisticAwaitingBusy) {
              current.workingSince = 0;
              current.optimisticUntil = 0;
              current.lastBusy = false;
              completePaneActivityProbe(id, current, rawAtRequest, false);
              completedDuringProbe = true;
            }
          } else if ((status === 'working' || status === 'blocked')
            && !current.busyBudgetExtended) {
            current.lastBusy = true;
            if (!current.workingSince) current.workingSince = observedAt;
            // A bounded follow-up burst observes the completion boundary without
            // turning every inventory pane into a permanent 2-second poller.
            current.busyBudgetExtended = true;
            current.probeRemaining = Math.max(Number(current.probeRemaining || 0), 6);
          }
        }
      }
    } catch (_) {
      const current = activityStateForPane(id, false);
      if (current && Number(current.generation || 0) === Number(generation || 0)) {
        const observedAt = Date.now();
        const signature = activityProbeFingerprint('unknown', '');
        viewChanged = signature !== String(current.probeSignature || '');
        current.probeStatus = 'unknown';
        current.probeObservedAt = observedAt;
        current.probeCursor = '';
        current.probeSignature = signature;
        current.probeRawStatus = rawAtRequest;
        current.probeValidUntil = observedAt + 1500;
        current.probeFailures = Number(current.probeFailures || 0) + 1;
      }
    } finally {
      if (activityProbeInflightByPane.get(id) === entry) {
        activityProbeInflightByPane.delete(id);
      }
    }
    if (viewChanged) invalidateActivityIndicatorViews();
    if (completedDuringProbe) return;
    const current = activityStateForPane(id, false);
    if (!current) return;
    if (Number(current.generation || 0) !== Number(generation || 0)) {
      if (current.monitorActivity) {
        scheduleActivityIndicatorReconcile(id, current.generation, 0);
      }
      return;
    }
    if (!current.monitorActivity) return;
    if (current.outputRefreshPending) {
      current.outputRefreshPending = false;
      scheduleActivityIndicatorReconcile(id, generation, 0);
      return;
    }
    if (!currentActivityProbePaneIds().has(id)
      && current.probeReason !== 'optimistic'
      && !activityProbeAllowsBackground(current.probeReason)) {
      stopPaneActivityProbe(id, true);
      return;
    }
    const elapsed = Date.now() - Number(current.probeStartedAt || Date.now());
    const deadline = current.probeReason === 'optimistic' && !current.lastBusy ? 12000 : 60000;
    if (Number(current.probeRemaining || 0) <= 0 || elapsed >= deadline) {
      if (scheduleRawBusyActivityWatch(id, current, generation)) return;
      const hadOptimistic = !!current.optimisticUntil;
      completePaneActivityProbe(id, current, current.lastRawStatus, hadOptimistic);
      if (hadOptimistic) invalidateActivityIndicatorViews();
      return;
    }
    const delay = boundedActivityProbeDelay(
      optimisticAwaitingBusy ? 'unknown' : current.probeStatus,
      current.probeFailures,
      current.probeAttempts
    );
    if (delay < 0) {
      stopPaneActivityProbe(id, false);
      return;
    }
    scheduleActivityIndicatorReconcile(id, generation, Math.min(delay, Math.max(0, deadline - elapsed)));
  }

  function scheduleActivityIndicatorReconcile(paneId, generation, delay) {
    const id = String(paneId || '');
    if (!id || !claudeUiIsActive()) return;
    cancelActivityIndicatorReconcile(id);
    const boundedDelay = Math.max(0, Number(delay) || 0);
    const timer = setTimeout(() => {
      activityReconcileTimerByPane.delete(id);
      if (!claudeUiIsActive()) return;
      probeActivityIndicator(id, generation).catch(() => {});
    }, boundedDelay);
    activityReconcileTimerByPane.set(id, {
      timer: timer,
      generation: generation,
      dueAt: Date.now() + boundedDelay,
    });
  }

  function pauseActivityIndicatorProbes() {
    activityGenerationEpoch += 1;
    Array.from(activityReconcileTimerByPane.keys()).forEach(cancelActivityIndicatorReconcile);
    activityStateByPane.clear();
    activityRawStateByPane.clear();
    activityOutputHandledAtByPane.clear();
  }

  function resumeActivityIndicatorProbes() {
    if (!claudeUiIsActive()) return;
    syncActivityIndicatorMonitors();
  }

  function stopActivitySpinner() {
    if (activitySpinnerTimer) {
      clearInterval(activitySpinnerTimer);
      activitySpinnerTimer = 0;
    }
  }

  function startActivitySpinner(paneId) {
    stopActivitySpinner();
    const id = String(paneId || (claudeTarget && claudeTarget.id) || '');
    const state = activityStateForPane(id, true);
    if (!id || !state) return;
    if (!state.workingSince) state.workingSince = Date.now();
    const tick = () => {
      const bar = herdrClaudeEls.stateBar;
      const currentId = String((claudeTarget && claudeTarget.id) || '');
      const currentState = activityStateForPane(id, false);
      if (!bar || !bar.classList.contains('show') || currentId !== id || !currentState) {
        stopActivitySpinner();
        return;
      }
      if (!Number.isFinite(currentState.workingSince) || currentState.workingSince <= 0
        || currentState.workingSince > Date.now()) currentState.workingSince = Date.now();
      const elapsed = formatElapsedSec((Date.now() - currentState.workingSince) / 1000);
      if (herdrClaudeEls.stateElapsed) herdrClaudeEls.stateElapsed.textContent = elapsed;
      if (herdrClaudeEls.stateSpinner) {
        const idx = Math.floor((Date.now() - currentState.workingSince) / 100) % SPINNER_CHARS.length;
        herdrClaudeEls.stateSpinner.textContent = SPINNER_CHARS[Math.abs(idx)];
      }
    };
    tick();
    activitySpinnerTimer = setInterval(tick, 100);
  }

  function summarizeLiveSteps(steps) {
    const list = Array.isArray(steps)
      ? steps.filter(s => s && typeof s === 'object' && String(s.title || '').trim())
      : [];
    const done = list.filter(s => s.status === 'done' || s.status === 'skipped').length;
    const active = list.find(s => s.status === 'in_progress') || null;
    return { items: list, done, total: list.length, active };
  }

  function renderLiveStateSteps(container, steps) {
    if (!container) return false;
    const summary = summarizeLiveSteps(steps);
    if (!summary.total) {
      container.hidden = true;
      container.innerHTML = '';
      container.dataset.stepsSig = '';
      return false;
    }
    const sig = JSON.stringify(summary.items.map(s => [s.status, s.title]));
    container.hidden = false;
    if (container.dataset.stepsSig === sig) return true;
    container.dataset.stepsSig = sig;
    container.innerHTML = '';
    const ul = document.createElement('ul');
    ul.className = 'cl-state-steps-list';
    summary.items.forEach((step) => {
      const li = document.createElement('li');
      const status = String(step.status || 'pending').toLowerCase();
      li.className = 'cl-state-step is-' + status;
      const icon = document.createElement('span');
      icon.className = 'cl-state-step-dot';
      icon.setAttribute('aria-hidden', 'true');
      icon.textContent = status === 'done' ? '✓'
        : status === 'in_progress' ? '●'
          : status === 'failed' ? '✕'
            : status === 'skipped' ? '–' : '○';
      const title = document.createElement('span');
      title.className = 'cl-state-step-title';
      title.textContent = String(step.title || '').trim();
      li.appendChild(icon);
      li.appendChild(title);
      ul.appendChild(li);
    });
    container.appendChild(ul);
    return true;
  }

  function markActivityWorking(paneId) {
    // Optimistic "working" after send / before runtime status catches up.
    const id = String(paneId || (claudeTarget && claudeTarget.id) || '');
    const state = activityStateForPane(id, true);
    if (!id || !state) return;
    const nextGeneration = ++activityGenerationEpoch;
    transcriptStepsByPane.delete(id);
    markPaneIndicatorWorking(id, Date.now(), false);
    Object.assign(state, beginIndicatorActivity(state, Date.now(), nextGeneration));
    armPaneActivityProbe(id, 'optimistic', 12, 180, false);
    if (claudeTarget && String(claudeTarget.id || '') === id) {
      updateActivityBar();
    }
    invalidateActivityIndicatorViews();
    refreshAgentBoard(true).catch(() => {});
    setTimeout(() => { refreshAgentBoard(true).catch(() => {}); }, 1200);
  }

  function hideActivityBar() {
    const bar = herdrClaudeEls.stateBar;
    if (bar) {
      bar.classList.remove(
        'show', 'tools', 'streaming', 'thinking', 'working', 'error', 'has-steps',
        'reconnecting', 'compacted', 'codex-mode', 'grok-mode', 'claude-mode', 'cursor-mode', 'kimi-mode', 'agy-mode', 'terminal-mode'
      );
      bar.style.display = '';
    }
    if (herdrClaudeEls.stateLabel) herdrClaudeEls.stateLabel.textContent = '';
    if (herdrClaudeEls.stateElapsed) herdrClaudeEls.stateElapsed.textContent = '';
    if (herdrClaudeEls.stateExtra) herdrClaudeEls.stateExtra.textContent = '';
    if (herdrClaudeEls.stateSteps) {
      herdrClaudeEls.stateSteps.hidden = true;
      herdrClaudeEls.stateSteps.innerHTML = '';
      herdrClaudeEls.stateSteps.dataset.stepsSig = '';
    }
    if (herdrClaudeEls.stateSpinner) herdrClaudeEls.stateSpinner.textContent = '⠋';
    stopActivitySpinner();
    try {
      const panel = herdrClaudeEls.panel || document.getElementById('claude-panel');
      const browsingDirectory = claudeForcePicker || !!(panel && panel.classList.contains('picker-mode'));
      document.documentElement.dataset.agentState = browsingDirectory ? 'unselected' : 'idle';
      const appState = document.getElementById('app-header-state');
      if (appState) appState.textContent = browsingDirectory ? '· 未选择' : '· 空闲';
    } catch (_) {}
    syncInterruptEnabled();
  }

  function updateActivityBar() {
    const bar = herdrClaudeEls.stateBar;
    if (!bar) {
      syncInterruptEnabled();
      return;
    }
    const panel = herdrClaudeEls.panel || document.getElementById('claude-panel');
    if (!claudeTarget || claudeForcePicker || (panel && panel.classList.contains('picker-mode'))) {
      hideActivityBar();
      syncInterruptEnabled();
      return;
    }
    const paneId = String(claudeTarget.id || '');
    const activity = activityStateForPane(paneId, true);
    const rawStatus = String(paneState(claudeTarget) || 'unknown').toLowerCase();
    const st = statusWithActivityProbe(rawStatus, activity, Date.now());
    const reconciled = reconcileIndicatorActivity(st, activity, Date.now());
    Object.assign(activity, reconciled.activity);
    const runtimeBusy = reconciled.runtimeBusy;
    const optimistic = reconciled.optimistic;
    const show = runtimeBusy || optimistic;
    if (!show) {
      hideActivityBar();
      return;
    }
    const backend = currentBackend();
    const brand = activityBrandLabel(backend);
    // Unified structure for Claude / Codex / Grok; brand name only.
    let label = brand + ' 正在工作中';
    let statusClass = 'working';
    if (st === 'blocked') {
      label = cliChoiceActiveByPane.has(paneId)
        ? brand + ' 等待选择'
        : brand + ' 已阻塞';
      statusClass = 'error';
    } else if (st === 'tools') {
      label = brand + ' 正在运行工具';
      statusClass = 'tools';
    } else if (st === 'thinking') {
      label = brand + ' 正在思考';
      statusClass = 'thinking';
    } else if (st === 'streaming') {
      label = brand + ' 正在回复';
      statusClass = 'streaming';
    } else if (optimistic && !runtimeBusy) {
      if (backend === 'terminal' || backend === 'shell') {
        label = '已发送到 Terminal';
      } else {
        label = '已发送，等待 ' + brand + ' 响应';
      }
      statusClass = 'working';
    }
    const liveStepsEntry = transcriptStepsByPane.get(paneId) || null;
    const liveStepsSummary = summarizeLiveSteps(liveStepsEntry && liveStepsEntry.steps);
    const liveAction = String((liveStepsEntry && liveStepsEntry.activeAction) || '').trim();
    if (st !== 'blocked' && liveAction) {
      label = brand + ' ' + liveAction;
    }
    if (st !== 'blocked' && liveStepsSummary.total > 0) {
      const actionSuffix = liveAction || (brand + ' 正在执行…');
      label = liveStepsSummary.done + '/' + liveStepsSummary.total + ' 步 · ' + actionSuffix;
    }
    bar.classList.remove(
      'tools', 'streaming', 'thinking', 'working', 'error', 'has-steps',
      'reconnecting', 'compacted', 'codex-mode', 'grok-mode', 'claude-mode', 'cursor-mode', 'kimi-mode', 'agy-mode', 'terminal-mode'
    );
    if (backend === 'grok') bar.classList.add('grok-mode');
    else if (backend === 'codex') bar.classList.add('codex-mode');
    else if (backend === 'claude') bar.classList.add('claude-mode');
    else if (backend === 'cursor') bar.classList.add('cursor-mode');
    else if (backend === 'kimi') bar.classList.add('kimi-mode');
    else if (backend === 'agy' || backend === 'gemini') bar.classList.add('agy-mode');
    else if (backend === 'terminal' || backend === 'shell') bar.classList.add('terminal-mode');
    bar.classList.add(statusClass);
    const hasSteps = st !== 'blocked' && renderLiveStateSteps(herdrClaudeEls.stateSteps, liveStepsSummary.items);
    if (hasSteps) bar.classList.add('has-steps');
    else if (herdrClaudeEls.stateSteps) {
      herdrClaudeEls.stateSteps.hidden = true;
      herdrClaudeEls.stateSteps.innerHTML = '';
      herdrClaudeEls.stateSteps.dataset.stepsSig = '';
    }
    bar.classList.add('show');
    bar.style.display = '';
    if (herdrClaudeEls.stateLabel) herdrClaudeEls.stateLabel.textContent = label;
    // Do not duplicate "已发送" — already in the main label when optimistic.
    if (herdrClaudeEls.stateExtra) {
      herdrClaudeEls.stateExtra.textContent = '';
    }
    if (st === 'blocked') {
      stopActivitySpinner();
      if (herdrClaudeEls.stateSpinner) herdrClaudeEls.stateSpinner.textContent = '•';
      if (herdrClaudeEls.stateElapsed) herdrClaudeEls.stateElapsed.textContent = '';
    } else startActivitySpinner(paneId);
    try {
      document.documentElement.dataset.agentState = st === 'blocked' ? 'blocked' : statusClass === 'tools' ? 'tool' : 'working';
      const appState = document.getElementById('app-header-state');
      if (appState) appState.textContent = '· ' + label;
    } catch (_) {}
    syncInterruptEnabled();
  }

  function ensurePickerExpandSet(sessions) {
    if (pickerExpandedSessions) return pickerExpandedSessions;
    // Default: expand every named session on first enter
    pickerExpandedSessions = new Set(
      (sessions || []).map(s => String(s.name || '')).filter(Boolean)
    );
    return pickerExpandedSessions;
  }

  function isSessionExpanded(sname) {
    if (!pickerExpandedSessions) return true;
    return pickerExpandedSessions.has(sname);
  }

  function setAllSessionsExpanded(on, sessions) {
    pickerExpandedSessions = new Set();
    if (on) {
      (sessions || []).forEach(s => {
        if (s && s.name) pickerExpandedSessions.add(String(s.name));
      });
      // Full tree: Session + every Workspace's Agent list.
      pickerShowAllAgents = true;
    } else {
      pickerShowAllAgents = false;
      pickerSelectedWorkspaceId = null;
      pickerSelectedSessionForWs = null;
    }
  }

  function workspaceAgentsVisible(sname, wsId) {
    if (pickerShowAllAgents && isSessionExpanded(sname)) return true;
    return pickerSelectedSessionForWs === sname
      && String(pickerSelectedWorkspaceId) === String(wsId);
  }

  function setText(el, text) {
    if (el) el.textContent = text == null ? '' : String(text);
  }

  function setDisabled(el, disabled) {
    if (el) el.disabled = !!disabled;
  }

  function loadStoredHerdrTarget() {
    try {
      const raw = localStorage.getItem(HERDR_TARGET_KEY);
      const value = raw ? JSON.parse(raw) : null;
      return value && value.pane_id ? value : null;
    } catch (_) {
      return null;
    }
  }

  function readStoredHerdrTabTarget() {
    try {
      const raw = sessionStorage.getItem(HERDR_TAB_TARGET_KEY);
      if (raw === null) return { present: false, target: null };
      const value = raw ? JSON.parse(raw) : null;
      return { present: true, target: value && value.pane_id ? value : null };
    } catch (_) {
      // A corrupt per-tab record must not silently jump to another tab's
      // shared recent target.
      return { present: true, target: null };
    }
  }

  function isHerdrInWorkspaceSession() {
    try {
      return sessionStorage.getItem(HERDR_IN_WORKSPACE_SESSION_KEY) === '1';
    } catch (_) {
      return false;
    }
  }

  function setHerdrInWorkspaceSession(on) {
    try {
      if (on) sessionStorage.setItem(HERDR_IN_WORKSPACE_SESSION_KEY, '1');
      else {
        sessionStorage.removeItem(HERDR_IN_WORKSPACE_SESSION_KEY);
        sessionStorage.removeItem(HERDR_TAB_TARGET_KEY);
      }
    } catch (_) {}
  }

  function ensureWorkspacePaneTargetsLoaded() {
    if (workspacePaneTargets) return workspacePaneTargets;
    workspacePaneTargets = new Map();
    try {
      const raw = sessionStorage.getItem(HERDR_WORKSPACE_TARGETS_KEY);
      const stored = raw ? JSON.parse(raw) : {};
      if (stored && typeof stored === 'object' && !Array.isArray(stored)) {
        Object.entries(stored).slice(-128).forEach(([key, paneId]) => {
          const cleanKey = String(key || '').trim();
          const cleanPaneId = String(paneId || '').trim();
          if (cleanKey && cleanPaneId) workspacePaneTargets.set(cleanKey, cleanPaneId);
        });
      }
    } catch (_) {}
    return workspacePaneTargets;
  }

  function persistWorkspacePaneTargets() {
    const targets = ensureWorkspacePaneTargetsLoaded();
    while (targets.size > 128) targets.delete(targets.keys().next().value);
    const stored = {};
    targets.forEach((paneId, key) => { stored[key] = paneId; });
    try { sessionStorage.setItem(HERDR_WORKSPACE_TARGETS_KEY, JSON.stringify(stored)); } catch (_) {}
  }

  function rememberWorkspacePane(pane) {
    const key = workspacePaneMemoryKey(pane);
    const paneId = String((pane && pane.id) || '').trim();
    if (!key || !paneId) return;
    const targets = ensureWorkspacePaneTargetsLoaded();
    targets.delete(key);
    targets.set(key, paneId);
    persistWorkspacePaneTargets();
  }

  function rememberedWorkspacePane(workspace) {
    const key = workspacePaneMemoryKey(workspace);
    const targets = ensureWorkspacePaneTargetsLoaded();
    const paneId = key ? String(targets.get(key) || '') : '';
    const preferredPane = preferredWorkspacePane(workspace, paneId);
    if (key && paneId && (!preferredPane || String(preferredPane.id || '') !== paneId)) {
      targets.delete(key);
      persistWorkspacePaneTargets();
    }
    return preferredPane;
  }

  function rememberHerdrTarget(pane) {
    if (!pane || !pane.id) return;
    const value = {
      pane_id: String(pane.id),
      runtime_session: paneSession(pane),
      workspace_id: String(pane.workspace_id || ''),
      ts: Date.now(),
    };
    try {
      localStorage.setItem(HERDR_TARGET_KEY, JSON.stringify(value));
    } catch (_) {}
    try { sessionStorage.setItem(HERDR_TAB_TARGET_KEY, JSON.stringify(value)); } catch (_) {}
    rememberWorkspacePane(pane);
  }

  function clearHerdrTargetRestore(clearTarget) {
    setHerdrInWorkspaceSession(false);
    if (!clearTarget) return;
    try { localStorage.removeItem(HERDR_TARGET_KEY); } catch (_) {}
  }

  function restoreHerdrTargetFromStorage() {
    if (!isHerdrInWorkspaceSession()) return false;
    // A browser tab owns its active Agent. The shared localStorage value is
    // only a migration fallback for tabs created before per-tab restore data.
    const tabStored = readStoredHerdrTabTarget();
    const stored = tabStored.present ? tabStored.target : loadStoredHerdrTarget();
    if (!stored || !stored.pane_id) {
      clearHerdrTargetRestore(true);
      claudeForcePicker = true;
      return false;
    }
    const pane = herdrPanes.find(item => String(item.id || '') === String(stored.pane_id));
    if (!pane) {
      clearHerdrTargetRestore(true);
      claudeForcePicker = true;
      return false;
    }
    const session = paneSession(pane);
    const workspaceId = String(pane.workspace_id || '');
    const group = herdrGroups.find(item =>
      !isSystemLabel(item.label)
      && String(item.runtime_session || '') === session
      && String(item.id || '') === workspaceId
    );
    if (!group) {
      clearHerdrTargetRestore(true);
      claudeForcePicker = true;
      return false;
    }
    claudeTarget = pane;
    claudeForcePicker = false;
    activeDirectorySession = session;
    bottomWorkspaceId = group.id;
    bottomSessionName = group.runtime_session || '';
    createTargetSession = group.runtime_session || createTargetSession;
    window.__herdrSelectedPane = claudeTarget;
    rememberHerdrTarget(claudeTarget);
    return true;
  }

  function prepareSessionLanding() {
    directorySessionEntrySeq += 1;
    cancelPaneSelection();
    const previousPaneId = String((claudeTarget && claudeTarget.id) || composerPaneId || '');
    if (previousPaneId && composerPaneId === previousPaneId) capturePaneDraft(previousPaneId);
    flushPaneDrafts();
    if (previousPaneId) flushPendingPaneInteraction(previousPaneId);
    dismissEscNav();
    closeWorkspaceContextMenu(false);
    activeDirectorySession = '';
    claudeTarget = null;
    claudeForcePicker = true;
    currentWorkspaceHudModel = '';
    currentComposerHud = null;
    bottomWorkspaceId = '';
    bottomSessionName = '';
    window.__herdrSelectedPane = null;
    composerPaneId = '';
    setHerdrInWorkspaceSession(false);
    resetTranscriptCache();
    lastPickerSig = '';
    lastLegacyPickerSig = '';
    syncActivityIndicatorMonitors();
  }

  function returnToSessionLanding() {
    prepareSessionLanding();
    enterPickerMode(true);
    renderPicker(true).catch(() => {});
  }

  async function sharedHerdrTargetForSession(name) {
    const sessionName = String(name || '');
    if (!sessionName) return null;
    let response = null;
    try {
      response = await rtFetch('/target');
    } catch (_) {
      return null;
    }
    const target = response && response.target;
    return sharedTargetPaneForSession(target, sessionName, herdrPanes, herdrGroups);
  }

  async function enterDirectorySession(name) {
    const sessionName = String(name || '');
    if (!directorySession(sessionName)) return;
    const entrySeq = ++directorySessionEntrySeq;
    cancelPaneSelection();
    const previousPaneId = String((claudeTarget && claudeTarget.id) || composerPaneId || '');
    if (previousPaneId && composerPaneId === previousPaneId) capturePaneDraft(previousPaneId);
    flushPaneDrafts();
    if (previousPaneId) flushPendingPaneInteraction(previousPaneId);
    dismissEscNav();
    closeWorkspaceContextMenu(false);
    activeDirectorySession = sessionName;
    createTargetSession = sessionName;
    claudeTarget = null;
    claudeForcePicker = true;
    currentWorkspaceHudModel = '';
    currentComposerHud = null;
    bottomWorkspaceId = '';
    bottomSessionName = sessionName;
    window.__herdrSelectedPane = null;
    clearHerdrTargetRestore(false);
    resetTranscriptCache();
    lastPickerSig = '';
    lastLegacyPickerSig = '';
    syncActivityIndicatorMonitors();
    enterPickerMode(true);
    renderPicker(true).catch(() => {});
    let sharedPane = null;
    try {
      sharedPane = await sharedHerdrTargetForSession(sessionName);
    } catch (_) {}
    if (
      !sharedPane
      || entrySeq !== directorySessionEntrySeq
      || activeDirectorySession !== sessionName
      || !claudeForcePicker
    ) return;
    await selectHerdrPane(sharedPane, { syncTarget: false });
  }

  function readDirectoryRailPrefs() {
    if (directoryRailPrefsCache) return directoryRailPrefsCache;
    let stored = null;
    try {
      const raw = localStorage.getItem(HERDR_DIRECTORY_RAIL_PREF_KEY);
      stored = raw ? JSON.parse(raw) : null;
    } catch (_) {
      stored = null;
    }
    const width = stored && Number.isFinite(Number(stored.width))
      ? clampDirectorySidebarWidth(stored.width, 0)
      : 300;
    const spacesRatio = stored
      ? clampDirectorySpacesRatio(stored.spacesRatio)
      : null;
    directoryRailPrefsCache = { width: width, spacesRatio: spacesRatio };
    return directoryRailPrefsCache;
  }

  function writeDirectoryRailPrefs(patch) {
    const current = readDirectoryRailPrefs();
    const next = {
      width: Object.prototype.hasOwnProperty.call(patch || {}, 'width')
        ? clampDirectorySidebarWidth(patch.width, 0)
        : current.width,
      spacesRatio: Object.prototype.hasOwnProperty.call(patch || {}, 'spacesRatio')
        ? clampDirectorySpacesRatio(patch.spacesRatio)
        : current.spacesRatio,
    };
    directoryRailPrefsCache = next;
    try {
      localStorage.setItem(HERDR_DIRECTORY_RAIL_PREF_KEY, JSON.stringify(next));
    } catch (_) {}
    return next;
  }

  function desktopDirectoryPanelWidth() {
    const panel = herdrClaudeEls.panel;
    if (!panel) return Number(window.innerWidth || 0);
    const rect = panel.getBoundingClientRect();
    return Number(rect.width || panel.clientWidth || window.innerWidth || 0);
  }

  function updateDirectorySidebarResizerAria(width, panelWidth) {
    const resizer = herdrDesktopDirectoryResizer;
    if (!resizer) return;
    const maximum = clampDirectorySidebarWidth(Number.MAX_SAFE_INTEGER, panelWidth);
    resizer.setAttribute('aria-valuemin', '240');
    resizer.setAttribute('aria-valuemax', String(maximum));
    resizer.setAttribute('aria-valuenow', String(width));
    resizer.setAttribute('aria-valuetext', '侧栏宽度 ' + width + ' 像素');
  }

  function applyDirectorySidebarWidth(value, persist) {
    const panel = herdrClaudeEls.panel;
    if (!panel) return 300;
    const panelWidth = desktopDirectoryPanelWidth();
    const width = clampDirectorySidebarWidth(value, panelWidth);
    panel.style.setProperty('--rd-directory-sidebar-width', width + 'px');
    updateDirectorySidebarResizerAria(width, panelWidth);
    if (persist) writeDirectoryRailPrefs({ width: width });
    return width;
  }

  function scheduleDirectoryRailGeometrySync() {
    const cancelFrame = window.cancelAnimationFrame || clearTimeout;
    const requestFrame = window.requestAnimationFrame
      || (callback => setTimeout(callback, 0));
    if (directoryRailGeometryFrame) cancelFrame(directoryRailGeometryFrame);
    // A media-query transition can fire before the desktop grid has its final
    // width. Waiting for two layout frames prevents a mobile panel width from
    // clamping (and visually replacing) the persisted desktop preference.
    directoryRailGeometryFrame = requestFrame(() => {
      directoryRailGeometryFrame = requestFrame(() => {
        directoryRailGeometryFrame = 0;
        if (directoryRailResizeActive
          || !isHerdrDesktopDirectoryLayout()
          || !activeDirectorySession) return;
        applyDirectorySidebarWidth(readDirectoryRailPrefs().width, false);
        syncDirectorySectionPreference(herdrClaudeEls.picker);
      });
    });
  }

  function bindDirectorySidebarResizer(resizer) {
    let dragging = false;
    let currentWidth = readDirectoryRailPrefs().width;

    const removeWindowFallback = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      window.removeEventListener('blur', finish);
    };

    const move = event => {
      if (!dragging) return;
      const panel = herdrClaudeEls.panel;
      if (!panel) return;
      const rect = panel.getBoundingClientRect();
      currentWidth = applyDirectorySidebarWidth(event.clientX - rect.left, false);
      event.preventDefault();
    };
    const finish = event => {
      if (!dragging) return;
      dragging = false;
      removeWindowFallback();
      directoryRailResizeActive = false;
      if (herdrClaudeEls.panel) {
        herdrClaudeEls.panel.classList.remove('is-resizing-directory-sidebar');
      }
      writeDirectoryRailPrefs({ width: currentWidth });
      if (event && Number.isFinite(Number(event.pointerId))
        && resizer.hasPointerCapture && resizer.hasPointerCapture(event.pointerId)) {
        try { resizer.releasePointerCapture(event.pointerId); } catch (_) {}
      }
    };
    resizer.addEventListener('pointerdown', event => {
      if (event.isPrimary === false || (event.button != null && event.button !== 0)) return;
      dragging = true;
      directoryRailResizeActive = true;
      currentWidth = herdrDesktopDirectorySidebar
        ? herdrDesktopDirectorySidebar.getBoundingClientRect().width
        : readDirectoryRailPrefs().width;
      if (herdrClaudeEls.panel) {
        herdrClaudeEls.panel.classList.add('is-resizing-directory-sidebar');
      }
      window.addEventListener('pointermove', move, { passive: false });
      window.addEventListener('pointerup', finish);
      window.addEventListener('pointercancel', finish);
      window.addEventListener('blur', finish);
      try { resizer.setPointerCapture(event.pointerId); } catch (_) {}
      event.preventDefault();
    });
    resizer.addEventListener('lostpointercapture', finish);
    resizer.addEventListener('keydown', event => {
      const prefs = readDirectoryRailPrefs();
      const panelWidth = desktopDirectoryPanelWidth();
      const current = herdrDesktopDirectorySidebar
        ? herdrDesktopDirectorySidebar.getBoundingClientRect().width
        : prefs.width;
      const step = event.shiftKey ? 32 : 8;
      let next = null;
      if (event.key === 'ArrowLeft') next = current - step;
      else if (event.key === 'ArrowRight') next = current + step;
      else if (event.key === 'Home') next = 240;
      else if (event.key === 'End') {
        next = clampDirectorySidebarWidth(Number.MAX_SAFE_INTEGER, panelWidth);
      }
      if (next == null) return;
      event.preventDefault();
      currentWidth = applyDirectorySidebarWidth(next, true);
    });
    resizer.addEventListener('dblclick', () => {
      currentWidth = applyDirectorySidebarWidth(300, true);
    });
  }

  function directorySectionMetrics(root) {
    if (!root) return null;
    const spaces = root.querySelector('#rd-spaces');
    const agents = root.querySelector('#rd-agents');
    if (!spaces || !agents) return null;
    const spacesHeight = spaces.getBoundingClientRect().height;
    const agentsHeight = agents.getBoundingClientRect().height;
    const total = spacesHeight + agentsHeight;
    if (!Number.isFinite(total) || total < 160) return null;
    const minimum = Math.max(80, total * 0.18);
    const maximum = Math.max(minimum, Math.min(total - 80, total * 0.78));
    return {
      spaces: spaces,
      agents: agents,
      spacesHeight: spacesHeight,
      total: total,
      minimum: minimum,
      maximum: maximum,
    };
  }

  function updateDirectorySectionResizerAria(root, ratio) {
    const resizer = root && root.querySelector('.rd-directory-section-resizer');
    if (!resizer) return;
    const percent = Math.round((clampDirectorySpacesRatio(ratio) || 0.5) * 100);
    resizer.setAttribute('aria-valuemin', '18');
    resizer.setAttribute('aria-valuemax', '78');
    resizer.setAttribute('aria-valuenow', String(percent));
    resizer.setAttribute('aria-valuetext', 'Spaces 高度 ' + percent + '%');
  }

  function applyDirectorySpacesHeight(root, requestedHeight, persist) {
    const metrics = directorySectionMetrics(root);
    if (!metrics) return null;
    const height = Math.max(
      metrics.minimum,
      Math.min(metrics.maximum, Number(requestedHeight) || metrics.spacesHeight)
    );
    const ratio = clampDirectorySpacesRatio(height / metrics.total) || 0.5;
    root.classList.add('rd-sections-resized');
    root.style.setProperty('--rd-spaces-height', Math.round(height) + 'px');
    updateDirectorySectionResizerAria(root, ratio);
    if (persist) writeDirectoryRailPrefs({ spacesRatio: ratio });
    return ratio;
  }

  function syncDirectorySectionPreference(root) {
    const metrics = directorySectionMetrics(root);
    if (!metrics) return;
    const ratio = readDirectoryRailPrefs().spacesRatio;
    if (ratio == null || !isHerdrDesktopDirectoryLayout()) {
      root.classList.remove('rd-sections-resized');
      root.style.removeProperty('--rd-spaces-height');
      updateDirectorySectionResizerAria(root, metrics.spacesHeight / metrics.total);
      return;
    }
    applyDirectorySpacesHeight(root, metrics.total * ratio, false);
  }

  function appendDirectorySectionResizer(root) {
    const resizer = document.createElement('div');
    resizer.className = 'rd-directory-section-resizer';
    resizer.tabIndex = 0;
    resizer.setAttribute('role', 'separator');
    resizer.setAttribute('aria-orientation', 'horizontal');
    resizer.setAttribute('aria-label', '调整 Spaces 与 Agents 高度');
    resizer.title = '拖动调整 Spaces 与 Agents 高度，双击恢复紧凑布局';
    let dragging = false;
    let startY = 0;
    let startHeight = 0;
    let currentRatio = null;

    const removeWindowFallback = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      window.removeEventListener('blur', finish);
    };

    const move = event => {
      if (!dragging) return;
      currentRatio = applyDirectorySpacesHeight(
        root,
        startHeight + event.clientY - startY,
        false
      );
      event.preventDefault();
    };
    const finish = event => {
      if (!dragging) return;
      dragging = false;
      removeWindowFallback();
      directoryRailResizeActive = false;
      if (herdrClaudeEls.panel) {
        herdrClaudeEls.panel.classList.remove('is-resizing-directory-sections');
      }
      if (currentRatio != null) writeDirectoryRailPrefs({ spacesRatio: currentRatio });
      if (event && Number.isFinite(Number(event.pointerId))
        && resizer.hasPointerCapture && resizer.hasPointerCapture(event.pointerId)) {
        try { resizer.releasePointerCapture(event.pointerId); } catch (_) {}
      }
    };
    resizer.addEventListener('pointerdown', event => {
      if (event.isPrimary === false || (event.button != null && event.button !== 0)) return;
      const metrics = directorySectionMetrics(root);
      if (!metrics) return;
      dragging = true;
      directoryRailResizeActive = true;
      startY = event.clientY;
      startHeight = metrics.spacesHeight;
      currentRatio = metrics.spacesHeight / metrics.total;
      if (herdrClaudeEls.panel) {
        herdrClaudeEls.panel.classList.add('is-resizing-directory-sections');
      }
      window.addEventListener('pointermove', move, { passive: false });
      window.addEventListener('pointerup', finish);
      window.addEventListener('pointercancel', finish);
      window.addEventListener('blur', finish);
      try { resizer.setPointerCapture(event.pointerId); } catch (_) {}
      event.preventDefault();
    });
    resizer.addEventListener('lostpointercapture', finish);
    resizer.addEventListener('keydown', event => {
      const metrics = directorySectionMetrics(root);
      if (!metrics) return;
      const step = event.shiftKey ? 32 : 8;
      let next = null;
      if (event.key === 'ArrowUp') next = metrics.spacesHeight - step;
      else if (event.key === 'ArrowDown') next = metrics.spacesHeight + step;
      else if (event.key === 'Home') next = metrics.minimum;
      else if (event.key === 'End') next = metrics.maximum;
      if (next == null) return;
      event.preventDefault();
      currentRatio = applyDirectorySpacesHeight(root, next, true);
    });
    resizer.addEventListener('dblclick', () => {
      writeDirectoryRailPrefs({ spacesRatio: null });
      root.classList.remove('rd-sections-resized');
      root.style.removeProperty('--rd-spaces-height');
      const metrics = directorySectionMetrics(root);
      if (metrics) updateDirectorySectionResizerAria(root, metrics.spacesHeight / metrics.total);
    });
    root.appendChild(resizer);
    return resizer;
  }

  function ensureDesktopDirectoryLayout() {
    const panel = herdrClaudeEls.panel;
    const picker = herdrClaudeEls.picker;
    if (!panel || !picker || !herdrClaudeEls.body) return false;
    if (!herdrPickerHomeAnchor) {
      herdrPickerHomeAnchor = document.createComment('cl-picker-home');
      picker.parentNode.insertBefore(herdrPickerHomeAnchor, picker);
    }
    if (!herdrDesktopDirectorySidebar) {
      const sidebar = document.createElement('aside');
      sidebar.className = 'rd-desktop-sidebar';
      sidebar.setAttribute('aria-label', 'Spaces 与 Agents');
      sidebar.hidden = true;
      panel.insertBefore(sidebar, panel.firstChild);
      herdrDesktopDirectorySidebar = sidebar;
    }
    if (!herdrDesktopDirectoryResizer) {
      const resizer = document.createElement('div');
      resizer.className = 'rd-desktop-sidebar-resizer';
      resizer.tabIndex = 0;
      resizer.setAttribute('role', 'separator');
      resizer.setAttribute('aria-orientation', 'vertical');
      resizer.setAttribute('aria-label', '调整 Agent 侧栏宽度');
      resizer.title = '拖动调整侧栏宽度，双击恢复 300 像素';
      resizer.hidden = true;
      panel.insertBefore(resizer, herdrDesktopDirectorySidebar.nextSibling);
      bindDirectorySidebarResizer(resizer);
      herdrDesktopDirectoryResizer = resizer;
    }
    if (!herdrDesktopDirectoryEmpty) {
      const empty = document.createElement('div');
      empty.className = 'rd-desktop-empty';
      empty.setAttribute('role', 'status');
      const title = document.createElement('strong');
      title.textContent = '选择一个 Agent';
      const detail = document.createElement('span');
      detail.textContent = '从左侧 Spaces 或 Agents 打开工作页';
      empty.appendChild(title);
      empty.appendChild(detail);
      empty.hidden = true;
      panel.insertBefore(empty, herdrDesktopDirectorySidebar.nextSibling);
      herdrDesktopDirectoryEmpty = empty;
    }
    return true;
  }

  function isHerdrDesktopDirectoryLayout() {
    const mediaMatches = herdrDesktopDirectoryQuery
      ? herdrDesktopDirectoryQuery.matches
      : Number(window.innerWidth || 0) >= 1024;
    const root = document.documentElement;
    return allowsDesktopDirectoryLayout(
      mediaMatches,
      root && root.classList ? Array.from(root.classList) : [],
    );
  }

  function syncDesktopDirectoryLayout() {
    if (!ensureDesktopDirectoryLayout()) return false;
    const desktop = isHerdrDesktopDirectoryLayout() && !!activeDirectorySession;
    const panel = herdrClaudeEls.panel;
    const picker = herdrClaudeEls.picker;
    panel.classList.toggle('desktop-directory-layout', desktop);
    herdrDesktopDirectorySidebar.hidden = !desktop;
    herdrDesktopDirectoryResizer.hidden = !desktop;
    if (desktop) {
      if (picker.parentNode !== herdrDesktopDirectorySidebar) {
        herdrDesktopDirectorySidebar.appendChild(picker);
      }
      picker.style.display = 'block';
      if (!directoryRailResizeActive) {
        applyDirectorySidebarWidth(readDirectoryRailPrefs().width, false);
        syncDirectorySectionPreference(picker);
        scheduleDirectoryRailGeometrySync();
      }
      herdrDesktopDirectoryEmpty.hidden = !panel.classList.contains('directory-mode');
    } else {
      const home = herdrPickerHomeAnchor && herdrPickerHomeAnchor.parentNode;
      if (home && picker.parentNode !== home) {
        home.insertBefore(picker, herdrPickerHomeAnchor.nextSibling);
      }
      picker.style.display = panel.classList.contains('picker-mode') ? 'block' : 'none';
      herdrDesktopDirectoryEmpty.hidden = true;
    }
    return desktop;
  }

  function syncDirectorySelection() {
    const selectedId = String((claudeTarget && claudeTarget.id) || '');
    if (!herdrClaudeEls.picker) return;
    herdrClaudeEls.picker.querySelectorAll([
      '.rd-agent-chip[data-pane-id]',
      '.rd-agent-row[data-pane-id]',
      '.herdr-agent-row[data-pane-id]',
    ].join(',')).forEach(node => {
      const active = !!selectedId && String(node.dataset.paneId || '') === selectedId;
      node.classList.toggle('is-active', active);
      const ariaNode = node.classList.contains('herdr-agent-row')
        ? node.querySelector('.herdr-agent-main')
        : node;
      if (!ariaNode) return;
      if (active) ariaNode.setAttribute('aria-current', 'true');
      else ariaNode.removeAttribute('aria-current');
    });
    const selectedKey = directorySelectedWorkspaceKey
      || (claudeTarget ? directoryWorkspaceIdentity(claudeTarget).key : '');
    herdrClaudeEls.picker.querySelectorAll('.rd-space[data-workspace-key]').forEach(node => {
      const active = !!selectedKey && String(node.dataset.workspaceKey || '') === selectedKey;
      node.classList.toggle('is-selected', active);
      if (active) node.setAttribute('aria-current', 'true');
      else node.removeAttribute('aria-current');
    });
    const footerMenu = herdrClaudeEls.picker.querySelector('.rd-workspace-footer-menu');
    if (footerMenu) footerMenu.disabled = !selectedKey;
  }

  function bindDesktopDirectoryLayout() {
    if (herdrDesktopDirectoryBound) return;
    herdrDesktopDirectoryBound = true;
    syncDesktopDirectoryLayout();
    const onChange = () => {
      const desktop = syncDesktopDirectoryLayout();
      if (!desktop || !herdrGroups.length) return;
      lastPickerSig = '';
      renderPicker(true).catch(() => {});
    };
    if (herdrDesktopDirectoryQuery) {
      if (typeof herdrDesktopDirectoryQuery.addEventListener === 'function') {
        herdrDesktopDirectoryQuery.addEventListener('change', onChange);
      } else if (typeof herdrDesktopDirectoryQuery.addListener === 'function') {
        herdrDesktopDirectoryQuery.addListener(onChange);
      }
    }
    window.addEventListener('resize', () => {
      // Browser zoom can cross the desktop media boundary while Android still
      // owns the mobile shell. Always recompute instead of trusting only the
      // MediaQueryList change event.
      onChange();
      scheduleDirectoryRailGeometrySync();
    }, { passive: true });
  }

  function setHerdrImmersiveMode(on) {
    const wasAtBottom = transcriptStickBottom;
    const previous = herdrImmersiveMode;
    herdrImmersiveMode = applyImmersiveUiState(
      herdrClaudeEls.panel,
      herdrClaudeEls.immersiveToggle,
      document.documentElement,
      on
    );
    if (herdrImmersiveMode) {
      setComposerHudExpanded(false);
      hideCmdPopup();
      if (queueOpen) setQueueOpen(false);
      document.querySelectorAll('.cl-desktop-agent-menu[open]').forEach(details => {
        details.open = false;
      });
    }
    syncWorkspaceAgentProxies();
    notifyAppChromeSync();
    if (previous !== herdrImmersiveMode && wasAtBottom && herdrClaudeEls.transcript) {
      const frame = window.requestAnimationFrame || (callback => setTimeout(callback, 0));
      frame(() => {
        herdrClaudeEls.transcript.scrollTop = herdrClaudeEls.transcript.scrollHeight;
        transcriptStickBottom = true;
      });
    }
    return herdrImmersiveMode;
  }

  window.__setHerdrImmersiveMode = setHerdrImmersiveMode;

  function enterPickerMode(on) {
    if (!herdrClaudeEls.panel) return;
    if (on && herdrImmersiveMode) setHerdrImmersiveMode(false);
    const sessionDetail = !!on && !!activeDirectorySession;
    const sessionLanding = !!on && !activeDirectorySession;
    herdrClaudeEls.panel.classList.toggle('picker-mode', !!on);
    herdrClaudeEls.panel.classList.toggle('directory-mode', sessionDetail);
    herdrClaudeEls.panel.classList.toggle('session-detail-mode', sessionDetail);
    herdrClaudeEls.panel.classList.toggle('session-landing-mode', sessionLanding);
    herdrClaudeEls.panel.classList.toggle('workspace-mode', !on && !!claudeTarget);
    if (herdrClaudeEls.picker) herdrClaudeEls.picker.style.display = on ? 'block' : 'none';
    if (herdrClaudeEls.backPane) herdrClaudeEls.backPane.style.display = on ? 'none' : '';
    syncDesktopDirectoryLayout();
  }

  let bottomWorkspaceId = '';
  let bottomSessionName = '';

  function currentBottomGroup() {
    if (!herdrGroups.length) return null;
    // When browsing the progressive Session sheet, the user's Workspace pick wins
    // over the currently open chat Agent (which lives in another workspace).
    if (bottomSheetSession && bottomWorkspaceId) {
      const byBrowse = herdrGroups.find(g =>
        g.runtime_session === bottomSheetSession
        && String(g.id) === String(bottomWorkspaceId)
      );
      if (byBrowse) return byBrowse;
    }
    if (claudeTarget) {
      const byPane = herdrGroups.find(g => g.panes.some(p => p.id === claudeTarget.id));
      if (byPane) return byPane;
    }
    if (bottomWorkspaceId) {
      const sess = bottomSessionName || createTargetSession;
      const byId = herdrGroups.find(g =>
        String(g.id) === String(bottomWorkspaceId) && (!sess || g.runtime_session === sess)
      );
      if (byId) return byId;
    }
    return null;
  }

  function currentTargetWorkspaceGroup() {
    if (!claudeTarget || !herdrGroups.length) return null;
    const byPane = herdrGroups.find(group =>
      !isSystemLabel(group.label)
      && (group.panes || []).some(pane => String(pane.id || '') === String(claudeTarget.id || ''))
    );
    if (byPane) return byPane;
    const session = paneSession(claudeTarget);
    const workspaceId = String(claudeTarget.workspace_id || '');
    if (!session || !workspaceId) return null;
    return herdrGroups.find(group =>
      !isSystemLabel(group.label)
      && String(group.runtime_session || '') === session
      && String(group.id || '') === workspaceId
    ) || null;
  }

  function renderWorkspaceHeader(force) {
    const group = currentTargetWorkspaceGroup();
    const target = claudeTarget;
    const name = group
      ? directoryWorkspaceName(group, normalizeWorkspaceCwd(group.cwd), group.id)
      : 'Workspace';
    const branch = group
      ? (directoryBranch(group) || directoryBranch(target)
        || directoryShortPath(group.cwd || (target && target.cwd), true))
      : '';
    const sig = JSON.stringify([
      target && target.id || '',
      group && group.runtime_session || '',
      group && group.id || '',
      name,
      branch,
    ]);
    if (!force && sig === lastWorkspaceHeaderSig) return;
    lastWorkspaceHeaderSig = sig;
    setText(herdrClaudeEls.wsName, name);
    setText(herdrClaudeEls.wsBranch, branch);
    if (herdrClaudeEls.wsBranch) herdrClaudeEls.wsBranch.hidden = !branch;
    if (herdrClaudeEls.wsIdentity) {
      herdrClaudeEls.wsIdentity.title = group
        ? '返回 Spaces · ' + (group.cwd || name)
        : '返回 Spaces';
    }
  }

  function renderWsTabs(force) {
    const root = herdrClaudeEls.wsTabs;
    if (!root) return;
    const group = currentTargetWorkspaceGroup();
    const tabs = group ? computeWorkspaceTabs(
      group.panes.map(pane => ({ ...pane, directory_state: paneIndicatorState(pane) })),
      claudeTarget && claudeTarget.id
    ) : [];
    const sig = JSON.stringify([
      group && group.runtime_session || '',
      group && group.id || '',
      tabs.map(tab => {
        const provider = workspaceTabProviderMeta(tab.pane);
        return [tab.pane.id, tab.name, tab.state, tab.active, provider.backend, provider.icon];
      }),
    ]);
    if (!force && sig === lastWsTabsSig) return;
    lastWsTabsSig = sig;
    const scrollLeft = root.scrollLeft;
    root.innerHTML = '';
    root.hidden = !group;
    if (!group) return;

    tabs.forEach(tabItem => {
      const pane = tabItem.pane;
      const provider = workspaceTabProviderMeta(pane);
      const tab = document.createElement('button');
      tab.type = 'button';
      tab.className = 'ws-tab' + (tabItem.active ? ' active' : '');
      if (tabItem.terminal) tab.classList.add('is-terminal');
      tab.dataset.paneId = pane.id;
      tab.dataset.agent = provider.backend;
      tab.dataset.providerIcon = provider.icon;
      tab.setAttribute('role', 'tab');
      tab.setAttribute('aria-selected', tabItem.active ? 'true' : 'false');
      tab.setAttribute(
        'aria-label',
        provider.label + ' · ' + tabItem.name + ' · ' + stateLabel(tabItem.state),
      );
      tab.tabIndex = tabItem.active ? 0 : -1;
      tab.title = tabItem.terminal
        ? provider.label + ' · ' + tabItem.name + ' · 在 Agent 页面打开终端'
        : provider.label + ' · ' + tabItem.name + ' · '
          + stateLabel(tabItem.state) + ' · 右键或长按打开菜单';
      const dot = document.createElement('span');
      dot.className = 'ws-tab-dot ' + tabItem.state;
      dot.setAttribute('aria-hidden', 'true');
      const providerLogo = document.createElement('span');
      providerLogo.className = 'ws-tab-provider-logo';
      providerLogo.setAttribute('aria-hidden', 'true');
      const name = document.createElement('span');
      name.className = 'ws-tab-name';
      name.textContent = tabItem.name;
      tab.appendChild(dot);
      tab.appendChild(providerLogo);
      tab.appendChild(name);
      bindDirectoryPaneAction(tab, pane);
      root.appendChild(tab);
    });

    const add = document.createElement('button');
    add.type = 'button';
    add.className = 'ws-tab-add';
    add.title = '在此项目新开 Agent';
    add.setAttribute('aria-label', '在 ' + (group.label || group.id) + ' 新开 Agent');
    add.textContent = '＋';
    add.addEventListener('click', () => {
      createTargetSession = group.runtime_session || herdrPrimarySession || createTargetSession;
      createTargetWorkspaceId = String(group.id || '');
      openCreateDialog('agent', {
        cwd: group.cwd || (claudeTarget && claudeTarget.cwd) || '',
        name: group.label || group.id,
      });
    });
    root.appendChild(add);
    requestAnimationFrame(() => { root.scrollLeft = scrollLeft; });
  }

  function sessionDisplayName(sessionOrName) {
    if (sessionOrName && typeof sessionOrName === 'object') {
      const explicit = String(sessionOrName.display_name || '').trim();
      if (explicit) return explicit;
      return sessionDisplayName(sessionOrName.name);
    }
    const raw = String(sessionOrName || '').trim();
    if (raw === 'remote-code') return 'work';
    return raw;
  }

  function visibleSessionsForUi(sessions) {
    const list = Array.isArray(sessions) ? sessions : [];
    const filtered = list.filter((session) => {
      const name = String((session && session.name) || '').trim();
      const emptyStoppedDefault = name === 'default'
        && !session.running
        && !(session.agents || 0)
        && !(session.project_workspace_count || 0)
        && !(Array.isArray(session.panes) && session.panes.length);
      return !emptyStoppedDefault;
    });
    return filtered.length ? filtered : list;
  }

  function renderWsStatusline(force) {
    const root = herdrClaudeEls.wsStatusline;
    if (!root) return;
    const group = currentTargetWorkspaceGroup();
    const target = claudeTarget;
    const backend = target ? paneBackend(target) : '';
    const compact = isCompactComposerFooter();
    const model = group
      ? (currentWorkspaceHudModel || formatModelLabel(currentComposerHud, backend))
      : '';
    const ctx = group ? statuslineContextLabel(backend, currentComposerHud, compact) : '';
    const usage = group
      ? compactFooterUsageText(backend, headerUsageWindows, headerUsageInflight, compact)
      : '';
    const cwd = group ? directoryShortPath(group.cwd || (target && target.cwd), false) : '';
    const session = target ? paneSession(target) : '';
    const sessionLabel = session ? sessionDisplayName(session) : '';
    const windowIndex = target ? directoryWindowIndex(target) : Number.MAX_SAFE_INTEGER;
    const coordinate = sessionLabel
      ? (windowIndex === Number.MAX_SAFE_INTEGER ? sessionLabel : sessionLabel + ':' + windowIndex)
      : '';
    const sig = JSON.stringify([model, ctx, usage, cwd, coordinate, compact]);
    if (!force && sig === lastWsStatuslineSig) return;
    lastWsStatuslineSig = sig;
    root.hidden = !group;
    setText(herdrClaudeEls.wsSlModel, model);
    setText(herdrClaudeEls.wsSlCtx, ctx);
    setText(herdrClaudeEls.wsSlUsage, usage);
    setText(herdrClaudeEls.wsSlCwd, cwd);
    setText(herdrClaudeEls.wsSlSession, coordinate);
    if (herdrClaudeEls.wsSlModel) herdrClaudeEls.wsSlModel.hidden = !model;
    if (herdrClaudeEls.wsSlCtx) herdrClaudeEls.wsSlCtx.hidden = !ctx;
    if (herdrClaudeEls.wsSlUsage) {
      herdrClaudeEls.wsSlUsage.hidden = !usage;
      herdrClaudeEls.wsSlUsage.title = compactFooterUsageTitle(backend, headerUsageWindows) || usage;
      herdrClaudeEls.wsSlUsage.setAttribute('aria-label', compactFooterUsageTitle(backend, headerUsageWindows) || usage);
    }
    if (herdrClaudeEls.wsSlCwd) herdrClaudeEls.wsSlCwd.hidden = !cwd;
    if (herdrClaudeEls.wsSlSession) herdrClaudeEls.wsSlSession.hidden = !coordinate;
    if (herdrClaudeEls.wsSlModelCtxSep) herdrClaudeEls.wsSlModelCtxSep.hidden = !(model && ctx);
    if (herdrClaudeEls.wsSlUsageSep) {
      herdrClaudeEls.wsSlUsageSep.hidden = !(usage && (model || ctx));
    }
    if (herdrClaudeEls.wsSlLocationSep) {
      herdrClaudeEls.wsSlLocationSep.hidden = !(cwd && (model || ctx || usage));
    }
    if (herdrClaudeEls.wsSlSessionSep) {
      herdrClaudeEls.wsSlSessionSep.hidden = !(coordinate && (model || ctx || usage || cwd));
    }
    if (herdrClaudeEls.wsSlModel) {
      herdrClaudeEls.wsSlModel.title = model ? '展开上下文 HUD' : '';
      herdrClaudeEls.wsSlModel.setAttribute('aria-label', model ? ('当前模型 ' + model + '，切换上下文 HUD') : '');
    }
    const fullStatus = [model, ctx, usage, cwd, coordinate].filter(Boolean).join(' · ');
    root.title = fullStatus;
    root.setAttribute('aria-label', fullStatus || '当前 Agent 状态');
  }

  function renderWorkspaceChrome(force) {
    syncDirectoryTouchTarget(herdrClaudeEls.panel);
    renderWorkspaceHeader(!!force);
    renderWsTabs(!!force);
    renderWsStatusline(!!force);
  }

  function returnToDirectory() {
    setComposerHudExpanded(false);
    hideCmdPopup();
    resetPromptHistoryNavigation();
    activeDirectorySession = paneSession(claudeTarget) || activeDirectorySession;
    clearHerdrTargetRestore(false);
    claudeForcePicker = true;
    enterPickerMode(true);
    syncHeader();
    renderPicker(false).catch(() => {});
    refreshClaude({ preserveDirectorySession: true });
  }

  function snapshotSignature(groups, selectedId, forcePicker) {
    try {
      return JSON.stringify({
        forcePicker: !!forcePicker,
        selectedId: selectedId || '',
        primary: herdrPrimarySession || '',
        inventory: (herdrSessionInventory || []).map(s => ([
          s.name, s.running, s.available, s.agents, s.project_workspace_count, s.error || '',
          (s.panes || []).map(p => [
            p.id, p.label, p.backend, p.status, paneIndicatorState(p),
            p.terminal_title_stripped || p.terminal_title || '',
            p.restore_error || '', p.launch_pending ? 1 : 0,
          ]).join(';'),
        ])),
        groups: (groups || []).map(g => ({
          id: g.id,
          label: g.label,
          cwd: g.cwd,
          branch: directoryBranch(g),
          session: g.runtime_session || '',
          panes: (g.panes || []).map(p => [
            p.id, paneLabel(p), paneState(p), paneIndicatorState(p), p.backend || '',
            p.terminal_title_stripped || p.terminal_title || '',
            p.restore_error || '', p.launch_pending ? 1 : 0,
          ]),
        })),
      });
    } catch (_) {
      return String(Date.now());
    }
  }

  function transcriptSignature(messages) {
    try {
      return JSON.stringify((messages || []).map(transcriptMessageRenderSignature));
    } catch (_) {
      return String(Date.now());
    }
  }

  function bindTranscriptScrollGuard() {
    const root = herdrClaudeEls.transcript;
    if (!root || transcriptScrollBound) return;
    transcriptScrollBound = true;
    let prevQScrollTimer = 0;
    root.addEventListener('scroll', () => {
      const distance = root.scrollHeight - root.scrollTop - root.clientHeight;
      const atBottom = distance < 80;
      transcriptStickBottom = atBottom;
      // Near top → load older history (infinite scroll up)
      if (root.scrollTop < 48) {
        loadOlderTranscript().catch(() => {});
      }
      // When user scrolls back to the bottom, snap 「上问」 strip to the
      // latest user question (don't keep an older navigation cursor).
      if (atBottom) {
        if (prevQCursor != null) {
          const users = listUserMessages();
          const latest = users.length ? users.length - 1 : null;
          if (prevQCursor !== latest) {
            prevQCursor = null;
            prevQKey = '';
            prevQLastJumpAt = 0;
            updatePrevQuestionBar();
          }
        }
      } else {
        // Debounced: while browsing mid-history, keep bar in sync with the
        // nearest user question at/above the viewport top (manual scroll).
        if (prevQScrollTimer) clearTimeout(prevQScrollTimer);
        prevQScrollTimer = setTimeout(() => {
          prevQScrollTimer = 0;
          syncPrevQuestionBarToViewport();
        }, 120);
      }
    }, { passive: true });
  }

  function paneTranscriptPreviewIdentity(pane) {
    return JSON.stringify([pane.id, pane.backend || pane.agent || '',
      pane.agent_process_id || '', pane.agent_session_kind || '', pane.agent_session_value || '']);
  }

  function cachePaneTranscriptPreview(cache, pane, messages, now) {
    if (!pane || !pane.id) return;
    cache.delete(pane.id);
    const list = (Array.isArray(messages) ? messages : []).slice(-80);
    if (!list.length) return;
    const serialized = JSON.stringify(list);
    if (serialized.length > 500000) return;
    cache.set(pane.id, { identity: paneTranscriptPreviewIdentity(pane), serialized: serialized, at: now });
    while (cache.size > 6) cache.delete(cache.keys().next().value);
  }

  function readPaneTranscriptPreview(cache, pane, now) {
    const saved = pane && cache.get(pane.id);
    if (!saved || now - saved.at > 300000 || saved.identity !== paneTranscriptPreviewIdentity(pane)) return null;
    return JSON.parse(saved.serialized);
  }

  function cachePaneTranscriptView(cache, pane, root, state, now) {
    if (!pane || !pane.id) return;
    cache.delete(pane.id);
    if (!root || !root.childNodes.length || !state || !state.messages.length) return;
    // Bound both retained DOM and history. This is a display cache until a
    // new server response validates the exact native session and history.
    const serialized = JSON.stringify(state);
    if (serialized.length > 1000000 || state.messages.length > TRANSCRIPT_WINDOW_LIMIT) return;
    cache.set(pane.id, {
      identity: paneTranscriptPreviewIdentity(pane), at: now, serialized,
      nodes: Array.from(root.childNodes).filter(node => !node.classList?.contains('cl-transcript-sync')),
      scrollTop: root.scrollTop, stickBottom: !!state.stickBottom,
      mode: state.mode, signature: state.signature,
    });
    while (cache.size > 3) cache.delete(cache.keys().next().value);
  }

  function restorePaneTranscriptView(cache, pane, root, now) {
    const saved = pane && cache.get(pane.id);
    if (pane) cache.delete(pane.id);
    if (!root || !saved || now - saved.at > 300000
      || saved.identity !== paneTranscriptPreviewIdentity(pane)) return null;
    root.replaceChildren(...saved.nodes);
    root.scrollTop = saved.stickBottom ? root.scrollHeight : saved.scrollTop;
    return saved;
  }

  function validatedPaneViewHistory(view, pane, response) {
    if (!view || !pane || view.identity !== paneTranscriptPreviewIdentity(pane)) return null;
    const state = JSON.parse(view.serialized);
    const session = String(response.session || response.hud?.session_id || '');
    const revision = String(response.history_revision || '');
    if (!session || !revision || state.session !== session || state.historyRevision !== revision) return null;
    return state;
  }

  function resetTranscriptCache() {
    abortRewindHistoryLoad();
    transcriptRequestSeq += 1;
    transcriptCache = [];
    transcriptHasMoreBefore = true;
    transcriptBeforeCursor = null;
    transcriptTailReady = false;
    transcriptLoadingOlder = false;
    transcriptAgentState = '';
    transcriptRuntimeStatus = '';
    transcriptRuntimeObservationSeq = 0;
    transcriptPaneId = claudeTarget ? String(claudeTarget.id || '') : '';
    transcriptSessionId = '';
    transcriptHistoryRevision = '';
    transcriptHistoryTruncated = false;
    transcriptHistoryWarning = "";
    transcriptWindowDetached = false;
    transcriptCursor = '';
    transcriptUserCursor = '';
    resetTranscriptDomState();
    resetPrevQuestionNavigation();
  }

  function removeTranscriptResetOptimisticMessages(paneId) {
    const id = String(paneId || '');
    const existing = optimisticMessagesForPane(id);
    const next = existing.filter(message => !isTranscriptResetJournalEntry({
      text: message && message.text,
      matchText: message && message._matchText,
    }));
    if (next.length) optimisticUserMessagesByPane.set(id, next);
    else optimisticUserMessagesByPane.delete(id);
    persistOptimisticSendJournal();
  }

  function rewindPaneFingerprint(pane) {
    if (!pane || typeof pane !== 'object') return '';
    return [
      String(pane.runtime || ''),
      String(paneSession(pane) || pane.runtime_session || ''),
      String(pane.workspace_id || ''),
      String(paneBackend(pane) || ''),
      normalizeWorkspaceCwd(pane.cwd || pane.path || ''),
    ].join('\x1f');
  }

  function rewindPaneGeneration(pane) {
    if (!pane || typeof pane !== 'object') return '';
    const value = pane.pane_generation
      ?? pane.generation_id
      ?? pane.instance_id
      ?? pane.created_at
      ?? pane.createdAt;
    return value == null ? '' : String(value);
  }

  function normalizePersistedRewindCandidate(raw) {
    const candidate = raw && typeof raw === 'object' ? raw : {};
    const text = String(candidate.text || '');
    const canonicalHistoryIndex = Number(
      candidate.canonicalHistoryIndex != null
        ? candidate.canonicalHistoryIndex
        : candidate.historyIndex
    );
    const historyIndex = canonicalHistoryIndex;
    if (!text || !Number.isInteger(historyIndex) || historyIndex < 0) return null;
    return {
      key: String(candidate.key || ''),
      receipt: String(candidate.receipt || ''),
      turnId: String(candidate.turnId || candidate.turn_id || ''),
      historyIndex: historyIndex,
      canonicalHistoryIndex: historyIndex,
      text: text,
      label: String(candidate.label || text).replace(/\s+/g, ' ').trim().slice(0, 180),
      firstPromptReset: candidate.firstPromptReset === true,
      historyTruncated: candidate.historyTruncated === true,
    };
  }

  function ensureRewindStateLoaded() {
    if (rewindStateLoaded || rewindStateLoading) return;
    rewindStateLoading = true;
    const pendingToSchedule = [];
    const remoteToSchedule = [];
    try {
      const pending = JSON.parse(sessionStorage.getItem(REWIND_BRANCH_PENDING_KEY) || '[]');
      (Array.isArray(pending) ? pending : []).slice(-48).forEach(raw => {
        const paneId = String(raw && raw.paneId || '');
        const candidate = normalizePersistedRewindCandidate(raw && raw.candidate);
        const previousUserKeys = Array.isArray(raw && raw.previousUserKeys)
          ? raw.previousUserKeys.map(String).slice(-500)
          : [];
        if (!paneId || !candidate || !previousUserKeys.length) return;
        const record = {
          paneId: paneId,
          previousSession: String(raw.previousSession || ''),
          previousHistoryRevision: String(raw.previousHistoryRevision || ''),
          backend: String(raw.backend || ''),
          candidate: candidate,
          previousUserKeys: previousUserKeys,
          historySource: String(raw.historySource || 'legacy-bounded-transcript'),
          paneFingerprint: String(raw.paneFingerprint || ''),
          paneGeneration: String(raw.paneGeneration || ''),
          runtimeSession: String(raw.runtimeSession || ''),
          startedAt: Number(raw.startedAt) || Date.now(),
          uncertain: !!raw.uncertain,
          observedSession: String(raw.observedSession || ''),
          incompatibleCount: Math.max(0, Number(raw.incompatibleCount) || 0),
          incompatibleStartedAt: Number(raw.incompatibleStartedAt) || 0,
          missingSnapshotCount: Math.max(0, Number(raw.missingSnapshotCount) || 0),
          generation: 0,
          deferred: true,
          timedOut: !!raw.timedOut,
          timeoutReported: !!raw.timeoutReported,
        };
        rewindBranchPendingByPane.set(paneId, record);
        pendingToSchedule.push(record);
      });
    } catch (_) {}
    try {
      const remote = JSON.parse(sessionStorage.getItem(REWIND_REMOTE_COMPOSER_KEY) || '[]');
      (Array.isArray(remote) ? remote : []).slice(-48).forEach(raw => {
        const paneId = String(raw && raw.paneId || '');
        const text = String(raw && raw.text || '');
        if (!paneId || !text) return;
        const record = {
          paneId: paneId,
          text: text,
          candidate: normalizePersistedRewindCandidate(raw.candidate),
          backend: String(raw.backend || ''),
          paneFingerprint: String(raw.paneFingerprint || ''),
          paneGeneration: String(raw.paneGeneration || ''),
          runtimeSession: String(raw.runtimeSession || ''),
          branchSession: String(raw.branchSession || ''),
          parentSession: String(raw.parentSession || ''),
          firstPromptReset: !!raw.firstPromptReset,
          failedBranchRecovery: !!raw.failedBranchRecovery,
          preRolloutBranch: !!raw.preRolloutBranch,
          branchCursor: String(raw.branchCursor || ''),
          submitCursor: String(raw.submitCursor || ''),
          branchUserCursor: String(raw.branchUserCursor || ''),
          submitUserCursor: String(raw.submitUserCursor || ''),
          submitUserCursorArmed: !!raw.submitUserCursorArmed,
          branchUserCount: Math.max(0, Number(raw.branchUserCount) || 0),
          createdAt: Number(raw.createdAt) || Date.now(),
          // A terminal revision is only valid for the page lifetime in which it
          // was observed. Reload always requires a fresh composer proof.
          expectedRevision: null,
          expectedScreenToken: '',
          submissionPending: !!raw.submissionPending,
          submissionUncertain: !!raw.submissionUncertain,
          recoveryRequired: true,
          metadataProofCount: Math.max(0, Number(raw.metadataProofCount) || 0),
          missingSnapshotCount: Math.max(0, Number(raw.missingSnapshotCount) || 0),
          reconcileInFlight: false,
          reconciledAt: 0,
        };
        rewindRemoteComposerByPane.set(paneId, record);
        if (
          record.preRolloutBranch
          && (record.submissionPending || record.submissionUncertain)
        ) remoteToSchedule.push(record);
      });
    } catch (_) {}
    try {
      const activeMenus = JSON.parse(sessionStorage.getItem(REWIND_MENU_ACTIVE_KEY) || '[]');
      (Array.isArray(activeMenus) ? activeMenus : []).slice(-48).forEach(raw => {
        const paneId = String(raw && raw.paneId || '');
        if (!paneId) return;
        rewindMenuActiveByPane.set(paneId, {
          paneId: paneId,
          backend: String(raw.backend || ''),
          runtimeSession: String(raw.runtimeSession || ''),
          paneFingerprint: String(raw.paneFingerprint || ''),
          paneGeneration: String(raw.paneGeneration || ''),
          selectedKey: String(raw.selectedKey || ''),
          selectedIndex: Math.max(-1, Number(raw.selectedIndex) || 0),
          selectedFromEnd: raw.selectedFromEnd != null
            && Number.isInteger(Number(raw.selectedFromEnd))
            && Number(raw.selectedFromEnd) >= 0
            ? Number(raw.selectedFromEnd)
            : null,
          // Native rewind highlighting is not observable in a plain-text pane
          // read. A reload must never trust the old page's cursor anchor.
          nativeAnchorKnown: false,
          nativeAnchorFromEnd: null,
          startedAt: Number(raw.startedAt) || Date.now(),
          inactiveObservations: Math.max(0, Number(raw.inactiveObservations) || 0),
          missingSnapshotCount: Math.max(0, Number(raw.missingSnapshotCount) || 0),
        });
      });
    } catch (_) {}
    try {
      const dismissals = JSON.parse(sessionStorage.getItem(CHOICE_DISMISS_PENDING_KEY) || '[]');
      (Array.isArray(dismissals) ? dismissals : []).slice(-48).forEach(raw => {
        const paneId = String(raw && raw.paneId || '');
        if (!paneId) return;
        choiceDismissPendingByPane.set(paneId, {
          paneId: paneId,
          backend: String(raw.backend || ''),
          mode: String(raw.mode || 'choice'),
          runtimeSession: String(raw.runtimeSession || ''),
          paneFingerprint: String(raw.paneFingerprint || ''),
          paneGeneration: String(raw.paneGeneration || ''),
          startedAt: Number(raw.startedAt) || Date.now(),
          missingSnapshotCount: Math.max(0, Number(raw.missingSnapshotCount) || 0),
          retryCount: Math.max(0, Number(raw.retryCount) || 0),
          lastAttemptAt: Number(raw.lastAttemptAt) || 0,
          cancelAttemptedAt: Number(raw.cancelAttemptedAt) || 0,
          cancelAcknowledgedAt: Number(raw.cancelAcknowledgedAt) || 0,
          inFlight: false,
        });
      });
    } catch (_) {}
    rewindStateLoading = false;
    rewindStateLoaded = true;
    pendingToSchedule.forEach(record => scheduleRewindBranchWait(record.paneId, record));
    remoteToSchedule.forEach(record => {
      scheduleRewindRemoteSubmissionVerification(record.paneId, record);
    });
  }

  function persistRewindState() {
    ensureRewindStateLoaded();
    try {
      sessionStorage.setItem(
        REWIND_BRANCH_PENDING_KEY,
        JSON.stringify(Array.from(rewindBranchPendingByPane.values()).slice(-48).map(record => ({
          paneId: String(record.paneId || ''),
          previousSession: String(record.previousSession || ''),
          previousHistoryRevision: String(record.previousHistoryRevision || ''),
          backend: String(record.backend || ''),
          candidate: record.candidate || null,
          previousUserKeys: Array.isArray(record.previousUserKeys) ? record.previousUserKeys : [],
          historySource: String(record.historySource || ''),
          paneFingerprint: String(record.paneFingerprint || ''),
          paneGeneration: String(record.paneGeneration || ''),
          runtimeSession: String(record.runtimeSession || ''),
          startedAt: Number(record.startedAt) || Date.now(),
          uncertain: !!record.uncertain,
          observedSession: String(record.observedSession || ''),
          incompatibleCount: Math.max(0, Number(record.incompatibleCount) || 0),
          incompatibleStartedAt: Number(record.incompatibleStartedAt) || 0,
          missingSnapshotCount: Math.max(0, Number(record.missingSnapshotCount) || 0),
          timedOut: !!record.timedOut,
          timeoutReported: !!record.timeoutReported,
        })))
      );
      sessionStorage.setItem(
        REWIND_REMOTE_COMPOSER_KEY,
        JSON.stringify(Array.from(rewindRemoteComposerByPane.values()).slice(-48).map(record => ({
          paneId: String(record.paneId || ''),
          text: String(record.text || ''),
          candidate: record.candidate || null,
          backend: String(record.backend || ''),
          paneFingerprint: String(record.paneFingerprint || ''),
          paneGeneration: String(record.paneGeneration || ''),
          runtimeSession: String(record.runtimeSession || ''),
          branchSession: String(record.branchSession || ''),
          parentSession: String(record.parentSession || ''),
          firstPromptReset: !!record.firstPromptReset,
          failedBranchRecovery: !!record.failedBranchRecovery,
          preRolloutBranch: !!record.preRolloutBranch,
          branchCursor: String(record.branchCursor || ''),
          submitCursor: String(record.submitCursor || ''),
          branchUserCursor: String(record.branchUserCursor || ''),
          submitUserCursor: String(record.submitUserCursor || ''),
          submitUserCursorArmed: !!record.submitUserCursorArmed,
          branchUserCount: Math.max(0, Number(record.branchUserCount) || 0),
          createdAt: Number(record.createdAt) || Date.now(),
          expectedRevision: Number.isInteger(record.expectedRevision)
            ? record.expectedRevision
            : null,
          expectedScreenToken: String(record.expectedScreenToken || ''),
          submissionPending: !!record.submissionPending,
          submissionUncertain: !!record.submissionUncertain,
          recoveryRequired: !!record.recoveryRequired,
          metadataProofCount: Math.max(0, Number(record.metadataProofCount) || 0),
          missingSnapshotCount: Math.max(0, Number(record.missingSnapshotCount) || 0),
        })))
      );
      sessionStorage.setItem(
        REWIND_MENU_ACTIVE_KEY,
        JSON.stringify(Array.from(rewindMenuActiveByPane.values()).slice(-48).map(record => ({
          paneId: String(record.paneId || ''),
          backend: String(record.backend || ''),
          runtimeSession: String(record.runtimeSession || ''),
          paneFingerprint: String(record.paneFingerprint || ''),
          paneGeneration: String(record.paneGeneration || ''),
          selectedKey: String(record.selectedKey || ''),
          selectedIndex: Math.max(-1, Number(record.selectedIndex) || 0),
          selectedFromEnd: record.selectedFromEnd != null
            && Number.isInteger(Number(record.selectedFromEnd))
            && Number(record.selectedFromEnd) >= 0
            ? Number(record.selectedFromEnd)
            : null,
          startedAt: Number(record.startedAt) || Date.now(),
          inactiveObservations: Math.max(0, Number(record.inactiveObservations) || 0),
          missingSnapshotCount: Math.max(0, Number(record.missingSnapshotCount) || 0),
        })))
      );
      sessionStorage.setItem(
        CHOICE_DISMISS_PENDING_KEY,
        JSON.stringify(Array.from(choiceDismissPendingByPane.values()).slice(-48).map(record => ({
          paneId: String(record.paneId || ''),
          backend: String(record.backend || ''),
          mode: String(record.mode || 'choice'),
          runtimeSession: String(record.runtimeSession || ''),
          paneFingerprint: String(record.paneFingerprint || ''),
          paneGeneration: String(record.paneGeneration || ''),
          startedAt: Number(record.startedAt) || Date.now(),
          missingSnapshotCount: Math.max(0, Number(record.missingSnapshotCount) || 0),
          retryCount: Math.max(0, Number(record.retryCount) || 0),
          lastAttemptAt: Number(record.lastAttemptAt) || 0,
          cancelAttemptedAt: Number(record.cancelAttemptedAt) || 0,
          cancelAcknowledgedAt: Number(record.cancelAcknowledgedAt) || 0,
        })))
      );
    } catch (_) {}
  }

  function persistRewindRemoteComposers() {
    persistRewindState();
  }

  function rewindRemoteComposerRecord(paneId) {
    ensureRewindStateLoaded();
    return rewindRemoteComposerByPane.get(String(paneId || '')) || null;
  }

  function rewindMenuActiveRecord(paneId) {
    ensureRewindStateLoaded();
    return rewindMenuActiveByPane.get(String(paneId || '')) || null;
  }

  function markRewindMenuActive(paneId, backend) {
    const id = String(paneId || '');
    if (!id) return null;
    const livePane = (
      claudeTarget && String(claudeTarget.id || '') === id
        ? claudeTarget
        : herdrPanes.find(pane => String(pane.id || '') === id)
    ) || null;
    const selected = rewindChoiceCandidates[rewindSelectedIndex] || null;
    const existing = rewindMenuActiveRecord(id);
    const record = existing || {
      paneId: id,
      startedAt: Date.now(),
      inactiveObservations: 0,
      missingSnapshotCount: 0,
      nativeAnchorKnown: false,
      nativeAnchorFromEnd: null,
    };
    record.backend = String(backend || (livePane && paneBackend(livePane)) || '');
    record.runtimeSession = String(paneSession(livePane) || '');
    record.paneFingerprint = rewindPaneFingerprint(livePane);
    record.paneGeneration = rewindPaneGeneration(livePane);
    if (rewindSelectionResolved && selected) {
      record.selectedKey = String(selected.key || '');
      record.selectedIndex = rewindSelectedIndex;
      record.selectedFromEnd = rewindChoiceCandidates.length - 1 - rewindSelectedIndex;
    }
    record.inactiveObservations = 0;
    rewindMenuActiveByPane.set(id, record);
    persistRewindState();
    return record;
  }

  function clearRewindMenuActiveRecord(records, paneId) {
    return !!(
      records
      && typeof records.delete === 'function'
      && records.delete(String(paneId || ''))
    );
  }

  function clearRewindMenuActive(paneId) {
    const id = String(paneId || '');
    if (!id) return;
    ensureRewindStateLoaded();
    if (!clearRewindMenuActiveRecord(rewindMenuActiveByPane, id)) return;
    persistRewindState();
    if (claudeTarget && String(claudeTarget.id || '') === id) syncRewindComposerUi();
  }

  function abortRewindHistoryLoad() {
    if (rewindHistoryAbortController) {
      try { rewindHistoryAbortController.abort(); } catch (_) {}
      rewindHistoryAbortController = null;
    }
  }

  function abortRewindTranscriptFetch() {
    if (rewindTranscriptAbortController) {
      try { rewindTranscriptAbortController.abort(); } catch (_) {}
      rewindTranscriptAbortController = null;
    }
  }

  function clearRewindPreparation(clearEpoch) {
    rewindPreparedForExecution = false;
    rewindPreparedRevision = null;
    rewindPreparedScreenToken = '';
    rewindPreparedStyleScreenToken = '';
    if (clearEpoch !== false) {
      abortRewindTranscriptFetch();
      rewindTranscriptEpoch = null;
      rewindTranscriptDirty = false;
    }
  }

  function invalidateRewindPreparation(message) {
    const wasPrepared = rewindPreparedForExecution;
    rewindPreparedForExecution = false;
    rewindTranscriptDirty = true;
    resetEscConfirm();
    if (escNavOpen && escSurfaceMode === 'rewind') {
      setCliKeysBusy(false);
      if (message) setEscPreview(message, '确认已禁用');
    }
    return wasPrepared;
  }

  function rewindHasMoreBefore() {
    return rewindTranscriptEpoch
      ? !!rewindTranscriptEpoch.hasMoreBefore
      : !!transcriptHasMoreBefore;
  }

  async function fetchFreshRewindTranscript(paneId, timeoutMs) {
    const id = String(paneId || '');
    if (!id) return null;
    abortRewindTranscriptFetch();
    const controller = new AbortController();
    rewindTranscriptAbortController = controller;
    try {
      const data = await rtFetchWithTimeout(
        '/panes/' + encodeURIComponent(id)
          + '/transcript?limit=300&rewind=true&rewind_epoch=' + Date.now(),
        null,
        timeoutMs || 8000,
        controller.signal,
      );
      return {
        data: data,
        snapshot: rewindTranscriptSnapshot(data),
      };
    } finally {
      if (rewindTranscriptAbortController === controller) {
        rewindTranscriptAbortController = null;
      }
    }
  }

  function hasPendingRewindForPane(paneId) {
    ensureRewindStateLoaded();
    return rewindBranchPendingByPane.has(String(paneId || ''));
  }

  function hasBlockingRewindWrite(paneId) {
    const id = String(paneId || '');
    ensureRewindStateLoaded();
    return hasPendingRewindForPane(id)
      || !!rewindRemoteComposerRecord(id)
      || rewindMenuActiveByPane.has(id)
      || choiceDismissPendingByPane.has(id)
      || escOpenPendingByPane.has(id)
      || !!(
        id
        && escNavOpen
        && escRemoteMenuOpen
        && claudeTarget
        && String(claudeTarget.id || '') === id
      );
  }

  function blockWriteDuringRewind(paneId) {
    const id = String(paneId || '');
    ensureRewindStateLoaded();
    if (choiceDismissPendingByPane.has(id)) {
      toast('正在确认终端选择界面已经关闭，请稍候', true);
      return true;
    }
    if (rewindMenuActiveByPane.has(id)) {
      toast('终端回退界面仍在等待选择，请先完成或取消回退', true);
      return true;
    }
    if (escOpenPendingByPane.has(id)) {
      toast('正在打开终端选择界面，请稍候', true);
      return true;
    }
    if (
      escNavOpen
      && escRemoteMenuOpen
      && claudeTarget
      && String(claudeTarget.id || '') === id
    ) {
      toast('终端正在等待选择，请先完成或取消当前选项', true);
      return true;
    }
    if (hasPendingRewindForPane(id)) {
      toast('回退结果正在核验，确认完成前不能发送或启动队列', true);
      return true;
    }
    const remote = rewindRemoteComposerRecord(id);
    if (remote && (remote.submissionPending || remote.submissionUncertain)) {
      toast('所选提问的提交状态正在核验，请勿重复发送', true);
      return true;
    }
    if (remote) {
      toast('请先原样提交当前回退提问，再执行其他操作', true);
      return true;
    }
    return false;
  }

  function rewindFingerprintsConflict(expected, current) {
    return !!(String(expected || '') && String(current || '')
      && String(expected) !== String(current));
  }

  function rewindRemoteSubmissionConfirmed(record, messages, responseUserCursor) {
    if (!record || !record.submitUserCursorArmed) return false;
    const users = (Array.isArray(messages) ? messages : []).filter(isUserMessage);
    if (!users.length) return false;
    const latest = users[users.length - 1];
    if (
      promptMatchFingerprint(messageText(latest))
      !== promptMatchFingerprint(record.text)
    ) return false;
    const receipt = String(responseUserCursor || '');
    return !!receipt && receipt !== String(record.submitUserCursor || '');
  }

  function rewindScreenProvesComposer(screenText, promptText) {
    const prompt = promptMatchFingerprint(promptText);
    if (!prompt) return false;
    const lines = String(screenText || '')
      .split(/\r?\n/)
      .slice(-24)
      .map(cleanTerminalChoiceLine)
      .map(line => line.replace(/^[│┃]\s?|\s?[│┃]$/g, '').trimEnd());
    const compactPrompt = prompt.replace(/\s+/g, '');
    for (let start = lines.length - 1; start >= 0; start -= 1) {
      const marker = lines[start].match(/^[›❯»>]\s*(.*)$/);
      if (!marker) continue;
      const composerLines = [marker[1]];
      for (let index = start + 1; index < lines.length; index += 1) {
        const line = lines[index];
        if (
          /^[›❯»>]\s*/.test(line)
          || /^(?:gpt-|model:|directory:|permissions:|ctx\b|usage\b|working\b|idle\b)/i.test(line)
          || /^(?:shift\+tab|ctrl\+|enter\b|esc\b)/i.test(line)
        ) break;
        if (line) composerLines.push(line.trim());
      }
      const candidate = promptMatchFingerprint(composerLines.join(' ')).replace(/\s+/g, '');
      if (candidate && candidate === compactPrompt) return true;
    }
    return false;
  }

  function codexRewindBranchComposerReady(screenText, promptText) {
    const lines = String(screenText || '')
      .split(/\r?\n/)
      .slice(-48)
      .map(cleanTerminalChoiceLine);
    let composerIndex = -1;
    for (let index = lines.length - 1; index >= 0; index -= 1) {
      if (/^[›❯»>]\s*/.test(lines[index])) {
        composerIndex = index;
        break;
      }
    }
    if (composerIndex < 0) return false;
    const markerWindow = lines
      .slice(Math.max(0, composerIndex - 12), composerIndex)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!/You(?:['’ʼ]re|\s+are)\s+continuing\s+from\s+this\s+point\s+in\s+a\s+new\s+conversation/i.test(markerWindow)) {
      return false;
    }
    return rewindScreenProvesComposer(screenText, promptText);
  }

  function rewindPendingReconcileDecision(record, observation) {
    const live = observation || {};
    if (!record) return 'clear-pane';
    if (live.paneExists === false) return 'wait-pane';
    if (rewindPaneGenerationConflict(record.paneGeneration, live.paneGeneration)) {
      return 'clear-pane';
    }
    const responseSession = String(live.responseSession || '');
    if (!transcriptSessionChanged(record.previousSession, responseSession)) {
      // Codex 0.156 rotates the rollout while retaining the native thread id.
      // The backend verifies byte/ordinal inheritance; also require the exact
      // selected canonical prefix before releasing an old or persisted lock.
      if (record.backend === 'codex' && responseSession
        && live.historyBaseThread === record.previousSession
        && !live.historyIncomplete && live.historyRevision
        && live.historyRevision !== record.previousHistoryRevision
        && record.historySource === 'canonical-rewind-points-v1'
        && rewindBranchCanonicalHistoryMatches(record.previousUserKeys,
          record.candidate && record.candidate.historyIndex, live.rewindPoints,
          {firstPromptReset: !!record.candidate?.firstPromptReset, historyTruncated: !!record.candidate?.historyTruncated})) {
        return 'complete-same-thread';
      }
      return 'wait';
    }
    const firstPromptReset = !!(
      record.candidate
      && (
        record.candidate.firstPromptReset === true
        || (
          record.candidate.firstPromptReset == null
          && Number(record.candidate.historyIndex) === 0
        )
      )
    );
    if (String(record.backend || '').toLowerCase() === 'codex') {
      if (!live.sessionMetaAvailable) return 'wait-lineage';
      const forkedFrom = String(live.forkedFromSession || '');
      if (
        firstPromptReset
          ? !!forkedFrom
          : forkedFrom !== String(record.previousSession || '')
      ) {
        return 'clear-external-session';
      }
      if (String(record.historySource || '') === 'canonical-rewind-points-v1') {
        if (!Array.isArray(live.rewindPoints)) return 'wait-canonical';
        if (
          record.candidate
          && record.candidate.historyTruncated === true
          && Number(record.candidate.historyIndex) === 0
          && !firstPromptReset
        ) return 'wait-canonical-prefix';
        if (rewindBranchCanonicalHistoryMatches(
          record.previousUserKeys,
          record.candidate && record.candidate.historyIndex,
          live.rewindPoints,
          {
            firstPromptReset: firstPromptReset,
            historyTruncated: !!(
              record.candidate && record.candidate.historyTruncated === true
            ),
          },
        )) return 'complete';
        if (!live.rewindPoints.length) return 'wait-mismatch';
        const stableCanonicalMismatch = String(record.observedSession || '') === responseSession
          && Number(record.incompatibleCount || 0) >= 2
          && Number(live.now || Date.now()) - Number(record.incompatibleStartedAt || 0) >= 1200;
        return stableCanonicalMismatch
          ? 'clear-external-session'
          : 'observe-external-session';
      }
    }
    if (rewindBranchHistoryMatches(
      record.previousUserKeys,
      record.candidate && record.candidate.historyIndex,
      live.messages,
    )) return 'complete';
    if (!(Array.isArray(live.messages) && live.messages.length)) return 'wait-mismatch';
    const stableMismatch = String(record.observedSession || '') === responseSession
      && Number(record.incompatibleCount || 0) >= 2
      && Number(live.now || Date.now()) - Number(record.incompatibleStartedAt || 0) >= 1200;
    return stableMismatch ? 'clear-external-session' : 'observe-external-session';
  }

  function rewindRemoteReconcileDecision(record, observation) {
    const live = observation || {};
    if (!record || live.paneExists === false) return 'clear-pane';
    if (rewindPaneGenerationConflict(record.paneGeneration, live.paneGeneration)) {
      return 'clear-pane';
    }
    const responseSession = String(live.responseSession || '');
    if (record.preRolloutBranch) {
      const parentSession = String(record.parentSession || '');
      const branchVisible = transcriptSessionChanged(parentSession, responseSession);
      if (!branchVisible) {
        if (record.submissionPending || record.submissionUncertain) {
          return 'wait-submission';
        }
        if (
          live.screenText != null
          && codexRewindBranchComposerReady(live.screenText, record.text)
          && Number.isInteger(Number(live.revision))
          && Number(live.revision) >= 0
        ) return 'refresh-revision';
        return 'wait';
      }
      if (!live.sessionMetaAvailable) return 'wait-lineage';
      const forkedFrom = String(live.forkedFromSession || '');
      if (
        record.firstPromptReset
          ? !!forkedFrom
          : forkedFrom !== parentSession
      ) {
        return 'lineage-mismatch';
      }
      if (rewindRemoteSubmissionConfirmed(
        record,
        live.messages,
        live.responseUserCursor,
      )) return 'submitted';
      return 'wait-submission';
    }
    if (
      record.branchSession
      && responseSession
      && transcriptSessionChanged(record.branchSession, responseSession)
    ) return 'clear-session';
    if (
      String(record.backend || '').toLowerCase() === 'codex'
      && !record.failedBranchRecovery
      && record.parentSession
      && responseSession
    ) {
      if (!live.sessionMetaAvailable) return 'wait-lineage';
      const forkedFrom = String(live.forkedFromSession || '');
      if (
        record.firstPromptReset
          ? !!forkedFrom
          : forkedFrom !== String(record.parentSession || '')
      ) {
        return 'clear-session';
      }
    }
    if (rewindRemoteSubmissionConfirmed(
      record,
      live.messages,
      live.responseUserCursor,
    )) return 'submitted';
    if (
      live.screenText != null
      && (
        !record.firstPromptReset
        || transcriptUserKeys(live.messages).length === 0
      )
      && rewindScreenProvesComposer(live.screenText, record.text)
      && Number.isInteger(Number(live.revision))
      && Number(live.revision) >= 0
    ) return 'refresh-revision';
    return 'wait';
  }

  function clearPendingRewind(paneId) {
    const id = String(paneId || '');
    if (!id) return;
    ensureRewindStateLoaded();
    rewindBranchPendingByPane.delete(id);
    persistRewindState();
    if (claudeTarget && String(claudeTarget.id || '') === id) syncRewindComposerUi();
  }

  function rewindInventorySessionHealthy(runtimeSession, inventory) {
    const name = String(runtimeSession || '');
    if (!name) return false;
    const session = (Array.isArray(inventory) ? inventory : []).find(item =>
      String((item && item.name) || '') === name
    );
    return !!(
      session
      && session.available !== false
      && !session.error
      && Array.isArray(session.panes)
    );
  }

  function rewindPaneGenerationConflict(expected, current) {
    return !!(
      String(expected || '')
      && String(current || '')
      && String(expected) !== String(current)
    );
  }

  function escSurfaceDismissOwnsCurrent(
    dismissPaneId,
    dismissGeneration,
    currentPaneId,
    surfaceOwnerPaneId,
    surfaceGeneration,
  ) {
    const paneId = String(dismissPaneId || '');
    return !!(
      paneId
      && paneId === String(currentPaneId || '')
      && paneId === String(surfaceOwnerPaneId || '')
      && Number(dismissGeneration) === Number(surfaceGeneration)
    );
  }

  function rewindChoiceSurfaceActive(text, backend, mode) {
    return String(mode || 'rewind') === 'rewind'
      && String(backend || '').toLowerCase() === 'codex'
      ? codexBacktrackScreenState(text).state === 'selecting'
      : cliChoiceState(text, backend).active;
  }

  async function reconcileActiveRewindMarkerForPane(paneId, expectedRecord) {
    const id = String(paneId || '');
    const record = expectedRecord || rewindMenuActiveRecord(id);
    if (!id || !record || rewindMenuActiveByPane.get(id) !== record) return false;
    const existing = rewindMenuReconcileInFlightByPane.get(id);
    if (existing) return existing;
    const request = (async () => {
      let inactiveObservations = 0;
      let inactiveRevision = null;
      try {
        const paintGuardRemaining = Math.max(
          0,
          Number(record.startedAt || 0) + REWIND_MENU_PAINT_GUARD_MS - Date.now(),
        );
        if (paintGuardRemaining > 0) {
          await new Promise(resolve => setTimeout(resolve, paintGuardRemaining));
        }
        for (let attempt = 0; attempt < 2; attempt += 1) {
          const pane = await rtFetchWithTimeout(
            '/panes/' + encodeURIComponent(id) + '?source=visible&lines=80',
            null,
            5000,
          );
          if (rewindMenuActiveByPane.get(id) !== record) return false;
          const text = (pane && pane.content && pane.content.text) || (pane && pane.text) || '';
          const revision = Number(
            (pane && pane.content && pane.content.revision) != null
              ? pane.content.revision
              : (pane && pane.revision)
          );
          if (rewindChoiceSurfaceActive(text, record.backend, 'rewind')) {
            record.inactiveObservations = 0;
            const livePane = herdrPanes.find(item => String(item.id || '') === id) || null;
            if (livePane) {
              record.paneFingerprint = rewindPaneFingerprint(livePane);
              record.paneGeneration = rewindPaneGeneration(livePane);
            }
            persistRewindState();
            return false;
          }
          if (
            !Number.isInteger(revision)
            || revision < 0
            || (inactiveRevision != null && revision < inactiveRevision)
          ) {
            inactiveObservations = 0;
            inactiveRevision = null;
            continue;
          }
          inactiveRevision = revision;
          inactiveObservations += 1;
          record.inactiveObservations = inactiveObservations;
          persistRewindState();
          if (inactiveObservations < 2) {
            await new Promise(resolve => setTimeout(resolve, 180));
          }
        }
        if (
          rewindMenuActiveByPane.get(id) === record
          && inactiveObservations >= 2
        ) {
          clearRewindMenuActive(id);
          return true;
        }
      } catch (_) {
        // Fingerprint drift is not proof that the pane's choice surface is
        // gone. Preserve the write lock until a later fresh read succeeds.
      }
      return false;
    })();
    rewindMenuReconcileInFlightByPane.set(id, request);
    try {
      return await request;
    } finally {
      if (rewindMenuReconcileInFlightByPane.get(id) === request) {
        rewindMenuReconcileInFlightByPane.delete(id);
      }
    }
  }

  function reconcileRewindStateWithSnapshot(panes, inventory) {
    ensureRewindStateLoaded();
    const byId = new Map((Array.isArray(panes) ? panes : []).map(pane => [
      String((pane && pane.id) || ''),
      pane,
    ]));
    let changed = false;
    const activeFingerprintConflicts = [];
    const dismissFingerprintConflicts = [];
    rewindBranchPendingByPane.forEach((record, paneId) => {
      const pane = byId.get(String(paneId));
      if (pane && rewindPaneGenerationConflict(
        record.paneGeneration,
        rewindPaneGeneration(pane)
      )) {
        rewindBranchPendingByPane.delete(paneId);
        changed = true;
      } else if (pane) {
        // Mutable backend/cwd metadata may settle after the Enter result became
        // uncertain. Session lineage and transcript/screen evidence below own
        // reconciliation; a fingerprint change alone never unlocks writes.
        if (record.missingSnapshotCount) {
          record.missingSnapshotCount = 0;
          changed = true;
        }
      } else if (rewindInventorySessionHealthy(record.runtimeSession, inventory)) {
        record.missingSnapshotCount = Number(record.missingSnapshotCount || 0) + 1;
        if (record.missingSnapshotCount >= 3) rewindBranchPendingByPane.delete(paneId);
        changed = true;
      }
    });
    rewindRemoteComposerByPane.forEach((record, paneId) => {
      const pane = byId.get(String(paneId));
      if (pane && rewindPaneGenerationConflict(
        record.paneGeneration,
        rewindPaneGeneration(pane)
      )) {
        cancelRewindRemoteSubmissionVerification(paneId);
        rewindRemoteComposerByPane.delete(paneId);
        changed = true;
      } else if (pane) {
        const recoveredMissingPane = !!record.missingSnapshotCount;
        if (recoveredMissingPane) {
          record.missingSnapshotCount = 0;
          record.verificationPaused = false;
          changed = true;
        }
        if (
          record.preRolloutBranch
          && (record.submissionPending || record.submissionUncertain)
          && !record.verificationPaused
        ) {
          scheduleRewindRemoteSubmissionVerification(paneId, record);
        }
      } else if (rewindInventorySessionHealthy(record.runtimeSession, inventory)) {
        record.missingSnapshotCount = Number(record.missingSnapshotCount || 0) + 1;
        if (record.missingSnapshotCount >= 3) {
          if (record.submissionPending || record.submissionUncertain) {
            cancelRewindRemoteSubmissionVerification(paneId);
            record.recoveryRequired = true;
            record.verificationPaused = true;
          } else {
            cancelRewindRemoteSubmissionVerification(paneId);
            rewindRemoteComposerByPane.delete(paneId);
          }
        }
        changed = true;
      }
    });
    rewindMenuActiveByPane.forEach((record, paneId) => {
      const pane = byId.get(String(paneId));
      if (pane) {
        const currentGeneration = rewindPaneGeneration(pane);
        if (rewindPaneGenerationConflict(
          record.paneGeneration,
          currentGeneration
        )) {
          rewindMenuActiveByPane.delete(paneId);
          changed = true;
          return;
        }
        if (rewindFingerprintsConflict(
          record.paneFingerprint,
          rewindPaneFingerprint(pane)
        )) {
          // Backend/cwd metadata may settle after creation. Keep the lock and
          // require two fresh inactive reads before clearing it.
          record.inactiveObservations = 0;
          activeFingerprintConflicts.push([paneId, record]);
          changed = true;
        }
        if (record.missingSnapshotCount) {
          record.missingSnapshotCount = 0;
          changed = true;
        }
        return;
      }
      if (!rewindInventorySessionHealthy(record.runtimeSession, inventory)) return;
      record.missingSnapshotCount = Number(record.missingSnapshotCount || 0) + 1;
      if (record.missingSnapshotCount >= 3) rewindMenuActiveByPane.delete(paneId);
      changed = true;
    });
    choiceDismissPendingByPane.forEach((record, paneId) => {
      const pane = byId.get(String(paneId));
      if (pane) {
        const currentGeneration = rewindPaneGeneration(pane);
        if (rewindPaneGenerationConflict(
          record.paneGeneration,
          currentGeneration
        )) {
          choiceDismissPendingByPane.delete(paneId);
          changed = true;
          return;
        }
        if (rewindFingerprintsConflict(
          record.paneFingerprint,
          rewindPaneFingerprint(pane)
        )) {
          record.lastAttemptAt = 0;
          dismissFingerprintConflicts.push(paneId);
          changed = true;
        }
        if (record.missingSnapshotCount) {
          record.missingSnapshotCount = 0;
          changed = true;
        }
        return;
      }
      // A pending dismissal has no stored pane fingerprint. Only remove it
      // after several healthy inventory observations prove the pane is gone.
      if (!rewindInventorySessionHealthy(record.runtimeSession, inventory)) return;
      record.missingSnapshotCount = Number(record.missingSnapshotCount || 0) + 1;
      if (record.missingSnapshotCount >= 3) choiceDismissPendingByPane.delete(paneId);
      changed = true;
    });
    if (changed) persistRewindState();
    activeFingerprintConflicts.forEach(([paneId, record]) => {
      reconcileActiveRewindMarkerForPane(paneId, record).catch(() => {});
    });
    dismissFingerprintConflicts.forEach(paneId => {
      reconcileChoiceDismissPendingForPane(paneId).catch(() => {});
    });
  }

  async function reconcileRewindRemoteComposer(paneId, responseSession, messages, opts) {
    const id = String(paneId || '');
    const record = rewindRemoteComposerRecord(id);
    if (!id || !record || record.reconcileInFlight) return false;
    const targetPane = herdrPanes.find(pane => String(pane.id || '') === id) || null;
    const targetFingerprint = rewindPaneFingerprint(targetPane);
    const targetGeneration = rewindPaneGeneration(targetPane);
    const metadataDrift = rewindFingerprintsConflict(
      record.paneFingerprint,
      targetFingerprint,
    );
    const sessionMeta = opts && opts.sessionMeta && typeof opts.sessionMeta === 'object'
      ? opts.sessionMeta
      : null;
    let decision = rewindRemoteReconcileDecision(record, {
      paneExists: !!targetPane,
      paneFingerprint: targetFingerprint,
      paneGeneration: targetGeneration,
      responseSession: responseSession,
      sessionMetaAvailable: !!(sessionMeta && String(sessionMeta.id || '')),
      forkedFromSession: String((sessionMeta && sessionMeta.forked_from_id) || ''),
      messages: messages,
      responseCursor: String((opts && opts.responseCursor) || ''),
      responseUserCursor: String((opts && opts.responseUserCursor) || ''),
    });
    if (decision === 'submitted') {
      return completeRewindRemoteSubmission(id, record, messages);
    }
    if (decision === 'clear-pane' || decision === 'clear-session') {
      clearRewindRemoteComposer(id);
      return true;
    }
    if (record.preRolloutBranch && decision === 'lineage-mismatch') {
      record.recoveryRequired = true;
      persistRewindState();
      if (claudeTarget && String(claudeTarget.id || '') === id) {
        syncRewindComposerUi();
        showBanner(
          '检测到的新会话不是本次回退创建的分支。网页已保留原对话并锁定发送，请在原始终端核对。',
          true
        );
      }
      return false;
    }
    if (
      record.preRolloutBranch
      && (decision === 'wait-lineage' || decision === 'wait-submission')
    ) return false;
    const force = !!(opts && opts.force);
    if (!force && Date.now() - Number(record.reconciledAt || 0) < 800) return false;
    record.reconcileInFlight = true;
    record.reconciledAt = Date.now();
    try {
      const pane = await rtFetch(
        '/panes/' + encodeURIComponent(id) + '?source=visible&lines=80'
      );
      if (rewindRemoteComposerRecord(id) !== record) return false;
      const screenText = (pane && pane.content && pane.content.text) || (pane && pane.text) || '';
      const revision = Number(
        (pane && pane.content && pane.content.revision) != null
          ? pane.content.revision
          : (pane && pane.revision)
      );
      const verifiedFingerprint = targetFingerprint || rewindPaneFingerprint(pane);
      const verifiedGeneration = targetGeneration || rewindPaneGeneration(pane);
      decision = rewindRemoteReconcileDecision(record, {
        paneExists: true,
        paneFingerprint: verifiedFingerprint,
        paneGeneration: verifiedGeneration,
        responseSession: responseSession,
        sessionMetaAvailable: !!(sessionMeta && String(sessionMeta.id || '')),
        forkedFromSession: String((sessionMeta && sessionMeta.forked_from_id) || ''),
        messages: messages,
        responseCursor: String((opts && opts.responseCursor) || ''),
        responseUserCursor: String((opts && opts.responseUserCursor) || ''),
        screenText: screenText,
        revision: revision,
      });
      if (decision === 'clear-pane' || decision === 'clear-session') {
        clearRewindRemoteComposer(id);
        return true;
      }
      if (record.preRolloutBranch && decision === 'lineage-mismatch') {
        record.recoveryRequired = true;
        persistRewindState();
        if (claudeTarget && String(claudeTarget.id || '') === id) {
          syncRewindComposerUi();
          showBanner(
            '检测到的新会话不是本次回退创建的分支。网页已保留原对话并锁定发送，请在原始终端核对。',
            true
          );
        }
        return false;
      }
      if (
        record.preRolloutBranch
        && (decision === 'wait-lineage' || decision === 'wait-submission')
      ) return false;
      if (decision === 'refresh-revision') {
        const screenToken = runtimePaneScreenToken(pane);
        if (!screenToken) {
          record.recoveryRequired = true;
          persistRewindState();
          return false;
        }
        if (metadataDrift) {
          record.metadataProofCount = Number(record.metadataProofCount || 0) + 1;
          if (record.metadataProofCount < 2) {
            record.recoveryRequired = true;
            persistRewindState();
            setTimeout(() => {
              reconcileRewindRemoteComposer(id, responseSession, messages, {
                ...(opts || {}),
                force: true,
              }).catch(() => {});
            }, 220);
            return false;
          }
          record.paneFingerprint = verifiedFingerprint;
          record.paneGeneration = verifiedGeneration;
        }
        record.metadataProofCount = 0;
        record.expectedRevision = revision;
        record.expectedScreenToken = screenToken;
        record.submissionPending = false;
        record.submissionUncertain = false;
        record.recoveryRequired = false;
        persistRewindState();
        if (claudeTarget && String(claudeTarget.id || '') === id) syncRewindComposerUi();
        return true;
      }
      record.metadataProofCount = 0;
      record.recoveryRequired = true;
      persistRewindState();
      if (claudeTarget && String(claudeTarget.id || '') === id) {
        syncRewindComposerUi();
        showBanner(
          '无法证明 Codex 远端输入框仍是回退提问。已保持锁定，请在原始终端核对或切换会话后再继续。',
          true
        );
      }
    } catch (_) {
      record.metadataProofCount = 0;
      record.recoveryRequired = true;
      persistRewindState();
      if (claudeTarget && String(claudeTarget.id || '') === id) syncRewindComposerUi();
    } finally {
      if (rewindRemoteComposerRecord(id) === record) record.reconcileInFlight = false;
    }
    return false;
  }

  function cancelRewindRemoteSubmissionVerification(paneId) {
    const id = String(paneId || '');
    const verification = rewindRemoteVerificationByPane.get(id);
    if (verification && verification.timer) clearTimeout(verification.timer);
    rewindRemoteVerificationByPane.delete(id);
  }

  function reconcileOptimisticJournalFromTranscript(paneId, messages) {
    const id = String(paneId || '');
    if (!id) return;
    const reconciled = reconcileOptimisticUserMessages(
      Array.isArray(messages) ? messages : [],
      optimisticMessagesForPane(id),
      {
        sessionId: id === String(transcriptPaneId || '') ? transcriptSessionId : '',
        userTurnCursor: id === String(transcriptPaneId || '') ? transcriptUserCursor : '',
      },
    );
    if (reconciled.pending.length) {
      optimisticUserMessagesByPane.set(id, reconciled.pending);
    } else {
      optimisticUserMessagesByPane.delete(id);
      cancelOptimisticTranscriptRefresh(id);
    }
    persistOptimisticSendJournal();
  }

  function completeRewindRemoteSubmission(paneId, record, messages) {
    const id = String(paneId || '');
    if (!id || !record || rewindRemoteComposerRecord(id) !== record) return false;
    reconcileOptimisticJournalFromTranscript(id, messages);
    clearRewindRemoteComposer(id);
    clearComposerDraft(id, null, { revokeAttachments: false });
    flushPaneDrafts();
    if (claudeTarget && String(claudeTarget.id || '') === id) {
      showBanner('回退提问已确认提交。', false);
      // The verifier owns an independent transcript request. Once it clears the
      // pre-rollout projection lock, explicitly refresh both views; otherwise
      // optimistic reconciliation cancels its polling timer and the DOM can
      // remain on the projected parent branch until a manual page refresh.
      loadTranscriptQuiet({
        force: true,
        forceBottom: true,
        revalidate: true,
      }).catch(() => {});
      loadSnapshot({ revalidate: true }).catch(() => {});
      schedulePostRewindSettleRefresh(id);
    }
    return true;
  }

  function scheduleRewindRemoteSubmissionVerification(paneId, record) {
    const id = String(paneId || '');
    if (
      !id
      || !record
      || rewindRemoteComposerByPane.get(id) !== record
      || !record.preRolloutBranch
      || record.verificationPaused
      || (!record.submissionPending && !record.submissionUncertain)
    ) {
      cancelRewindRemoteSubmissionVerification(id);
      return;
    }
    const existing = rewindRemoteVerificationByPane.get(id);
    if (existing && existing.record === record) return;
    cancelRewindRemoteSubmissionVerification(id);
    const delays = [120, 350, 800, 1500, 3000, 5000, 8000, 15000];
    const verification = {
      record: record,
      attempt: 0,
      timer: 0,
      inFlight: false,
      startedAt: Date.now(),
    };
    rewindRemoteVerificationByPane.set(id, verification);

    const scheduleNext = () => {
      if (
        rewindRemoteVerificationByPane.get(id) !== verification
        || rewindRemoteComposerByPane.get(id) !== record
        || record.verificationPaused
        || (!record.submissionPending && !record.submissionUncertain)
      ) {
        cancelRewindRemoteSubmissionVerification(id);
        return;
      }
      if (Date.now() - verification.startedAt >= REWIND_REMOTE_VERIFY_ACTIVE_MS) {
        record.verificationPaused = true;
        record.recoveryRequired = true;
        persistRewindRemoteComposers();
        cancelRewindRemoteSubmissionVerification(id);
        if (claudeTarget && String(claudeTarget.id || '') === id) {
          syncRewindComposerUi();
          showBanner(
            '回退提交核验已暂停，输入仍保持锁定。请刷新或重新进入该 Agent 后继续核验。',
            true
          );
        }
        return;
      }
      const delay = delays[Math.min(verification.attempt, delays.length - 1)];
      verification.attempt += 1;
      verification.timer = setTimeout(async () => {
        verification.timer = 0;
        if (
          rewindRemoteVerificationByPane.get(id) !== verification
          || rewindRemoteComposerByPane.get(id) !== record
        ) return;
        verification.inFlight = true;
        let keepPolling = true;
        try {
          const data = await rtFetchWithTimeout(
            '/panes/' + encodeURIComponent(id)
              + '/transcript?limit=' + TRANSCRIPT_PAGE,
            null,
            8000,
          );
          if (
            rewindRemoteVerificationByPane.get(id) !== verification
            || rewindRemoteComposerByPane.get(id) !== record
          ) return;
          const newest = data && (data.messages || data.items || data);
          const messages = Array.isArray(newest) ? newest : [];
          const responseSession = String(
            (data && (data.session || (data.hud && data.hud.session_id))) || ''
          );
          const responseUserCursor = String((data && data.user_turn_cursor) || '');
          const sessionMeta = data && data.session_meta
            && typeof data.session_meta === 'object'
            ? data.session_meta
            : null;
          const livePane = herdrPanes.find(
            pane => String((pane && pane.id) || '') === id
          ) || null;
          if (!livePane) return;
          const liveFingerprint = rewindPaneFingerprint(livePane);
          const liveGeneration = rewindPaneGeneration(livePane);
          if (
            rewindFingerprintsConflict(record.paneFingerprint, liveFingerprint)
            || rewindPaneGenerationConflict(record.paneGeneration, liveGeneration)
          ) return;
          const decision = rewindRemoteReconcileDecision(record, {
            paneExists: true,
            paneFingerprint: liveFingerprint,
            paneGeneration: liveGeneration,
            responseSession: responseSession,
            sessionMetaAvailable: !!(sessionMeta && String(sessionMeta.id || '')),
            forkedFromSession: String((sessionMeta && sessionMeta.forked_from_id) || ''),
            messages: messages,
            responseUserCursor: responseUserCursor,
          });
          if (decision === 'submitted') {
            keepPolling = false;
            completeRewindRemoteSubmission(id, record, messages);
          } else if (decision === 'lineage-mismatch') {
            keepPolling = false;
            cancelRewindRemoteSubmissionVerification(id);
            record.recoveryRequired = true;
            persistRewindRemoteComposers();
            if (claudeTarget && String(claudeTarget.id || '') === id) {
              syncRewindComposerUi();
              showBanner(
                '检测到的新会话不是本次回退创建的分支。网页已保留原对话并锁定发送，请在原始终端核对。',
                true
              );
            }
          } else if (decision === 'clear-pane' || decision === 'clear-session') {
            keepPolling = false;
            clearRewindRemoteComposer(id);
          }
        } catch (_) {
          // A read-only verification can safely retry in the background. Never
          // replay Enter or unlock the composer without transcript evidence.
        } finally {
          verification.inFlight = false;
          if (
            keepPolling
            && rewindRemoteVerificationByPane.get(id) === verification
            && rewindRemoteComposerByPane.get(id) === record
          ) scheduleNext();
        }
      }, delay);
    };
    scheduleNext();
  }

  function observeNativeComposer(paneId, pane) {
    if (isCorePane(pane)) return;
    const content = pane && pane.content;
    if (!content || !content.composer || !['codex', 'grok', 'kimi', 'opencode', 'agy', 'gemini'].includes(String(pane.backend || ''))) return;
    const state = content.composer;
    if (!nativeComposerBlocked(pane)) composerBlockDismissedByPane.delete(paneId);
    if (Array.isArray(content.saved_native_drafts)) savedNativeDraftsByPane.set(paneId, content.saved_native_drafts);
    renderSavedNativeDrafts(paneId);
    if (state.state === 'draft' && ['idle', 'done'].includes(pane.status)) {
      nativeDraftByPane.set(paneId, { text: state.text, revision: content.revision, token: content.screen_token });
    } else if (state.state === 'empty' || pane.status === 'working') nativeDraftByPane.delete(paneId);
    if (String((claudeTarget && claudeTarget.id) || '') === paneId) syncRewindComposerUi();
  }

  async function refreshNativeComposer(paneId) {
    const pane = await rtFetch('/panes/' + encodeURIComponent(paneId) + '?source=visible&lines=80&include_style=true');
    observeNativeComposer(paneId, pane);
    return pane;
  }

  function renderSavedNativeDrafts(paneId) {
    if (String((claudeTarget && claudeTarget.id) || '') !== paneId) return;
    let box = document.getElementById('cl-saved-native-drafts');
    const drafts = savedNativeDraftsByPane.get(paneId) || [];
    if (!drafts.length) { if (box) box.hidden = true; return; }
    if (!box) {
      box = document.createElement('details'); box.id = 'cl-saved-native-drafts';
      box.style.cssText = 'flex:0 0 auto;max-height:25vh;overflow:auto;padding:4px 10px';
      herdrClaudeEls.composer?.before(box);
    }
    const renderKey = paneId + ':' + drafts.map(d => d.id).join(',');
    box.hidden = false;
    if (box.dataset.renderKey === renderKey) return;
    box.dataset.renderKey = renderKey;
    const wasOpen = box.open;
    box.replaceChildren();
    const summary = document.createElement('summary');
    summary.textContent = '已保留终端草稿（' + drafts.length + '）'; box.append(summary);
    for (const draft of drafts) {
      const text = document.createElement('pre'); text.textContent = draft.text;
      text.style.cssText = 'white-space:pre-wrap;overflow-wrap:anywhere';
      const button = document.createElement('button'); button.type = 'button';
      button.textContent = '恢复到网页编辑'; button.style.minHeight = '36px';
      button.addEventListener('click', () => {
        if (String((claudeTarget && claudeTarget.id) || '') !== paneId) return;
        if (herdrClaudeEls.input.readOnly || herdrClaudeEls.input.value.trim()) {
          toast('请先处理网页输入框中的内容，再恢复草稿', true); return;
        }
        herdrClaudeEls.input.value = draft.text;
        herdrClaudeEls.input.dispatchEvent(new Event('input', { bubbles: true }));
        herdrClaudeEls.input.focus();
      });
      box.append(text, button);
    }
    box.open = wasOpen;
  }

  function renderNativeDraft(paneId) {
    let box = document.getElementById('cl-native-draft');
    const draft = nativeDraftByPane.get(paneId);
    if (!draft) { if (box) box.hidden = true; return; }
    if (!box) {
      box = document.createElement('details');
      box.id = 'cl-native-draft';
      box.setAttribute('aria-label', '终端已有草稿');
      const title = document.createElement('summary'); title.textContent = '终端有草稿 · 展开查看';
      const hint = document.createElement('p'); hint.textContent = '发送网页消息时会自动保留这份草稿。';
      const text = document.createElement('pre');
      const actions = document.createElement('div');
      for (const [action, label] of [['submit', '原样提交'], ['edit', '移到网页编辑'], ['clear', '清空终端草稿']]) {
        const button = document.createElement('button'); button.type = 'button'; button.textContent = label;
        button.addEventListener('click', () => actOnNativeDraft(action)); actions.appendChild(button);
      }
      const terminalButton = document.createElement('button'); terminalButton.type = 'button'; terminalButton.textContent = '打开原始终端'; terminalButton.addEventListener('click', openInTerminalTab); actions.appendChild(terminalButton);
      box.append(title, hint, text, actions);
      if (herdrClaudeEls.composer) herdrClaudeEls.composer.before(box);
    }
    box.hidden = false;
    box.querySelector('pre').textContent = draft.text;
  }

  async function actOnNativeDraft(action) {
    const paneId = String((claudeTarget && claudeTarget.id) || '');
    const draft = nativeDraftByPane.get(paneId);
    if (!draft || draft.busy) return;
    if (action === 'edit' && String((herdrClaudeEls.input && herdrClaudeEls.input.value) || '').trim()) { toast('网页已有草稿，请先保存后再移入', true); return; }
    draft.busy = true;
    const box = document.getElementById('cl-native-draft');
    if (box) box.querySelectorAll('button').forEach(button => { button.disabled = true; });
    try {
      const payload = { pane_id: paneId, expected_revision: draft.revision, expected_screen_token: draft.token };
      await rtFetch(action !== 'submit' ? '/composer-clear' : '/keys', {
        method: 'POST', body: JSON.stringify(action !== 'submit'
          ? { ...payload, text: draft.text }
          : { pane_id: paneId, keys: ['Enter'], interaction: true,
              expected_revision: draft.revision,
              expected_screen_token: draft.token,
              submit_prompt: true, prompt_text: draft.text }),
      });
      await new Promise(resolve => setTimeout(resolve, 250));
      const observed = await refreshNativeComposer(paneId);
      if (action === 'edit' && observed.content?.composer?.state === 'empty' && String((claudeTarget && claudeTarget.id) || '') === paneId && !herdrClaudeEls.input.value.trim()) {
        herdrClaudeEls.input.value = draft.text;
        herdrClaudeEls.input.dispatchEvent(new Event('input', { bubbles: true }));
      }
      scheduleCliChoiceProbeSeries(paneId, [400, 1000]);
      await loadTranscriptQuiet({ revalidate: true });
    } catch (error) { toast(error.message || '终端草稿处理失败', true); }
    finally {
      draft.busy = false;
      if (box) box.querySelectorAll('button').forEach(button => { button.disabled = false; });
      if (String((claudeTarget && claudeTarget.id) || '') === paneId) syncRewindComposerUi();
    }
  }

  function syncRewindComposerUi() {
    const paneId = String((claudeTarget && claudeTarget.id) || '');
    renderNativeDraft(paneId);
    renderSavedNativeDrafts(paneId);
    const pending = paneId && hasPendingRewindForPane(paneId);
    const remote = paneId ? rewindRemoteComposerRecord(paneId) : null;
    const dismissPending = paneId && choiceDismissPendingByPane.has(paneId);
    const activeMenu = paneId && rewindMenuActiveByPane.has(paneId);
    const openPending = paneId && escOpenPendingByPane.has(paneId);
    const activeChoice = !!(
      paneId
      && escNavOpen
      && escRemoteMenuOpen
    );
    if (herdrClaudeEls.input) {
      herdrClaudeEls.input.readOnly = (
        !!pending || !!remote || !!dismissPending || !!activeMenu || !!openPending || activeChoice
      );
      herdrClaudeEls.input.dataset.rewindRemote = remote ? '1' : '';
      herdrClaudeEls.input.title = pending
        ? '正在核验回退结果'
        : (remote
          ? '此提问已在 Codex CLI 输入框中，点击发送即可原样继续'
          : (dismissPending
            ? '正在确认终端选择界面已经关闭'
            : (activeMenu
              ? 'Codex 回退界面正在等待选择'
              : (openPending
                ? '正在打开终端选择界面'
                : (activeChoice ? '终端正在等待选择' : '')))));
    }
    if (herdrClaudeEls.composer) {
      herdrClaudeEls.composer.classList.toggle('rewind-pending', !!pending);
      herdrClaudeEls.composer.classList.toggle('rewind-remote-ready', !!remote);
    }
    const writeLocked = (
      !!pending || !!remote || !!dismissPending || !!activeMenu || !!openPending || activeChoice
    );
    if (herdrClaudeEls.queueBtn) setDisabled(herdrClaudeEls.queueBtn, writeLocked || !supportsAutomaticQueue());
    if (herdrClaudeEls.queueCurrent) {
      setDisabled(herdrClaudeEls.queueCurrent, writeLocked || queueBusy || !supportsAutomaticQueue());
    }
    if (herdrClaudeEls.escBtn) setDisabled(herdrClaudeEls.escBtn, writeLocked || isCorePane(claudeTarget));
    if (herdrClaudeEls.send) {
      const locked = !!pending || !!dismissPending || !!activeMenu || !!openPending || activeChoice || !!(remote && (
        remote.submissionPending
        || remote.submissionUncertain
        || remote.recoveryRequired
        || !Number.isInteger(remote.expectedRevision)
        || !remote.expectedScreenToken
      ));
      setDisabled(
        herdrClaudeEls.send,
        locked || sendInFlightByPane.has(paneId)
      );
      if (remote && !locked) {
        herdrClaudeEls.send.title = '原样提交回退到的提问';
        herdrClaudeEls.send.setAttribute('aria-label', '原样提交回退到的提问');
      } else if (!remote) {
        herdrClaudeEls.send.title = '发送';
        herdrClaudeEls.send.setAttribute('aria-label', '发送');
      }
    }
  }

  function beginTranscriptReset(paneId) {
    const id = String(paneId || '');
    if (!id) return;
    const previousSession = (transcriptPaneId === id ? transcriptSessionId : '')
      || String((currentComposerHud && currentComposerHud.session_id) || '');
    transcriptResetPendingByPane.set(id, {
      kind: 'session',
      previousSession: previousSession,
      startedAt: Date.now(),
    });
    persistTranscriptResetPendingState();
    transcriptRequestSeq += 1;
    transcriptPaneId = id;
    transcriptSessionId = '';
    transcriptHistoryRevision = '';
    transcriptHistoryTruncated = false;
    transcriptHistoryWarning = "";
    transcriptWindowDetached = false;
    transcriptCursor = '';
    transcriptUserCursor = '';
    transcriptCache = [];
    transcriptHasMoreBefore = true;
    transcriptBeforeCursor = null;
    transcriptTailReady = false;
    transcriptLoadingOlder = false;
    transcriptAgentState = '';
    transcriptRuntimeStatus = '';
    transcriptRuntimeObservationSeq = 0;
    resetTranscriptDomState();
    resetPrevQuestionNavigation();
    removeTranscriptResetOptimisticMessages(id);
    if (claudeTarget && String(claudeTarget.id || '') === id) {
      renderTranscriptWithOptimisticUserMessages([], { force: true, forceBottom: true }, id);
      updatePrevQuestionBar();
    }
    [180, 650, 1500, 3000].forEach(delay => {
      setTimeout(() => {
        if (!transcriptResetPendingByPane.has(id)) return;
        if (!claudeTarget || String(claudeTarget.id || '') !== id || !claudeUiIsActive()) return;
        loadTranscriptQuiet({ revalidate: true }).catch(() => {});
      }, delay);
    });
  }

  function restoreRewindPromptDraft(paneId, candidate) {
    const id = String(paneId || '');
    const text = String((candidate && candidate.text) || '');
    if (!id || !text || !claudeTarget || String(claudeTarget.id || '') !== id) return false;
    const input = herdrClaudeEls.input;
    if (!input || String(input.value || '').trim() || attachmentItems.length) return false;
    input.value = text;
    try {
      input.setSelectionRange(text.length, text.length);
      input.focus({ preventScroll: true });
    } catch (_) {}
    touchCurrentPaneDraft({ inputOnly: true });
    flushPaneDrafts();
    return true;
  }

  async function captureRewindRemoteComposerRevision(paneId, record) {
    const id = String(paneId || '');
    if (!id || !record || rewindRemoteComposerRecord(id) !== record) return false;
    try {
      const pane = await rtFetch(
        '/panes/' + encodeURIComponent(id) + '?source=visible&lines=80'
      );
      if (rewindRemoteComposerRecord(id) !== record) return false;
      const screenText = (pane && pane.content && pane.content.text) || (pane && pane.text) || '';
      const revision = Number(
        (pane && pane.content && pane.content.revision) != null
          ? pane.content.revision
          : (pane && pane.revision)
      );
      const screenToken = runtimePaneScreenToken(pane);
      if (!Number.isInteger(revision) || revision < 0) throw new Error('missing revision');
      if (!screenToken) throw new Error('missing screen token');
      if (!rewindScreenProvesComposer(screenText, record.text)) {
        throw new Error('remote composer not ready');
      }
      record.expectedRevision = revision;
      record.expectedScreenToken = screenToken;
      record.submissionPending = false;
      record.submissionUncertain = false;
      record.recoveryRequired = false;
      persistRewindRemoteComposers();
      if (claudeTarget && String(claudeTarget.id || '') === id) syncRewindComposerUi();
      return true;
    } catch (_) {
      record.recoveryRequired = true;
      persistRewindRemoteComposers();
      if (claudeTarget && String(claudeTarget.id || '') === id) {
        syncRewindComposerUi();
        showBanner('回退已完成，正在重新核验 Codex 远端输入框。', true);
      }
      setTimeout(() => {
        reconcileRewindRemoteComposer(id, record.branchSession, transcriptCache, {
          force: true,
        }).catch(() => {});
      }, 450);
      return false;
    }
  }

  async function reconcilePendingRewindTerminalState(paneId, record) {
    const id = String(paneId || '');
    if (!id || !record || rewindBranchPendingByPane.get(id) !== record) return false;
    try {
      const pane = await rtFetchWithTimeout(
        '/panes/' + encodeURIComponent(id) + '?source=visible&lines=80',
        null,
        5000,
      );
      if (rewindBranchPendingByPane.get(id) !== record) return false;
      const text = (pane && pane.content && pane.content.text) || (pane && pane.text) || '';
      const state = String(record.backend || '').toLowerCase() === 'codex'
        ? codexBacktrackScreenState(text)
        : { state: 'inactive', message: '' };
      const candidate = record.candidate || null;
      const branchReady = String(record.backend || '').toLowerCase() === 'codex'
        && candidate
        && codexRewindBranchComposerReady(text, candidate.text);
      if (!branchReady && state.state !== 'failed') return false;
      const revision = Number(
        (pane && pane.content && pane.content.revision) != null
          ? pane.content.revision
          : (pane && pane.revision)
      );
      const screenToken = runtimePaneScreenToken(pane);
      if (
        !candidate
        || !rewindScreenProvesComposer(text, candidate.text)
        || !Number.isInteger(revision)
        || revision < 0
        || !screenToken
      ) {
        record.failureObserved = true;
        persistRewindState();
        if (claudeTarget && String(claudeTarget.id || '') === id) {
          syncRewindComposerUi();
          showBanner(
            (state.message || 'Codex 创建回退分支失败')
            + '。正在核验远端输入框，核验完成前继续锁定输入。',
            true,
          );
        }
        return false;
      }
      const livePane = herdrPanes.find(item => String(item.id || '') === id) || claudeTarget;
      const remoteComposer = {
        paneId: id,
        text: String(candidate.text || ''),
        candidate: candidate,
        backend: String(record.backend || 'codex'),
        paneFingerprint: rewindPaneFingerprint(livePane),
        paneGeneration: rewindPaneGeneration(livePane),
        runtimeSession: String(record.runtimeSession || paneSession(livePane) || ''),
        branchSession: branchReady ? '' : String(record.previousSession || ''),
        parentSession: String(record.previousSession || ''),
        firstPromptReset: candidate.firstPromptReset === true,
        failedBranchRecovery: !branchReady,
        preRolloutBranch: !!branchReady,
        branchCursor: String(transcriptCursor || ''),
        submitCursor: '',
        branchUserCursor: String(transcriptUserCursor || ''),
        submitUserCursor: '',
        submitUserCursorArmed: false,
        branchUserCount: transcriptUserKeys(transcriptCache).length,
        createdAt: Date.now(),
        expectedRevision: revision,
        expectedScreenToken: screenToken,
        submissionPending: false,
        submissionUncertain: false,
        recoveryRequired: false,
        metadataProofCount: 0,
        missingSnapshotCount: 0,
        reconcileInFlight: false,
        reconciledAt: Date.now(),
      };
      record.generation = Number(record.generation || 0) + 1;
      rewindBranchPendingByPane.delete(id);
      rewindMenuActiveByPane.delete(id);
      rewindRemoteComposerByPane.set(id, remoteComposer);
      persistRewindState();
      if (claudeTarget && String(claudeTarget.id || '') === id) {
        if (escNavOpen && escSurfaceMode === 'rewind') hideEscNav();
        transcriptCache = rewindBranchProjectedMessages(transcriptCache, candidate);
        transcriptHasMoreBefore = false;
        transcriptBeforeCursor = null;
        renderTranscriptWithOptimisticUserMessages(transcriptCache, {
          force: true,
          forceBottom: true,
        }, id);
        restoreRewindPromptDraft(id, candidate);
        syncRewindComposerUi();
        showBanner(
          branchReady
            ? '已创建回退分支。所选提问已由 Codex 放回输入框，点击发送可原样继续。'
            : (
              (state.message || 'Codex 创建回退分支失败')
              + '。Codex 已把所选提问放回原会话输入框；网页保持受控锁定，只可原样提交。'
            ),
          !branchReady,
        );
      }
      return true;
    } catch (_) {
      // A failed read is not a terminal branch result. Keep the write lock.
      return false;
    }
  }

  function scheduleRewindBranchWait(paneId, record) {
    const id = String(paneId || '');
    if (!id || !record) return;
    const generation = Number(record.generation || 0) + 1;
    record.generation = generation;
    record.deferred = false;
    [420, 900, 1600, 2800, 4800, 7600, 12000].forEach(delay => {
      setTimeout(async () => {
        if (
          rewindBranchPendingByPane.get(id) !== record
          || Number(record.generation || 0) !== generation
        ) return;
        // Terminal reconciliation is read-only and must continue while the
        // browser is backgrounded or the user views another Pane. Otherwise a
        // successful native fork can remain permanently locked until focus.
        if (await reconcilePendingRewindTerminalState(id, record)) return;
        if (rewindBranchPendingByPane.get(id) !== record) return;
        if (!claudeTarget || String(claudeTarget.id || '') !== id || !claudeUiIsActive()) {
          record.deferred = true;
          persistRewindState();
          return;
        }
        loadTranscriptQuiet({ revalidate: true, force: true }).catch(() => {});
      }, delay);
    });
    setTimeout(() => {
      if (
        rewindBranchPendingByPane.get(id) !== record
        || Number(record.generation || 0) !== generation
      ) return;
      record.timedOut = true;
      persistRewindState();
      if (
        !record.timeoutReported
        && claudeTarget
        && String(claudeTarget.id || '') === id
      ) {
        record.timeoutReported = true;
        persistRewindState();
        showBanner('回退结果未确认，原网页对话保持不变。请刷新后核对当前会话。', true);
      }
      scheduleRewindLongPoll(id, record);
    }, 15000);
  }

  function scheduleRewindLongPoll(paneId, record) {
    const id = String(paneId || '');
    if (!id || !record || record.longPollTimer) return;
    record.longPollTimer = setTimeout(async () => {
      record.longPollTimer = 0;
      if (rewindBranchPendingByPane.get(id) !== record) return;
      if (await reconcilePendingRewindTerminalState(id, record)) return;
      if (
        claudeTarget
        && String(claudeTarget.id || '') === id
        && claudeUiIsActive()
      ) {
        if (record.uncertain) {
          const recovered = await recoverUncertainRewindMenu(id, record);
          if (recovered) return;
        }
        loadTranscriptQuiet({ revalidate: true, force: true }).catch(() => {});
      }
      scheduleRewindLongPoll(id, record);
    }, 15000);
  }

  async function recoverUncertainRewindMenu(paneId, record) {
    const id = String(paneId || '');
    if (!id || !record || !record.uncertain) return false;
    try {
      const pane = await rtFetch(
        '/panes/' + encodeURIComponent(id) + '?source=visible&lines=80'
      );
      if (rewindBranchPendingByPane.get(id) !== record) return false;
      const text = (pane && pane.content && pane.content.text) || (pane && pane.text) || '';
      if (
        String(record.backend || '').toLowerCase() === 'codex'
          ? codexBacktrackScreenState(text).state !== 'selecting'
          : !cliChoiceState(text, record.backend || '').active
      ) return false;
      const revision = Number(
        (pane && pane.content && pane.content.revision) != null
          ? pane.content.revision
          : (pane && pane.revision)
      );
      if (!Number.isInteger(revision) || revision < 0) return false;
      clearPendingRewind(id);
      if (claudeTarget && String(claudeTarget.id || '') === id) {
        rewindChoiceCandidates = rewindCandidates(transcriptCache, 8);
        rewindSelectedIndex = rewindChoiceCandidates.findIndex(candidate =>
          String(candidate.key || '') === String((record.candidate && record.candidate.key) || '')
        );
        rewindSelectionResolved = rewindSelectedIndex >= 0;
        showEscNav('rewind', true);
        escRemoteMenuOpen = true;
        escPreviewRevision = revision;
        escPreviewScreenToken = runtimePaneScreenToken(pane);
        markRewindMenuActive(id, record.backend || '');
        setCliKeysBusy(!rewindSelectionResolved || !escPreviewScreenToken);
        startEscPreview(800);
        showBanner(
          rewindSelectionResolved
            ? '回退确认未送达，终端仍停在选择界面。已恢复紧凑回退组件。'
            : '终端仍停在回退选择界面，但原位置无法安全对应；请取消后重试。',
          true,
        );
      }
      return true;
    } catch (_) {
      return false;
    }
  }

  function beginRewindBranchWait(
    paneId,
    previousSession,
    candidate,
    previousRewindPoints,
  ) {
    const id = String(paneId || '');
    if (!id) return;
    const previousUserKeys = rewindCanonicalPointKeys(previousRewindPoints);
    if (!previousUserKeys.length) return;
    const record = {
      paneId: id,
      previousSession: String(previousSession || ''),
      previousHistoryRevision: String(transcriptHistoryRevision || ''),
      backend: String(currentBackend() || ''),
      candidate: candidate || null,
      previousUserKeys: previousUserKeys,
      historySource: 'canonical-rewind-points-v1',
      paneFingerprint: rewindPaneFingerprint(claudeTarget),
      paneGeneration: rewindPaneGeneration(claudeTarget),
      runtimeSession: String(paneSession(claudeTarget) || ''),
      startedAt: Date.now(),
      uncertain: false,
      observedSession: '',
      incompatibleCount: 0,
      incompatibleStartedAt: 0,
      missingSnapshotCount: 0,
      generation: 0,
      deferred: false,
      timedOut: false,
      timeoutReported: false,
    };
    rewindBranchPendingByPane.set(id, record);
    persistRewindState();
    scheduleRewindBranchWait(id, record);
    if (claudeTarget && String(claudeTarget.id || '') === id) syncRewindComposerUi();
    return record;
  }

  function completeRewindBranchIfConfirmed(
    paneId,
    responseSession,
    messages,
    responseCursor,
    responseUserCursor,
    rewindPoints,
  ) {
    const id = String(paneId || '');
    const pending = rewindBranchPendingByPane.get(id);
    if (
      !pending
      || !transcriptSessionChanged(pending.previousSession, responseSession)
      || (
        String(pending.historySource || '') === 'canonical-rewind-points-v1'
          ? !rewindBranchCanonicalHistoryMatches(
            pending.previousUserKeys,
            pending.candidate && pending.candidate.historyIndex,
            rewindPoints,
            {
              firstPromptReset: !!(
                pending.candidate && pending.candidate.firstPromptReset === true
              ),
              historyTruncated: !!(
                pending.candidate && pending.candidate.historyTruncated === true
              ),
            },
          )
          : !rewindBranchHistoryMatches(
            pending.previousUserKeys,
            pending.candidate && pending.candidate.historyIndex,
            messages,
          )
      )
    ) return false;
    rewindBranchPendingByPane.delete(id);
    const remoteComposer = {
      paneId: id,
      text: String((pending.candidate && pending.candidate.text) || ''),
      candidate: pending.candidate || null,
      backend: String(pending.backend || currentBackend() || ''),
      paneFingerprint: String(pending.paneFingerprint || rewindPaneFingerprint(claudeTarget)),
      paneGeneration: String(pending.paneGeneration || rewindPaneGeneration(claudeTarget)),
      runtimeSession: String(pending.runtimeSession || paneSession(claudeTarget) || ''),
      branchSession: String(responseSession || ''),
      parentSession: String(pending.previousSession || ''),
      firstPromptReset: !!(
        pending.candidate && pending.candidate.firstPromptReset === true
      ),
      preRolloutBranch: false,
      branchCursor: String(responseCursor || ''),
      submitCursor: '',
      branchUserCursor: String(responseUserCursor || ''),
      submitUserCursor: '',
      submitUserCursorArmed: false,
      branchUserCount: String(pending.historySource || '') === 'canonical-rewind-points-v1'
        ? rewindCanonicalPointKeys(rewindPoints).length
        : transcriptUserKeys(messages).length,
      createdAt: Date.now(),
      expectedRevision: null,
      expectedScreenToken: '',
      submissionPending: false,
      submissionUncertain: false,
      recoveryRequired: false,
      metadataProofCount: 0,
      missingSnapshotCount: 0,
      reconcileInFlight: false,
      reconciledAt: 0,
    };
    rewindRemoteComposerByPane.set(id, remoteComposer);
    persistRewindRemoteComposers();
    captureRewindRemoteComposerRevision(id, remoteComposer);
    const restored = restoreRewindPromptDraft(id, pending.candidate);
    if (claudeTarget && String(claudeTarget.id || '') === id) {
      syncRewindComposerUi();
      showBanner(
        restored
          ? '已创建回退分支。所选提问已由 Codex 放回输入框，点击发送可原样继续。'
          : '已创建回退分支，但网页未能安全映射远端输入框，请刷新核对。',
        false
      );
    }
    return true;
  }

  function applyTranscriptState(data, paneId, observationSequence) {
    if (!claudeTarget || String(claudeTarget.id || '') !== String(paneId || '')) return;
    const st = data && data.state;
    if (!st || typeof st !== 'object') return;
    const raw = String(st.ui_status || st.status || '').toLowerCase();
    let next = raw;
    if (st.busy === false && (raw === 'idle' || raw === 'done' || !raw || raw === 'unknown')) {
      next = raw === 'done' ? 'done' : 'idle';
    } else if (st.busy && (!raw || raw === 'unknown')) {
      next = 'working';
    }
    if (raw === 'thinking' || raw === 'tools' || raw === 'streaming') next = 'working';
    if (raw === 'idle' || raw === 'done') next = raw;
    const candidateSequence = Number(observationSequence || 0) || ++runtimeObservationSeq;
    if (acceptsRuntimeObservation(transcriptRuntimeObservationSeq, candidateSequence)) {
      transcriptRuntimeStatus = normalizePaneActivityState(st.runtime_status);
      transcriptRuntimeObservationSeq = candidateSequence;
      transcriptAgentState = next || '';
    }
    if (Array.isArray(st.steps) || typeof st.active_action === 'string') {
      const stepsList = Array.isArray(st.steps) ? st.steps : [];
      const activeAction = typeof st.active_action === 'string' ? st.active_action : '';
      if (stepsList.length || activeAction) {
        transcriptStepsByPane.set(String(paneId || ''), { steps: stepsList, activeAction: activeAction });
      } else {
        transcriptStepsByPane.delete(String(paneId || ''));
      }
    }
    syncActivityIndicatorMonitors();
    // A stale idle transcript can arrive before the CLI records this send.
    // updateActivityBar keeps the optimistic state until this pane was observed
    // busy, or until its bounded 12s fallback expires.
    updateActivityBar();
    syncHeader();
  }

  function isSyntheticGrokTranscriptId(value) {
    return /^grok-(?:u|a|r|tr|th|x)-\d+$/.test(String(value || ''))
      || /^grok-tc-\d+-\d+$/.test(String(value || ''));
  }

  function stableTranscriptExplicitId(msg) {
    const source = msg && typeof msg === 'object' ? msg : {};
    const candidates = [
      source.id,
      source.uuid,
      source.fingerprint,
      source.tool_use_id,
      source.tool_call_id,
      source.call_id,
    ];
    for (const candidate of candidates) {
      if (candidate == null || candidate === '' || isSyntheticGrokTranscriptId(candidate)) continue;
      return String(candidate);
    }
    return '';
  }

  function msgKey(m) {
    if (!m) return '';
    const role = m.role || '';
    const kind = m.kind || m.type || '';
    const explicit = stableTranscriptExplicitId(m);
    if (explicit) return [role, kind, explicit].join('|');
    const timestamp = m.ts || m.timestamp || m.created_at || '';
    if (timestamp) return [role, kind, String(timestamp), transcriptTextHash(messageText(m))].join('|');
    return [role, kind, transcriptTextHash(messageText(m))].join('|');
  }

  function boundedTranscriptWindow(messages, older) {
    const rows = Array.isArray(messages) ? messages : [];
    return older ? rows.slice(0, TRANSCRIPT_WINDOW_LIMIT) : rows.slice(-TRANSCRIPT_WINDOW_LIMIT);
  }

  function nativeHistoryChanged(previousRevision, nextRevision) {
    return !!previousRevision && !!nextRevision && previousRevision !== nextRevision;
  }

  function mergeTranscriptNewest(cache, newest) {
    cache = cache.filter(message => !(message && message.ephemeral && message.source === 'pane_capture'));
    const list = Array.isArray(newest) ? newest : [];
    if (!cache.length) return list.slice();
    if (!list.length) return cache.slice();
    const nids = new Set(list.map(msgKey));
    const olderOnly = [];
    for (let i = 0; i < cache.length; i++) {
      if (nids.has(msgKey(cache[i]))) break;
      olderOnly.push(cache[i]);
    }
    return olderOnly.concat(list);
  }

  function ensureHistoryTopBar(root) {
    if (!root) return null;
    let bar = root.querySelector('.cl-history-top-bar');
    if (!bar) {
      bar = document.createElement('div');
      bar.className = 'cl-history-top-bar';
      bar.setAttribute('aria-live', 'polite');
      root.insertBefore(bar, root.firstChild);
    }
    return bar;
  }

  function setHistoryTopBar(state) {
    const root = herdrClaudeEls.transcript;
    if (!root) return;
    const bar = ensureHistoryTopBar(root);
    if (!bar) return;
    bar.classList.remove('is-loading', 'is-end', 'is-hidden');
    if (state === 'loading') {
      bar.classList.add('is-loading');
      bar.textContent = '正在加载中…';
      bar.hidden = false;
    } else if (state === 'end') {
      bar.classList.add('is-end');
      bar.textContent = transcriptHistoryWarning || (transcriptHistoryTruncated ? '已到网页历史读取边界，更早记录可在原生 CLI 查看' : '已到最早记录');
      bar.hidden = false;
    } else if (state === 'idle-more') {
      bar.textContent = '上滑加载更早消息';
      bar.hidden = false;
    } else {
      bar.classList.add('is-hidden');
      bar.hidden = true;
      bar.textContent = '';
    }
  }

  async function loadOlderTranscript(options) {
    const opts = options && typeof options === 'object' ? options : {};
    if (!claudeTarget || transcriptLoadingOlder || !transcriptHasMoreBefore) return false;
    if (transcriptCache.length === 0) return false;
    const pageSize = Math.max(1, Math.min(Number(opts.pageSize) || TRANSCRIPT_PAGE, 300));
    const beforeCursor = transcriptBeforeCursor;
    if (beforeCursor == null || String(beforeCursor) === '') {
      transcriptHasMoreBefore = false;
      if (!opts.skipRender) setHistoryTopBar('end');
      return false;
    }
    transcriptLoadingOlder = true;
    if (!opts.skipRender) setHistoryTopBar('loading');
    const root = herdrClaudeEls.transcript;
    const prevHeight = root ? root.scrollHeight : 0;
    const prevTop = root ? root.scrollTop : 0;
    const paneId = String(claudeTarget.id || '');
    const requestSeq = transcriptRequestSeq;
    try {
      const data = await rtFetchWithTimeout(
        '/panes/' + encodeURIComponent(paneId)
        + '/transcript?limit=' + pageSize
        + '&before=' + encodeURIComponent(String(beforeCursor)),
        null,
        opts.timeoutMs || 6000,
        opts.signal || null,
      );
      if (!isCurrentTranscriptResponse(
        paneId,
        requestSeq,
        claudeTarget && claudeTarget.id,
        transcriptRequestSeq
      )) return false;
      if (nativeHistoryChanged(transcriptHistoryRevision, String(data.history_revision || ''))) {
        loadTranscriptQuiet({ force: true, revalidate: true }).catch(() => {});
        return false;
      }
      transcriptHistoryTruncated = !!data.history_truncated;
      transcriptHistoryWarning = data.history_incomplete ? String(data.history_warning || "部分父会话记录不可用，历史尚不完整") : "";
      const older = data.messages || data.items || [];
      const backendHasMoreBefore = data.has_more_before !== false;
      transcriptHasMoreBefore = backendHasMoreBefore && older.length > 0;
      const nextBeforeCursor = transcriptNextBeforeCursor(data);
      if (transcriptHasMoreBefore && (
        nextBeforeCursor == null
        || String(nextBeforeCursor) === String(beforeCursor)
      )) {
        transcriptHasMoreBefore = false;
      }
      transcriptBeforeCursor = transcriptHasMoreBefore ? nextBeforeCursor : null;
      if (older.length) {
        const existing = new Set(transcriptCache.map(msgKey));
        const fresh = older.filter(m => !existing.has(msgKey(m)));
        if (fresh.length) {
          const combined = fresh.concat(transcriptCache);
          if (combined.length > TRANSCRIPT_WINDOW_LIMIT) transcriptWindowDetached = true;
          transcriptCache = boundedTranscriptWindow(combined, true);
          if (!opts.skipRender) {
            renderTranscriptWithOptimisticUserMessages(transcriptCache, {
              force: true,
              preserveScroll: true,
              prevHeight: prevHeight,
              prevTop: prevTop,
            }, paneId);
          }
        } else {
          // No new unique rows — treat as end to avoid spin loop
          transcriptHasMoreBefore = false;
        }
      } else if (opts.preserveSparseCursor && backendHasMoreBefore) {
        // A wide Codex projection can under-fill its raw tail window and
        // return an empty page while explicitly reporting older history.
        // Keep the cursor so the caller can retry it with the stable 80-row
        // projection instead of falsely declaring the transcript complete.
        transcriptHasMoreBefore = true;
        transcriptBeforeCursor = beforeCursor;
      } else {
        transcriptHasMoreBefore = false;
      }
      if (!opts.skipRender) {
        setHistoryTopBar(transcriptHasMoreBefore ? 'idle-more' : 'end');
      }
      return true;
    } catch (e) {
      if (!opts.skipRender) {
        setHistoryTopBar(transcriptHasMoreBefore ? 'idle-more' : 'end');
      }
      if (!opts.silent && !isAbortError(e)) showBanner(e.message || 'Network Error', true);
      return false;
    } finally {
      transcriptLoadingOlder = false;
    }
  }

  function renderBottomStrip(force) {
    const root = herdrClaudeEls.bottomTmux;
    if (!root) return;
    const sheetOpen = bottomSheetSession || null;

    // Only sync strip selection from the active chat target when the progressive
    // sheet is closed. While the sheet is open, bottomWorkspaceId is owned by
    // the user's Session → Workspace clicks (do not overwrite with claudeTarget).
    if (!sheetOpen && claudeTarget) {
      const chatGroup = herdrGroups.find(g =>
        (g.panes || []).some(p => p.id === claudeTarget.id)
      );
      if (chatGroup) {
        bottomWorkspaceId = chatGroup.id;
        bottomSessionName = chatGroup.runtime_session || bottomSessionName;
      }
    }

    const activeGroup = currentBottomGroup();
    const activeSession = sheetOpen
      || bottomSessionName
      || (activeGroup && activeGroup.runtime_session)
      || (claudeTarget && paneSession(claudeTarget))
      || herdrPrimarySession
      || '';
    const sig = snapshotSignature(herdrGroups, claudeTarget && claudeTarget.id, false)
      + '|ws:' + (bottomWorkspaceId || '')
      + '|ss:' + activeSession
      + '|sheet:' + (sheetOpen || '')
      + '|invn:' + (herdrSessionInventory || []).length;
    if (!force && sig === lastBottomSig) return;
    lastBottomSig = sig;
    root.innerHTML = '';
    root.classList.add('cl-bottom-herdr-compact');
    root.classList.toggle('has-sheet', !!sheetOpen);

    const sessions = herdrSessionInventory || [];
    if (!sessions.length && !herdrGroups.length) {
      const empty = document.createElement('div');
      empty.className = 'cl-bottom-empty';
      empty.textContent = '暂无 Session · 点「会话」查看';
      root.appendChild(empty);
      return;
    }

    const sessionList = sessions.length
      ? sessions
      : [...new Set(herdrGroups.map(g => g.runtime_session).filter(Boolean))].map(name => ({
        name,
        running: true,
        primary: name === herdrPrimarySession,
        agents: herdrGroups.filter(g => g.runtime_session === name).reduce((n, g) => n + (g.panes || []).length, 0),
        project_workspace_count: herdrGroups.filter(g => g.runtime_session === name).length,
      }));

    const sessionGroups = sheetOpen
      ? herdrGroups.filter(g => g.runtime_session === sheetOpen)
      : [];
    const selectedWsId = (sheetOpen && bottomSessionName === sheetOpen && bottomWorkspaceId)
      ? bottomWorkspaceId
      : '';
    const selectedGroup = sessionGroups.find(g => String(g.id) === String(selectedWsId)) || null;

    const mkChipRow = (kicker, extraClass) => {
      const row = document.createElement('div');
      row.className = 'cl-bottom-sheet-row' + (extraClass ? ' ' + extraClass : '');
      const lab = document.createElement('span');
      lab.className = 'cl-bottom-sheet-lab';
      lab.textContent = kicker;
      lab.title = kicker;
      const scroll = document.createElement('div');
      scroll.className = 'cl-bottom-sheet-scroll';
      row.appendChild(lab);
      row.appendChild(scroll);
      return { row, scroll, lab };
    };

    // Progressive sheet (only after Session click):
    //  1) Workspace row always when session open
    //  2) Agent row only after Workspace selected (above Workspace)
    if (sheetOpen) {
      const sheet = document.createElement('div');
      sheet.className = 'cl-bottom-sheet';

      // Agent row first (top) — gated on workspace
      if (selectedGroup) {
        const ag = mkChipRow('代理', 'is-agent-row');
        ag.lab.title = 'Agent';
        const panes = selectedGroup.panes || [];
        panes.forEach(pane => {
          const btn = document.createElement('button');
          btn.type = 'button';
          const st = paneIndicatorState(pane);
          const selected = claudeTarget && claudeTarget.id === pane.id;
          btn.className = 'cl-pill cl-pill-agent'
            + (selected ? ' is-current' : '')
            + (st === 'working' ? ' is-working ai-working' : '')
            + (st === 'done' ? ' is-done ai-done' : '')
            + (st === 'idle' ? ' is-idle' : '');
          btn.innerHTML = '<span class="cl-pill-breath" data-state="' + st + '"></span><span class="cl-pill-name"></span><span class="cl-pill-meta"></span>';
          btn.querySelector('.cl-pill-name').textContent = paneLabel(pane);
          btn.querySelector('.cl-pill-meta').textContent = paneBadge(pane);
          btn.title = stateLabel(st) + ' · ' + sheetOpen + ' / ' + (selectedGroup.label || selectedGroup.id);
          btn.addEventListener('click', () => {
            recordPaneInteractionImmediately(String(pane.id || ''), Date.now());
            selectHerdrPane({ ...pane, runtime_session: sheetOpen });
          });
          ag.scroll.appendChild(btn);
        });
        const addAg = document.createElement('button');
        addAg.type = 'button';
        addAg.className = 'cl-pill cl-pill-add';
        addAg.textContent = '+';
        addAg.title = '新建 Agent';
        addAg.addEventListener('click', () => {
          createTargetSession = sheetOpen;
          createTargetWorkspaceId = String(selectedGroup.id || '');
          openCreateDialog('agent', workspaceAgentCreateOptions(selectedGroup));
        });
        ag.scroll.appendChild(addAg);
        if (!panes.length) {
          const hint = document.createElement('span');
          hint.className = 'cl-bottom-level-hint';
          hint.textContent = '暂无 Agent';
          ag.scroll.appendChild(hint);
        }
        sheet.appendChild(ag.row);
      }

      // Workspace row (below Agent when open)
      const ws = mkChipRow('空间', 'is-ws-row');
      ws.lab.title = 'Workspace';
      sessionGroups.forEach(group => {
        const chip = document.createElement('button');
        chip.type = 'button';
        const isCurrent = String(group.id) === String(selectedWsId);
        const indicatorStates = (group.panes || []).map(paneIndicatorState);
        const anyWorking = indicatorStates.includes('working');
        const anyBlocked = indicatorStates.includes('blocked');
        const anyDone = indicatorStates.includes('done');
        chip.className = 'cl-pill'
          + (isCurrent ? ' is-current' : '')
          + (anyWorking ? ' is-working' : '')
          + (!anyWorking && anyBlocked ? ' is-blocked' : '')
          + (!anyWorking && !anyBlocked && anyDone ? ' is-done' : '');
        chip.innerHTML = '<span class="cl-pill-name"></span><span class="cl-pill-meta"></span>';
        chip.querySelector('.cl-pill-name').textContent = group.label || group.id;
        chip.querySelector('.cl-pill-meta').textContent = String((group.panes || []).length);
        chip.title = '选择后展开 Agent · ' + sheetOpen + ' / ' + (group.id || '');
        chip.addEventListener('click', () => {
          bottomWorkspaceId = group.id;
          bottomSessionName = sheetOpen;
          createTargetSession = sheetOpen;
          createTargetWorkspaceId = group.id;
          lastBottomSig = '';
          renderBottomStrip(true);
        });
        ws.scroll.appendChild(chip);
      });
      const addWs = document.createElement('button');
      addWs.type = 'button';
      addWs.className = 'cl-pill cl-pill-add';
      addWs.textContent = '+';
      addWs.title = '新建 Workspace';
      addWs.addEventListener('click', () => {
        createTargetSession = sheetOpen;
        createTargetWorkspaceId = '';
        openCreateDialog('workspace');
      });
      ws.scroll.appendChild(addWs);
      if (!sessionGroups.length) {
        const hint = document.createElement('span');
        hint.className = 'cl-bottom-level-hint';
        hint.textContent = '暂无 Workspace';
        ws.scroll.appendChild(hint);
      }
      sheet.appendChild(ws.row);
      root.appendChild(sheet);
    }

    // ── Always-visible Session row (step 1) ──
    const bar = document.createElement('div');
    bar.className = 'cl-bottom-session-bar';
    const barLab = document.createElement('span');
    barLab.className = 'cl-bottom-sheet-lab';
    barLab.textContent = '会话';
    barLab.title = 'Session';
    bar.appendChild(barLab);
    const barScroll = document.createElement('div');
    barScroll.className = 'cl-bottom-sheet-scroll';

    visibleSessionsForUi(sessionList).forEach(session => {
      const sname = String(session.name || '');
      const displayName = sessionDisplayName(session);
      const chip = document.createElement('button');
      chip.type = 'button';
      const isCurrent = sname === activeSession;
      const isSheet = sheetOpen === sname;
      chip.className = 'cl-pill cl-pill-session'
        + (isCurrent ? ' is-current' : '')
        + (isSheet ? ' is-open' : '')
        + (session.primary || session.web ? ' is-web' : '')
        + (session.running ? '' : ' is-stopped');
      chip.innerHTML = '<span class="cl-pill-name"></span><span class="cl-pill-tags"></span>';
      chip.querySelector('.cl-pill-name').textContent = displayName;
      const tags = chip.querySelector('.cl-pill-tags');
      if (session.primary || session.web) {
        const t = document.createElement('em');
        t.textContent = 'WEB';
        tags.appendChild(t);
      }
      const agN = session.agents || 0;
      if (agN) {
        const t = document.createElement('em');
        t.className = 'is-count';
        t.textContent = String(agN);
        tags.appendChild(t);
      }
      if (!session.running) {
        const t = document.createElement('em');
        t.className = 'is-stop';
        t.textContent = 'stop';
        tags.appendChild(t);
      }
      chip.title = '① 点 Session → ② 选 Workspace → ③ 选 Agent';
      chip.addEventListener('click', () => {
        if (bottomSheetSession === sname) {
          bottomSheetSession = null;
          bottomWorkspaceId = '';
        } else {
          bottomSheetSession = sname;
          bottomSessionName = sname;
          createTargetSession = sname;
          // Opening a session only reveals Workspace; clear workspace until user picks.
          bottomWorkspaceId = '';
          createTargetWorkspaceId = '';
        }
        lastBottomSig = '';
        renderBottomStrip(true);
      });
      barScroll.appendChild(chip);
    });
    bar.appendChild(barScroll);
    root.appendChild(bar);
  }

  function readBottomTmuxPreference() {
    try { return localStorage.getItem(BOTTOM_TMUX_PREF_KEY) === '1'; } catch (_) { return false; }
  }

  function applyBottomTmuxPreference(forceRender) {
    bottomTmuxVisible = readBottomTmuxPreference();
    if (herdrClaudeEls.panel) {
      herdrClaudeEls.panel.classList.toggle('show-bottom-tmux', bottomTmuxVisible);
    }
    if (herdrClaudeEls.bottomTmux) herdrClaudeEls.bottomTmux.hidden = !bottomTmuxVisible;
    if (herdrClaudeEls.showBottomTmux) {
      herdrClaudeEls.showBottomTmux.checked = bottomTmuxVisible;
      herdrClaudeEls.showBottomTmux.setAttribute('aria-checked', bottomTmuxVisible ? 'true' : 'false');
    }
    if (bottomTmuxVisible && forceRender) renderBottomStrip(true);
  }

  function initBottomTmuxPreference() {
    applyBottomTmuxPreference(false);
    const toggle = herdrClaudeEls.showBottomTmux;
    if (!toggle || toggle.dataset.herdrBound === '1') return;
    toggle.dataset.herdrBound = '1';
    toggle.addEventListener('change', () => {
      try { localStorage.setItem(BOTTOM_TMUX_PREF_KEY, toggle.checked ? '1' : '0'); } catch (_) {}
      applyBottomTmuxPreference(true);
    });
  }

  function projectWorkspacesOf(session) {
    const list = session.project_workspaces || [];
    if (list.length) return list;
    return (session.workspaces || []).filter(ws => !ws.is_system && !isSystemLabel(ws.label));
  }

  function panesForWorkspace(session, workspaceId) {
    return (session.panes || []).filter(p => {
      if (String(p.workspace_id) !== String(workspaceId)) return false;
      if (isSystemLabel(p.workspace_label)) return false;
      return true;
    });
  }

  async function renderLegacyPicker(force, targetRoot) {
    const root = targetRoot || herdrClaudeEls.picker;
    if (!root) return;
    ensurePickerExpandSet(herdrSessionInventory);
    // First paint: expand Sessions only; Agent 层需点 Workspace 展开（对齐底部芯片条）。
    if (pickerShowAllAgents == null) pickerShowAllAgents = false;
    const expandedKey = [...(pickerExpandedSessions || [])].sort().join(',');
    const sig = snapshotSignature(herdrGroups, claudeTarget && claudeTarget.id, true)
      + '|px:' + expandedKey
      + '|pw:' + (pickerSelectedWorkspaceId || '')
      + '|allAg:' + (pickerShowAllAgents ? '1' : '0');
    if (!force && sig === lastLegacyPickerSig && root.childElementCount) return;
    lastLegacyPickerSig = sig;
    root.innerHTML = '';
    root.classList.add('herdr-picker');

    const allExpanded = herdrSessionInventory.length > 0
      && herdrSessionInventory.every(s => isSessionExpanded(String(s.name || '')))
      && !!pickerShowAllAgents;

    const top = document.createElement('div');
    top.className = 'herdr-picker-head herdr-picker-head-compact';
    top.innerHTML = [
      '<div class="herdr-picker-title-row">',
      '  <div class="herdr-picker-title">Herdr Sessions</div>',
      '  <div class="herdr-picker-title-actions">',
      '    <button type="button" class="herdr-btn herdr-btn-secondary herdr-btn-sm" id="herdr-expand-all-btn"></button>',
      '    <button type="button" class="herdr-btn herdr-btn-primary herdr-btn-sm" id="herdr-add-session-btn">+ Session</button>',
      '  </div>',
      '</div>',
      '<div class="herdr-picker-sub herdr-session-meta-line"></div>',
    ].join('');
    const metaLine = top.querySelector('.herdr-session-meta-line');
    if (metaLine) {
      metaLine.textContent = 'Session → Workspace → Agent · Primary '
        + (herdrPrimarySession || 'remote-code');
    }
    root.appendChild(top);
    const expandAllBtn = top.querySelector('#herdr-expand-all-btn');
    if (expandAllBtn) {
      expandAllBtn.textContent = allExpanded ? '全部收起' : '全部展开';
      expandAllBtn.title = allExpanded
        ? '收起全部 Session / Workspace / Agent'
        : '展开全部 Session，并打开每个 Workspace 下的 Agent';
      expandAllBtn.addEventListener('click', () => {
        setAllSessionsExpanded(!allExpanded, herdrSessionInventory);
        lastLegacyPickerSig = '';
        renderLegacyPicker(true, root);
      });
    }
    const addSessBtn = top.querySelector('#herdr-add-session-btn');
    if (addSessBtn) {
      addSessBtn.addEventListener('click', () => openCreateSessionDialog());
    }

    if (!herdrSessionInventory.length) {
      const empty = document.createElement('div');
      empty.className = 'herdr-picker-empty';
      empty.innerHTML = '<strong>未发现 Herdr Named Session</strong><p>请确认 herdr 已安装且 ~/.config/herdr 可访问。</p>';
      root.appendChild(empty);
      return;
    }

    // Seed workspace selection from current agent target
    if (claudeTarget && claudeTarget.workspace_id && !pickerSelectedWorkspaceId) {
      pickerSelectedWorkspaceId = String(claudeTarget.workspace_id);
      pickerSelectedSessionForWs = paneSession(claudeTarget);
    }

    const list = document.createElement('div');
    list.className = 'herdr-session-list';

    visibleSessionsForUi(herdrSessionInventory).forEach(session => {
      const sname = String(session.name || '');
      const displayName = sessionDisplayName(session);
      const expanded = isSessionExpanded(sname);
      const card = document.createElement('section');
      card.className = 'herdr-session-row'
        + (session.primary ? ' is-primary' : '')
        + (session.running ? ' is-running' : ' is-stopped')
        + (session.error ? ' is-error' : '')
        + (expanded ? ' is-open' : '');

      // One-line Session header: left expand · right ops
      const head = document.createElement('div');
      head.className = 'herdr-session-row-head herdr-session-row-bar';

      const expandBtn = document.createElement('button');
      expandBtn.type = 'button';
      expandBtn.className = 'herdr-session-row-left herdr-session-expand';
      const caret = document.createElement('span');
      caret.className = 'herdr-session-caret';
      caret.textContent = expanded ? '▾' : '▸';
      const nameEl = document.createElement('strong');
      nameEl.textContent = displayName;
      expandBtn.appendChild(caret);
      expandBtn.appendChild(nameEl);
      expandBtn.addEventListener('click', () => {
        ensurePickerExpandSet(herdrSessionInventory);
        if (expanded) {
          pickerExpandedSessions.delete(sname);
          if (pickerSelectedSessionForWs === sname) {
            pickerSelectedWorkspaceId = null;
            pickerSelectedSessionForWs = null;
          }
        } else {
          pickerExpandedSessions.add(sname);
        }
        lastLegacyPickerSig = '';
        renderLegacyPicker(true, root);
      });
      head.appendChild(expandBtn);

      const right = document.createElement('div');
      right.className = 'herdr-session-row-right';
      // compact status chips
      if (session.primary || session.web) {
        const b = document.createElement('span');
        b.className = 'badge primary';
        b.textContent = 'WEB';
        right.appendChild(b);
      }
      const st = document.createElement('span');
      st.className = 'badge ' + (session.running ? 'run' : 'stop');
      st.textContent = session.running ? 'run' : 'stop';
      right.appendChild(st);
      const counts = document.createElement('span');
      counts.className = 'herdr-session-counts';
      counts.textContent = (session.project_workspace_count || 0) + 'ws · ' + (session.agents || 0) + 'ag';
      right.appendChild(counts);

      // Session ops: + / 改名 / 关闭（与 Workspace、Agent 对齐；不用「停止」）
      const sessOps = document.createElement('div');
      sessOps.className = 'herdr-inline-ops herdr-row-ops herdr-ops-cluster';
      const mkSessBtn = (text, cls, onClick, disabled, title) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'herdr-op-btn' + (cls ? ' ' + cls : '');
        b.textContent = text;
        b.disabled = !!disabled;
        if (title) b.title = title;
        b.addEventListener('click', (e) => { e.stopPropagation(); onClick(e); });
        return b;
      };
      const isCoreSession = session.runtime === 'core';
      const isProtectedSession = !!(isCoreSession || session.is_default || session.primary);
      const renameBlocked = isProtectedSession;
      const renameWhy = isCoreSession ? 'Core 请通过工作区管理' : session.is_default
        ? '「default」是 Herdr 保留 Session，系统禁止改名'
        : (session.primary ? 'WEB Primary Session 不可改名（HERDR_SESSION）' : '');
      const addWsBtn = mkSessBtn('+', 'is-create', () => {
        createTargetSession = sname;
        createTargetWorkspaceId = '';
        ensurePickerExpandSet(herdrSessionInventory);
        if (!expanded) {
          pickerExpandedSessions.add(sname);
          lastLegacyPickerSig = '';
          renderLegacyPicker(true, root);
        }
        openCreateDialog('workspace');
      }, !session.running, session.running ? '新建 Workspace' : 'Session 已停止，无法新建');
      addWsBtn.setAttribute('aria-label', '新建 Workspace');
      sessOps.appendChild(addWsBtn);
      sessOps.appendChild(mkSessBtn(
        '改名',
        'is-secondary',
        () => openRenameSessionDialog(sname, !!session.running),
        renameBlocked,
        renameBlocked
          ? renameWhy
          : (session.running ? '运行中将先停止再改名' : '重命名 Session')
      ));
      // 关闭：与 Workspace/Agent 同文案
      // - 普通 Session：stop + 永久删除
      // - default / WEB Primary：只 stop（禁止删盘）；已停止则禁用
      const closeDisabled = isCoreSession || (isProtectedSession && !session.running);
      const closeTitle = isCoreSession ? 'Core 后台服务由本机管理' : isProtectedSession
        ? (session.running
          ? (session.primary ? '关闭 WEB Primary Session（停止 server，保留配置）' : '关闭 default Session（停止 server，保留配置）')
          : 'Session 已关闭')
        : (session.running ? '关闭并永久删除 Session' : '永久删除 Session');
      sessOps.appendChild(mkSessBtn(
        '关闭',
        'is-danger',
        () => closeNamedSession(sname, {
          isRunning: !!session.running,
          isProtected: isProtectedSession,
          isPrimary: !!session.primary,
          isDefault: !!session.is_default,
        }),
        closeDisabled,
        closeTitle
      ));
      right.appendChild(sessOps);
      head.appendChild(right);
      card.appendChild(head);

      if (session.error && !expanded) {
        const errMini = document.createElement('div');
        errMini.className = 'herdr-session-error-mini';
        errMini.textContent = session.error;
        card.appendChild(errMini);
      }

      if (expanded) {
        const body = document.createElement('div');
        body.className = 'herdr-session-body herdr-session-body-compact';

        if (session.error) {
          const err = document.createElement('div');
          err.className = 'herdr-session-error';
          err.textContent = session.error;
          body.appendChild(err);
        }

        // ── Workspace tree (indent, no nested cards — Codex P0) ──
        const wsZone = document.createElement('div');
        wsZone.className = 'herdr-action-zone herdr-tree-zone';
        const projects = projectWorkspacesOf(session);

        if (!session.running && !projects.length) {
          const stopped = document.createElement('div');
          stopped.className = 'herdr-agent-none herdr-tree-empty';
          stopped.textContent = 'Session 已停止';
          wsZone.appendChild(stopped);
        } else if (!projects.length) {
          const none = document.createElement('div');
          none.className = 'herdr-agent-none herdr-tree-empty';
          none.textContent = '还没有 Workspace · 点右侧 + 创建';
          wsZone.appendChild(none);
        } else {
          const wsList = document.createElement('div');
          wsList.className = 'herdr-ws-select-list herdr-tree-list';
          projects.forEach(ws => {
            const wsPanes = panesForWorkspace(session, ws.id);
            const showAgents = workspaceAgentsVisible(sname, ws.id);
            const item = document.createElement('div');
            item.className = 'herdr-ws-select-item herdr-tree-ws'
              + (showAgents ? ' is-selected is-open' : '');

            // One line: left expand · right ops
            const row = document.createElement('div');
            row.className = 'herdr-ws-select-row';

            const main = document.createElement('button');
            main.type = 'button';
            main.className = 'herdr-ws-select-main';
            main.innerHTML = [
              '<span class="herdr-ws-select-caret"></span>',
              '<span class="herdr-ws-select-copy"><strong></strong><span></span></span>',
            ].join('');
            main.querySelector('.herdr-ws-select-caret').textContent = showAgents ? '▾' : '▸';
            main.querySelector('strong').textContent = ws.label || ws.id;
            main.querySelector('.herdr-ws-select-copy > span').textContent =
              (ws.id || '') + ' · ' + wsPanes.length + ' agent';
            main.addEventListener('click', () => {
              // Manual toggle exits "show all agents" mode for precise control.
              pickerShowAllAgents = false;
              if (showAgents && pickerSelectedSessionForWs === sname
                && String(pickerSelectedWorkspaceId) === String(ws.id)) {
                pickerSelectedWorkspaceId = null;
                pickerSelectedSessionForWs = null;
                createTargetWorkspaceId = '';
              } else {
                pickerSelectedWorkspaceId = String(ws.id);
                pickerSelectedSessionForWs = sname;
                createTargetSession = sname;
                createTargetWorkspaceId = String(ws.id);
              }
              lastLegacyPickerSig = '';
              renderLegacyPicker(true, root);
            });

            const wops = document.createElement('div');
            wops.className = 'herdr-inline-ops herdr-row-ops herdr-ops-cluster herdr-ws-inline-ops';
            const mkOp = (text, cls, onClick, title) => {
              const b = document.createElement('button');
              b.type = 'button';
              b.className = 'herdr-op-btn' + (cls ? ' ' + cls : '');
              b.textContent = text;
              b.disabled = !session.running;
              if (title) b.title = title;
              b.addEventListener('click', (e) => { e.stopPropagation(); onClick(e); });
              return b;
            };
            const addAg = mkOp('+', 'is-create', () => {
              createTargetSession = sname;
              createTargetWorkspaceId = String(ws.id || '');
              pickerSelectedWorkspaceId = String(ws.id);
              openCreateDialog('agent', workspaceAgentCreateOptions(ws));
            }, '新建 Agent');
            addAg.setAttribute('aria-label', '新建 Agent');
            wops.appendChild(addAg);
            wops.appendChild(mkOp('改名', 'is-secondary', () => openRenameWorkspaceDialog(sname, ws), '重命名 Workspace'));
            wops.appendChild(mkOp('关闭', 'is-danger', () => closeWorkspaceDialog(sname, ws), '关闭 Workspace'));

            row.appendChild(main);
            row.appendChild(wops);
            item.appendChild(row);

            // Agent list under Workspace when selected or "全部展开"
            if (showAgents) {
              const agentBlock = document.createElement('div');
              agentBlock.className = 'herdr-agent-under-ws herdr-tree-agents';

              const agentList = document.createElement('div');
              agentList.className = 'herdr-agent-list herdr-agent-list-compact';
              if (!wsPanes.length) {
                const none = document.createElement('div');
                none.className = 'herdr-agent-none herdr-tree-empty';
                none.textContent = '暂无 Agent · 点 + 创建';
                agentList.appendChild(none);
              } else {
                wsPanes.forEach(pane => {
                  const row = document.createElement('div');
                  const pst = paneIndicatorState(pane);
                  row.className = 'herdr-agent-row herdr-agent-row-compact herdr-agent-row-ops'
                    + (claudeTarget && claudeTarget.id === pane.id ? ' is-active' : '')
                    + (pst === 'working' ? ' is-working' : '')
                    + (pst === 'done' ? ' is-done' : '')
                    + (pst === 'idle' ? ' is-idle' : '');
                  row.dataset.paneId = pane.id;
                  const amain = document.createElement('button');
                  amain.type = 'button';
                  amain.className = 'herdr-agent-main';
                  amain.dataset.paneId = pane.id;
                  if (claudeTarget && claudeTarget.id === pane.id) {
                    amain.setAttribute('aria-current', 'true');
                  }
                  const backend = paneBackend(pane);
                  const isTerm = backend === 'terminal' || isTerminalBackend(backend);
                  amain.innerHTML = [
                    '<img class="herdr-agent-avatar" alt="" width="22" height="22" decoding="async" />',
                    '<span class="herdr-agent-dot" data-state="' + (isTerm ? 'idle' : pst) + '"></span>',
                    '<span class="herdr-agent-copy"><strong></strong><span></span></span>',
                    '<span class="herdr-agent-badge"></span>',
                  ].join('');
                  const av = amain.querySelector('.herdr-agent-avatar');
                  if (av) {
                    av.src = paneAvatarUrl(pane);
                    av.alt = paneBadge(pane);
                  }
                  amain.querySelector('strong').textContent = paneLabel(pane);
                  amain.querySelector('.herdr-agent-copy > span').textContent =
                    isTerm ? '终端' : stateLabel(pst);
                  const badge = amain.querySelector('.herdr-agent-badge');
                  badge.textContent = paneBadge(pane);
                  if (isTerm) badge.classList.add('is-term');
                  if (backend) amain.setAttribute('data-agent', backend);
                  amain.title = (isTerm ? '终端' : stateLabel(pst))
                    + ' · ' + sname + ' / ' + (ws.label || ws.id) + ' · ' + (pane.cwd || '');
                  amain.addEventListener('click', () => {
                    recordPaneInteractionImmediately(String(pane.id || ''), Date.now());
                    selectHerdrPane({
                      ...pane,
                      backend: backend,
                      runtime_session: pane.runtime_session || sname,
                    });
                  });
                  const aops = document.createElement('div');
                  aops.className = 'herdr-agent-ops herdr-row-ops herdr-ops-cluster';
                  const ren = document.createElement('button');
                  ren.type = 'button';
                  ren.className = 'herdr-op-btn is-secondary';
                  ren.textContent = '改名';
                  ren.title = '重命名 Agent';
                  ren.addEventListener('click', (e) => {
                    e.stopPropagation();
                    openRenameAgentDialog({ ...pane, runtime_session: pane.runtime_session || sname });
                  });
                  const autoName = document.createElement('button');
                  autoName.type = 'button';
                  autoName.className = 'herdr-op-btn is-secondary is-ai-name';
                  autoName.textContent = 'AI 命名';
                  autoName.title = '根据最近内容生成并应用 Agent 名称';
                  autoName.addEventListener('click', (e) => {
                    e.stopPropagation();
                    suggestAgentName(
                      { ...pane, runtime_session: pane.runtime_session || sname },
                      autoName
                    );
                  });
                  const del = document.createElement('button');
                  del.type = 'button';
                  del.className = 'herdr-op-btn is-danger';
                  del.textContent = '关闭';
                  del.title = '关闭 Agent';
                  del.addEventListener('click', (e) => {
                    e.stopPropagation();
                    closeAgentDialog({ ...pane, runtime_session: pane.runtime_session || sname });
                  });
                  aops.appendChild(ren);
                  aops.appendChild(autoName);
                  aops.appendChild(del);
                  row.appendChild(amain);
                  row.appendChild(aops);
                  agentList.appendChild(row);
                });
              }
              agentBlock.appendChild(agentList);
              item.appendChild(agentBlock);
            }

            wsList.appendChild(item);
          });
          wsZone.appendChild(wsList);
        }
        body.appendChild(wsZone);
        card.appendChild(body);
      }
      list.appendChild(card);
    });
    root.appendChild(list);
  }

  function renderSessionLanding(root) {
    if (!root) return;
    root.innerHTML = '';
    root.classList.add('herdr-picker', 'rd-session-landing');
    root.classList.remove('rd-directory');
    renderHostSwitch(root, { tab: 'claude' });

    const top = document.createElement('div');
    top.className = 'herdr-picker-head herdr-picker-head-compact rd-session-landing-head';
    top.innerHTML = [
      '<div class="herdr-picker-title-row">',
      '  <div class="herdr-picker-title">Sessions</div>',
      '  <div class="herdr-picker-title-actions">',
      '    <button type="button" class="herdr-btn herdr-btn-primary herdr-btn-sm" id="herdr-add-session-btn">+ Session</button>',
      '  </div>',
      '</div>',
      '<div class="herdr-picker-sub">先选主机，再选 Session 进入 Workspace 与 Agent</div>',
    ].join('');
    const addSession = top.querySelector('#herdr-add-session-btn');
    if (addSession) addSession.addEventListener('click', () => openCreateSessionDialog());
    root.appendChild(top);

    if (!herdrSessionInventory.length) {
      const empty = document.createElement('div');
      empty.className = 'herdr-picker-empty';
      empty.innerHTML = '<strong>未发现 Herdr Named Session</strong><p>请确认 Herdr 服务可用。</p>';
      root.appendChild(empty);
      return;
    }

    const list = document.createElement('div');
    list.className = 'herdr-session-list rd-session-list';
    const landingSessions = [...visibleSessionsForUi(herdrSessionInventory)].sort((a, b) => {
      const nameA = String((a && a.name) || '');
      const nameB = String((b && b.name) || '');
      if (nameA === 'default') return nameB === 'default' ? 0 : -1;
      if (nameB === 'default') return 1;
      return directoryNaturalCompare(nameA, nameB);
    });
    landingSessions.forEach(session => {
      const sname = String(session.name || '');
      const displayName = sessionDisplayName(session);
      const card = document.createElement('section');
      card.className = 'herdr-session-row rd-session-card'
        + (session.primary ? ' is-primary' : '')
        + (session.running ? ' is-running' : ' is-stopped')
        + (session.error ? ' is-error' : '');
      card.dataset.runtimeSession = sname;

      const head = document.createElement('div');
      head.className = 'herdr-session-row-head herdr-session-row-bar';
      const enter = document.createElement('button');
      enter.type = 'button';
      enter.className = 'herdr-session-row-left herdr-session-expand rd-session-enter';
      enter.dataset.runtimeSession = sname;
      enter.setAttribute('aria-label', '进入 Session ' + displayName);
      const dot = document.createElement('span');
      dot.className = 'rd-session-dot ' + (session.running ? 'running' : 'stopped');
      dot.setAttribute('aria-hidden', 'true');
      const name = document.createElement('strong');
      name.textContent = displayName;
      const arrow = document.createElement('span');
      arrow.className = 'rd-session-arrow';
      arrow.textContent = '›';
      enter.appendChild(dot);
      enter.appendChild(name);
      enter.appendChild(arrow);
      enter.addEventListener('click', () => enterDirectorySession(sname));
      head.appendChild(enter);

      const right = document.createElement('div');
      right.className = 'herdr-session-row-right';
      if (session.primary || session.web) {
        const web = document.createElement('span');
        web.className = 'badge primary';
        web.textContent = 'WEB';
        right.appendChild(web);
      }
      const status = document.createElement('span');
      status.className = 'badge ' + (session.running ? 'run' : 'stop');
      status.textContent = session.running ? 'run' : 'stop';
      right.appendChild(status);
      const counts = document.createElement('span');
      counts.className = 'herdr-session-counts';
      counts.textContent = (session.project_workspace_count || 0) + 'ws · '
        + (session.agents || 0) + 'ag';
      right.appendChild(counts);

      const ops = document.createElement('div');
      ops.className = 'herdr-inline-ops herdr-row-ops herdr-ops-cluster';
      const makeOp = (text, className, action, disabled, title) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'herdr-op-btn' + (className ? ' ' + className : '');
        button.textContent = text;
        button.disabled = !!disabled;
        if (title) button.title = title;
        button.addEventListener('click', event => {
          event.stopPropagation();
          action();
        });
        return button;
      };
      const isCoreSession = session.runtime === 'core';
      const protectedSession = !!(isCoreSession || session.is_default || session.primary);
      const addWorkspace = makeOp('+', 'is-create', () => {
        createTargetSession = sname;
        createTargetWorkspaceId = '';
        openCreateDialog('workspace');
      }, !session.running, session.running ? '新建 Workspace' : 'Session 已停止');
      addWorkspace.setAttribute('aria-label', '在 ' + sname + ' 新建 Workspace');
      ops.appendChild(addWorkspace);
      ops.appendChild(makeOp(
        '改名',
        'is-secondary',
        () => openRenameSessionDialog(sname, !!session.running),
        protectedSession,
        protectedSession ? '保留 Session 不可改名' : '重命名 Session'
      ));
      ops.appendChild(makeOp(
        '关闭',
        'is-danger',
        () => closeNamedSession(sname, {
          isRunning: !!session.running,
          isProtected: protectedSession,
          isPrimary: !!session.primary,
          isDefault: !!session.is_default,
        }),
        isCoreSession || (protectedSession && !session.running),
        protectedSession ? '关闭 Session server 并保留配置' : '关闭并删除 Session'
      ));
      right.appendChild(ops);
      head.appendChild(right);
      card.appendChild(head);

      if (session.error) {
        const error = document.createElement('div');
        error.className = 'herdr-session-error-mini';
        error.textContent = session.error;
        card.appendChild(error);
      }
      list.appendChild(card);
    });
    root.appendChild(list);
  }

  function readDirectoryBackendFilter() {
    try {
      const value = String(localStorage.getItem('cl-backend-filter') || 'all').toLowerCase();
      return ['all', 'agy', 'codex', 'grok', 'kimi', 'opencode', 'claude', 'cursor'].includes(value) ? value : 'all';
    } catch (_) {
      return 'all';
    }
  }

  function writeDirectoryBackendFilter(value) {
    try { localStorage.setItem('cl-backend-filter', value); } catch (_) {}
  }

  function directoryWorkspaceHints() {
    return (herdrGroups || [])
      .filter(group => group && !isSystemLabel(group.label))
      .map(group => ({
        id: group.id,
        workspace_id: group.id,
        label: group.label,
        workspace_label: group.label,
        cwd: group.cwd,
        branch: directoryBranch(group),
        repo_key: group.repo_key || '',
        repo_name: group.repo_name || '',
        repo_root: group.repo_root || '',
        is_linked_worktree: group.is_linked_worktree === true,
        workspace_order: group.order,
        runtime_session: group.runtime_session || group.session_name || '',
        session_name: group.runtime_session || group.session_name || '',
      }));
  }

  function directoryAgentPanes() {
    const panes = [];
    (herdrGroups || []).forEach(group => {
      if (!group || isSystemLabel(group.label)) return;
      (group.panes || []).forEach(pane => {
        const backend = paneBackend(pane);
        if (backend === 'terminal' || isTerminalBackend(backend)) return;
        panes.push({
          ...pane,
          backend: backend,
          cwd: pane.cwd || group.cwd || '',
          workspace_id: pane.workspace_id || group.id,
          workspace_label: pane.workspace_label || group.label,
          runtime_session: pane.runtime_session || group.runtime_session || group.session_name || '',
          directory_state: paneIndicatorState(pane),
        });
      });
    });
    return panes;
  }

  function directoryFilteredModel() {
    const allPanes = directoryAgentPanes().filter(pane =>
      !activeDirectorySession || paneSession(pane) === activeDirectorySession
    );
    const visiblePanes = directoryBackendFilter === 'all'
      ? allPanes
      : allPanes.filter(pane => paneBackend(pane) === directoryBackendFilter);
    let hints = directoryWorkspaceHints().filter(hint =>
      !activeDirectorySession
      || String(hint.runtime_session || hint.session_name || '') === activeDirectorySession
    );
    if (directoryBackendFilter !== 'all') {
      const visibleWorkspaceKeys = new Set(
        visiblePanes.map(pane => directoryWorkspaceIdentity(pane).key)
      );
      hints = hints.filter(hint => visibleWorkspaceKeys.has(directoryWorkspaceIdentity(hint).key));
    }
    const workspaces = computeWorkspaces(visiblePanes, hints);
    const activityByWorkspace = new Map();
    allPanes.forEach(pane => {
      const key = directoryWorkspaceIdentity(pane).key;
      const states = activityByWorkspace.get(key) || [];
      states.push(directoryPaneState(pane));
      activityByWorkspace.set(key, states);
    });
    workspaces.forEach(workspace => {
      const states = activityByWorkspace.get(workspace.key) || [];
      workspace.state = states.includes('working') ? 'working'
        : (states.includes('blocked') ? 'blocked' : (states.includes('done') ? 'done' : 'idle'));
    });
    return {
      panes: visiblePanes,
      workspaces: workspaces,
    };
  }

  function directoryShortPath(path, compact) {
    const normalized = normalizeWorkspaceCwd(path);
    if (normalized === '(unknown)') return normalized;
    const homePath = normalized.replace(/^\/Users\/[^/]+(?=\/|$)/, '~');
    if (!compact || homePath.length <= 26) return homePath;
    if (homePath.startsWith('~/study/repos/')) return '~/study/repos/…';
    const parts = homePath.split('/').filter(Boolean);
    const prefix = homePath.startsWith('~/') ? '~/' : (homePath.startsWith('/') ? '/' : '');
    return prefix + (parts[0] || '') + '/…';
  }

  function shareableCopyPath(value) {
    const raw = String(value || '').trim();
    if (!raw) return '';
    const normalized = normalizeWorkspaceCwd(raw);
    if (!normalized || normalized === '(unknown)') return '';
    const studyRoot = String(HERDR_SYSTEM_SHELL_CWD || '').replace(/\/+$/g, '');
    if (studyRoot && (normalized === studyRoot || normalized.startsWith(studyRoot + '/'))) {
      const rootLabel = '~/' + (studyRoot.split('/').filter(Boolean).pop() || 'workspace');
      return normalized === studyRoot
        ? rootLabel
        : rootLabel + '/' + normalized.slice(studyRoot.length + 1);
    }
    return normalized.replace(/^\/(?:Users|home)\/[^/]+(?=\/|$)/, '~');
  }

  function shareableHerdrLocation(workspace, pane) {
    const session = String(
      (pane && paneSession(pane))
      || (workspace && (workspace.runtimeSession || workspace.runtime_session))
      || ''
    ).trim();
    const workspaceId = String(
      (pane && pane.workspace_id)
      || (workspace && (workspace.workspaceId || workspace.id))
      || ''
    ).trim();
    const workspaceName = directoryWorkspaceName(
      workspace,
      normalizeWorkspaceCwd((workspace && workspace.cwd) || (pane && pane.cwd)),
      workspaceId
    );
    const parts = [];
    if (session) parts.push('session ' + session);
    if (workspaceName && workspaceId && workspaceId !== workspaceName) {
      parts.push('workspace ' + workspaceName + ' (' + workspaceId + ')');
    } else if (workspaceName) {
      parts.push('workspace ' + workspaceName);
    } else if (workspaceId) {
      parts.push('workspace ' + workspaceId);
    }
    if (pane) {
      const windowName = paneLabel(pane);
      const windowIndex = directoryWindowIndex(pane);
      let windowPart = 'window ' + (windowName || 'tab');
      if (Number.isFinite(windowIndex) && windowIndex < Number.MAX_SAFE_INTEGER) {
        windowPart += ' #' + windowIndex;
      }
      parts.push(windowPart);
      const paneId = String(pane.id || '').trim();
      if (paneId) parts.push(paneId);
    }
    return parts.join(' · ');
  }

  function syncDirectoryTouchTarget(root) {
    if (!root) return;
    const datasetScale = Number(document.documentElement.dataset.pageScale);
    const cssScale = Number(
      getComputedStyle(document.documentElement).getPropertyValue('--page-scale')
    );
    const scale = Math.max(.7, Math.min(1.4, datasetScale || cssScale || 1));
    const touchSize = (44 / scale).toFixed(3) + 'px';
    root.style.setProperty('--rd-touch-size', touchSize);
    document.documentElement.style.setProperty('--mobile-touch-size', touchSize);
  }

  function directorySession(name) {
    const sessionName = String(name || '');
    return (herdrSessionInventory || []).find(session => String(session.name || '') === sessionName) || null;
  }

  function directoryAgentCoordinate(pane) {
    const session = paneSession(pane);
    const rawIndex = pane && (pane.tab_id || pane.tab_index || pane.window_index || pane.native_pane_id);
    if (!session) return rawIndex == null ? '' : String(rawIndex);
    return rawIndex == null || rawIndex === '' ? session : (session + ':' + String(rawIndex));
  }

  function directoryRelativeTime(value, state) {
    const raw = state === 'done' ? directoryDoneTime(value) : directoryActivityTime(value);
    if (!raw || raw < 1000000000) return '';
    const epochMs = raw < 1000000000000 ? raw * 1000 : raw;
    const seconds = Math.max(0, Math.floor((Date.now() - epochMs) / 1000));
    if (seconds < 60) return '刚刚';
    if (seconds < 3600) return Math.floor(seconds / 60) + 'm';
    if (seconds < 86400) return Math.floor(seconds / 3600) + 'h';
    return Math.floor(seconds / 86400) + 'd';
  }

  function computeDirectoryAgents(workspaces) {
    const rows = [];
    (workspaces || []).forEach(workspace => {
      (workspace.panes || []).forEach(pane => rows.push({ workspace, pane }));
    });
    rows.sort((a, b) => {
      const stateDiff = directoryStateRank(directoryPaneState(a.pane))
        - directoryStateRank(directoryPaneState(b.pane));
      if (stateDiff) return stateDiff;
      const state = directoryPaneState(a.pane);
      const timeA = state === 'done' ? directoryDoneTime(a.pane) : directoryActivityTime(a.pane);
      const timeB = state === 'done' ? directoryDoneTime(b.pane) : directoryActivityTime(b.pane);
      const timeDiff = timeB - timeA;
      if (timeDiff) return timeDiff;
      const workspaceDiff = directoryNaturalCompare(a.workspace.name, b.workspace.name);
      if (workspaceDiff) return workspaceDiff;
      const windowDiff = directoryWindowIndex(a.pane) - directoryWindowIndex(b.pane);
      if (windowDiff) return windowDiff;
      return directoryNaturalCompare(paneLabel(a.pane), paneLabel(b.pane));
    });
    return rows;
  }

  function boardMetaLookup(boardMap, paneId) {
    const id = String(paneId || '');
    if (!id || !boardMap) return null;
    if (typeof boardMap.get === 'function') return boardMap.get(id) || null;
    return boardMap[id] || null;
  }

  function partitionDirectoryBoardAgents(rows, boardMap, showAllIdle) {
    const list = Array.isArray(rows) ? rows : [];
    const counts = {
      needs_attention: 0,
      working: 0,
      unread_done: 0,
      pinned: 0,
      recent: 0,
      idle_hidden: 0,
    };
    const enriched = list.map(entry => {
      const pane = entry && entry.pane ? entry.pane : {};
      const workspace = entry && entry.workspace ? entry.workspace : {};
      const state = directoryPaneState(pane);
      const meta = boardMetaLookup(boardMap, pane.id);
      const restoreError = !!directoryRestoreError(pane, 52);
      const hasQueue = !!(meta && meta.has_active_queue);
      const pinned = !!(meta && meta.pinned);
      const dismissed = !!(meta && meta.dismissed);
      const serverUnread = !!(meta && meta.unread);
      const isAttention = state === 'blocked' || restoreError;
      const isWorking = state === 'working' || hasQueue;
      const isUnread = !isAttention && !isWorking && (serverUnread || (state === 'done' && !dismissed && !(meta && meta.bucket === 'recent')));
      let bucket = 'idle_hidden';
      let rank = 5;
      if (isAttention) {
        bucket = 'needs_attention';
        rank = 0;
      } else if (isWorking) {
        bucket = 'working';
        rank = 1;
      } else if (isUnread) {
        bucket = 'unread_done';
        rank = 2;
      } else if (pinned) {
        bucket = 'pinned';
        rank = 3;
      } else if (meta && meta.bucket === 'recent' && !dismissed) {
        bucket = 'recent';
        rank = 4;
      } else if (!meta && state === 'done') {
        bucket = 'unread_done';
        rank = 2;
      }
      counts[bucket] += 1;
      const activityTs = Math.max(
        Number((meta && (meta.last_completed_at || meta.last_activity_at)) || 0) * 1000,
        directoryDoneTime(pane) || 0,
        directoryActivityTime(pane) || 0,
      );
      return {
        workspace,
        pane,
        state,
        meta,
        bucket,
        rank,
        unread: isUnread,
        pinned,
        dismissed,
        activityTs,
      };
    });
    enriched.sort((a, b) => {
      if (a.rank !== b.rank) return a.rank - b.rank;
      if (b.activityTs !== a.activityTs) return b.activityTs - a.activityTs;
      const wsDiff = directoryNaturalCompare(a.workspace.name, b.workspace.name);
      if (wsDiff) return wsDiff;
      const winDiff = directoryWindowIndex(a.pane) - directoryWindowIndex(b.pane);
      if (winDiff) return winDiff;
      return directoryNaturalCompare(paneLabel(a.pane), paneLabel(b.pane));
    });
    const activeRows = enriched.filter(item => item.bucket !== 'idle_hidden');
    const hiddenRows = enriched.filter(item => item.bucket === 'idle_hidden');
    const summaryParts = [];
    if (counts.needs_attention) summaryParts.push(counts.needs_attention + ' 待确认');
    if (counts.working) summaryParts.push(counts.working + ' 工作中');
    if (counts.unread_done) summaryParts.push(counts.unread_done + ' 未看');
    const summaryText = summaryParts.length
      ? summaryParts.join(' · ')
      : (activeRows.length ? (activeRows.length + ' 近期') : '全部空闲');
    return {
      activeRows,
      hiddenRows,
      visibleRows: showAllIdle ? activeRows.concat(hiddenRows) : activeRows,
      counts,
      summaryText,
    };
  }

  function applyAgentBoardPayload(payload) {
    const panesObj = payload && payload.panes && typeof payload.panes === 'object' ? payload.panes : null;
    if (!panesObj) return false;
    const nextSig = JSON.stringify(panesObj);
    if (applyAgentBoardPayload.lastSig === nextSig) return false;
    applyAgentBoardPayload.lastSig = nextSig;
    agentBoardByPane = new Map(Object.entries(panesObj));
    agentBoardVersion += 1;
    invalidateActivityIndicatorViews();
    return true;
  }

  async function refreshAgentBoard(force) {
    const now = Date.now();
    if (!force && now - agentBoardLastFetchAt < 2800) return;
    if (agentBoardInflight) return agentBoardInflight;
    agentBoardLastFetchAt = now;
    const promise = rtFetch('/board')
      .then(payload => {
        applyAgentBoardPayload(payload);
      })
      .catch(() => {})
      .finally(() => {
        if (agentBoardInflight === promise) agentBoardInflight = null;
      });
    agentBoardInflight = promise;
    return promise;
  }

  async function sendAgentBoardAction(paneId, action, turnId) {
    const id = String(paneId || '').trim();
    if (!id || !action) return;
    const current = agentBoardByPane.get(id) ? { ...agentBoardByPane.get(id) } : { pane_id: id };
    if (action === 'seen') {
      current.unread = false;
      if (current.bucket === 'unread_done') {
        current.bucket = current.pinned ? 'pinned' : 'recent';
        current.rank = current.pinned ? 3 : 4;
      }
    } else if (action === 'pin') {
      current.pinned = true;
      current.dismissed = false;
      if (current.bucket === 'idle_hidden' || current.bucket === 'recent') {
        current.bucket = 'pinned';
        current.rank = 3;
        current.visible = true;
      }
    } else if (action === 'unpin') {
      current.pinned = false;
      if (current.bucket === 'pinned') {
        current.bucket = 'recent';
        current.rank = 4;
      }
    } else if (action === 'dismiss') {
      current.dismissed = true;
      current.pinned = false;
      current.unread = false;
      current.bucket = 'idle_hidden';
      current.rank = 5;
      current.visible = false;
    } else if (action === 'restore') {
      current.dismissed = false;
      current.bucket = 'recent';
      current.rank = 4;
      current.visible = true;
    }
    agentBoardByPane.set(id, current);
    applyAgentBoardPayload.lastSig = '';
    agentBoardVersion += 1;
    invalidateActivityIndicatorViews();
    try {
      await rtFetch('/board/action', {
        method: 'POST',
        body: JSON.stringify({
          pane_id: id,
          action: action,
          turn_id: String(turnId || current.latest_user_id || ''),
        }),
      });
      refreshAgentBoard(true).catch(() => {});
    } catch (_) {}
  }

  function markBoardPaneSeen(paneId, forceExplicit) {
    const id = String(paneId || '').trim();
    if (!id) return;
    const meta = agentBoardByPane.get(id);
    if (!meta || !meta.unread) return;
    if (!forceExplicit) {
      if (typeof document !== 'undefined') {
        if (document.visibilityState && document.visibilityState !== 'visible') return;
        if (typeof document.hasFocus === 'function' && !document.hasFocus()) return;
      }
    }
    sendAgentBoardAction(id, 'seen', meta.latest_user_id || '');
  }

  function bindDirectoryLongPress(element, handler) {
    if (!element || typeof handler !== 'function') return;
    let timer = 0;
    let startX = 0;
    let startY = 0;
    let suppressClick = false;
    const clear = () => {
      if (timer) clearTimeout(timer);
      timer = 0;
    };
    element.addEventListener('pointerdown', event => {
      if (event.button != null && event.button !== 0) return;
      // Mouse already has right-click; long-press on mouse was a common
      // accidental menu open while selecting Workspace / Agent rows.
      if (event.pointerType === 'mouse') return;
      startX = event.clientX;
      startY = event.clientY;
      clear();
      timer = setTimeout(() => {
        timer = 0;
        suppressClick = true;
        handler(event);
      }, 650);
    });
    element.addEventListener('pointermove', event => {
      if (Math.abs(event.clientX - startX) > 8 || Math.abs(event.clientY - startY) > 8) clear();
    }, { passive: true });
    ['pointerup', 'pointercancel', 'lostpointercapture'].forEach(type => {
      element.addEventListener(type, clear, { passive: true });
    });
    element.addEventListener('click', event => {
      if (!suppressClick) return;
      suppressClick = false;
      event.preventDefault();
      event.stopImmediatePropagation();
    }, true);
  }

  function directoryWorkspaceFromPane(pane) {
    const identity = directoryWorkspaceIdentity(pane || {});
    const group = (herdrGroups || []).find(item => {
      const session = String(item && (item.runtime_session || item.session_name) || '');
      return session === identity.session && String(item && item.id || '') === identity.workspaceId;
    });
    return {
      key: identity.key,
      id: identity.workspaceId || identity.cwd,
      workspaceId: identity.workspaceId,
      runtimeSession: identity.session,
      cwd: identity.cwd,
      name: directoryWorkspaceName(group || pane, identity.cwd, identity.workspaceId),
      label: String((group && group.label) || (pane && pane.workspace_label) || identity.workspaceId),
    };
  }

  function workspaceDialogTarget(workspace) {
    return {
      id: workspace.workspaceId || workspace.id,
      label: workspace.name || workspace.label || workspace.workspaceId || workspace.id,
      cwd: workspace.cwd,
    };
  }

  function ensureDirectoryCollapsedWorkspaces() {
    if (directoryCollapsedWorkspaceKeys) return directoryCollapsedWorkspaceKeys;
    let values = [];
    try {
      const parsed = JSON.parse(localStorage.getItem(HERDR_COLLAPSED_WORKSPACES_KEY) || '[]');
      if (Array.isArray(parsed)) values = parsed;
    } catch (_) {}
    directoryCollapsedWorkspaceKeys = new Set(
      values.map(value => String(value || '')).filter(Boolean).slice(-256)
    );
    return directoryCollapsedWorkspaceKeys;
  }

  function isDirectoryWorkspaceCollapsed(workspace) {
    return !!(
      workspace
      && workspace.key
      && ensureDirectoryCollapsedWorkspaces().has(String(workspace.key))
    );
  }

  function setDirectoryWorkspaceCollapsed(workspace, collapsed) {
    if (!workspace || !workspace.key) return;
    const values = ensureDirectoryCollapsedWorkspaces();
    if (collapsed) values.add(String(workspace.key));
    else values.delete(String(workspace.key));
    try {
      localStorage.setItem(
        HERDR_COLLAPSED_WORKSPACES_KEY,
        JSON.stringify(Array.from(values).slice(-256))
      );
    } catch (_) {}
    lastPickerSig = '';
    renderPicker(true);
  }

  function selectedDirectoryWorkspace(workspaces) {
    const list = Array.isArray(workspaces) ? workspaces : [];
    if (directorySelectedWorkspaceKey) {
      const selected = list.find(workspace => workspace.key === directorySelectedWorkspaceKey);
      if (selected) return selected;
    }
    if (claudeTarget) {
      const targetKey = directoryWorkspaceIdentity(claudeTarget).key;
      return list.find(workspace => workspace.key === targetKey) || null;
    }
    return null;
  }

  function isDirectoryWorkspaceSelected(workspace) {
    if (!workspace) return false;
    if (directorySelectedWorkspaceKey) return workspace.key === directorySelectedWorkspaceKey;
    if (!claudeTarget) return false;
    return workspace.key === directoryWorkspaceIdentity(claudeTarget).key;
  }

  function markDirectoryWorkspaceSelected(workspace) {
    directorySelectedWorkspaceKey = workspace && workspace.key ? workspace.key : '';
    syncActivityIndicatorMonitors();
    const picker = herdrClaudeEls.picker;
    if (!picker) return;
    picker.querySelectorAll('.rd-space[data-workspace-key]').forEach(node => {
      const selected = !!directorySelectedWorkspaceKey
        && String(node.dataset.workspaceKey || '') === directorySelectedWorkspaceKey;
      node.classList.toggle('is-selected', selected);
      if (selected) node.setAttribute('aria-current', 'true');
      else node.removeAttribute('aria-current');
    });
    const menuButton = picker.querySelector('.rd-workspace-footer-menu');
    if (menuButton) {
      menuButton.disabled = !directorySelectedWorkspaceKey;
      menuButton.title = workspace ? ('Workspace menu: ' + workspace.name) : '先选择 Workspace';
    }
  }

  function showDirectoryWorkspaceWithoutPanes(workspace) {
    activeDirectorySession = String(
      (workspace && (workspace.runtimeSession || workspace.runtime_session))
      || activeDirectorySession
      || ''
    );
    bottomWorkspaceId = String(
      (workspace && (workspace.workspaceId || workspace.workspace_id || workspace.id)) || ''
    );
    bottomSessionName = activeDirectorySession;
    claudeForcePicker = true;
    enterPickerMode(true);
    syncDirectorySelection();
    syncHeader();
    if (herdrDesktopDirectoryEmpty) {
      const title = herdrDesktopDirectoryEmpty.querySelector('strong');
      const detail = herdrDesktopDirectoryEmpty.querySelector('span');
      if (title) title.textContent = (workspace && workspace.name) || 'Workspace';
      if (detail) detail.textContent = '此 Workspace 暂无可打开的 Pane';
    }
  }

  function closeWorkspaceContextMenu(restoreFocus) {
    const hadMenu = !!workspaceContextMenu;
    if (workspaceContextMenuCleanup) workspaceContextMenuCleanup();
    workspaceContextMenuCleanup = null;
    if (workspaceContextMenu && workspaceContextMenu.parentNode) {
      workspaceContextMenu.parentNode.removeChild(workspaceContextMenu);
    }
    workspaceContextMenu = null;
    const trigger = workspaceContextMenuTrigger;
    workspaceContextMenuTrigger = null;
    if (restoreFocus && trigger && trigger.isConnected) {
      try { trigger.focus({ preventScroll: true }); } catch (_) { trigger.focus(); }
    }
    if (hadMenu && directoryRenderPendingWhileMenu) {
      const force = directoryRenderForceAfterMenu;
      directoryRenderPendingWhileMenu = false;
      directoryRenderForceAfterMenu = false;
      setTimeout(() => renderDirectoryPage(force), 0);
    }
  }

  async function copyTextToClipboard(value, okMessage) {
    const text = String(value || '').trim();
    if (!text) {
      toast('没有可复制的路径', true);
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      toast(okMessage || '已复制路径');
    } catch (_) {
      toast('复制失败', true);
    }
  }

  async function copyWorkspacePath(value, okMessage) {
    return copyTextToClipboard(shareableCopyPath(value), okMessage);
  }

  function addWorkspaceMenuItem(menu, label, action, options) {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'rd-workspace-menu-item' + (options && options.danger ? ' is-danger' : '');
    item.setAttribute('role', 'menuitem');
    item.textContent = label;
    item.addEventListener('click', event => {
      event.preventDefault();
      event.stopPropagation();
      closeWorkspaceContextMenu(false);
      action();
    });
    menu.appendChild(item);
    return item;
  }

  function addWorkspaceMenuSeparator(menu) {
    const separator = document.createElement('div');
    separator.className = 'rd-workspace-menu-separator';
    separator.setAttribute('role', 'separator');
    menu.appendChild(separator);
  }

  function openNewTabForWorkspace(workspace) {
    if (!workspace) return;
    createTargetSession = workspace.runtimeSession || activeDirectorySession
      || herdrPrimarySession || createTargetSession;
    createTargetWorkspaceId = workspace.workspaceId || workspace.id || '';
    pickerSelectedWorkspaceId = createTargetWorkspaceId;
    pickerSelectedSessionForWs = createTargetSession;
    openCreateDialog('agent', { cwd: workspace.cwd, name: workspace.name || workspace.label });
  }

  function worktreeDialogElement(id) {
    return document.getElementById(id);
  }

  function setWorktreeDialogStatus(message, isError) {
    const status = worktreeDialogElement('rd-worktree-status');
    if (!status) return;
    status.textContent = String(message || '');
    status.classList.toggle('is-error', !!isError);
  }

  function setWorktreeDialogBusy(busy) {
    const state = worktreeDialogState;
    if (state) state.busy = !!busy;
    const confirm = worktreeDialogElement('rd-worktree-confirm');
    const cancel = worktreeDialogElement('rd-worktree-cancel');
    if (confirm) {
      confirm.disabled = !!busy
        || !state
        || !state.payload
        || (state.mode === 'open' && !state.selectedPath);
    }
    if (cancel) cancel.disabled = !!busy;
  }

  function worktreeDialogSourceText(workspace, payload) {
    const source = (payload && payload.source) || {};
    const repo = String(source.repo_name || (workspace && workspace.name) || 'Workspace');
    const branch = String((workspace && workspace.branch) || 'branch unknown');
    return repo + ' · ' + branch + ' · ' + String(source.repo_root || (workspace && workspace.cwd) || '');
  }

  function renderOpenWorktreeOptions() {
    const state = worktreeDialogState;
    const list = worktreeDialogElement('rd-worktree-list');
    const count = worktreeDialogElement('rd-worktree-count');
    const filter = worktreeDialogElement('rd-worktree-filter');
    if (!state || state.mode !== 'open' || !list) return;
    const items = worktreeDialogItems(state.payload, filter && filter.value);
    if (count) count.textContent = items.length + (items.length === 1 ? ' checkout' : ' checkouts');
    list.innerHTML = '';
    if (!items.length) {
      const empty = document.createElement('div');
      empty.className = 'rd-worktree-empty';
      empty.textContent = '没有匹配的 worktree';
      list.appendChild(empty);
      if (state.selectedPath) state.selectedPath = '';
      setWorktreeDialogBusy(state.busy);
      return;
    }
    if (!items.some(item => String(item.path || '') === state.selectedPath && item.can_open)) {
      const preferred = items.find(item => item.can_open && !item.open_workspace_id)
        || items.find(item => item.can_open)
        || null;
      state.selectedPath = preferred ? String(preferred.path || '') : '';
    }
    items.forEach(item => {
      const path = String(item.path || '');
      const option = document.createElement('button');
      option.type = 'button';
      option.className = 'rd-worktree-option'
        + (path === state.selectedPath ? ' is-selected' : '');
      option.dataset.worktreePath = path;
      option.setAttribute('role', 'option');
      option.setAttribute('aria-selected', path === state.selectedPath ? 'true' : 'false');
      option.disabled = !item.can_open;
      const copy = document.createElement('span');
      copy.className = 'rd-worktree-option-copy';
      const branch = document.createElement('span');
      branch.className = 'rd-worktree-option-branch';
      branch.textContent = String(item.branch || item.label || 'detached');
      const checkout = document.createElement('span');
      checkout.className = 'rd-worktree-option-path';
      checkout.textContent = path;
      checkout.title = path;
      copy.appendChild(branch);
      copy.appendChild(checkout);
      const status = document.createElement('span');
      status.className = 'rd-worktree-option-state';
      status.textContent = item.open_workspace_id ? 'open' : (item.can_open ? 'ready' : 'unavailable');
      option.appendChild(copy);
      option.appendChild(status);
      option.addEventListener('click', () => {
        if (!item.can_open || !worktreeDialogState) return;
        worktreeDialogState.selectedPath = path;
        renderOpenWorktreeOptions();
      });
      option.addEventListener('dblclick', () => {
        if (item.can_open) confirmWorktreeDialog();
      });
      list.appendChild(option);
    });
    setWorktreeDialogBusy(state.busy);
  }

  function fillCreateWorktreeForm(workspace, payload) {
    const defaults = worktreeCreateDefaults(workspace, payload, new Date());
    const values = {
      'rd-worktree-branch': defaults.branch,
      'rd-worktree-base': defaults.base,
      'rd-worktree-path': defaults.path,
      'rd-worktree-label': defaults.label,
    };
    Object.entries(values).forEach(([id, value]) => {
      const input = worktreeDialogElement(id);
      if (input) input.value = value;
    });
  }

  function closeWorktreeDialog() {
    const modal = worktreeDialogElement('rd-worktree-modal');
    worktreeDialogRequestSeq += 1;
    worktreeDialogState = null;
    if (modal) {
      modal.classList.remove('show');
      modal.setAttribute('aria-hidden', 'true');
    }
    setWorktreeDialogStatus('', false);
  }

  async function openWorktreeDialog(workspace, mode) {
    if (!workspace || !workspace.workspaceId || !workspace.runtimeSession) {
      toast('请选择可用的 Workspace', true);
      return;
    }
    const selectedMode = mode === 'create' ? 'create' : 'open';
    const modal = worktreeDialogElement('rd-worktree-modal');
    const title = worktreeDialogElement('rd-worktree-title');
    const source = worktreeDialogElement('rd-worktree-source');
    const create = worktreeDialogElement('rd-worktree-create');
    const open = worktreeDialogElement('rd-worktree-open');
    const confirm = worktreeDialogElement('rd-worktree-confirm');
    const filter = worktreeDialogElement('rd-worktree-filter');
    if (!modal) return;
    const requestId = ++worktreeDialogRequestSeq;
    worktreeDialogState = {
      mode: selectedMode,
      workspace: workspace,
      payload: null,
      selectedPath: '',
      busy: false,
      requestId: requestId,
    };
    if (title) title.textContent = selectedMode === 'create' ? 'new worktree' : 'open worktree';
    if (source) source.textContent = workspace.name + ' · 正在读取 worktrees…';
    if (create) create.hidden = selectedMode !== 'create';
    if (open) open.hidden = selectedMode !== 'open';
    if (confirm) confirm.textContent = selectedMode === 'create' ? '↵ create' : '↵ open';
    if (filter) filter.value = '';
    setWorktreeDialogStatus('正在读取 Herdr worktree registry…', false);
    modal.setAttribute('aria-hidden', 'false');
    modal.classList.add('show');
    setWorktreeDialogBusy(true);
    try {
      const query = new URLSearchParams({
        runtime: runtimeForSession(workspace.runtimeSession),
        runtime_session: workspace.runtimeSession,
        workspace_id: workspace.workspaceId,
      });
      const payload = await rtFetch('/worktrees?' + query.toString());
      if (!worktreeDialogState || worktreeDialogState.requestId !== requestId) return;
      worktreeDialogState.payload = payload;
      if (source) source.textContent = worktreeDialogSourceText(workspace, payload);
      if (selectedMode === 'create') fillCreateWorktreeForm(workspace, payload);
      else renderOpenWorktreeOptions();
      setWorktreeDialogStatus('', false);
      setWorktreeDialogBusy(false);
      const focusTarget = selectedMode === 'create'
        ? worktreeDialogElement('rd-worktree-branch')
        : filter;
      if (focusTarget) setTimeout(() => focusTarget.focus(), 0);
    } catch (error) {
      if (!worktreeDialogState || worktreeDialogState.requestId !== requestId) return;
      setWorktreeDialogBusy(false);
      const confirmButton = worktreeDialogElement('rd-worktree-confirm');
      if (confirmButton) confirmButton.disabled = true;
      if (source) source.textContent = workspace.name + ' · 无法读取仓库';
      setWorktreeDialogStatus(worktreeFailureMessage(error), true);
    }
  }

  async function openCreatedWorktreeResult(result, state) {
    const workspaceId = String((result && result.workspace && result.workspace.workspace_id) || '');
    const runtimeSession = String((result && result.runtime_session) || state.workspace.runtimeSession || '');
    if (workspaceId && runtimeSession) {
      activeDirectorySession = runtimeSession;
      directorySelectedWorkspaceKey = groupKey(runtimeSession, workspaceId);
    }
    lastPickerSig = '';
    await loadSnapshot({ forceRender: true });
    if (!workspaceId || !runtimeSession) return;
    const opened = directoryFilteredModel().workspaces.find(workspace => (
      workspace.runtimeSession === runtimeSession
      && String(workspace.workspaceId || '') === workspaceId
    ));
    if (opened) selectDirectoryWorkspace(opened);
  }

  function worktreeFailureMessage(error) {
    const detail = String((error && error.message) || 'Network Error');
    if (/not an owned repository checkout/i.test(detail)) return '这个 Workspace 不是项目仓库。请先进入 ~/study/repos 下的具体项目（或它的 worktree）再创建分支；不能从 study 总目录创建。';
    if (/already exists|already checked out/i.test(detail)) return '分支或目录已经存在。请换一个新分支名和目录，或使用“Open worktree…”打开已有 checkout。';
    if (/not a valid (object|reference)|invalid reference|ambiguous argument.*HEAD|unborn/i.test(detail)) return 'Base 分支或提交不存在。请填写当前仓库已有的分支；新仓库需要先有一次提交。';
    if (/outcome is unknown/i.test(detail)) return '连接中断，创建结果尚未确认。请先刷新 worktree 列表核对，避免重复创建。';
    return detail;
  }

  async function confirmWorktreeDialog() {
    const state = worktreeDialogState;
    if (!state || !state.payload || state.busy) return;
    let path = '';
    let label = '';
    let endpoint = '/worktrees/open';
    let body;
    if (state.mode === 'create') {
      const branch = String((worktreeDialogElement('rd-worktree-branch') || {}).value || '').trim();
      const base = String((worktreeDialogElement('rd-worktree-base') || {}).value || '').trim();
      path = String((worktreeDialogElement('rd-worktree-path') || {}).value || '').trim();
      label = String((worktreeDialogElement('rd-worktree-label') || {}).value || '').trim();
      if (!branch || !base || !path || !label) {
        setWorktreeDialogStatus('Branch、Base、Path 和 Workspace label 都不能为空', true);
        return;
      }
      if ((state.payload.worktrees || []).some(item => String(item.branch || '').replace(/^refs\/heads\//, '') === branch || item.path === path)) {
        setWorktreeDialogStatus('这个分支或目录已在 worktree 列表中，请改名或打开已有 checkout。', true);
        return;
      }
      endpoint = '/worktrees';
      body = {
        runtime: runtimeForSession(state.workspace.runtimeSession),
        runtime_session: state.workspace.runtimeSession,
        workspace_id: state.workspace.workspaceId,
        branch: branch,
        base: base,
        path: path,
        label: label,
      };
    } else {
      const item = (state.payload.worktrees || []).find(
        value => String((value && value.path) || '') === state.selectedPath
      );
      if (!item || !item.can_open) {
        setWorktreeDialogStatus('请选择可以打开的 worktree', true);
        return;
      }
      path = String(item.path || '');
      label = String(item.label || item.branch || path.split('/').pop() || 'worktree').slice(0, 80);
      body = {
        runtime: runtimeForSession(state.workspace.runtimeSession),
        runtime_session: state.workspace.runtimeSession,
        workspace_id: state.workspace.workspaceId,
        path: path,
        label: label,
      };
    }
    setWorktreeDialogBusy(true);
    setWorktreeDialogStatus(state.mode === 'create' ? '正在创建 worktree…' : '正在打开 worktree…', false);
    try {
      const result = await rtFetch(endpoint, {
        method: 'POST',
        body: JSON.stringify(body),
      });
      const alreadyOpen = !!result.already_open;
      closeWorktreeDialog();
      toast(alreadyOpen ? 'worktree 已打开，已切换 Workspace' : (state.mode === 'create' ? 'worktree 已创建' : 'worktree 已打开'));
      await openCreatedWorktreeResult(result, state);
    } catch (error) {
      if (worktreeDialogState !== state) return;
      setWorktreeDialogBusy(false);
      setWorktreeDialogStatus(worktreeFailureMessage(error), true);
    }
  }

  function openWorkspaceContextMenu(workspace, trigger, point, pane) {
    if (!workspace || !trigger) return;
    closeWorkspaceContextMenu(false);
    markDirectoryWorkspaceSelected(workspace);
    const menu = document.createElement('div');
    menu.className = 'rd-workspace-menu';
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', (pane ? 'Agent' : 'Workspace') + ' actions');
    addWorkspaceMenuItem(menu, 'New tab', () => openNewTabForWorkspace(workspace));
    addWorkspaceMenuItem(menu, 'Rename', () => {
      if (pane) openRenameAgentDialog(pane);
      else openRenameWorkspaceDialog(workspace.runtimeSession, workspaceDialogTarget(workspace));
    });
    addWorkspaceMenuItem(menu, 'Copy path', () => {
      copyTextToClipboard(shareableHerdrLocation(workspace, pane), '已复制 Herdr 路径');
    });
    if (!pane) {
      addWorkspaceMenuSeparator(menu);
      addWorkspaceMenuItem(menu, 'New worktree', () => openWorktreeDialog(workspace, 'create'));
      addWorkspaceMenuItem(menu, 'Open worktree…', () => openWorktreeDialog(workspace, 'open'));
      if (workspace.hasWorktreeChildren) {
        addWorkspaceMenuItem(
          menu,
          isDirectoryWorkspaceCollapsed(workspace) ? 'Expand' : 'Collapse',
          () => setDirectoryWorkspaceCollapsed(
            workspace,
            !isDirectoryWorkspaceCollapsed(workspace)
          )
        );
      }
      addWorkspaceMenuSeparator(menu);
    }
    addWorkspaceMenuItem(menu, 'Close', () => {
      if (pane) closeAgentDialog(pane);
      else closeWorkspaceDialog(workspace.runtimeSession, workspaceDialogTarget(workspace));
    }, { danger: true });
    document.body.appendChild(menu);
    workspaceContextMenu = menu;
    workspaceContextMenuTrigger = trigger;

    const anchor = trigger.getBoundingClientRect();
    const wantedX = point && Number.isFinite(point.x) ? point.x : anchor.left;
    const wantedY = point && Number.isFinite(point.y) ? point.y : anchor.bottom + 4;
    const bounds = menu.getBoundingClientRect();
    const maxX = Math.max(8, Number(window.innerWidth || 0) - bounds.width - 8);
    const maxY = Math.max(8, Number(window.innerHeight || 0) - bounds.height - 8);
    menu.style.left = Math.max(8, Math.min(wantedX, maxX)) + 'px';
    menu.style.top = Math.max(8, Math.min(wantedY, maxY)) + 'px';

    const onOutside = event => {
      if (!menu.contains(event.target)) closeWorkspaceContextMenu(false);
    };
    const onKey = event => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeWorkspaceContextMenu(true);
        return;
      }
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
      const items = Array.from(menu.querySelectorAll('[role="menuitem"]'));
      if (!items.length) return;
      event.preventDefault();
      const current = items.indexOf(document.activeElement);
      const delta = event.key === 'ArrowDown' ? 1 : -1;
      items[(current + delta + items.length) % items.length].focus();
    };
    const onViewport = () => closeWorkspaceContextMenu(false);
    const bindOutside = () => document.addEventListener('pointerdown', onOutside, true);
    const outsideTimer = setTimeout(bindOutside, 0);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', onViewport, { passive: true });
    window.addEventListener('scroll', onViewport, { passive: true, capture: true });
    workspaceContextMenuCleanup = () => {
      clearTimeout(outsideTimer);
      document.removeEventListener('pointerdown', onOutside, true);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', onViewport);
      window.removeEventListener('scroll', onViewport, true);
    };
    const first = menu.querySelector('[role="menuitem"]');
    if (first) first.focus();
  }

  function bindDirectoryPaneAction(element, pane) {
    const openMenu = event => {
      const workspace = directoryWorkspaceFromPane(pane);
      const point = event && Number.isFinite(event.clientX) && Number.isFinite(event.clientY)
        ? { x: event.clientX, y: event.clientY }
        : null;
      openWorkspaceContextMenu(workspace, element, point, pane);
    };
    bindDirectoryLongPress(element, openMenu);
    element.addEventListener('contextmenu', event => {
      event.preventDefault();
      event.stopPropagation();
      openMenu(event);
    });
    element.addEventListener('keydown', event => {
      if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
        event.preventDefault();
        openMenu(null);
      } else if ((event.key === 'Enter' || event.key === ' ') && event.target === element) {
        event.preventDefault();
        activate();
      }
    });
    const activate = () => {
      markDirectoryWorkspaceSelected(directoryWorkspaceFromPane(pane));
      recordPaneInteractionImmediately(String(pane.id || ''), Date.now());
      markBoardPaneSeen(String(pane.id || ''), true);
      selectHerdrPane(pane);
    };
    element.addEventListener('click', event => {
      if (event.target && event.target.closest && event.target.closest('.rd-agent-op')) return;
      const coarse = !!(window.matchMedia && window.matchMedia('(pointer:coarse)').matches);
      const disposition = directoryClickDisposition(event.detail, coarse);
      if (disposition === 'activate') activate();
    });
  }

  function appendDirectoryBackendChips(root) {
    const chips = [
      ['all', '全部'],
      ['agy', 'AGY'],
      ['claude', 'Claude'],
      ['codex', 'Codex'],
      ['grok', 'Grok'],
      ['cursor', 'Cursor'],
      ['kimi', 'Kimi'],
      ['opencode', 'OpenCode'],
    ];
    chips.forEach(([value, label]) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'rd-backend-chip' + (directoryBackendFilter === value ? ' is-active' : '');
      button.dataset.backendFilter = value;
      button.textContent = label;
      button.setAttribute('aria-pressed', directoryBackendFilter === value ? 'true' : 'false');
      button.addEventListener('click', () => {
        if (directoryBackendFilter === value) return;
        directoryBackendFilter = value;
        directoryAgentsExpanded = false;
        writeDirectoryBackendFilter(value);
        lastPickerSig = '';
        renderPicker(true);
      });
      root.appendChild(button);
    });
  }

  function appendDirectoryNewMenu(root) {
    const wrap = document.createElement('div');
    wrap.className = 'rd-new-wrap';
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'rd-new-btn';
    button.id = 'rd-new-btn';
    button.textContent = '新建 ▾';
    button.setAttribute('aria-haspopup', 'menu');
    button.setAttribute('aria-expanded', 'false');
    const menu = document.createElement('div');
    menu.className = 'rd-new-menu';
    menu.setAttribute('role', 'menu');
    menu.hidden = true;
    const closeMenu = () => {
      menu.hidden = true;
      button.setAttribute('aria-expanded', 'false');
    };
    const addItem = (label, action) => {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'rd-new-menu-item';
      item.setAttribute('role', 'menuitem');
      item.textContent = label;
      item.addEventListener('click', () => {
        closeMenu();
        action();
      });
      menu.appendChild(item);
    };
    addItem('新窗口（Agent）', () => {
      createTargetSession = activeDirectorySession
        || herdrPrimarySession
        || createTargetSession
        || 'remote-code';
      createTargetWorkspaceId = '';
      openCreateDialog('agent');
    });
    addItem('新建 Workspace', () => {
      createTargetSession = activeDirectorySession
        || herdrPrimarySession
        || createTargetSession
        || 'remote-code';
      createTargetWorkspaceId = '';
      openCreateDialog('workspace');
    });
    addItem('新建 Session', () => openCreateSessionDialog());
    button.addEventListener('click', () => {
      const open = menu.hidden;
      menu.hidden = !open;
      button.setAttribute('aria-expanded', open ? 'true' : 'false');
      if (open) {
        setTimeout(() => {
          document.addEventListener('pointerdown', event => {
            if (!wrap.contains(event.target)) closeMenu();
          }, { capture: true, once: true });
        }, 0);
      }
    });
    wrap.addEventListener('keydown', event => {
      if (event.key === 'Escape') {
        closeMenu();
        button.focus();
      }
    });
    wrap.appendChild(button);
    wrap.appendChild(menu);
    root.appendChild(wrap);
  }

  function appendDirectoryUsageCards(root) {
    const grid = document.createElement('div');
    grid.className = 'rd-usage-grid';
    [
      ['agy', 'AGY'],
      ['claude', 'Claude'],
      ['codex', 'Codex'],
    ].forEach(([tool, label]) => {
      const card = document.createElement('div');
      card.className = 'rd-usage-card';
      const head = document.createElement('div');
      head.className = 'rd-usage-card-head';
      const name = document.createElement('span');
      name.textContent = label;
      const query = document.createElement('button');
      query.type = 'button';
      query.className = 'rd-usage-query';
      query.textContent = '查询';
      const body = document.createElement('div');
      body.className = 'rd-usage-result';
      body.textContent = '点查询刷新用量';
      query.addEventListener('click', () => {
        if (typeof fetchUsage === 'function') {
          fetchUsage(tool, body);
          return;
        }
        body.className = 'rd-usage-result error';
        body.textContent = '用量查询暂不可用';
      });
      head.appendChild(name);
      head.appendChild(query);
      card.appendChild(head);
      card.appendChild(body);
      grid.appendChild(card);
    });
    root.appendChild(grid);
  }

  function selectDirectoryWorkspace(workspace) {
    if (!workspace) return;
    directorySessionEntrySeq += 1;
    markDirectoryWorkspaceSelected(workspace);
    const memoryKey = workspacePaneMemoryKey(workspace);
    const targets = ensureWorkspacePaneTargetsLoaded();
    const rememberedPaneId = memoryKey ? String(targets.get(memoryKey) || '') : '';
    const target = workspaceOpenTarget(workspace, herdrGroups, rememberedPaneId);
    if (!target) {
      showDirectoryWorkspaceWithoutPanes(workspace);
      return;
    }
    if (memoryKey && rememberedPaneId && String(target.pane.id || '') !== rememberedPaneId) {
      targets.delete(memoryKey);
      persistWorkspacePaneTargets();
    }
    recordPaneInteractionImmediately(String(target.pane.id || ''), Date.now());
    selectHerdrPane(target.pane);
  }

  function appendDirectorySpace(root, workspace, options) {
    const opts = options || {};
    const isLastChild = !!opts.isLastChild;
    const session = directorySession(workspace.runtimeSession);
    const card = document.createElement('section');
    card.className = 'rd-space ' + workspace.state
      + (session && session.running === false ? ' is-stopped' : '')
      + (workspace.panes.length ? '' : ' is-empty')
      + (workspace.parentKey ? ' is-worktree-child' : '')
      + (workspace.parentKey && isLastChild ? ' is-worktree-last' : '')
      + (workspace.hasWorktreeChildren ? ' has-worktree-children' : '')
      + (isDirectoryWorkspaceCollapsed(workspace) ? ' is-collapsed' : '')
      + (isDirectoryWorkspaceSelected(workspace) ? ' is-selected' : '');
    card.dataset.cwd = workspace.cwd;
    card.dataset.workspaceKey = workspace.key;
    card.dataset.runtimeSession = workspace.runtimeSession;
    if (workspace.parentKey) card.dataset.parentWorkspaceKey = workspace.parentKey;
    if (card.classList.contains('is-selected')) card.setAttribute('aria-current', 'true');

    const head = document.createElement('div');
    head.className = 'rd-space-head';
    const select = document.createElement('button');
    select.type = 'button';
    select.className = 'rd-space-select';
    select.setAttribute('aria-label', '打开 Workspace ' + workspace.name);
    // Herdr TUI uses box-drawing under the parent: ├ / └ then the status dot.
    if (workspace.parentKey) {
      const tree = document.createElement('span');
      tree.className = 'rd-space-tree' + (isLastChild ? ' is-last' : '');
      tree.setAttribute('aria-hidden', 'true');
      tree.textContent = isLastChild ? '└' : '├';
      select.appendChild(tree);
    }
    const dot = document.createElement('span');
    dot.className = 'rd-space-dot ' + workspace.state;
    dot.setAttribute('aria-hidden', 'true');
    const copy = document.createElement('span');
    copy.className = 'rd-space-copy';
    const name = document.createElement('span');
    name.className = 'rd-space-name';
    name.textContent = workspace.name;
    const branch = document.createElement('span');
    branch.className = 'rd-space-branch' + (workspace.branch ? '' : ' is-path-fallback');
    branch.textContent = workspace.branch || directoryShortPath(workspace.cwd, true);
    copy.appendChild(name);
    copy.appendChild(branch);
    select.appendChild(dot);
    select.appendChild(copy);
    bindDirectoryLongPress(select, event => {
      openWorkspaceContextMenu(
        workspace,
        select,
        { x: event.clientX, y: event.clientY },
        null
      );
    });
    select.addEventListener('click', event => {
      const coarse = !!(window.matchMedia && window.matchMedia('(pointer:coarse)').matches);
      const disposition = directoryClickDisposition(event.detail, coarse);
      if (disposition === 'activate') selectDirectoryWorkspace(workspace);
    });
    select.addEventListener('keydown', event => {
      if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
        event.preventDefault();
        openWorkspaceContextMenu(workspace, select, null, null);
      }
    });
    // Trailing chevron only when the parent owns linked worktrees (Herdr TUI layout).
    head.appendChild(select);
    if (workspace.hasWorktreeChildren) {
      const collapse = document.createElement('button');
      collapse.type = 'button';
      collapse.className = 'rd-space-collapse';
      collapse.textContent = isDirectoryWorkspaceCollapsed(workspace) ? '▸' : '▾';
      collapse.setAttribute(
        'aria-label',
        (isDirectoryWorkspaceCollapsed(workspace) ? '展开 Worktrees ' : '收起 Worktrees ') + workspace.name
      );
      collapse.setAttribute(
        'aria-expanded',
        isDirectoryWorkspaceCollapsed(workspace) ? 'false' : 'true'
      );
      collapse.addEventListener('click', event => {
        event.stopPropagation();
        setDirectoryWorkspaceCollapsed(workspace, !isDirectoryWorkspaceCollapsed(workspace));
      });
      head.appendChild(collapse);
    }
    card.appendChild(head);
    head.title = workspace.cwd + (workspace.runtimeSession ? ' · ' + workspace.runtimeSession : '');
    card.addEventListener('contextmenu', event => {
      if (event.target && event.target.closest && event.target.closest('.rd-agent-row')) return;
      event.preventDefault();
      event.stopPropagation();
      openWorkspaceContextMenu(
        workspace,
        select,
        { x: event.clientX, y: event.clientY },
        null
      );
    });
    root.appendChild(card);
  }

  function appendWorkspaceRailFooter(root, workspaces) {
    const footer = document.createElement('div');
    footer.className = 'rd-workspace-footer';
    const newButton = document.createElement('button');
    newButton.type = 'button';
    newButton.className = 'rd-workspace-footer-action rd-workspace-footer-new';
    newButton.textContent = 'New';
    newButton.addEventListener('click', () => {
      const topNew = document.getElementById('rd-new-btn');
      if (topNew) topNew.click();
    });
    const menuButton = document.createElement('button');
    menuButton.type = 'button';
    menuButton.className = 'rd-workspace-footer-action rd-workspace-footer-menu';
    menuButton.textContent = 'Menu';
    menuButton.setAttribute('aria-haspopup', 'menu');
    const selected = selectedDirectoryWorkspace(workspaces);
    menuButton.disabled = !selected;
    menuButton.title = selected ? ('Workspace menu: ' + selected.name) : '先选择 Workspace';
    menuButton.addEventListener('click', () => {
      const workspace = selectedDirectoryWorkspace(workspaces);
      if (workspace) openWorkspaceContextMenu(workspace, menuButton, null, null);
    });
    footer.appendChild(newButton);
    footer.appendChild(menuButton);
    root.appendChild(footer);
  }

  function buildDirectoryBoardRow(item) {
    const { workspace, pane, state, meta, bucket, unread, pinned } = item;
    const backend = paneBackend(pane);
    const restoreError = directoryRestoreError(pane, 52);
    const visualState = bucket === 'needs_attention'
      ? 'blocked'
      : (bucket === 'working' ? 'working' : (unread ? 'done' : 'idle'));
    const row = document.createElement('div');
    row.setAttribute('role', 'button');
    row.tabIndex = 0;
    row.className = 'rd-agent-row ' + visualState
      + (claudeTarget && claudeTarget.id === pane.id ? ' is-active' : '')
      + (unread ? ' is-unread' : '')
      + (pinned ? ' is-pinned' : '')
      + (bucket === 'idle_hidden' ? ' is-idle-hidden' : '')
      + (restoreError ? ' has-restore-error' : '');
    row.dataset.paneId = pane.id;
    row.dataset.agent = backend;
    row.dataset.boardBucket = bucket;
    row.title = workspace.name + ' · ' + paneLabel(pane) + ' (' + backend + ')';

    const mark = document.createElement('span');
    mark.className = 'rd-agent-mark ' + visualState;
    mark.textContent = visualState === 'blocked'
      ? '!'
      : (visualState === 'working' || visualState === 'done' ? '●' : (pinned ? '★' : '○'));

    const main = document.createElement('span');
    main.className = 'rd-agent-main';

    const title = document.createElement('span');
    title.className = 'rd-agent-title';
    const spaceSpan = document.createElement('span');
    spaceSpan.className = 'rd-agent-space';
    const rawPaneName = paneLabel(pane);
    const showPaneSuffix = rawPaneName && rawPaneName !== '1' && rawPaneName !== workspace.name;
    spaceSpan.textContent = showPaneSuffix ? (workspace.name + ' · ' + rawPaneName) : workspace.name;
    const cliTag = document.createElement('span');
    cliTag.className = 'rd-agent-cli';
    cliTag.textContent = backend;
    title.appendChild(spaceSpan);
    title.appendChild(cliTag);

    const taskLine = document.createElement('span');
    taskLine.className = 'rd-agent-task';
    const liveStepsEntry = transcriptStepsByPane.get(String(pane.id || '')) || null;
    const liveSteps = summarizeLiveSteps(liveStepsEntry && liveStepsEntry.steps);
    const taskSummary = String((meta && meta.task_summary) || '').trim()
      || directoryTerminalTitle(pane, 42)
      || '等待新任务';
    taskLine.textContent = taskSummary;
    taskLine.title = taskSummary;

    const sub = document.createElement('span');
    sub.className = 'rd-agent-sub';
    let statusText = pane.launch_pending && !restoreError ? '启动中' : '';
    if (restoreError) {
      statusText = '恢复失败';
    } else if (statusText) {
      // keep '启动中'
    } else if (bucket === 'needs_attention') {
      statusText = '等你确认';
    } else if (bucket === 'working') {
      const stepProg = (liveSteps.total ? (liveSteps.done + '/' + liveSteps.total + ' 步') : '')
        || String((meta && meta.step_progress) || '').trim();
      const activeStep = (liveSteps.active && liveSteps.active.title)
        || String((meta && meta.active_step) || '').trim();
      const parts = ['工作中'];
      if (meta && meta.has_active_queue) parts.push('队列中');
      if (stepProg) parts.push(stepProg);
      if (activeStep) parts.push(activeStep);
      statusText = parts.join(' · ');
    } else if (unread) {
      statusText = '刚完成 · 未看';
    } else if (pinned) {
      statusText = '已置顶 · 空闲';
    } else if (bucket === 'recent') {
      statusText = '已看';
    } else {
      statusText = '闲置';
    }
    sub.textContent = statusText;
    if (restoreError) {
      sub.title = 'Herdr 会话恢复失败：' + directoryRestoreError(pane, 240);
    }

    const aside = document.createElement('span');
    aside.className = 'rd-agent-aside';
    const time = document.createElement('span');
    time.className = 'rd-agent-time';
    const relTs = (meta && (meta.last_completed_at || meta.last_activity_at))
      ? Math.max(Number(meta.last_completed_at || 0), Number(meta.last_activity_at || 0))
      : 0;
    const timePane = relTs ? { ...pane, last_session_mtime: relTs, done_at: relTs } : pane;
    time.textContent = directoryRelativeTime(timePane, visualState);
    aside.appendChild(time);

    const ops = document.createElement('span');
    ops.className = 'rd-agent-ops';
    const pinBtn = document.createElement('button');
    pinBtn.type = 'button';
    pinBtn.className = 'rd-agent-op rd-agent-op-pin' + (pinned ? ' is-pinned' : '');
    pinBtn.title = pinned ? '取消置顶' : '置顶此会话';
    pinBtn.setAttribute('aria-label', pinned ? '取消置顶' : '置顶此会话');
    pinBtn.textContent = pinned ? '★' : '☆';
    pinBtn.addEventListener('click', event => {
      event.stopPropagation();
      event.preventDefault();
      sendAgentBoardAction(pane.id, pinned ? 'unpin' : 'pin', meta && meta.latest_user_id);
    });
    ops.appendChild(pinBtn);

    if (bucket !== 'working' && bucket !== 'needs_attention' && bucket !== 'idle_hidden') {
      const dismissBtn = document.createElement('button');
      dismissBtn.type = 'button';
      dismissBtn.className = 'rd-agent-op rd-agent-op-dismiss';
      dismissBtn.title = '收起到闲置会话';
      dismissBtn.setAttribute('aria-label', '收起到闲置会话');
      dismissBtn.textContent = '×';
      dismissBtn.addEventListener('click', event => {
        event.stopPropagation();
        event.preventDefault();
        sendAgentBoardAction(pane.id, 'dismiss', meta && meta.latest_user_id);
      });
      ops.appendChild(dismissBtn);
    }
    aside.appendChild(ops);

    main.appendChild(title);
    main.appendChild(taskLine);
    main.appendChild(sub);
    row.appendChild(mark);
    row.appendChild(main);
    row.appendChild(aside);
    bindDirectoryPaneAction(row, pane);
    return row;
  }

  function appendDirectoryAgentRows(root, workspaces, boardPartition) {
    const rows = computeDirectoryAgents(workspaces || []);
    const partition = boardPartition || partitionDirectoryBoardAgents(rows, agentBoardByPane, directoryAgentsExpanded);
    if (!rows.length) {
      const empty = document.createElement('div');
      empty.className = 'rd-agents-empty';
      empty.textContent = directoryBackendFilter === 'all'
        ? '暂无 Agent'
        : '没有匹配的 ' + directoryBackendFilter + ' Agent';
      root.appendChild(empty);
      return;
    }
    if (!partition.activeRows.length) {
      const empty = document.createElement('div');
      empty.className = 'rd-agents-empty';
      empty.textContent = '当前没有活跃或未验收任务';
      root.appendChild(empty);
    } else {
      partition.activeRows.forEach(item => {
        root.appendChild(buildDirectoryBoardRow(item));
      });
    }
    if (partition.hiddenRows.length) {
      if (directoryAgentsExpanded) {
        const divider = document.createElement('div');
        divider.className = 'rd-agents-divider';
        divider.textContent = '闲置会话（' + partition.hiddenRows.length + '）';
        root.appendChild(divider);
        partition.hiddenRows.forEach(item => {
          root.appendChild(buildDirectoryBoardRow(item));
        });
      }
      const more = document.createElement('button');
      more.type = 'button';
      more.className = 'rd-agents-more';
      more.textContent = directoryAgentsExpanded
        ? '收起闲置会话 ▴'
        : ('展开 ' + partition.hiddenRows.length + ' 个闲置会话 ▾');
      more.setAttribute('aria-expanded', directoryAgentsExpanded ? 'true' : 'false');
      more.addEventListener('click', () => {
        directoryAgentsExpanded = !directoryAgentsExpanded;
        lastPickerSig = '';
        renderPicker(true);
      });
      root.appendChild(more);
    }
  }

  function directoryPickerSignature() {
    const collapsedKey = Array.from(ensureDirectoryCollapsedWorkspaces()).sort().join(',');
    return snapshotSignature(herdrGroups, claudeTarget && claudeTarget.id, true)
      + '|rd-session:' + activeDirectorySession
      + '|rd-filter:' + directoryBackendFilter
      + '|rd-workspace:' + directorySelectedWorkspaceKey
      + '|rd-expanded:' + (directoryAgentsExpanded ? '1' : '0')
      + '|rd-board:' + agentBoardVersion
      + '|rd-collapsed:' + collapsedKey;
  }

  const DIRECTORY_FOCUSABLE_SELECTOR = [
    'a[href]',
    'button:not([disabled])',
    'summary',
    'input:not([disabled])',
    'select:not([disabled])',
    'textarea:not([disabled])',
    '[tabindex]:not([tabindex="-1"])',
  ].join(',');

  function directoryFocusKey(node) {
    if (!node || node.nodeType !== 1) return '';
    if (node.id) return 'id:' + node.id;
    if (node.dataset && node.dataset.paneId) {
      const kind = node.classList.contains('rd-agent-row')
        ? 'row'
        : (node.classList.contains('herdr-agent-main') ? 'legacy' : 'chip');
      return 'pane:' + kind + ':' + node.dataset.paneId;
    }
    if (node.dataset && node.dataset.backendFilter) {
      return 'backend:' + node.dataset.backendFilter;
    }
    if (node.classList.contains('rd-space-select')) {
      const space = node.closest('.rd-space[data-workspace-key]');
      if (space) return 'workspace:' + String(space.dataset.workspaceKey || '');
    }
    if (node.classList.contains('rd-space-collapse')) {
      const space = node.closest('.rd-space[data-workspace-key]');
      if (space) return 'workspace-collapse:' + String(space.dataset.workspaceKey || '');
    }
    if (node.classList.contains('rd-workspace-footer-new')) return 'workspace-footer:new';
    if (node.classList.contains('rd-workspace-footer-menu')) return 'workspace-footer:menu';
    if (node.classList.contains('rd-directory-section-resizer')) return 'directory-resizer:sections';
    if (node.tagName === 'SUMMARY') {
      const details = node.closest('details[id]');
      if (details) return 'summary:' + details.id;
    }
    if (node.classList.contains('rd-agents-more')) return 'agents-more';
    return '';
  }

  function captureDirectoryRenderState(root) {
    const active = document.activeElement;
    const focusables = Array.from(root.querySelectorAll(DIRECTORY_FOCUSABLE_SELECTOR));
    const spaces = root.querySelector('#rd-spaces');
    const agents = root.querySelector('#rd-agents');
    return {
      scrollTop: root.scrollTop,
      spacesScrollTop: spaces ? spaces.scrollTop : 0,
      agentsScrollTop: agents ? agents.scrollTop : 0,
      focusKey: active && root.contains(active) ? directoryFocusKey(active) : '',
      focusIndex: active && root.contains(active) ? focusables.indexOf(active) : -1,
    };
  }

  function restoreDirectoryRenderState(root, state) {
    if (!root || !state) return;
    const focusables = Array.from(root.querySelectorAll(DIRECTORY_FOCUSABLE_SELECTOR));
    let target = null;
    if (state.focusKey) {
      target = focusables.find(node => directoryFocusKey(node) === state.focusKey) || null;
    }
    if (!target && state.focusIndex >= 0) target = focusables[state.focusIndex] || null;
    const restoreScroll = () => {
      const maximum = Math.max(0, root.scrollHeight - root.clientHeight);
      root.scrollTop = Math.min(Math.max(0, state.scrollTop || 0), maximum);
      const spaces = root.querySelector('#rd-spaces');
      const agents = root.querySelector('#rd-agents');
      if (spaces) {
        const spacesMaximum = Math.max(0, spaces.scrollHeight - spaces.clientHeight);
        spaces.scrollTop = Math.min(
          Math.max(0, state.spacesScrollTop || 0),
          spacesMaximum
        );
      }
      if (agents) {
        const agentsMaximum = Math.max(0, agents.scrollHeight - agents.clientHeight);
        agents.scrollTop = Math.min(
          Math.max(0, state.agentsScrollTop || 0),
          agentsMaximum
        );
      }
    };
    restoreScroll();
    if (target && target.isConnected) {
      try {
        target.focus({ preventScroll: true });
      } catch (_) {
        target.focus();
      }
      restoreScroll();
    }
  }

  async function renderDirectoryPage(force) {
    const root = herdrClaudeEls.picker;
    if (!root) return;
    if (directoryRailResizeActive) return;
    // Runtime inventory can refresh several times while the user is opening a
    // menu. Rebuilding the rail here detaches the trigger and makes a valid
    // double click appear to do nothing. Keep the current menu and apply the
    // newest rail state immediately after it closes.
    if (workspaceContextMenu && root.childElementCount) {
      directoryRenderPendingWhileMenu = true;
      directoryRenderForceAfterMenu = directoryRenderForceAfterMenu || !!force;
      return;
    }
    directoryRenderPendingWhileMenu = false;
    directoryRenderForceAfterMenu = false;
    syncDirectoryTouchTarget(root);
    const sig = directoryPickerSignature();
    if (!activeDirectorySession) {
      if (!force && sig === lastPickerSig && root.childElementCount) return;
      lastPickerSig = sig;
      closeWorkspaceContextMenu(false);
      renderSessionLanding(root);
      syncDesktopDirectoryLayout();
      return;
    }
    const renderState = captureDirectoryRenderState(root);
    const usageWasOpen = !!(root.querySelector('#rd-usage-fold') || {}).open;
    const managementWasOpen = !!(root.querySelector('#rd-tmux-fold') || {}).open;
    const model = directoryFilteredModel();
    if (!force && sig === lastPickerSig && root.childElementCount) return;
    lastPickerSig = sig;
    closeWorkspaceContextMenu(false);
    root.innerHTML = '';
    root.classList.remove('rd-sections-resized');
    root.style.removeProperty('--rd-spaces-height');
    root.classList.add('herdr-picker', 'rd-directory');
    root.classList.remove('rd-session-landing');

    const head = document.createElement('div');
    head.className = 'rd-head';
    const back = document.createElement('button');
    back.type = 'button';
    back.className = 'rd-session-back';
    back.textContent = '←';
    back.title = '返回 Sessions';
    back.setAttribute('aria-label', '返回 Sessions');
    back.addEventListener('click', returnToSessionLanding);
    const title = document.createElement('span');
    title.className = 'rd-title';
    title.textContent = sessionDisplayName(activeDirectorySession);
    const actions = document.createElement('div');
    actions.className = 'rd-head-actions';
    appendDirectoryNewMenu(actions);
    head.appendChild(back);
    head.appendChild(title);
    head.appendChild(actions);
    root.appendChild(head);

    const chips = document.createElement('div');
    chips.className = 'rd-chips';
    appendDirectoryBackendChips(chips);
    root.appendChild(chips);

    const spacesHead = document.createElement('div');
    spacesHead.className = 'rd-spaces-head';
    spacesHead.textContent = 'Spaces';
    root.appendChild(spacesHead);

    const spaces = document.createElement('div');
    spaces.className = 'rd-spaces';
    spaces.id = 'rd-spaces';
    if (model.workspaces.length) {
      const visibleSpaces = [];
      model.workspaces.forEach(workspace => {
        if (workspace.parentKey) {
          const parent = model.workspaces.find(item => item.key === workspace.parentKey);
          if (parent && isDirectoryWorkspaceCollapsed(parent)) return;
        }
        visibleSpaces.push(workspace);
      });
      visibleSpaces.forEach((workspace, index) => {
        let isLastChild = false;
        if (workspace.parentKey) {
          const next = visibleSpaces[index + 1];
          isLastChild = !next || next.parentKey !== workspace.parentKey;
        }
        appendDirectorySpace(spaces, workspace, { isLastChild: isLastChild });
      });
    } else {
      const empty = document.createElement('div');
      empty.className = 'rd-spaces-empty';
      empty.textContent = directoryBackendFilter === 'all'
        ? '还没有 Workspace，使用「新建」开始。'
        : '没有包含 ' + directoryBackendFilter + ' Agent 的 Workspace。';
      spaces.appendChild(empty);
    }
    root.appendChild(spaces);
    appendWorkspaceRailFooter(root, model.workspaces);
    appendDirectorySectionResizer(root);

    const boardRows = computeDirectoryAgents(model.workspaces || []);
    const boardPartition = partitionDirectoryBoardAgents(boardRows, agentBoardByPane, directoryAgentsExpanded);
    const agentsHead = document.createElement('div');
    agentsHead.className = 'rd-agents-head';
    const agentsTitle = document.createElement('span');
    agentsTitle.textContent = boardPartition.activeRows.length
      ? ('活跃任务 · ' + boardPartition.activeRows.length)
      : '活跃任务';
    const agentsMode = document.createElement('span');
    agentsMode.textContent = boardPartition.summaryText;
    agentsHead.appendChild(agentsTitle);
    agentsHead.appendChild(agentsMode);
    root.appendChild(agentsHead);
    const agents = document.createElement('div');
    agents.className = 'rd-agents';
    agents.id = 'rd-agents';
    appendDirectoryAgentRows(agents, model.workspaces, boardPartition);
    root.appendChild(agents);
    syncDirectorySectionPreference(root);

    const usage = document.createElement('details');
    usage.className = 'rd-fold';
    usage.id = 'rd-usage-fold';
    const usageSummary = document.createElement('summary');
    usageSummary.textContent = 'Usage';
    const usageBody = document.createElement('div');
    usageBody.className = 'rd-fold-body cl-picker-usage';
    appendDirectoryUsageCards(usageBody);
    usage.appendChild(usageSummary);
    usage.appendChild(usageBody);
    usage.open = usageWasOpen;
    usage.hidden = true;
    root.appendChild(usage);

    const management = document.createElement('details');
    management.className = 'rd-fold';
    management.id = 'rd-tmux-fold';
    const managementSummary = document.createElement('summary');
    managementSummary.textContent = 'tmux 视图';
    const legacyHost = document.createElement('div');
    legacyHost.className = 'rd-fold-body rd-legacy-management';
    management.appendChild(managementSummary);
    management.appendChild(legacyHost);
    management.open = managementWasOpen;
    management.hidden = true;
    root.appendChild(management);
    restoreDirectoryRenderState(root, renderState);
    await renderLegacyPicker(true, legacyHost);
    syncDirectorySelection();
    restoreDirectoryRenderState(root, renderState);
  }

  async function renderPicker(force) {
    return renderDirectoryPage(force);
  }

  async function openCreateSessionDialog() {
    await showPromptDialog({
      title: '新建 Named Session',
      message: '在本机创建新的 Herdr named session（字母数字 ._-）',
      placeholder: '例如 review / demo',
      help: '创建后会启动独立 herdr server；与 WEB primary 并列显示。',
      okText: '创建并启动', maxLength: 63,
      validate: sessionNameError,
      onSubmit: async name => {
        await rtFetch('/herdr-sessions', { method: 'POST', body: JSON.stringify({name}) });
        toast('Session 已创建：' + name);
        ensurePickerExpandSet(herdrSessionInventory);
        pickerExpandedSessions.add(name);
        loadSnapshot({forceRender: true}).catch(() => {});
      },
    });
  }

  async function openRenameSessionDialog(sname, isRunning) {
    if (runtimeForSession(sname) === 'core') { toast('Core 请通过工作区管理', true); return; }
    if (sname === 'default') {
      toast('「default」是 Herdr 保留 Session，不可改名', true);
      return;
    }
    if (sname === herdrPrimarySession) {
      toast('WEB Primary Session 不可改名', true);
      return;
    }
    const name = await showPromptDialog({
      title: '重命名 Session',
      message: '将「' + sname + '」重命名为：',
      value: sname,
      help: (isRunning ? '运行中将先停止再改名。' : '') + 'default 与 WEB Primary 不可改名。',
      okText: '保存',
      maxLength: 63,
    });
    if (!name || name === sname) return;
    try {
      // 后端 rename 要求已停止；无独立「停止」按钮时，改名前自动 stop
      if (isRunning) {
        await rtFetch('/herdr-sessions/' + encodeURIComponent(sname) + '/stop', { method: 'POST', body: '{}' });
      }
      await rtFetch('/herdr-sessions/' + encodeURIComponent(sname), {
        method: 'PATCH',
        body: JSON.stringify({ name }),
      });
      toast('Session 已重命名：' + name);
      ensurePickerExpandSet(herdrSessionInventory);
      if (pickerExpandedSessions.has(sname)) {
        pickerExpandedSessions.delete(sname);
        pickerExpandedSessions.add(name);
      }
      if (bottomSheetSession === sname) bottomSheetSession = name;
      if (createTargetSession === sname) createTargetSession = name;
      if (activeDirectorySession === sname) activeDirectorySession = name;
      await loadSnapshot({ forceRender: true });
    } catch (e) {
      toast(e.message || 'Network Error', true);
    }
  }

  async function closeNamedSession(sname, opts) {
    if (runtimeForSession(sname) === 'core') { toast('Core 请通过工作区管理', true); return; }
    const o = opts || {};
    const isProtected = !!o.isProtected;
    const isRunning = !!o.isRunning;
    if (isProtected && !isRunning) {
      toast('Session 已关闭', true);
      return;
    }
    let message;
    let okText;
    if (isProtected) {
      message = '关闭「' + sname + '」？\n将停止 Session server，其中的 Agent 会断开（working 中的任务会被中断）。'
        + '\n\n配置与会话数据会保留（' + (o.isPrimary ? 'WEB Primary' : 'default') + ' 不可永久删除）。'
        + (o.isPrimary ? '\n注意：这是 WEB primary Session，关闭后网页控制面需重新启动该 Session 才能用。' : '');
      okText = '关闭';
    } else {
      message = '关闭并永久删除「' + sname + '」及其保存状态？此操作不可恢复。'
        + (isRunning ? '\n\nSession 仍在运行：会先停止其中的 Agent，再删除。' : '');
      okText = '关闭并删除';
    }
    const ok = await showConfirmDialog({
      title: '关闭 Session',
      message: message,
      okText: okText,
      danger: true,
    });
    if (!ok) return;
    try {
      if (isProtected) {
        await rtFetch('/herdr-sessions/' + encodeURIComponent(sname) + '/stop', { method: 'POST', body: '{}' });
        toast('已关闭：' + sname);
      } else {
        await rtFetch('/herdr-sessions/' + encodeURIComponent(sname), { method: 'DELETE' });
        toast('已关闭并删除：' + sname);
        if (pickerExpandedSessions) pickerExpandedSessions.delete(sname);
        if (bottomSheetSession === sname) bottomSheetSession = null;
      }
      if (activeDirectorySession === sname) activeDirectorySession = '';
      if (claudeTarget && paneSession(claudeTarget) === sname) {
        claudeTarget = null;
        currentWorkspaceHudModel = '';
        currentComposerHud = null;
        clearHerdrTargetRestore(true);
        claudeForcePicker = true;
      }
      await loadSnapshot({ forceRender: true });
    } catch (e) {
      toast(e.message || 'Network Error', true);
    }
  }

  function openRenameWorkspaceDialog(sname, ws) {
    renameContext = {
      kind: 'workspace',
      session: sname,
      workspaceId: ws.id,
      label: ws.label || ws.id,
    };
    if (herdrClaudeEls.renameTarget) {
      herdrClaudeEls.renameTarget.textContent = sname + ' / ' + (ws.label || ws.id);
    }
    if (herdrClaudeEls.renameInput) herdrClaudeEls.renameInput.value = ws.label || '';
    const title = document.getElementById('cl-rename-title');
    if (title) title.textContent = '重命名 Workspace';
    const help = document.getElementById('cl-rename-help');
    if (help) help.textContent = '仅影响该 Named Session 内的 Workspace 显示名。';
    if (herdrClaudeEls.renameStatus) herdrClaudeEls.renameStatus.textContent = '';
    if (herdrClaudeEls.renameModal) {
      herdrClaudeEls.renameModal.setAttribute('aria-hidden', 'false');
      herdrClaudeEls.renameModal.classList.add('show');
    }
  }

  async function closeWorkspaceDialog(sname, ws) {
    const ok = await showConfirmDialog({
      title: '删除 Workspace',
      message: '关闭 ' + sname + ' / 「' + (ws.label || ws.id) + '」及其中全部 Agent？',
      okText: '关闭 Workspace',
      danger: true,
    });
    if (!ok) return;
    try {
      await rtFetch('/workspaces', {
        method: 'DELETE',
        body: JSON.stringify({
          runtime: runtimeForSession(sname),
          runtime_session: sname,
          workspace_id: ws.id,
        }),
      });
      toast('工作区已关闭');
      if (directorySelectedWorkspaceKey === groupKey(sname, ws.id)) {
        directorySelectedWorkspaceKey = '';
      }
      if (claudeTarget && paneSession(claudeTarget) === sname
        && String(claudeTarget.workspace_id) === String(ws.id)) {
        claudeTarget = null;
        currentWorkspaceHudModel = '';
        clearHerdrTargetRestore(true);
        claudeForcePicker = true;
      }
      await loadSnapshot({ forceRender: true });
    } catch (e) {
      toast(e.message || 'Network Error', true);
    }
  }

  function openRenameAgentDialog(pane) {
    renameContext = {
      kind: 'pane',
      paneId: pane.id,
      label: paneLabel(pane),
    };
    if (herdrClaudeEls.renameTarget) {
      herdrClaudeEls.renameTarget.textContent = (pane.runtime_session || paneSession(pane) || '') + ' / ' + paneLabel(pane);
    }
    if (herdrClaudeEls.renameInput) herdrClaudeEls.renameInput.value = paneLabel(pane);
    const title = document.getElementById('cl-rename-title');
    if (title) title.textContent = '重命名 Agent';
    const help = document.getElementById('cl-rename-help');
    if (help) help.textContent = '写入 Herdr pane label，用于列表与底栏显示。';
    if (herdrClaudeEls.renameStatus) herdrClaudeEls.renameStatus.textContent = '';
    if (herdrClaudeEls.renameModal) {
      herdrClaudeEls.renameModal.setAttribute('aria-hidden', 'false');
      herdrClaudeEls.renameModal.classList.add('show');
    }
  }

  async function suggestAgentName(pane, button) {
    if (!pane || !pane.id || (button && button.disabled)) return;
    const originalText = button ? button.textContent : '';
    if (button) {
      button.disabled = true;
      button.textContent = '命名中';
    }
    try {
      const result = await rtFetch(
        '/panes/' + encodeURIComponent(pane.id) + '/suggest-name',
        { method: 'POST', body: JSON.stringify({ apply: true }) }
      );
      toast('Agent 已命名：' + (result.label || paneLabel(pane)));
      lastPickerSig = '';
      lastLegacyPickerSig = '';
      await loadSnapshot({ forceRender: true });
    } catch (e) {
      toast(e.message || 'Network Error', true);
    } finally {
      if (button && button.isConnected) {
        button.disabled = false;
        button.textContent = originalText || 'AI 命名';
      }
    }
  }

  async function closeAgentDialog(pane) {
    const ok = await showConfirmDialog({
      title: '删除 Agent',
      message: '关闭 Agent「' + paneLabel(pane) + '」？\n' + (pane.runtime_session || paneSession(pane) || '') + ' / ' + (pane.id || ''),
      okText: '关闭 Agent',
      danger: true,
    });
    if (!ok) return;
    const closedId = String((pane && pane.id) || '');
    const wasSelected = !!(claudeTarget && String(claudeTarget.id || '') === closedId);
    // Capture sibling before DELETE so multi-tab Workspace stays on a live Agent
    // instead of dropping into an empty unselected picker state.
    const fallbackPane = wasSelected
      ? nextPaneAfterClose(pane, herdrPanes)
      : null;
    const fallbackId = fallbackPane ? String(fallbackPane.id || '') : '';
    try {
      await rtFetch('/panes/' + encodeURIComponent(pane.id), { method: 'DELETE' });
      toast('Agent 已关闭');
      if (wasSelected && !fallbackId) {
        claudeTarget = null;
        currentWorkspaceHudModel = '';
        clearHerdrTargetRestore(true);
        claudeForcePicker = true;
      }
      await loadSnapshot({ forceRender: true });
      if (wasSelected && fallbackId) {
        const live = herdrPanes.find(
          (candidate) => String((candidate && candidate.id) || '') === fallbackId
        );
        if (live) {
          claudeForcePicker = false;
          await selectHerdrPane(live);
        } else {
          claudeTarget = null;
          currentWorkspaceHudModel = '';
          clearHerdrTargetRestore(true);
          claudeForcePicker = true;
          await loadSnapshot({ forceRender: true });
        }
      }
    } catch (e) {
      toast(e.message || 'Network Error', true);
    }
  }

  function escapeHtml(text) {
    return String(text || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function shortenLocalFileRef(target, label) {
    let raw = String(target || '').trim();
    try { raw = decodeURI(raw); } catch (_) {}
    raw = raw.replace(/^file:\/\//, '');
    let text = raw;
    const rootPrefix = HERDR_SYSTEM_SHELL_CWD ? HERDR_SYSTEM_SHELL_CWD.replace(/\/+$/, '') : '';
    const repoMatch = text.match(/^\/(?:Users|home)\/[^/]+\/[^/]+\/(?:repos|worktrees)\/[^/]+\/(.+)$/);
    if (repoMatch) text = repoMatch[1];
    else if (rootPrefix && text.startsWith(rootPrefix + '/')) {
      text = text.slice(rootPrefix.length + 1);
    } else if (/^\/(?:Users|home)\/[^/]+\//.test(text)) {
      text = text.replace(/^\/(?:Users|home)\/[^/]+\//, '~/');
    }
    if (!text || text === raw) {
      const cleanLabel = String(label || '').trim();
      if (cleanLabel && !/^https?:\/\//i.test(raw)) text = cleanLabel;
    }
    return text || String(label || target || '').trim();
  }

  function renderPlainLinkText(label, target) {
    const raw = String(target || '').trim();
    const isLocal = /^\/Users\/|^file:\/\/\/Users\/|^\.\.?\/|^[\w./-]+\.(?:md|py|js|ts|tsx|jsx|json|toml|ya?ml|css|html|sh|rs|go)(?::\d+)?$/i.test(raw);
    if (isLocal) {
      const ref = shortenLocalFileRef(raw, label);
      return '<span class="cl-file-ref" title="' + escapeHtml(raw) + '">' + escapeHtml(ref) + '</span>';
    }
    const shown = String(label || raw).trim() || raw;
    return '<span class="cl-link-text" title="' + escapeHtml(raw) + '">' + escapeHtml(shown) + '</span>';
  }

  function renderInlineCode(text, depth) {
    const src = String(text || '');
    if (!src) return '';
    const level = Number(depth) || 0;
    const tokenRe = /`([^`\n]+)`|\*\*((?:[^*]|\*(?!\*))+)\*\*|!\[([^\]]*)\]\(([^)]+)\)|\[([^\]]+)\]\(([^)]+)\)/g;
    let out = '';
    let last = 0;
    let m;
    while ((m = tokenRe.exec(src)) !== null) {
      out += escapeHtml(src.slice(last, m.index));
      if (m[1] != null) out += '<code>' + escapeHtml(m[1]) + '</code>';
      else if (m[2] != null) out += '<strong>' + (level < 2 ? renderInlineCode(m[2], level + 1) : escapeHtml(m[2])) + '</strong>';
      else if (m[4] != null) out += renderPlainLinkText(m[3] || m[4], m[4]);
      else if (m[6] != null) out += renderPlainLinkText(m[5], m[6]);
      else out += escapeHtml(m[0]);
      last = tokenRe.lastIndex;
    }
    out += escapeHtml(src.slice(last));
    return out;
  }

  function renderCodeBlock(lang, code) {
    const language = String(lang || '').trim().replace(/[^\w.+-]/g, '').slice(0, 24);
    return '<div class="cl-code-block">'
      + (language ? '<div class="cl-code-lang"><span>' + escapeHtml(language) + '</span></div>' : '')
      + '<pre><code>' + escapeHtml(String(code || '').replace(/\s+$/, '')) + '</code></pre>'
      + '</div>';
  }

  function splitMarkdownTableRow(line) {
    const src = String(line || '').trim();
    if (!src || src.indexOf('|') < 0) return null;
    const cells = [];
    let cell = '';
    let separators = 0;
    let inlineCodeTicks = 0;
    for (let index = 0; index < src.length; index += 1) {
      const char = src[index];
      if (char === '\\' && src[index + 1] === '|') {
        cell += '|';
        index += 1;
        continue;
      }
      if (char === '`') {
        let run = 1;
        while (src[index + run] === '`') run += 1;
        cell += src.slice(index, index + run);
        if (!inlineCodeTicks) inlineCodeTicks = run;
        else if (inlineCodeTicks === run) inlineCodeTicks = 0;
        index += run - 1;
        continue;
      }
      if (char === '|' && !inlineCodeTicks) {
        cells.push(cell.trim());
        cell = '';
        separators += 1;
        continue;
      }
      cell += char;
    }
    cells.push(cell.trim());
    if (!separators) return null;
    if (src.startsWith('|') && cells[0] === '') cells.shift();
    if (src.endsWith('|') && cells[cells.length - 1] === '') cells.pop();
    return cells.length >= 2 ? cells : null;
  }

  function markdownTableAlignments(cells) {
    if (!Array.isArray(cells) || cells.length < 2) return null;
    const alignments = [];
    for (const value of cells) {
      const divider = String(value || '').trim();
      if (!/^:?-{3,}:?$/.test(divider)) return null;
      alignments.push(
        divider.startsWith(':') && divider.endsWith(':')
          ? 'center'
          : (divider.endsWith(':') ? 'right' : 'left')
      );
    }
    return alignments;
  }

  function decodeMarkdownTableEntities(value) {
    const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
    return String(value || '').replace(
      /&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|(amp|lt|gt|quot|apos));/gi,
      (match, decimal, hexadecimal, entity) => {
        if (entity) return named[String(entity).toLowerCase()] || match;
        const codePoint = Number.parseInt(decimal || hexadecimal, decimal ? 10 : 16);
        if (
          !Number.isFinite(codePoint)
          || codePoint < 0
          || codePoint > 0x10ffff
          || (codePoint >= 0xd800 && codePoint <= 0xdfff)
        ) return match;
        return String.fromCodePoint(codePoint);
      }
    );
  }

  function renderMarkdownTableAt(lines, startIndex) {
    if (!Array.isArray(lines) || startIndex < 0 || startIndex + 1 >= lines.length) return null;
    const header = splitMarkdownTableRow(lines[startIndex]);
    const divider = splitMarkdownTableRow(lines[startIndex + 1]);
    if (!header || !divider || header.length !== divider.length || header.length > 24) return null;
    const alignments = markdownTableAlignments(divider);
    if (!alignments) return null;
    const rows = [];
    let nextIndex = startIndex + 2;
    while (nextIndex < lines.length && rows.length < 160) {
      if (!String(lines[nextIndex] || '').trim()) break;
      const cells = splitMarkdownTableRow(lines[nextIndex]);
      if (!cells || cells.length !== header.length) break;
      rows.push(cells);
      nextIndex += 1;
    }
    const cellHtml = (tag, value, column) => {
      const alignment = alignments[column] || 'left';
      const scope = tag === 'th' ? ' scope="col"' : '';
      return '<' + tag + scope + ' class="align-' + alignment + '">'
        + renderInlineCode(decodeMarkdownTableEntities(value))
        + '</' + tag + '>';
    };
    const head = '<thead><tr>'
      + header.map((value, column) => cellHtml('th', value, column)).join('')
      + '</tr></thead>';
    const body = '<tbody>' + rows.map(row => (
      '<tr>' + row.map((value, column) => cellHtml('td', value, column)).join('') + '</tr>'
    )).join('') + '</tbody>';
    return {
      nextIndex: nextIndex,
      html: '<div class="cl-md-table-scroll" role="region" aria-label="数据表格" tabindex="0">'
        + '<table class="cl-md-table">' + head + body + '</table></div>',
    };
  }

  function renderPlainMarkdownText(text, options) {
    const opts = options && typeof options === 'object' ? options : {};
    const src = String(text || '').replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n');
    if (!src) return '';
    const lines = src.split('\n');
    const rendered = [];
    let previousWasHeading = false;
    for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
      const line = lines[lineIndex];
      const table = opts.tables === true ? renderMarkdownTableAt(lines, lineIndex) : null;
      if (table) {
        while (rendered.length && rendered[rendered.length - 1] === '') rendered.pop();
        rendered.push({ block: true, html: table.html });
        lineIndex = table.nextIndex - 1;
        previousWasHeading = false;
        continue;
      }
      const heading = line.match(/^(#{1,4})\s+(.+)$/);
      if (heading) {
        while (rendered.length && rendered[rendered.length - 1] === '') rendered.pop();
        const level = Math.min(3, heading[1].length);
        // Block heading: mark so join doesn't inject an extra pre-wrap blank line after it.
        rendered.push({
          block: true,
          html: '<div class="cl-md-heading cl-md-h' + level + '">' + renderInlineCode(heading[2]) + '</div>',
        });
        previousWasHeading = true;
        continue;
      }
      if (/^\s*(?:---+|\*\*\*+|___+)\s*$/.test(line)) {
        while (rendered.length && rendered[rendered.length - 1] === '') rendered.pop();
        rendered.push({ block: true, html: '<hr class="cl-md-hr">' });
        previousWasHeading = true;
        continue;
      }
      const quote = line.match(/^\s*>\s?(.*)$/);
      if (quote) {
        rendered.push({
          block: true,
          html: '<div class="cl-md-quote">' + renderInlineCode(quote[1]) + '</div>',
        });
        previousWasHeading = false;
        continue;
      }
      // Keep list lines as plain text (not block divs) so pre-wrap spacing stays 1× line-height,
      // while preserving nested bullet/ordered indentation depth.
      const bullet = line.match(/^(\s*)[-*•]\s+(.+)$/);
      if (bullet) {
        const spaces = bullet[1].replace(/\t/g, '  ').length;
        const level = Math.min(3, Math.floor(spaces / 2));
        const mark = level === 0 ? '• ' : (level === 1 ? '  ◦ ' : '    ▪ ');
        rendered.push(mark + renderInlineCode(bullet[2]));
        previousWasHeading = false;
        continue;
      }
      const ordered = line.match(/^(\s*)(\d+)[.)]\s+(.+)$/);
      if (ordered) {
        const spaces = ordered[1].replace(/\t/g, '  ').length;
        const pad = '  '.repeat(Math.min(3, Math.floor(spaces / 2)));
        rendered.push(pad + '<span class="cl-md-num">' + escapeHtml(ordered[2]) + '.</span> ' + renderInlineCode(ordered[3]));
        previousWasHeading = false;
        continue;
      }
      if (!line.trim()) {
        if (previousWasHeading) continue;
        if (rendered.length && rendered[rendered.length - 1] === '') continue;
        rendered.push('');
        continue;
      }
      rendered.push(renderInlineCode(line));
      previousWasHeading = false;
    }
    // Join carefully: no extra \n around block headings (avoids double gaps under pre-wrap).
    let out = '';
    rendered.forEach((item, idx) => {
      if (item && typeof item === 'object' && item.block) {
        out += item.html;
        return;
      }
      if (idx > 0) {
        const prev = rendered[idx - 1];
        if (!(prev && typeof prev === 'object' && prev.block)) out += '\n';
      }
      out += item;
    });
    return out;
  }

  function renderMessageText(text, options) {
    const src = String(text || '').replace(/\r\n/g, '\n').replace(/\s+$/, '');
    if (!src) return '';
    const fenceRe = /(^|\n)```([^\n`]*)\n([\s\S]*?)(?:\n```(?=\n|$)|$)/g;
    let out = '';
    let last = 0;
    let afterBlock = false;
    let m;
    while ((m = fenceRe.exec(src)) !== null) {
      const fenceStart = m.index + (m[1] ? m[1].length : 0);
      let plain = src.slice(last, fenceStart);
      if (afterBlock) plain = plain.replace(/^\n{2,}/, '\n');
      plain = plain.replace(/\n{2,}$/, '\n');
      out += renderPlainMarkdownText(plain, options);
      out += renderCodeBlock(m[2], m[3]);
      last = fenceRe.lastIndex;
      afterBlock = true;
    }
    let tail = src.slice(last);
    if (afterBlock) tail = tail.replace(/^\n{2,}/, '\n');
    out += renderPlainMarkdownText(tail, options);
    if (window.DOMPurify && typeof window.DOMPurify.sanitize === 'function') {
      return window.DOMPurify.sanitize(out, { USE_PROFILES: { html: true } });
    }
    return out;
  }

  function formatMessageHtml(text, options) {
    return renderMessageText(text, options);
  }

  function decorateCodeSurfaces(root) {
    if (!root) return;
    root.querySelectorAll('.cl-code-block').forEach((block) => {
      if (block.querySelector('.cl-console-copy, .cl-copy-code')) return;
      const code = block.querySelector('pre code');
      if (!code) return;
      let bar = block.querySelector('.cl-code-lang');
      if (!bar) {
        bar = document.createElement('div');
        bar.className = 'cl-code-lang cl-code-toolbar';
        const label = document.createElement('span');
        label.textContent = 'code';
        bar.appendChild(label);
        block.insertBefore(bar, block.firstChild);
      }
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cl-copy-code';
      btn.textContent = '复制';
      btn.addEventListener('click', async (e) => {
        e.preventDefault();
        e.stopPropagation();
        try {
          await navigator.clipboard.writeText(code.textContent || '');
          btn.textContent = '已复制';
          setTimeout(() => { btn.textContent = '复制'; }, 900);
        } catch (_) {}
      });
      bar.appendChild(btn);
    });
  }

  function stripToolNoise(text) {
    let s = String(text || '').replace(/\r\n/g, '\n');
    s = s.replace(/^\s*\d+→/gm, '');
    s = s.replace(/<\/?workspace_result[^>]*>/gi, '');
    s = s.replace(/^exit:\s*\d+\s*$/gm, '');
    s = s.replace(/\n{3,}/g, '\n\n').replace(/^\n+/, '').replace(/\s+$/, '');
    return s;
  }

  function stripUserQueryTags(text) {
    let s = String(text || '');
    // Prefer inner content of <user_query>...</user_query>
    const m = s.match(/<user_query>\s*([\s\S]*?)\s*<\/user_query>/i);
    if (m) s = m[1];
    // Drop common CLI wrapper tags if still present
    s = s.replace(/<\/?(?:user_query|user_info|system-reminder|rules|git_status|command-name|command-message|command-args|local-command-stdout|local-command-stderr|user-prompt-submit-hook|ip_reminder)\b[^>]*>/gi, '');
    return s.replace(/\n{3,}/g, '\n\n').trim();
  }

  function messageText(msg) {
    const raw = String(msg.text || msg.summary || msg.tool || msg.content || '').trim();
    const role = String((msg && msg.role) || '').toLowerCase();
    if (role === 'user' || role === 'human') return stripUserQueryTags(raw);
    // Assistant sometimes echoes the wrapped user block
    if (/<user_query>/i.test(raw)) return stripUserQueryTags(raw);
    return raw;
  }

  function normalizeOptimisticImageTokens(text) {
    return String(text || '')
      .replace(/<image\b[^>]*?(?:\/>|>[\s\S]*?<\/image>)/gi, '[Image]')
      .replace(/\[(?:Image|图片)\s*#?\s*\d+\]/gi, '[Image]')
      .split(/\r?\n/)
      .map(line => {
        const value = String(line || '').trim();
        if (/^(?:\/|~\/|[A-Za-z]:[\\/]).+\.(?:png|jpe?g|webp|gif|heic)(?:\?[^\s]*)?$/i.test(value)) {
          return '[Image]';
        }
        return line;
      })
      .join('\n');
  }

  function promptMatchFingerprint(text) {
    return normalizeOptimisticImageTokens(stripUserQueryTags(String(text || '')))
      .replace(/\r\n/g, '\n')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function optimisticPromptFingerprints(message) {
    const values = [
      message && message._matchText,
      messageText(message || {}),
    ].map(promptMatchFingerprint).filter(Boolean);
    return Array.from(new Set(values));
  }

  function optimisticUserMessageMatchScore(pending, candidate) {
    if (!pending || !candidate || !isUserMessage(candidate)) return 0;
    const expected = optimisticPromptFingerprints(pending);
    const actual = optimisticPromptFingerprints(candidate);
    if (expected.some(value => actual.includes(value))) return 3;
    const display = promptMatchFingerprint(pending.text || '');
    if (display.length >= 8 && actual.some(value => value.includes(display))) return 1;
    return 0;
  }

  function optimisticUserMessageMatches(pending, candidate) {
    return optimisticUserMessageMatchScore(pending, candidate) > 0;
  }

  function createOptimisticUserMessage(existingMessages, displayText, matchText, id, options) {
    options = options || {};
    const message = {
      id: String(id || ('local-user-' + Date.now() + '-' + (++optimisticUserMessageSeq))),
      role: 'user',
      kind: 'text',
      text: String(displayText || '').trim() || '已发送附件',
      _matchText: String(matchText || displayText || ''),
      _optimistic: true,
      pending: true,
    };
    message._attachmentCount = Math.max(0, Number(options.attachmentCount || 0));
    message._sentAt = Math.max(0, Number(options.sentAt || Date.now()));
    message._transportAccepted = !!options.transportAccepted;
    message._acceptedAt = Math.max(0, Number(options.acceptedAt || 0));
    message._serverSentAt = Math.max(0, Number(options.serverSentAt || 0));
    message._submissionMode = String(options.submissionMode || '');
    message._uncertain = !!options.uncertain;
    message._sessionId = String(options.sessionId || '');
    message._baselineUserTurnCursor = String(options.baselineUserTurnCursor || '');
    if (message._uncertain || (
      message._transportAccepted && message._submissionMode === 'steer'
    )) message.pending = false;
    message._baselineMatchCount = (Array.isArray(existingMessages) ? existingMessages : [])
      .filter(candidate => !candidate._optimistic && optimisticUserMessageMatches(message, candidate))
      .length;
    return message;
  }

  function isLegacyUnclassifiedSend(message) {
    return !!(
      message
      && message._uncertain
      && message._transportAccepted
      && !String(message._submissionMode || '')
    );
  }

  function optimisticSendStateText(message) {
    if (!message) return '';
    if (message._uncertain) {
      return isLegacyUnclassifiedSend(message)
        ? '历史发送记录未分类，请以当前 Agent 状态为准'
        : (message._transportAccepted
          ? '终端已接收，尚未确认执行；请查看终端，勿重复发送'
          : '发送结果未确认；请查看终端，勿重复发送');
    }
    if (!message._optimistic || !message._transportAccepted) return '';
    return message._submissionMode === 'steer'
      ? '已送入当前工作轮次'
      : '终端已接收，正在同步会话记录，请勿重复发送';
  }

  function messageTimestampMs(value) {
    if (value === null || value === undefined || value === '') return 0;
    if (typeof value === 'number' || /^-?\d+(?:\.\d+)?$/.test(String(value).trim())) {
      const numeric = Number(value);
      if (!Number.isFinite(numeric) || numeric <= 0) return 0;
      return numeric < 100_000_000_000 ? numeric * 1000 : numeric;
    }
    const parsed = Date.parse(String(value));
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  }

  function messageTimestampUpperBoundMs(value) {
    const parsed = messageTimestampMs(value);
    if (!parsed) return 0;
    const raw = String(value).trim();
    const numeric = Number(raw);
    const hasSecondPrecision = /^-?\d+$/.test(raw)
      && Number.isFinite(numeric)
      && numeric > 0
      && numeric < 100_000_000_000;
    const hasIsoSecondPrecision = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:Z|[+-]\d{2}:?\d{2})?$/i.test(raw);
    return parsed + ((hasSecondPrecision || hasIsoSecondPrecision) ? 999 : 0);
  }

  function mergeOptimisticSendJournalRecords(currentRecords, legacyRecords) {
    const merged = [];
    const seen = new Set();
    [currentRecords, legacyRecords].forEach(records => {
      (Array.isArray(records) ? records : []).forEach(record => {
        if (!record || typeof record !== 'object') return;
        const paneId = String(record.paneId || '');
        const id = String(record.id || '');
        const key = paneId + '\u0000' + id;
        if (!paneId || !id || seen.has(key)) return;
        seen.add(key);
        merged.push(record);
      });
    });
    return merged;
  }

  function reconcileOptimisticUserMessages(serverMessages, pendingMessages, context) {
    const server = Array.isArray(serverMessages) ? serverMessages.slice() : [];
    const candidates = (Array.isArray(pendingMessages) ? pendingMessages : [])
      .map(message => ({ ...message }));
    const epoch = context && typeof context === 'object' ? context : {};
    const currentSessionId = String(epoch.sessionId || '');
    const currentUserTurnCursor = String(epoch.userTurnCursor || '');
    const confirmed = new Set();
    candidates.forEach((pendingMessage, index) => {
      const messageSessionId = String(pendingMessage._sessionId || '');
      const baselineUserTurnCursor = String(pendingMessage._baselineUserTurnCursor || '');
      if (
        messageSessionId
        && currentSessionId === messageSessionId
        && baselineUserTurnCursor
        && currentUserTurnCursor
        && currentUserTurnCursor !== baselineUserTurnCursor
      ) {
        // The real User row can fall outside the bounded newest page after a
        // long task. A same-session user-turn cursor advance is the durable
        // receipt for that local prompt and prevents a stale duplicate from
        // being inserted below the completed Assistant report.
        confirmed.add(index);
      }
    });
    const seenFallbackMatches = candidates.map(() => 0);
    server.forEach(serverMessage => {
      let best = null;
      const serverTs = messageTimestampMs(serverMessage && serverMessage.ts);
      const serverTsUpperBound = messageTimestampUpperBoundMs(serverMessage && serverMessage.ts);
      candidates.forEach((pendingMessage, index) => {
        if (confirmed.has(index)) return;
        const score = optimisticUserMessageMatchScore(pendingMessage, serverMessage);
        if (!score) return;
        // Receipt and transcript share the server clock. Phone wall clocks
        // can run ahead and must not reject a real matching User row.
        const sentAt = messageTimestampMs(pendingMessage._serverSentAt || pendingMessage._sentAt);
        let evidence = 1;
        if (serverTs > 0 && sentAt > 0) {
          if (serverTsUpperBound < sentAt) return;
          evidence = 2;
        } else {
          seenFallbackMatches[index] += 1;
          if (seenFallbackMatches[index] <= Number(pendingMessage._baselineMatchCount || 0)) return;
        }
        if (!best || evidence > best.evidence || (evidence === best.evidence && score > best.score)) {
          best = { index: index, score: score, evidence: evidence };
        }
      });
      if (best) confirmed.add(best.index);
    });
    const now = Date.now();
    const pending = candidates.filter((_message, index) => !confirmed.has(index));
    pending.forEach(message => {
      // A prompt submitted while the Agent was already working is a steer
      // inside the current Codex turn. Codex deliberately does not create a
      // new top-level User turn/cursor for this shape; Herdr's atomic prompt
      // receipt is therefore the durable confirmation available to the Web UI.
      if (message._transportAccepted && message._submissionMode === 'steer') {
        message.pending = false;
        message._uncertain = false;
        message._uncertainDetail = '';
        return;
      }
      const confirmationStartedAt = Number(
        (message._transportAccepted && message._acceptedAt)
        || message._sentAt
        || 0
      );
      const confirmationTimeout = message._transportAccepted
        ? DURABLE_SEND_CONFIRMATION_TIMEOUT_MS
        : OPTIMISTIC_CONFIRMATION_TIMEOUT_MS;
      if (!message._uncertain
        && confirmationStartedAt > 0
        && now - confirmationStartedAt >= confirmationTimeout) {
        message.pending = false;
        message._uncertain = true;
        message._uncertainDetail = message._transportAccepted
          ? 'Herdr 已接收输入，但 Agent transcript 没有出现对应 User turn'
          : String(message._uncertainDetail || '发送结果未在时限内确认');
      }
    });
    // Keep every unresolved local row in its original chronological position
    // instead of appending it after newer output. A transport receipt remains
    // unresolved until a durable User turn matches it.
    const merged = server.slice();
    pending.forEach(message => {
      const sentAt = Number(message._sentAt || 0);
      let insertAt = merged.length;
      if (sentAt > 0) {
        const later = merged.findIndex(candidate => {
          const tsUpperBound = messageTimestampUpperBoundMs(candidate && candidate.ts);
          return tsUpperBound >= sentAt;
        });
        if (later >= 0) insertAt = later;
      }
      merged.splice(insertAt, 0, message);
    });
    return { messages: merged, pending: pending };
  }

  function ensureOptimisticSendJournalLoaded() {
    if (optimisticSendJournalLoaded) return;
    optimisticSendJournalLoaded = true;
    let records = [];
    let legacyRaw = null;
    let legacyReadable = false;
    try {
      const raw = sessionStorage.getItem(HERDR_PENDING_SENDS_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      records = Array.isArray(parsed) ? parsed : [];
    } catch (_) {
      records = [];
    }
    try {
      legacyRaw = sessionStorage.getItem(HERDR_PENDING_SENDS_LEGACY_KEY);
      if (legacyRaw !== null) {
        const parsed = JSON.parse(legacyRaw || '[]');
        if (Array.isArray(parsed)) {
          records = mergeOptimisticSendJournalRecords(records, parsed);
          legacyReadable = true;
        }
      }
    } catch (_) {
      legacyReadable = false;
    }
    const now = Date.now();
    records.forEach(record => {
      // Slash commands such as /new and /clear are controls, not chat turns.
      // Older builds journaled them forever because Agent transcripts omit them.
      if (isTranscriptResetJournalEntry(record)) return;
      const paneId = String((record && record.paneId) || '');
      const sentAt = Number((record && record.sentAt) || 0);
      if (!paneId || !record.id || !sentAt || now - sentAt > OPTIMISTIC_SEND_JOURNAL_TTL_MS) return;
      const transportAccepted = !!record.transportAccepted;
      const acceptedAt = Math.max(0, Number(record.acceptedAt || 0));
      const submissionMode = String(record.submissionMode || '');
      const confirmationStartedAt = transportAccepted && acceptedAt ? acceptedAt : sentAt;
      const confirmationTimeout = transportAccepted
        ? DURABLE_SEND_CONFIRMATION_TIMEOUT_MS
        : OPTIMISTIC_CONFIRMATION_TIMEOUT_MS;
      const uncertain = !!record.uncertain
        || (submissionMode !== 'steer'
          && now - confirmationStartedAt >= confirmationTimeout);
      const message = createOptimisticUserMessage(
        [],
        record.text,
        record.matchText,
        record.id,
        {
          attachmentCount: record.attachmentCount,
          sentAt: sentAt,
          transportAccepted: transportAccepted,
          acceptedAt: acceptedAt,
          serverSentAt: record.serverSentAt,
          submissionMode: submissionMode,
          uncertain: uncertain,
          sessionId: record.sessionId,
          baselineUserTurnCursor: record.baselineUserTurnCursor,
        },
      );
      message._baselineMatchCount = Math.max(0, Number(record.baselineMatchCount || 0));
      const existing = optimisticUserMessagesByPane.get(paneId) || [];
      optimisticUserMessagesByPane.set(paneId, existing.concat(message).slice(-8));
    });
    const persisted = persistOptimisticSendJournal();
    if (legacyRaw !== null && legacyReadable && persisted) {
      try { sessionStorage.removeItem(HERDR_PENDING_SENDS_LEGACY_KEY); } catch (_) {}
    }
  }

  function persistOptimisticSendJournal() {
    if (!optimisticSendJournalLoaded) return false;
    const records = [];
    optimisticUserMessagesByPane.forEach((messages, paneId) => {
      (messages || []).forEach(message => {
        records.push({
          paneId: String(paneId || ''),
          id: String(message.id || ''),
          text: String(message.text || ''),
          matchText: String(message._matchText || ''),
          attachmentCount: Math.max(0, Number(message._attachmentCount || 0)),
          baselineMatchCount: Math.max(0, Number(message._baselineMatchCount || 0)),
          sentAt: Math.max(0, Number(message._sentAt || Date.now())),
          transportAccepted: !!message._transportAccepted,
          acceptedAt: Math.max(0, Number(message._acceptedAt || 0)),
          serverSentAt: Math.max(0, Number(message._serverSentAt || 0)),
          submissionMode: String(message._submissionMode || ''),
          uncertain: !!message._uncertain,
          sessionId: String(message._sessionId || ''),
          baselineUserTurnCursor: String(message._baselineUserTurnCursor || ''),
        });
      });
    });
    try {
      if (records.length) sessionStorage.setItem(HERDR_PENDING_SENDS_KEY, JSON.stringify(records));
      else sessionStorage.removeItem(HERDR_PENDING_SENDS_KEY);
      return true;
    } catch (_) {
      return false;
    }
  }

  function optimisticMessagesForPane(paneId) {
    ensureOptimisticSendJournalLoaded();
    return optimisticUserMessagesByPane.get(String(paneId || '')) || [];
  }

  function sendInFlightBlocksRewind(record) {
    return !!(
      record
      && typeof record === 'object'
      && record.transcriptResetCommand
    );
  }

  function hasUnconfirmedOptimisticSend(messages, serverMessages, context) {
    const server = Array.isArray(serverMessages) ? serverMessages : [];
    const epoch = context && typeof context === 'object' ? context : {};
    const currentSessionId = String(epoch.sessionId || '');
    const currentUserTurnCursor = String(epoch.userTurnCursor || '');
    return (Array.isArray(messages) ? messages : []).some(message => {
      if (!message) return true;
      if (message._transportAccepted && message._submissionMode === 'steer') return false;
      const messageSessionId = String(message._sessionId || '');
      const baselineUserTurnCursor = String(message._baselineUserTurnCursor || '');
      if (messageSessionId && currentSessionId) {
        if (messageSessionId !== currentSessionId) return false;
        if (
          baselineUserTurnCursor
          && currentUserTurnCursor
          && baselineUserTurnCursor !== currentUserTurnCursor
        ) return false;
      }

      // Legacy journal rows predate the session/receipt fields. Once the
      // authoritative transcript contains a newer real user turn, that old
      // ambiguous write can no longer describe the current conversation edge.
      const sentAt = messageTimestampMs(message._sentAt);
      if (
        !messageSessionId
        && !baselineUserTurnCursor
        && sentAt > 0
        && server.some(candidate => (
          isUserMessage(candidate)
          && messageTimestampMs(candidate && candidate.ts) > sentAt + 2000
        ))
      ) return false;
      return true;
    });
  }

  function renderTranscriptWithOptimisticUserMessages(messages, opts, paneId) {
    const id = String(paneId || (claudeTarget && claudeTarget.id) || '');
    const pending = optimisticMessagesForPane(id);
    const reconciled = reconcileOptimisticUserMessages(messages, pending, {
      sessionId: id === String(transcriptPaneId || '') ? transcriptSessionId : '',
      userTurnCursor: id === String(transcriptPaneId || '') ? transcriptUserCursor : '',
    });
    if (id) {
      if (reconciled.pending.length) optimisticUserMessagesByPane.set(id, reconciled.pending);
      else optimisticUserMessagesByPane.delete(id);
    }
    persistOptimisticSendJournal();
    if (!reconciled.pending.length) cancelOptimisticTranscriptRefresh(id);
    const terminalLocal = claudeTarget
      && String(claudeTarget.id || '') === id
      && isTerminalMode();
    if (terminalLocal) {
      renderTranscript(messages, opts);
      const root = herdrClaudeEls.transcript;
      if (root) {
        root.querySelectorAll('.cl-terminal-local-send').forEach(node => node.remove());
        reconciled.pending.forEach(message => {
          const group = makeProseBlock(message, currentBackend(), { continueTurn: false });
          group.classList.add('cl-terminal-local-send');
          root.appendChild(group);
        });
        if ((opts && opts.forceBottom) || transcriptStickBottom) {
          root.scrollTop = root.scrollHeight;
          transcriptStickBottom = true;
        }
      }
    } else {
      renderTranscript(reconciled.messages, opts);
    }
    return reconciled;
  }

  function addOptimisticUserMessage(paneId, displayText, matchText, attachmentCount, renderNow) {
    const id = String(paneId || '');
    if (!id) return null;
    const existing = optimisticMessagesForPane(id).slice(-7);
    const message = createOptimisticUserMessage(
      transcriptCache.concat(existing),
      displayText,
      matchText,
      null,
      {
        attachmentCount: attachmentCount,
        sessionId: transcriptPaneId === id ? transcriptSessionId : '',
        baselineUserTurnCursor: transcriptPaneId === id ? transcriptUserCursor : '',
      },
    );
    optimisticUserMessagesByPane.set(id, existing.concat(message));
    persistOptimisticSendJournal();
    if (renderNow !== false && claudeTarget && String(claudeTarget.id || '') === id) {
      renderTranscriptWithOptimisticUserMessages(transcriptCache, {
        force: true,
        forceBottom: true,
      }, id);
    }
    return message;
  }

  function removeOptimisticUserMessage(paneId, messageId, renderNow) {
    const id = String(paneId || '');
    const next = optimisticMessagesForPane(id)
      .filter(message => String(message.id || '') !== String(messageId || ''));
    if (next.length) optimisticUserMessagesByPane.set(id, next);
    else optimisticUserMessagesByPane.delete(id);
    persistOptimisticSendJournal();
    if (!next.length) cancelOptimisticTranscriptRefresh(id);
    if (renderNow !== false && claudeTarget && String(claudeTarget.id || '') === id) {
      renderTranscriptWithOptimisticUserMessages(transcriptCache, { force: true }, id);
    }
  }

  function markOptimisticUserMessageUncertain(paneId, messageId, detail) {
    const id = String(paneId || '');
    const next = optimisticMessagesForPane(id).map(message => {
      if (String(message.id || '') !== String(messageId || '')) return message;
      return {
        ...message,
        pending: false,
        _uncertain: true,
        _uncertainDetail: String(detail || ''),
      };
    });
    if (next.length) optimisticUserMessagesByPane.set(id, next);
    persistOptimisticSendJournal();
    if (claudeTarget && String(claudeTarget.id || '') === id) {
      renderTranscriptWithOptimisticUserMessages(transcriptCache, { force: true }, id);
    }
  }

  function markOptimisticUserMessageAccepted(paneId, messageId, submissionMode, renderNow, serverSentAt) {
    const id = String(paneId || '');
    const acceptedAt = Date.now();
    const mode = String(submissionMode || '');
    const next = optimisticMessagesForPane(id).map(message => {
      if (String(message.id || '') !== String(messageId || '')) return message;
      return {
        ...message,
        pending: mode !== 'steer',
        _transportAccepted: true,
        _acceptedAt: acceptedAt,
        _serverSentAt: Math.max(0, Number(serverSentAt || 0)),
        _submissionMode: mode,
        _uncertain: false,
        _uncertainDetail: '',
      };
    });
    if (next.length) optimisticUserMessagesByPane.set(id, next);
    persistOptimisticSendJournal();
    if (renderNow !== false && claudeTarget && String(claudeTarget.id || '') === id) {
      renderTranscriptWithOptimisticUserMessages(transcriptCache, { force: true }, id);
    }
  }

  function cancelOptimisticTranscriptRefresh(paneId) {
    const id = String(paneId || '');
    const refresh = optimisticTranscriptRefreshByPane.get(id);
    if (refresh && refresh.timer) clearTimeout(refresh.timer);
    optimisticTranscriptRefreshByPane.delete(id);
  }

  function cancelOptimisticTranscriptRefreshesForPane(paneId) {
    cancelOptimisticTranscriptRefresh(paneId);
    cancelTerminalTranscriptRefresh(paneId);
    cancelPostRewindSettleRefresh(paneId);
  }

  function scheduleOptimisticTranscriptRefresh(paneId) {
    const id = String(paneId || '');
    const delays = [150, 350, 700, 1200, 1800, 2500, 3000, 3000];
    cancelOptimisticTranscriptRefresh(id);
    const refresh = { attempt: 0, timer: 0 };
    optimisticTranscriptRefreshByPane.set(id, refresh);

    const scheduleNext = () => {
      const stillUnconfirmed = optimisticMessagesForPane(id).length > 0;
      const stillCurrent = claudeTarget && String(claudeTarget.id || '') === id;
      if (!stillUnconfirmed || !stillCurrent || !claudeUiIsActive()
        || refresh.attempt >= delays.length
        || optimisticTranscriptRefreshByPane.get(id) !== refresh) {
        cancelOptimisticTranscriptRefresh(id);
        return;
      }
      const delay = delays[refresh.attempt++];
      refresh.timer = setTimeout(async () => {
        refresh.timer = 0;
        if (optimisticTranscriptRefreshByPane.get(id) !== refresh) return;
        const unconfirmedNow = optimisticMessagesForPane(id).length > 0;
        const currentNow = claudeTarget && String(claudeTarget.id || '') === id;
        if (!unconfirmedNow || !currentNow || !claudeUiIsActive()) {
          cancelOptimisticTranscriptRefresh(id);
          return;
        }
        await loadTranscriptQuiet({ revalidate: true }).catch(() => {});
        scheduleNext();
      }, delay);
    };
    scheduleNext();
  }

  function cancelCompletionTranscriptSettle(paneId) {
    const id = String(paneId || '');
    const refresh = completionTranscriptSettleByPane.get(id);
    if (refresh && refresh.timer) clearTimeout(refresh.timer);
    completionTranscriptSettleByPane.delete(id);
  }

  function cancelCompletionTranscriptSettles() {
    Array.from(completionTranscriptSettleByPane.keys())
      .forEach(cancelCompletionTranscriptSettle);
  }

  function scheduleCompletionTranscriptSettle(paneId) {
    const id = String(paneId || '');
    if (!id) return;
    cancelCompletionTranscriptSettle(id);
    const refresh = { attempt: 0, timer: 0 };
    completionTranscriptSettleByPane.set(id, refresh);

    const scheduleNext = () => {
      if (
        completionTranscriptSettleByPane.get(id) !== refresh
        || refresh.attempt >= COMPLETION_TRANSCRIPT_SETTLE_DELAYS_MS.length
      ) {
        cancelCompletionTranscriptSettle(id);
        return;
      }
      const delay = COMPLETION_TRANSCRIPT_SETTLE_DELAYS_MS[refresh.attempt++];
      refresh.timer = setTimeout(async () => {
        refresh.timer = 0;
        if (completionTranscriptSettleByPane.get(id) !== refresh) return;
        const stillCurrent = claudeTarget && String(claudeTarget.id || '') === id;
        if (!stillCurrent || !claudeUiIsActive()) {
          cancelCompletionTranscriptSettle(id);
          return;
        }
        // A named-session SSE completion edge can be missed entirely. Refresh
        // both authorities: transcript alone can contain the final answer while
        // the picker/header still holds the last optimistic "working" snapshot.
        await Promise.all([
          loadSnapshot({ revalidate: true }).catch(() => {}),
          loadTranscriptQuiet({
            force: true,
            revalidate: true,
          }).catch(() => {}),
        ]);
        if (completionTranscriptSettleByPane.get(id) === refresh) scheduleNext();
      }, delay);
    };
    scheduleNext();
  }

  function cancelTerminalTranscriptRefresh(paneId) {
    const id = String(paneId || '');
    const refresh = terminalTranscriptRefreshByPane.get(id);
    if (refresh && Array.isArray(refresh.timers)) {
      refresh.timers.forEach(timer => clearTimeout(timer));
    }
    terminalTranscriptRefreshByPane.delete(id);
  }

  function scheduleTerminalTranscriptRefresh(paneId) {
    const id = String(paneId || '');
    if (!id) return;
    const delays = [80, 320, 900];
    cancelTerminalTranscriptRefresh(id);
    const refresh = { timers: [] };
    terminalTranscriptRefreshByPane.set(id, refresh);
    refresh.timers = delays.map((delay, index) => setTimeout(async () => {
      if (terminalTranscriptRefreshByPane.get(id) !== refresh) return;
      const stillCurrent = claudeTarget && String(claudeTarget.id || '') === id;
      if (!stillCurrent || !claudeUiIsActive()) {
        cancelTerminalTranscriptRefresh(id);
        return;
      }
      await loadTranscriptQuiet({ force: true, forceBottom: true, revalidate: true }).catch(() => {});
      if (index === delays.length - 1
        && terminalTranscriptRefreshByPane.get(id) === refresh) {
        terminalTranscriptRefreshByPane.delete(id);
      }
    }, delay));
  }

  function cancelPostRewindSettleRefresh(paneId) {
    const id = String(paneId || '');
    const refresh = postRewindSettleRefreshByPane.get(id);
    if (refresh && refresh.timer) clearTimeout(refresh.timer);
    postRewindSettleRefreshByPane.delete(id);
  }

  function cancelPostRewindSettleRefreshes() {
    Array.from(postRewindSettleRefreshByPane.keys())
      .forEach(cancelPostRewindSettleRefresh);
  }

  function schedulePostRewindSettleRefresh(paneId) {
    const id = String(paneId || '');
    if (!id) return;
    cancelPostRewindSettleRefresh(id);
    const refresh = { attempt: 0, timer: 0 };
    postRewindSettleRefreshByPane.set(id, refresh);

    const scheduleNext = () => {
      if (
        postRewindSettleRefreshByPane.get(id) !== refresh
        || refresh.attempt >= POST_REWIND_SETTLE_DELAYS_MS.length
      ) {
        cancelPostRewindSettleRefresh(id);
        return;
      }
      const delay = POST_REWIND_SETTLE_DELAYS_MS[refresh.attempt++];
      refresh.timer = setTimeout(async () => {
        refresh.timer = 0;
        if (postRewindSettleRefreshByPane.get(id) !== refresh) return;
        const stillCurrent = claudeTarget && String(claudeTarget.id || '') === id;
        if (!stillCurrent || !claudeUiIsActive()) {
          cancelPostRewindSettleRefresh(id);
          return;
        }
        await Promise.all([
          loadTranscriptQuiet({
            force: true,
            forceBottom: true,
            revalidate: true,
          }).catch(() => {}),
          loadSnapshot({ revalidate: true }).catch(() => {}),
        ]);
        if (postRewindSettleRefreshByPane.get(id) === refresh) scheduleNext();
      }, delay);
    };
    scheduleNext();
  }

  function messageKind(msg) {
    return String((msg && (msg.kind || msg.type)) || 'text').toLowerCase();
  }

  function isActivityMessage(msg) {
    const kind = messageKind(msg);
    if (kind === 'tool_use' || kind === 'tool_result' || kind === 'thinking' || kind === 'reasoning') return true;
    return String((msg && msg.role) || '').toLowerCase() === 'tool';
  }

  function isUserMessage(msg) {
    return String((msg && msg.role) || '').toLowerCase() === 'user';
  }

  function isSystemMessage(msg) {
    const kind = messageKind(msg);
    const role = String((msg && msg.role) || '').toLowerCase();
    return role === 'system' || kind === 'system_event';
  }

  function systemEventSeverity(msg) {
    const identity = [
      msg && msg.code,
      msg && msg.event_family,
      msg && msg.raw_type,
    ].map(value => String(value || '').toLowerCase()).join(' ');
    // A user or CLI stop is a lifecycle notice, not a failure. This defensive
    // rule also repairs historical rows that were stored with severity=error.
    if (/interrupt|abort|cancel|stopp?ed/.test(identity)) return 'info';
    const explicit = String((msg && msg.severity) || '').toLowerCase();
    if (explicit === 'error' || explicit === 'warning' || explicit === 'info') return explicit;
    if (/error|fail/.test(identity)) return 'error';
    if (/warn|compact|rate|limit|rewind/.test(identity)) return 'warning';
    return 'info';
  }

  function systemEventLabel(msg, severity) {
    const identity = [msg && msg.code, msg && msg.event_family, msg && msg.raw_type]
      .map(value => String(value || '').toLowerCase()).join(' ');
    if (/interrupt|abort|cancel|stopp?ed/.test(identity)) return '系统 · 已停止';
    if (severity === 'error') return '系统 · 错误';
    if (severity === 'warning') return '系统 · 警告';
    return '系统提示';
  }

  function systemEventDedupeKey(msg) {
    if (!isSystemMessage(msg)) return '';
    const text = String(messageText(msg) || '').replace(/\s+/g, ' ').trim().slice(0, 240);
    const code = String((msg && msg.code) || '').trim();
    return (code || 'system') + '\x1e' + text;
  }


  function isMeaningfulProse(msg) {
    if (isActivityMessage(msg) || isUserMessage(msg) || isSystemMessage(msg)) return false;
    const kind = messageKind(msg);
    if (kind === 'terminal') return true;
    const text = messageText(msg);
    if (!text) return false;
    // Tiny status tokens are not prose phases.
    if (/^(true|false|null|ok|done)$/i.test(text)) return false;
    return true;
  }

  function isTerminalMode() {
    if (!claudeTarget) return false;
    const b = paneBackend(claudeTarget);
    return b === 'terminal' || isTerminalBackend(b);
  }

  function makeTerminalSurface(text) {
    const wrap = document.createElement('div');
    wrap.className = 'cl-terminal-surface';
    const head = document.createElement('div');
    head.className = 'cl-msg-head';
    head.appendChild(makeAvatarEl('assistant', 'terminal'));
    const roleEl = document.createElement('span');
    roleEl.className = 'cl-role assistant';
    roleEl.textContent = 'Terminal';
    head.appendChild(roleEl);
    const live = document.createElement('span');
    live.className = 'cl-term-live-tag';
    live.textContent = 'live';
    head.appendChild(live);
    wrap.appendChild(head);
    const pre = document.createElement('pre');
    pre.className = 'cl-terminal-pre';
    pre.textContent = text || '';
    wrap.appendChild(pre);
    return wrap;
  }

  function compactOneLine(text, max) {
    const s = String(text || '').replace(/\s+/g, ' ').trim();
    const lim = max || 72;
    if (s.length <= lim) return s;
    return s.slice(0, lim - 1) + '…';
  }

  function firstMeaningfulLine(text) {
    return String(text || '')
      .split('\n')
      .map(l => l.trim())
      .filter(Boolean)
      .find(l => !/^exit:\s*\d+/i.test(l) && !/^#\s*$/.test(l) && !isDirtyTitleLine(l)) || '';
  }

  function isDirtyTitleLine(line) {
    const s = String(line || '').trim();
    if (!s) return true;
    if (/^(true|false|null|undefined|NaN)$/i.test(s)) return true;
    if (/^[{[<]/.test(s)) return true;
    if (/^(function |const |let |var |import |export |class |html\[|setTimeout|addEventListener)/i.test(s)) return true;
    if (/\bfunction\s+\w+\s*\(/.test(s)) return true;
    if (/[{};]\s*$/.test(s) && /[=:]/.test(s) && s.length > 24) return true; // code-ish
    if (/^\d+:/.test(s)) return true; // rg/line-number dumps: "3708:.cl-tool{"
    if (/has been (created|updated|written)|Wrote file successfully|string to replace was not found/i.test(s)) return true;
    if (/^btn\.|^document\.|^window\.|textContent\s*=|setText\(|paneBadge\(/.test(s)) return true;
    if (/^return\s+['"`]/.test(s) || s === '}' || s === '};') return true;
    if (/^-\s*rw-|^drwx|^\.\/|^\.\.\//.test(s)) return true;
    if (/^\/Users\/|^\/opt\/|^\/home\//.test(s) && !/\s/.test(s)) return true; // bare abs path
    // long absolute paths as the whole subject (wc -l style "621 /Users/...")
    if (/^\d+\s+\/Users\//.test(s)) return true;
    return false;
  }

  function displayPath(path, cwd) {
    let raw = String(path || '').trim().replace(/^file:\/\//, '');
    if (!raw) return '';
    const rootPrefix = HERDR_SYSTEM_SHELL_CWD ? HERDR_SYSTEM_SHELL_CWD.replace(/\/+$/, '') : '';
    try {
      const genericRepo = raw.match(/^\/(?:Users|home)\/[^/]+\/[^/]+\/(?:repos|worktrees)\/[^/]+\/(.+)$/);
      if (cwd && raw.startsWith(String(cwd).replace(/\/+$/, '') + '/')) {
        raw = raw.slice(String(cwd).replace(/\/+$/, '').length + 1);
      } else if (rootPrefix && raw.startsWith(rootPrefix + '/repos/')) {
        const rest = raw.slice((rootPrefix + '/repos/').length);
        const parts = rest.split('/');
        raw = parts.length > 1 ? parts.slice(1).join('/') : rest;
      } else if (rootPrefix && raw.startsWith(rootPrefix + '/worktrees/')) {
        const rest = raw.slice((rootPrefix + '/worktrees/').length);
        const parts = rest.split('/');
        raw = parts.length > 1 ? parts.slice(1).join('/') : rest;
      } else if (genericRepo) {
        raw = genericRepo[1];
      } else if (rootPrefix && raw.startsWith(rootPrefix + '/')) {
        raw = raw.slice(rootPrefix.length + 1);
      } else if (/^\/(?:Users|home)\/[^/]+\//.test(raw)) {
        raw = raw.replace(/^\/(?:Users|home)\/[^/]+\//, '~/');
      } else if (raw.startsWith('/opt/homebrew/')) {
        raw = '…/' + raw.split('/').slice(-2).join('/');
      }
    } catch (_) {}
    const segs = raw.split('/').filter(Boolean);
    if (segs.length > 3) raw = '…/' + segs.slice(-2).join('/');
    return compactOneLine(raw, 56);
  }

  function toolNameOf(msg) {
    return String((msg && (msg.tool || msg.name || msg.tool_name)) || '').trim();
  }

  function toolCallIdOf(msg) {
    return String((msg && (msg.tool_use_id || msg.tool_call_id || msg.call_id || msg.id)) || '').trim();
  }

  function parseToolArgs(text) {
    const raw = String(text || '').trim();
    if (!raw) return null;
    const payload = (raw.startsWith('{') || raw.startsWith('['))
      ? raw
      : ((raw.match(/(\{[\s\S]*\}|\[[\s\S]*\])\s*$/) || [])[1] || '');
    if (payload) {
      try {
        const parsed = JSON.parse(payload);
        if (parsed && typeof parsed === 'object') return parsed;
      } catch (_) {}
    }
    const out = {};
    const mCmd = raw.match(/"(?:command|cmd|path|target_file|file_path|pattern|query)"\s*:\s*"((?:\\.|[^"\\])*)"/);
    if (mCmd) {
      const key = (raw.match(/"(command|cmd|path|target_file|file_path|pattern|query)"/) || [])[1];
      if (key) out[key] = mCmd[1].replace(/\\"/g, '"');
      return out;
    }
    return null;
  }

  function toolCopyPath(args, fallbackText) {
    const payload = args && typeof args === 'object' ? args : {};
    const fromArgs = String(
      payload.target_file || payload.file_path || payload.path || payload.filename || ''
    ).trim();
    if (fromArgs) return fromArgs;
    const line = String(fallbackText || '').trim();
    const match = line.match(/(?:^|[\s"`'(=])((?:\/|~\/|[A-Za-z]:\\)[^\s"'`]+)/);
    return match ? match[1] : '';
  }

  function classifyTool(tool, args) {
    const t = String(tool || '').toLowerCase();
    if (/thinking|reasoning/.test(t)) return 'thought';
    if (/run_terminal|bash|shell|exec|command|terminal/.test(t)) return 'run';
    if (/read_file|read|view|open_file|open_page|read_image/.test(t)) return 'read';
    if (/write|search_replace|str_replace|apply_patch|edit|create_file/.test(t)) return 'edit';
    if (/grep|rg|glob|search|list_dir|^ls$/.test(t)) return 'search';
    if (/web_search|browser|bb-browser|screenshot/.test(t)) return 'run';
    if (args) {
      if (args.command || args.cmd) return 'run';
      if (args.target_file || args.file_path || args.path) {
        if (args.old_string || args.new_string || args.content) return 'edit';
        return 'read';
      }
      if (args.pattern || args.query) return 'search';
    }
    return 'run';
  }

  function cleanCommandSubject(cmd) {
    let s = String(cmd || '').trim();
    if (!s) return '';
    // collapse absolute paths inside commands first
    s = s.replace(/\/(?:Users|home)\/[^/\s]+\/[^/\s]+\/(?:repos|worktrees)\/[^/\s]+\/(\S+)/g, '$1');
    s = s.replace(/\/(?:Users|home)\/[^/\s]+\/(\S+)/g, '~/$1');
    s = s.replace(/\/opt\/homebrew\/\S+/g, (m) => '…/' + m.split('/').slice(-2).join('/'));
    if (/\/Users\/|\/opt\/homebrew\//.test(s)) return '';
    if (isDirtyTitleLine(s)) return '';
    // reject pure code snippets still
    if (/setText\(|return '|return "|=>|setDisabled\(|classList\.|getElementById\(|if \(/.test(s)) return '';
    if (/\/\*|\*\/|^\s*\/\//.test(s)) return '';
    if (/^[\w.-]+\.(html|js|css|py):\d+:/.test(s)) return ''; // file:line: content dumps
    return compactOneLine(s, 64);
  }

  function unwrapToolCallText(text) {
    const raw = String(text || '').trim();
    const m = raw.match(/^[A-Za-z_][A-Za-z0-9_.-]*\(([\s\S]*)\)$/);
    return m ? String(m[1] || '').trim() : raw;
  }

  function firstThoughtHeadline(text) {
    const lines = String(text || '').split('\n');
    for (const raw of lines) {
      let s = String(raw || '').trim();
      if (!s) continue;
      s = s.replace(/^#+\s*/, '').replace(/^\*\*([^*]+)\*\*[:：]?\s*/, '$1 ').replace(/[`*_]+/g, '').trim();
      if (!s || isDirtyTitleLine(s)) continue;
      return compactOneLine(s, 54);
    }
    return '思考中…';
  }

  function shortBasename(text) {
    const s = String(text || '').trim().replace(/[)）]+$/, '');
    if (!s) return '';
    const parts = s.split('/').filter(Boolean);
    return parts.length ? parts[parts.length - 1] : s;
  }

  function extractSubject(verb, tool, args, fallbackText) {
    args = args || {};
    if (verb === 'run') {
      const cmd = String(args.CommandLine || args.command || args.cmd || '').trim();
      const cleaned = cleanCommandSubject(cmd);
      if (cleaned) return cleaned;
    }
    if (verb === 'read' || verb === 'edit') {
      const p = args.Path || args.target_file || args.file_path || args.path || args.filename;
      if (p) return displayPath(p, claudeTarget && claudeTarget.cwd);
    }
    if (verb === 'search') {
      const pat = args.pattern || args.query || args.glob;
      if (pat && !isDirtyTitleLine(String(pat))) return compactOneLine(String(pat), 48);
    }
    const unwrapped = unwrapToolCallText(fallbackText);
    const line = firstMeaningfulLine(unwrapped);
    if (line && !isDirtyTitleLine(line)) {
      const m = line.match(/\/[\w.@%+=:-]+(?:\/[\w.@%+=:-]+)+/);
      if ((verb === 'read' || verb === 'edit') && m) return displayPath(m[0], claudeTarget && claudeTarget.cwd);
      if (verb === 'run') {
        const cleaned = cleanCommandSubject(line);
        if (cleaned) return cleaned;
      } else {
        return compactOneLine(line, 56);
      }
    }
    if (tool && !isDirtyTitleLine(tool)) return compactOneLine(String(tool).replace(/_/g, ' '), 40);
    return '';
  }

  function safeResultOnlyTitle(resultText, isErr) {
    const raw = stripToolNoise(resultText);
    const lines = Math.max(1, (raw.match(/\n/g) || []).length + 1);
    if (/^Read image file:|Screenshot\/|\.png|\.jpe?g/i.test(raw.slice(0, 120))) {
      return { verb: 'read', subject: 'image', failed: isErr };
    }
    if (/exit:\s*\d+/i.test(raw) || /daemon|curl |bb-browser|nginx|launchctl/i.test(raw.slice(0, 200))) {
      return { verb: 'run', subject: 'command · ' + lines + ' lines', failed: isErr || /exit:\s*[1-9]/i.test(raw) };
    }
    if (/Found\s+\d+\s+matching|at least\s+\d+\s+matching|<workspace_result/i.test(raw) || /\.(js|ts|py|css):\d+/.test(raw.slice(0, 300))) {
      const m = raw.match(/Found\s+(?:at least\s+)?(\d+)\s+matching/i);
      return { verb: 'search', subject: (m ? m[1] : lines) + ' matches', failed: isErr };
    }
    if (/has been (created|updated|written)|Wrote file/i.test(raw)) {
      const m = raw.match(/\/[\w.@%+=:-]+(?:\/[\w.@%+=:-]+)+\.\w+/);
      return { verb: 'edit', subject: m ? displayPath(m[0], claudeTarget && claudeTarget.cwd) : 'file', failed: isErr };
    }
    const first = firstMeaningfulLine(raw);
    if (!first || isDirtyTitleLine(first)) {
      return { verb: 'run', subject: 'tool output · ' + lines + ' lines', failed: isErr };
    }
    const cleaned = cleanCommandSubject(first);
    if (cleaned) return { verb: 'run', subject: cleaned, failed: isErr };
    return { verb: 'run', subject: 'tool output · ' + lines + ' lines', failed: isErr };
  }

  function formatActivityTitle(verb, subject, failed) {
    const vmap = { run: 'Run', read: 'Read', edit: 'Edit', search: 'Search', thought: 'Thought', browse: 'Run', tool: 'Run' };
    const v = vmap[verb] || 'Run';
    const sub = subject || (verb === 'thought' ? 'Thinking…' : 'step');
    return { verb: v, subject: sub, title: v + ' ' + sub + (failed ? ' · failed' : '') };
  }

  function buildActivityItems(activityMsgs) {
    // Pair tool_use -> results by id across the whole phase; FIFO for un-id'd.
    const items = [];
    const useMap = new Map(); // id -> {msg, results:[]}
    const order = [];
    const pendingUnpairedResults = [];

    activityMsgs.forEach((msg, idx) => {
      const kind = messageKind(msg);
      if (kind === 'thinking' || kind === 'reasoning') {
        const text = messageText(msg);
        const sec = Number(msg.duration_seconds || msg.duration || msg.since_seconds) || 0;
        const headline = firstThoughtHeadline(text);
        const subject = sec > 0
          ? ('for ' + (sec % 1 ? sec.toFixed(1) : sec) + 's' + (headline && headline !== '思考中…' ? ' · ' + headline : ''))
          : headline;
        items.push({
          id: 'th_' + (toolCallIdOf(msg) || idx),
          seq: idx,
          verb: 'thought',
          subject,
          title: formatActivityTitle('thought', subject, false).title,
          failed: false,
          running: false,
          detail: text,
          kind: 'thinking',
          preview: compactOneLine(text, 280),
        });
        return;
      }
      if (kind === 'tool_use') {
        const id = toolCallIdOf(msg) || ('use_' + idx);
        const entry = { msg, results: [], idx };
        useMap.set(id, entry);
        order.push(id);
        return;
      }
      // tool_result / role=tool
      const rid = toolCallIdOf(msg);
      if (rid && useMap.has(rid)) {
        useMap.get(rid).results.push(msg);
        return;
      }
      // try FIFO match to oldest use without results
      let matched = false;
      for (const id of order) {
        const e = useMap.get(id);
        if (e && !e.results.length) {
          e.results.push(msg);
          matched = true;
          break;
        }
      }
      if (!matched) pendingUnpairedResults.push({ msg, idx });
    });

    order.forEach((id) => {
      const e = useMap.get(id);
      if (!e) return;
      const useText = messageText(e.msg);
      const args = parseToolArgs(useText);
      const tool = toolNameOf(e.msg);
      const verb = classifyTool(tool, args);
      const detail = e.results.length
        ? e.results.map(r => stripToolNoise(messageText(r))).filter(Boolean).join('\n\n')
        : useText;
      const failed = e.results.some(r => r.is_error || r.error) || /exit:\s*[1-9]/im.test(detail);
      const subject = extractSubject(verb, tool, args, useText)
        || (e.results.length ? safeResultOnlyTitle(detail, failed).subject : compactOneLine(tool.replace(/_/g, ' ') || 'step', 40));
      const fmt = formatActivityTitle(verb, subject, failed);
      items.push({
        id: 'tu_' + id,
        seq: e.idx,
        verb,
        subject: fmt.subject,
        title: fmt.title,
        copyPath: toolCopyPath(args, useText),
        failed,
        running: e.results.length === 0,
        detail,
        kind: 'tool',
        preview: compactOneLine(stripToolNoise(detail).split('\n').filter(Boolean).slice(0, 4).join(' · '), 220),
      });
    });

    pendingUnpairedResults.forEach(({ msg, idx }) => {
      const text = stripToolNoise(messageText(msg));
      const isErr = !!(msg.is_error || msg.error) || /exit:\s*[1-9]/im.test(text);
      const safe = safeResultOnlyTitle(text, isErr);
      const fmt = formatActivityTitle(safe.verb, safe.subject, safe.failed);
      items.push({
        id: 'tr_' + (toolCallIdOf(msg) || idx),
        seq: idx,
        verb: safe.verb,
        subject: fmt.subject,
        title: fmt.title,
        failed: safe.failed,
        running: false,
        detail: text,
        kind: 'tool',
        preview: compactOneLine(text.split('\n').filter(Boolean).slice(0, 3).join(' · '), 220),
      });
    });

    items.sort((a, b) => (a.seq || 0) - (b.seq || 0));
    return items;
  }

  function groupLiveActivityItems(items) {
    const list = Array.isArray(items) ? items : [];
    const grouped = [];

    function flushBucket(bucket) {
      if (!bucket.length) return;
      if (bucket.length === 1) {
        grouped.push(bucket[0]);
        return;
      }
      const first = bucket[0];
      const last = bucket[bucket.length - 1];
      const verb = first.verb || 'run';
      const uniqueNames = [];
      bucket.forEach(it => {
        const label = (verb === 'read' || verb === 'edit')
          ? (shortBasename(it.subject) || it.subject)
          : compactOneLine(it.subject, 26);
        if (label && !uniqueNames.includes(label)) uniqueNames.push(label);
      });
      const previewList = uniqueNames.slice(0, 3).join(', ') + (uniqueNames.length > 3 ? '…' : '');
      let verbLabel = '执行';
      let subject = '';
      if (verb === 'thought') {
        verbLabel = '思考';
        const latestHead = last.subject && last.subject !== '思考中…' ? last.subject : '';
        subject = latestHead ? (bucket.length + ' 段 · ' + latestHead) : (bucket.length + ' 段思考');
      } else if (verb === 'read') {
        verbLabel = '查看';
        subject = bucket.length + ' 个文件' + (previewList ? '（' + previewList + '）' : '');
      } else if (verb === 'edit') {
        verbLabel = '修改';
        subject = bucket.length + ' 个文件' + (previewList ? '（' + previewList + '）' : '');
      } else if (verb === 'search') {
        verbLabel = '检索';
        subject = bucket.length + ' 次' + (previewList ? '（' + previewList + '）' : '');
      } else {
        verbLabel = '执行';
        subject = bucket.length + ' 条命令' + (previewList ? '（' + previewList + '）' : '');
      }
      const combinedDetail = bucket
        .map((it, i) => '[' + (i + 1) + '] ' + (it.subject || '') + (it.detail ? '\n' + it.detail : ''))
        .join('\n\n');
      grouped.push({
        id: 'grp_' + first.id + '_' + bucket.length,
        verb,
        verbLabel,
        subject,
        title: verbLabel + ' ' + subject,
        failed: bucket.some(it => it.failed),
        running: bucket.some(it => it.running),
        detail: combinedDetail,
        kind: first.kind,
        preview: last.preview || '',
        rawCount: bucket.length,
      });
    }

    let bucket = [];
    let bucketVerb = '';
    for (let i = 0; i < list.length; i += 1) {
      const it = list[i];
      const v = it.verb || 'run';
      // Keep running or failed items standalone so active work & errors stand out
      if (it.running || it.failed) {
        flushBucket(bucket);
        bucket = [];
        bucketVerb = '';
        flushBucket([it]);
        continue;
      }
      if (bucket.length && v === bucketVerb) {
        bucket.push(it);
      } else {
        flushBucket(bucket);
        bucket = [it];
        bucketVerb = v;
      }
    }
    flushBucket(bucket);
    return grouped;
  }

  function formatEarlierActionsSummary(hiddenItems) {
    const counts = { read: 0, run: 0, edit: 0, search: 0, thought: 0 };
    let totalRaw = 0;
    (hiddenItems || []).forEach(it => {
      const n = Number(it.rawCount || 1);
      totalRaw += n;
      const v = it.verb || 'run';
      if (counts[v] != null) counts[v] += n;
      else counts.run += n;
    });
    const parts = [];
    if (counts.read) parts.push(counts.read + ' 次读取');
    if (counts.run) parts.push(counts.run + ' 条命令');
    if (counts.edit) parts.push(counts.edit + ' 次修改');
    if (counts.search) parts.push(counts.search + ' 次检索');
    if (counts.thought) parts.push(counts.thought + ' 段思考');
    return '… 已收起前面 ' + totalRaw + ' 项操作' + (parts.length ? '（' + parts.join('、') + '）' : '') + ' · 点击展开';
  }

  function activitySummaryText(items) {
    const counts = { Run: 0, Read: 0, Edit: 0, Search: 0, Thought: 0 };
    let failed = 0;
    items.forEach((it) => {
      if (it.failed) failed += 1;
      const v = (it.title || '').split(' ')[0];
      if (counts[v] != null) counts[v] += 1;
      else if (it.verb === 'thought') counts.Thought += 1;
      else if (it.verb === 'read') counts.Read += 1;
      else if (it.verb === 'edit') counts.Edit += 1;
      else if (it.verb === 'search') counts.Search += 1;
      else counts.Run += 1;
    });
    const bits = [items.length + ' 步'];
    ['Run', 'Read', 'Edit', 'Search', 'Thought'].forEach((k) => {
      if (counts[k]) bits.push(counts[k] + ' ' + k);
    });
    if (failed) bits.push(failed + ' failed');
    return bits.join(' · ');
  }

  function makeActivityRun(activityMsgs, opts) {
    opts = opts || {};
    const items = buildActivityItems(activityMsgs);
    const backend = currentBackend() || 'agent';
    const isLive = !!opts.isLive;
    const busyNow = opts.busyNow != null
      ? !!opts.busyNow
      : !!(claudeTarget && isBusyPaneStatus(paneState(claudeTarget)));
    const runId = 'activity-run-' + (++activityRunSeq);

    const section = document.createElement('section');
    section.className = 'cl-activity-run backend-' + backend + (isLive ? ' is-live' : ' is-history');
    section.setAttribute('aria-label', isLive ? '本轮工作步骤' : '历史工作步骤');
    section.style.setProperty(
      '--activity-accent',
      backend === 'claude' ? 'var(--agent-sage-strong, var(--green))'
        : (backend === 'codex' || backend === 'agy' || backend === 'gemini') ? 'var(--agent-blue, var(--blue))'
          : backend === 'grok' ? 'var(--agent-purple, var(--purple))'
            : backend === 'cursor' ? 'var(--agent-cursor, var(--cyan))'
              : backend === 'kimi' ? 'var(--agent-kimi, var(--cyan))'
                : 'var(--agent-muted, var(--sub))'
    );

    if (!items.length) return section;

    // History turn: one-line summary by default
    if (!isLive) {
      const summaryBtn = document.createElement('button');
      summaryBtn.type = 'button';
      summaryBtn.className = 'cl-activity-summary';
      summaryBtn.setAttribute('aria-expanded', 'false');
      summaryBtn.setAttribute('aria-controls', runId);
      const sumLabel = document.createElement('span');
      sumLabel.className = 'cl-activity-summary-label';
      sumLabel.textContent = activitySummaryText(items);
      const sumMeta = document.createElement('span');
      sumMeta.className = 'cl-activity-meta';
      sumMeta.textContent = items.some(i => i.failed) ? '含失败 · 点开查看' : '已完成 · 点开查看';
      summaryBtn.appendChild(sumLabel);
      summaryBtn.appendChild(sumMeta);
      section.appendChild(summaryBtn);

      const steps = buildActivityStepsList(items, {
        id: runId,
        expandLast: false,
        forceAllClosed: true,
        busyNow: false,
      });
      steps.hidden = true;
      section.appendChild(steps);
      summaryBtn.addEventListener('click', () => {
        const open = steps.hidden;
        steps.hidden = !open;
        summaryBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
        section.classList.toggle('is-expanded', open);
      });
      return section;
    }

    // Live / current turn: group consecutive actions like agy terminal and keep top 5 rows
    const liveItems = groupLiveActivityItems(items);
    const steps = buildActivityStepsList(liveItems, {
      id: runId,
      expandLast: true,
      forceAllClosed: false,
      busyNow,
    });
    const keepTail = 5;
    if (liveItems.length > keepTail) {
      const hiddenSlice = liveItems.slice(0, liveItems.length - keepTail);
      const earlierBtn = document.createElement('button');
      earlierBtn.type = 'button';
      earlierBtn.className = 'cl-activity-earlier';
      earlierBtn.textContent = formatEarlierActionsSummary(hiddenSlice);
      const lis = steps.querySelectorAll(':scope > .cl-activity-step');
      for (let i = 0; i < Math.max(0, lis.length - keepTail); i++) {
        if (!lis[i].classList.contains('is-failed')) lis[i].hidden = true;
      }
      earlierBtn.addEventListener('click', () => {
        lis.forEach(li => { li.hidden = false; });
        earlierBtn.remove();
      });
      section.appendChild(earlierBtn);
    }
    section.appendChild(steps);
    return section;
  }

  function buildActivityStepsList(items, opts) {
    opts = opts || {};
    const ol = document.createElement('ol');
    ol.className = 'cl-activity-steps';
    if (opts.id) ol.id = opts.id;
    const lastIdx = items.length - 1;

    items.forEach((item, idx) => {
      const isLast = idx === lastIdx;
      const remembered = Object.prototype.hasOwnProperty.call(activityOpenState, item.id)
        ? !!activityOpenState[item.id]
        : null;
      let preferOpen = false;
      if (!opts.forceAllClosed) {
        if (remembered != null) preferOpen = remembered;
        else if (opts.expandLast && isLast) preferOpen = true;
        else if (item.failed && isLast) preferOpen = true;
        else if (item.running) preferOpen = true;
      } else if (remembered != null) {
        preferOpen = remembered;
      }

      const li = document.createElement('li');
      li.className = 'cl-activity-step'
        + (item.failed ? ' is-failed' : '')
        + (item.running || (isLast && opts.busyNow) ? ' is-running' : '')
        + (preferOpen ? ' is-open' : '');
      li.dataset.verb = item.verb || 'run';
      li.dataset.stepId = item.id;

      const rail = document.createElement('span');
      rail.className = 'cl-activity-rail';
      rail.setAttribute('aria-hidden', 'true');
      rail.textContent = item.verb === 'thought' ? '○' : (item.failed ? '✕' : '•');

      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.className = 'cl-activity-toggle';
      const stepBodyId = (opts.id || 'run') + '-step-' + idx;
      toggle.setAttribute('aria-expanded', preferOpen ? 'true' : 'false');
      toggle.setAttribute('aria-controls', stepBodyId);

      const verbEl = document.createElement('span');
      verbEl.className = 'cl-activity-verb';
      const vmap = { run: 'Run', read: 'Read', edit: 'Edit', search: 'Search', thought: 'Thought', tool: 'Run', browse: 'Run' };
      verbEl.textContent = item.verbLabel || vmap[item.verb] || 'Run';

      const subEl = document.createElement('span');
      subEl.className = 'cl-activity-subject';
      subEl.textContent = item.subject || item.title.replace(/^(Run|Read|Edit|Search|Thought|执行|查看|修改|检索|思考)\s+/, '') || 'step';

      toggle.appendChild(verbEl);
      toggle.appendChild(subEl);
      if (item.copyPath) {
        toggle.title = item.copyPath + ' · 右键复制路径';
        toggle.addEventListener('contextmenu', event => {
          event.preventDefault();
          event.stopPropagation();
          copyWorkspacePath(item.copyPath, '已复制路径');
        });
      }
      if (item.failed) {
        const fail = document.createElement('span');
        fail.className = 'cl-activity-meta is-failed';
        fail.textContent = 'failed';
        toggle.appendChild(fail);
      }

      const preview = document.createElement('div');
      preview.className = 'cl-activity-preview';
      preview.id = stepBodyId;
      if (!preferOpen) preview.hidden = true;

      const previewText = document.createElement('div');
      previewText.className = 'cl-activity-preview-text';
      // Readable preview only (not full dump)
      if (item.kind === 'thinking') {
        previewText.textContent = String(item.detail || item.preview || '').split('\n').slice(0, 6).join('\n');
      } else {
        const lines = String(item.preview || item.detail || '')
          .split('\n')
          .map(l => l.trim())
          .filter(Boolean)
          .slice(0, 6);
        previewText.textContent = lines.join('\n') || '（无摘要）';
      }
      preview.appendChild(previewText);

      if (item.detail && item.detail.length > 120) {
        const rawBtn = document.createElement('button');
        rawBtn.type = 'button';
        rawBtn.className = 'cl-activity-raw-toggle';
        rawBtn.textContent = '查看原始输出';
        const raw = document.createElement('pre');
        raw.className = 'cl-activity-raw';
        raw.hidden = true;
        raw.textContent = String(item.detail).slice(0, 16000);
        rawBtn.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          const open = raw.hidden;
          raw.hidden = !open;
          rawBtn.textContent = open ? '收起原始输出' : '查看原始输出';
        });
        preview.appendChild(rawBtn);
        preview.appendChild(raw);
      }

      toggle.addEventListener('click', () => {
        const next = !li.classList.contains('is-open');
        // single-open within this list
        if (next) {
          ol.querySelectorAll('.cl-activity-step.is-open').forEach((other) => {
            if (other === li) return;
            other.classList.remove('is-open');
            const ot = other.querySelector('.cl-activity-toggle');
            const op = other.querySelector('.cl-activity-preview');
            if (ot) ot.setAttribute('aria-expanded', 'false');
            if (op) op.hidden = true;
            const oid = other.dataset.stepId;
            if (oid) activityOpenState[oid] = false;
          });
        }
        li.classList.toggle('is-open', next);
        toggle.setAttribute('aria-expanded', next ? 'true' : 'false');
        preview.hidden = !next;
        activityOpenState[item.id] = next;
      });

      li.appendChild(rail);
      li.appendChild(toggle);
      li.appendChild(preview);
      ol.appendChild(li);
    });
    return ol;
  }

  function avatarUrlFor(semantic, agentTag) {
    if (semantic === 'user') return AVATAR_MAP.user;
    if (semantic === 'system') return '';
    const b = String(agentTag || currentBackend() || '').toLowerCase();
    if (b.indexOf('claude') >= 0) return AVATAR_MAP.claude;
    if (b.indexOf('codex') >= 0) return AVATAR_MAP.codex;
    if (b.indexOf('grok') >= 0) return AVATAR_MAP.grok;
    if (b.indexOf('cursor') >= 0) return AVATAR_MAP.cursor;
    if (b.indexOf('kimi') >= 0) return AVATAR_MAP.kimi;
    if (b.indexOf('agy') >= 0 || b.indexOf('antigravity') >= 0) return AVATAR_MAP.agy;
    if (b.indexOf('gemini') >= 0) return AVATAR_MAP.gemini;
    if (b.indexOf('opencode') >= 0) return AVATAR_MAP.opencode;
    if (b.indexOf('term') >= 0 || b === 'shell' || b === 'zsh') return AVATAR_MAP.terminal;
    return AVATAR_MAP.terminal;
  }

  function makeAvatarEl(semantic, agentTag) {
    const url = avatarUrlFor(semantic, agentTag);
    const el = document.createElement(url ? 'img' : 'span');
    el.className = 'cl-avatar role-' + semantic
      + (semantic === 'assistant' && agentTag ? ' agent-' + String(agentTag).toLowerCase() : '');
    if (url) {
      el.src = url;
      el.alt = semantic === 'user' ? 'you' : (agentTag || 'assistant');
      el.width = 28;
      el.height = 28;
      el.decoding = 'async';
      el.loading = 'lazy';
    } else {
      el.textContent = '·';
    }
    return el;
  }

  function extractMessageImages(msg) {
    const out = [];
    const seen = new Set();
    const push = (url, name) => {
      const cleanUrl = String(url || '').trim();
      if (!cleanUrl || !cleanUrl.startsWith('/files-api/')) return;
      let dedupeKey = cleanUrl;
      try { dedupeKey = decodeURIComponent(cleanUrl); } catch (_) {}
      if (seen.has(dedupeKey) || out.length >= 12) return;
      seen.add(dedupeKey);
      out.push({ url: cleanUrl, name: String(name || 'image').trim() || 'image' });
    };
    if (msg && Array.isArray(msg.images)) {
      msg.images.forEach((item) => {
        if (item && typeof item === 'object') push(item.url, item.name);
      });
    }
    if (isUserMessage(msg)) {
      const txt = messageText(msg);
      const re = /(?:\/Users\/[^/\s"'`<>]+\/study\/|~\/study\/)?Screenshot\/([A-Za-z0-9._-]+\.(?:png|jpe?g|webp|gif))/gi;
      let m;
      while ((m = re.exec(txt)) !== null) {
        const fname = m[1];
        push(FILE_API + '/download?path=' + encodeURIComponent('Screenshot/' + fname), fname);
      }
    }
    return out;
  }

  function openChatImageLightbox(url, name, triggerEl) {
    if (!url || !String(url).startsWith('/files-api/')) return;
    const existing = document.getElementById('cl-img-lightbox');
    if (existing) existing.remove();
    const overlay = document.createElement('div');
    overlay.id = 'cl-img-lightbox';
    overlay.className = 'cl-img-lightbox';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', '查看原图：' + (name || '图片'));

    const card = document.createElement('div');
    card.className = 'cl-img-lightbox-card';

    const bar = document.createElement('div');
    bar.className = 'cl-img-lightbox-bar';
    const title = document.createElement('span');
    title.className = 'cl-img-lightbox-title';
    title.textContent = name || '图片预览';
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'cl-img-lightbox-close';
    closeBtn.setAttribute('aria-label', '关闭图片预览');
    closeBtn.textContent = '×';
    bar.appendChild(title);
    bar.appendChild(closeBtn);

    const img = document.createElement('img');
    img.className = 'cl-img-lightbox-img';
    img.src = url;
    img.alt = name || '图片预览';

    card.appendChild(bar);
    card.appendChild(img);
    overlay.appendChild(card);

    const close = () => {
      document.removeEventListener('keydown', onKey);
      overlay.remove();
      if (triggerEl && typeof triggerEl.focus === 'function') {
        try { triggerEl.focus(); } catch (_) {}
      }
    };
    const onKey = (ev) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        close();
      }
    };
    closeBtn.addEventListener('click', close);
    overlay.addEventListener('click', (ev) => {
      if (ev.target === overlay) close();
    });
    document.addEventListener('keydown', onKey);
    document.body.appendChild(overlay);
    try { closeBtn.focus(); } catch (_) {}
  }

  function makeProseBlock(msg, agentTag, opts) {
    opts = opts || {};
    const kind = messageKind(msg);
    const role = String(msg.role || 'assistant').toLowerCase();
    const semantic = role === 'user' ? 'user' : (isSystemMessage(msg) ? 'system' : 'assistant');
    const text = messageText(msg);
    const severity = systemEventSeverity(msg);
    const group = document.createElement('div');
    group.className = 'cl-msg-group role-' + semantic + (opts.continueTurn ? ' is-continue' : '')
      + (semantic === 'system' ? ' severity-' + severity : '');
    if (msg && (msg.pending || msg._optimistic)) group.classList.add('is-pending');
    group.dataset.msgKey = msgKey(msg);
    group.dataset.role = semantic;
    if (semantic === 'user') {
      group.dataset.rewindCandidate = isRewindCandidateMessage(msg) ? '1' : '0';
    }
    if (semantic === 'assistant' && agentTag) group.setAttribute('data-agent', agentTag);
    if (semantic === 'system') {
      group.dataset.severity = severity;
      if (msg.code) group.dataset.code = String(msg.code);
    }

    // System events: compact labeled card (error/warn/info)
    if (semantic === 'system') {
      const evt = document.createElement('div');
      evt.className = 'cl-system-event severity-' + severity;
      const marker = document.createElement('span');
      marker.className = 'cl-system-event-marker';
      marker.setAttribute('aria-hidden', 'true');
      evt.appendChild(marker);
      const body = document.createElement('div');
      body.className = 'cl-system-event-body';
      const label = document.createElement('div');
      label.className = 'cl-system-event-label';
      label.textContent = systemEventLabel(msg, severity);
      const summary = document.createElement('div');
      summary.className = 'cl-system-event-summary';
      summary.textContent = text.slice(0, 720);
      body.appendChild(label);
      body.appendChild(summary);
      evt.appendChild(body);
      group.appendChild(evt);
      return group;
    }

    if (!opts.continueTurn) {
      const head = document.createElement('div');
      head.className = 'cl-msg-head';
      head.appendChild(makeAvatarEl(semantic, agentTag));
      const roleEl = document.createElement('span');
      roleEl.className = 'cl-role ' + semantic;
      if (role === 'user') roleEl.textContent = 'you';
      else {
        const b = String(agentTag || currentBackend() || 'assistant');
        roleEl.textContent = b.charAt(0).toUpperCase() + b.slice(1);
      }
      head.appendChild(roleEl);
      group.appendChild(head);
    }

    const wrap = document.createElement('div');
    wrap.className = 'cl-bubble-wrap';
    // Continue turns keep a spacer so bubbles align under the avatar column
    if (opts.continueTurn && semantic !== 'user') {
      const spacer = document.createElement('span');
      spacer.className = 'cl-avatar-spacer';
      spacer.setAttribute('aria-hidden', 'true');
      wrap.appendChild(spacer);
    }
    const legacyUnclassifiedSend = isLegacyUnclassifiedSend(msg);
    const bubble = document.createElement('div');
    bubble.className = 'cl-bubble ' + semantic
      + (msg && msg.pending ? ' pending' : '')
      + (msg && msg._uncertain && !legacyUnclassifiedSend ? ' uncertain' : '');
    bubble.innerHTML = formatMessageHtml(text.slice(0, 24000), {
      tables: semantic === 'assistant' && kind === 'text',
    });
    decorateCodeSurfaces(bubble);
    const msgImages = extractMessageImages(msg);
    if (msgImages.length) {
      const gallery = document.createElement('div');
      gallery.className = 'cl-msg-images';
      msgImages.forEach((imgItem) => {
        const thumbBtn = document.createElement('button');
        thumbBtn.type = 'button';
        thumbBtn.className = 'cl-msg-thumb';
        thumbBtn.title = '点击查看大图：' + imgItem.name;
        thumbBtn.setAttribute('aria-label', '查看大图 ' + imgItem.name);
        const imgEl = document.createElement('img');
        imgEl.src = imgItem.url;
        imgEl.alt = imgItem.name;
        imgEl.loading = 'lazy';
        imgEl.decoding = 'async';
        thumbBtn.appendChild(imgEl);
        thumbBtn.addEventListener('click', (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          openChatImageLightbox(imgItem.url, imgItem.name, thumbBtn);
        });
        gallery.appendChild(thumbBtn);
      });
      bubble.appendChild(gallery);
    }
    wrap.appendChild(bubble);

    const localSendStateText = optimisticSendStateText(msg);
    if (localSendStateText) {
      const state = document.createElement('span');
      state.className = 'cl-local-send-state';
      state.textContent = localSendStateText;
      if (msg._submissionMode === 'steer') {
        state.title = 'Agent 已在工作；Herdr 已把这条内容原子提交到当前 turn';
      } else if (legacyUnclassifiedSend) {
        state.title = '旧版本没有记录发送前的 Agent 状态，因此不能追溯判定为新 turn 或 steer';
      } else if (msg._uncertain) {
        state.title = String(msg._uncertainDetail || '网络中断后无法确认 CLI 是否已经收到内容');
      } else {
        state.title = '只有真实 User turn 写入 Agent transcript 后才会标记为已发送';
      }
      wrap.appendChild(state);
    }

    const copy = document.createElement('button');
    copy.type = 'button';
    copy.className = 'cl-copy-msg';
    copy.textContent = '复制';
    copy.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(text);
        copy.textContent = '已复制';
        copy.classList.add('copied');
        setTimeout(() => { copy.textContent = '复制'; copy.classList.remove('copied'); }, 1200);
      } catch (_) {
        toast('复制失败', true);
      }
    });
    wrap.appendChild(copy);
    group.appendChild(wrap);
    return group;
  }

  function isNoisyTerminalDump(text) {
    if (!text || text.length < 40) return false;
    const lines = text.split('\n');
    if (lines.length < 6) return false;
    const spinner = (text.match(/[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]/g) || []).length;
    const box = (text.match(/[╭╮╯╰│─┌┐┘└]/g) || []).length;
    return spinner > 8 || box > 20;
  }

  function shouldKeepTranscriptMessage(msg, showTools) {
    const kind = messageKind(msg);
    if (kind === 'terminal') return !!messageText(msg);
    if (!showTools && (
      kind === 'tool_use'
      || kind === 'tool_result'
      || kind === 'thinking'
      || kind === 'reasoning'
    )) return false;
    const text = messageText(msg);
    if (!text) return isActivityMessage(msg);
    // A final answer may legitimately contain long tables, box art or command
    // excerpts. Never let a terminal-noise heuristic delete semantic chat rows;
    // it is only for non-semantic tool/activity dumps.
    const semantic = isUserMessage(msg) || isSystemMessage(msg) || isMeaningfulProse(msg);
    if (isNoisyTerminalDump(text) && !semantic) return false;
    return true;
  }

  function buildConversationTurns(messages) {
    const turns = [];
    let cur = { user: null, flow: [] };
    const flush = () => {
      if (cur.user || cur.flow.length) turns.push(cur);
      cur = { user: null, flow: [] };
    };
    messages.forEach((msg) => {
      if (isUserMessage(msg)) {
        flush();
        cur.user = msg;
        return;
      }
      if (isActivityMessage(msg)) {
        const last = cur.flow[cur.flow.length - 1];
        if (last && last.type === 'activity') last.batch.push(msg);
        else cur.flow.push({ type: 'activity', batch: [msg] });
        return;
      }
      if (isSystemMessage(msg) || isMeaningfulProse(msg)) {
        if (isSystemMessage(msg)) {
          const key = systemEventDedupeKey(msg);
          const last = cur.flow[cur.flow.length - 1];
          if (key && last && last.type === 'prose' && isSystemMessage(last.msg)
              && systemEventDedupeKey(last.msg) === key) {
            return; // collapse consecutive identical CLI system banners
          }
        }
        cur.flow.push({ type: 'prose', msg });
        return;
      }
      // skip empty / junk
    });
    flush();
    return turns;
  }

  function transcriptTextHash(value) {
    const text = String(value || '');
    let hash = 2166136261;
    for (let index = 0; index < text.length; index += 1) {
      hash ^= text.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(36);
  }

  function transcriptMessageIdentity(msg, fallback) {
    const source = msg && typeof msg === 'object' ? msg : {};
    const explicit = stableTranscriptExplicitId(source);
    if (explicit) return explicit;
    const timestamp = source.ts || source.timestamp || source.created_at || '';
    if (timestamp) {
      return [
        source.role || '',
        messageKind(source),
        source.source || '',
        String(timestamp),
      ].join('|');
    }
    return String(fallback || '');
  }

  function transcriptMessageRenderSignature(msg) {
    const source = msg && typeof msg === 'object' ? msg : {};
    const text = messageText(source);
    return JSON.stringify([
      stableTranscriptExplicitId(source),
      source.role || '',
      messageKind(source),
      source.source || '',
      source.severity || '',
      source.code || '',
      source.revision || '',
      source.fingerprint || '',
      source.pending ? 1 : 0,
      source._optimistic ? 1 : 0,
      source._uncertain ? 1 : 0,
      isSyntheticGrokTranscriptId(toolCallIdOf(source)) ? '' : (toolCallIdOf(source) || ''),
      toolNameOf(source),
      source.is_error ? 1 : 0,
      source.error ? String(source.error) : '',
      source.status || '',
      source.duration_seconds || source.duration || source.since_seconds || '',
      source.command || source.cmd || '',
      source.cwd || '',
      text.length,
      transcriptTextHash(text),
      extractMessageImages(source).map(item => item.url).join(','),
    ]);
  }

  function isShortProgressProse(msg) {
    if (!msg || isUserMessage(msg) || isSystemMessage(msg)) return false;
    const text = messageText(msg).trim();
    if (!text || text.length > 220) return false;
    if (/```|^#{1,4}\s|\n\|.*\|/m.test(text)) return false;
    return true;
  }

  function compactCompletedTurnFlow(flow, settled) {
    if (!settled || !Array.isArray(flow) || flow.length < 3) return flow || [];
    let finalAssistantProseIndex = -1;
    for (let i = flow.length - 1; i >= 0; i -= 1) {
      if (flow[i].type === 'prose' && !isUserMessage(flow[i].msg) && !isSystemMessage(flow[i].msg)) {
        finalAssistantProseIndex = i;
        break;
      }
    }
    if (finalAssistantProseIndex <= 0) return flow;
    const activityBeforeFinal = flow.slice(0, finalAssistantProseIndex).filter(p => p.type === 'activity').length;
    if (activityBeforeFinal < 2) return flow;
    const out = [];
    for (let i = 0; i < flow.length; i += 1) {
      const phase = flow[i];
      if (i < finalAssistantProseIndex) {
        if (phase.type === 'activity') {
          const prev = out[out.length - 1];
          if (prev && prev.type === 'activity') {
            prev.batch = prev.batch.concat(phase.batch || []);
          } else {
            out.push({ type: 'activity', batch: (phase.batch || []).slice() });
          }
          continue;
        }
        if (phase.type === 'prose' && isShortProgressProse(phase.msg)) {
          const prev = out[out.length - 1];
          const progressEntry = { ...phase.msg, kind: 'thinking' };
          if (prev && prev.type === 'activity') {
            prev.batch.push(progressEntry);
          } else {
            out.push({ type: 'activity', batch: [progressEntry] });
          }
          continue;
        }
      }
      out.push(phase);
    }
    return out;
  }

  function describeConversationTurns(turns, agentTag, busyNow) {
    const list = Array.isArray(turns) ? turns : [];
    const seenTurnKeys = new Map();
    return list.map((turn, turnIndex) => {
      const isLastTurn = turnIndex === list.length - 1;
      const turnFallback = turn.user
        ? ('user|' + transcriptTextHash(messageText(turn.user)))
        : '';
      // A bounded transcript tail can start mid-turn after its user message
      // has fallen outside the server window. Its first tool/activity row then
      // slides on every refresh, so never use that row as the Turn identity.
      const turnBase = turn.user
        ? transcriptMessageIdentity(turn.user, turnFallback)
        : 'lead-orphan';
      const occurrence = Number(seenTurnKeys.get(turnBase) || 0);
      seenTurnKeys.set(turnBase, occurrence + 1);
      const turnKey = 'turn|' + turnBase + '|' + occurrence;
      const userDescriptor = turn.user ? {
        key: turnKey + '|user',
        signature: transcriptMessageRenderSignature(turn.user) + '|' + String(agentTag || ''),
        msg: turn.user,
      } : null;

      let assistantHeaderPlaced = false;
      const settledTurn = !isLastTurn || !busyNow;
      const flow = compactCompletedTurnFlow(turn.flow || [], settledTurn);
      let lastActivityIndex = -1;
      flow.forEach((phase, phaseIndex) => {
        if (phase.type === 'activity') lastActivityIndex = phaseIndex;
      });
      const finalProseAfterActivity = lastActivityIndex >= 0
        && flow.slice(lastActivityIndex + 1).some(phase => phase.type === 'prose');
      const phases = [];
      flow.forEach((phase, phaseIndex) => {
        if (phase.type === 'prose') {
          const assistant = !isUserMessage(phase.msg) && !isSystemMessage(phase.msg);
          const continueTurn = assistant && assistantHeaderPlaced;
          if (assistant) assistantHeaderPlaced = true;
          const fallback = [
            turnKey,
            'prose',
            phaseIndex,
            String((phase.msg && phase.msg.role) || ''),
            messageKind(phase.msg),
          ].join('|');
          phases.push({
            key: turnKey + '|phase|' + phaseIndex + '|'
              + transcriptMessageIdentity(phase.msg, fallback),
            signature: transcriptMessageRenderSignature(phase.msg)
              + '|continue:' + (continueTurn ? '1' : '0')
              + '|agent:' + String(agentTag || ''),
            type: 'prose',
            msg: phase.msg,
            continueTurn: continueTurn,
            agentTag: agentTag,
          });
          return;
        }
        if (phase.type === 'activity') {
          const batch = (phase.batch || []).filter(message => messageText(message));
          if (!batch.length) return;
          const isLive = isLastTurn
            && phaseIndex === lastActivityIndex
            && (busyNow || !finalProseAfterActivity);
          phases.push({
            key: turnKey + '|activity|' + phaseIndex,
            signature: JSON.stringify(batch.map(transcriptMessageRenderSignature))
              + '|live:' + (isLive ? '1' : '0')
              + '|busy:' + (busyNow ? '1' : '0')
              + '|agent:' + String(agentTag || ''),
            type: 'activity',
            batch: batch,
            isLive: isLive,
            busyNow: !!busyNow,
            agentTag: agentTag,
          });
        }
      });
      return {
        key: turnKey,
        signature: JSON.stringify([
          isLastTurn ? 1 : 0,
          String(agentTag || ''),
          userDescriptor ? userDescriptor.signature : '',
          phases.map(phase => [phase.key, phase.signature]),
        ]),
        isLastTurn: isLastTurn,
        agentTag: agentTag,
        user: userDescriptor,
        phases: phases,
      };
    });
  }

  function renderConversationPhaseNode(descriptor) {
    if (descriptor.type === 'prose') {
      return makeProseBlock(descriptor.msg, descriptor.agentTag, {
        continueTurn: descriptor.continueTurn,
      });
    }
    const run = makeActivityRun(descriptor.batch, {
      isLive: descriptor.isLive,
      busyNow: descriptor.busyNow,
    });
    const shell = document.createElement('div');
    shell.className = 'cl-msg-group role-activity is-continue';
    if (descriptor.agentTag) shell.setAttribute('data-agent', descriptor.agentTag);
    const wrap = document.createElement('div');
    wrap.className = 'cl-bubble-wrap cl-activity-wrap';
    const spacer = document.createElement('span');
    spacer.className = 'cl-avatar-spacer';
    spacer.setAttribute('aria-hidden', 'true');
    wrap.appendChild(spacer);
    wrap.appendChild(run);
    shell.appendChild(wrap);
    return shell;
  }

  function patchConversationTurnNode(article, descriptor) {
    article.className = 'cl-turn' + (descriptor.isLastTurn ? ' is-latest' : '');
    article.dataset.turnId = descriptor.key;
    if (descriptor.agentTag) article.setAttribute('data-agent', descriptor.agentTag);
    else article.removeAttribute('data-agent');

    const currentUser = Array.from(article.children)
      .find(node => node.classList && node.classList.contains('role-user')) || null;
    if (!descriptor.user) {
      if (currentUser) currentUser.remove();
    } else {
      const sameUser = currentUser
        && String(currentUser.dataset.transcriptKey || '') === descriptor.user.key
        && String(currentUser.dataset.transcriptSignature || '') === descriptor.user.signature;
      if (!sameUser) {
        const nextUser = makeProseBlock(descriptor.user.msg, descriptor.agentTag, {
          continueTurn: false,
        });
        nextUser.dataset.transcriptKey = descriptor.user.key;
        nextUser.dataset.transcriptSignature = descriptor.user.signature;
        if (currentUser) article.replaceChild(nextUser, currentUser);
        else article.insertBefore(nextUser, article.firstChild);
      }
    }

    let flow = Array.from(article.children)
      .find(node => node.classList && node.classList.contains('cl-turn-flow')) || null;
    if (!flow && descriptor.phases.length) {
      flow = document.createElement('div');
      flow.className = 'cl-turn-flow';
      article.appendChild(flow);
    }
    if (flow) {
      reconcileKeyedDomChildren(flow, descriptor.phases, renderConversationPhaseNode);
      if (!descriptor.phases.length) flow.remove();
    }
    return article;
  }

  function makeConversationTurnNode(descriptor) {
    const article = document.createElement('article');
    return patchConversationTurnNode(article, descriptor);
  }

  function reconcileTranscriptTurns(root, descriptors, topBar) {
    return reconcileKeyedDomChildren(root, descriptors, makeConversationTurnNode, {
      startAfter: topBar,
      patchNode: patchConversationTurnNode,
    });
  }

  function resetTranscriptDomState() {
    transcriptDomMode = '';
    transcriptDomPaneId = '';
    lastTranscriptSig = '';
  }

  function clearTranscriptRoot(root) {
    while (root.firstChild) root.removeChild(root.firstChild);
  }

  function findVisibleTranscriptAnchor(nodes, rootRect) {
    const bounds = rootRect || { top: 0, bottom: 0 };
    for (const node of Array.from(nodes || [])) {
      const rect = node.getBoundingClientRect();
      if (rect.bottom < bounds.top) continue;
      if (rect.top > bounds.bottom) continue;
      return {
        key: String((node.dataset && node.dataset.transcriptKey) || ''),
        top: rect.top,
        node: node,
      };
    }
    return null;
  }

  function captureTranscriptScrollAnchor(root) {
    if (!root || transcriptStickBottom) return null;
    const rootRect = root.getBoundingClientRect();
    const rootTop = rootRect.top;
    const rootBottom = rootRect.bottom;
    const nodes = root.querySelectorAll('.cl-msg-group[data-transcript-key]');
    return findVisibleTranscriptAnchor(nodes, { top: rootTop, bottom: rootBottom });
  }

  function restoreTranscriptScrollAnchor(root, anchor) {
    if (!root || !anchor || !anchor.key) return false;
    let node = anchor.node && anchor.node.isConnected ? anchor.node : null;
    if (!node) {
      const candidates = root.querySelectorAll('.cl-msg-group[data-transcript-key]');
      node = Array.from(candidates)
        .find(item => String(item.dataset.transcriptKey || '') === anchor.key) || null;
    }
    if (!node) return false;
    root.scrollTop += node.getBoundingClientRect().top - anchor.top;
    return true;
  }

  function renderTranscript(messages, opts) {
    opts = opts || {};
    const root = herdrClaudeEls.transcript;
    if (!root) return;
    const syncNote = root.querySelector('.cl-transcript-sync');
    if (syncNote) syncNote.remove();
    bindTranscriptScrollGuard();
    const list = Array.isArray(messages) ? messages : [];
    const cleaned = list.filter(msg => shouldKeepTranscriptMessage(msg, claudeShowTools));
    const terminalOnly = cleaned.length === 1 && messageKind(cleaned[0]) === 'terminal';
    const terminalMode = terminalOnly
      || (isTerminalMode() && cleaned.every(message => messageKind(message) === 'terminal'));
    const mode = !cleaned.length ? 'empty' : (terminalMode ? 'terminal' : 'chat');
    const paneId = String((claudeTarget && claudeTarget.id) || '');
    const pendingReset = transcriptResetPendingByPane.get(paneId);
    const busyNow = !!(claudeTarget && isBusyPaneStatus(paneState(claudeTarget)));
    const sig = transcriptSignature(cleaned)
      + '|turn-v4|av1|term1|mode:' + mode
      + '|choice:' + (cliChoiceActiveByPane.has(paneId) ? '1' : '0')
      + '|busy:' + (busyNow ? '1' : '0')
      + '|fresh:' + (pendingReset ? 'reset' : 'new')
      + '|history:' + (transcriptHasMoreBefore ? 'more' : 'end')
      + ':' + (transcriptLoadingOlder ? 'loading' : 'idle');
    const structureReset = transcriptDomPaneId !== paneId || transcriptDomMode !== mode;
    if (!opts.force && !structureReset && sig === lastTranscriptSig && root.childElementCount) return;

    const prevTop = opts.preserveScroll ? (opts.prevTop != null ? opts.prevTop : root.scrollTop) : root.scrollTop;
    const prevHeight = opts.preserveScroll ? (opts.prevHeight != null ? opts.prevHeight : root.scrollHeight) : root.scrollHeight;
    const stick = !opts.preserveScroll && (opts.forceBottom || transcriptStickBottom);
    const scrollAnchor = !stick ? captureTranscriptScrollAnchor(root) : null;

    if (structureReset) {
      clearTranscriptRoot(root);
      transcriptDomPaneId = paneId;
      transcriptDomMode = mode;
    }
    // History top bar first (for infinite scroll cue) — hide in pure terminal mode
    const topBar = ensureHistoryTopBar(root);
    if (topBar) {
      if (terminalMode) setHistoryTopBar('hidden');
      else if (transcriptLoadingOlder) setHistoryTopBar('loading');
      else if (!transcriptHasMoreBefore && cleaned.length) setHistoryTopBar('end');
      else if (transcriptHasMoreBefore && cleaned.length) setHistoryTopBar('idle-more');
      else setHistoryTopBar('hidden');
    }

    if (!cleaned.length) {
      if (herdrClaudeEls.empty) herdrClaudeEls.empty.style.display = 'none';
      let notice = root.querySelector(':scope > .cl-transcript-empty');
      if (!notice) {
        notice = document.createElement('div');
        notice.className = 'cl-transcript-empty';
        root.appendChild(notice);
      }
      notice.textContent = claudeTarget
        ? (cliChoiceActiveByPane.has(paneId) ? '终端正在等待选择 · 请先完成或取消当前菜单' : isTerminalMode()
          ? '终端暂无输出'
          : (pendingReset
            ? '上下文已清空 · 当前是新会话，可以直接输入 prompt'
            : '新会话已就绪 · 当前没有历史内容，可以直接输入 prompt'))
        : '请选择 Agent';
      lastTranscriptSig = sig;
      updatePrevQuestionBar();
      return;
    }
    if (herdrClaudeEls.empty) herdrClaudeEls.empty.style.display = 'none';

    // Pure live terminal pane: full-width monospaced surface
    if (terminalMode) {
      const termText = cleaned.map(m => messageText(m)).filter(Boolean).join('\n\n');
      let surface = root.querySelector(':scope > .cl-terminal-surface');
      if (!surface) {
        surface = makeTerminalSurface(termText);
        root.appendChild(surface);
      } else {
        const pre = surface.querySelector('.cl-terminal-pre');
        if (pre && pre.textContent !== termText) pre.textContent = termText;
      }
      if (stick) {
        root.scrollTop = root.scrollHeight;
        transcriptStickBottom = true;
      }
      lastTranscriptSig = sig;
      updatePrevQuestionBar();
      return;
    }

    const agentTag = currentBackend();
    const turns = buildConversationTurns(cleaned);
    const descriptors = describeConversationTurns(turns, agentTag, busyNow);
    reconcileTranscriptTurns(root, descriptors, topBar);

    if (stick) {
      root.scrollTop = root.scrollHeight;
      transcriptStickBottom = true;
    } else if (restoreTranscriptScrollAnchor(root, scrollAnchor)) {
      // Stable message anchor wins over height deltas for streaming tail updates.
    } else {
      // Only prepending old rows shifts the existing content down. Normal
      // live growth happens at the tail and must not push a reader who used
      // 「上问」 (or manually scrolled) away from the current question.
      root.scrollTop = transcriptScrollTopAfterRender(
        !!opts.preserveScroll,
        prevTop,
        prevHeight,
        root.scrollHeight,
      );
    }

    // If the viewport isn't full yet but older history exists, keep pulling
    // until it overflows (or no more pages) so the user can keep scrolling up.
    if (
      transcriptHasMoreBefore
      && !transcriptLoadingOlder
      && cleaned.length
      && root.scrollHeight <= root.clientHeight + 24
    ) {
      setTimeout(() => { loadOlderTranscript().catch(() => {}); }, 0);
    }
    lastTranscriptSig = sig;
    updatePrevQuestionBar();
  }

  // ── Grok-style previous-question strip ─────────────────────────────
  // Default: latest user question. Tap jumps; rapid re-taps walk older.
  // Scroll to bottom always snaps back to latest.
  var prevQCursor = null; // rebased index into current user-message list
  var prevQKey = ''; // stable identity survives prepended history pages
  var prevQLastJumpAt = 0;
  var prevQProgrammaticUntil = 0; // ignore viewport sync while we animate jump
  var PREV_QUESTION_SEARCH_PAGE = 300;
  var PREV_QUESTION_SEARCH_MAX_PAGES = 16;
  var PREV_QUESTION_SEARCH_TIMEOUT_MS = 12000;
  var prevQNavigationInFlight = false;
  var prevQNavigationGeneration = 0;
  var prevQNavigationController = null;
  var prevQAutoLookupAttempted = false;
  var prevQPendingClicks = 0;
  var PREV_QUESTION_PENDING_CLICK_CAP = 4;

  function resetPrevQuestionNavigation() {
    prevQNavigationGeneration += 1;
    if (prevQNavigationController) {
      try { prevQNavigationController.abort(); } catch (_) {}
      prevQNavigationController = null;
    }
    prevQCursor = null;
    prevQKey = '';
    prevQLastJumpAt = 0;
    prevQProgrammaticUntil = 0;
    prevQNavigationInFlight = false;
    prevQAutoLookupAttempted = false;
    prevQPendingClicks = 0;
    const button = document.getElementById('cl-prev-question');
    if (button) {
      button.disabled = false;
      button.removeAttribute('aria-busy');
    }
  }

  function listUserMessages() {
    const paneId = String((claudeTarget && claudeTarget.id) || transcriptPaneId || '');
    return reconcileOptimisticUserMessages(
      transcriptCache || [],
      optimisticMessagesForPane(paneId),
    ).messages.filter(isRewindCandidateMessage);
  }

  function updatePrevQuestionBar() {
    const bar = document.getElementById('cl-prev-q-bar');
    const textEl = document.getElementById('cl-prev-q-text');
    const btn = document.getElementById('cl-prev-question');
    if (!bar || !textEl) return;
    const users = listUserMessages();
    if (!shouldShowPreviousQuestion(
      !!claudeTarget,
      users.length,
      transcriptHasMoreBefore,
      transcriptTailReady,
    )) {
      bar.hidden = true;
      prevQCursor = null;
      prevQKey = '';
      return;
    }
    if (!users.length) {
      prevQCursor = null;
      prevQKey = '';
      if (shouldAutoLookupPreviousQuestion(
        !!claudeTarget,
        users.length,
        transcriptHasMoreBefore,
        transcriptTailReady,
        prevQNavigationInFlight,
        prevQAutoLookupAttempted,
      )) {
        prevQAutoLookupAttempted = true;
        runPreviousQuestionSearch({ jump: false, announce: false }).catch(() => {});
      }
      const looking = prevQNavigationInFlight;
      textEl.textContent = looking
        ? '正在查找上一问…'
        : '点击继续查找上一问';
      textEl.title = looking
        ? '正在自动加载更早记录'
        : '点击继续加载更早记录并定位上一条用户问题';
      if (btn) {
        btn.dataset.msgKey = '';
        // Keep the control clickable so rapid taps queue while history loads.
        btn.disabled = false;
        if (looking) btn.setAttribute('aria-busy', 'true');
        else btn.removeAttribute('aria-busy');
      }
      bar.hidden = false;
      return;
    }
    // Rebase by stable message identity after older pages are prepended.
    const keyedIndex = prevQKey
      ? users.findIndex(message => msgKey(message) === prevQKey)
      : -1;
    if (keyedIndex >= 0) {
      prevQCursor = keyedIndex;
    } else if (prevQCursor == null || prevQCursor < 0 || prevQCursor >= users.length) {
      prevQCursor = users.length - 1;
    }
    // Bar text is a *preview of the previous question* (what the next click
    // will open), not the current reading position.
    const preview = previousQuestionPreviewIndex(
      users.length,
      prevQCursor,
      transcriptHasMoreBefore,
    );
    if (preview.needsOlder) {
      textEl.textContent = prevQNavigationInFlight
        ? '正在加载更早问题…'
        : '点击加载更早问题';
      textEl.title = '继续向上加载更早的用户问题';
      if (btn) {
        btn.dataset.msgKey = '';
        btn.disabled = false;
        if (prevQNavigationInFlight) btn.setAttribute('aria-busy', 'true');
        else btn.removeAttribute('aria-busy');
      }
      bar.hidden = false;
      return;
    }
    const previewIndex = preview.index >= 0 ? preview.index : prevQCursor;
    const msg = users[previewIndex];
    const t = messageText(msg).replace(/\s+/g, ' ').trim();
    textEl.textContent = t || '（空问题）';
    textEl.title = (t || '') + (preview.atOldest ? ' · 已是最早问题' : '');
    if (btn) {
      btn.dataset.msgKey = msgKey(msg);
      btn.disabled = false;
      btn.removeAttribute('aria-busy');
    }
    bar.hidden = false;
  }

  /** Map current transcript scroll to nearest user message (at or above top). */
  function syncPrevQuestionBarToViewport() {
    if (Date.now() < prevQProgrammaticUntil) return;
    const root = herdrClaudeEls.transcript;
    if (!root || transcriptStickBottom) {
      // Bottom: always latest
      const users = listUserMessages();
      const latest = users.length ? users.length - 1 : null;
      if (latest == null) return;
      if (prevQCursor !== latest) {
        prevQCursor = null;
        prevQKey = '';
        updatePrevQuestionBar();
      }
      return;
    }
    const users = listUserMessages();
    if (!users.length) return;
    const nodes = root.querySelectorAll(
      '.cl-msg-group.role-user[data-rewind-candidate="1"]'
    );
    if (!nodes.length) return;
    const top = root.getBoundingClientRect().top + 8;
    let bestIdx = users.length - 1;
    // Prefer the last user bubble whose top is at or above the viewport top
    for (let i = 0; i < nodes.length; i++) {
      const rect = nodes[i].getBoundingClientRect();
      if (rect.top <= top + 40) bestIdx = i;
      else break;
    }
    bestIdx = Math.max(0, Math.min(users.length - 1, bestIdx));
    if (prevQCursor !== bestIdx) {
      prevQCursor = bestIdx;
      prevQKey = msgKey(users[bestIdx]);
      updatePrevQuestionBar();
    }
  }

  function scrollToUserMessageAt(index) {
    const users = listUserMessages();
    if (!users.length) return false;
    const i = Math.max(0, Math.min(users.length - 1, index));
    prevQCursor = i;
    prevQProgrammaticUntil = Date.now() + 900; // skip viewport sync during smooth scroll
    const msg = users[i];
    const key = msgKey(msg);
    prevQKey = key;
    const root = herdrClaudeEls.transcript;
    if (!root) return false;
    let el = null;
    try {
      el = root.querySelector(
        '.cl-msg-group.role-user[data-rewind-candidate="1"][data-msg-key="'
        + CSS.escape(key) + '"]'
      );
    } catch (_) {
      // CSS.escape may be missing on very old WebViews
      const all = root.querySelectorAll(
        '.cl-msg-group.role-user[data-rewind-candidate="1"]'
      );
      for (let n = 0; n < all.length; n++) {
        if (all[n].dataset.msgKey === key) { el = all[n]; break; }
      }
    }
    if (!el) {
      const all = root.querySelectorAll(
        '.cl-msg-group.role-user[data-rewind-candidate="1"]'
      );
      // DOM order is chronological and filtered to the same native first-turn
      // rows as listUserMessages, so the index fallback cannot land on steer.
      el = all[i] || all[all.length - 1] || null;
    }
    if (!el) return false;
    transcriptStickBottom = false;
    const rootRect = root.getBoundingClientRect();
    const elRect = el.getBoundingClientRect();
    const targetTop = Math.max(
      0,
      root.scrollTop + elRect.top - rootRect.top - Number(root.clientTop || 0),
    );
    try {
      root.scrollTo({ top: targetTop, left: root.scrollLeft, behavior: 'auto' });
    } catch (_) {
      root.scrollTop = targetTop;
    }
    el.classList.add('cl-msg-flash');
    setTimeout(() => { try { el.classList.remove('cl-msg-flash'); } catch (_) {} }, 1400);
    updatePrevQuestionBar();
    return true;
  }

  async function runPreviousQuestionSearch(options) {
    const opts = options && typeof options === 'object' ? options : {};
    const jump = opts.jump !== false;
    const announce = opts.announce !== false;
    if (prevQNavigationInFlight) return false;
    let users = listUserMessages();
    if (!users.length && !transcriptHasMoreBefore) {
      if (announce) toast('暂无用户问题', true);
      return false;
    }
    const paneId = String((claudeTarget && claudeTarget.id) || '');
    const navigationGeneration = ++prevQNavigationGeneration;
    const button = document.getElementById('cl-prev-question');
    const startIndex = users.length
      ? ((transcriptStickBottom || prevQCursor == null)
        ? users.length - 1
        : Math.max(0, Math.min(users.length - 1, prevQCursor)))
      : -1;
    let anchorKey = startIndex >= 0 ? msgKey(users[startIndex]) : '';
    if (anchorKey) {
      prevQKey = anchorKey;
      prevQCursor = startIndex;
    }
    if (jump) prevQLastJumpAt = Date.now();

    // Fast path: step within already-loaded user turns without disabling the
    // control or opening a network flight. This is the common 「上问」 click.
    if (users.length && jump) {
      const keys = users.map(msgKey);
      const step = previousQuestionClickStep(
        keys,
        anchorKey,
        transcriptHasMoreBefore,
        false,
      );
      if (step.targetKey) {
        const targetIndex = keys.indexOf(step.targetKey);
        if (step.wrapped && step.targetKey === anchorKey) {
          if (announce) toast('已到最早问题');
          updatePrevQuestionBar();
          return false;
        }
        if (targetIndex >= 0) {
          scrollToUserMessageAt(targetIndex);
          return true;
        }
      }
      if (!step.needsOlder) {
        if (announce) toast('已到最早问题', true);
        updatePrevQuestionBar();
        return false;
      }
    }

    const historyController = new AbortController();
    const historyTimeout = setTimeout(
      () => historyController.abort(),
      PREV_QUESTION_SEARCH_TIMEOUT_MS,
    );
    const root = herdrClaudeEls.transcript;
    const prevHeight = root ? root.scrollHeight : 0;
    const prevTop = root ? root.scrollTop : 0;
    let loadedHistory = false;
    let renderedHistory = false;
    let searchPageSize = PREV_QUESTION_SEARCH_PAGE;
    const renderLoadedHistory = () => {
      if (!loadedHistory || renderedHistory) return;
      if (!isCurrentPrevQuestionNavigation(
        navigationGeneration,
        prevQNavigationGeneration,
        paneId,
        claudeTarget && claudeTarget.id,
      )) return;
      renderTranscriptWithOptimisticUserMessages(transcriptCache, {
        force: true,
        preserveScroll: true,
        prevHeight: prevHeight,
        prevTop: prevTop,
      }, paneId);
      renderedHistory = true;
    };
    prevQNavigationController = historyController;
    prevQNavigationInFlight = true;
    if (button) {
      button.setAttribute('aria-busy', 'true');
    }
    updatePrevQuestionBar();
    try {
      // Tool-heavy turns can occupy many transcript rows. Bound the search,
      // but use the API's largest page so a tool-heavy turn does not require
      // a long chain of tiny serial requests.
      for (let page = 0; page <= PREV_QUESTION_SEARCH_MAX_PAGES; page += 1) {
        if (!isCurrentPrevQuestionNavigation(
          navigationGeneration,
          prevQNavigationGeneration,
          paneId,
          claudeTarget && claudeTarget.id,
        )) return false;
        users = listUserMessages();
        if (!anchorKey && users.length) {
          // The tail had no user row. The newest user found in older history
          // is the previous question for the current viewport.
          renderLoadedHistory();
          users = listUserMessages();
          const targetIndex = users.length - 1;
          if (jump) scrollToUserMessageAt(targetIndex);
          else {
            prevQCursor = targetIndex;
            prevQKey = msgKey(users[targetIndex]);
            updatePrevQuestionBar();
          }
          return true;
        }
        const keys = users.map(msgKey);
        const step = previousQuestionClickStep(
          keys,
          anchorKey,
          transcriptHasMoreBefore,
          false,
        );
        if (step.targetKey) {
          const targetIndex = keys.indexOf(step.targetKey);
          if (step.wrapped && step.targetKey === anchorKey) {
            if (announce) toast('已到最早问题');
            updatePrevQuestionBar();
            return false;
          }
          renderLoadedHistory();
          if (targetIndex >= 0) scrollToUserMessageAt(targetIndex);
          return targetIndex >= 0;
        }
        if (!step.needsOlder || page === PREV_QUESTION_SEARCH_MAX_PAGES) break;
        const beforeCount = transcriptCache.length;
        const loaded = await loadOlderTranscript({
          signal: historyController.signal,
          timeoutMs: 3500,
          silent: true,
          skipRender: true,
          pageSize: searchPageSize,
          preserveSparseCursor: searchPageSize > TRANSCRIPT_PAGE,
        });
        const progressed = loaded && transcriptCache.length > beforeCount;
        if (!progressed && searchPageSize > TRANSCRIPT_PAGE && transcriptHasMoreBefore) {
          searchPageSize = TRANSCRIPT_PAGE;
          page -= 1;
          continue;
        }
        if (!progressed) break;
        loadedHistory = true;
      }
      renderLoadedHistory();
      if (announce) {
        toast(transcriptHasMoreBefore ? '未能加载更早问题，请重试' : '已到最早问题', true);
      }
      return false;
    } finally {
      clearTimeout(historyTimeout);
      if (
        prevQNavigationController === historyController
        && isCurrentPrevQuestionNavigation(
          navigationGeneration,
          prevQNavigationGeneration,
          paneId,
          claudeTarget && claudeTarget.id,
        )
      ) {
        prevQNavigationController = null;
        prevQNavigationInFlight = false;
        if (button) {
          button.disabled = false;
          button.removeAttribute('aria-busy');
        }
        updatePrevQuestionBar();
      }
    }
  }

  async function onPrevQuestionClick() {
    // Queue extra taps while a history page is loading so rapid 「上问」
    // presses still walk multiple questions after the load completes.
    if (prevQNavigationInFlight) {
      prevQPendingClicks = Math.min(
        PREV_QUESTION_PENDING_CLICK_CAP,
        prevQPendingClicks + 1,
      );
      return;
    }
    await runPreviousQuestionSearch({ jump: true, announce: true });
    while (
      prevQPendingClicks > 0
      && claudeTarget
      && !prevQNavigationInFlight
    ) {
      prevQPendingClicks -= 1;
      const moved = await runPreviousQuestionSearch({ jump: true, announce: true });
      if (moved === false && prevQPendingClicks > 0 && !transcriptHasMoreBefore) {
        prevQPendingClicks = 0;
        break;
      }
    }
  }

  function notifyAppChromeSync() {
    try {
      window.dispatchEvent(new CustomEvent('mini:agent-chrome-sync'));
    } catch (_) {}
  }

  function syncHeader() {
    if (!hasActiveAgentSelection(claudeTarget, claudeForcePicker)) {
      const pickerTitle = activeDirectorySession
        ? activeDirectorySession + ' / 选择 Agent'
        : '选择会话';
      setText(herdrClaudeEls.targetLine, claudeForcePicker ? pickerTitle : (!herdrPanes.length ? '选择会话' : '未选择'));
      setText(herdrClaudeEls.cwd, '—');
      setText(herdrClaudeEls.targetBadge, '--');
      setText(herdrClaudeEls.backendBadge, '--');
      if (herdrClaudeEls.backendBadge) herdrClaudeEls.backendBadge.style.display = 'none';
      setDisabled(herdrClaudeEls.send, true);
      setDisabled(herdrClaudeEls.interrupt, true); // always visible; disabled when no target / idle
      setDisabled(herdrClaudeEls.queueBtn, true);
      setDisabled(herdrClaudeEls.queueCurrent, true);
      setDisabled(herdrClaudeEls.escBtn, true);
      setDisabled(herdrClaudeEls.rawTerminal, true);
      setDisabled(herdrClaudeEls.renameTmux, true);
      setDisabled(herdrClaudeEls.killTmux, true);
      setDisabled(herdrClaudeEls.input, true);
      if (herdrClaudeEls.stateBar) herdrClaudeEls.stateBar.style.display = 'none';
      syncWorkspaceAgentProxies();
      renderWorkspaceChrome(false);
      renderHeaderUsage();
      notifyAppChromeSync();
      return;
    }
    const sess = paneSession(claudeTarget) || claudeTarget.runtime_session || '';
    const selectedPaneId = String(claudeTarget.id || '');
    const rewindWriteLocked = hasBlockingRewindWrite(selectedPaneId);
    setText(herdrClaudeEls.targetLine, (sess ? sess + ' / ' : '') + paneLabel(claudeTarget));
    setText(herdrClaudeEls.cwd, claudeTarget.cwd || '—');
    setText(herdrClaudeEls.targetBadge, paneState(claudeTarget));
    if (herdrClaudeEls.backendBadge) {
      herdrClaudeEls.backendBadge.style.display = '';
      setText(herdrClaudeEls.backendBadge, paneBadge(claudeTarget));
    }
    setDisabled(
      herdrClaudeEls.send,
      sendInFlightByPane.has(selectedPaneId) || hasPendingRewindForPane(selectedPaneId)
    );
    setDisabled(herdrClaudeEls.queueBtn, rewindWriteLocked || !supportsAutomaticQueue());
    setDisabled(herdrClaudeEls.queueCurrent, queueBusy || rewindWriteLocked || !supportsAutomaticQueue());
    setDisabled(herdrClaudeEls.escBtn, rewindWriteLocked || isCorePane(claudeTarget));
    setDisabled(herdrClaudeEls.rawTerminal, false);
    setDisabled(herdrClaudeEls.renameTmux, false);
    setDisabled(herdrClaudeEls.killTmux, false);
    setDisabled(herdrClaudeEls.input, false);
    // Stop: always shown; only enabled while CLI is busy (3 backends share this).
    syncInterruptEnabled();
    if (herdrClaudeEls.queueBtn) herdrClaudeEls.queueBtn.title = supportsAutomaticQueue() ? '简单队列：任务依次执行，关闭网页后继续；待执行任务可调整顺序' : 'Core 任务请手动发送';
    if (herdrClaudeEls.escBtn) {
      const pol = controlPolicy(currentBackend());
      herdrClaudeEls.escBtn.title = isCorePane(claudeTarget) ? 'Core 回退请在实时终端操作' : '回退：' + (pol.rewindLabel || '先确认再打开回退');
    }
    syncRewindComposerUi();
    refreshQueue(true).catch(() => {});
    refreshClaudePickerUsage(false).catch(() => {});
    updateActivityBar();
    syncWorkspaceAgentProxies();
    renderWorkspaceChrome(false);
    notifyAppChromeSync();
  }

  function syncWorkspaceAgentProxies() {
    document.querySelectorAll('[data-ws-agent-proxy]').forEach(proxy => {
      const source = document.getElementById(proxy.dataset.wsAgentProxy || '');
      const disabled = !source || !!source.disabled || source.getAttribute('aria-disabled') === 'true';
      proxy.disabled = disabled;
      proxy.setAttribute('aria-disabled', disabled ? 'true' : 'false');
    });
  }

  function bindWorkspaceAgentProxies() {
    document.querySelectorAll('[data-ws-agent-proxy]').forEach(proxy => {
      if (proxy.dataset.wsAgentProxyBound === '1') return;
      proxy.dataset.wsAgentProxyBound = '1';
      proxy.addEventListener('click', event => {
        const source = document.getElementById(proxy.dataset.wsAgentProxy || '');
        if (!source || proxy.disabled || source.disabled) return;
        event.preventDefault();
        source.click();
        const details = proxy.closest('details');
        if (details) details.open = false;
      });
    });
    syncWorkspaceAgentProxies();
  }

  function syncInterruptEnabled() {
    if (!herdrClaudeEls.interrupt) return;
    if (!hasActiveAgentSelection(claudeTarget, claudeForcePicker)) {
      setDisabled(herdrClaudeEls.interrupt, true);
      herdrClaudeEls.interrupt.classList.add('is-idle');
      return;
    }
    const busy = isBusyPaneStatus(paneState(claudeTarget))
      || isBusyPaneStatus(transcriptAgentState)
      || document.documentElement.dataset.agentState === 'working'
      || document.documentElement.dataset.agentState === 'tool'
      || document.documentElement.dataset.agentState === 'cancelling';
    setDisabled(herdrClaudeEls.interrupt, !busy);
    herdrClaudeEls.interrupt.classList.toggle('is-idle', !busy);
    if (!busy) resetInterruptConfirm();
  }

  async function renderLoadedSnapshot(forceRender) {
    renderBottomStrip(!!forceRender);
    renderWorkspaceHeader(!!forceRender);
    renderWsTabs(!!forceRender);
    renderWsStatusline(!!forceRender);
    if (claudeForcePicker || !claudeTarget) {
      enterPickerMode(true);
      await renderPicker(!!forceRender);
    } else {
      enterPickerMode(false);
      if (isHerdrDesktopDirectoryLayout()) await renderPicker(!!forceRender);
    }
    syncHeader();
  }

  async function loadSnapshot(opts) {
    opts = opts || {};
    snapshotForceRenderRequested = snapshotForceRenderRequested || !!opts.forceRender;
    if (snapshotInflight) {
      snapshotRevalidateRequested = snapshotRevalidateRequested || !!opts.revalidate;
      return snapshotInflight;
    }
    const request = loadSnapshotOnce();
    snapshotInflight = request;
    try {
      return await request;
    } finally {
      if (snapshotInflight === request) snapshotInflight = null;
      const revalidate = snapshotRevalidateRequested;
      snapshotRevalidateRequested = false;
      if (snapshotForceRenderRequested) {
        snapshotForceRenderRequested = false;
        renderLoadedSnapshot(true).catch(() => {});
      }
      // An SSE invalidation that lands during a high-RTT snapshot must not be
      // swallowed by single-flight coalescing. One follow-up is sufficient.
      if (revalidate && claudeUiIsActive()) {
        setTimeout(() => loadSnapshot().catch(() => {}), 0);
      }
    }
  }

  async function loadSnapshotOnce() {
    const activePaneBeforeRefresh = String((claudeTarget && claudeTarget.id) || '');
    const activeBackendBeforeRefresh = String(
      (claudeTarget && (claudeTarget.backend || claudeTarget.detected_backend)) || ''
    ).toLowerCase();
    const activeStatusBeforeRefresh = normalizePaneActivityState(
      claudeTarget && (claudeTarget.agent_status || claudeTarget.status)
    );
    // Assign at request start. An SSE event accepted while this request is in
    // flight receives a higher local sequence and cannot be overwritten by the
    // older inventory response when it eventually arrives.
    const inventoryObservationSeq = ++runtimeObservationSeq;
    // Multi-session inventory is the Agent picker source of truth.
    // Primary /snapshot is only used for WEB health + terminal system shell helpers.
    const [inventoryRes, snapRes] = await Promise.all([
      rtFetch('/herdr-sessions?include_snapshot=1').catch((err) => {
        throw err;
      }),
      rtFetch('/snapshot').catch(() => null),
    ]);
    // A per-session probe failure is returned inside HTTP 200 with empty panes.
    // It is not evidence of deletion. Validate before mutating inventory, active
    // selection, transcript caches or per-tab restore storage (including reload).
    const tabRestore = !claudeTarget && !claudeForcePicker && isHerdrInWorkspaceSession()
      ? readStoredHerdrTabTarget() : null;
    const restoreTarget = tabRestore && (tabRestore.present ? tabRestore.target : loadStoredHerdrTarget());
    const protectedSession = claudeTarget ? paneSession(claudeTarget)
      : String((restoreTarget && restoreTarget.runtime_session) || '');
    const sessions = inventoryRes && inventoryRes.sessions;
    const protectedRow = Array.isArray(sessions)
      ? sessions.find(row => String(row.name || '') === protectedSession) : null;
    if (!Array.isArray(sessions) || (protectedSession && (
      !protectedRow || protectedRow.connected !== true || protectedRow.available !== true
      || protectedRow.error || !Array.isArray(protectedRow.panes)
    ))) {
      const message = 'Network Error：暂时无法读取会话状态，已保留当前页面，正在等待连接恢复';
      showBanner(message, true);
      throw new Error(message);
    }
    herdrSessionInventory = sessions;
    herdrPrimarySession = inventoryRes.primary || (snapRes && snapRes.primary_session) || 'remote-code';
    if (activeDirectorySession && !herdrSessionInventory.some(session =>
      String(session.name || '') === activeDirectorySession
    )) {
      activeDirectorySession = '';
    }
    if (!createTargetSession) createTargetSession = herdrPrimarySession;
    herdrSnapshot = snapRes || {
      primary_session: herdrPrimarySession,
      named_session: herdrPrimarySession,
      runtimes: [],
    };

    herdrGroups = buildGroupsFromInventory(herdrSessionInventory, false);
    herdrPanes = herdrGroups.flatMap(g => g.panes);
    reconcileRewindStateWithSnapshot(herdrPanes, herdrSessionInventory);
    herdrPanes.forEach(pane => {
      const id = String((pane && pane.id) || '');
      if (!id) return;
      const newer = paneRuntimeObservationByPane.get(id);
      if (newer && Number(newer.seq || 0) > inventoryObservationSeq) {
        pane.status = newer.status;
        pane.agent_status = newer.status;
        return;
      }
      paneRuntimeObservationByPane.set(id, {
        seq: inventoryObservationSeq,
        status: normalizePaneActivityState(pane && pane.status),
      });
    });
    const livePaneIds = new Set(herdrPanes.map(pane => String(pane.id || '')));
    activityStateByPane.forEach((_state, paneId) => {
      if (!livePaneIds.has(String(paneId || ''))) clearPaneActivityState(paneId);
    });
    paneRuntimeObservationByPane.forEach((_state, paneId) => {
      if (!livePaneIds.has(String(paneId || ''))) paneRuntimeObservationByPane.delete(paneId);
    });
    let activeBackendChanged = false;
    if (claudeTarget) {
      const currentTargetId = String(claudeTarget.id || '');
      const targetChangedDuringRefresh = !snapshotCanClearTarget(
        activePaneBeforeRefresh,
        currentTargetId
      );
      if (targetChangedDuringRefresh) snapshotRevalidateRequested = true;
      const still = herdrPanes.find(p => p.id === claudeTarget.id);
      if (still) {
        claudeTarget = still;
        const nextBackend = String(still.backend || still.detected_backend || '').toLowerCase();
        activeBackendChanged = (
          currentTargetId === activePaneBeforeRefresh
          && !!activeBackendBeforeRefresh
          && !!nextBackend
          && nextBackend !== activeBackendBeforeRefresh
        );
        const snapshotCompletionTransition = isAgentCompletionTransition(
          activeStatusBeforeRefresh,
          still.agent_status || still.status,
        );
        if (snapshotCompletionTransition && currentTargetId === activePaneBeforeRefresh) {
          scheduleCompletionTranscriptSettle(currentTargetId);
        }
      } else if (!targetChangedDuringRefresh) {
        if (still) activeDirectorySession = paneSession(still) || activeDirectorySession;
        claudeTarget = null;
        currentWorkspaceHudModel = '';
        clearHerdrTargetRestore(true);
        claudeForcePicker = true;
        resetTranscriptCache();
      }
    }
    if (!claudeTarget && !claudeForcePicker) restoreHerdrTargetFromStorage();
    if (claudeTarget) {
      activeDirectorySession = paneSession(claudeTarget) || activeDirectorySession;
      bottomWorkspaceId = claudeTarget.workspace_id || bottomWorkspaceId;
      bottomSessionName = paneSession(claudeTarget) || bottomSessionName;
    }

    syncActivityIndicatorMonitors();

    window.__herdrSelectedPane = claudeTarget;
    if (claudeTarget && composerPaneId !== String(claudeTarget.id || '')) {
      restorePaneDraft(String(claudeTarget.id || ''));
    }
    window.__herdrSnapshot = herdrSnapshot;
    window.__herdrNamedSession = herdrPrimarySession;
    window.__herdrSessionInventory = herdrSessionInventory;
    window.__herdrFindSystemShell = () => findSystemShell(herdrSnapshot);
    const forceRender = snapshotForceRenderRequested;
    snapshotForceRenderRequested = false;
    await renderLoadedSnapshot(forceRender || activeBackendChanged);
    if (claudeTarget && activeBackendChanged) {
      const transitionedId = String(claudeTarget.id || '');
      const transitionedBackend = String(claudeTarget.backend || claudeTarget.detected_backend || '').toLowerCase();
      currentWorkspaceHudModel = '';
      currentComposerHud = null;
      lastTranscriptSig = '';
      resetTranscriptCache();
      invalidateCmdCache(transitionedBackend);
      ensureCommandsForBackend(transitionedBackend).catch(() => {});
      lastWorkspaceHeaderSig = '';
      lastWsTabsSig = '';
      lastWsStatuslineSig = '';
      renderWorkspaceChrome(true);
      refreshComposerHud().catch(() => {});
      refreshClaudePickerUsage(true).catch(() => {});
      syncRewindComposerUi();
      loadTranscriptQuiet({ force: true, forceBottom: transcriptStickBottom }).catch(() => {});
      refreshQueue(true).catch(() => {});
      if (transitionedBackend && !isTerminalBackend(transitionedBackend)) {
        scheduleCliChoiceProbeSeries(transitionedId, [250, 900], { preferRecent: true });
      }
    }
    if (claudeTarget) {
      reconcileChoiceDismissPendingForPane(String(claudeTarget.id || '')).catch(() => {});
    }
    clearNetworkErrorBanner();
    refreshAgentBoard(false).catch(() => {});
    return herdrSnapshot;
  }

  function cancelTranscriptRequestForPane(paneId) {
    const id = String(paneId || '');
    const entry = transcriptInflightByPane.get(id);
    if (!entry) return;
    if (entry.controller) {
      try { entry.controller.abort(); } catch (_) {}
    }
  }

  async function loadTranscriptQuiet(opts) {
    opts = opts || {};
    if (!claudeTarget) {
      resetTranscriptCache();
      renderTranscript([], { force: true });
      return;
    }
    const paneId = String(claudeTarget.id || '');
    if (paneId !== transcriptPaneId) {
      resetTranscriptCache();
      transcriptPaneId = paneId;
    }
    const existing = transcriptInflightByPane.get(paneId);
    if (existing && existing.requestSeq === transcriptRequestSeq) {
      existing.force = existing.force || !!opts.force;
      existing.forceBottom = existing.forceBottom || !!opts.forceBottom;
      existing.followup = existing.followup || !!opts.revalidate;
      return existing.promise;
    }
    const entry = {
      requestSeq: ++transcriptRequestSeq,
      runtimeObservationSeq: ++runtimeObservationSeq,
      force: !!opts.force,
      forceBottom: !!opts.forceBottom,
      followup: false,
      controller: typeof AbortController === 'function' ? new AbortController() : null,
      view: opts.view || null,
      promise: null,
    };
    entry.promise = loadTranscriptQuietOnce(paneId, entry);
    transcriptInflightByPane.set(paneId, entry);
    try {
      return await entry.promise;
    } finally {
      if (transcriptInflightByPane.get(paneId) === entry) {
        transcriptInflightByPane.delete(paneId);
      }
      if (entry.followup && claudeUiIsActive()
        && claudeTarget && String(claudeTarget.id || '') === paneId) {
        setTimeout(() => loadTranscriptQuiet().catch(() => {}), 0);
      }
    }
  }

  async function loadTranscriptQuietOnce(paneId, entry) {
    try {
      ensureRewindStateLoaded();
      const needsCanonicalRewindHistory = rewindBranchPendingByPane.has(paneId);
      const data = await rtFetch(
        '/panes/' + encodeURIComponent(paneId)
        + '/transcript?limit=' + TRANSCRIPT_PAGE
        + (needsCanonicalRewindHistory ? '&rewind=true' : ''),
        entry.controller ? { signal: entry.controller.signal } : undefined,
      );
      if (!isCurrentTranscriptResponse(
        paneId,
        entry.requestSeq,
        claudeTarget && claudeTarget.id,
        transcriptRequestSeq
      )) return;
      const newest = data.messages || data.items || data || [];
      const list = Array.isArray(newest) ? newest : [];
      const responseSession = String((data && (data.session || (data.hud && data.hud.session_id))) || '');
      const responseCursor = String((data && data.cursor) || '');
      const responseHistoryRevision = String((data && data.history_revision) || '');
      if (entry.view) {
        const saved = !transcriptResetPendingByPane.has(paneId)
          && !rewindBranchPendingByPane.has(paneId)
          && validatedPaneViewHistory(entry.view, claudeTarget, data);
        if (saved) {
          transcriptCache = saved.messages;
          transcriptSessionId = saved.session;
          transcriptHistoryRevision = saved.historyRevision;
          transcriptHasMoreBefore = saved.hasMoreBefore;
          transcriptBeforeCursor = saved.beforeCursor;
          transcriptCursor = saved.cursor;
          transcriptUserCursor = saved.userCursor;
          transcriptWindowDetached = saved.windowDetached;
        } else {
          // A restarted/rewound agent must never inherit cached history or
          // cursors. Replace its preview with the fresh response.
          resetTranscriptDomState();
          entry.forceBottom = true;
        }
        entry.view = null;
        // A detached history window may return before the normal render path.
        // Its successful revalidation must still remove the stale-content note.
        if (herdrClaudeEls.transcript) {
          herdrClaudeEls.transcript.querySelectorAll('.cl-transcript-sync').forEach(node => node.remove());
        }
      }
      const previousTranscriptCursor = String(transcriptCursor || '');
      const responseUserCursor = String((data && data.user_turn_cursor) || '');
      const responseSessionMeta = data && data.session_meta && typeof data.session_meta === 'object'
        ? data.session_meta
        : null;
      const responseRewindPoints = Array.isArray(data && data.rewind_points)
        ? data.rewind_points
        : null;
      const pendingRewind = rewindBranchPendingByPane.get(paneId);
      if (
        pendingRewind
        && pendingRewind.deferred
        && claudeTarget
        && String(claudeTarget.id || '') === paneId
        && claudeUiIsActive()
      ) {
        pendingRewind.timedOut = false;
        pendingRewind.timeoutReported = false;
        scheduleRewindBranchWait(paneId, pendingRewind);
      }
      const pendingDecision = pendingRewind
        ? rewindPendingReconcileDecision(pendingRewind, {
          paneExists: true,
          paneFingerprint: rewindPaneFingerprint(
            herdrPanes.find(pane => String(pane.id || '') === paneId) || claudeTarget
          ),
          paneGeneration: rewindPaneGeneration(
            herdrPanes.find(pane => String(pane.id || '') === paneId) || claudeTarget
          ),
          responseSession: responseSession,
          sessionMetaAvailable: !!(
            responseSessionMeta && String(responseSessionMeta.id || '')
          ),
          forkedFromSession: String(
            (responseSessionMeta && responseSessionMeta.forked_from_id) || ''
          ),
          messages: list,
          rewindPoints: responseRewindPoints,
          historyBaseThread: responseSessionMeta?.history_base?.thread_id || '',
          historyRevision: responseHistoryRevision,
          historyIncomplete: !!data.history_incomplete,
        })
        : 'wait';
      if (pendingRewind && (
        pendingDecision === 'observe-external-session'
        || pendingDecision === 'wait-mismatch'
        || pendingDecision === 'wait-lineage'
        || pendingDecision === 'wait-canonical'
        || pendingDecision === 'wait-canonical-prefix'
      )) {
        if (pendingDecision === 'observe-external-session') {
          if (String(pendingRewind.observedSession || '') !== responseSession) {
            pendingRewind.observedSession = responseSession;
            pendingRewind.incompatibleCount = 1;
            pendingRewind.incompatibleStartedAt = Date.now();
          } else {
            pendingRewind.incompatibleCount =
              Number(pendingRewind.incompatibleCount || 0) + 1;
          }
          persistRewindState();
        }
        // A new rollout can be visible before Codex finishes restoring the
        // selected prompt. Keep the old DOM and write lock until the new
        // history either matches or remains stably incompatible.
        return;
      }
      if (pendingRewind && pendingDecision === 'wait' && pendingRewind.observedSession) {
        pendingRewind.observedSession = '';
        pendingRewind.incompatibleCount = 0;
        pendingRewind.incompatibleStartedAt = 0;
        persistRewindState();
      }
      if (pendingDecision === 'clear-pane' || pendingDecision === 'clear-external-session') {
        clearPendingRewind(paneId);
        if (pendingDecision === 'clear-external-session') {
          showBanner('会话已在外部切换，已取消旧回退核验锁。', false);
        }
      }
      if (pendingDecision === 'complete-same-thread') {
        rewindMenuActiveByPane.delete(paneId);
        clearPendingRewind(paneId);
        // Native draft handling can safely submit or move the restored text.
        // Do not create the obsolete new-thread-only remote composer lock.
        refreshNativeComposer(paneId).catch(() => {});
        showBanner('已回退到所选提问，历史已同步。终端草稿可原样提交或移到网页编辑。', false);
      }
      const preRolloutRemote = rewindRemoteComposerRecord(paneId);
      if (
        preRolloutRemote
        && preRolloutRemote.preRolloutBranch
        && transcriptSessionChanged(preRolloutRemote.parentSession, responseSession)
      ) {
        const remoteGateDecision = rewindRemoteReconcileDecision(preRolloutRemote, {
          paneExists: true,
          paneFingerprint: rewindPaneFingerprint(
            herdrPanes.find(pane => String(pane.id || '') === paneId) || claudeTarget
          ),
          paneGeneration: rewindPaneGeneration(
            herdrPanes.find(pane => String(pane.id || '') === paneId) || claudeTarget
          ),
          responseSession: responseSession,
          sessionMetaAvailable: !!(
            responseSessionMeta && String(responseSessionMeta.id || '')
          ),
          forkedFromSession: String(
            (responseSessionMeta && responseSessionMeta.forked_from_id) || ''
          ),
          messages: list,
          responseUserCursor: responseUserCursor,
        });
        if (remoteGateDecision !== 'submitted') {
          if (remoteGateDecision === 'lineage-mismatch') {
            preRolloutRemote.recoveryRequired = true;
            persistRewindState();
            showBanner(
              '检测到的新会话不是本次回退创建的分支。网页已保留原对话并锁定发送，请在原始终端核对。',
              true
            );
          }
          // The native fork can surface before its metadata and restored turn
          // are both readable. Never replace the old transcript DOM until the
          // new session proves lineage and the submitted user-turn receipt.
          return;
        }
      }
      const pendingReset = transcriptResetPendingByPane.get(paneId);
      const pendingResetCompleted = pendingReset
        && transcriptSessionChanged(pendingReset.previousSession, responseSession);
      if (pendingReset && !pendingResetCompleted) {
        // /new was accepted, but the resolver still points at the old rollout.
        // Keep the page clear rather than flashing the previous conversation
        // back, even after a reload or a slow next prompt. The marker is only
        // retired when a different native session is proven.
        transcriptCache = [];
        transcriptBeforeCursor = null;
        renderTranscriptWithOptimisticUserMessages([], {
          force: true,
          forceBottom: entry.forceBottom,
        }, paneId);
        if (data && data.hud) applyComposerHud(data.hud);
        return;
      }
      if (pendingReset) {
        transcriptResetPendingByPane.delete(paneId);
        persistTranscriptResetPendingState();
      }
      transcriptTailReady = true;
      const sessionChanged = pendingDecision === 'complete-same-thread'
        || transcriptSessionChanged(transcriptSessionId, responseSession)
        || !!pendingResetCompleted
        || nativeHistoryChanged(transcriptHistoryRevision, responseHistoryRevision);
      const responseBackend = String((data && data.backend) || '').trim().toLowerCase();
      const targetBackendNow = String((claudeTarget && (claudeTarget.backend || claudeTarget.detected_backend)) || '').trim().toLowerCase();
      if (responseBackend && targetBackendNow && responseBackend !== targetBackendNow) {
        scheduleClaudeSseRefresh(true, false);
      }
      const hasStructuredCachedMessages = transcriptCache.some(m => messageKind(m) !== 'terminal');
      if (
        String((data && data.source) || '') === 'session_pending'
        && !list.length
        && hasStructuredCachedMessages
        && transcriptDomMode !== 'terminal'
        && !sessionChanged
      ) {
        // A working Codex TUI can briefly fail screen-bind. Keep the last
        // structured transcript instead of painting "当前没有历史内容",
        // but NEVER keep a stale raw Terminal surface after entering a CLI.
        applyTranscriptState(data, paneId, entry.runtimeObservationSeq);
        if (data && data.hud) applyComposerHud(data.hud);
        return;
      }
      if (sessionChanged) {
        // Invalidate any upward-history request that started against the prior session.
        transcriptRequestSeq += 1;
        transcriptWindowDetached = false;
        transcriptCache = [];
        transcriptHasMoreBefore = true;
        transcriptBeforeCursor = null;
        resetPrevQuestionNavigation();
        removeTranscriptResetOptimisticMessages(paneId);
      }
      if (responseSession) transcriptSessionId = responseSession;
      transcriptHistoryRevision = responseHistoryRevision;
      if (
        !sessionChanged
        && previousTranscriptCursor
        && responseCursor
        && previousTranscriptCursor !== responseCursor
      ) {
        notePaneOutputActivity(paneId, 'transcript-progress');
      }
      transcriptCursor = responseCursor;
      transcriptUserCursor = responseUserCursor;
      const projectParentBranch = !!(
        preRolloutRemote
        && preRolloutRemote.preRolloutBranch
        && !transcriptSessionChanged(preRolloutRemote.parentSession, responseSession)
        && preRolloutRemote.candidate
      );
      const renderList = projectParentBranch
        ? rewindBranchProjectedMessages(list, preRolloutRemote.candidate)
        : list;
      if (transcriptWindowDetached && !sessionChanged && !entry.forceBottom) {
        applyTranscriptState(data, paneId, entry.runtimeObservationSeq);
        if (data.hud) applyComposerHud(data.hud);
        const latestButton = document.getElementById('cl-newmsg');
        if (latestButton) { latestButton.textContent = '返回最新消息'; latestButton.classList.add('show'); }
        return;
      }
      if (entry.forceBottom && transcriptWindowDetached) {
        transcriptCache = [];
        transcriptWindowDetached = false;
      }
      transcriptHistoryTruncated = !!data.history_truncated;
      transcriptHistoryWarning = data.history_incomplete ? String(data.history_warning || "部分父会话记录不可用，历史尚不完整") : "";
      // Preserve any older prefix already loaded via upward scroll.
      if (projectParentBranch) {
        transcriptCache = renderList.slice();
        transcriptHasMoreBefore = false;
        transcriptBeforeCursor = null;
      } else if (!sessionChanged && transcriptCache.length > renderList.length) {
        transcriptCache = mergeTranscriptNewest(transcriptCache, renderList);
      } else {
        transcriptCache = renderList.slice();
      }
      if (transcriptCache.length > TRANSCRIPT_WINDOW_LIMIT && transcriptStickBottom) {
        transcriptCache = renderList.slice();
      }
      if (!projectParentBranch && data.has_more_before != null && transcriptCache.length <= renderList.length) {
        // Fresh/tail load: trust server flag
        transcriptHasMoreBefore = !!data.has_more_before;
        transcriptBeforeCursor = transcriptHasMoreBefore
          ? transcriptNextBeforeCursor(data)
          : null;
      } else if (!projectParentBranch && data.has_more_before === false && transcriptCache.length <= TRANSCRIPT_PAGE) {
        transcriptHasMoreBefore = false;
        transcriptBeforeCursor = null;
      }
      // If we already hold more than one page, keep hasMore from older loads.
      applyTranscriptState(data, paneId, entry.runtimeObservationSeq);
      renderTranscriptWithOptimisticUserMessages(transcriptCache, {
        force: entry.force,
        forceBottom: entry.forceBottom,
      }, paneId);
      if (data && data.hud) applyComposerHud(data.hud);
      else refreshComposerHud().catch(() => {});
      // Recover from sticky "Network Error: HTTP 500" after backend is healthy again.
      clearNetworkErrorBanner();
      completeRewindBranchIfConfirmed(
        paneId,
        responseSession,
        list,
        responseCursor,
        responseUserCursor,
        responseRewindPoints,
      );
      confirmRewindRemoteSubmissionFromTranscript(
        paneId,
        responseSession,
        list,
        responseUserCursor,
      );
      reconcileRewindRemoteComposer(paneId, responseSession, list, {
        sessionMeta: responseSessionMeta,
        responseCursor: responseCursor,
        responseUserCursor: responseUserCursor,
      }).catch(() => {});
    } catch (e) {
      if (!isCurrentTranscriptResponse(
        paneId,
        entry.requestSeq,
        claudeTarget && claudeTarget.id,
        transcriptRequestSeq
      )) return;
      const syncNote = herdrClaudeEls.transcript && herdrClaudeEls.transcript.querySelector('.cl-transcript-sync');
      if (syncNote) syncNote.textContent = '同步暂未成功 · 当前显示上次读取的内容';
      // Background quiet polls must not pin a permanent red banner over a live chat.
      // Force loads (user switch / explicit refresh) still surface the error.
      if (entry.force) showBanner(e.message || 'Network Error', true);
      else if (entry.forceBottom) showBanner(e.message || 'Network Error', true);
      // silent otherwise — next successful poll clears any leftover banner
    }
  }

  function cancelPaneSelection() {
    paneSelectRequestSeq += 1;
    const controller = paneSelectAbortController;
    paneSelectAbortController = null;
    if (controller) {
      try { controller.abort(); } catch (_) {}
    }
  }

  async function selectHerdrPane(pane, opts) {
    if (!pane || !pane.id) return;
    opts = opts || {};
    directorySessionEntrySeq += 1;
    const backend = paneBackend(pane) || 'terminal';
    const previousPaneId = String((claudeTarget && claudeTarget.id) || composerPaneId || '');
    const nextPaneId = String(pane.id || '');
    if (!opts.restore && nextPaneId) {
      markBoardPaneSeen(nextPaneId, true);
    }
    if (!claudeForcePicker && previousPaneId === nextPaneId && claudeTarget
      && paneTranscriptPreviewIdentity(claudeTarget) === paneTranscriptPreviewIdentity(pane)) {
      loadTranscriptQuiet({ revalidate: true }).catch(() => {});
      return claudeTarget;
    }
    const inheritedSwitchFromPaneId = escPaneSwitchGuard
      ? String(escPaneSwitchGuard.fromPaneId || '')
      : '';
    let switchDismissFromPaneId = '';
    let switchDismissPromise = null;
    if (previousPaneId && transcriptTailReady && transcriptPaneId === previousPaneId) {
      cachePaneTranscriptPreview(paneTranscriptPreviews, claudeTarget, transcriptCache, Date.now());
      if (!transcriptResetPendingByPane.has(previousPaneId) && !rewindBranchPendingByPane.has(previousPaneId)) {
        cachePaneTranscriptView(paneTranscriptViews, claudeTarget, herdrClaudeEls.transcript, {
          messages: transcriptCache, session: transcriptSessionId,
          historyRevision: transcriptHistoryRevision, hasMoreBefore: transcriptHasMoreBefore,
          beforeCursor: transcriptBeforeCursor, cursor: transcriptCursor,
          userCursor: transcriptUserCursor, windowDetached: transcriptWindowDetached,
          stickBottom: transcriptStickBottom, mode: transcriptDomMode, signature: lastTranscriptSig,
        }, Date.now());
      }
    }
    if (previousPaneId && composerPaneId === previousPaneId) capturePaneDraft(previousPaneId);
    flushPaneDrafts();
    if (previousPaneId) flushPendingPaneInteraction(previousPaneId);
    if (previousPaneId && previousPaneId !== nextPaneId) {
      if (!inheritedSwitchFromPaneId && escNavOpen) {
        const switchSurfaceDecision = paneSwitchSurfaceDecision({
          open: escNavOpen,
          mode: escSurfaceMode,
          remoteMenuOpen: escRemoteMenuOpen,
          rewindMenuActive: rewindMenuActiveByPane.has(previousPaneId),
          dismissPending: choiceDismissPendingByPane.has(previousPaneId),
          openPending: escOpenPendingByPane.has(previousPaneId),
        });
        if (switchSurfaceDecision === 'preserve-choice') {
          setPaneCliChoiceActive(previousPaneId, true);
          hideEscNav(previousPaneId, escSurfaceOperationGeneration);
        } else if (switchSurfaceDecision === 'dismiss-remote') {
          switchDismissFromPaneId = previousPaneId;
          switchDismissPromise = dismissEscNav();
        } else if (switchSurfaceDecision === 'hide-local') {
          hideEscNav(previousPaneId, escSurfaceOperationGeneration);
        }
      }
      cancelOptimisticTranscriptRefreshesForPane(previousPaneId);
      cancelCompletionTranscriptSettle(previousPaneId);
      cancelTranscriptRequestForPane(previousPaneId);
    }
    cancelPaneSelection();
    const selectRequestSeq = paneSelectRequestSeq;
    const selectAbortController = typeof AbortController === 'function' ? new AbortController() : null;
    paneSelectAbortController = selectAbortController;
    try {
      hideCmdPopup();
      resetPromptHistoryNavigation();
      setComposerHudExpanded(false);
      claudeTarget = {
        ...pane,
        backend: backend,
        runtime_session: pane.runtime_session || paneSession(pane),
      };
      const guardFromPaneId = inheritedSwitchFromPaneId || switchDismissFromPaneId;
      if (guardFromPaneId) {
        beginEscPaneSwitchGuard(guardFromPaneId, String(claudeTarget.id || ''));
        if (switchDismissPromise) {
          Promise.resolve(switchDismissPromise).then(confirmed => {
            if (confirmed) finishEscPaneSwitchGuard(guardFromPaneId).catch(() => {});
          }).catch(() => {});
        }
      }
      activeDirectorySession = claudeTarget.runtime_session || activeDirectorySession;
      claudeForcePicker = false;
      currentWorkspaceHudModel = '';
      currentComposerHud = null;
      hideCmdPopup();
      resetPromptHistoryNavigation();
      setComposerHudExpanded(false);
      bottomWorkspaceId = claudeTarget.workspace_id || '';
      bottomSessionName = claudeTarget.runtime_session || '';
      createTargetSession = claudeTarget.runtime_session || createTargetSession;
      rememberHerdrTarget(claudeTarget);
      setHerdrInWorkspaceSession(true);
      // Collapse progressive sheet after switch so Session/Workspace/Agent chips
      // return to the compact (session-bar only) state and free chat space.
      bottomSheetSession = null;
      window.__herdrSelectedPane = claudeTarget;
      restorePaneDraft(String(claudeTarget.id || ''));
      syncActivityIndicatorMonitors();
      lastTranscriptSig = '';
      transcriptStickBottom = true;
      resetTranscriptCache();
      enterPickerMode(false);
      // A preview paints immediately but never populates the authoritative
      // transcript/cursors or confirms a send. Fresh reads still own all state.
      const preview = !transcriptResetPendingByPane.has(nextPaneId)
        && !rewindBranchPendingByPane.has(nextPaneId)
        && readPaneTranscriptPreview(paneTranscriptPreviews, claudeTarget, Date.now());
      const view = !transcriptResetPendingByPane.has(nextPaneId)
        && !rewindBranchPendingByPane.has(nextPaneId)
        && restorePaneTranscriptView(paneTranscriptViews, claudeTarget, herdrClaudeEls.transcript, Date.now());
      if (view) {
        transcriptDomPaneId = nextPaneId;
        transcriptDomMode = view.mode;
        lastTranscriptSig = view.signature;
        transcriptStickBottom = view.stickBottom;
      } else {
        renderTranscript(preview || [], { force: true, forceBottom: true });
      }
      if ((view || preview) && herdrClaudeEls.transcript) {
        const note = document.createElement('div');
        note.className = 'cl-transcript-sync';
        note.setAttribute('role', 'status');
        note.textContent = '上次读取的内容 · 正在同步最新记录…';
        // A status line must not shift the reader's restored message anchor.
        herdrClaudeEls.transcript.appendChild(note);
      }
      syncDirectorySelection();
      lastPickerSig = directoryPickerSignature();
      syncHeader();
      lastBottomSig = '';
      renderBottomStrip(true);
      lastWorkspaceHeaderSig = '';
      lastWsTabsSig = '';
      lastWsStatuslineSig = '';
      renderWorkspaceChrome(true);
      // The global SSE only follows the primary Herdr session. Revalidate a
      // secondary-session pane immediately so its cached status cannot linger,
      // while avoiding an extra inventory request for event-covered panes.
      const selectedSseCovered = sseCoversPane(
        herdrPrimarySession,
        paneSession(claudeTarget),
        claudeSseHealthy,
      );
      if (!selectedSseCovered) loadSnapshot({ revalidate: true }).catch(() => {});

      const selectRequest = opts.syncTarget === false
        ? Promise.resolve(null)
        : rtFetch('/select', {
          method: 'POST',
          body: JSON.stringify({ pane_id: pane.id, backend: backend }),
          ...(selectAbortController ? { signal: selectAbortController.signal } : {}),
        }).then(() => null, error => error);
      const transcriptRequest = loadTranscriptQuiet({ force: true, forceBottom: transcriptStickBottom, view });
      const [selectError] = await Promise.all([selectRequest, transcriptRequest]);
      if (!paneSelectionStillCurrent(
        selectRequestSeq,
        paneSelectRequestSeq,
        claudeForcePicker,
        nextPaneId,
        claudeTarget && claudeTarget.id,
      )) return null;
      const selectedTarget = claudeTarget;
      refreshQueue(true).catch(() => {});
      invalidateCmdCache(backend);
      ensureCommandsForBackend(backend).catch(() => {});
      const label = paneLabel(selectedTarget);
      if (selectError) {
        const detail = selectError && selectError.message ? selectError.message : 'Network Error';
        const warning = '当前窗口已打开，但服务器选择同步失败：' + detail;
        showBanner(warning, true);
        toast(warning, true);
      } else {
        toast('已选择 ' + (selectedTarget.runtime_session || '') + ' / ' + label
          + (backend === 'terminal' ? '（终端）' : ''));
      }
      const selectedPaneId = String(selectedTarget.id || '');
      if (
        !escPaneSwitchGuard
        || String(escPaneSwitchGuard.toPaneId || '') !== selectedPaneId
      ) {
        maybeOpenCliChoice(selectedPaneId).catch(() => {});
      }
      return selectedTarget;
    } catch (e) {
      if (selectRequestSeq === paneSelectRequestSeq) toast(e.message || 'Network Error', true);
      return null;
    } finally {
      if (selectRequestSeq === paneSelectRequestSeq
        && paneSelectAbortController === selectAbortController) {
        paneSelectAbortController = null;
      }
    }
  }

  async function refreshClaude(opts) {
    opts = opts || {};
    const refreshTargetId = String((claudeTarget && claudeTarget.id) || '');
    const refreshSelectSeq = paneSelectRequestSeq;
    const refreshPickerMode = !!claudeForcePicker;
    try {
      showBanner('');
      lastPickerSig = '';
      lastBottomSig = '';
      await loadSnapshot({ forceRender: true });
      if (claudeTarget && !claudeForcePicker) {
        await loadTranscriptQuiet({ force: true, forceBottom: transcriptStickBottom });
        maybeOpenCliChoice(String(claudeTarget.id || '')).catch(() => {});
      }
      if (herdrClaudeEls.pollTag) herdrClaudeEls.pollTag.textContent = 'live';
    } catch (e) {
      const selectionUnchanged = refreshSelectSeq === paneSelectRequestSeq
        && refreshTargetId === String((claudeTarget && claudeTarget.id) || '')
        && refreshPickerMode === !!claudeForcePicker;
      if (!selectionUnchanged) return;
      // A network failure is not evidence that the selected Agent disappeared.
      // Keep its cached transcript/draft visible and let the next refresh recover.
      if (claudeTarget && !claudeForcePicker) {
        showBanner(e.message || 'Network Error', true);
        toast(e.message || 'Network Error', true);
        return;
      }
      // With no selected Agent, keep the directory usable instead of an empty shell.
      enterPickerMode(true);
      try { await renderPicker(true); } catch (_) {}
      showBanner(e.message || 'Network Error', true);
      toast(e.message || 'Network Error', true);
    }
  }

  function startUncoveredSessionPolling() {
    stopUncoveredSessionPolling();
    claudeRailPollLoop = createCompletionScheduledLoop({
      idleDelay: 10000,
      errorDelay: 4000,
      task: async () => {
        if (!claudeUiIsActive()) return 10000;
        const needsRailFallback = !claudeSseHealthy && hasUncoveredHerdrSessions(
          herdrPrimarySession,
          herdrSessionInventory
        );
        if (!needsRailFallback) return 10000;
        await loadSnapshot({ revalidate: true });
        return 2000;
      },
    });
    claudeRailPollLoop.start(250);
  }

  function stopUncoveredSessionPolling() {
    if (claudeRailPollLoop) claudeRailPollLoop.stop();
    claudeRailPollLoop = null;
  }

  function startClaudePolling() {
    clearTimeout(claudePollTimer);
    clearInterval(claudePollTimer);
    resumeActivityIndicatorProbes();
    startUncoveredSessionPolling();
    // Adaptive interval: while agent is working, poll fast so streamed Grok/Codex
    // text appears without a full page refresh. Idle stays quiet.
    function scheduleNext(ms) {
      clearTimeout(claudePollTimer);
      clearInterval(claudePollTimer);
      claudePollTimer = setTimeout(tick, ms);
    }
    function tick() {
      if (document.hidden || (typeof currentTab !== 'undefined' && currentTab !== 'claude')) {
        scheduleNext(30000);
        return;
      }
      const busy = !!(claudeTarget && !claudeForcePicker
        && paneIndicatorState(claudeTarget) === 'working');
      if (claudeTarget && !claudeForcePicker) {
        loadTranscriptQuiet().catch(() => {});
        if (!busy) scheduleCliChoiceProbe(String(claudeTarget.id || ''), 120);
        if (!busy) refreshQueue(true).catch(() => {});
        loadSnapshot().catch(() => {});
      } else {
        loadSnapshot().catch(() => {});
      }
      const targetSession = claudeTarget ? paneSession(claudeTarget) : activeDirectorySession;
      const sseCovered = sseCoversPane(herdrPrimarySession, targetSession, claudeSseHealthy);
      scheduleNext(claudePollDelay(claudeSseHealthy, busy, sseCovered));
    }
    scheduleNext(1200);
  }

  function stopClaudePolling() {
    clearTimeout(claudePollTimer);
    clearInterval(claudePollTimer);
    claudePollTimer = 0;
    stopUncoveredSessionPolling();
    pauseActivityIndicatorProbes();
  }

  function startClaudeTmuxSync() {
    startClaudePolling();
  }
  function stopClaudeTmuxSync() { stopClaudePolling(); }
  function stopClaudeAgentEvents() {
    if (claudeEvents) {
      try { claudeEvents.close(); } catch (_) {}
      claudeEvents = null;
    }
    claudeSseHealthy = false;
    if (claudeSseRefreshTimer) clearTimeout(claudeSseRefreshTimer);
    claudeSseRefreshTimer = 0;
    claudeSseNeedsSnapshot = false;
    claudeSseNeedsTranscript = false;
  }
  function stopClaudeSplitPolling() {}
  function parseHeaderUsageWindows(text) {
    const windows = [];
    const lines = String(text || '').split('\n');
    let model = '';
    for (let i = 0; i < lines.length; i++) {
      const raw = lines[i] || '';
      const line = raw.trim();
      if (line
        && !/^(Codex|Claude|Grok|Agy)\s+Usage$/i.test(line)
        && !/^[-=]+$/.test(line)
        && !/^\S+\s*=/.test(line)
        && !/^[·•-]\s*/.test(line)
        && !/(\d+(?:\.\d+)?)%\s*used/i.test(line)
        && !/^Resets?\s+/i.test(line)
        && !/^█+$/.test(line)) {
        model = line;
      }
      const pctMatch = raw.match(/(\d+(?:\.\d+)?)%\s*used/i);
      if (!pctMatch) continue;
      let label = '';
      for (let j = i - 1; j >= 0; j--) {
        const previous = lines[j].trim().replace(/^[·•-]\s*/, '');
        if (previous && !/^[-=]+$/.test(previous) && !/^\S+\s+=/.test(previous) && !/^█/.test(previous)) {
          label = previous;
          break;
        }
      }
      let reset = '';
      if (i + 1 < lines.length) {
        const match = lines[i + 1].match(/Resets?\s+(.+)/i);
        if (match) reset = match[1].trim();
      }
      windows.push({
        model: model,
        label: label || 'Usage',
        pct: Number(pctMatch[1]),
        reset: reset,
      });
    }
    return windows;
  }

  function usageToolForBackend(backend) {
    const value = String(backend || '').toLowerCase();
    if (value === 'agy' || value === 'gemini') return 'agy';
    return value === 'codex' || value === 'grok' ? value : '';
  }

  function pickHeaderUsageWindows(backend, windows) {
    const list = Array.isArray(windows) ? windows : [];
    const tool = usageToolForBackend(backend);
    if (tool === 'grok') {
      const pick = (pattern) => list.find((window) => pattern.test(String((window && window.label) || '')));
      const selected = [pick(/week|本周|weekly/i)].filter(Boolean);
      return (selected.length ? selected : list).slice(0, 1);
    }
    if (tool === 'agy') {
      const geminiRows = list.filter((window) => /gemini/i.test(String((window && window.model) || '')));
      const source = geminiRows.length ? geminiRows : list;
      const pick = (pattern) => source.find((window) => pattern.test(String((window && window.label) || '')));
      const selected = [pick(/five\s*hour|5h|5\s*hour|小时/i), pick(/week|本周|weekly/i)].filter(Boolean);
      return (selected.length ? selected : source).slice(0, 2);
    }
    const primary = list.filter((window) => {
      const model = String((window && window.model) || '').toLowerCase();
      return !model || model === 'codex' || model.includes('default');
    });
    const source = primary.length ? primary : list;
    const pick = (pattern) => source.find((window) => pattern.test(String(window.label || '')));
    const selected = [pick(/5h|5\s*hour|小时/i), pick(/week|本周/i)].filter(Boolean);
    return (selected.length ? selected : source).slice(0, 2);
  }

  function pickHeaderCodexUsageWindows(windows) {
    return pickHeaderUsageWindows('codex', windows);
  }

  function headerUsageLabel(label) {
    const value = String(label || '').trim();
    if (/5h|5\s*hour|five\s*hour|小时/i.test(value)) return '5小时';
    if (/week|本周|weekly/i.test(value)) return '本周';
    if (/build/i.test(value)) return 'Build';
    return value.replace(/^Current\s+/i, '').replace(/\s+window$/i, '').slice(0, 18) || 'Usage';
  }

  function headerUsageReset(reset) {
    return String(reset || '').replace(/\s*\(.+?\)\s*$/, '').replace(/^Resets?\s+/i, '').slice(0, 30);
  }

  function headerUsageColor(pct) {
    if (pct < 50) return 'var(--green)';
    if (pct < 80) return 'var(--yellow)';
    return 'var(--red)';
  }

  function compactFooterUsageText(backend, windows, inflight, compact) {
    if (!usageToolForBackend(backend)) return '';
    const items = pickHeaderUsageWindows(backend, windows).filter(item => Number.isFinite(Number(item && item.pct)));
    if (!items.length) return inflight ? 'Usage …' : '';
    return items.map(item => {
      const pct = Math.round(Math.max(0, Math.min(100, Number(item.pct)))) + '%';
      return compact ? pct : (headerUsageLabel(item.label) + ' ' + pct);
    }).join(' · ');
  }

  function compactFooterUsageTitle(backend, windows) {
    return pickHeaderUsageWindows(backend, windows)
      .filter(item => Number.isFinite(Number(item && item.pct)))
      .map(item => {
        const label = headerUsageLabel(item.label);
        const reset = headerUsageReset(item.reset);
        return label + '已用 ' + Math.round(Math.max(0, Math.min(100, Number(item.pct)))) + '%'
          + (reset ? '，重置 ' + reset : '');
      })
      .join('；');
  }

  function headerUsageCard(label, pct, meta, unavailable) {
    const rawPct = Number(pct);
    const valid = !unavailable && Number.isFinite(rawPct) && rawPct >= 0;
    const bounded = valid ? Math.max(0, Math.min(100, rawPct)) : 0;
    return '<div class="cl-header-usage-card' + (valid ? '' : ' is-unavailable') + '">' +
      '<div class="cl-header-usage-head">' +
        '<span class="cl-header-usage-label">' + escapeHtml(label) + '</span>' +
        '<span class="cl-header-usage-pct">' + (valid ? escapeHtml(String(Math.round(bounded)) + '%') : '—') + '</span>' +
      '</div>' +
      '<div class="cl-header-usage-bar"><div class="cl-header-usage-fill" style="width:' +
        (valid ? Math.max(bounded, bounded > 0 ? 1 : 0) : 0) + '%;background:' +
        (valid ? headerUsageColor(bounded) : 'var(--border)') + '"></div></div>' +
      '<div class="cl-header-usage-reset">' + escapeHtml(meta || '') + '</div>' +
    '</div>';
  }

  function renderHeaderUsage() {
    const root = herdrClaudeEls.headerUsage;
    if (!root) return;
    const backend = currentBackend();
    const tool = usageToolForBackend(backend);
    if (!hasActiveAgentSelection(claudeTarget, claudeForcePicker) || !tool) {
      root.innerHTML = '';
      root.classList.remove('loading', 'is-unavailable');
      renderWsStatusline(true);
      return;
    }
    const items = pickHeaderUsageWindows(backend, headerUsageWindows);
    root.classList.toggle('loading', headerUsageInflight);
    root.classList.toggle('is-unavailable', !items.length);
    if (!items.length) {
      root.innerHTML = headerUsageCard(
        tool === 'agy' ? 'Agy Usage' : (tool === 'grok' ? 'Grok Usage' : 'Codex Usage'),
        null,
        headerUsageError || (headerUsageInflight ? '查询中…' : '暂不可用'),
        true
      );
      renderWsStatusline(true);
      return;
    }
    root.innerHTML = items.map((item) => headerUsageCard(
      headerUsageLabel(item.label),
      item.pct,
      headerUsageReset(item.reset) ? ('重置 ' + headerUsageReset(item.reset)) : '实时账户用量',
      false
    )).join('');
    renderWsStatusline(true);
  }

  function startClaudePickerUsageTimer() {
    if (headerUsageTimer) return;
    headerUsageTimer = setInterval(() => refreshClaudePickerUsage(false), HEADER_USAGE_REFRESH_MS);
  }

  function stopClaudePickerUsageTimer() {
    if (!headerUsageTimer) return;
    clearInterval(headerUsageTimer);
    headerUsageTimer = 0;
  }

  async function refreshClaudePickerUsage(force) {
    const tool = usageToolForBackend(currentBackend());
    renderHeaderUsage();
    if (!hasActiveAgentSelection(claudeTarget, claudeForcePicker) || !tool || document.hidden) return;
    if (typeof currentTab !== 'undefined' && currentTab !== 'claude') return;
    startClaudePickerUsageTimer();
    const now = Date.now();
    if (headerUsageInflight) return;
    if (headerUsageBackend !== tool) {
      headerUsageWindows = [];
      headerUsageError = '';
      headerUsageAt = 0;
      headerUsageBackend = tool;
    }
    // Page switches call this with force=true. Keep one cooldown for both
    // success and failure so a broken helper cannot be respawned every poll.
    if (!force && headerUsageAt && now - headerUsageAt < HEADER_USAGE_REFRESH_MS) return;
    headerUsageAt = now;
    headerUsageInflight = true;
    renderHeaderUsage();
    try {
      const data = await apiFetch('/usage/' + tool + '?_=' + Date.now());
      if (!data || data.ok !== true) {
        throw new Error((data && data.error) || (tool === 'agy' ? 'Agy Usage 查询失败' : (tool === 'grok' ? 'Grok Usage 查询失败' : 'Codex Usage 查询失败')));
      }
      headerUsageWindows = parseHeaderUsageWindows((data && data.output) || '');
      headerUsageError = headerUsageWindows.length ? '' : '未返回可用窗口';
    } catch (error) {
      headerUsageWindows = [];
      headerUsageError = (error && error.message) || 'Usage 暂不可用';
    } finally {
      headerUsageInflight = false;
      renderHeaderUsage();
    }
  }
  function refreshClaudeSplitPanels() {}
  function startClaudeSplitPolling() {}

  function claudeUiIsActive() {
    return !document.hidden
      && (typeof currentTab === 'undefined' || currentTab === 'claude');
  }

  function patchPaneStatusFromRuntimeEvent(data) {
    const paneId = String((data && data.resource_id) || '');
    const status = runtimeEventAgentStatus(data);
    if (!paneId || status === 'unknown') return { found: false, changed: false };
    const pane = herdrPanes.find(item => String(item.id || '') === paneId);
    if (!pane) return { found: false, changed: false };
    const beforeStatus = normalizePaneActivityState(pane.agent_status || pane.status);
    const beforeIndicator = paneIndicatorState(pane);
    // Every accepted status event is a new runtime observation, even when the
    // text value is still "working". Discard a prior durable completion so the
    // new generation turns orange immediately and gets one bounded probe.
    invalidatePaneActivityProbeEvidence(paneId);
    if (status === 'idle' || status === 'done') {
      const settledActivity = activityStateForPane(paneId, false);
      if (settledActivity) {
        settledActivity.workingSince = 0;
        settledActivity.optimisticUntil = 0;
        settledActivity.lastBusy = false;
        settledActivity.probeReason = '';
      }
    }
    const before = normalizePaneActivityState(paneState(pane));
    const eventAt = normalizeIndicatorTimestamp(data && data.occurred_at) || Date.now();
    if (status === 'working' || status === 'blocked') {
      markPaneIndicatorWorking(paneId, eventAt, false);
    } else if ((status === 'idle' || status === 'done')
      && (before === 'working' || before === 'blocked' || status === 'done')) {
      markPaneIndicatorCompleted(paneId, eventAt, false);
    }
    const eventObservationSeq = ++runtimeObservationSeq;
    pane.status = status;
    pane.agent_status = status;
    paneRuntimeObservationByPane.set(paneId, {
      seq: eventObservationSeq,
      status: status,
    });
    if (claudeTarget && String(claudeTarget.id || '') === paneId) {
      claudeTarget.status = status;
      claudeTarget.agent_status = status;
      transcriptRuntimeStatus = status;
      transcriptRuntimeObservationSeq = eventObservationSeq;
    }
    const after = normalizePaneActivityState(paneState(pane));
    return {
      found: true,
      changed: before !== after,
      beforeStatus: beforeStatus,
      beforeIndicator: beforeIndicator,
      pane: pane,
    };
  }

  function scheduleClaudeSseRefresh(needsSnapshot, needsTranscript) {
    claudeSseNeedsSnapshot = claudeSseNeedsSnapshot || !!needsSnapshot;
    claudeSseNeedsTranscript = claudeSseNeedsTranscript || !!needsTranscript;
    if (claudeSseRefreshTimer) return;
    claudeSseRefreshTimer = setTimeout(() => {
      claudeSseRefreshTimer = 0;
      const refreshSnapshot = claudeSseNeedsSnapshot;
      const refreshTranscript = claudeSseNeedsTranscript;
      claudeSseNeedsSnapshot = false;
      claudeSseNeedsTranscript = false;
      if (!claudeUiIsActive()) return;
      if (refreshSnapshot) loadSnapshot({ revalidate: true }).catch(() => {});
      if (refreshTranscript && claudeTarget && !claudeForcePicker) {
        loadTranscriptQuiet({ revalidate: true }).catch(() => {});
      }
    }, 400);
  }

  function startClaudeEvents() {
    stopClaudeAgentEvents();
    if (!claudeUiIsActive()) return;
    try {
      const source = new EventSource(HERDR_RT + '/events', { withCredentials: true });
      claudeEvents = source;
      // Named SSE events (event: pane.updated) do NOT fire onmessage — must
      // register each type. Payload carries event_type as well.
      const onSse = (ev) => {
        if (claudeEvents !== source) return;
        if (!claudeUiIsActive()) return;
        let data;
        try { data = JSON.parse(ev.data); } catch (_) { return; }
        const type = data.event_type || data.type || data.event || ev.type || '';
        const runtimeSession = String(data.runtime_session || '').trim();
        const revisionReset = runtimeEventResetsRevision(type);
        if (revisionReset && runtimeSession) {
          // Named runtimes can be discarded/recreated without reconnecting the
          // browser EventSource; their mapper revision restarts at one. The
          // server-wide "all" invalidation resets every named-session mapper.
          resetRuntimeEventRevisions(claudeSseRevisionBySession, runtimeSession);
        }
        const revisionFresh = acceptRuntimeEventRevision(
          claudeSseRevisionBySession,
          data.runtime_session,
          revisionReset ? 0 : data.revision
        );
        const activePaneId = String((claudeTarget && claudeTarget.id) || '');
        const resourceId = String(data.resource_id || '');
        const affectsActivePane = !!activePaneId && (!resourceId || resourceId === activePaneId);
        if (type === 'agent.status_changed') {
          if (!revisionFresh) return;
          const nextStatus = runtimeEventAgentStatus(data);
          const patched = patchPaneStatusFromRuntimeEvent(data);
          if (patched.found) {
            syncActivityIndicatorMonitors();
            refreshAgentBoard(true).catch(() => {});
            const afterIndicator = paneIndicatorState(patched.pane);
            if (patched.changed || patched.beforeIndicator !== afterIndicator) {
              invalidateActivityIndicatorViews();
            }
            if (affectsActivePane) {
              updateActivityBar();
              if (nextStatus === 'blocked') {
                maybeOpenCliChoice(activePaneId).catch(() => {});
              }
              if (nextStatus === 'working' || nextStatus === 'blocked') {
                // The post-submit scheduler may already be the only fallback
                // for a completion event that this named Session will miss.
                // A delayed working event must not cancel it. External work
                // without a scheduler gets the same bounded reconciliation.
                if (!completionTranscriptSettleByPane.has(activePaneId)) {
                  scheduleCompletionTranscriptSettle(activePaneId);
                }
              } else if (isAgentCompletionTransition(patched.beforeStatus, nextStatus)) {
                scheduleCompletionTranscriptSettle(activePaneId);
              }
            }
            // A completion status can make the final assistant message readable,
            // but does not require another whole inventory request — UNLESS
            // the pane transitioned from terminal or changed its live backend.
            const reportedAgent = String(
              (data && data.payload && (data.payload.agent || data.payload.backend)) || ''
            ).trim().toLowerCase();
            const localBackend = String((patched.pane && (patched.pane.backend || patched.pane.detected_backend)) || '').trim().toLowerCase();
            const needsBackendSnapshot = (
              isTerminalBackend(localBackend)
              || (!!reportedAgent && reportedAgent !== localBackend)
            );
            scheduleClaudeSseRefresh(needsBackendSnapshot, affectsActivePane && !claudeForcePicker);
          } else {
            // Unknown resource means local topology missed an event; recover by
            // snapshot instead of inventing a pane.
            scheduleClaudeSseRefresh(true, false);
          }
          return;
        }
        if (type === 'transcript.changed' || type === 'pane.output_changed') {
          if (!revisionFresh) return;
          if (resourceId) notePaneOutputActivity(resourceId, 'output-progress');
          if (shouldProbeCliChoice(type, activePaneId, resourceId, escNavOpen)) {
            scheduleCliChoiceProbe(activePaneId, 350);
          }
          if (claudeTarget && (!data.resource_id || data.resource_id === claudeTarget.id)) {
            scheduleClaudeSseRefresh(false, true);
          }
          return;
        }
        if (type === 'pane.updated') {
          if (!revisionFresh) return;
          if (resourceId) notePaneOutputActivity(resourceId, 'output-progress');
          if (shouldProbeCliChoice(type, activePaneId, resourceId, escNavOpen)) {
            scheduleCliChoiceProbe(activePaneId, 350);
          }
          scheduleClaudeSseRefresh(
            true,
            !!(affectsActivePane && !claudeForcePicker)
          );
          return;
        }
        if (
          type === 'runtime.snapshot_invalidated'
          || type === 'workspace.reordered'
          || String(type).startsWith('pane.')
          || String(type).startsWith('runtime.')
          || String(type).startsWith('agent.')
          || type === 'layout.updated'
        ) {
          const paneScoped = String(type).startsWith('pane.') || String(type).startsWith('agent.');
          scheduleClaudeSseRefresh(
            true,
            !!(paneScoped && affectsActivePane && !claudeForcePicker)
          );
        }
      };
      source.onmessage = onSse;
      source.onopen = () => {
        if (claudeEvents !== source) return;
        claudeSseHealthy = true;
      };
      [
        'runtime.connected',
        'runtime.disconnected',
        'runtime.degraded',
        'runtime.snapshot_invalidated',
        'workspace.reordered',
        'pane.created',
        'pane.updated',
        'pane.closed',
        'pane.output_changed',
        'agent.detected',
        'agent.status_changed',
        'transcript.changed',
        'layout.updated',
      ].forEach((name) => {
        try { source.addEventListener(name, onSse); } catch (_) {}
      });
      source.onerror = () => {
        if (claudeEvents !== source) return;
        const wasHealthy = claudeSseHealthy;
        claudeSseHealthy = false;
        // EventSource reconnects automatically. If the healthy fallback had
        // already scheduled a 15/30s tick, nudge it once into the 1.5/5s path.
        if (wasHealthy && claudeUiIsActive()) startClaudePolling();
      };
    } catch (_) {
      startClaudePolling();
    }
  }

  function bindClaudeVisibilityLifecycle() {
    if (bindClaudeVisibilityLifecycle.bound) return;
    bindClaudeVisibilityLifecycle.bound = true;
    document.addEventListener('visibilitychange', () => {
      if (!claudeInitializedFlag) return;
      if (!claudeUiIsActive()) {
        const paneId = String((claudeTarget && claudeTarget.id) || composerPaneId || '');
        if (paneId && composerPaneId === paneId) capturePaneDraft(paneId);
        flushPaneDrafts();
        flushPendingPaneInteractions();
        flushIndicatorLedger();
        cancelPostRewindSettleRefreshes();
        cancelCompletionTranscriptSettles();
        stopClaudeAgentEvents();
        stopClaudePolling();
        return;
      }
      startClaudeEvents();
      startClaudePolling();
      scheduleIndicatorExpiryTimer();
      invalidateActivityIndicatorViews();
      loadSnapshot({ forceRender: true, revalidate: true }).catch(() => {});
      refreshAgentBoard(true).catch(() => {});
      refreshClaudePickerUsage(true).catch(() => {});
      if (claudeTarget && !claudeForcePicker) {
        loadTranscriptQuiet({ revalidate: true }).catch(() => {});
      }
    });
  }

  function revokeAttachmentPreview(item) {
    if (item && item.previewUrl && String(item.previewUrl).startsWith('blob:')) {
      try { URL.revokeObjectURL(item.previewUrl); } catch (_) {}
    }
  }

  function clearAttachments() {
    (attachmentItems || []).forEach(revokeAttachmentPreview);
    attachmentItems = [];
    renderAttachments();
  }

  function buildSendText(displayText, attachments) {
    const base = String(displayText || '').replace(/\s+$/, '');
    const paths = (attachments || [])
      .map(a => String((a && (a.path || a.abs_path)) || '').trim())
      .filter(Boolean);
    if (!paths.length) return String(displayText || '');
    const block = '请看最新截图（下列路径顺序依次对应截图 1、截图 2……）：\n' + paths.join('\n');
    if (!base.trim()) return block;
    const marker = /请看最新的?截图(?:[：:])?/;
    if (marker.test(base)) return base.replace(marker, block + '\n').replace(/\n{3,}/g, '\n\n').replace(/\s+$/, '');
    return base + '\n' + block;
  }

  function ensureScreenshotPrompt(atCursor) {
    const ta = herdrClaudeEls.input;
    if (!ta) return;
    if (/请看最新的?截图/.test(ta.value || '')) return;
    if (atCursor) {
      const start = ta.selectionStart || 0;
      const end = ta.selectionEnd || 0;
      const v = ta.value || '';
      ta.value = v.slice(0, start) + SCREENSHOT_PROMPT + v.slice(end);
      try { ta.setSelectionRange(start + SCREENSHOT_PROMPT.length, start + SCREENSHOT_PROMPT.length); } catch (_) {}
    } else {
      const cur = ta.value || '';
      ta.value = cur.trim() ? (cur.replace(/\s+$/, '') + '\n' + SCREENSHOT_PROMPT) : SCREENSHOT_PROMPT;
    }
    touchCurrentPaneDraft();
  }

  function ensureScreenshotPromptText(value) {
    const text = String(value || '');
    if (/请看最新的?截图/.test(text)) return text;
    return text.trim() ? (text.replace(/\s+$/, '') + '\n' + SCREENSHOT_PROMPT) : SCREENSHOT_PROMPT;
  }

  function renderAttachments() {
    const root = herdrClaudeEls.attachments;
    if (!root) return;
    root.innerHTML = '';
    const items = attachmentItems || [];
    root.classList.toggle('show', items.length > 0);
    root.setAttribute('aria-label', items.length
      ? '截图按从左到右编号，可在正文中写截图 1、截图 2进行引用'
      : '');
    items.forEach((att, idx) => {
      const chip = document.createElement('div');
      chip.className = 'cl-attach-chip';
      chip.title = att.path || att.name || '截图';
      const img = document.createElement('img');
      img.className = 'cl-attach-thumb';
      img.alt = '截图 ' + (idx + 1);
      if (att.previewUrl) img.src = att.previewUrl;
      const name = document.createElement('span');
      name.className = 'cl-attach-name';
      name.textContent = '截图 ' + (idx + 1);
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'cl-attach-remove';
      remove.textContent = '×';
      remove.title = '移除截图';
      remove.addEventListener('click', () => {
        const gone = attachmentItems.splice(idx, 1)[0];
        revokeAttachmentPreview(gone);
        if (!attachmentItems.length && herdrClaudeEls.input) {
          const v = String(herdrClaudeEls.input.value || '').trim();
          if (/^请看最新的?截图$/.test(v)) herdrClaudeEls.input.value = '';
        }
        renderAttachments();
        touchCurrentPaneDraft();
      });
      chip.appendChild(img);
      chip.appendChild(name);
      chip.appendChild(remove);
      root.appendChild(chip);
    });
  }

  function extensionForImageType(type) {
    const t = String(type || '').toLowerCase();
    if (t.includes('jpeg') || t.includes('jpg')) return 'jpg';
    if (t.includes('webp')) return 'webp';
    if (t.includes('gif')) return 'gif';
    if (t.includes('heic')) return 'heic';
    return 'png';
  }

  function ensureNamedImageFile(file, idx, prefix) {
    if (!file) return null;
    const type = file.type || 'image/png';
    const name = String(file.name || '').trim();
    if (name) return file;
    const fname = (prefix || 'clipboard-image') + '-' + idx + '.' + extensionForImageType(type);
    try { return new File([file], fname, { type }); }
    catch (_) { try { file.name = fname; } catch (_) {} return file; }
  }

  function clipboardImageFilesFromData(data) {
    if (!data) return [];
    const files = [];
    Array.from(data.items || []).forEach((item, idx) => {
      if (!item || item.kind !== 'file' || !/^image\//i.test(item.type || '')) return;
      const named = ensureNamedImageFile(item.getAsFile && item.getAsFile(), idx + 1, 'clipboard-image');
      if (named) files.push(named);
    });
    if (files.length) return files;
    Array.from(data.files || []).forEach((file, idx) => {
      if (!/^image\//i.test(file.type || '')) return;
      const named = ensureNamedImageFile(file, idx + 1, 'clipboard-image');
      if (named) files.push(named);
    });
    return files;
  }

  async function clipboardImageFilesFromNavigator() {
    if (!navigator.clipboard || !navigator.clipboard.read) return [];
    const items = await navigator.clipboard.read();
    const files = [];
    for (const item of items || []) {
      const type = (item.types || []).find(t => /^image\//i.test(t));
      if (!type) continue;
      const blob = await item.getType(type);
      const named = ensureNamedImageFile(blob, files.length + 1, 'clipboard-image');
      if (named) files.push(named);
    }
    return files;
  }

  async function uploadScreenshotFile(file, idx, paneId) {
    const ts = new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 14);
    const safeName = (file.name || ('img-' + idx)).replace(/[^A-Za-z0-9._-]/g, '_');
    const fname = 'mini-' + ts + '-' + idx + '-' + safeName;
    const form = new FormData();
    form.append('path', SCREENSHOT_DIR);
    form.append('file', file, fname);
    // Prefer classic Screenshot dir via /files-api/upload (abs_path under FILE_ROOT).
    try {
      const up = await apiFetch('/upload', { method: 'POST', body: form });
      return {
        name: up.name || fname,
        path: up.abs_path || up.path || '',
        abs_path: up.abs_path || up.path || '',
        rel_path: up.rel_path || up.path || '',
        previewUrl: URL.createObjectURL(file),
        mime: file.type || '',
      };
    } catch (_) {
      // Fallback: runtime pane attachment endpoint.
      if (!paneId) throw new Error('请先选择 Agent 再上传截图');
      const form2 = new FormData();
      form2.append('file', file, fname);
      const up = await rtFetch('/panes/' + encodeURIComponent(paneId) + '/attachments', {
        method: 'POST',
        body: form2,
      });
      return {
        name: up.name || fname,
        path: up.abs_path || up.path || '',
        abs_path: up.abs_path || up.path || '',
        rel_path: up.rel_path || '',
        previewUrl: URL.createObjectURL(file),
        mime: file.type || '',
      };
    }
  }

  async function uploadLargePromptText(text, filename) {
    const form = new FormData();
    form.append(
      'file',
      new Blob([String(text || '')], { type: 'text/plain;charset=utf-8' }),
      filename
    );
    return apiFetch('/prompt-artifacts', { method: 'POST', body: form });
  }

  async function removeStagedPromptFile(path) {
    try {
      return await apiFetch('/prompt-artifacts/' + encodeURIComponent(String(path || '').split('/').pop()), {
        method: 'DELETE',
      });
    } catch (error) {
      if (Number((error && error.status) || 0) === 404) return { ok: true };
      throw error;
    }
  }

  async function handleScreenshotUpload(files, opts) {
    opts = opts || {};
    if (!files || !files.length) return;
    if (!claudeTarget) {
      toast('请先选择 Agent 再上传截图', true);
      return;
    }
    const uploadPaneId = String(claudeTarget.id || '');
    const initialState = capturePaneDraft(uploadPaneId) || emptyPaneDraft();
    const room = Math.max(0, MAX_ATTACHMENTS - initialState.attachments.length);
    const batch = Array.from(files).slice(0, room);
    if (!batch.length) {
      toast('最多附加 ' + MAX_ATTACHMENTS + ' 张图', true);
      return;
    }
    if (herdrClaudeEls.uploadLabel) herdrClaudeEls.uploadLabel.textContent = '上传中…';
    try {
      const uploaded = [];
      for (let i = 0; i < batch.length; i++) {
        const info = await uploadScreenshotFile(batch[i], i + 1, uploadPaneId);
        uploaded.push({
          id: 'att_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7),
          name: info.name,
          path: info.path || info.abs_path,
          abs_path: info.abs_path || info.path,
          rel_path: info.rel_path || '',
          previewUrl: info.previewUrl,
          mime: info.mime,
        });
      }
      const stillCurrent = composerPaneId === uploadPaneId
        && String((claudeTarget && claudeTarget.id) || '') === uploadPaneId;
      if (stillCurrent) {
        attachmentItems.push(...uploaded);
        ensureScreenshotPrompt(!!opts.atCursor);
        renderAttachments();
        touchCurrentPaneDraft();
      } else {
        ensurePaneDraftsLoaded();
        const state = normalizeRuntimePaneDraft(paneDrafts.get(uploadPaneId) || initialState);
        savePaneDraftState(uploadPaneId, {
          ...state,
          text: ensureScreenshotPromptText(state.text),
          attachments: state.attachments.concat(uploaded),
        });
      }
      toast('已附加 ' + batch.length + ' 张截图');
    } catch (e) {
      toast(e.message || '截图上传失败', true);
    } finally {
      if (herdrClaudeEls.uploadLabel) herdrClaudeEls.uploadLabel.textContent = '📷 截图';
      if (herdrClaudeEls.uploadInput) herdrClaudeEls.uploadInput.value = '';
    }
  }

  async function handleInputPaste(e) {
    const files = clipboardImageFilesFromData(e.clipboardData || window.clipboardData);
    if (!files.length) return;
    e.preventDefault();
    await handleScreenshotUpload(files, { source: 'paste', atCursor: true });
  }

  async function pasteClipboardToInput() {
    try {
      try {
        const imageFiles = await clipboardImageFilesFromNavigator();
        if (imageFiles.length) {
          await handleScreenshotUpload(imageFiles, { source: 'clipboard-button', atCursor: true });
          return;
        }
      } catch (_) {}
      if (!navigator.clipboard || !navigator.clipboard.readText) {
        throw new Error('当前浏览器不支持直接读取剪贴板');
      }
      const text = await navigator.clipboard.readText();
      if (!text) {
        toast('剪贴板里没有可粘贴的文本', true);
        return;
      }
      const ta = herdrClaudeEls.input;
      if (!ta) return;
      const start = ta.selectionStart || 0;
      const end = ta.selectionEnd || 0;
      const v = ta.value || '';
      ta.value = v.slice(0, start) + text + v.slice(end);
      try { ta.setSelectionRange(start + text.length, start + text.length); } catch (_) {}
      touchCurrentPaneDraft();
      toast('已粘贴到输入框');
    } catch (err) {
      toast('粘贴失败：请允许读取剪贴板，或长按输入框使用系统粘贴', true);
    }
  }

  function resetPromptHistoryNavigation() {
    promptHistoryNav = null;
  }

  function rememberSentPrompt(paneId, prompt) {
    const key = String(paneId || '');
    if (!key || !String(prompt || '').trim()) return;
    const items = appendPromptHistory(promptHistoryByPane.get(key) || [], prompt, 20);
    promptHistoryByPane.set(key, items);
    if (promptHistoryNav && promptHistoryNav.paneId === key) resetPromptHistoryNavigation();
  }

  function isDesktopPromptHistoryEnabled() {
    const root = document.documentElement;
    if (!root || Number(window.innerWidth || 0) <= 740) return false;
    if (root.classList.contains('mobile')
      || root.classList.contains('phone-narrow')
      || root.classList.contains('phone-wide')
      || root.classList.contains('fold-open')) return false;
    try {
      if (typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches) return false;
    } catch (_) {}
    return true;
  }

  function handlePromptHistoryKeydown(event) {
    if (!event || !herdrClaudeEls.input || !claudeTarget) return false;
    const navigationKeys = ['ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown'];
    if (navigationKeys.includes(event.key)) {
      resetPromptHistoryNavigation();
      return false;
    }
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return false;
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || !isDesktopPromptHistoryEnabled()) {
      resetPromptHistoryNavigation();
      return false;
    }
    const input = herdrClaudeEls.input;
    const start = typeof input.selectionStart === 'number' ? input.selectionStart : 0;
    const end = typeof input.selectionEnd === 'number' ? input.selectionEnd : start;
    if (start !== end) {
      resetPromptHistoryNavigation();
      return false;
    }
    const paneId = String(claudeTarget.id || '');
    const items = promptHistoryByPane.get(paneId) || [];
    const active = promptHistoryNav && promptHistoryNav.paneId === paneId;
    if (active && start !== input.value.length) {
      resetPromptHistoryNavigation();
      return false;
    }
    if (!active && (event.key !== 'ArrowUp' || input.value !== '')) return false;
    const index = active ? promptHistoryNav.index : items.length;
    const next = stepPromptHistory(items, index, event.key === 'ArrowUp' ? 'up' : 'down', input.value);
    if (!next.handled) {
      resetPromptHistoryNavigation();
      return false;
    }
    event.preventDefault();
    input.value = next.value;
    promptHistoryNav = { paneId: paneId, index: next.index };
    try { input.setSelectionRange(input.value.length, input.value.length); } catch (_) {}
    touchCurrentPaneDraft();
    return true;
  }

  function isDefinitiveSendFailure(error) {
    const status = Number((error && error.status) || 0);
    return status >= 400 && status < 500 && status !== 408;
  }

  function clearRewindRemoteComposer(paneId) {
    const id = String(paneId || '');
    if (!id) return;
    cancelRewindRemoteSubmissionVerification(id);
    rewindRemoteComposerByPane.delete(id);
    persistRewindRemoteComposers();
    if (claudeTarget && String(claudeTarget.id || '') === id) syncRewindComposerUi();
  }

  function confirmRewindRemoteSubmissionFromTranscript(
    paneId,
    responseSession,
    messages,
    responseUserCursor,
  ) {
    const id = String(paneId || '');
    const record = rewindRemoteComposerRecord(id);
    if (!record || (!record.submissionPending && !record.submissionUncertain)) return false;
    if (record.preRolloutBranch) return false;
    if (
      record.branchSession
      && responseSession
      && transcriptSessionChanged(record.branchSession, responseSession)
    ) return false;
    if (!rewindRemoteSubmissionConfirmed(record, messages, responseUserCursor)) return false;
    return completeRewindRemoteSubmission(id, record, messages);
  }

  async function submitRewindRemoteComposer(paneId, record) {
    const id = String(paneId || '');
    if (
      !id
      || !record
      || rewindRemoteComposerRecord(id) !== record
      || record.submissionPending
      || record.submissionUncertain
      || record.recoveryRequired
    ) return;
    if (promptPayloadNeedsStaging(record.text)) {
      toast('回退提问超过 64 KiB，无法安全写回远端输入框；原内容保持不变', true);
      return;
    }
    if (
      !Number.isInteger(record.expectedRevision)
      || record.expectedRevision < 0
      || !record.expectedScreenToken
    ) {
      toast('远端输入框版本尚未核验，不能提交', true);
      return;
    }
    const inputText = String((herdrClaudeEls.input && herdrClaudeEls.input.value) || '');
    if (inputText !== String(record.text || '')) {
      toast('回退提问已在 Codex 远端输入框中，不能在网页直接改写', true);
      return;
    }
    const optimistic = addOptimisticUserMessage(
      id,
      record.text,
      record.text,
      0,
      true,
    );
    record.submissionPending = true;
    record.submitCursor = String(transcriptCursor || record.branchCursor || '');
    record.submitUserCursor = String(
      transcriptUserCursor || record.branchUserCursor || ''
    );
    record.submitUserCursorArmed = true;
    persistRewindRemoteComposers();
    recordPaneInteractionImmediately(id, Date.now());
    markActivityWorking(id);
    syncRewindComposerUi();
    try {
      await rtFetch('/keys', {
        method: 'POST',
        body: JSON.stringify({
          pane_id: id,
          keys: ['Enter'],
          interaction: true,
          expected_revision: record.expectedRevision,
          expected_screen_token: record.expectedScreenToken,
          submit_prompt: true,
          prompt_text: record.text,
        }),
      });
      if (optimistic) markOptimisticUserMessageAccepted(id, optimistic.id, '', true);
      rememberSentPrompt(id, record.text);
      clearComposerDraft(id, null, { revokeAttachments: false });
      flushPaneDrafts();
      if (record.preRolloutBranch) {
        record.submissionPending = true;
        record.submissionUncertain = false;
        record.recoveryRequired = false;
        record.verificationPaused = false;
        persistRewindRemoteComposers();
        scheduleRewindRemoteSubmissionVerification(id, record);
        syncRewindComposerUi();
        if (claudeTarget && String(claudeTarget.id || '') === id) {
          showBanner('回退提问已提交，正在核验新对话关系。', false);
        }
      } else {
        clearRewindRemoteComposer(id);
      }
      scheduleOptimisticTranscriptRefresh(id);
      setTimeout(() => loadSnapshot({ revalidate: true }).catch(() => {}), 500);
    } catch (error) {
      const definitive = isDefinitiveSendFailure(error);
      if (definitive) {
        if (optimistic) removeOptimisticUserMessage(id, optimistic.id, true);
        clearPaneActivityState(id);
        if (claudeTarget && String(claudeTarget.id || '') === id) updateActivityBar();
      } else if (optimistic) {
        markOptimisticUserMessageUncertain(id, optimistic.id, error.message);
        scheduleOptimisticTranscriptRefresh(id);
      }
      record.submissionPending = false;
      record.submissionUncertain = !definitive;
      record.recoveryRequired = true;
      if (definitive) {
        record.submitCursor = '';
        record.submitUserCursor = '';
        record.submitUserCursorArmed = false;
      } else {
        record.verificationPaused = false;
      }
      persistRewindRemoteComposers();
      if (record.preRolloutBranch && record.submissionUncertain) {
        scheduleRewindRemoteSubmissionVerification(id, record);
      }
      syncRewindComposerUi();
      showBanner(
        definitive
          ? '远端输入框版本已变化，正在重新核对；不会自动重发。'
          : '回退提问的提交状态未确认，请勿重复发送；系统会继续核验。',
        true
      );
      setTimeout(() => {
        reconcileRewindRemoteComposer(id, record.branchSession, transcriptCache, {
          force: true,
        }).catch(() => {});
      }, definitive ? 80 : 500);
    }
  }

  async function sendPrompt() {
    if (!claudeTarget) return;
    // Guard: click + Enter, or double Enter, must not inject twice into shell.
    const now = Date.now();
    const sentPaneId = String(claudeTarget.id || '');
    if (!sentPaneId) return;
    ensureRewindStateLoaded();
    if (
      choiceDismissPendingByPane.has(sentPaneId)
      || escOpenPendingByPane.has(sentPaneId)
      || hasPendingRewindForPane(sentPaneId)
      || (
        escNavOpen
        && escRemoteMenuOpen
        && String((claudeTarget && claudeTarget.id) || '') === sentPaneId
      )
    ) {
      blockWriteDuringRewind(sentPaneId);
      return;
    }
    const rewindRemoteComposer = rewindRemoteComposerRecord(sentPaneId);
    if (rewindRemoteComposer) {
      await submitRewindRemoteComposer(sentPaneId, rewindRemoteComposer);
      return;
    }
    const lastSentAt = Number(sendLastAtByPane.get(sentPaneId) || 0);
    if (sendInFlightByPane.has(sentPaneId) || (now - lastSentAt) < SEND_DEBOUNCE_MS) return;
    const sentDraft = capturePaneDraft(sentPaneId) || emptyPaneDraft();
    flushPaneDrafts();
    const sentComposerSignature = paneComposerContentSignature(sentDraft);
    const displayText = sentDraft.text;
    const attachmentsSnapshot = sentDraft.attachments.slice();
    if (!String(displayText).trim() && !attachmentsSnapshot.length) return;
    let payload = buildSendText(displayText, attachmentsSnapshot);
    // Backend also rstrips when submit=true; keep client side clean for shells.
    payload = String(payload || '').replace(/\s+$/g, '');
    if (!payload.trim()) return;
    const sentBackend = paneBackend(claudeTarget);
    sendInFlightByPane.set(sentPaneId, { preparing: true });
    sendLastAtByPane.set(sentPaneId, now);
    setDisabled(herdrClaudeEls.send, true);
    let preparedPayload;
    try {
      preparedPayload = await preparePromptPayload(
        payload,
        uploadLargePromptText,
        removeStagedPromptFile,
      );
      payload = preparedPayload.payload;
    } catch (error) {
      sendInFlightByPane.delete(sentPaneId);
      if (claudeTarget && String(claudeTarget.id || '') === sentPaneId) {
        setDisabled(herdrClaudeEls.send, false);
        syncRewindComposerUi();
      }
      toast(
        '超长内容保存失败：' + ((error && error.message) || 'Network Error') + '，原内容仍在输入框',
        true
      );
      return;
    }
    const transcriptResetCommand = isTranscriptResetCommand(
      sentBackend,
      displayText,
      attachmentsSnapshot.length,
    );
    const localControlCommand = isLocalControlCommand(
      sentBackend,
      displayText,
      attachmentsSnapshot.length,
    );
    const suppressOptimisticTurn = transcriptResetCommand || localControlCommand;
    recordPaneInteractionImmediately(sentPaneId, now);
    sendInFlightByPane.set(sentPaneId, {
      transcriptResetCommand: transcriptResetCommand,
    });
    const initiallyCurrent = String((claudeTarget && claudeTarget.id) || '') === sentPaneId;
    if (initiallyCurrent) resetPrevQuestionNavigation();
    const optimisticDisplayText = preparedPayload.staged
      ? ('超长消息已保存并发送（约 ' + Math.ceil(preparedPayload.originalBytes / 1024)
        + ' KiB）\n' + preparedPayload.path)
      : (String(displayText || '').trim()
        || ('已发送 ' + attachmentsSnapshot.length + ' 个附件'));
    const structuredTranscript = sentBackend !== 'terminal' && !isTerminalBackend(sentBackend);
    const optimisticMessage = suppressOptimisticTurn
      ? null
      : addOptimisticUserMessage(
        sentPaneId,
        optimisticDisplayText,
        payload,
        attachmentsSnapshot.length,
        structuredTranscript,
      );
    const composerDetached = clearComposerDraft(sentPaneId, sentComposerSignature, {
      revokeAttachments: false,
    });
    flushPaneDrafts();
    if (initiallyCurrent) {
      if (!structuredTranscript) clearPaneActivityState(sentPaneId);
      transcriptStickBottom = true;
    }
    try {
      const sendAck = await rtFetch('/send', {
        method: 'POST',
        body: JSON.stringify({ pane_id: sentPaneId, text: payload, submit: true }),
      });
      nativeDraftByPane.delete(sentPaneId);
      if (sendAck.preserved_native_draft) {
        const saved = savedNativeDraftsByPane.get(sentPaneId) || [];
        savedNativeDraftsByPane.set(sentPaneId, [sendAck.preserved_native_draft, ...saved].slice(0, 10));
        renderSavedNativeDrafts(sentPaneId);
        toast('终端原草稿已保留，可恢复到网页编辑');
      }
      // ``agent_prompted`` is transport/lifecycle evidence, not a durable
      // Agent user-turn receipt. Runtime SSE/inventory owns the working light;
      // transcript reconciliation below owns final send confirmation.
      if (optimisticMessage) {
        // Record only the Herdr receipt. The optimistic row remains pending
        // until transcript reconciliation observes the matching real turn.
        markOptimisticUserMessageAccepted(
          sentPaneId,
          optimisticMessage.id,
          String((sendAck && sendAck.submission_mode) || ''),
          structuredTranscript,
          sendAck && sendAck.server_sent_at,
        );
      }
      // The optimistic user receipt can arrive before the final assistant
      // record. Keep one bounded post-submit settle loop even when a named
      // Session's SSE edge is delayed or missed; an observed lifecycle edge
      // still owns the same scheduler and coalesces it.
      if (
        structuredTranscript
        && String((sendAck && sendAck.submission_mode) || '') !== 'control'
      ) {
        scheduleCompletionTranscriptSettle(sentPaneId);
      }
      if (!transcriptResetCommand) {
        rememberSentPrompt(
          sentPaneId,
          preparedPayload.staged ? optimisticDisplayText : displayText
        );
      }
      if (composerDetached) attachmentsSnapshot.forEach(revokeAttachmentPreview);
      const stillCurrent = String((claudeTarget && claudeTarget.id) || '') === sentPaneId;
      if (stillCurrent) {
        transcriptStickBottom = true;
        resetPrevQuestionNavigation();
        if (preparedPayload.staged) toast('超长内容已保存为文本文件并发送');
      }
      if (transcriptResetCommand) {
        beginTranscriptReset(sentPaneId);
      } else if (localControlCommand) {
        toast('正在打开 CLI 选择…');
        scheduleCliChoiceProbeSeries(sentPaneId, [120, 400, 900, 1800, 3200], {
          preferRecent: true,
        });
      } else if (optimisticMessage) {
        if (structuredTranscript) {
          if (String((sendAck && sendAck.submission_mode) || '') !== 'steer') {
            scheduleOptimisticTranscriptRefresh(sentPaneId);
          }
        } else {
          removeOptimisticUserMessage(sentPaneId, optimisticMessage.id, false);
        }
      }
      if (!structuredTranscript) scheduleTerminalTranscriptRefresh(sentPaneId);
      setTimeout(() => loadSnapshot({ revalidate: true }).catch(() => {}), 800);
    } catch (e) {
      const definitiveFailure = isDefinitiveSendFailure(e);
      if (definitiveFailure) {
        if (optimisticMessage) {
          removeOptimisticUserMessage(sentPaneId, optimisticMessage.id, structuredTranscript);
        }
        if (composerDetached) {
          restoreComposerDraftAfterFailedSend(sentPaneId, sentDraft);
          flushPaneDrafts();
        }
        await discardStagedPromptPayload(preparedPayload, removeStagedPromptFile);
      } else {
        if (optimisticMessage) {
          markOptimisticUserMessageUncertain(sentPaneId, optimisticMessage.id, e.message);
          if (structuredTranscript) scheduleOptimisticTranscriptRefresh(sentPaneId);
        }
        if (composerDetached) attachmentsSnapshot.forEach(revokeAttachmentPreview);
      }
      clearPaneActivityState(sentPaneId);
      if (String((claudeTarget && claudeTarget.id) || '') === sentPaneId) {
        updateActivityBar();
      }
      if (definitiveFailure) await refreshNativeComposer(sentPaneId).catch(() => {});
      const detail = e.message || 'Network Error';
      if (definitiveFailure && /输入框|草稿/.test(detail) && !nativeDraftByPane.has(sentPaneId)) showBanner('终端可能有多行草稿或未识别的菜单。请点击“原始终端”处理后继续；本次内容未发送。', true);
      toast(
        definitiveFailure
          ? (detail + (composerDetached ? '，原内容已恢复' : ''))
          : (detail + '，发送结果未知；内容已保留在对话中，请先核对会话再重发'),
        true
      );
    } finally {
      sendInFlightByPane.delete(sentPaneId);
      if (claudeTarget && String(claudeTarget.id || '') === sentPaneId) {
        setDisabled(herdrClaudeEls.send, false);
        syncRewindComposerUi();
      }
    }
  }

  function resetInterruptConfirm() {
    interruptArmedUntil = 0;
    if (interruptArmedTimer) {
      clearTimeout(interruptArmedTimer);
      interruptArmedTimer = 0;
    }
    if (herdrClaudeEls.interrupt) {
      // Icon button: never wipe SVG via textContent
      herdrClaudeEls.interrupt.classList.remove('confirm');
      herdrClaudeEls.interrupt.setAttribute('aria-label', '停止输出');
      herdrClaudeEls.interrupt.title = '停止输出：空闲时不可用，工作中可点（需确认）';
    }
  }

  function armInterruptConfirm() {
    const backend = currentBackend();
    const policy = controlPolicy(backend);
    interruptArmedUntil = Date.now() + 2500;
    if (interruptArmedTimer) clearTimeout(interruptArmedTimer);
    if (herdrClaudeEls.interrupt) {
      herdrClaudeEls.interrupt.classList.add('confirm');
      herdrClaudeEls.interrupt.setAttribute('aria-label', '再点一次确认停止');
      herdrClaudeEls.interrupt.title = '再点一次确认停止 · ' + (policy.stopLabel || '停止输出');
    }
    showBanner('2.5 秒内再点一次：' + (policy.stopLabel || '停止输出'), false);
    interruptArmedTimer = setTimeout(resetInterruptConfirm, 2500);
  }

  async function runInterrupt() {
    if (!claudeTarget) return;
    const interruptedPane = claudeTarget;
    const interruptedPaneId = String(interruptedPane.id || '');
    recordPaneInteractionImmediately(interruptedPaneId, Date.now());
    const backend = paneBackend(interruptedPane);
    const policy = controlPolicy(backend);
    try {
      if (policy.stopKeys && policy.stopKeys.length) {
        await rtFetch('/keys', {
          method: 'POST',
          body: JSON.stringify({ pane_id: interruptedPaneId, keys: policy.stopKeys }),
        });
      } else {
        await rtFetch('/interrupt', {
          method: 'POST',
          body: JSON.stringify({ pane_id: interruptedPaneId }),
        });
      }
      toast('已发送停止');
      // Do NOT markActivityWorking() here — that would pin "正在工作中" after Ctrl-C.
      // Clear optimistic busy immediately; transcript revalidate will show system_event + idle.
      const activity = activityStateForPane(interruptedPaneId, true);
      activity.optimisticUntil = 0;
      activity.lastBusy = true; // so next idle confirmation clears the bar
      const stillCurrent = () => claudeTarget
        && String(claudeTarget.id || '') === interruptedPaneId;
      if (stillCurrent()) {
        showBanner('已请求' + (policy.stopLabel || '停止输出'), false);
        if (herdrClaudeEls.stateLabel) {
          herdrClaudeEls.stateLabel.textContent = activityBrandLabel(backend) + ' 正在停止…';
        }
      }
      setTimeout(() => {
        if (stillCurrent()) loadTranscriptQuiet({ revalidate: true }).catch(() => {});
      }, 350);
      setTimeout(() => {
        if (stillCurrent()) loadTranscriptQuiet({ revalidate: true }).catch(() => {});
      }, 1200);
      setTimeout(() => loadSnapshot().catch(() => {}), 500);
      setTimeout(() => {
        if (!stillCurrent()) return;
        // Failsafe: if transcript still stuck "working" after interrupt, hide bar when
        // we already saw a stop request (user can resend). Prefer real idle from API.
        if (!isBusyPaneStatus(paneState(interruptedPane))) {
          clearPaneActivityState(interruptedPaneId);
          hideActivityBar();
        }
        else updateActivityBar();
      }, 2500);
    } catch (e) {
      toast(e.message || 'Network Error', true);
    }
  }

  function confirmOrRunInterrupt() {
    if (!claudeTarget || (herdrClaudeEls.interrupt && herdrClaudeEls.interrupt.disabled)) return;
    if (Date.now() > interruptArmedUntil) {
      armInterruptConfirm();
      return;
    }
    resetInterruptConfirm();
    runInterrupt();
  }

  function resetEscConfirm() {
    escArmedUntil = 0;
    if (escArmedTimer) {
      clearTimeout(escArmedTimer);
      escArmedTimer = 0;
    }
    if (herdrClaudeEls.rewindConfirm) {
      herdrClaudeEls.rewindConfirm.classList.remove('confirm');
      herdrClaudeEls.rewindConfirm.textContent = '确定';
      herdrClaudeEls.rewindConfirm.setAttribute('aria-label', '选择当前回退位置');
      herdrClaudeEls.rewindConfirm.title = '选择当前回退位置';
    }
    if (herdrClaudeEls.escPreview) herdrClaudeEls.escPreview.classList.remove('armed');
  }

  function armEscConfirm() {
    escArmedUntil = Date.now() + 4000;
    if (escArmedTimer) clearTimeout(escArmedTimer);
    if (herdrClaudeEls.rewindConfirm) {
      herdrClaudeEls.rewindConfirm.classList.add('confirm');
      herdrClaudeEls.rewindConfirm.textContent = '再次确定';
      herdrClaudeEls.rewindConfirm.setAttribute('aria-label', '再次确定并执行回退');
      herdrClaudeEls.rewindConfirm.title = '再次点击后执行回退并丢弃后续对话';
    }
    if (herdrClaudeEls.escPreview) herdrClaudeEls.escPreview.classList.add('armed');
    setEscPreview(
      '已选择当前位置。4 秒内再次点击“再次确定”才会创建回退分支，并把该提问放回输入框。',
      '等待再次确定'
    );
    escArmedTimer = setTimeout(resetEscConfirm, 4000);
  }

  function setEscPreview(text, meta) {
    if (herdrClaudeEls.escPreviewText) {
      herdrClaudeEls.escPreviewText.textContent = text || '等待回退位置…';
    }
    if (herdrClaudeEls.escPreviewMeta) {
      herdrClaudeEls.escPreviewMeta.textContent = meta || '';
    }
  }

  function currentRewindChoiceView() {
    return rewindQuestionListView(rewindChoiceCandidates, rewindSelectedIndex);
  }

  function renderEscChoiceOptions(choiceView) {
    const host = herdrClaudeEls.rewindOptions;
    if (!host) return;
    host.setAttribute('aria-label', escSurfaceMode === 'rewind' ? '可回退提问' : '终端选项');
    const options = (choiceView && choiceView.options) || [];
    const signature = JSON.stringify({
      mode: escSurfaceMode,
      options: options.map(option => [
        option.index,
        option.label,
        !!option.selected,
        option.position || '',
        option.relativeLabel || '',
        option.number == null ? '' : option.number,
        option.detail || '',
      ]),
    });
    if (signature === rewindChoiceRenderSignature) return;
    rewindChoiceRenderSignature = signature;
    host.innerHTML = '';
    if (!options.length) {
      const empty = document.createElement('div');
      empty.className = 'cl-rewind-empty';
      empty.textContent = escSurfaceMode === 'rewind'
        ? '正在读取可回退位置…'
        : '终端正在等待选择';
      host.appendChild(empty);
      return;
    }
    options.forEach((option) => {
      const row = document.createElement('div');
      row.className = 'cl-rewind-option' + (option.selected ? ' selected' : '');
      row.id = 'cl-rewind-option-' + option.index;
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', option.selected ? 'true' : 'false');
      row.dataset.rewindIndex = String(option.index);
      row.tabIndex = option.selected ? 0 : -1;
      const marker = document.createElement('span');
      marker.className = escSurfaceMode === 'rewind'
        ? 'cl-rewind-option-kicker'
        : 'cl-rewind-option-marker';
      marker.textContent = escSurfaceMode === 'rewind'
        ? ('↶ ' + (option.relativeLabel || '回退点'))
        : (option.selected ? '›' : '');
      const label = document.createElement('span');
      label.className = 'cl-rewind-option-label';
      label.textContent = option.label;
      row.appendChild(marker);
      if (escSurfaceMode !== 'rewind' && option.number != null) {
        const number = document.createElement('span');
        number.className = 'cl-rewind-option-number';
        number.textContent = option.number + '.';
        row.appendChild(number);
      }
      if (escSurfaceMode !== 'rewind' && option.detail) {
        const body = document.createElement('span');
        body.className = 'cl-rewind-option-body';
        const detail = document.createElement('span');
        detail.className = 'cl-rewind-option-detail';
        detail.textContent = option.detail;
        body.appendChild(label);
        body.appendChild(detail);
        row.appendChild(body);
      } else {
        row.appendChild(label);
      }
      if (escSurfaceMode !== 'rewind') {
        row.setAttribute('aria-label', (option.number != null ? option.number + '. ' : '')
          + option.label + (option.detail ? '，' + option.detail : '')
          + (option.selected ? '，已高亮，再点一次确认' : ''));
      }
      if (escSurfaceMode === 'rewind') {
        const position = document.createElement('span');
        position.className = 'cl-rewind-option-position';
        position.textContent = option.position || '';
        row.appendChild(position);
        row.setAttribute(
          'aria-label',
          (option.relativeLabel || '回退点') + '，' + (option.label || '')
        );
      }
      host.appendChild(row);
    });
    const selected = options.find(option => option.selected);
    if (selected) {
      host.setAttribute('aria-activedescendant', 'cl-rewind-option-' + selected.index);
      const row = document.getElementById('cl-rewind-option-' + selected.index);
      if (row) {
        const rowTop = row.offsetTop;
        const rowBottom = rowTop + row.offsetHeight;
        if (rowTop < host.scrollTop) host.scrollTop = Math.max(0, rowTop - 6);
        else if (rowBottom > host.scrollTop + host.clientHeight) {
          host.scrollTop = Math.max(0, rowBottom - host.clientHeight + 6);
        }
      }
    } else host.removeAttribute('aria-activedescendant');
  }

  function beginEscPaneSwitchGuard(fromPaneId, toPaneId) {
    const fromId = String(fromPaneId || '');
    const toId = String(toPaneId || '');
    if (!fromId || !toId || !escNavOpen) return null;
    if (escPaneSwitchGuard && escPaneSwitchGuard.toPaneId) {
      escOpenPendingByPane.delete(String(escPaneSwitchGuard.toPaneId));
    }
    const generation = ++escSurfaceOperationGeneration;
    escSurfaceOwnerPaneId = toId;
    escPaneSwitchGuard = {
      fromPaneId: fromId,
      toPaneId: toId,
      generation: generation,
    };
    escOpenPendingByPane.add(toId);
    escRemoteMenuOpen = false;
    setCliKeysBusy(true);
    setEscPreview('正在确认上一窗口的终端选择已关闭。完成后会重新检测当前窗口。', '切换核对中');
    syncRewindComposerUi();
    return escPaneSwitchGuard;
  }

  function showEscNav(mode, deferPreview) {
    setQueueOpen(false);
    const ownerPaneId = String((claudeTarget && claudeTarget.id) || '');
    escSurfaceOwnerPaneId = ownerPaneId;
    escSurfaceOperationGeneration += 1;
    if (escPaneSwitchGuard && escPaneSwitchGuard.toPaneId === ownerPaneId) {
      escOpenPendingByPane.delete(ownerPaneId);
      escPaneSwitchGuard = null;
    }
    escNavOpen = true;
    escSurfaceMode = mode === 'choice' ? 'choice' : 'rewind';
    escRewindFailed = false;
    escPreviewRevision = null;
    escPreviewScreenToken = '';
    clearRewindPreparation(true);
    rewindAtomicWriteInFlight = false;
    rewindChoiceRenderSignature = '';
    if (herdrClaudeEls.escNav) {
      herdrClaudeEls.escNav.classList.add('show');
      herdrClaudeEls.escNav.classList.toggle('rewind-active', escSurfaceMode === 'rewind');
    }
    if (herdrClaudeEls.escPreview) {
      herdrClaudeEls.escPreview.classList.add('show');
      herdrClaudeEls.escPreview.classList.toggle('choice-mode', escSurfaceMode === 'choice');
    }
    if (herdrClaudeEls.escBtn) {
      herdrClaudeEls.escBtn.classList.add('on');
      herdrClaudeEls.escBtn.setAttribute('aria-expanded', 'true');
      herdrClaudeEls.escBtn.setAttribute('aria-label', escSurfaceMode === 'rewind' ? '取消并关闭回退选择' : '取消并关闭终端选择');
    }
    if (herdrClaudeEls.escPreviewTitle) {
      herdrClaudeEls.escPreviewTitle.textContent = escSurfaceMode === 'rewind'
        ? '选择回退点'
        : (currentBackend() || 'Agent').toUpperCase() + ' 正在等待选择';
    }
    const cliClose = document.getElementById('cl-cli-close');
    if (cliClose) cliClose.setAttribute('aria-label', escSurfaceMode === 'rewind' ? '取消并关闭回退选择' : '取消并关闭终端选择');
    if (herdrClaudeEls.cliNavLabel) {
      herdrClaudeEls.cliNavLabel.textContent = escSurfaceMode === 'rewind' ? '回退选择' : '终端选择';
    }
    if (herdrClaudeEls.rewindControls) herdrClaudeEls.rewindControls.hidden = escSurfaceMode !== 'rewind';
    if (herdrClaudeEls.cliKeyGrid) herdrClaudeEls.cliKeyGrid.hidden = escSurfaceMode === 'rewind';
    const answerRow = document.getElementById('cl-cli-answer-row');
    if (answerRow) answerRow.hidden = escSurfaceMode === 'rewind';
    if (herdrClaudeEls.cliShortcuts) herdrClaudeEls.cliShortcuts.hidden = true;
    renderEscChoiceOptions(
      escSurfaceMode === 'rewind' ? currentRewindChoiceView() : null
    );
    if (escSurfaceMode === 'rewind' && herdrClaudeEls.rewindOptions) {
      requestAnimationFrame(() => {
        if (!escNavOpen || escSurfaceMode !== 'rewind') return;
        try { herdrClaudeEls.rewindOptions.focus({ preventScroll: true }); } catch (_) {}
      });
    }
    resetEscConfirm();
    if (escSurfaceMode === 'choice') setEscPreview('正在读取终端选项…', '读取中');
    setCliKeysBusy(true);
    syncRewindComposerUi();
    if (!deferPreview) startEscPreview();
  }

  function hideEscNav(expectedOwnerPaneId, expectedGeneration) {
    if (
      expectedOwnerPaneId != null
      && !escSurfaceDismissOwnsCurrent(
        expectedOwnerPaneId,
        expectedGeneration,
        String((claudeTarget && claudeTarget.id) || ''),
        escSurfaceOwnerPaneId,
        escSurfaceOperationGeneration,
      )
    ) return false;
    abortRewindHistoryLoad();
    abortRewindTranscriptFetch();
    escOperationSeq += 1;
    escSurfaceOperationGeneration += 1;
    escSurfaceOwnerPaneId = '';
    if (escPaneSwitchGuard) {
      escOpenPendingByPane.delete(String(escPaneSwitchGuard.toPaneId || ''));
      escPaneSwitchGuard = null;
    }
    escNavOpen = false;
    escPreviewRequestSeq += 1;
    escPreviewRevision = null;
    escPreviewScreenToken = '';
    escKeyBusy = false;
    escSurfaceMode = '';
    escRemoteMenuOpen = false;
    escRewindFailed = false;
    rewindChoiceCandidates = [];
    rewindSelectedIndex = -1;
    rewindSelectionResolved = false;
    clearRewindPreparation(true);
    rewindAtomicWriteInFlight = false;
    rewindChoiceRenderSignature = '';
    escChoicePreferRecentUntil = 0;
    resetEscConfirm();
    if (herdrClaudeEls.escNav) herdrClaudeEls.escNav.classList.remove('show');
    if (herdrClaudeEls.escNav) herdrClaudeEls.escNav.classList.remove('choice-active');
    if (herdrClaudeEls.escNav) herdrClaudeEls.escNav.classList.remove('rewind-active');
    if (herdrClaudeEls.rewindOptions) {
      herdrClaudeEls.rewindOptions.replaceChildren();
      herdrClaudeEls.rewindOptions.removeAttribute('aria-activedescendant');
    }
    if (herdrClaudeEls.escPreviewTitle) herdrClaudeEls.escPreviewTitle.textContent = '';
    if (herdrClaudeEls.escPreviewText) herdrClaudeEls.escPreviewText.textContent = '';
    if (herdrClaudeEls.escPreviewMeta) herdrClaudeEls.escPreviewMeta.textContent = '';
    if (herdrClaudeEls.escBtn) {
      herdrClaudeEls.escBtn.classList.remove('on');
      herdrClaudeEls.escBtn.setAttribute('aria-expanded', 'false');
      herdrClaudeEls.escBtn.setAttribute('aria-label', '打开回退选择');
    }
    stopEscPreview();
    if (herdrClaudeEls.escPreview) herdrClaudeEls.escPreview.classList.remove('show', 'choice-mode');
    escComposerBlockOnly = false;
    if (herdrClaudeEls.cliIgnore) herdrClaudeEls.cliIgnore.hidden = true;
    // The waiting banner belongs to the surface; never leave it behind a
    // closed surface where it contradicts a ready composer.
    if (herdrClaudeEls.banner && herdrClaudeEls.banner.dataset.choiceBanner === '1') showBanner('');
    syncRewindComposerUi();
    return true;
  }

  function syncComposerBlockIgnore(choice) {
    escComposerBlockOnly = !!(choice && choice.composerBlocked);
    if (herdrClaudeEls.cliIgnore) herdrClaudeEls.cliIgnore.hidden = !escComposerBlockOnly;
  }

  function ignoreComposerBlock() {
    const paneId = String((claudeTarget && claudeTarget.id) || '');
    if (!paneId || !escNavOpen || escSurfaceMode !== 'choice' || !escComposerBlockOnly) return;
    composerBlockDismissedByPane.set(paneId, true);
    hideEscNav();
    setPaneCliChoiceActive(paneId, false);
    if (herdrClaudeEls.input) herdrClaudeEls.input.focus();
  }

  async function cancelRemoteChoiceForPane(
    paneId,
    backend,
    expectedRevision,
    warn,
    allowSend,
    surfaceMode,
  ) {
    const id = String(paneId || '');
    if (!id) return true;
    const maySend = allowSend !== false;
    const mode = String(surfaceMode || 'choice');
    const cancelKey = cliChoiceCancelKey(mode, backend);
    const sendCancel = (revision, screenToken) => rtFetch('/keys', {
      method: 'POST',
      body: JSON.stringify({
        pane_id: id,
        keys: [cancelKey],
        interaction: true,
        expected_revision: revision,
        expected_screen_token: screenToken,
      }),
    });
    const choiceIsActive = (text) => (
      mode === 'rewind' && String(backend || '').toLowerCase() === 'codex'
        ? codexBacktrackScreenState(text).state === 'selecting'
        : cliChoiceState(text, backend).active
    );
    try {
      const pendingRecord = choiceDismissPendingByPane.get(id) || null;
      let cancelAttempted = !!(
        pendingRecord
        && Number(pendingRecord.cancelAttemptedAt || 0) > 0
      );
      let inactiveObservations = 0;
      let inactiveRevision = null;
      const activeMarker = mode === 'rewind' ? rewindMenuActiveRecord(id) : null;
      const paintGuardRemaining = activeMarker
        ? Math.max(
          0,
          Number(activeMarker.startedAt || 0) + REWIND_MENU_PAINT_GUARD_MS - Date.now(),
        )
        : 0;
      if (paintGuardRemaining > 0) {
        await new Promise(resolve => setTimeout(resolve, paintGuardRemaining));
      }
      for (let attempt = 0; attempt < 6; attempt += 1) {
        const pane = await rtFetchWithTimeout(
          '/panes/' + encodeURIComponent(id) + '?source=visible&lines=80'
          , null, 5000
        );
        const text = (pane && pane.content && pane.content.text) || (pane && pane.text) || '';
        const revision = Number(
          (pane && pane.content && pane.content.revision) != null
            ? pane.content.revision
            : (pane && pane.revision)
        );
        const screenToken = runtimePaneScreenToken(pane);
        if (!choiceIsActive(text)) {
          if (
            !Number.isInteger(revision)
            || revision < 0
            || (inactiveRevision != null && revision < inactiveRevision)
          ) {
            inactiveObservations = 0;
            inactiveRevision = null;
            await new Promise(resolve => setTimeout(resolve, 160));
            continue;
          }
          inactiveRevision = revision;
          inactiveObservations += 1;
          if (inactiveObservations >= 2) {
            if (mode === 'choice') setPaneCliChoiceActive(id, false);
            await refreshNativeComposer(id);
            return true;
          }
          await new Promise(resolve => setTimeout(resolve, 160));
          continue;
        }
        inactiveObservations = 0;
        inactiveRevision = null;
        if (
          maySend
          && !cancelAttempted
          && Number.isInteger(revision)
          && revision >= 0
          && !!screenToken
        ) {
          cancelAttempted = true;
          if (pendingRecord) {
            pendingRecord.cancelAttemptedAt = Date.now();
            pendingRecord.lastAttemptAt = Date.now();
            persistRewindState();
          }
          try {
            await sendCancel(revision, screenToken);
          } catch (error) {
            if (cliChoiceCancelRetryDecision(error) === 'refresh-retry') {
              cancelAttempted = false;
              if (pendingRecord) {
                pendingRecord.cancelAttemptedAt = 0;
                pendingRecord.cancelAcknowledgedAt = 0;
                pendingRecord.lastAttemptAt = 0;
                persistRewindState();
              }
              continue;
            }
            throw error;
          }
          if (pendingRecord) {
            pendingRecord.cancelAcknowledgedAt = Date.now();
            persistRewindState();
          }
          if (claudeTarget && String(claudeTarget.id || '') === id) {
            setEscPreview(
              '取消指令已送达，正在等待终端退出回退选择。',
              '正在关闭',
            );
          }
        }
        // Never replay q/Escape automatically after an accepted or uncertain
        // write. A second key can land in the normal composer after the TUI
        // closes. Keep the UI fail-closed and use fresh reads only.
        await new Promise(resolve => setTimeout(
          resolve,
          Math.min(520, 120 + attempt * 80),
        ));
      }
    } catch (_) {
      // Keep the write lock below. A network error is not proof that Escape
      // failed or that the remote choice surface is gone.
    }
    if (
      warn
      && claudeTarget
      && String(claudeTarget.id || '') === id
    ) {
      showBanner('远端选择界面的关闭状态未确认，输入已锁定并会继续核对。', true);
    }
    return false;
  }

  function beginChoiceDismissPending(paneId, backend, inFlight, surfaceMode) {
    const id = String(paneId || '');
    if (!id) return null;
    ensureRewindStateLoaded();
    const livePane = (
      claudeTarget && String(claudeTarget.id || '') === id
        ? claudeTarget
        : herdrPanes.find(pane => String(pane.id || '') === id)
    ) || null;
    const record = {
      paneId: id,
      backend: String(backend || (livePane && paneBackend(livePane)) || ''),
      mode: String(surfaceMode || 'choice'),
      runtimeSession: String(paneSession(livePane) || ''),
      paneFingerprint: rewindPaneFingerprint(livePane),
      paneGeneration: rewindPaneGeneration(livePane),
      startedAt: Date.now(),
      missingSnapshotCount: 0,
      retryCount: 0,
      lastAttemptAt: Date.now(),
      cancelAttemptedAt: 0,
      cancelAcknowledgedAt: 0,
      inFlight: !!inFlight,
      surfaceGeneration: escSurfaceOwnerPaneId === id
        ? escSurfaceOperationGeneration
        : null,
    };
    choiceDismissPendingByPane.set(id, record);
    persistRewindState();
    if (claudeTarget && String(claudeTarget.id || '') === id) syncRewindComposerUi();
    return record;
  }

  async function failClosedCliChoice(paneId, backend, message, surfaceMode) {
    const id = String(paneId || '');
    const mode = String(surfaceMode || 'choice');
    const record = beginChoiceDismissPending(id, backend, true, mode);
    if (!record) return false;
    const isCurrentPane = !!(
      claudeTarget
      && String(claudeTarget.id || '') === id
    );
    if (isCurrentPane) {
      stopEscPreview();
      setCliKeysBusy(true);
      setEscPreview('正在核对并关闭远端选择界面，请稍候。', '正在取消');
      syncRewindComposerUi();
    }
    // A lost HTTP response can arrive before the TUI has painted the keys.
    // Wait, then require two inactive observations before releasing writes.
    await new Promise(resolve => setTimeout(resolve, 260));
    const confirmed = await cancelRemoteChoiceForPane(
      id,
      backend,
      null,
      false,
      true,
      mode,
    );
    if (choiceDismissPendingByPane.get(id) !== record) return confirmed;
    record.inFlight = false;
    record.retryCount = 1;
    record.lastAttemptAt = Date.now();
    if (confirmed) {
      choiceDismissPendingByPane.delete(id);
      if (mode === 'rewind') clearRewindMenuActive(id);
    }
    persistRewindState();
    if (claudeTarget && String(claudeTarget.id || '') === id) {
      if (
        confirmed
        && escNavOpen
        && escSurfaceDismissOwnsCurrent(
          id,
          record.surfaceGeneration,
          String((claudeTarget && claudeTarget.id) || ''),
          escSurfaceOwnerPaneId,
          escSurfaceOperationGeneration,
        )
      ) {
        hideEscNav(id, record.surfaceGeneration);
      }
      syncRewindComposerUi();
    }
    if (confirmed) finishEscPaneSwitchGuard(id);
    if (confirmed && isCurrentPane) {
      showBanner(message || '终端选择状态已重新核对，请重新打开后继续。', false);
      return true;
    }
    if (confirmed) return true;
    if (isCurrentPane) {
      setCliKeysBusy(true);
      setEscPreview(
        '远端选择界面仍未确认关闭。再次点击取消会立即重新核对，不会重复发送按键。',
        '取消未确认',
      );
      showBanner('终端选择状态未确认，输入与队列保持锁定；系统仅有限重试关闭，随后只读核对。', true);
    }
    scheduleChoiceDismissRetry(id);
    return false;
  }

  async function dismissEscNav() {
    if (!escNavOpen) return true;
    if (rewindAtomicWriteInFlight) {
      setCliKeysBusy(true);
      setEscPreview(
        '正在一次性打开、选择并确认回退位置，完成前不能并发取消。',
        '正在执行',
      );
      return false;
    }
    if (
      escPaneSwitchGuard
      && escSurfaceOwnerPaneId === String(escPaneSwitchGuard.toPaneId || '')
    ) {
      setCliKeysBusy(true);
      setEscPreview('正在确认上一窗口的终端选择已关闭。完成后会重新检测当前窗口。', '切换核对中');
      return false;
    }
    const paneId = String(
      escSurfaceOwnerPaneId
      || (claudeTarget && claudeTarget.id)
      || ''
    );
    const surfaceGeneration = escSurfaceOperationGeneration;
    const backend = currentBackend();
    const surfaceMode = escSurfaceMode || 'choice';
    const shouldCancelRemote = !!paneId && (
      escRemoteMenuOpen
      || rewindMenuActiveByPane.has(paneId)
    );
    const expectedRevision = escPreviewRevision;
    let pending = choiceDismissPendingByPane.get(paneId) || null;
    if (pending && pending.inFlight) {
      stopEscPreview();
      setCliKeysBusy(true);
      setEscPreview('正在核对并关闭远端选择界面，请稍候。', '正在取消');
      return false;
    }
    if (shouldCancelRemote) {
      if (!pending) {
        pending = beginChoiceDismissPending(paneId, backend, true, surfaceMode);
      } else {
        pending.inFlight = true;
        pending.lastAttemptAt = Date.now();
        persistRewindState();
      }
    }
    if (!shouldCancelRemote) {
      hideEscNav(paneId, surfaceGeneration);
      return true;
    }
    stopEscPreview();
    setCliKeysBusy(true);
    setEscPreview('正在核对并关闭远端选择界面，请稍候。', '正在取消');
    syncRewindComposerUi();
    const cancelled = await cancelRemoteChoiceForPane(
      paneId,
      backend,
      expectedRevision,
      true,
      true,
      surfaceMode,
    );
    const confirmed = cancelled && !escOpenPendingByPane.has(paneId);
    pending = choiceDismissPendingByPane.get(paneId);
    if (confirmed) {
      choiceDismissPendingByPane.delete(paneId);
      if (surfaceMode === 'rewind') clearRewindMenuActive(paneId);
      persistRewindState();
      if (escSurfaceDismissOwnsCurrent(
        paneId,
        surfaceGeneration,
        String((claudeTarget && claudeTarget.id) || ''),
        escSurfaceOwnerPaneId,
        escSurfaceOperationGeneration,
      )) {
        hideEscNav(paneId, surfaceGeneration);
      }
      finishEscPaneSwitchGuard(paneId);
    } else if (pending) {
      pending.inFlight = false;
      pending.retryCount = Number(pending.retryCount || 0) + 1;
      pending.lastAttemptAt = Date.now();
      persistRewindState();
    }
    if (claudeTarget && String(claudeTarget.id || '') === paneId) {
      syncRewindComposerUi();
      if (confirmed && herdrClaudeEls.input) {
        try { herdrClaudeEls.input.focus({ preventScroll: true }); } catch (_) {}
      }
      if (!confirmed) {
        setCliKeysBusy(true);
        setEscPreview(
          '远端选择界面仍未确认关闭。再次点击取消会立即重新核对，不会重复发送按键。',
          '取消未确认',
        );
      }
    }
    if (!confirmed) scheduleChoiceDismissRetry(paneId);
    return confirmed;
  }

  function choiceDismissRetryDelay(record) {
    const delays = [1000, 2000, 4000, 8000, 15000, 30000];
    return delays[Math.min(
      delays.length - 1,
      Math.max(0, Number(record.retryCount || 0) - 1)
    )];
  }

  function scheduleChoiceDismissRetry(paneId) {
    const id = String(paneId || '');
    if (!id || choiceDismissRetryTimerByPane.has(id)) return;
    const record = choiceDismissPendingByPane.get(id);
    if (!record) return;
    const delay = choiceDismissRetryDelay(record);
    const timer = setTimeout(() => {
      choiceDismissRetryTimerByPane.delete(id);
      reconcileChoiceDismissPendingForPane(id).catch(() => {});
    }, delay);
    choiceDismissRetryTimerByPane.set(id, timer);
  }

  async function reconcileChoiceDismissPendingForPane(paneId) {
    const id = String(paneId || '');
    ensureRewindStateLoaded();
    const record = choiceDismissPendingByPane.get(id);
    if (!id || !record || record.inFlight) return false;
    const retryDelay = choiceDismissRetryDelay(record);
    if (
      record.lastAttemptAt
      && Date.now() - Number(record.lastAttemptAt) < retryDelay
    ) {
      if (claudeTarget && String(claudeTarget.id || '') === id) {
        scheduleChoiceDismissRetry(id);
      }
      return false;
    }
    const livePane = herdrPanes.find(pane => String(pane.id || '') === id) || null;
    if (livePane && rewindPaneGenerationConflict(
      record.paneGeneration,
      rewindPaneGeneration(livePane)
    )) {
      choiceDismissPendingByPane.delete(id);
      persistRewindState();
      finishEscPaneSwitchGuard(id);
      if (claudeTarget && String(claudeTarget.id || '') === id) syncRewindComposerUi();
      return true;
    }
    // A backend/cwd fingerprint can change while the same pane initializes.
    // Do not unlock on that metadata drift; cancelRemoteChoiceForPane below
    // fresh-reads the same pane and requires two inactive observations.
    const allowSend = !Number(record.cancelAttemptedAt || 0);
    record.inFlight = true;
    record.retryCount = Number(record.retryCount || 0) + 1;
    record.lastAttemptAt = Date.now();
    persistRewindState();
    const confirmed = await cancelRemoteChoiceForPane(
      id,
      record.backend || (livePane && paneBackend(livePane)) || '',
      null,
      false,
      allowSend,
      record.mode || 'choice',
    );
    if (choiceDismissPendingByPane.get(id) !== record) return confirmed;
    record.inFlight = false;
    if (confirmed) {
      choiceDismissPendingByPane.delete(id);
      if (record.mode === 'rewind') clearRewindMenuActive(id);
    }
    persistRewindState();
    const isCurrentPane = !!(
      claudeTarget
      && String(claudeTarget.id || '') === id
    );
    if (
      confirmed
      && escNavOpen
      && escSurfaceDismissOwnsCurrent(
        id,
        record.surfaceGeneration,
        String((claudeTarget && claudeTarget.id) || ''),
        escSurfaceOwnerPaneId,
        escSurfaceOperationGeneration,
      )
    ) {
      hideEscNav(id, record.surfaceGeneration);
    } else if (isCurrentPane) {
      syncRewindComposerUi();
    }
    if (confirmed) finishEscPaneSwitchGuard(id);
    if (!confirmed && isCurrentPane) {
      scheduleChoiceDismissRetry(id);
    }
    return confirmed;
  }

  function startEscPreview(initialDelay) {
    stopEscPreview();
    const generation = ++escPreviewLoopGeneration;
    const schedule = (delay) => {
      if (
        generation !== escPreviewLoopGeneration
        || !escNavOpen
      ) return;
      escPreviewTimer = setTimeout(async () => {
        escPreviewTimer = 0;
        if (
          generation !== escPreviewLoopGeneration
          || !escNavOpen
        ) return;
        const preview = await refreshEscPreview();
        if (
          generation === escPreviewLoopGeneration
          && escNavOpen
          && escSurfaceMode === 'choice'
          && preview
          && preview.fresh
          && !preview.active
          && Date.now() >= Number(escChoicePreferRecentUntil || 0)
        ) {
          hideEscNav();
          return;
        }
        schedule(1200);
      }, Math.max(0, Number(delay) || 0));
    };
    schedule(initialDelay == null ? 0 : initialDelay);
  }

  function stopEscPreview() {
    escPreviewLoopGeneration += 1;
    escPreviewFetchGeneration += 1;
    if (escPreviewTimer) {
      clearTimeout(escPreviewTimer);
      escPreviewTimer = 0;
    }
    escPreviewRequestSeq += 1;
    if (escPreviewAbortController) {
      try { escPreviewAbortController.abort(); } catch (_) {}
      escPreviewAbortController = null;
    }
    escPreviewInFlight = null;
  }

  function renderStyledChoicePreview(ansi) {
    const root = herdrClaudeEls.escPreviewText;
    if (!root) return;
    root.replaceChildren();
    root.style.whiteSpace = 'pre-wrap';
    root.style.fontFamily = 'var(--mini-font-mono, monospace)';
    root.style.fontSize = '14px';
    root.style.lineHeight = '1.5';
    root.style.maxHeight = '28vh';
    root.style.overflow = 'auto';
    let lines = String(ansi || '').split(/\r?\n/).slice(-50);
    const clean = line => line.replace(/\x1b\[([0-9;:]*)m/g, '');
    const header = lines.findIndex(line => /Select model|Rewind to which turn\?|Rewind conversation to/i.test(clean(line)));
    let overlayLeft = null, overlayRight = null;
    if (header >= 0) {
      const title = clean(lines[header]);
      const modelStart = title.indexOf('Select model');
      const modelEnd = title.indexOf('esc', modelStart + 12);
      if (modelStart >= 0 && modelEnd > modelStart) {
        overlayLeft = modelStart; overlayRight = modelEnd + 3;
      }
      lines = lines.slice(header);
      const footer = lines.findIndex(line => /Connect provider|Shift\+Tab:mode/.test(clean(line)));
      if (footer >= 0) lines = lines.slice(0, footer+1);
    }
    let fg = '', bg = '', reverse = false;
    for (const line of lines) {
      const plain = clean(line);
      const left = overlayLeft == null ? Math.max(0, plain.search(/\S/)) : overlayLeft;
      const right = overlayRight == null ? plain.trimEnd().length : overlayRight;
      const row = document.createElement('span'); row.style.display = 'block';
      let visibleOffset = 0, offset = 0;
      const append = value => {
        let visible = '';
        for (const char of value.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')) {
          const cp = char.codePointAt(0);
          const width = overlayLeft == null ? char.length : /\p{Mark}/u.test(char) || cp === 0x200d ? 0
            : ((cp >= 0x1100 && cp <= 0x115f) || (cp >= 0x2e80 && cp <= 0xa4cf)
              || (cp >= 0xac00 && cp <= 0xd7a3) || (cp >= 0xf900 && cp <= 0xfaff)
              || (cp >= 0xfe10 && cp <= 0xfe6f) || (cp >= 0xff01 && cp <= 0xff60)
              || (cp >= 0xffe0 && cp <= 0xffe6) || cp >= 0x1f300 ? 2 : 1);
          if (visibleOffset >= left && visibleOffset + width <= right) visible += char;
          visibleOffset += width;
        }
        if (!visible) return;
        const span = document.createElement('span');
        span.textContent = visible;
        span.style.color = reverse ? bg : fg;
        span.style.backgroundColor = reverse ? fg : bg;
        row.appendChild(span);
      };
      for (const match of line.matchAll(/\x1b\[([0-9;:]*)m/g)) {
        append(line.slice(offset, match.index));
        const params = (match[1] || '0').split(/[;:]/).map(Number);
        for (let i = 0; i < params.length; i++) {
          const code = params[i];
          if (code === 0) { fg = ''; bg = ''; reverse = false; }
          else if (code === 7) reverse = true;
          else if (code === 27) reverse = false;
          else if (code === 39) fg = '';
          else if (code === 49) bg = '';
          else if ([38,48,58].includes(code)) {
            if (params[i+1] === 2 && params.slice(i+2,i+5).length === 3) {
              const colour = 'rgb(' + params.slice(i+2,i+5).map(n => Math.max(0,Math.min(255,n))).join(',') + ')';
              if (code === 38) fg = colour;
              if (code === 48) bg = colour;
              i += 4;
            } else if (params[i+1] === 5) i += 2;
          }
        }
        offset = match.index + match[0].length;
      }
      append(line.slice(offset));
      if (!row.childNodes.length) row.textContent = '\u00a0';
      root.appendChild(row);
    }
  }

  async function refreshEscPreview(options) {
    if (!claudeTarget || !escNavOpen) return;
    const includeStyle = !!(options && options.includeStyle);
    const requestedTimeout = Number(options && options.timeoutMs);
    const fetchTimeoutMs = Number.isFinite(requestedTimeout)
      ? Math.max(250, Math.min(5000, requestedTimeout))
      : 5000;
    const paneId = String(claudeTarget.id || '');
    const fetchGeneration = escPreviewFetchGeneration;
    if (
      escPreviewInFlight
      && escPreviewInFlight.paneId === paneId
      && escPreviewInFlight.mode === escSurfaceMode
      && escPreviewInFlight.generation === fetchGeneration
    ) return escPreviewInFlight.promise;
    const requestSeq = ++escPreviewRequestSeq;
    const mode = escSurfaceMode;
    const controller = new AbortController();
    escPreviewAbortController = controller;
    const promise = (async () => {
      try {
      let pane = await rtFetchWithTimeout(
        '/panes/' + encodeURIComponent(paneId)
          + '?source=visible&lines=80'
          + ((includeStyle || mode === 'choice' || ['grok', 'kimi', 'opencode', 'agy', 'gemini'].includes(currentBackend())) ? '&include_style=true' : '')
        , null, fetchTimeoutMs, controller.signal
      );
      if (!escNavOpen
        || requestSeq !== escPreviewRequestSeq
        || fetchGeneration !== escPreviewFetchGeneration
        || escSurfaceMode !== mode
        || String((claudeTarget && claudeTarget.id) || '') !== paneId) return;
      observeNativeComposer(paneId, pane);
      let text = (pane && pane.content && pane.content.text) || (pane && pane.text) || '';
      let choice = cliChoiceState(text, currentBackend());
      if (
        mode === 'choice'
        && !choice.active
        && Date.now() < Number(escChoicePreferRecentUntil || 0)
      ) {
        const recentPane = await rtFetchWithTimeout(
          '/panes/' + encodeURIComponent(paneId)
            + '?source=recent_unwrapped&lines=80'
            + ((includeStyle || ['grok', 'kimi', 'opencode', 'agy', 'gemini'].includes(currentBackend())) ? '&include_style=true' : '')
          , null, fetchTimeoutMs, controller.signal
        );
        if (!escNavOpen
          || requestSeq !== escPreviewRequestSeq
          || fetchGeneration !== escPreviewFetchGeneration
          || escSurfaceMode !== mode
          || String((claudeTarget && claudeTarget.id) || '') !== paneId) return;
        const recentText = (recentPane && recentPane.content && recentPane.content.text)
          || (recentPane && recentPane.text)
          || '';
        const recentChoice = cliChoiceState(recentText, currentBackend());
        if (recentChoice.active) {
          pane = recentPane;
          text = recentText;
          choice = recentChoice;
        }
      } else if (mode === 'choice' && choice.active) {
        escChoicePreferRecentUntil = 0;
      }
      if (mode === 'choice') {
        choice = withNativeComposerBlock(choice, pane);
        syncComposerBlockIgnore(choice);
      }
      const revision = Number(
        (pane && pane.content && pane.content.revision) != null
          ? pane.content.revision
          : (pane && pane.revision)
      );
      const screenToken = runtimePaneScreenToken(pane);
      const styledText = String(
        (pane && pane.content && pane.content.styled_text)
        || (pane && pane.styled_text)
        || ''
      );
      const styleScreenToken = String(
        (pane && pane.content && pane.content.style_screen_token)
        || (pane && pane.style_screen_token)
        || ''
      );
      const styleRevision = Number(
        (pane && pane.content && pane.content.style_revision) != null
          ? pane.content.style_revision
          : (pane && pane.style_revision)
      );
      const nextRevision = Number.isInteger(revision) && revision >= 0 ? revision : null;
      const composerState = includeStyle
        && Number.isInteger(styleRevision)
        && styleRevision === nextRevision
        ? codexNativeComposerState(text, styledText)
        : 'unknown';
      const preparedScreenChanged = !!(
        mode === 'rewind'
        && rewindPreparedForExecution
        && !rewindPreparationSurvivesObservation(
          rewindPreparedForExecution,
          { includeStyle: includeStyle, composerState: composerState },
        )
      );
      if (preparedScreenChanged) {
        invalidateRewindPreparation();
      }
      escPreviewRevision = nextRevision;
      escPreviewScreenToken = screenToken;
      if (mode === 'choice') setPaneCliChoiceActive(paneId, choice.active);
      const choiceView = mode === 'rewind'
        ? currentRewindChoiceView()
        : terminalChoiceOptions(text, currentBackend());
      const selectedChoice = choiceView.options.find(option => option.selected) || null;
      renderEscChoiceOptions(choiceView);
      const rewindScreen = mode === 'rewind'
        ? codexBacktrackScreenState(text)
        : null;
      const rewindActive = !!(rewindScreen && rewindScreen.state === 'selecting');
      if (mode === 'rewind' && rewindActive) {
        rewindPreparedForExecution = false;
        resetEscConfirm();
        markRewindMenuActive(paneId, currentBackend());
      }
      const rewindLocalReady = !!(
        mode === 'rewind'
        && rewindPreparedForExecution
        && !rewindActive
      );
      const surfaceActive = mode === 'rewind'
        ? (rewindActive || rewindLocalReady)
        : !!choice.active;
      if (herdrClaudeEls.escNav) {
        herdrClaudeEls.escNav.classList.toggle('choice-active', surfaceActive);
      }
      if (herdrClaudeEls.cliNavLabel) {
        herdrClaudeEls.cliNavLabel.textContent = mode === 'rewind'
          ? '回退选择'
          : (choice.composerBlocked
            ? '终端未处于输入状态'
            : (choice.active ? '检测到终端选择' : '终端选择'));
      }
      if (herdrClaudeEls.cliShortcuts) {
        const keys = new Set(choice.shortcuts || []);
        herdrClaudeEls.cliShortcuts.hidden = mode === 'rewind' || keys.size === 0;
        herdrClaudeEls.cliShortcuts.querySelectorAll('[data-cli-key]').forEach(button => {
          button.hidden = !keys.has(String(button.dataset.cliKey || ''));
        });
      }
      if (mode === 'choice') escRemoteMenuOpen = !!choice.active;
      else escRemoteMenuOpen = rewindActive;
      if (rewindScreen && rewindScreen.state === 'failed') {
        escRewindFailed = true;
        escRemoteMenuOpen = false;
        setCliKeysBusy(false);
        setEscPreview(rewindScreen.message, '无法回退');
        return {
          ...choice,
          active: false,
          genericActive: !!choice.active,
          rewindState: rewindScreen.state,
          screenToken: screenToken,
          styleScreenToken: styleScreenToken,
          composerState: composerState,
        };
      }
      if (mode === 'rewind' && escRewindFailed) {
        escRewindFailed = false;
      }
      if (
        mode === 'rewind'
          ? (rewindSelectionResolved && !rewindAtomicWriteInFlight)
          : (
            surfaceActive
            && Number.isInteger(escPreviewRevision)
            && !!escPreviewScreenToken
          )
      ) {
        setCliKeysBusy(false);
      } else {
        setCliKeysBusy(true);
      }
      syncRewindComposerUi();
      const rewindExecutionReady = mode !== 'rewind' || rewindLocalReady;
      // Keep the explicit second-confirmation warning visible while the
      // background preview loop refreshes the terminal screen.
      if (!(mode === 'rewind' && escArmedUntil > Date.now())) {
        setEscPreview(
          mode === 'rewind'
            ? (
              rewindActive
                ? '检测到终端已经进入原生回退界面。远端高亮不可见，请取消后重新打开。'
                : rewindExecutionReady
                ? '↑/↓ 逐问查看；第一次确定进入确认，4 秒内再次确定执行回退。'
                : preparedScreenChanged
                  ? '终端画面已变化。列表仍可查看，但确认已禁用，请取消后重新打开。'
                  : '正在核对终端空闲画面，现有回退点仍可查看和取消。'
            )
            : (choiceView.options.length ? '点选项移动高亮，再点一次高亮项确认。' : '当前终端画面：\n' + String(text || '').trim().slice(-4500)),
          mode === 'rewind' && selectedChoice
            ? (
              rewindExecutionReady
                ? ('回退点 ' + selectedChoice.position)
                : '仅可浏览'
            )
            : choiceView.options.length
              ? (choiceView.options.length + ' 个选项')
            : (surfaceActive ? '可选择' : '准备中')
        );
      }
      if (mode === 'choice' && !choiceView.options.length && styledText) renderStyledChoicePreview(styledText);
      return {
        ...choice,
        fresh: true,
        revision: escPreviewRevision,
        active: surfaceActive,
        genericActive: !!choice.active,
        rewindState: rewindScreen ? rewindScreen.state : '',
        screenToken: screenToken,
        styleScreenToken: styleScreenToken,
        composerState: composerState,
      };
    } catch (e) {
      if (!escNavOpen
        || requestSeq !== escPreviewRequestSeq
        || fetchGeneration !== escPreviewFetchGeneration
        || escSurfaceMode !== mode
        || String((claudeTarget && claudeTarget.id) || '') !== paneId) return;
      if (mode !== 'rewind') renderEscChoiceOptions(null);
      escPreviewScreenToken = '';
      setEscPreview(
        isAbortError(e)
          ? (
            mode === 'rewind'
              ? '终端状态读取超时，回退点列表已保留；可取消后重新打开。'
              : '读取终端状态超时，可取消后重试。'
          )
          : (
            mode === 'rewind'
              ? '终端状态读取失败，回退点列表已保留；可取消后重新打开。'
              : ('读取选项失败：' + (e.message || 'Network Error'))
          ),
        '失败',
      );
      return null;
      }
    })();
    escPreviewInFlight = {
      paneId: paneId,
      mode: mode,
      generation: fetchGeneration,
      promise: promise,
    };
    try {
      return await promise;
    } finally {
      if (escPreviewInFlight && escPreviewInFlight.promise === promise) {
        escPreviewInFlight = null;
      }
      if (escPreviewAbortController === controller) {
        escPreviewAbortController = null;
      }
    }
  }

  async function finishEscPaneSwitchGuard(fromPaneId) {
    const guard = escPaneSwitchGuard;
    if (!guard || String(guard.fromPaneId || '') !== String(fromPaneId || '')) return false;
    const targetId = String(guard.toPaneId || '');
    if (
      !targetId
      || String((claudeTarget && claudeTarget.id) || '') !== targetId
      || escSurfaceOwnerPaneId !== targetId
      || escSurfaceOperationGeneration !== guard.generation
    ) return false;
    return maybeOpenCliChoice(targetId, {
      switchGuardGeneration: guard.generation,
    });
  }

  function setPaneCliChoiceActive(paneId, active) {
    const id = String(paneId || '');
    if (!id) return false;
    const before = cliChoiceActiveByPane.has(id);
    if (active) cliChoiceActiveByPane.set(id, true);
    else cliChoiceActiveByPane.delete(id);
    if (before === !!active) return false;
    invalidateActivityIndicatorViews();
    if (claudeTarget && String(claudeTarget.id || '') === id) {
      setText(herdrClaudeEls.targetBadge, paneState(claudeTarget));
      updateActivityBar();
      const notice = herdrClaudeEls.transcript && herdrClaudeEls.transcript.querySelector('.cl-transcript-empty');
      if (notice) notice.textContent = active ? '终端正在等待选择 · 请先完成或取消当前菜单' : '当前没有历史内容，可以输入任务';
    }
    return true;
  }

  function scheduleCliChoiceProbe(paneId, delay) {
    const id = String(paneId || '');
    if (
      !id
      || escNavOpen
      || !claudeTarget
      || String(claudeTarget.id || '') !== id
    ) return false;
    if (cliChoiceProbeTimer) clearTimeout(cliChoiceProbeTimer);
    cliChoiceProbePaneId = id;
    cliChoiceProbeTimer = setTimeout(() => {
      cliChoiceProbeTimer = 0;
      const scheduledId = cliChoiceProbePaneId;
      cliChoiceProbePaneId = '';
      if (
        !scheduledId
        || escNavOpen
        || !claudeTarget
        || String(claudeTarget.id || '') !== scheduledId
      ) return;
      maybeOpenCliChoice(scheduledId).catch(() => {});
    }, Math.max(0, Number(delay) || 0));
    return true;
  }

  function cancelCliChoiceProbeSeries() {
    cliChoiceProbeSeriesTimers.forEach(timer => clearTimeout(timer));
    cliChoiceProbeSeriesTimers = [];
  }

  function scheduleCliChoiceProbeSeries(paneId, delays, options) {
    const id = String(paneId || '');
    if (!id) return false;
    cancelCliChoiceProbeSeries();
    (Array.isArray(delays) ? delays : []).forEach(delay => {
      const timer = setTimeout(() => {
        if (!claudeTarget || String(claudeTarget.id || '') !== id) return;
        if (escNavOpen && (escSurfaceMode === 'choice' || escSurfaceMode === 'rewind')) {
          cancelCliChoiceProbeSeries();
          return;
        }
        maybeOpenCliChoice(id, options).catch(() => {});
      }, Math.max(0, Number(delay) || 0));
      cliChoiceProbeSeriesTimers.push(timer);
    });
    return true;
  }

  async function maybeOpenCliChoice(paneId, options) {
    const targetId = String(paneId || '');
    if (cliChoiceProbeTimer && cliChoiceProbePaneId === targetId) {
      clearTimeout(cliChoiceProbeTimer);
      cliChoiceProbeTimer = 0;
      cliChoiceProbePaneId = '';
    }
    const switchGuardGeneration = Number(options && options.switchGuardGeneration);
    const ownsSwitchGuard = () => !!(
      escPaneSwitchGuard
      && String(escPaneSwitchGuard.toPaneId || '') === targetId
      && Number(escPaneSwitchGuard.generation) === switchGuardGeneration
      && escSurfaceOwnerPaneId === targetId
      && escSurfaceOperationGeneration === switchGuardGeneration
      && String((claudeTarget && claudeTarget.id) || '') === targetId
    );
    const releaseSwitchGuard = () => {
      if (!ownsSwitchGuard()) return false;
      escOpenPendingByPane.delete(targetId);
      escPaneSwitchGuard = null;
      return true;
    };
    if (isCorePane({ id: targetId })) {
      // Core has no legacy ANSI composer/revision contract. Never lock a
      // normal prompt based on its placeholder text or open stale key menus.
      if (releaseSwitchGuard()) hideEscNav(targetId, switchGuardGeneration);
      setPaneCliChoiceActive(targetId, false);
      syncRewindComposerUi();
      return false;
    }
    if (
      !targetId
      || (escNavOpen && !ownsSwitchGuard())
      || String((claudeTarget && claudeTarget.id) || '') !== targetId
    ) return false;
    const backend = currentBackend();
    if (!['codex', 'grok', 'kimi', 'opencode', 'claude', 'cursor', 'agy', 'gemini'].includes(backend)) {
      if (releaseSwitchGuard()) hideEscNav(targetId, switchGuardGeneration);
      return false;
    }
    try {
      const readPaneSource = (source) => rtFetchWithTimeout(
        '/panes/' + encodeURIComponent(targetId) + '?source=' + source + '&lines=80&include_style=true',
        null,
        5000,
      );
      let pane = await readPaneSource('visible');
      observeNativeComposer(targetId, pane);
      if (
        (escNavOpen && !ownsSwitchGuard())
        || String((claudeTarget && claudeTarget.id) || '') !== targetId
      ) return false;
      let text = (pane && pane.content && pane.content.text) || (pane && pane.text) || '';
      const revision = Number(
        (pane && pane.content && pane.content.revision) != null
          ? pane.content.revision
          : (pane && pane.revision)
      );
      const backtrack = backend === 'codex'
        ? codexBacktrackScreenState(text)
        : { state: 'inactive', message: '' };
      const activeMarker = rewindMenuActiveRecord(targetId);
      if (backtrack.state === 'selecting') {
        releaseSwitchGuard();
        rewindChoiceCandidates = rewindCandidates(
          transcriptCache,
          Math.max(8, transcriptCache.length),
        );
        rewindSelectedIndex = -1;
        rewindSelectionResolved = false;
        showEscNav('rewind', true);
        escRemoteMenuOpen = true;
        escPreviewRevision = Number.isInteger(revision) && revision >= 0 ? revision : null;
        escPreviewScreenToken = runtimePaneScreenToken(pane);
        const restoreMarker = activeMarker || markRewindMenuActive(targetId, backend);
        setCliKeysBusy(true);
        await restorePersistedRewindSelection(targetId, restoreMarker);
        if (
          !escNavOpen
          || escSurfaceMode !== 'rewind'
          || String((claudeTarget && claudeTarget.id) || '') !== targetId
        ) return false;
        startEscPreview(600);
        syncRewindComposerUi();
        showBanner(
          rewindSelectionResolved
            ? '已恢复 Codex 回退选择，请完成或取消后再继续输入。'
            : 'Codex 仍在回退选择中，但原位置无法安全对应；确认保持禁用，请取消后重试。',
          !rewindSelectionResolved,
        );
        return true;
      }
      if (activeMarker) {
        await reconcileActiveRewindMarkerForPane(targetId, activeMarker);
        if (ownsSwitchGuard() && !rewindMenuActiveRecord(targetId)) {
          return maybeOpenCliChoice(targetId, {
            switchGuardGeneration: switchGuardGeneration,
          });
        }
        return false;
      }
      let choice = cliChoiceState(text, backend);
      let usedRecent = false;
      if (
        !choice.active
        && options
        && options.preferRecent
      ) {
        const recentPane = await readPaneSource('recent_unwrapped');
        if (
          (escNavOpen && !ownsSwitchGuard())
          || String((claudeTarget && claudeTarget.id) || '') !== targetId
        ) return false;
        const recentText = (recentPane && recentPane.content && recentPane.content.text)
          || (recentPane && recentPane.text)
          || '';
        const recentChoice = cliChoiceState(recentText, backend);
        if (recentChoice.active) {
          pane = recentPane;
          text = recentText;
          choice = recentChoice;
          usedRecent = true;
        }
      }
      choice = withNativeComposerBlock(choice, pane);
      if (choice.composerBlocked && composerBlockDismissedByPane.has(targetId)) {
        choice = { ...choice, active: false };
      }
      setPaneCliChoiceActive(targetId, choice.active);
      if (!choice.active) {
        if (releaseSwitchGuard()) {
          hideEscNav(targetId, switchGuardGeneration);
          syncRewindComposerUi();
        }
        return false;
      }
      cancelCliChoiceProbeSeries();
      releaseSwitchGuard();
      if (usedRecent) escChoicePreferRecentUntil = Date.now() + 4500;
      const choiceRevision = Number(
        (pane && pane.content && pane.content.revision) != null
          ? pane.content.revision
          : (pane && pane.revision)
      );
      showEscNav('choice', true);
      escRemoteMenuOpen = true;
      escPreviewRevision = Number.isInteger(choiceRevision) && choiceRevision >= 0
        ? choiceRevision
        : null;
      escPreviewScreenToken = runtimePaneScreenToken(pane);
      renderEscChoiceOptions(terminalChoiceOptions(text, backend));
      if (escPreviewRevision != null && escPreviewScreenToken) setCliKeysBusy(false);
      syncRewindComposerUi();
      syncComposerBlockIgnore(choice);
      showBanner(
        choice.composerBlocked
          ? (backend || 'Agent').toUpperCase() + ' 终端当前不在输入状态（可能有菜单或提示），请在下方按键处理；判断有误可点“忽略”。'
          : (backend || 'Agent').toUpperCase() + ' 正在等待选择，请在紧凑选择区完成。',
        false,
      );
      if (herdrClaudeEls.banner) herdrClaudeEls.banner.dataset.choiceBanner = '1';
      startEscPreview(usedRecent ? 400 : 0);
      return true;
    } catch (_) {
      if (ownsSwitchGuard()) {
        setCliKeysBusy(true);
        setEscPreview('当前窗口状态读取失败，保持输入锁定并继续重试。', '切换核对失败');
        setTimeout(() => {
          if (ownsSwitchGuard()) finishEscPaneSwitchGuard(
            String(escPaneSwitchGuard.fromPaneId || '')
          ).catch(() => {});
        }, 1000);
      }
      return false;
    }
  }

  function refreshRewindCandidates(preserveKey, preserveFromEnd) {
    const marker = {
      selectedKey: String(
        preserveKey
        || ((rewindChoiceCandidates[rewindSelectedIndex] || {}).key)
        || ''
      ),
      selectedFromEnd: Number.isInteger(Number(preserveFromEnd))
        && Number(preserveFromEnd) >= 0
        ? Number(preserveFromEnd)
        : null,
    };
    const sourceMessages = rewindTranscriptEpoch
      ? rewindTranscriptEpoch.rewindPoints
      : transcriptCache;
    rewindChoiceCandidates = rewindCandidates(
      sourceMessages,
      REWIND_MAX_CANDIDATES,
    );
    const resolution = rewindPersistedSelection(
      rewindChoiceCandidates,
      marker,
      rewindHasMoreBefore(),
    );
    rewindSelectedIndex = resolution.index;
    rewindSelectionResolved = resolution.state === 'resolved';
    rewindChoiceRenderSignature = '';
    renderEscChoiceOptions(currentRewindChoiceView());
    return rewindChoiceCandidates.length;
  }

  async function restorePersistedRewindSelection(paneId, marker) {
    const id = String(paneId || '');
    if (!id || !marker) {
      rewindSelectedIndex = -1;
      rewindSelectionResolved = false;
      renderEscChoiceOptions(currentRewindChoiceView());
      setCliKeysBusy(true);
      setEscPreview('无法确认原回退位置，请取消后重新打开回退。', '位置未解析');
      return false;
    }
    abortRewindHistoryLoad();
    const controller = new AbortController();
    rewindHistoryAbortController = controller;
    rewindSelectionResolved = false;
    try {
      while (
        !controller.signal.aborted
        && escNavOpen
        && escSurfaceMode === 'rewind'
        && String((claudeTarget && claudeTarget.id) || '') === id
      ) {
        rewindChoiceCandidates = rewindCandidates(
          transcriptCache,
          Math.max(8, transcriptCache.length),
        );
        const resolution = rewindPersistedSelection(
          rewindChoiceCandidates,
          marker,
          transcriptHasMoreBefore,
        );
        rewindSelectedIndex = resolution.index;
        rewindSelectionResolved = resolution.state === 'resolved';
        rewindChoiceRenderSignature = '';
        renderEscChoiceOptions(currentRewindChoiceView());
        if (rewindSelectionResolved) {
          markRewindMenuActive(id, marker.backend || currentBackend());
          setCliKeysBusy(
            !escRemoteMenuOpen
            || !Number.isInteger(escPreviewRevision)
            || !escPreviewScreenToken
          );
          return true;
        }
        setCliKeysBusy(true);
        if (resolution.state !== 'needs-older') break;
        setEscPreview(
          '正在按需读取原回退位置，确认按钮会在精确对应后启用。',
          rewindChoiceCandidates.length + ' 个回退点',
        );
        const loaded = await loadOlderTranscript({
          signal: controller.signal,
          timeoutMs: 5000,
          skipRender: true,
          silent: true,
        });
        if (!loaded) break;
      }
      if (
        !controller.signal.aborted
        && escNavOpen
        && escSurfaceMode === 'rewind'
        && String((claudeTarget && claudeTarget.id) || '') === id
      ) {
        rewindSelectedIndex = -1;
        rewindSelectionResolved = false;
        rewindChoiceRenderSignature = '';
        renderEscChoiceOptions(currentRewindChoiceView());
        setCliKeysBusy(true);
        setEscPreview(
          '无法精确对应刷新前的回退位置。为避免回退到其他提问，确认已禁用，请取消后重试。',
          '位置未解析',
        );
      }
      return false;
    } finally {
      if (rewindHistoryAbortController === controller) {
        rewindHistoryAbortController = null;
      }
    }
  }

  async function loadOlderRewindCandidates() {
    if (
      !claudeTarget
      || !escNavOpen
      || escSurfaceMode !== 'rewind'
      || !rewindTranscriptEpoch
      || !rewindTranscriptEpoch.hasMoreBefore
      || transcriptLoadingOlder
    ) return false;
    const paneId = String(claudeTarget.id || '');
    const selected = rewindChoiceCandidates[rewindSelectedIndex] || null;
    const selectedKey = String((selected && selected.key) || '');
    const selectedFromEnd = rewindChoiceCandidates.length - 1 - rewindSelectedIndex;
    const epoch = rewindTranscriptEpoch;
    const beforeCursor = epoch.nextBefore;
    if (beforeCursor == null || String(beforeCursor) === '') {
      epoch.hasMoreBefore = false;
      setEscPreview('已到最早提问。', rewindChoiceCandidates.length + ' 个回退点');
      return false;
    }
    abortRewindHistoryLoad();
    const controller = new AbortController();
    rewindHistoryAbortController = controller;
    transcriptLoadingOlder = true;
    setCliKeysBusy(true);
    setEscPreview(
      '正在按需读取一页更早提问，仍可随时取消。',
      rewindChoiceCandidates.length + ' 个回退点',
    );
    try {
      const data = await rtFetchWithTimeout(
        '/panes/' + encodeURIComponent(paneId)
          + '/transcript?limit=300&before='
          + encodeURIComponent(String(beforeCursor))
          + '&rewind_epoch=' + Date.now(),
        null,
        8000,
        controller.signal,
      );
      if (
        controller.signal.aborted
        || !escNavOpen
        || escSurfaceMode !== 'rewind'
        || String((claudeTarget && claudeTarget.id) || '') !== paneId
      ) return false;
      const olderSnapshot = rewindTranscriptSnapshot(data, { allowEmptyUsers: true });
      if (
        rewindTranscriptEpoch !== epoch
        || !rewindTranscriptIdentityMatches(epoch, olderSnapshot)
      ) {
        invalidateRewindPreparation(
          '读取更早提问时检测到对话已变化。列表仍可查看，请取消后重新打开。',
        );
        return false;
      }
      const older = olderSnapshot.messages;
      const existing = new Set(epoch.messages.map(msgKey));
      const fresh = older.filter(message => !existing.has(msgKey(message)));
      if (fresh.length) {
        epoch.messages = fresh.concat(epoch.messages);
        epoch.userKeys = transcriptUserKeys(epoch.messages);
      }
      const nextBefore = transcriptNextBeforeCursor(data);
      epoch.hasMoreBefore = data.has_more_before !== false && older.length > 0;
      if (
        epoch.hasMoreBefore
        && (
          nextBefore == null
          || String(nextBefore) === String(beforeCursor)
        )
      ) epoch.hasMoreBefore = false;
      epoch.nextBefore = epoch.hasMoreBefore ? nextBefore : null;
      const previousLength = rewindChoiceCandidates.length;
      refreshRewindCandidates(selectedKey, selectedFromEnd);
      const added = fresh.length > 0
        && rewindChoiceCandidates.length > previousLength;
      setEscPreview(
        added
          ? '已加入更早提问。↑/↓ 逐问选择，第一次确定只进入确认。'
          : (epoch.hasMoreBefore ? '这一页没有更早提问，可再次点击“更早”。' : '已到最早提问。'),
        rewindChoiceCandidates.length + ' 个回退点',
      );
      return added;
    } catch (error) {
      if (!isAbortError(error)) {
        setEscPreview(
          rewindOlderLoadMessage(epoch.hasMoreBefore),
          rewindChoiceCandidates.length + ' 个回退点',
        );
      }
      return false;
    } finally {
      transcriptLoadingOlder = false;
      if (rewindHistoryAbortController === controller) {
        rewindHistoryAbortController = null;
      }
      if (
        escNavOpen
        && escSurfaceMode === 'rewind'
        && String((claudeTarget && claudeTarget.id) || '') === paneId
      ) {
        setCliKeysBusy(!rewindSelectionResolved || rewindAtomicWriteInFlight);
      }
    }
  }

  async function requestCodexRewindMenu(
    paneId,
    backend,
    policy,
    isCurrentOperation,
  ) {
    const visibleChoice = await refreshEscPreview({ includeStyle: true });
    if (!isCurrentOperation()) return false;
    if (visibleChoice && visibleChoice.genericActive) {
      showEscNav('choice');
      escRemoteMenuOpen = true;
      showBanner(
        (backend || 'Agent').toUpperCase() + ' 已在等待其他选择，请先完成或取消。',
        false,
      );
      return true;
    }
    if (visibleChoice && visibleChoice.rewindState === 'selecting') {
      clearRewindPreparation(false);
      escRemoteMenuOpen = true;
      markRewindMenuActive(paneId, backend);
      setCliKeysBusy(false);
      startEscPreview(800);
      setEscPreview(
        '检测到已经打开的 Codex 回退界面，但远端高亮位置无法安全确认。请取消后重新打开。',
        '确认已禁用',
      );
      return true;
    }
    if (
      !visibleChoice
      || visibleChoice.composerState !== 'empty-main'
      || !visibleChoice.styleScreenToken
    ) {
      clearRewindPreparation(false);
      escRemoteMenuOpen = false;
      setCliKeysBusy(false);
      startEscPreview(800);
      const state = String((visibleChoice && visibleChoice.composerState) || 'unknown');
      setEscPreview(
        state === 'draft'
          ? 'Codex 终端输入框还有未发送内容。为避免误发送，回退确认已禁用；请先在终端处理草稿。'
          : state === 'trust'
            ? 'Codex 正在等待目录信任选择。请先完成该选择，再重新打开回退。'
            : state === 'choice'
              ? 'Codex 正在等待其他选择。请先完成或取消，再重新打开回退。'
              : '无法证明 Codex 处于普通空输入框，未启用回退确认。请核对终端后重试。',
        '确认已禁用',
      );
      return true;
    }
    if (
      !Number.isInteger(escPreviewRevision)
      || escPreviewRevision < 0
      || !escPreviewScreenToken
      || !rewindTranscriptEpoch
      || rewindTranscriptDirty
    ) {
      const error = new Error('无法读取可靠的终端与对话版本，未发送回退按键');
      error.status = 409;
      throw error;
    }
    // Keep the native TUI in its ordinary empty composer while the user
    // browses the web list. The second confirmation opens, selects and
    // confirms the native rewind menu in one serialized CAS transaction.
    rewindPreparedRevision = escPreviewRevision;
    rewindPreparedScreenToken = escPreviewScreenToken;
    rewindPreparedStyleScreenToken = visibleChoice.styleScreenToken;
    rewindPreparedForExecution = true;
    escRemoteMenuOpen = false;
    setCliKeysBusy(false);
    setEscPreview(
      '↑/↓ 逐问查看；第一次确定进入确认，4 秒内再次确定执行回退。',
      '回退点 ' + (rewindSelectedIndex + 1) + ' / ' + rewindChoiceCandidates.length,
    );
    startEscPreview(800);
    return true;
  }

  async function openNativeRewind(paneId, backend) {
    if (hasBlockingRewindWrite(paneId) || escKeyBusy) return;
    if (String((herdrClaudeEls.input && herdrClaudeEls.input.value) || '').trim() || attachmentItems.length) {
      toast('请先保存或处理输入草稿，再打开回退', true);
      return;
    }
    try {
      const pane = await rtFetch('/panes/' + encodeURIComponent(paneId) + '?source=visible&lines=80');
      const content = pane.content || {};
      const transcript = await rtFetch('/panes/' + encodeURIComponent(paneId) + '/transcript?limit=1');
      if (!transcript.session || !claudeTarget || claudeTarget.id !== paneId) return;
      const confirmed = await showConfirmDialog({
        title: backend === 'opencode' ? '回退 OpenCode 上一次任务' : '打开原生回退选择',
        message: (backend === 'opencode'
          ? 'OpenCode 会回退上一条用户消息及关联文件修改。请确认当前终端没有需要保留的输入草稿。'
          : '将在当前 CLI 打开原生回退菜单。请先确认终端输入框为空；后续选择和文件回退规则由 CLI 处理。')
          + '\n\n当前终端：\n' + String(content.text || '').slice(-1600),
        okText: backend === 'opencode' ? '执行原生回退' : '打开选择', danger: true,
      });
      if (!confirmed || !claudeTarget || claudeTarget.id !== paneId) return;
      await rtFetch('/panes/' + encodeURIComponent(paneId) + '/native-rewind', {
        method: 'POST', body: JSON.stringify({ expected_backend: backend,
          expected_session_id: transcript.session, expected_revision: content.revision,
          expected_screen_token: content.screen_token }),
      });
      if (!claudeTarget || claudeTarget.id !== paneId) return;
      await refreshNativeComposer(paneId);
      if (nativeDraftByPane.has(paneId)) { await loadTranscriptQuiet({ revalidate: true }); return; }
      showEscNav('choice', true);
      await refreshEscPreview();
      startEscPreview(600);
      await loadTranscriptQuiet({ revalidate: true });
    } catch (error) {
      toast('回退结果：' + error.message + '；请检查终端后再操作', true);
    }
  }

  async function openRewind() {
    if (!claudeTarget) return;
    const paneId = String(claudeTarget.id || '');
    const openingPaneFingerprint = rewindPaneFingerprint(claudeTarget);
    const openingPaneGeneration = rewindPaneGeneration(claudeTarget);
    if (hasBlockingRewindWrite(paneId)) {
      blockWriteDuringRewind(paneId);
      return;
    }
    const backend = currentBackend();
    const policy = controlPolicy(backend);
    if (policy.nativeRewind) return openNativeRewind(paneId, backend);
    if (policy.rewindSupported === false || !Array.isArray(policy.rewindKeys)) {
      toast(policy.rewindLabel || '当前 Agent 不支持网页回退', true);
      return;
    }
    if (herdrClaudeEls.interrupt && !herdrClaudeEls.interrupt.disabled) {
      toast('Agent 正在工作，请先停止或等待当前任务完成', true);
      return;
    }
    if (
      (herdrClaudeEls.input && String(herdrClaudeEls.input.value || '').trim())
      || attachmentItems.length
    ) {
      toast('请先处理当前输入和图片，再打开回退选择', true);
      return;
    }
    const counts = (queueData && queueData.counts) || {};
    if (Number(counts.waiting || 0) > 0 || Number(counts.running || 0) > 0) {
      toast('当前简单队列尚未结束，请先暂停或清空队列', true);
      return;
    }
    const operationSeq = ++escOperationSeq;
    const isOwnedOperation = () => (
      operationSeq === escOperationSeq
      && claudeTarget
      && String(claudeTarget.id || '') === paneId
    );
    const isCurrentOperation = () => (
      isOwnedOperation()
      && escNavOpen
      && escSurfaceMode === 'rewind'
    );
    setQueueOpen(false);
    escOpenPendingByPane.add(paneId);
    syncRewindComposerUi();
    recordPaneInteractionImmediately(paneId, Date.now());
    rewindChoiceCandidates = [];
    rewindSelectedIndex = -1;
    rewindSelectionResolved = false;
    showEscNav('rewind', true);
    renderEscChoiceOptions(currentRewindChoiceView());
    showBanner('');
    setEscPreview(
      '正在读取当前会话的最新提问，可随时取消。',
      '正在准备',
    );
    try {
      if (
        sendInFlightBlocksRewind(sendInFlightByPane.get(paneId))
        || transcriptResetPendingByPane.has(paneId)
      ) {
        throw new Error('当前还有发送结果未确认，请等待对话同步后再打开回退');
      }
      const fresh = await fetchFreshRewindTranscript(paneId, 8000);
      if (!isCurrentOperation()) return;
      const livePane = herdrPanes.find(
        pane => String((pane && pane.id) || '') === paneId
      ) || claudeTarget;
      if (
        !fresh
        || !fresh.snapshot
        || rewindPaneFingerprint(livePane) !== openingPaneFingerprint
        || rewindPaneGenerationConflict(
          openingPaneGeneration,
          rewindPaneGeneration(livePane),
        )
      ) {
        throw new Error('无法绑定当前 Codex 对话的最新版本，请稍后重试');
      }
      reconcileOptimisticJournalFromTranscript(paneId, fresh.snapshot.messages);
      if (hasUnconfirmedOptimisticSend(
        optimisticMessagesForPane(paneId),
        fresh.snapshot.messages,
        {
          sessionId: fresh.snapshot.sessionId,
          userTurnCursor: fresh.snapshot.userTurnCursor,
        },
      )) {
        throw new Error('当前还有发送结果未确认，请等待对话同步后再打开回退');
      }
      rewindTranscriptEpoch = {
        ...fresh.snapshot,
        messages: fresh.snapshot.messages.slice(),
        userKeys: fresh.snapshot.userKeys.slice(),
        tailUserKeys: fresh.snapshot.userKeys.slice(),
        paneFingerprint: rewindPaneFingerprint(livePane),
        paneGeneration: rewindPaneGeneration(livePane),
      };
      rewindTranscriptDirty = false;
      rewindChoiceCandidates = rewindCandidates(
        rewindTranscriptEpoch.rewindPoints,
        REWIND_MAX_CANDIDATES,
      );
      rewindSelectedIndex = rewindChoiceCandidates.length - 1;
      rewindSelectionResolved = rewindSelectedIndex >= 0;
      rewindChoiceRenderSignature = '';
      renderEscChoiceOptions(currentRewindChoiceView());
      if (rewindSelectedIndex < 0) {
        hideEscNav();
        showBanner('');
        toast('当前对话没有可回退的提问', true);
        return;
      }
      setEscPreview(
        '正在核对 ' + (backend || 'Agent').toUpperCase() + ' 的空输入框状态…',
        '回退点 ' + (rewindSelectedIndex + 1) + ' / ' + rewindChoiceCandidates.length
      );
      await requestCodexRewindMenu(
        paneId,
        backend,
        policy,
        isCurrentOperation,
      );
    } catch (e) {
      if (isCurrentOperation()) {
        if (
          cliChoiceFailureStrategy(e) === 'refresh'
          || !rewindMenuActiveRecord(paneId)
        ) {
          hideEscNav();
          toast(e.message || '进入回退失败', true);
        } else {
          escOpenPendingByPane.delete(paneId);
          await failClosedCliChoice(
            paneId,
            backend,
            '回退菜单的打开结果已安全核对并取消，请重新打开后继续。',
            'rewind',
          );
        }
      }
    } finally {
      escOpenPendingByPane.delete(paneId);
      const pendingDismiss = choiceDismissPendingByPane.get(paneId);
      if (pendingDismiss) {
        pendingDismiss.lastAttemptAt = 0;
        persistRewindState();
        reconcileChoiceDismissPendingForPane(paneId).catch(() => {});
      }
      if (claudeTarget && String(claudeTarget.id || '') === paneId) {
        syncRewindComposerUi();
      }
    }
  }

  function toggleRewindControl() {
    if (!claudeTarget || (herdrClaudeEls.escBtn && herdrClaudeEls.escBtn.disabled)) return;
    if (escNavOpen) dismissEscNav();
    else openRewind();
  }

  function setCliKeysBusy(busy) {
    escKeyBusy = !!busy;
    const rewindExecutionReady = escSurfaceMode === 'rewind'
      && rewindPreparedForExecution;
    const buttons = [];
    if (herdrClaudeEls.escNav) {
      buttons.push(...herdrClaudeEls.escNav.querySelectorAll('[data-cli-key]'));
    }
    if (herdrClaudeEls.rewindControls) {
      buttons.push(...herdrClaudeEls.rewindControls.querySelectorAll(
        '[data-rewind-key], #cl-rewind-confirm, #cl-rewind-cancel'
      ));
    }
    buttons.forEach(button => {
      const cancel = button.id === 'cl-rewind-cancel';
      const rewindConfirm = button.id === 'cl-rewind-confirm';
      button.disabled = cancel
        ? rewindAtomicWriteInFlight
        : (
          escKeyBusy
          || !!escRewindFailed
          || (rewindConfirm && (!rewindSelectionResolved || !rewindExecutionReady))
        );
    });
  }

  async function fillCliAnswer() {
    const input = document.getElementById('cl-cli-answer');
    if (!input || !input.value.trim() || !claudeTarget || escKeyBusy || !escRemoteMenuOpen || escSurfaceMode !== 'choice') return;
    const paneId = claudeTarget.id;
    const text = input.value;
    stopEscPreview();
    setCliKeysBusy(true);
    try {
      await rtFetch('/choice-text', {
        method: 'POST', body: JSON.stringify({ pane_id: paneId, text: text,
          expected_revision: escPreviewRevision, expected_screen_token: escPreviewScreenToken }),
      });
      if (claudeTarget && claudeTarget.id === paneId && input.value === text) input.value = '';
      toast('已填入终端，请检查画面后点击确认');
    } catch (error) {
      toast('填入结果：' + error.message + '；请先检查终端画面再重试', true);
    } finally {
      setCliKeysBusy(false);
      if (claudeTarget && claudeTarget.id === paneId) {
        await refreshEscPreview();
        startEscPreview(800);
      }
    }
  }

  async function sendCliKey(uiKey) {
    if (
      !claudeTarget
      || !escNavOpen
      || escSurfaceMode === 'rewind'
      || escKeyBusy
      || !escRemoteMenuOpen
      || !Number.isInteger(escPreviewRevision)
      || !escPreviewScreenToken
    ) return;
    const paneId = String(claudeTarget.id || '');
    const mode = escSurfaceMode;
    const surfaceGeneration = escSurfaceOperationGeneration;
    const ownsSurface = () => escSurfaceDismissOwnsCurrent(
      paneId,
      surfaceGeneration,
      String((claudeTarget && claudeTarget.id) || ''),
      escSurfaceOwnerPaneId,
      escSurfaceOperationGeneration,
    );
    recordPaneInteractionImmediately(paneId, Date.now());
    const expectedRevision = escPreviewRevision;
    const expectedScreenToken = escPreviewScreenToken;
    stopEscPreview();
    setCliKeysBusy(true);
    try {
      await rtFetch('/keys', {
        method: 'POST',
        body: JSON.stringify({
          pane_id: paneId,
          keys: [uiKey],
          interaction: true,
          expected_revision: expectedRevision,
          expected_screen_token: expectedScreenToken,
        }),
      });
      if (!escNavOpen || !ownsSurface()) return false;
      escPreviewRevision = null;
      escPreviewScreenToken = '';
      resetEscConfirm();
      await new Promise(resolve => setTimeout(resolve, 140));
      const choice = await refreshEscPreview();
      if (uiKey === 'Escape') {
        await failClosedCliChoice(
          paneId,
          currentBackend(),
          '终端选择界面已确认关闭。',
          mode,
        );
      } else if (mode === 'choice' && choice && !choice.active) {
        hideEscNav();
      }
      if (escNavOpen && escSurfaceMode === mode && ownsSurface()) startEscPreview(800);
      return true;
    } catch (e) {
      if (!ownsSurface()) return false;
      toast(e.message || 'CLI 按键发送失败', true);
      if (cliChoiceFailureStrategy(e) === 'cancel-and-lock') {
        await failClosedCliChoice(
          paneId,
          currentBackend(),
          '按键发送结果已安全核对并取消，请重新打开选择组件。',
          mode,
        );
      } else if (
        escNavOpen
        && String((claudeTarget && claudeTarget.id) || '') === paneId
      ) {
        const choice = await refreshEscPreview();
        if (escSurfaceMode === 'choice' && choice && !choice.active) hideEscNav();
      }
    }
    return false;
  }

  async function navigateRewindSelection(uiKey) {
    if (!escNavOpen || escSurfaceMode !== 'rewind' || escKeyBusy) return;
    const delta = uiKey === 'Left' ? -1 : (uiKey === 'Right' ? 1 : 0);
    if (!delta) return;
    if (delta < 0 && rewindSelectedIndex === 0 && rewindHasMoreBefore()) {
      await loadOlderRewindCandidates();
    }
    const nextIndex = rewindSelectedIndex + delta;
    if (nextIndex < 0 || nextIndex >= rewindChoiceCandidates.length) {
      setEscPreview(
        delta < 0 ? '已到最早提问。' : '当前已经是最近一问。',
        rewindChoiceCandidates.length + ' 个回退点',
      );
      return;
    }
    // Browsing is intentionally local. Herdr's plain-text pane read omits the
    // native reverse-video highlight, so a per-row Left/Right write cannot be
    // proven and can drift away from the web list. The exact native key
    // sequence is sent once, atomically, only on the second confirmation.
    resetEscConfirm();
    rewindSelectedIndex = nextIndex;
    rewindChoiceRenderSignature = '';
    renderEscChoiceOptions(currentRewindChoiceView());
    setEscPreview(
      rewindPreparedForExecution
        ? '↑/↓ 逐问查看；第一次确定进入确认，4 秒内再次确定执行回退。'
        : '仍可逐问浏览，但终端画面已变化。请取消后重新打开再执行回退。',
      rewindPreparedForExecution
        ? ('回退点 ' + (rewindSelectedIndex + 1) + ' / ' + rewindChoiceCandidates.length)
        : '仅可浏览',
    );
  }

  async function navigateCliChoiceRow(row) {
    if (!escNavOpen || escSurfaceMode !== 'choice' || escKeyBusy) return;
    const paneId = String((claudeTarget && claudeTarget.id) || '');
    const generation = escSurfaceOperationGeneration;
    const label = (row.querySelector('.cl-rewind-option-label') || {}).textContent;
    // A tap moves the highlight; tapping the row that is already highlighted confirms it.
    for (let step = 0; step < 16; step += 1) {
      if (!escNavOpen || escSurfaceMode !== 'choice' || escSurfaceOperationGeneration !== generation
        || String((claudeTarget && claudeTarget.id) || '') !== paneId) return;
      const rows = [...herdrClaudeEls.rewindOptions.querySelectorAll('[data-rewind-index]')];
      const matches = rows.filter(item => (item.querySelector('.cl-rewind-option-label') || {}).textContent === label);
      const selected = rows.findIndex(item => item.getAttribute('aria-selected') === 'true');
      if (matches.length !== 1 || selected < 0) return;
      const target = rows.indexOf(matches[0]);
      if (target === selected) {
        if (step === 0) await sendCliKey('Enter');
        return;
      }
      if (!await sendCliKey(target < selected ? 'Up' : 'Down')) return;
    }
    toast('选项较多，请继续使用方向键定位', true);
  }

  async function navigateRewindToIndex(targetIndex) {
    const target = Number(targetIndex);
    if (
      !Number.isInteger(target)
      || target < 0
      || target >= rewindChoiceCandidates.length
      || target === rewindSelectedIndex
    ) return;
    const direction = target < rewindSelectedIndex ? 'Left' : 'Right';
    while (
      escNavOpen
      && escSurfaceMode === 'rewind'
      && !escKeyBusy
      && rewindSelectedIndex !== target
    ) {
      const previousIndex = rewindSelectedIndex;
      await navigateRewindSelection(direction);
      if (rewindSelectedIndex === previousIndex) break;
    }
  }

  async function confirmRewindSelection() {
    if (
      !claudeTarget
      || !escNavOpen
      || escSurfaceMode !== 'rewind'
      || escKeyBusy
      || !rewindSelectionResolved
      || !Number.isInteger(rewindPreparedRevision)
      || !rewindPreparedScreenToken
      || !rewindPreparedStyleScreenToken
      || !rewindTranscriptEpoch
    ) return;
    const paneId = String(claudeTarget.id || '');
    if (!rewindPreparedForExecution) {
      resetEscConfirm();
      setCliKeysBusy(false);
      setEscPreview(
        '终端画面已经变化或尚未核对。请取消后重新打开回退选择。',
        '确认已禁用',
      );
      toast('回退执行基准已失效，请取消后重新打开', true);
      return;
    }
    const selectedCandidateBeforeRefresh = rewindChoiceCandidates[rewindSelectedIndex] || null;
    if (
      selectedCandidateBeforeRefresh
      && Number(selectedCandidateBeforeRefresh.historyIndex) === 0
      && rewindTranscriptEpoch.hasMoreBefore
    ) {
      resetEscConfirm();
      await loadOlderRewindCandidates();
      setEscPreview(
        '该回退点之前仍有对话。已尝试补充更早提问，请核对列表后再次确定。',
        '需要更早上下文',
      );
      return;
    }
    if (rewindConfirmIntent(Date.now(), escArmedUntil) === 'arm') {
      armEscConfirm();
      return;
    }
    const surfaceGeneration = escSurfaceOperationGeneration;
    const ownsSurface = () => escSurfaceDismissOwnsCurrent(
      paneId,
      surfaceGeneration,
      String((claudeTarget && claudeTarget.id) || ''),
      escSurfaceOwnerPaneId,
      escSurfaceOperationGeneration,
    );
    const boundEpoch = rewindTranscriptEpoch;
    const selectedCandidateRaw = rewindChoiceCandidates[rewindSelectedIndex] || null;
    const previousSession = String((boundEpoch && boundEpoch.sessionId) || '');
    if (
      !selectedCandidateRaw
      || !selectedCandidateRaw.receipt
      || !previousSession
      || rewindTranscriptDirty
    ) {
      toast('当前回退位置或会话状态无法确认，请刷新后重试', true);
      return;
    }
    resetEscConfirm();
    stopEscPreview();
    setCliKeysBusy(true);
    let fresh;
    try {
      fresh = await fetchFreshRewindTranscript(paneId, 8000);
    } catch (error) {
      if (ownsSurface()) {
        invalidateRewindPreparation(
          '确认前无法读取最新对话版本。本次未发送任何按键，请取消后重试。',
        );
        toast(error.message || '读取最新对话失败', true);
      }
      return;
    }
    if (!ownsSurface()) return;
    const canonicalEpochMatches = !!(
      fresh
      && rewindTranscriptEpochMatches(boundEpoch, fresh.data)
    );
    if (
      rewindTranscriptDirty
      || rewindTranscriptEpoch !== boundEpoch
      || !rewindPreparationSurvivesObservation(true, {
        canonicalEpochMatches: canonicalEpochMatches,
      })
    ) {
      invalidateRewindPreparation(
        'Codex 对话已经变化。本次未发送任何按键，请取消后重新打开回退选择。',
      );
      toast('对话已变化，未执行回退', true);
      return;
    }
    const selectedCandidate = {
      ...selectedCandidateRaw,
      canonicalHistoryIndex: selectedCandidateRaw.historyIndex,
      historyIndex: selectedCandidateRaw.historyIndex,
      historyTruncated: boundEpoch.truncated === true,
      firstPromptReset: (
        !boundEpoch.truncated
        && Number(selectedCandidateRaw.historyIndex) === 0
      ),
    };
    rewindAtomicWriteInFlight = true;
    rewindPreparedForExecution = false;
    setCliKeysBusy(true);
    const branchWait = beginRewindBranchWait(
      paneId,
      previousSession,
      selectedCandidate,
      boundEpoch.rewindPoints,
    );
    if (!branchWait) {
      rewindAtomicWriteInFlight = false;
      rewindPreparedForExecution = false;
      setCliKeysBusy(false);
      invalidateRewindPreparation(
        '无法持久化当前会话的原生回退历史。本次未发送任何按键，请取消后重试。',
      );
      toast('原生回退历史不完整，未执行回退', true);
      return;
    }
    const activeRecord = markRewindMenuActive(paneId, currentBackend());
    // Once the atomic write starts, a lost response could mean any prefix of
    // open/select/confirm was consumed. Persist a possible native-menu marker
    // and never reuse the prior empty-composer CAS.
    if (activeRecord) {
      activeRecord.nativeAnchorKnown = false;
      activeRecord.nativeAnchorFromEnd = null;
    }
    persistRewindState();
    try {
      await rtFetch('/panes/' + encodeURIComponent(paneId) + '/rewind', {
        method: 'POST',
        body: JSON.stringify({
          // The server resolves this canonical receipt to the current native
          // Left-key distance while holding the pane write lock.
          selected_rewind_receipt: selectedCandidate.receipt,
          expected_session_id: boundEpoch.sessionId,
          expected_session_meta_id: boundEpoch.sessionMetaId,
          expected_forked_from_session: boundEpoch.forkedFromSession,
          expected_user_turn_cursor: boundEpoch.userTurnCursor,
        }),
      });
      rewindAtomicWriteInFlight = false;
      clearRewindMenuActive(paneId);
      if (ownsSurface()) {
        escRemoteMenuOpen = false;
        hideEscNav(paneId, surfaceGeneration);
        showBanner('Codex 已接收，正在创建回退分支。确认成功前不会清空网页对话。', false);
      }
      setTimeout(() => loadSnapshot({ revalidate: true }).catch(() => {}), 500);
    } catch (e) {
      rewindAtomicWriteInFlight = false;
      const definitive = isDefinitiveSendFailure(e) || e.code === 'stale_cli_choice';
      if (definitive) {
        clearRewindMenuActive(paneId);
        if (rewindBranchPendingByPane.get(paneId) === branchWait) {
          rewindBranchPendingByPane.delete(paneId);
        }
        persistRewindState();
        if (ownsSurface()) {
          escRemoteMenuOpen = false;
          syncRewindComposerUi();
          toast(e.message || '执行回退失败', true);
          hideEscNav(paneId, surfaceGeneration);
          showBanner('终端画面已变化，本次未执行回退；请重新打开回退选择。', true);
        }
      } else {
        if (rewindBranchPendingByPane.get(paneId) === branchWait) {
          branchWait.uncertain = true;
          persistRewindState();
        }
        if (ownsSurface()) {
          escRemoteMenuOpen = false;
          hideEscNav(paneId, surfaceGeneration);
          showBanner(
            '回退确认的发送结果未知，已锁定输入与队列并继续核验，请勿重复操作。',
            true
          );
        }
      }
    } finally {
      if (escNavOpen && ownsSurface()) {
        setCliKeysBusy(false);
      }
    }
  }

  // ── Queue ──────────────────────────────────────────────
  function queueStatusLabel(status) {
    const map = {
      idle: '等待启动', running: '执行中', paused: '已暂停', summarizing: '总结中',
      finished: '已完成', summary_failed: '总日志失败', infrastructure_blocked: '基础设施阻塞',
    };
    return map[status] || (status || '未创建');
  }

  function queueItemStatusLabel(status) {
    const map = {
      waiting: '等待中 · 可删除',
      sending: '正在发送 · 不可删除',
      running: '执行中 · 不可删除',
      completed: '已完成',
      failed: '失败',
      skipped: '已跳过',
      needs_review: '需要检查',
    };
    return map[String(status || '')] || String(status || '等待中');
  }

  function queueDisplayLabel(queue) {
    if (queue && ['paused', 'summary_failed', 'infrastructure_blocked', 'finished'].includes(queue.status)) {
      return queueStatusLabel(queue.status);
    }
    if (queue && queue.waiting_for_current_turn) return '等待当前任务完成';
    return queueStatusLabel(queue && queue.status);
  }

  function setQueueOpen(open) {
    if (open && escNavOpen) dismissEscNav();
    queueOpen = !!open;
    if (herdrClaudeEls.queuePanel) herdrClaudeEls.queuePanel.classList.toggle('show', queueOpen);
    if (herdrClaudeEls.composer) herdrClaudeEls.composer.classList.toggle('queue-open', queueOpen);
    if (queueOpen) {
      renderQueueDrafts();
      refreshQueue(true).catch(() => {});
      startQueuePoll();
    } else {
      stopQueuePoll();
    }
  }

  function closeComposerAuxiliaryPanels(event) {
    const hadQueue = queueOpen;
    const hadCli = escNavOpen;
    if (hadQueue) setQueueOpen(false);
    if (hadCli) {
      if (event && typeof event.preventDefault === 'function') event.preventDefault();
      dismissEscNav();
    }
    return hadQueue || hadCli;
  }

  function startQueuePoll() {
    stopQueuePoll();
    queuePollTimer = setInterval(() => {
      if (!queueOpen || document.hidden) return;
      refreshQueue(true).catch(() => {});
    }, 4000);
  }

  function stopQueuePoll() {
    if (queuePollTimer) {
      clearInterval(queuePollTimer);
      queuePollTimer = 0;
    }
  }

  function createQueueDraftId() {
    queueDraftIdSeq += 1;
    return 'qd_' + Date.now().toString(36) + '_' + queueDraftIdSeq.toString(36);
  }

  function normalizeQueueDraft(d) {
    const source = d && typeof d === 'object' && !Array.isArray(d) ? d : null;
    let id = String((source && source.id) || '').trim();
    if (!id) {
      id = createQueueDraftId();
      if (source) source.id = id;
    }
    return {
      id: id,
      text: String(source ? (source.text != null ? source.text : '') : (d != null ? d : '')),
      images: source && Array.isArray(source.images) ? source.images.slice() : [],
    };
  }

  function createQueueDraft() {
    return normalizeQueueDraft({ text: '', images: [] });
  }

  function findQueueDraftIndexById(drafts, draftId) {
    const id = String(draftId || '');
    return (Array.isArray(drafts) ? drafts : []).findIndex((draft) =>
      String((draft && draft.id) || '') === id
    );
  }

  function ensureQueueDraftsShape() {
    if (!Array.isArray(queueDrafts) || !queueDrafts.length) {
      queueDrafts = [createQueueDraft()];
      return;
    }
    queueDrafts = queueDrafts.map(normalizeQueueDraft);
  }

  function renderQueueDraftImages(host, draftId) {
    if (!host) return;
    host.innerHTML = '';
    const draftIdx = findQueueDraftIndexById(queueDrafts, draftId);
    if (draftIdx < 0) return;
    const draft = normalizeQueueDraft(queueDrafts[draftIdx]);
    const items = draft.images || [];
    host.classList.toggle('show', items.length > 0);
    items.forEach((att, imgIdx) => {
      const chip = document.createElement('div');
      chip.className = 'cl-attach-chip cl-queue-attach-chip';
      chip.title = att.path || att.name || '截图';
      const img = document.createElement('img');
      img.className = 'cl-attach-thumb';
      img.alt = '截图 ' + (imgIdx + 1);
      if (att.previewUrl) img.src = att.previewUrl;
      const name = document.createElement('span');
      name.className = 'cl-attach-name';
      name.textContent = '截图 ' + (imgIdx + 1);
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'cl-attach-remove';
      remove.textContent = '×';
      remove.title = '移除截图';
      remove.addEventListener('click', () => {
        const liveIdx = findQueueDraftIndexById(queueDrafts, draftId);
        if (liveIdx < 0) return;
        const d = normalizeQueueDraft(queueDrafts[liveIdx]);
        const gone = (d.images || []).splice(imgIdx, 1)[0];
        revokeAttachmentPreview(gone);
        queueDrafts[liveIdx] = d;
        renderQueueDrafts();
        touchCurrentPaneDraft();
      });
      chip.appendChild(img);
      chip.appendChild(name);
      chip.appendChild(remove);
      host.appendChild(chip);
    });
  }

  async function handleQueueImageUpload(files, draftId) {
    if (!files || !files.length) return;
    if (!claudeTarget) {
      toast('请先选择 Agent 再上传截图', true);
      return;
    }
    const uploadPaneId = String(claudeTarget.id || '');
    const initialState = capturePaneDraft(uploadPaneId) || emptyPaneDraft();
    ensureQueueDraftsShape();
    const draftIdx = findQueueDraftIndexById(queueDrafts, draftId);
    if (draftIdx < 0) return;
    const draft = normalizeQueueDraft(queueDrafts[draftIdx]);
    const room = Math.max(0, MAX_ATTACHMENTS - (draft.images || []).length);
    const batch = Array.from(files).slice(0, room);
    if (!batch.length) {
      toast('每个任务最多附加 ' + MAX_ATTACHMENTS + ' 张图', true);
      return;
    }
    try {
      const uploaded = [];
      for (let i = 0; i < batch.length; i++) {
        const info = await uploadScreenshotFile(batch[i], i + 1, uploadPaneId);
        uploaded.push({
          id: 'qatt_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7),
          name: info.name,
          path: info.path || info.abs_path,
          abs_path: info.abs_path || info.path,
          rel_path: info.rel_path || '',
          previewUrl: info.previewUrl,
          mime: info.mime,
        });
      }
      const stillCurrent = composerPaneId === uploadPaneId
        && String((claudeTarget && claudeTarget.id) || '') === uploadPaneId;
      if (stillCurrent) {
        const liveIdx = findQueueDraftIndexById(queueDrafts, draftId);
        if (liveIdx < 0) {
          uploaded.forEach(revokeAttachmentPreview);
          toast('原队列任务已删除，截图未附加', true);
          return;
        }
        const liveDraft = normalizeQueueDraft(queueDrafts[liveIdx]);
        liveDraft.images.push(...uploaded);
        liveDraft.text = ensureScreenshotPromptText(liveDraft.text);
        queueDrafts[liveIdx] = liveDraft;
        renderQueueDrafts();
        touchCurrentPaneDraft();
      } else {
        ensurePaneDraftsLoaded();
        const state = normalizeRuntimePaneDraft(paneDrafts.get(uploadPaneId) || initialState);
        const targetIdx = findQueueDraftIndexById(state.queueDrafts, draftId);
        if (targetIdx < 0) {
          uploaded.forEach(revokeAttachmentPreview);
          toast('原队列任务已删除，截图未附加', true);
          return;
        }
        const targetDraft = state.queueDrafts[targetIdx];
        targetDraft.images = targetDraft.images.concat(uploaded);
        targetDraft.text = ensureScreenshotPromptText(targetDraft.text);
        savePaneDraftState(uploadPaneId, state);
      }
      toast('队列任务已附加 ' + batch.length + ' 张截图');
    } catch (e) {
      toast(e.message || '截图上传失败', true);
    }
  }

  function renderQueueDrafts() {
    const host = herdrClaudeEls.queueDrafts;
    if (!host) return;
    ensureQueueDraftsShape();
    host.innerHTML = '';
    queueDrafts.forEach((raw, idx) => {
      const draft = normalizeQueueDraft(raw);
      queueDrafts[idx] = draft;
      const draftId = draft.id;
      const row = document.createElement('div');
      row.className = 'cl-queue-draft';
      row.dataset.draftId = draftId;
      const no = document.createElement('div');
      no.className = 'cl-queue-draft-no';
      no.textContent = String(idx + 1);
      const body = document.createElement('div');
      body.className = 'cl-queue-draft-body';
      const thumbs = document.createElement('div');
      thumbs.className = 'cl-attachments cl-queue-draft-thumbs';
      renderQueueDraftImages(thumbs, draftId);
      const ta = document.createElement('textarea');
      ta.value = draft.text || '';
      ta.placeholder = '第 ' + (idx + 1) + ' 个任务（可粘贴图片）';
      bindImeCompositionState(ta, { active: false, endedAt: 0 }, () => {
        touchCurrentPaneQueueDraftText(draftId, ta.value);
      });
      ta.addEventListener('input', () => {
        const liveIdx = findQueueDraftIndexById(queueDrafts, draftId);
        if (liveIdx < 0) return;
        queueDrafts[liveIdx] = normalizeQueueDraft(queueDrafts[liveIdx]);
        queueDrafts[liveIdx].text = ta.value;
        updateQueueBadgeOnly();
        touchCurrentPaneQueueDraftText(draftId, ta.value);
      });
      ta.addEventListener('blur', () => {
        touchCurrentPaneQueueDraftText(draftId, ta.value);
        flushPaneDrafts();
      });
      ta.addEventListener('paste', async (e) => {
        const files = clipboardImageFilesFromData(e.clipboardData || window.clipboardData);
        if (!files.length) return;
        e.preventDefault();
        await handleQueueImageUpload(files, draftId);
      });
      body.appendChild(thumbs);
      body.appendChild(ta);
      const tools = document.createElement('div');
      tools.className = 'cl-queue-draft-tools';
      const imgBtn = document.createElement('label');
      imgBtn.className = 'cl-queue-draft-img';
      imgBtn.title = '添加图片';
      imgBtn.innerHTML = '<span aria-hidden="true">🖼</span><input type="file" accept="image/*" multiple hidden />';
      const fileInput = imgBtn.querySelector('input');
      fileInput.addEventListener('change', async () => {
        const files = Array.from(fileInput.files || []);
        fileInput.value = '';
        if (files.length) await handleQueueImageUpload(files, draftId);
      });
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'cl-queue-draft-remove';
      remove.textContent = '删';
      remove.disabled = queueDrafts.length <= 1;
      remove.addEventListener('click', () => {
        const liveIdx = findQueueDraftIndexById(queueDrafts, draftId);
        if (liveIdx < 0) return;
        const gone = normalizeQueueDraft(queueDrafts[liveIdx]);
        (gone.images || []).forEach(revokeAttachmentPreview);
        queueDrafts.splice(liveIdx, 1);
        if (!queueDrafts.length) queueDrafts = [createQueueDraft()];
        renderQueueDrafts();
        touchCurrentPaneDraft();
      });
      tools.appendChild(imgBtn);
      tools.appendChild(remove);
      row.appendChild(no);
      row.appendChild(body);
      row.appendChild(tools);
      host.appendChild(row);
    });
    // Keep icon badge in sync with draft count when queue is idle
    updateQueueBadgeOnly();
  }

  function updateQueueBadgeOnly() {
    if (!herdrClaudeEls.queueBadge) return;
    const c = (queueData && queueData.counts) || {};
    let n = (c.waiting || 0) + (c.running || 0);
    if (n <= 0) {
      try {
        ensureQueueDraftsShape();
        n = (queueDrafts || []).filter((d) => {
          const x = normalizeQueueDraft(d);
          return !!(String(x.text || '').trim() || (x.images && x.images.length));
        }).length;
      } catch (_) {
        n = 0;
      }
    }
    const label = n > 99 ? '99+' : (n > 0 ? String(n) : '');
    herdrClaudeEls.queueBadge.textContent = label;
    herdrClaudeEls.queueBadge.classList.toggle('show', n > 0);
    herdrClaudeEls.queueBadge.setAttribute('aria-hidden', n > 0 ? 'false' : 'true');
    // Emphasize queue icon when there are drafts / active items
    if (herdrClaudeEls.queueBtn) {
      herdrClaudeEls.queueBtn.classList.toggle('has-items', n > 0);
      herdrClaudeEls.queueBtn.setAttribute('data-count', n > 0 ? String(n) : '0');
    }
  }

  function collectQueueDraftTasks() {
    ensureQueueDraftsShape();
    // Sync textarea values from DOM if present
    const host = herdrClaudeEls.queueDrafts;
    if (host) {
      const rows = host.querySelectorAll('.cl-queue-draft');
      rows.forEach((row) => {
        const ta = row.querySelector('textarea');
        if (!ta) return;
        const draftIdx = findQueueDraftIndexById(queueDrafts, row.dataset.draftId);
        if (draftIdx < 0) return;
        queueDrafts[draftIdx] = normalizeQueueDraft(queueDrafts[draftIdx]);
        queueDrafts[draftIdx].text = ta.value;
      });
    }
    return (queueDrafts || [])
      .map((d) => {
        const n = normalizeQueueDraft(d);
        return buildSendText(n.text, n.images);
      })
      .map((t) => String(t || '').trim())
      .filter(Boolean);
  }

  async function deleteWaitingQueueItem(item) {
    if (
      queueBusy
      || !claudeTarget
      || !queueData
      || !queueData.id
      || !item
      || item.status !== 'waiting'
    ) return;
    const paneId = String(claudeTarget.id || '');
    const queueId = String(queueData.id || '');
    const itemId = String(item.id || '');
    const preview = String(item.raw_text || '').trim().replace(/\s+/g, ' ').slice(0, 90);
    const confirmed = await showConfirmDialog({
      title: '删除排队任务',
      message: '只会删除尚未开始的任务：\n' + (preview || ('任务 #' + item.position)),
      okText: '删除',
      danger: true,
    });
    if (!confirmed) return;
    if (
      !claudeTarget
      || String(claudeTarget.id || '') !== paneId
      || !queueData
      || String(queueData.id || '') !== queueId
    ) {
      toast('当前 Agent 已切换，未删除任务', true);
      return;
    }
    queueBusy = true;
    renderQueue();
    try {
      const body = await apiFetch(
        '/term/queue/' + encodeURIComponent(queueId)
          + '/items/' + encodeURIComponent(itemId),
        { method: 'DELETE' }
      );
      if (
        claudeTarget
        && String(claudeTarget.id || '') === paneId
        && queueData
        && String(queueData.id || '') === queueId
      ) {
        queueData = body && body.queue ? body.queue : queueData;
      }
      toast('已删除排队任务');
      await refreshQueue(true);
    } catch (error) {
      await refreshQueue(true);
      toast(
        Number(error && error.status) === 409
          ? '任务已经开始，不能删除'
          : ('删除失败: ' + ((error && error.message) || 'Network Error')),
        true
      );
    } finally {
      queueBusy = false;
      renderQueue();
    }
  }

  async function moveWaitingQueueItem(item, delta) {
    if (queueBusy || !queueData || !claudeTarget || item.status !== 'waiting') return;
    const paneId = claudeTarget.id;
    const queueId = queueData.id;
    const expected = queueData.items.filter(row => row.status === 'waiting').map(row => row.id);
    const order = expected.slice();
    const index = order.indexOf(item.id);
    if (index < 0 || index + delta < 0 || index + delta >= order.length) return;
    [order[index], order[index + delta]] = [order[index + delta], order[index]];
    queueBusy = true;
    renderQueue();
    try {
      const body = await apiFetch('/term/queue/' + encodeURIComponent(queueId) + '/order', {
        method: 'PATCH', body: JSON.stringify({ item_ids: order, expected_order: expected }),
      });
      if (claudeTarget && claudeTarget.id === paneId) queueData = body.queue;
    } catch (error) {
      toast(Number(error.status) === 409 ? '任务状态已变化，请刷新后调整顺序' : '排序失败：' + error.message, true);
    } finally {
      queueBusy = false;
      await refreshQueue(true);
      renderQueue();
    }
  }

  function renderQueue() {
    const q = queueData;
    if (herdrClaudeEls.queueState) {
      herdrClaudeEls.queueState.textContent = q ? queueDisplayLabel(q) : '无队列';
    }
    if (herdrClaudeEls.queueSummary) {
      if (!q) herdrClaudeEls.queueSummary.textContent = '队列空闲';
      else {
        const c = q.counts || {};
        herdrClaudeEls.queueSummary.textContent =
          queueDisplayLabel(q) + ' · 待' + (c.waiting || 0) + ' 跑' + (c.running || 0) + ' 完' + (c.done || 0);
      }
    }
    if (herdrClaudeEls.queueBadge) {
      const c = (q && q.counts) || {};
      let n = (c.waiting || 0) + (c.running || 0);
      // Idle queue: show draft task count so "added tasks" are visible on the icon
      if (n <= 0) {
        try {
          ensureQueueDraftsShape();
          n = (queueDrafts || []).filter((d) => {
            const x = normalizeQueueDraft(d);
            return !!(String(x.text || '').trim() || (x.images && x.images.length));
          }).length;
        } catch (_) {
          n = 0;
        }
      }
      const label = n > 99 ? '99+' : (n > 0 ? String(n) : '');
      herdrClaudeEls.queueBadge.textContent = label;
      herdrClaudeEls.queueBadge.classList.toggle('show', n > 0);
      herdrClaudeEls.queueBadge.setAttribute('aria-hidden', n > 0 ? 'false' : 'true');
      if (herdrClaudeEls.queueBtn) {
        const base = supportsAutomaticQueue() ? '简单队列：任务依次执行，关闭网页后继续；待执行任务可调整顺序' : 'Core 任务请手动发送';
        herdrClaudeEls.queueBtn.title = n > 0 ? (base + ' · ' + n + ' 项') : base;
        herdrClaudeEls.queueBtn.setAttribute(
          'aria-label',
          n > 0 ? ('预输入队列，' + n + ' 项') : '预输入队列'
        );
      }
    }
    if (herdrClaudeEls.queueItems) {
      herdrClaudeEls.queueItems.innerHTML = '';
      const queueItems = (q && q.items) || [];
      if (!queueItems.length) {
        const empty = document.createElement('div');
        empty.className = 'cl-queue-empty';
        empty.textContent = '暂无已提交任务';
        herdrClaudeEls.queueItems.appendChild(empty);
      }
      queueItems.forEach((it) => {
        const row = document.createElement('div');
        row.className = 'cl-queue-item ' + String(it.status || '');
        if (it.long_running) row.classList.add('long-running');
        if (it.stale_running) row.classList.add('stale-running');
        const position = document.createElement('div');
        position.className = 'cl-queue-pos';
        position.textContent = String(it.position || '');
        const main = document.createElement('div');
        main.className = 'cl-queue-main';
        const text = document.createElement('div');
        text.className = 'cl-queue-text';
        text.textContent = String(it.raw_text || '');
        const meta = document.createElement('div');
        meta.className = 'cl-queue-meta';
        meta.textContent = queueItemStatusLabel(it.status);
        main.appendChild(text);
        main.appendChild(meta);
        const actions = document.createElement('div');
        actions.className = 'cl-queue-item-actions';
        if (queueItemCanDelete(q, it)) {
          const waiting = queueItems.filter(item => item.status === 'waiting');
          const index = waiting.findIndex(item => item.id === it.id);
          [['上移', -1], ['下移', 1]].forEach(([label, delta]) => {
            const move = document.createElement('button');
            move.type = 'button';
            move.className = 'cl-queue-item-action';
            move.textContent = label;
            move.setAttribute('aria-label', label + '任务 ' + it.position);
            move.disabled = queueBusy || index + delta < 0 || index + delta >= waiting.length;
            move.addEventListener('click', () => moveWaitingQueueItem(it, delta));
            actions.appendChild(move);
          });
          const remove = document.createElement('button');
          remove.type = 'button';
          remove.className = 'cl-queue-item-action danger';
          remove.textContent = '删除';
          remove.title = '删除尚未开始的任务';
          remove.setAttribute('aria-label', '删除排队任务 ' + String(it.position || ''));
          remove.disabled = queueBusy;
          remove.addEventListener('click', () => deleteWaitingQueueItem(it));
          actions.appendChild(remove);
        }
        row.appendChild(position);
        row.appendChild(main);
        row.appendChild(actions);
        herdrClaudeEls.queueItems.appendChild(row);
      });
    }
    if (herdrClaudeEls.queueLog) {
      herdrClaudeEls.queueLog.innerHTML = '';
      queueEvents.slice(-12).forEach((ev) => {
        const row = document.createElement('div');
        row.className = 'cl-queue-log-row';
        row.textContent = (ev.created_at || '').slice(11, 19) + ' ' + (ev.type || '');
        herdrClaudeEls.queueLog.appendChild(row);
      });
    }
    if (herdrClaudeEls.queueDiagnostics) {
      herdrClaudeEls.queueDiagnostics.hidden = queueEvents.length === 0;
      if (!queueEvents.length) herdrClaudeEls.queueDiagnostics.open = false;
    }
    const backend = currentBackend();
    const rewindWriteLocked = hasBlockingRewindWrite(
      String((claudeTarget && claudeTarget.id) || '')
    );
    if (herdrClaudeEls.queueSubmitSimple) {
      herdrClaudeEls.queueSubmitSimple.disabled = queueBusy || rewindWriteLocked || !supportsAutomaticQueue();
    }
    if (herdrClaudeEls.queueCurrent) {
      herdrClaudeEls.queueCurrent.disabled = queueBusy || !supportsAutomaticQueue() || rewindWriteLocked;
    }
    if (herdrClaudeEls.queuePause) herdrClaudeEls.queuePause.disabled = queueBusy || !q || q.status !== 'running';
    if (herdrClaudeEls.queueResume) {
      herdrClaudeEls.queueResume.disabled = queueBusy || rewindWriteLocked || !q || q.status !== 'paused';
    }
    if (herdrClaudeEls.queueNew) herdrClaudeEls.queueNew.disabled = queueBusy;
  }

  var queueRefreshFlights = new Map();
  function refreshQueue(silent) {
    if (!supportsAutomaticQueue()) {
      queueRequestSeq++;
      queueData = null;
      queueEvents = [];
      renderQueue();
      return Promise.resolve(null);
    }
    const paneId = String((claudeTarget && claudeTarget.id) || '');
    if (queueRefreshFlights.has(paneId)) return queueRefreshFlights.get(paneId);
    const flight = fetchQueueState(silent).finally(() => queueRefreshFlights.delete(paneId));
    queueRefreshFlights.set(paneId, flight);
    return flight;
  }

  async function fetchQueueState(silent) {
    if (!claudeTarget) {
      queueData = null;
      renderQueue();
      return null;
    }
    const paneId = String(claudeTarget.id || '');
    const requestSeq = ++queueRequestSeq;
    try {
      const body = await apiFetch('/term/queue?pane_id=' + encodeURIComponent(paneId));
      if (!isCurrentQueueResponse(paneId, requestSeq)) return null;
      queueData = body && body.queue ? body.queue : null;
      renderQueue();
      if (queueData && queueData.id) {
        try {
          const ev = await apiFetch('/term/queue/' + encodeURIComponent(queueData.id) + '/events?limit=30');
          if (!isCurrentQueueResponse(paneId, requestSeq)) return null;
          queueEvents = (ev && ev.events) || [];
          renderQueue();
        } catch (_) {}
      } else {
        queueEvents = [];
      }
      return queueData;
    } catch (e) {
      if (!isCurrentQueueResponse(paneId, requestSeq)) return null;
      if (!silent) toast('队列刷新失败: ' + (e.message || 'Network Error'), true);
      if (herdrClaudeEls.queueState) herdrClaudeEls.queueState.textContent = '加载失败';
      return null;
    }
  }

  async function submitQueue(mode) {
    if (!supportsAutomaticQueue() || queueBusy) return;
    const paneId = String(claudeTarget.id || '');
    if (blockWriteDuringRewind(paneId)) return;
    const backend = currentBackend();
    mode = 'simple';
    const items = collectQueueDraftTasks();
    if (!items.length) {
      toast('请先在队列里输入至少一个任务', true);
      return;
    }
    const state = capturePaneDraft(paneId) || emptyPaneDraft();
    flushPaneDrafts();
    const queueSignature = JSON.stringify(state.queueDrafts.map(normalizePersistedPaneDraftQueue));
    queueBusy = true;
    renderQueue();
    const preparedItems = [];
    let queueRequestStarted = false;
    try {
      for (const item of items) {
        preparedItems.push(await preparePromptPayload(
          item,
          uploadLargePromptText,
          removeStagedPromptFile,
        ));
      }
      queueRequestStarted = true;
      const body = await apiFetch('/term/queue', {
        method: 'POST',
        body: JSON.stringify({
          pane_id: paneId,
          items: preparedItems.map(item => item.payload),
          start: true,
          mode,
        }),
      });
      if (String((claudeTarget && claudeTarget.id) || '') === paneId) {
        queueData = body && body.queue ? body.queue : null;
      }
      clearPaneQueueDrafts(paneId, queueSignature);
      flushPaneDrafts();
      if (String((claudeTarget && claudeTarget.id) || '') === paneId) setQueueOpen(true);
      toast('简单队列已开始 · ' + items.length + ' 个任务');
      if (String((claudeTarget && claudeTarget.id) || '') === paneId) await refreshQueue(true);
    } catch (e) {
      if (!queueRequestStarted || isDefinitiveSendFailure(e)) {
        await discardStagedPromptPayloads(preparedItems, removeStagedPromptFile);
      }
      toast('队列写入失败: ' + (e.message || 'Network Error'), true);
    } finally {
      queueBusy = false;
      renderQueue();
    }
  }

  async function enqueueComposerAsSimpleTask() {
    if (!claudeTarget || queueBusy) return;
    const paneId = String(claudeTarget.id || '');
    if (!paneId) return;
    if (blockWriteDuringRewind(paneId)) return;
    const draft = capturePaneDraft(paneId) || emptyPaneDraft();
    flushPaneDrafts();
    const composerSignature = paneComposerContentSignature(draft);
    let payload = String(buildSendText(draft.text, draft.attachments) || '').replace(/\s+$/g, '');
    if (!payload.trim()) {
      toast('请先输入任务或附加图片', true);
      return;
    }
    queueBusy = true;
    renderQueue();
    let preparedPayload = null;
    let queueRequestStarted = false;
    try {
      preparedPayload = await preparePromptPayload(
        payload,
        uploadLargePromptText,
        removeStagedPromptFile,
      );
      payload = preparedPayload.payload;
      queueRequestStarted = true;
      const body = await apiFetch('/term/queue', {
        method: 'POST',
        body: JSON.stringify({ pane_id: paneId, items: [payload], start: true, mode: 'simple' }),
      });
      clearComposerDraft(paneId, composerSignature);
      flushPaneDrafts();
      if (String((claudeTarget && claudeTarget.id) || '') === paneId) {
        queueData = body && body.queue ? body.queue : null;
        renderQueue();
      }
      const queued = body && body.queue;
      toast(preparedPayload.staged
        ? '超长内容已保存为文本文件并加入简单队列'
        : (queued && queued.waiting_for_current_turn
          ? '已加入简单队列，等待当前任务完成'
          : '已加入简单队列'));
      if (String((claudeTarget && claudeTarget.id) || '') === paneId) refreshQueue(true).catch(() => {});
    } catch (error) {
      if (!queueRequestStarted || isDefinitiveSendFailure(error)) {
        await discardStagedPromptPayload(preparedPayload, removeStagedPromptFile);
      }
      toast('加入队列失败: ' + ((error && error.message) || 'Network Error'), true);
    } finally {
      queueBusy = false;
      renderQueue();
    }
  }

  async function resetQueue() {
    if (!claudeTarget || queueBusy) return;
    queueBusy = true;
    renderQueue();
    try {
      await apiFetch('/term/queue/reset', {
        method: 'POST',
        body: JSON.stringify({ pane_id: claudeTarget.id }),
      });
      queueData = null;
      queueEvents = [];
      renderQueue();
      toast('已清掉旧队列状态');
    } catch (e) {
      toast('新建队列失败: ' + (e.message || 'Network Error'), true);
    } finally {
      queueBusy = false;
      renderQueue();
    }
  }

  async function pauseQueue() {
    if (!queueData || !queueData.id || queueBusy) return;
    queueBusy = true;
    renderQueue();
    try {
      const body = await apiFetch('/term/queue/' + encodeURIComponent(queueData.id) + '/pause', { method: 'POST' });
      queueData = body && body.queue ? body.queue : queueData;
      toast('队列已暂停');
    } catch (e) {
      toast('暂停失败: ' + (e.message || 'Network Error'), true);
    } finally {
      queueBusy = false;
      renderQueue();
    }
  }

  async function resumeQueue() {
    if (!queueData || !queueData.id || queueBusy) return;
    if (blockWriteDuringRewind(String((claudeTarget && claudeTarget.id) || ''))) return;
    queueBusy = true;
    renderQueue();
    try {
      const body = await apiFetch('/term/queue/' + encodeURIComponent(queueData.id) + '/resume', { method: 'POST' });
      queueData = body && body.queue ? body.queue : queueData;
      toast('队列已继续');
    } catch (e) {
      toast('继续失败: ' + (e.message || 'Network Error'), true);
    } finally {
      queueBusy = false;
      renderQueue();
    }
  }

  let STUDY_ROOT = HERDR_SYSTEM_SHELL_CWD;
  let createDialogMode = 'agent';
  let createBusy = false;
  let createOperation = null;
  let createBrowseRel = 'repos';
  let createDirSort = 'mtime_desc'; // mtime_desc | mtime_asc | name_asc | name_desc
  let createDirFilter = ''; // client-side name/path filter for dir browser
  let createBrowseItemsCache = []; // last /ls dirs for current browse path
  let createResumeCommand = '';
  let createNewCommand = 'codex';
  let createSelectedHistoryId = '';
  let lastPickerSig = '';
  let lastLegacyPickerSig = '';
  let directoryBackendFilter = 'all';
  let directoryAgentsExpanded = false;
  let lastBottomSig = '';
  let lastWorkspaceHeaderSig = '';
  let lastWsTabsSig = '';
  let lastWsStatuslineSig = '';
  let lastTranscriptSig = '';
  let transcriptStickBottom = true;
  let transcriptScrollBound = false;

  directoryBackendFilter = readDirectoryBackendFilter();

  function absFromStudyRel(rel) {
    const clean = String(rel || '').replace(/^\/+/, '').replace(/\/+$/, '');
    return clean ? (STUDY_ROOT + '/' + clean) : STUDY_ROOT;
  }

  function relFromAbs(abs) {
    const value = String(abs || '');
    if (value === STUDY_ROOT) return '';
    if (value.startsWith(STUDY_ROOT + '/')) return value.slice(STUDY_ROOT.length + 1);
    return value.replace(/^\/+/, '');
  }

  function createDirectorySelection(rel, previousAbs, previousName) {
    const cleanRel = String(rel == null ? '' : rel).replace(/^\/+|\/+$/g, '');
    const abs = absFromStudyRel(cleanRel);
    const oldAbs = String(previousAbs || '').replace(/\/+$/g, '');
    const oldSuggested = oldAbs.split('/').filter(Boolean).pop() || 'workspace';
    const rootName = STUDY_ROOT.split('/').filter(Boolean).pop() || 'workspace';
    const nextSuggested = cleanRel.split('/').filter(Boolean).pop() || rootName;
    const currentName = String(previousName || '').trim();
    return {
      rel: cleanRel,
      abs: abs,
      name: (!currentName || currentName === oldSuggested) ? nextSuggested : currentName,
    };
  }

  function isCreateCwdAllowed(cwd, root) {
    const baseRoot = root !== undefined ? root : STUDY_ROOT;
    return workspaceCwdToFileApiRel(String(cwd || '').trim(), baseRoot) !== null;
  }

  function displayCreatePath(abs) {
    const value = String(abs || '').replace(/\/+$/g, '');
    const rootLabel = '~/' + (STUDY_ROOT.split('/').filter(Boolean).pop() || 'workspace');
    if (STUDY_ROOT && value === STUDY_ROOT) return rootLabel;
    if (STUDY_ROOT && value.startsWith(STUDY_ROOT + '/')) return rootLabel + '/' + value.slice(STUDY_ROOT.length + 1);
    return value || '-';
  }

  function syncCreateDirectorySelectionUi() {
    const selectedAbs = String((herdrClaudeEls.createCustom && herdrClaudeEls.createCustom.value) || '').trim();
    const selected = document.getElementById('cl-create-selected-path');
    if (selected) {
      selected.textContent = displayCreatePath(selectedAbs);
      selected.title = selectedAbs;
    }
    document.querySelectorAll('[data-create-rel]').forEach(button => {
      const candidate = absFromStudyRel(button.dataset.createRel || '');
      const active = candidate === selectedAbs;
      button.classList.toggle('is-selected', active);
      if (button.classList.contains('cl-create-suggestion')) {
        button.classList.toggle('selected', active);
      }
      if (button.classList.contains('herdr-create-use-current')) {
        button.textContent = (active ? '✓ 已选 · ' : '使用此目录 · ') + displayCreatePath(candidate);
      }
    });
  }

  function selectCreateDirectory(rel, options) {
    options = options || {};
    const previousAbs = String((herdrClaudeEls.createCustom && herdrClaudeEls.createCustom.value) || '');
    const nameInput = document.getElementById('herdr-create-name');
    const selection = createDirectorySelection(rel, previousAbs, nameInput && nameInput.value);
    if (herdrClaudeEls.createCustom) herdrClaudeEls.createCustom.value = selection.abs;
    if (nameInput && options.updateName !== false) nameInput.value = selection.name;
    createResumeCommand = '';
    createSelectedHistoryId = '';
    syncCreateDirectorySelectionUi();
    setCreateStatus('已选择 ' + displayCreatePath(selection.abs));
    loadHistorySessions();
    return selection;
  }

  function setCreateStatus(text, isError) {
    if (!herdrClaudeEls.createStatus) return;
    herdrClaudeEls.createStatus.textContent = text || '';
    herdrClaudeEls.createStatus.classList.toggle('show', !!text);
    herdrClaudeEls.createStatus.style.color = isError ? 'var(--red)' : 'var(--sub)';
  }

  function ensureCreateNameField() {
    let input = document.getElementById('herdr-create-name');
    if (input) return input;
    const body = herdrClaudeEls.createModal && herdrClaudeEls.createModal.querySelector('.cl-create-body');
    if (!body) return null;
    const row = document.createElement('div');
    row.id = 'herdr-create-name-row';
    row.className = 'herdr-create-name-row';
    row.innerHTML = '<div class="cl-create-section-label">显示名称</div><input id="herdr-create-name" type="text" maxlength="80" placeholder="例如 remote-fix" autocomplete="off">';
    // Prefer placing above the path input row.
    const pathRow = body.querySelector('.cl-create-path-row');
    if (pathRow && pathRow.parentElement) pathRow.parentElement.insertBefore(row, pathRow);
    else body.insertBefore(row, body.firstChild);
    return document.getElementById('herdr-create-name');
  }

  function renderBackendChips() {
    const list = herdrClaudeEls.createAgentList;
    if (!list) return;
    list.innerHTML = '';
    list.classList.add('herdr-backend-list');
    ['agy', 'codex', 'grok', 'kimi', 'opencode', 'claude', 'cursor'].forEach(name => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'herdr-backend-chip' + (createBackend === name ? ' is-active' : '');
      b.textContent = name;
      b.addEventListener('click', () => {
        createBackend = name;
        createResumeCommand = '';
        createNewCommand = backendNewCommand(name);
        createSelectedHistoryId = '';
        if (herdrClaudeEls.createCmd) herdrClaudeEls.createCmd.value = createNewCommand;
        if (herdrClaudeEls.createCommandPreview) herdrClaudeEls.createCommandPreview.textContent = createNewCommand;
        renderBackendChips();
        loadHistorySessions();
      });
      list.appendChild(b);
    });
  }

  function backendNewCommand(backend) {
    return {
      agy: 'agy',
      gemini: 'agy',
      codex: 'codex',
      claude: 'claude',
      grok: 'grok',
      cursor: 'cursor-agent --trust',
      kimi: 'kimi',
      opencode: 'opencode',
    }[String(backend || '').trim().toLowerCase()] || 'codex';
  }

  function sortDirItems(items) {
    const list = items.slice();
    list.sort((a, b) => {
      if (createDirSort === 'name_asc') return String(a.name).localeCompare(String(b.name), 'zh');
      if (createDirSort === 'name_desc') return String(b.name).localeCompare(String(a.name), 'zh');
      const am = Number(a.mtime_ts || 0);
      const bm = Number(b.mtime_ts || 0);
      if (createDirSort === 'mtime_asc') return am - bm;
      return bm - am; // mtime_desc default
    });
    return list;
  }

  async function loadHistorySessions() {
    const box = document.getElementById('cl-create-session-list');
    if (!box) return;
    if (createDialogMode !== 'agent') {
      box.innerHTML = '';
      return;
    }
    const cwd = (herdrClaudeEls.createCustom && herdrClaudeEls.createCustom.value || '').trim();
    if (!cwd.startsWith('/')) {
      box.innerHTML = '<div class="cl-create-session-empty">先选择工作目录，再看历史会话</div>';
      return;
    }
    box.innerHTML = '<div class="cl-create-session-empty">加载 ' + createBackend + ' 历史会话…</div>';
    const requestedBackend = createBackend;
    const requestedCwd = cwd;
    try {
      const url = HERDR_RT + '/history-sessions?backend=' + encodeURIComponent(requestedBackend)
        + '&cwd=' + encodeURIComponent(cwd) + '&limit=40';
      const r = await fetch(url, { credentials: 'same-origin', cache: 'no-store' });
      if (!r.ok) throw new Error('历史会话 HTTP ' + r.status);
      const data = await r.json();
      if (
        requestedBackend !== createBackend
        || requestedCwd !== String((herdrClaudeEls.createCustom && herdrClaudeEls.createCustom.value) || '').trim()
      ) return;
      createNewCommand = String(data.new_command || backendNewCommand(createBackend)).trim();
      const sessions = data.sessions || [];
      box.innerHTML = '';
      // new session option
      const fresh = document.createElement('button');
      fresh.type = 'button';
      fresh.className = 'cl-create-session' + (!createSelectedHistoryId ? ' selected' : '');
      fresh.innerHTML = '<span class="cs-index">新</span><span class="cs-main"><span class="cs-title">新建会话</span><span class="cs-meta">不恢复历史</span></span>';
      fresh.addEventListener('click', () => {
        createSelectedHistoryId = '';
        createResumeCommand = '';
        if (herdrClaudeEls.createCmd) herdrClaudeEls.createCmd.value = createNewCommand;
        if (herdrClaudeEls.createCommandPreview) herdrClaudeEls.createCommandPreview.textContent = createNewCommand;
        loadHistorySessions();
      });
      box.appendChild(fresh);
      if (!sessions.length) {
        const empty = document.createElement('div');
        empty.className = 'cl-create-session-empty';
        empty.textContent = '该目录暂无 ' + createBackend + ' 历史会话';
        box.appendChild(empty);
        return;
      }
      sessions.forEach((item, idx) => {
        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'cl-create-session' + (createSelectedHistoryId === item.session_id ? ' selected' : '');
        const when = item.mtime ? new Date(item.mtime * 1000).toLocaleString() : '';
        row.innerHTML = '<span class="cs-index"></span><span class="cs-main"><span class="cs-title"></span><span class="cs-meta"></span></span><span class="cs-time"></span>';
        row.querySelector('.cs-index').textContent = String(idx + 1);
        row.querySelector('.cs-title').textContent = item.title || item.session_id;
        row.querySelector('.cs-meta').textContent = item.resume_command || item.session_id;
        row.querySelector('.cs-time').textContent = when;
        row.addEventListener('click', () => {
          createSelectedHistoryId = item.session_id;
          createResumeCommand = item.resume_command || createNewCommand;
          if (herdrClaudeEls.createCmd) herdrClaudeEls.createCmd.value = createResumeCommand;
          if (herdrClaudeEls.createCommandPreview) herdrClaudeEls.createCommandPreview.textContent = createResumeCommand;
          loadHistorySessions();
          setCreateStatus('将恢复：' + (item.title || item.session_id));
        });
        box.appendChild(row);
      });
    } catch (e) {
      if (
        requestedBackend !== createBackend
        || requestedCwd !== String((herdrClaudeEls.createCustom && herdrClaudeEls.createCustom.value) || '').trim()
      ) return;
      box.innerHTML = '<div class="cl-create-session-empty"></div>';
      box.querySelector('div').textContent = e.message || '历史会话加载失败';
    }
  }

  function filterCreateDirItems(items, query) {
    const q = String(query || '').trim().toLowerCase();
    if (!q) return items.slice();
    // Support multi-token: "remote code" matches names containing both
    const tokens = q.split(/\s+/).filter(Boolean);
    return items.filter(item => {
      const name = String(item.name || '').toLowerCase();
      const rel = (createBrowseRel ? createBrowseRel + '/' + item.name : item.name).toLowerCase();
      const hay = name + ' ' + rel;
      return tokens.every(t => hay.includes(t));
    });
  }

  function renderCreateDirRows(listEl, items) {
    if (!listEl) return;
    listEl.innerHTML = '';
    if (!items.length) {
      const empty = document.createElement('div');
      empty.className = 'cl-create-session-empty';
      empty.textContent = createDirFilter.trim()
        ? ('没有匹配「' + createDirFilter.trim() + '」的目录')
        : '此目录下没有子文件夹';
      listEl.appendChild(empty);
      return;
    }
    const box = document.getElementById('cl-create-suggestions');
    items.forEach(item => {
      const rel = createBrowseRel ? (createBrowseRel + '/' + item.name) : item.name;
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'cl-create-suggestion';
      row.dataset.createRel = rel;
      row.innerHTML = '<span class="ds-icon">📁</span><span class="ds-name"></span><span class="ds-path"></span><span class="ds-tag repos"></span>';
      row.querySelector('.ds-name').textContent = item.name;
      row.querySelector('.ds-path').textContent = (item.mtime ? item.mtime + ' · ' : '') + '~/' + ('study/' + rel).replace(/\/+/g, '/');
      row.querySelector('.ds-tag').textContent = '选择';
      row.addEventListener('click', () => {
        if (box) box.querySelectorAll('.cl-create-suggestion').forEach(el => el.classList.remove('selected'));
        row.classList.add('selected');
        selectCreateDirectory(rel);
      });
      const enter = document.createElement('button');
      enter.type = 'button';
      enter.className = 'herdr-create-enter';
      enter.textContent = '进入';
      enter.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        loadCreateSuggestions(rel);
      });
      row.appendChild(enter);
      listEl.appendChild(row);
    });
    syncCreateDirectorySelectionUi();
  }

  function applyCreateDirFilterFromInput() {
    const listEl = document.getElementById('herdr-create-dir-list');
    const meta = document.getElementById('herdr-create-dir-meta');
    const filtered = filterCreateDirItems(createBrowseItemsCache, createDirFilter);
    renderCreateDirRows(listEl, filtered);
    if (meta) {
      const total = createBrowseItemsCache.length;
      const shown = filtered.length;
      meta.textContent = createDirFilter.trim()
        ? (shown + ' / ' + total)
        : (total ? total + ' 项' : '');
    }
  }

  async function loadCreateSuggestions(relPath, opts) {
    opts = opts || {};
    const box = document.getElementById('cl-create-suggestions');
    if (!box) return;
    // Important: empty string means study root — do NOT fall back to "repos".
    const nextRel = (relPath === undefined || relPath === null)
      ? 'repos'
      : String(relPath).replace(/^\/+|\/+$/g, '');
    // Clear search when navigating into a different directory (keep on sort re-load)
    if (!opts.keepFilter) createDirFilter = '';
    createBrowseRel = nextRel;
    box.innerHTML = '<div class="cl-create-session-empty">加载目录…</div>';
    try {
      // Guard: never list literal "(unknown)" or absolute/traversal paths.
      // Empty string is valid (FILE_ROOT / ~/study).
      if (createBrowseRel == null
          || createBrowseRel === '(unknown)'
          || String(createBrowseRel).startsWith('(')
          || String(createBrowseRel).startsWith('/')
          || String(createBrowseRel).includes('..')) {
        createBrowseRel = 'repos';
      } else {
        createBrowseRel = String(createBrowseRel);
      }
      const r = await fetch(FILE_API + '/ls?path=' + encodeURIComponent(createBrowseRel), {
        credentials: 'same-origin',
        cache: 'no-store',
      });
      if (!r.ok) {
        if (createBrowseRel !== 'repos' && createBrowseRel !== '') {
          // Soft fallback to repos root instead of hard error toast only.
          setCreateStatus('目录不可用 HTTP ' + r.status + '，回到 ~/study/repos', true);
          return loadCreateSuggestions('repos', opts);
        }
        throw new Error('目录不可用 HTTP ' + r.status);
      }
      const data = await r.json();
      let items = (data.items || []).filter(item => item.type === 'dir');
      items = sortDirItems(items);
      createBrowseItemsCache = items;
      box.innerHTML = '';

      const nav = document.createElement('div');
      nav.className = 'herdr-create-dir-nav';
      if (createBrowseRel) {
        const root = document.createElement('button');
        root.type = 'button';
        root.className = 'herdr-create-dir-chip herdr-create-root-shortcut';
        root.dataset.createRel = '';
        root.textContent = createDialogMode === 'workspace'
          ? '通用 Workspace · 根目录'
          : '通用目录 · ~/study';
        root.title = '不绑定具体项目，直接使用 ~/study';
        root.addEventListener('click', () => selectCreateDirectory(''));
        nav.appendChild(root);
      }

      const cur = document.createElement('button');
      cur.type = 'button';
      cur.className = 'herdr-create-dir-chip is-current herdr-create-use-current';
      cur.dataset.createRel = createBrowseRel;
      cur.textContent = '使用此目录 · ' + displayCreatePath(absFromStudyRel(createBrowseRel));
      cur.addEventListener('click', () => selectCreateDirectory(createBrowseRel));
      nav.appendChild(cur);

      // Always show 上级 when not at filesystem absolute root of FILE_ROOT.
      // At study root (''), 上级 stays disabled with hint.
      const up = document.createElement('button');
      up.type = 'button';
      up.className = 'herdr-create-dir-chip';
      up.textContent = '↑ 上级';
      if (!createBrowseRel) {
        up.disabled = true;
        up.title = '已在 ~/study 根目录';
      } else {
        up.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          const parts = createBrowseRel.split('/').filter(Boolean);
          parts.pop();
          const parent = parts.join('/'); // may be ''
          loadCreateSuggestions(parent);
        });
      }
      nav.appendChild(up);

      const sortBtn = document.createElement('button');
      sortBtn.type = 'button';
      sortBtn.className = 'herdr-create-dir-chip';
      const sortLabels = {
        mtime_desc: '排序: 最近使用',
        mtime_asc: '排序: 最久使用',
        name_asc: '排序: 名称 A-Z',
        name_desc: '排序: 名称 Z-A',
      };
      sortBtn.textContent = sortLabels[createDirSort] || '排序';
      sortBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const order = ['mtime_desc', 'mtime_asc', 'name_asc', 'name_desc'];
        createDirSort = order[(order.indexOf(createDirSort) + 1) % order.length];
        // Keep filter text when only re-sorting
        loadCreateSuggestions(createBrowseRel, { keepFilter: true });
      });
      nav.appendChild(sortBtn);

      const meta = document.createElement('span');
      meta.id = 'herdr-create-dir-meta';
      meta.className = 'herdr-create-dir-meta';
      meta.textContent = items.length ? items.length + ' 项' : '';
      nav.appendChild(meta);
      box.appendChild(nav);

      // Search row
      const searchWrap = document.createElement('div');
      searchWrap.className = 'herdr-create-dir-search-wrap';
      const search = document.createElement('input');
      search.type = 'search';
      search.id = 'herdr-create-dir-search';
      search.className = 'herdr-create-dir-search';
      search.placeholder = '搜索目录名…';
      search.autocomplete = 'off';
      search.enterKeyHint = 'search';
      search.spellcheck = false;
      search.value = createDirFilter;
      search.setAttribute('aria-label', '搜索当前目录下的文件夹');
      search.addEventListener('input', () => {
        createDirFilter = search.value || '';
        applyCreateDirFilterFromInput();
      });
      const searchImeState = bindImeCompositionState(search, { active: false, endedAt: 0 });
      search.addEventListener('keydown', (e) => {
        if (shouldDeferComposerKeydown(e, searchImeState)) {
          if (shouldPreventComposerKeydownDefault(e, searchImeState)) e.preventDefault();
          return;
        }
        if (e.key === 'Escape') {
          e.preventDefault();
          if (search.value) {
            search.value = '';
            createDirFilter = '';
            applyCreateDirFilterFromInput();
          }
        } else if (e.key === 'Enter') {
          e.preventDefault();
          // Enter on single match → select it
          const filtered = filterCreateDirItems(createBrowseItemsCache, createDirFilter);
          if (filtered.length === 1) {
            const only = filtered[0];
            const rel = createBrowseRel ? (createBrowseRel + '/' + only.name) : only.name;
            selectCreateDirectory(rel);
          }
        }
      });
      searchWrap.appendChild(search);
      box.appendChild(searchWrap);

      const listEl = document.createElement('div');
      listEl.id = 'herdr-create-dir-list';
      listEl.className = 'herdr-create-dir-list';
      box.appendChild(listEl);

      const filtered = filterCreateDirItems(items, createDirFilter);
      renderCreateDirRows(listEl, filtered);
      if (meta && createDirFilter.trim()) {
        meta.textContent = filtered.length + ' / ' + items.length;
      }
      syncCreateDirectorySelectionUi();

      // Do not summon the iOS keyboard when the create sheet opens. Mobile
      // users should first see the selected path, Agent type, and submit action.
      const compactCreateViewport = window.matchMedia
        && window.matchMedia('(max-width: 520px)').matches;
      if (!compactCreateViewport && (opts.focusSearch || !createDirFilter)) {
        setTimeout(() => {
          try { search.focus({ preventScroll: true }); } catch (_) {
            try { search.focus(); } catch (__) {}
          }
        }, 30);
      }
    } catch (e) {
      createBrowseItemsCache = [];
      box.innerHTML = '<div class="cl-create-session-empty"></div>';
      box.querySelector('div').textContent = e.message || '目录加载失败';
    }
  }

  async function createDirectoryFromInput() {
    const abs = (herdrClaudeEls.createCustom && herdrClaudeEls.createCustom.value || '').trim();
    if (!abs.startsWith(STUDY_ROOT + '/') && abs !== STUDY_ROOT) {
      setCreateStatus('目录必须在 ' + STUDY_ROOT + ' 下', true);
      return;
    }
    const rel = relFromAbs(abs);
    if (!rel) {
      setCreateStatus('请填写要创建的子路径', true);
      return;
    }
    setCreateStatus('正在创建目录…');
    try {
      const r = await fetch(FILE_API + '/mkdir', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ path: rel }),
      });
      if (!r.ok) {
        let detail = '';
        try { detail = (await r.json()).detail || ''; } catch (_) {}
        throw new Error(detail || ('HTTP ' + r.status));
      }
      setCreateStatus('目录已创建：' + abs);
      toast('目录已创建');
      const parent = rel.split('/').slice(0, -1).join('/');
      await loadCreateSuggestions(parent);
      selectCreateDirectory(rel);
    } catch (e) {
      setCreateStatus(e.message || '创建目录失败', true);
      toast(e.message || '创建目录失败', true);
    }
  }

  async function openCreateDialog(mode, options) {
    if (createBusy) {
      toast('正在创建，请稍候');
      return;
    }
    await hostPathsReady;
    STUDY_ROOT = HERDR_SYSTEM_SHELL_CWD;
    if (!herdrClaudeEls.createModal) {
      toast('创建面板不可用', true);
      return;
    }
    const createOptions = options && typeof options === 'object' ? options : {};
    createDialogMode = mode === 'workspace' ? 'workspace' : 'agent';
    herdrClaudeEls.createModal.classList.toggle('is-workspace-create', createDialogMode === 'workspace');
    herdrClaudeEls.createModal.classList.toggle('is-agent-create', createDialogMode === 'agent');
    createBackend = createBackend || 'codex';
    createNewCommand = backendNewCommand(createBackend);
    createTargetSession = String(
      createOptions.session
      || activeDirectorySession
      || createTargetSession
      || herdrPrimarySession
      || 'remote-code'
    ).trim();
    if (herdrClaudeEls.createTitle) {
      herdrClaudeEls.createTitle.textContent = (
        createDialogMode === 'workspace' ? '创建工作区' : '创建 Agent'
      ) + ' · ' + createTargetSession;
    }
    if (herdrClaudeEls.createConfirm) {
      herdrClaudeEls.createConfirm.textContent = createDialogMode === 'workspace' ? '创建工作区' : '创建并启动';
    }
    // Resolve cwd carefully: Herdr workspaces used to arrive as "(unknown)".
    // Prefer absolute path under STUDY_ROOT; otherwise fall back to ~/study/repos.
    const rawCwd = String(createOptions.cwd || '').trim();
    const storedCwd = String(localStorage.getItem('remote-code.cwd') || '').trim();
    function isUsableAbsCwd(v) {
      if (!v || v === '(unknown)' || v === '/') return false;
      if (!v.startsWith('/')) return false;
      if (v.indexOf(STUDY_ROOT) !== 0 && v.indexOf('/Users/') !== 0 && v.indexOf('/home/') !== 0) {
        // still allow other absolute paths; backend will validate home scope on create
      }
      return true;
    }
    let defaultAbs = isUsableAbsCwd(rawCwd)
      ? rawCwd
      : (isUsableAbsCwd(storedCwd) ? storedCwd : (STUDY_ROOT + '/repos'));
    // If we only have a label like "demo-app", try classic repos path.
    if (!isUsableAbsCwd(rawCwd) && createOptions.name) {
      const guess = STUDY_ROOT + '/repos/' + String(createOptions.name).replace(/\/+/g, '');
      // Prefer guess as browse target even if we don't know it exists yet.
      // /ls will 404 only if missing — then user can pick another folder.
      defaultAbs = guess;
    }
    if (herdrClaudeEls.createCustom) herdrClaudeEls.createCustom.value = defaultAbs;
    const nameInput = ensureCreateNameField();
    if (nameInput) {
      nameInput.value = String(
        createOptions.name || (defaultAbs.split('/').filter(Boolean).pop()) || 'workspace'
      );
    }
    syncCreateDirectorySelectionUi();
    setCreateStatus('');
    if (herdrClaudeEls.createCmd) herdrClaudeEls.createCmd.value = createNewCommand;
    if (herdrClaudeEls.createCommandPreview) herdrClaudeEls.createCommandPreview.textContent = createNewCommand;

    // hide tmux-only chrome
    document.querySelectorAll('.cl-create-window-only, .cl-create-session-list, #cl-create-tmux-name-wrap').forEach(el => {
      el.style.display = 'none';
    });
    document.querySelectorAll('.cl-create-project-only').forEach(el => { el.style.display = ''; });
    document.querySelectorAll('.cl-create-codex-only').forEach(el => {
      el.style.display = createDialogMode === 'workspace' ? 'none' : '';
    });
    // Show history list for agent mode (was force-hidden as tmux leftover)
    document.querySelectorAll('.cl-create-session-list').forEach(el => {
      el.style.display = createDialogMode === 'agent' ? '' : 'none';
    });
    document.querySelectorAll('.cl-create-section-label.cl-create-codex-only').forEach(el => {
      if (/历史会话/.test(el.textContent || '')) {
        el.style.display = createDialogMode === 'agent' ? '' : 'none';
        el.textContent = '该目录的历史会话（AGY / Codex / Claude / Grok / Cursor / Kimi / OpenCode）';
      }
    });
    // rename section labels for clarity
    const advanced = document.getElementById('cl-create-advanced');
    if (advanced) advanced.open = false;

    createResumeCommand = '';
    createSelectedHistoryId = '';
    createDirFilter = '';
    if (createDialogMode === 'agent') renderBackendChips();
    // Prefer workspaceCwdToFileApiRel; never send "(unknown)" to /ls.
    let initialRel = null;
    if (typeof workspaceCwdToFileApiRel === 'function') {
      initialRel = workspaceCwdToFileApiRel(defaultAbs, STUDY_ROOT);
    }
    if (initialRel == null) {
      const via = relFromAbs(defaultAbs);
      if (via && via !== '(unknown)' && !via.startsWith('(')) initialRel = via;
    }
    if (initialRel == null || initialRel === '(unknown)') initialRel = 'repos';
    loadCreateSuggestions(initialRel === '' ? '' : initialRel, { focusSearch: true }).then(() => {
      if (createDialogMode === 'agent') loadHistorySessions();
    }).catch(() => {
      // Path guess missing → open study/repos browser instead of stuck 404.
      if (initialRel !== 'repos') {
        if (herdrClaudeEls.createCustom) herdrClaudeEls.createCustom.value = STUDY_ROOT + '/repos';
        syncCreateDirectorySelectionUi();
        setCreateStatus('目录不可用，已回到 ~/study/repos，请手动选择', true);
        return loadCreateSuggestions('repos', { focusSearch: true }).then(() => {
          if (createDialogMode === 'agent') loadHistorySessions();
        });
      }
    });

    herdrClaudeEls.createModal.setAttribute('aria-hidden', 'false');
    herdrClaudeEls.createModal.classList.add('show');
    herdrClaudeEls.createModal._mode = createDialogMode;
  }

  function closeCreateDialog() {
    if (!herdrClaudeEls.createModal) return;
    herdrClaudeEls.createModal.setAttribute('aria-hidden', 'true');
    herdrClaudeEls.createModal.classList.remove('show');
  }

  async function confirmCreate() {
    if (createBusy) return;
    const cwd = (herdrClaudeEls.createCustom && herdrClaudeEls.createCustom.value || '').trim();
    if (!cwd.startsWith('/')) {
      setCreateStatus('请填写绝对路径 cwd', true);
      return;
    }
    if (!isCreateCwdAllowed(cwd)) {
      setCreateStatus('路径必须在 ' + STUDY_ROOT + ' 下', true);
      return;
    }
    const nameInput = document.getElementById('herdr-create-name');
    const label = ((nameInput && nameInput.value) || cwd.split('/').filter(Boolean).pop() || 'workspace').trim();
    const mode = (herdrClaudeEls.createModal && herdrClaudeEls.createModal._mode) || createDialogMode || 'agent';
    const targetSession = (createTargetSession || herdrPrimarySession || 'remote-code').trim();
    const workspaceId = createTargetWorkspaceId || '';
    const command = (createResumeCommand || createNewCommand || backendNewCommand(createBackend)).trim();
    const signature = JSON.stringify([mode, targetSession, workspaceId, command, cwd, label]);
    if (!createOperation || createOperation.signature !== signature) {
      createOperation = { signature, id: 'create-' + Date.now().toString(36) + '-' + securePromptSuffix() };
    }
    const requestId = createOperation.id;
    const navigationSeq = paneSelectRequestSeq;
    const resumeRequested = !!createResumeCommand;
    createBusy = true;
    setCreateStatus(
      (mode === 'workspace' ? '正在 ' + targetSession + ' 创建工作区…' : '正在 ' + targetSession + ' 创建 Agent…')
    );
    if (herdrClaudeEls.createConfirm) herdrClaudeEls.createConfirm.disabled = true;
    try {
      localStorage.setItem('remote-code.cwd', cwd);
      if (mode === 'workspace') {
        await rtFetch('/workspaces', {
          method: 'POST',
          body: JSON.stringify({
            runtime: runtimeForSession(targetSession),
            runtime_session: targetSession,
            cwd,
            label,
            request_id: requestId,
          }),
        });
        toast('工作区已创建于 ' + targetSession);
        ensurePickerExpandSet(herdrSessionInventory);
        pickerExpandedSessions.add(targetSession);
      } else {
        const pane = await rtFetch('/panes', {
          method: 'POST',
          body: JSON.stringify({
            runtime: runtimeForSession(targetSession),
            runtime_session: targetSession,
            workspace_id: workspaceId || null,
            command,
            cwd,
            label,
            request_id: requestId,
          }),
        });
        // Creation already applies the label atomically. Open the returned
        // pane locally before select/transcript RTT, with the same draft and
        // stale-response guards as ordinary navigation.
        if (paneSelectRequestSeq === navigationSeq) {
          selectHerdrPane({ ...pane, label: label || pane.label, runtime_session: targetSession }).catch(() => {});
        }
        ensurePickerExpandSet(herdrSessionInventory);
        pickerExpandedSessions.add(targetSession);
        toast(
          resumeRequested ? '已恢复历史 Agent' : ('Agent 已创建于 ' + targetSession)
        );
      }
      createTargetWorkspaceId = '';
      createOperation = null;
      closeCreateDialog();
      // Inventory refresh is background work; the created pane is already
      // usable and its first transcript request is in flight.
      loadSnapshot({ revalidate: true }).catch(() => {});
    } catch (e) {
      setCreateStatus(e.message || 'Network Error', true);
      toast(e.message || 'Network Error', true);
    } finally {
      createBusy = false;
      if (herdrClaudeEls.createConfirm) herdrClaudeEls.createConfirm.disabled = false;
    }
  }

  function openRenameDialog() {
    if (!claudeTarget || !herdrClaudeEls.renameModal) return;
    openRenameAgentDialog(claudeTarget);
  }

  function closeRenameDialog() {
    if (!herdrClaudeEls.renameModal) return;
    herdrClaudeEls.renameModal.setAttribute('aria-hidden', 'true');
    herdrClaudeEls.renameModal.classList.remove('show');
    renameContext = null;
  }

  async function confirmRename() {
    const label = (herdrClaudeEls.renameInput && herdrClaudeEls.renameInput.value || '').trim();
    if (!label) {
      if (herdrClaudeEls.renameStatus) herdrClaudeEls.renameStatus.textContent = '名称不能为空';
      return;
    }
    const ctx = renameContext || (claudeTarget ? { kind: 'pane', paneId: claudeTarget.id } : null);
    if (!ctx) return;
    try {
      if (ctx.kind === 'workspace') {
        await rtFetch('/workspaces', {
          method: 'PATCH',
          body: JSON.stringify({
            runtime: runtimeForSession(ctx.session),
            runtime_session: ctx.session,
            workspace_id: ctx.workspaceId,
            label,
          }),
        });
        toast('Workspace 已重命名');
      } else {
        const paneId = ctx.paneId || (claudeTarget && claudeTarget.id);
        if (!paneId) return;
        await rtFetch('/panes/' + encodeURIComponent(paneId), {
          method: 'PATCH',
          body: JSON.stringify({ label }),
        });
        toast('Agent 已重命名');
      }
      closeRenameDialog();
      await refreshClaude({ preserveDirectorySession: true });
    } catch (e) {
      if (herdrClaudeEls.renameStatus) herdrClaudeEls.renameStatus.textContent = e.message || 'Network Error';
      toast(e.message || 'Network Error', true);
    }
  }

  async function closeCurrentAgent() {
    if (!claudeTarget) return;
    await closeAgentDialog(claudeTarget);
  }

  function openPaneInTerminalTab(pane) {
    if (!pane || !pane.id) return;
    window.__herdrTerminalRequestedPane = pane;
    window.__herdrTerminalPreferAgent = true;
    if (typeof window.switchMiniTab === 'function') {
      window.switchMiniTab('term', { pushHistory: true });
    } else {
      const termTab = document.querySelector('.tab[data-tab="term"]');
      if (termTab) termTab.click();
      else {
        toast('Terminal 页面暂不可用', true);
        return;
      }
    }
    if (window.__herdrTerminalPreferAgent && typeof window.initTerminal === 'function') {
      window.initTerminal();
    }
  }

  function openInTerminalTab() {
    if (!claudeTarget) return;
    openPaneInTerminalTab(claudeTarget);
  }

  function unsupported(feature) {
    toast(feature + ' 在 Herdr 下暂不可用', true);
  }

  let composerRequestedResizeHeight = null;

  function composerInputLogicalHeight(input) {
    if (!input) return 0;
    const offsetHeight = Number(input.offsetHeight);
    if (Number.isFinite(offsetHeight) && offsetHeight > 0) return offsetHeight;
    try {
      const style = getComputedStyle(input);
      const height = parseFloat(style.height) || parseFloat(style.minHeight);
      return Number.isFinite(height) && height > 0 ? height : 0;
    } catch (_) {
      return 0;
    }
  }

  function measureComposerResizeBounds() {
    const composer = herdrClaudeEls.composer;
    const input = herdrClaudeEls.input;
    if (!composer || !input) return { minimum: 0, maximum: 0 };
    const wasExpanded = composer.classList.contains('input-expanded');
    const wasResized = composer.classList.contains('input-resized');
    const inputWasExpanded = input.classList.contains('expanded');
    const savedHeight = input.style.height;
    const savedResizeHeight = composer.style.getPropertyValue('--cl-input-resized-height');
    let minimum = 0;
    let maximum = 0;
    try {
      composer.classList.remove('input-expanded', 'input-resized');
      composer.style.removeProperty('--cl-input-resized-height');
      input.classList.remove('expanded');
      input.style.height = '';
      minimum = composerInputLogicalHeight(input);
      composer.classList.add('input-expanded');
      input.classList.add('expanded');
      maximum = composerInputLogicalHeight(input);
    } finally {
      composer.classList.toggle('input-expanded', wasExpanded);
      composer.classList.toggle('input-resized', wasResized);
      input.classList.toggle('expanded', inputWasExpanded);
      input.style.height = savedHeight;
      if (savedResizeHeight) {
        composer.style.setProperty('--cl-input-resized-height', savedResizeHeight);
      } else {
        composer.style.removeProperty('--cl-input-resized-height');
      }
    }
    minimum = Math.max(1, Math.round(minimum || 1));
    maximum = Math.max(minimum, Math.round(maximum || minimum));
    return { minimum: minimum, maximum: maximum };
  }

  function composerPointerScale(input) {
    if (!input) return 1;
    const logicalHeight = composerInputLogicalHeight(input);
    const rect = input.getBoundingClientRect ? input.getBoundingClientRect() : null;
    const renderedHeight = Number(rect && rect.height);
    if (!logicalHeight || !Number.isFinite(renderedHeight) || renderedHeight <= 0) return 1;
    return Math.max(0.25, Math.min(4, renderedHeight / logicalHeight));
  }

  function updateComposerResizerAria(height, bounds) {
    const resizer = herdrClaudeEls.composerResizer;
    if (!resizer || !bounds) return;
    const current = clampComposerResizeHeight(height, bounds.minimum, bounds.maximum);
    resizer.setAttribute('aria-valuemin', String(bounds.minimum));
    resizer.setAttribute('aria-valuemax', String(bounds.maximum));
    resizer.setAttribute('aria-valuenow', String(current));
    resizer.setAttribute('aria-valuetext', '输入框高度 ' + current + ' 像素');
  }

  function syncComposerExpandControl(on) {
    const button = herdrClaudeEls.expandInput;
    if (!button) return;
    button.classList.toggle('on', !!on);
    button.setAttribute('aria-pressed', on ? 'true' : 'false');
    button.title = on ? '收起输入框' : '展开输入框';
    button.setAttribute('aria-label', on ? '收起输入框' : '展开输入框');
  }

  function setComposerInputExpanded(on, options) {
    const composer = herdrClaudeEls.composer;
    const input = herdrClaudeEls.input;
    if (!composer || !input) return false;
    const expanded = !!on;
    composerRequestedResizeHeight = null;
    composer.classList.remove('input-resized');
    composer.style.removeProperty('--cl-input-resized-height');
    composer.classList.toggle('input-expanded', expanded);
    input.classList.toggle('expanded', expanded);
    input.style.height = '';
    syncComposerExpandControl(expanded);
    const bounds = measureComposerResizeBounds();
    updateComposerResizerAria(
      expanded ? bounds.maximum : composerInputLogicalHeight(input),
      bounds
    );
    const opts = options || {};
    if (opts.keepMobileFocus !== false) {
      try {
        if (document.documentElement.classList.contains('mobile')
          || document.documentElement.classList.contains('ios')) {
          input.focus({ preventScroll: true });
          if (typeof window.__miniLockPageScroll === 'function') window.__miniLockPageScroll();
          setTimeout(() => {
            if (typeof window.__miniLockPageScroll === 'function') window.__miniLockPageScroll();
          }, 120);
        }
      } catch (_) {}
    }
    return expanded;
  }

  function applyComposerResizeHeight(value, bounds, options) {
    const composer = herdrClaudeEls.composer;
    const input = herdrClaudeEls.input;
    if (!composer || !input) return 0;
    const limits = bounds || measureComposerResizeBounds();
    const opts = options || {};
    const requested = Number(value);
    const requestedHeight = Number.isFinite(requested) ? requested : limits.minimum;
    if (opts.rememberRequested !== false) {
      composerRequestedResizeHeight = requestedHeight;
    }
    const height = clampComposerResizeHeight(
      requestedHeight,
      limits.minimum,
      limits.maximum
    );
    composer.classList.remove('input-expanded');
    input.classList.remove('expanded');
    composer.classList.add('input-resized');
    composer.style.setProperty('--cl-input-resized-height', height + 'px');
    input.style.height = '';
    syncComposerExpandControl(false);
    updateComposerResizerAria(height, limits);
    return height;
  }

  function bindComposerResizer(resizer) {
    const composer = herdrClaudeEls.composer;
    const input = herdrClaudeEls.input;
    if (!resizer || !composer || !input) return;
    let dragging = false;
    let startY = 0;
    let startHeight = 0;
    let pointerScale = 1;
    let dragBounds = null;
    let geometryFrame = 0;

    const removeWindowFallback = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      window.removeEventListener('blur', finish);
    };

    const move = event => {
      if (!dragging || !dragBounds) return;
      const next = composerDragResizeHeight(
        startHeight,
        startY,
        event.clientY,
        dragBounds.minimum,
        dragBounds.maximum,
        pointerScale
      );
      applyComposerResizeHeight(next, dragBounds);
      event.preventDefault();
    };

    const finish = event => {
      if (!dragging) return;
      dragging = false;
      removeWindowFallback();
      composer.classList.remove('is-resizing-input');
      if (event && Number.isFinite(Number(event.pointerId))
        && resizer.hasPointerCapture && resizer.hasPointerCapture(event.pointerId)) {
        try { resizer.releasePointerCapture(event.pointerId); } catch (_) {}
      }
    };

    resizer.addEventListener('pointerdown', event => {
      if (event.isPrimary === false || (event.button != null && event.button !== 0)) return;
      if (!allowsComposerManualResize(Array.from(document.documentElement.classList || []))) return;
      dragBounds = measureComposerResizeBounds();
      startHeight = clampComposerResizeHeight(
        composerInputLogicalHeight(input),
        dragBounds.minimum,
        dragBounds.maximum
      );
      startY = Number(event.clientY) || 0;
      pointerScale = composerPointerScale(input);
      dragging = true;
      composer.classList.add('is-resizing-input');
      try { resizer.focus({ preventScroll: true }); } catch (_) {}
      window.addEventListener('pointermove', move, { passive: false });
      window.addEventListener('pointerup', finish);
      window.addEventListener('pointercancel', finish);
      window.addEventListener('blur', finish);
      try { resizer.setPointerCapture(event.pointerId); } catch (_) {}
      event.preventDefault();
    });
    resizer.addEventListener('lostpointercapture', finish);
    resizer.addEventListener('keydown', event => {
      if (!allowsComposerManualResize(Array.from(document.documentElement.classList || []))) return;
      const bounds = measureComposerResizeBounds();
      const step = event.shiftKey ? 32 : 16;
      const next = composerKeyboardResizeHeight(
        composerInputLogicalHeight(input),
        event.key,
        bounds.minimum,
        bounds.maximum,
        step
      );
      if (next == null) return;
      event.preventDefault();
      applyComposerResizeHeight(next, bounds);
    });

    const syncGeometry = () => {
      geometryFrame = 0;
      const bounds = measureComposerResizeBounds();
      if (composer.classList.contains('input-resized')) {
        const visibleHeight = parseFloat(
          composer.style.getPropertyValue('--cl-input-resized-height')
        );
        const requestedHeight = Number.isFinite(composerRequestedResizeHeight)
          ? composerRequestedResizeHeight
          : visibleHeight;
        applyComposerResizeHeight(requestedHeight, bounds, { rememberRequested: false });
      } else {
        updateComposerResizerAria(
          composer.classList.contains('input-expanded')
            ? bounds.maximum
            : composerInputLogicalHeight(input),
          bounds
        );
      }
    };
    const scheduleGeometrySync = () => {
      if (geometryFrame) return;
      const requestFrame = window.requestAnimationFrame
        || (callback => setTimeout(callback, 0));
      geometryFrame = requestFrame(syncGeometry);
    };
    window.addEventListener('resize', scheduleGeometrySync, { passive: true });
    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', scheduleGeometrySync, { passive: true });
    }
    if (typeof MutationObserver !== 'undefined') {
      const rootClassObserver = new MutationObserver(scheduleGeometrySync);
      rootClassObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['class', 'data-agent-ui'],
      });
      if (document.body) {
        rootClassObserver.observe(document.body, {
          attributes: true,
          attributeFilter: ['class'],
        });
      }
      if (herdrClaudeEls.panel) {
        rootClassObserver.observe(herdrClaudeEls.panel, {
          attributes: true,
          attributeFilter: ['class'],
        });
      }
    }
    syncGeometry();
    setTimeout(syncGeometry, 0);
  }

  function bindAgentUi() {
    bindDesktopDirectoryLayout();
    bindWorkspaceAgentProxies();
    bindImmersiveToggle(
      herdrClaudeEls.immersiveToggle,
      () => herdrImmersiveMode,
      setHerdrImmersiveMode
    );
    bindImmersiveEscape(document, () => herdrImmersiveMode, setHerdrImmersiveMode);
    herdrClaudeEls.refresh && herdrClaudeEls.refresh.addEventListener('click', () => refreshClaude());
    herdrClaudeEls.tmuxSwitch && herdrClaudeEls.tmuxSwitch.addEventListener('click', returnToDirectory);
    herdrClaudeEls.backPane && herdrClaudeEls.backPane.addEventListener('click', returnToDirectory);
    if (herdrClaudeEls.wsIdentity) {
      herdrClaudeEls.wsIdentity.addEventListener('click', returnToDirectory);
      herdrClaudeEls.wsIdentity.addEventListener('keydown', event => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        returnToDirectory();
      });
    }
    if (herdrClaudeEls.wsSlModel) {
      herdrClaudeEls.wsSlModel.addEventListener('click', toggleComposerHud);
      herdrClaudeEls.wsSlModel.addEventListener('keydown', event => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        toggleComposerHud();
      });
    }
    // Grok-style previous-question strip
    const prevQBtn = document.getElementById('cl-prev-question');
    if (prevQBtn) prevQBtn.addEventListener('click', onPrevQuestionClick);
    const newmsgBtn = document.getElementById('cl-newmsg');
    if (newmsgBtn) {
      newmsgBtn.addEventListener('click', () => {
        newmsgBtn.classList.remove('show');
        if (transcriptWindowDetached) loadTranscriptQuiet({ force: true, forceBottom: true, revalidate: true }).catch(() => {});
        const root = herdrClaudeEls.transcript;
        if (root) {
          root.scrollTop = root.scrollHeight;
          transcriptStickBottom = true;
        }
      });
    }
    herdrClaudeEls.send && herdrClaudeEls.send.addEventListener('click', sendPrompt);
    herdrClaudeEls.interrupt && herdrClaudeEls.interrupt.addEventListener('click', confirmOrRunInterrupt);
    const markCurrentPaneInteraction = () => {
      const paneId = String((claudeTarget && claudeTarget.id) || '');
      if (!paneId) return;
      recordPaneInteractionThrottled(paneId, Date.now());
    };
    if (herdrClaudeEls.composer) {
      herdrClaudeEls.composer.addEventListener('pointerdown', markCurrentPaneInteraction, { passive: true });
    }
    if (herdrClaudeEls.transcript) {
      herdrClaudeEls.transcript.addEventListener('pointerdown', markCurrentPaneInteraction, { passive: true });
    }
    herdrClaudeEls.rawTerminal && herdrClaudeEls.rawTerminal.addEventListener('click', openInTerminalTab);
    herdrClaudeEls.renameTmux && herdrClaudeEls.renameTmux.addEventListener('click', openRenameDialog);
    herdrClaudeEls.killTmux && herdrClaudeEls.killTmux.addEventListener('click', closeCurrentAgent);
    herdrClaudeEls.restartCodex && herdrClaudeEls.restartCodex.addEventListener('click', () => unsupported('重开 CLI'));
    // 队列 / 回退 / 图片 / 粘贴
    if (herdrClaudeEls.queueBtn) {
      herdrClaudeEls.queueBtn.disabled = false;
      herdrClaudeEls.queueBtn.title = '预输入队列：按顺序无人值守发送任务';
      herdrClaudeEls.queueBtn.addEventListener('click', () => {
        if (herdrClaudeEls.queueBtn.disabled) return;
        setQueueOpen(!queueOpen);
      });
    }
    if (herdrClaudeEls.queueClose) herdrClaudeEls.queueClose.addEventListener('click', () => setQueueOpen(false));
    if (herdrClaudeEls.queueCurrent) {
      herdrClaudeEls.queueCurrent.addEventListener('click', enqueueComposerAsSimpleTask);
    }
    if (herdrClaudeEls.queueSummary) {
      const summaryTrigger = herdrClaudeEls.queueSummary.closest('.cl-composer-queue-summary') || herdrClaudeEls.queueSummary;
      const toggleFromSummary = () => {
        if (!supportsAutomaticQueue()) return;
        setQueueOpen(!queueOpen);
      };
      summaryTrigger.addEventListener('click', toggleFromSummary);
      summaryTrigger.addEventListener('keydown', event => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          toggleFromSummary();
        }
      });
    }
    if (herdrClaudeEls.queueAddDraft) {
      herdrClaudeEls.queueAddDraft.addEventListener('click', () => {
        ensureQueueDraftsShape();
        queueDrafts.push(createQueueDraft());
        renderQueueDrafts();
        touchCurrentPaneDraft();
      });
    }
    if (herdrClaudeEls.queueSubmitSimple) herdrClaudeEls.queueSubmitSimple.addEventListener('click', () => submitQueue('simple'));
    if (herdrClaudeEls.queueNew) herdrClaudeEls.queueNew.addEventListener('click', resetQueue);
    if (herdrClaudeEls.queuePause) herdrClaudeEls.queuePause.addEventListener('click', pauseQueue);
    if (herdrClaudeEls.queueResume) herdrClaudeEls.queueResume.addEventListener('click', resumeQueue);
    if (herdrClaudeEls.escBtn) {
      herdrClaudeEls.escBtn.disabled = false;
      herdrClaudeEls.escBtn.title = '回退到之前的提问';
      herdrClaudeEls.escBtn.setAttribute('aria-expanded', 'false');
      herdrClaudeEls.escBtn.addEventListener('click', toggleRewindControl);
    }
    const answerFill = document.getElementById('cl-cli-answer-fill');
    if (answerFill) answerFill.addEventListener('click', fillCliAnswer);
    if (herdrClaudeEls.escNav) {
      herdrClaudeEls.escNav.querySelectorAll('[data-cli-key]').forEach(button => {
        button.addEventListener('click', () => sendCliKey(String(button.dataset.cliKey || '')));
      });
    }
    if (herdrClaudeEls.rewindControls) {
      herdrClaudeEls.rewindControls.querySelectorAll('[data-rewind-key]').forEach(button => {
        button.addEventListener('click', () => navigateRewindSelection(String(button.dataset.rewindKey || '')));
      });
    }
    if (herdrClaudeEls.rewindConfirm) {
      herdrClaudeEls.rewindConfirm.addEventListener('click', confirmRewindSelection);
    }
    if (herdrClaudeEls.rewindOptions) {
      herdrClaudeEls.rewindOptions.addEventListener('click', (event) => {
        if (!escNavOpen || escKeyBusy) return;
        const row = event.target && event.target.closest
          ? event.target.closest('[data-rewind-index]')
          : null;
        if (!row || !herdrClaudeEls.rewindOptions.contains(row)) return;
        if (escSurfaceMode === 'choice') {
          navigateCliChoiceRow(row).catch(error => toast(error.message || '选项定位失败', true));
          return;
        }
        if (escSurfaceMode !== 'rewind') return;
        navigateRewindToIndex(Number(row.dataset.rewindIndex));
      });
      herdrClaudeEls.rewindOptions.addEventListener('keydown', (event) => {
        if (!escNavOpen || escKeyBusy || escSurfaceMode !== 'choice' || event.repeat) return;
        if (event.key !== 'Enter' && event.key !== ' ') return;
        const row = event.target && event.target.closest
          ? event.target.closest('[data-rewind-index]')
          : null;
        if (!row || !herdrClaudeEls.rewindOptions.contains(row)) return;
        event.preventDefault();
        navigateCliChoiceRow(row).catch(error => toast(error.message || '选项定位失败', true));
      });
      herdrClaudeEls.rewindOptions.addEventListener('keydown', (event) => {
        if (
          !escNavOpen
          || escSurfaceMode !== 'rewind'
          || event.altKey
          || event.ctrlKey
          || event.metaKey
          || event.repeat
        ) return;
        if (event.key === 'ArrowUp') {
          event.preventDefault();
          navigateRewindSelection('Left');
        } else if (event.key === 'ArrowDown') {
          event.preventDefault();
          navigateRewindSelection('Right');
        } else if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          confirmRewindSelection();
        } else if (event.key === 'Escape') {
          event.preventDefault();
          dismissEscNav();
        }
      });
    }
    if (herdrClaudeEls.rewindCancel) herdrClaudeEls.rewindCancel.addEventListener('click', dismissEscNav);
    if (herdrClaudeEls.cliClose) herdrClaudeEls.cliClose.addEventListener('click', dismissEscNav);
    if (herdrClaudeEls.cliIgnore) herdrClaudeEls.cliIgnore.addEventListener('click', ignoreComposerBlock);
    if (herdrClaudeEls.pasteBtn) herdrClaudeEls.pasteBtn.addEventListener('click', pasteClipboardToInput);
    if (herdrClaudeEls.expandInput && herdrClaudeEls.input) {
      herdrClaudeEls.expandInput.addEventListener('click', () => {
        const on = !(herdrClaudeEls.composer
          && herdrClaudeEls.composer.classList.contains('input-expanded'));
        setComposerInputExpanded(on);
      });
    }
    if (herdrClaudeEls.composerResizer) bindComposerResizer(herdrClaudeEls.composerResizer);
    // Mobile focus: prevent whole-page jump when keyboard opens on composer
    if (herdrClaudeEls.input) {
      const lock = () => {
        try {
          if (typeof window.__miniLockPageScroll === 'function') window.__miniLockPageScroll();
        } catch (_) {}
      };
      herdrClaudeEls.input.addEventListener('pointerdown', closeComposerAuxiliaryPanels);
      herdrClaudeEls.input.addEventListener('click', closeComposerAuxiliaryPanels);
      herdrClaudeEls.input.addEventListener('focus', () => {
        closeComposerAuxiliaryPanels();
        lock();
        // preventScroll keeps visualViewport from yanking the page
        try { herdrClaudeEls.input.focus({ preventScroll: true }); } catch (_) {}
        setTimeout(lock, 50);
        setTimeout(lock, 280);
        setTimeout(() => {
          lock();
          // Keep composer end in view inside panel, not the document
          const composer = herdrClaudeEls.composer;
          if (composer && composer.scrollIntoView) {
            try { composer.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' }); } catch (_) {}
          }
        }, 320);
      }, { passive: true });
      herdrClaudeEls.input.addEventListener('blur', () => {
        setTimeout(lock, 80);
      }, { passive: true });
    }
    if (herdrClaudeEls.uploadInput) {
      herdrClaudeEls.uploadInput.addEventListener('change', (e) => {
        handleScreenshotUpload(Array.from(e.target.files || []), { source: 'picker' });
      });
    }
    // Keep overflow menu open until action; label click still opens file picker natively.
    if (herdrClaudeEls.uploadBtn) {
      herdrClaudeEls.uploadBtn.addEventListener('click', () => {
        // let label → input work; just ensure target exists
        if (!claudeTarget) toast('请先选择 Agent 再上传截图', true);
      });
    }

    herdrClaudeEls.toolsToggle && herdrClaudeEls.toolsToggle.addEventListener('click', () => {
      claudeShowTools = !claudeShowTools;
      herdrClaudeEls.toolsToggle.classList.toggle('on', claudeShowTools);
      herdrClaudeEls.toolsToggle.textContent = claudeShowTools ? '隐藏工具' : '显示工具';
      loadTranscriptQuiet();
    });
    if (herdrClaudeEls.input) {
      bindImeCompositionState(herdrClaudeEls.input, composerImeState, () => {
        touchCurrentPaneDraft({ inputOnly: true });
      });
      herdrClaudeEls.input.addEventListener('keydown', (e) => {
        if (shouldDeferComposerKeydown(e, composerImeState)) {
          if (shouldPreventComposerKeydownDefault(e, composerImeState)) e.preventDefault();
          return;
        }
        // Command/file popup owns arrows / enter / tab / escape when open.
        if (herdrClaudeEls.cmdPopup && herdrClaudeEls.cmdPopup.classList.contains('show')) {
          const items = Array.from(herdrClaudeEls.cmdPopup.querySelectorAll('.cl-cmd-item'));
          if (items.length) {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              cmdActiveIdx = Math.min(cmdActiveIdx + 1, items.length - 1);
              items.forEach((it, i) => it.classList.toggle('active', i === cmdActiveIdx));
              items[cmdActiveIdx].scrollIntoView({ block: 'nearest' });
              return;
            }
            if (e.key === 'ArrowUp') {
              e.preventDefault();
              cmdActiveIdx = Math.max(cmdActiveIdx - 1, 0);
              items.forEach((it, i) => it.classList.toggle('active', i === cmdActiveIdx));
              items[cmdActiveIdx].scrollIntoView({ block: 'nearest' });
              return;
            }
            if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') {
              e.preventDefault();
              const sel = items[cmdActiveIdx];
              if (sel) activatePopupItem(sel);
              return;
            }
            if (e.key === 'Escape') {
              e.preventDefault();
              hideCmdPopup();
              return;
            }
          }
        }
        if (handlePromptHistoryKeydown(e)) return;
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          sendPrompt();
        }
      });
      herdrClaudeEls.input.addEventListener('input', () => {
        resetPromptHistoryNavigation();
        markCurrentPaneInteraction();
        touchCurrentPaneDraft({ inputOnly: true });
        onComposerInputForCmdPopup();
      });
      herdrClaudeEls.input.addEventListener('blur', () => {
        touchCurrentPaneDraft({ inputOnly: true });
        flushPaneDrafts();
        // Delay so mousedown on item can fire first
        setTimeout(() => hideCmdPopup(), 180);
      });
      herdrClaudeEls.input.addEventListener('paste', handleInputPaste);
    }
    renderQueueDrafts();
    // Prefetch command lists for current backend after first select
    if (claudeTarget) ensureCommandsForBackend(currentBackend()).catch(() => {});
    renderAttachments();
    herdrClaudeEls.createClose && herdrClaudeEls.createClose.addEventListener('click', closeCreateDialog);
    herdrClaudeEls.createCancel && herdrClaudeEls.createCancel.addEventListener('click', closeCreateDialog);
    herdrClaudeEls.createConfirm && herdrClaudeEls.createConfirm.addEventListener('click', confirmCreate);
    const createDirBtn = document.getElementById('cl-create-dir');
    if (herdrClaudeEls.createCustom && !herdrClaudeEls.createCustom.dataset.historyBound) {
      herdrClaudeEls.createCustom.dataset.historyBound = '1';
      const syncCustomCreatePath = () => {
        syncCreateDirectorySelectionUi();
        loadHistorySessions();
      };
      herdrClaudeEls.createCustom.addEventListener('change', syncCustomCreatePath);
      herdrClaudeEls.createCustom.addEventListener('blur', syncCustomCreatePath);
    }

    if (createDirBtn) createDirBtn.addEventListener('click', createDirectoryFromInput);
    // click backdrop to close
    herdrClaudeEls.createModal && herdrClaudeEls.createModal.addEventListener('click', (e) => {
      if (e.target === herdrClaudeEls.createModal) closeCreateDialog();
    });

    const worktreeModal = worktreeDialogElement('rd-worktree-modal');
    const worktreeFilter = worktreeDialogElement('rd-worktree-filter');
    const worktreeClose = worktreeDialogElement('rd-worktree-close');
    const worktreeCancel = worktreeDialogElement('rd-worktree-cancel');
    const worktreeConfirm = worktreeDialogElement('rd-worktree-confirm');
    if (worktreeClose) worktreeClose.addEventListener('click', closeWorktreeDialog);
    if (worktreeCancel) worktreeCancel.addEventListener('click', closeWorktreeDialog);
    if (worktreeConfirm) worktreeConfirm.addEventListener('click', confirmWorktreeDialog);
    if (worktreeModal) {
      worktreeModal.addEventListener('click', event => {
        if (event.target === worktreeModal && !(worktreeDialogState && worktreeDialogState.busy)) {
          closeWorktreeDialog();
        }
      });
      worktreeModal.addEventListener('keydown', event => {
        if (!worktreeDialogState) return;
        if (event.key === 'Escape' && !worktreeDialogState.busy) {
          event.preventDefault();
          closeWorktreeDialog();
          return;
        }
        if (
          event.key === 'Enter'
          && worktreeDialogState.mode === 'create'
          && event.target
          && event.target.tagName === 'INPUT'
        ) {
          event.preventDefault();
          confirmWorktreeDialog();
        }
      });
    }
    if (worktreeFilter) {
      worktreeFilter.addEventListener('input', renderOpenWorktreeOptions);
      worktreeFilter.addEventListener('keydown', event => {
        if (!worktreeDialogState || worktreeDialogState.mode !== 'open') return;
        if (event.key === 'Enter') {
          event.preventDefault();
          confirmWorktreeDialog();
          return;
        }
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
        const options = Array.from(
          worktreeDialogElement('rd-worktree-list').querySelectorAll('.rd-worktree-option:not(:disabled)')
        );
        if (!options.length) return;
        event.preventDefault();
        const current = options.findIndex(
          option => option.dataset.worktreePath === worktreeDialogState.selectedPath
        );
        const delta = event.key === 'ArrowDown' ? 1 : -1;
        const next = options[(current + delta + options.length) % options.length];
        worktreeDialogState.selectedPath = String(next.dataset.worktreePath || '');
        renderOpenWorktreeOptions();
        const selected = worktreeDialogElement('rd-worktree-list').querySelector('.rd-worktree-option.is-selected');
        if (selected) selected.scrollIntoView({ block: 'nearest' });
      });
    }

    // custom confirm / prompt dialogs
    const bindClose = (id, fn) => {
      const el = document.getElementById(id);
      if (el) el.addEventListener('click', fn);
    };
    bindClose('cl-confirm-close', () => closeConfirmDialog(false));
    bindClose('cl-confirm-cancel', () => closeConfirmDialog(false));
    bindClose('cl-confirm-ok', () => closeConfirmDialog(true));
    const confirmModal = document.getElementById('cl-confirm-modal');
    if (confirmModal) {
      confirmModal.addEventListener('click', (e) => {
        if (e.target === confirmModal) closeConfirmDialog(false);
      });
    }
    bindClose('cl-prompt-close', () => closePromptDialog(null));
    bindClose('cl-prompt-cancel', () => closePromptDialog(null));
    bindClose('cl-prompt-ok', () => submitPromptDialog());
    const promptModal = document.getElementById('cl-prompt-modal');
    if (promptModal) {
      promptModal.addEventListener('click', (e) => {
        if (e.target === promptModal) closePromptDialog(null);
      });
    }
    const promptInput = document.getElementById('cl-prompt-input');
    if (promptInput) {
      bindImeCompositionState(promptInput, promptDialogImeState);
      promptInput.addEventListener('keydown', (e) => {
        if (shouldDeferComposerKeydown(e, promptDialogImeState)) {
          if (shouldPreventComposerKeydownDefault(e, promptDialogImeState)) e.preventDefault();
          return;
        }
        if (e.key === 'Enter') {
          e.preventDefault();
          submitPromptDialog();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          closePromptDialog(null);
        }
      });
    }
    herdrClaudeEls.renameClose && herdrClaudeEls.renameClose.addEventListener('click', closeRenameDialog);
    herdrClaudeEls.renameCancel && herdrClaudeEls.renameCancel.addEventListener('click', closeRenameDialog);
    herdrClaudeEls.renameConfirm && herdrClaudeEls.renameConfirm.addEventListener('click', confirmRename);

    // app header proxy
    document.querySelectorAll('[data-agent-proxy]').forEach(btn => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-agent-proxy');
        const target = document.getElementById(id);
        if (target) target.click();
      });
    });
    if (!window.__herdrPaneDraftPagehideBound) {
      window.__herdrPaneDraftPagehideBound = true;
      window.addEventListener('pagehide', () => {
        abortRewindHistoryLoad();
        stopEscPreview();
        const paneId = String((claudeTarget && claudeTarget.id) || composerPaneId || '');
        if (paneId && composerPaneId === paneId) capturePaneDraft(paneId);
        flushPaneDrafts();
        flushPendingPaneInteractions();
        flushIndicatorLedger();
      });
    }
  }

  // ── Slash / skill autocomplete (Claude/Cursor/Kimi `/` · Codex/Grok `/` + `$`) ──
  function cmdSigilsForBackend(backend) {
    const b = String(backend || '').toLowerCase();
    if (b === 'claude' || b === 'cursor' || b === 'kimi' || b === 'opencode' || b === 'agy' || b === 'gemini') return ['/'];
    if (b === 'codex' || b === 'grok') return ['/', '$'];
    return cmdSigils[b] || [];
  }

  async function ensureCommandsForBackend(backend) {
    const b = String(backend || currentBackend() || '').toLowerCase();
    if (b === 'terminal' || b === 'shell' || b === 'zsh') return [];
    if (cmdCache[b] && cmdCache[b].length) return cmdCache[b];
    if (!claudeTarget || !claudeTarget.id) return [];
    try {
      const data = await rtFetch('/panes/' + encodeURIComponent(claudeTarget.id) + '/commands');
      const list = (data && data.commands) || [];
      cmdCache[b] = list;
      if (data && Array.isArray(data.sigils) && data.sigils.length) {
        cmdSigils[b] = data.sigils;
      }
      return list;
    } catch (_) {
      cmdCache[b] = cmdCache[b] || [];
      return cmdCache[b];
    }
  }

  function invalidateCmdCache(backend) {
    if (backend) cmdCache[String(backend).toLowerCase()] = null;
    else {
      cmdCache.claude = null;
      cmdCache.codex = null;
      cmdCache.grok = null;
      cmdCache.cursor = null;
      cmdCache.kimi = null;
      cmdCache.opencode = null;
      cmdCache.agy = null;
    }
  }

  function cmdSubseqMatch(name, q) {
    let i = 0;
    for (let j = 0; j < name.length && i < q.length; j++) {
      if (name[j] === q[i]) i++;
    }
    return i === q.length;
  }

  function findCmdTokenAtCursor() {
    const ta = herdrClaudeEls.input;
    if (!ta) return null;
    const value = ta.value || '';
    const start = typeof ta.selectionStart === 'number' ? ta.selectionStart : value.length;
    const end = typeof ta.selectionEnd === 'number' ? ta.selectionEnd : start;
    if (start !== end) return null;
    const beforeCursor = value.slice(0, start);
    const sigils = cmdSigilsForBackend(currentBackend());
    let best = null;
    for (let s = 0; s < sigils.length; s++) {
      const sigil = sigils[s];
      const idx = beforeCursor.lastIndexOf(sigil);
      if (idx < 0 || (best && idx < best.start)) continue;
      const token = beforeCursor.slice(idx, start);
      if (!/^[\/$][^\s\/$]*$/.test(token)) continue;
      const prev = idx > 0 ? beforeCursor[idx - 1] : '';
      // `/` only at token boundary (start or after whitespace)
      if (sigil === '/' && idx > 0 && !/\s/.test(prev)) continue;
      // `$` also after whitespace or start
      if (sigil === '$' && idx > 0 && !/\s/.test(prev)) continue;
      best = { start: idx, end: start, text: token };
    }
    return best;
  }

  function hideCmdPopup() {
    if (herdrClaudeEls.cmdPopup) herdrClaudeEls.cmdPopup.classList.remove('show');
    cmdMatched = [];
    cmdTokenRange = null;
    cmdActiveIdx = 0;
    cmdPopupMode = '';
    fileCompletionRequestSeq++;
  }

  function showCmdPopup(prefix) {
    const popup = herdrClaudeEls.cmdPopup;
    if (!popup) return;
    const backend = currentBackend();
    const cmds = cmdCache[backend] || [];
    if (!cmds.length) {
      hideCmdPopup();
      return;
    }
    const q = String(prefix || '').toLowerCase();
    const sigil = q[0];
    const pool = (sigil === '/' || sigil === '$')
      ? cmds.filter((c) => c && c.name && c.name[0] === sigil)
      : cmds;
    const ranked = [];
    for (let i = 0; i < pool.length; i++) {
      const c = pool[i];
      const name = String(c.name || '').toLowerCase();
      let rank;
      if (!q || q === '/' || q === '$') rank = 0;
      else if (name.startsWith(q)) rank = 0;
      else if (name.includes(q)) rank = 1;
      else if (cmdSubseqMatch(name, q)) rank = 2;
      else continue;
      ranked.push({ rank: rank, c: c });
    }
    ranked.sort((a, b) => a.rank - b.rank || String(a.c.name).localeCompare(String(b.c.name)));
    cmdMatched = ranked.map((r) => r.c);
    cmdPopupMode = 'command';
    popup.innerHTML = '';
    if (!cmdMatched.length) {
      hideCmdPopup();
      return;
    }
    cmdMatched.slice(0, 40).forEach((c, idx) => {
      const item = document.createElement('div');
      item.className = 'cl-cmd-item' + (idx === 0 ? ' active' : '');
      item.dataset.popupKind = 'command';
      item.dataset.cmd = c.name;
      item.innerHTML =
        '<span class="cl-cmd-name">' + escapeHtml(c.name) + '</span>' +
        '<span class="cl-cmd-desc">' + escapeHtml(c.description || '') + '</span>' +
        (c.source
          ? '<span class="cl-cmd-source">' + escapeHtml(c.source) + '</span>'
          : '');
      item.addEventListener('mousedown', (e) => {
        e.preventDefault();
        activatePopupItem(item);
      });
      item.addEventListener('touchend', (e) => {
        e.preventDefault();
        activatePopupItem(item);
      });
      popup.appendChild(item);
    });
    cmdActiveIdx = 0;
    popup.classList.add('show');
  }

  function insertCmdSelection(name) {
    const ta = herdrClaudeEls.input;
    if (!ta) return;
    const v = ta.value || '';
    const range = findCmdTokenAtCursor() || cmdTokenRange;
    if (range) {
      ta.value = v.slice(0, range.start) + name + v.slice(range.end);
      const pos = range.start + name.length;
      try { ta.setSelectionRange(pos, pos); } catch (_) {}
    } else {
      ta.value = name + (v ? ' ' + v : '');
      try { ta.setSelectionRange(name.length, name.length); } catch (_) {}
    }
    try { ta.focus({ preventScroll: true }); } catch (_) { try { ta.focus(); } catch (_) {} }
    hideCmdPopup();
    touchCurrentPaneDraft();
  }

  function currentWorkspaceFileRoot() {
    const group = currentTargetWorkspaceGroup();
    const cwd = String((group && group.cwd) || (claudeTarget && claudeTarget.cwd) || '');
    const apiRel = workspaceCwdToFileApiRel(cwd, STUDY_ROOT);
    if (apiRel == null) return null;
    return { cwd: cwd, apiRel: apiRel };
  }

  function findFileMentionAtCursor() {
    const ta = herdrClaudeEls.input;
    if (!ta) return null;
    const value = ta.value || '';
    const start = typeof ta.selectionStart === 'number' ? ta.selectionStart : value.length;
    const end = typeof ta.selectionEnd === 'number' ? ta.selectionEnd : start;
    return parseFileMentionToken(value, start, end);
  }

  function fileCompletionApiPath(rootRel, directory) {
    return [String(rootRel || '').replace(/^\/+|\/+$/g, ''), String(directory || '').replace(/^\/+|\/+$/g, '')]
      .filter(Boolean)
      .join('/');
  }

  async function loadFileCompletionItems(apiRel) {
    const key = String(apiRel || '');
    const now = Date.now();
    const cached = fileCompletionCache.get(key);
    if (cached && cached.items && cached.expiresAt > now) return cached.items;
    if (cached && cached.promise) return cached.promise;
    const request = apiFetch('/ls?path=' + encodeURIComponent(key)).then(body => {
      const items = body && Array.isArray(body.items) ? body.items : [];
      fileCompletionCache.set(key, { items: items, expiresAt: Date.now() + FILE_COMPLETION_TTL_MS });
      return items;
    }).catch(error => {
      const live = fileCompletionCache.get(key);
      if (live && live.promise === request) fileCompletionCache.delete(key);
      throw error;
    });
    fileCompletionCache.set(key, { promise: request, expiresAt: 0 });
    return request;
  }

  function showFileMentionPopup(token, items) {
    const popup = herdrClaudeEls.cmdPopup;
    if (!popup || !token) return;
    const matched = filterFileMentionItems(items, token.query, token.depth).slice(0, 40);
    popup.innerHTML = '';
    if (!matched.length) {
      hideCmdPopup();
      return;
    }
    cmdPopupMode = 'file';
    cmdMatched = matched;
    cmdTokenRange = token;
    matched.forEach((entry, idx) => {
      const item = document.createElement('div');
      item.className = 'cl-cmd-item' + (idx === 0 ? ' active' : '');
      item.dataset.popupKind = entry.type === 'dir' ? 'dir' : 'file';
      item.dataset.path = (token.directory ? token.directory + '/' : '') + entry.name;
      const name = document.createElement('span');
      name.className = 'cl-cmd-name';
      name.textContent = entry.mentionName;
      const desc = document.createElement('span');
      desc.className = 'cl-cmd-desc';
      desc.textContent = entry.type === 'dir' ? '目录 · Enter 下钻一层' : '当前 Workspace 文件';
      const source = document.createElement('span');
      source.className = 'cl-cmd-source';
      source.textContent = entry.type === 'dir' ? '目录' : '文件';
      item.appendChild(name);
      item.appendChild(desc);
      item.appendChild(source);
      item.addEventListener('mousedown', event => {
        event.preventDefault();
        activatePopupItem(item);
      });
      item.addEventListener('touchend', event => {
        event.preventDefault();
        activatePopupItem(item);
      });
      popup.appendChild(item);
    });
    cmdActiveIdx = 0;
    popup.classList.add('show');
  }

  function insertFileMentionSelection(path, isDirectory) {
    const ta = herdrClaudeEls.input;
    if (!ta) return;
    const range = findFileMentionAtCursor() || cmdTokenRange;
    if (!range) {
      hideCmdPopup();
      return;
    }
    const replacement = '@' + String(path || '') + (isDirectory ? '/' : '');
    const next = replaceCompletionRange(ta.value || '', range, replacement);
    ta.value = next.value;
    try { ta.setSelectionRange(next.cursor, next.cursor); } catch (_) {}
    try { ta.focus({ preventScroll: true }); } catch (_) { try { ta.focus(); } catch (_) {} }
    hideCmdPopup();
    touchCurrentPaneDraft();
    if (isDirectory) onComposerInputForCmdPopup();
  }

  function activatePopupItem(item) {
    if (!item) return;
    const kind = item.dataset.popupKind || (cmdPopupMode === 'file' ? 'file' : 'command');
    if (kind === 'dir' || kind === 'file') {
      insertFileMentionSelection(item.dataset.path || '', kind === 'dir');
      return;
    }
    insertCmdSelection(item.dataset.cmd || '');
  }

  async function showFileMentionForToken(token) {
    const backend = currentBackend();
    if (backend === 'terminal' || backend === 'shell' || backend === 'zsh') {
      hideCmdPopup();
      return;
    }
    const root = currentWorkspaceFileRoot();
    if (!root) {
      hideCmdPopup();
      return;
    }
    const paneId = String((claudeTarget && claudeTarget.id) || '');
    const apiRel = fileCompletionApiPath(root.apiRel, token.directory);
    const requestSeq = ++fileCompletionRequestSeq;
    try {
      const items = await loadFileCompletionItems(apiRel);
      const liveRoot = currentWorkspaceFileRoot();
      const liveToken = findFileMentionAtCursor();
      if (requestSeq !== fileCompletionRequestSeq
        || !liveRoot
        || liveRoot.cwd !== root.cwd
        || String((claudeTarget && claudeTarget.id) || '') !== paneId
        || !liveToken
        || liveToken.start !== token.start
        || liveToken.end !== token.end
        || liveToken.text !== token.text
        || liveToken.fullText !== token.fullText) return;
      showFileMentionPopup(liveToken, items);
    } catch (_) {
      if (requestSeq === fileCompletionRequestSeq) hideCmdPopup();
    }
  }

  async function onComposerInputForCmdPopup() {
    const backend = currentBackend();
    if (backend === 'terminal' || backend === 'shell' || backend === 'zsh') {
      hideCmdPopup();
      return;
    }
    const fileToken = findFileMentionAtCursor();
    if (fileToken) {
      showFileMentionForToken(fileToken);
      return;
    }
    const requestSeq = ++fileCompletionRequestSeq;
    const token = findCmdTokenAtCursor();
    if (!token) {
      hideCmdPopup();
      return;
    }
    await ensureCommandsForBackend(backend);
    if (requestSeq !== fileCompletionRequestSeq) return;
    const live = findCmdTokenAtCursor();
    if (!live || live.text !== token.text || live.start !== token.start) {
      hideCmdPopup();
      return;
    }
    cmdTokenRange = live;
    showCmdPopup(live.text);
  }

  function initClaude() {
    if (claudeInitializedFlag) {
      refreshClaude({ preserveDirectorySession: true });
      return;
    }
    claudeInitializedFlag = true;
    refreshHostDevices();
    ensureIndicatorLedgerLoaded();
    scheduleIndicatorExpiryTimer();
    bindAgentUi();
    bindClaudeVisibilityLifecycle();
    const restoreWorkspace = isHerdrInWorkspaceSession();
    claudeForcePicker = !restoreWorkspace;
    refreshClaude({ preserveDirectorySession: restoreWorkspace }).finally(function () {
      startClaudeEvents();
      startClaudePolling();
    });
  }

  // Terminal's H picker uses the same selection transaction as the Agent UI.
  // Validate the final pane so Terminal never connects to a stale or different
  // pane when a concurrent inventory refresh changes the Agent selection.
  window.__herdrSelectTerminalPane = async function selectTerminalPane(pane) {
    if (!pane || !pane.id) throw new Error('无效 Agent pane');
    const selected = await selectHerdrPane(pane);
    if (!selected || String(selected.id || '') !== String(pane.id)) {
      throw new Error('Agent 选择未生效，请刷新后重试');
    }
    return selected;
  };

  window.__herdrEnsureSystemShell = async function ensureSystemShell() {
    await hostPathsReady;
    const primary = herdrPrimarySession || 'remote-code';
    const snap = herdrSnapshot || await rtFetch('/snapshot');
    herdrSnapshot = snap;
    const existing = findSystemShell(snap);
    if (existing) return existing;
    // Terminal system shell always lives on the WEB primary named session.
    const ws = await rtFetch('/workspaces', {
      method: 'POST',
      body: JSON.stringify({
        runtime: runtimeForSession(primary),
        runtime_session: primary,
        cwd: HERDR_SYSTEM_SHELL_CWD,
        label: HERDR_SYSTEM_WORKSPACE_LABEL,
      }),
    });
    if (ws && ws.root_pane_id) {
      return {
        id: ws.root_pane_id,
        label: 'system',
        cwd: HERDR_SYSTEM_SHELL_CWD,
        backend: 'shell',
        runtime_session: primary,
      };
    }
    const again = await rtFetch('/snapshot');
    herdrSnapshot = again;
    const found = findSystemShell(again);
    if (!found) throw new Error('Network Error: system shell missing');
    return found;
  };

  window.__herdrHostSwitch = Object.freeze({
    renderHostSwitch: renderHostSwitch,
    refreshHostDevices: refreshHostDevices,
    navigateToHost: navigateToHost,
  });

  initBottomTmuxPreference();
  refreshHostDevices();
