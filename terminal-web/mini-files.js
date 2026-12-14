  // =============================================
  // FILES PANEL
  // =============================================
  let currentPath = '';
  let sortBy = 'time'; // 'time' | 'name'
  let editMode = false;
  let selectedFiles = new Set();
  const fileList = document.getElementById('file-list');
  const pathBar = document.getElementById('path-bar');
  const toastEl = document.getElementById('toast');
  const copySheetEl = document.getElementById('copy-sheet');
  const copyTextEl = document.getElementById('copy-text');
  const copyNowBtn = document.getElementById('copy-now-btn');
  const copySelectBtn = document.getElementById('copy-select-btn');
  const copyCloseBtn = document.getElementById('copy-close-btn');
  const styleCurrentEl = document.getElementById('style-current');
  const zoomOutSettingBtn = document.getElementById('setting-zoom-out');
  const zoomInSettingBtn = document.getElementById('setting-zoom-in');
  const zoomValueEl = document.getElementById('setting-zoom-value');
  const pageZoomOutSettingBtn = document.getElementById('setting-page-zoom-out');
  const pageZoomInSettingBtn = document.getElementById('setting-page-zoom-in');
  const pageZoomResetSettingBtn = document.getElementById('setting-page-zoom-reset');
  const pageZoomValueEl = document.getElementById('setting-page-zoom-value');

  function showToast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.add('show');
    setTimeout(() => toastEl.classList.remove('show'), 1500);
  }

  function openCopySheet(text) {
    copyTextEl.value = text || '';
    copySheetEl.classList.add('show');
    copyTextEl.focus({preventScroll:true});
  }
  function closeCopySheet() {
    copySheetEl.classList.remove('show');
  }
  async function copyFromSheet() {
    const text = (copyTextEl.value || '').trimEnd();
    if (!text) { showToast('没有内容'); return false; }
    copyTextEl.focus({preventScroll:true});
    copyTextEl.select();
    if (navigator.clipboard && window.isSecureContext) {
      try {
        await navigator.clipboard.writeText(text);
        showToast('已复制');
        closeCopySheet();
        return true;
      } catch (e) {}
    }
    try {
      const ok = document.execCommand('copy');
      if (ok) {
        showToast('已复制');
        closeCopySheet();
        return true;
      }
    } catch (e) {}
    showToast('请点全选后复制');
    return false;
  }
  copyCloseBtn.addEventListener('click', closeCopySheet);
  copyNowBtn.addEventListener('click', () => { copyFromSheet(); });
  copySelectBtn.addEventListener('click', () => { copyTextEl.focus(); copyTextEl.select(); });
  copySheetEl.addEventListener('click', (e) => { if (e.target === copySheetEl) closeCopySheet(); });

  // Paste Sheet
  const pasteSheetEl = document.getElementById('paste-sheet');
  const pasteTextEl = document.getElementById('paste-text');
  function openPasteSheet() {
    pasteTextEl.value = '';
    pasteSheetEl.classList.add('show');
    pasteTextEl.focus({preventScroll:true});
    // 尝试自动填入剪贴板（成功则用户直接点发送即可）
    if (navigator.clipboard && navigator.clipboard.readText) {
      navigator.clipboard.readText()
        .then(t => { if (t && !pasteTextEl.value) pasteTextEl.value = t; })
        .catch(() => {});
    }
  }
  function closePasteSheet() {
    pasteSheetEl.classList.remove('show');
    focusTerminal();
  }
  document.getElementById('paste-send-btn').addEventListener('click', () => {
    const text = pasteTextEl.value;
    if (!text) { showToast('内容为空'); return; }
    wsSend(text, {cancelCopyMode:true});
    showToast('已发送');
    closePasteSheet();
  });
  document.getElementById('paste-close-btn').addEventListener('click', closePasteSheet);
  pasteSheetEl.addEventListener('click', (e) => { if (e.target === pasteSheetEl) closePasteSheet(); });

  function currentViewportY(buf) {
    if (!buf) return 0;
    if (Number.isFinite(buf.viewportY)) return buf.viewportY;
    if (Number.isFinite(buf.ydisp)) return buf.ydisp;
    if (Number.isFinite(buf.baseY)) return buf.baseY;
    return 0;
  }

  function getVisibleTerminalText() {
    const rows = document.querySelector('.xterm-rows');
    return (rows && rows.innerText) ? rows.innerText.trimEnd() : '';
  }

  async function copyTextSmart(text) {
    if (!text) return false;
    if (navigator.clipboard && window.isSecureContext) {
      try { await navigator.clipboard.writeText(text); return true; } catch (e) {}
    }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      try { ta.focus({preventScroll:true}); } catch(_) { ta.focus(); }
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      if (ok) return true;
    } catch (e) {}
    openCopySheet(text);
    return false;
  }

  const ICONS = {
    dir: '📂',
    md: '📄',
    html: '🌐',
    img: '🖼️',
    code: '📜',
    default: '📎',
  };

  function fileIcon(name, type) {
    if (type === 'dir') return ICONS.dir;
    const ext = name.split('.').pop().toLowerCase();
    if (ext === 'md') return ICONS.md;
    if (['html','htm'].includes(ext)) return ICONS.html;
    if (['png','jpg','jpeg','gif','webp','svg'].includes(ext)) return ICONS.img;
    if (['py','js','ts','sh','json','yaml','yml','toml','css'].includes(ext)) return ICONS.code;
    return ICONS.default;
  }

  function formatSize(bytes) {
    if (bytes == null) return '';
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024*1024) return (bytes/1024).toFixed(1) + ' KB';
    return (bytes/1024/1024).toFixed(1) + ' MB';
  }

  function renderPathBar(path) {
    pathBar.innerHTML = '';
    const parts = ['~'].concat(path ? path.split('/') : []);
    parts.forEach((p, i) => {
      if (i > 0) { const sep = document.createElement('span'); sep.className='sep'; sep.textContent=' / '; pathBar.appendChild(sep); }
      const seg = document.createElement('span');
      seg.textContent = p;
      seg.addEventListener('click', () => {
        // ~ = root, otherwise join parts 1..i
        const target = i === 0 ? '' : parts.slice(1, i+1).join('/');
        loadDir(target);
      });
      pathBar.appendChild(seg);
    });
  }

  function loadDir(path) {
    currentPath = path;
    renderPathBar(path);
    document.getElementById('btn-back').disabled = !path;
    logEvent('dir_browse', {path: path || '~'});
    fileList.innerHTML = '<div class="file-loading">加载中...</div>';
    fetch(API + '/ls?path=' + encodeURIComponent(path))
      .then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(data => {
        fileList.innerHTML = '';
        // 返回上级
        if (path) {
          const parent = path.includes('/') ? path.substring(0, path.lastIndexOf('/')) : '';
          const item = makeFileItem('..', 'dir', '返回上级', null);
          item.addEventListener('click', () => loadDir(parent));
          fileList.appendChild(item);
        }
        if (data.items.length === 0 && !path) {
          fileList.innerHTML = '<div class="file-empty">空目录</div>';
          return;
        }
        // 排序：文件夹在前，然后按选择的排序方式
        const items = data.items.slice();
        items.sort((a, b) => {
          if (a.type !== b.type) return a.type === 'dir' ? -1 : 1;
          if (sortBy === 'time') return (b.mtime || '').localeCompare(a.mtime || '');
          return a.name.toLowerCase().localeCompare(b.name.toLowerCase());
        });
        items.forEach(f => {
          const meta = f.type === 'dir' ? '文件夹' : (formatSize(f.size) + ' · ' + f.mtime);
          const item = makeFileItem(f.name, f.type, meta, f.type === 'file' ? f.name : null);
          const fullPath = path ? path + '/' + f.name : f.name;
          item.addEventListener('click', (e) => {
            if (e.target.closest('.file-del') || e.target.closest('.file-check')) return;
            if (editMode) { toggleSelect(item, fullPath); return; }
            if (f.type === 'dir') { loadDir(fullPath); return; }
            const ext = f.name.split('.').pop().toLowerCase();
            if (ext === 'md') { openMarkdown(fullPath); return; }
            if (['html','htm'].includes(ext)) { openHtml(fullPath); return; }
            if (['png','jpg','jpeg','gif','webp','svg'].includes(ext)) { openImage(fullPath); return; }
            // 其他文件直接下载
            downloadFile(fullPath);
          });
          fileList.appendChild(item);
        });
      })
      .catch(err => {
        fileList.innerHTML = '';
        const empty = document.createElement('div');
        empty.className = 'file-empty';
        empty.textContent = '加载失败: ' + err.message;
        fileList.appendChild(empty);
      });
  }

  function makeFileItem(name, type, meta, deletable) {
    const div = document.createElement('div');
    div.className = 'file-item';
    const fullPath = currentPath ? currentPath + '/' + name : name;
    div.innerHTML =
      '<div class="file-check" data-path="' + esc(fullPath) + '"></div>' +
      '<div class="file-icon">' + fileIcon(name, type) + '</div>' +
      '<div class="file-info"><div class="file-name">' + esc(name) + '</div>' +
      '<div class="file-meta">' + esc(meta) + '</div></div>';
    if (deletable) {
      const btn = document.createElement('button');
      btn.className = 'file-del';
      btn.textContent = '×';
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (!confirm('删除 ' + name + '？')) return;
        fetch(API + '/rm?path=' + encodeURIComponent(fullPath), {method:'DELETE'})
          .then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
          .then(() => { logEvent('file_delete', {file: fullPath}); showToast('删除成功'); loadDir(currentPath); })
          .catch(err => alert('删除失败: ' + err.message));
      });
      div.appendChild(btn);
    }
    // checkbox 点击
    div.querySelector('.file-check').addEventListener('click', (e) => {
      e.stopPropagation();
      toggleSelect(div, fullPath);
    });
    return div;
  }

  function toggleSelect(item, path) {
    const check = item.querySelector('.file-check');
    if (selectedFiles.has(path)) {
      selectedFiles.delete(path);
      check.classList.remove('checked');
      check.textContent = '';
    } else {
      selectedFiles.add(path);
      check.classList.add('checked');
      check.textContent = '✓';
    }
    updateEditBar();
  }

  function updateEditBar() {
    const editBtn = document.getElementById('btn-edit');
    if (editMode && selectedFiles.size > 0) {
      editBtn.textContent = '删除(' + selectedFiles.size + ')';
      editBtn.style.color = 'var(--red)';
      editBtn.style.borderColor = 'var(--red)';
    } else if (editMode) {
      editBtn.textContent = '完成';
      editBtn.style.color = 'var(--yellow)';
      editBtn.style.borderColor = 'var(--yellow)';
    }
  }

  function esc(s) { const d=document.createElement('div'); d.textContent=s; return d.innerHTML; }
