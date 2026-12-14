  // Markdown viewer
  function downloadFile(path) {
    const a = document.createElement('a');
    a.href = API + '/download?path=' + encodeURIComponent(path);
    a.download = path.split('/').pop();
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
  }

  let currentMdPath = '';
  function openMarkdown(path) {
    currentMdPath = path;
    logEvent('md_open', {file: path});
    document.getElementById('md-title').textContent = path.split('/').pop();
    document.getElementById('md-body').innerHTML = '<div class="file-loading">加载中...</div>';
    document.getElementById('md-viewer').classList.add('open');
    fetch(API + '/read?path=' + encodeURIComponent(path))
      .then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(data => { document.getElementById('md-body').innerHTML = DOMPurify.sanitize(data.html); })
      .catch(err => {
        const body = document.getElementById('md-body');
        body.innerHTML = '';
        const p = document.createElement('p');
        p.style.color = 'var(--red)';
        p.textContent = '加载失败: ' + err.message;
        body.appendChild(p);
      });
  }
  document.getElementById('md-back').addEventListener('click', () => {
    document.getElementById('md-viewer').classList.remove('open');
  });
  document.getElementById('md-download').addEventListener('click', () => {
    if (currentMdPath) downloadFile(currentMdPath);
  });

  // HTML viewer
  let currentHtmlPath = '';
  function openHtml(path) {
    currentHtmlPath = path;
    logEvent('html_open', {file: path});
    document.getElementById('html-title').textContent = path.split('/').pop();
    const frame = document.getElementById('html-frame');
    frame.src = '';
    document.getElementById('html-viewer').classList.add('open');
    fetch(API + '/read?path=' + encodeURIComponent(path))
      .then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(data => {
        const blob = new Blob([data.raw], {type: 'text/html; charset=utf-8'});
        frame.src = URL.createObjectURL(blob);
      })
      .catch(err => {
        const errHtml = '<p style="color:red;padding:16px">加载失败: ' + err.message + '</p>';
        const blob = new Blob([errHtml], {type: 'text/html'});
        frame.src = URL.createObjectURL(blob);
      });
  }
  document.getElementById('html-back').addEventListener('click', () => {
    const frame = document.getElementById('html-frame');
    if (frame.src) URL.revokeObjectURL(frame.src);
    frame.src = '';
    document.getElementById('html-viewer').classList.remove('open');
  });
  document.getElementById('html-download').addEventListener('click', () => {
    if (currentHtmlPath) downloadFile(currentHtmlPath);
  });

  // Image viewer
  function openImage(path) {
    document.getElementById('img-preview').src = API + '/read?path=' + encodeURIComponent(path);
    document.getElementById('img-viewer').classList.add('open');
  }

  // Upload
  const uploadInput = document.getElementById('upload-input');
  const uploadTrigger = document.getElementById('btn-upload');
  const uploadIdleLabel = '+ 上传文件';
  let fileUploadBusy = false;

  function setFileUploadState(busy, completed, total) {
    fileUploadBusy = !!busy;
    uploadInput.disabled = fileUploadBusy;
    uploadTrigger.setAttribute('aria-disabled', fileUploadBusy ? 'true' : 'false');
    uploadTrigger.setAttribute('aria-busy', fileUploadBusy ? 'true' : 'false');
    uploadTrigger.textContent = fileUploadBusy
      ? ('上传中 ' + Number(completed || 0) + '/' + Number(total || 0))
      : uploadIdleLabel;
  }

  async function uploadFailureMessage(response) {
    if (Number(response && response.status) === 413) {
      return '文件过大，单个文件需小于 50 MB';
    }
    let detail = '';
    try {
      const body = await response.json();
      if (typeof body.detail === 'string') detail = body.detail;
      else if (body.detail && typeof body.detail === 'object') {
        detail = body.detail.message || body.detail.code || '';
      }
      if (!detail) detail = body.message || '';
    } catch (_) {}
    return detail || ('HTTP ' + Number((response && response.status) || 0));
  }

  async function uploadFileToDirectory(file, directory) {
    const fd = new FormData();
    fd.append('path', directory);
    fd.append('file', file);
    const response = await fetch(API + '/upload', { method: 'POST', body: fd });
    if (!response.ok) throw new Error(await uploadFailureMessage(response));
    const result = await response.json();
    logEvent('file_upload', { name: file.name, size: file.size, dir: directory });
    return result;
  }

  async function uploadSelectedFiles(fileList) {
    const files = Array.from(fileList || []);
    if (!files.length || fileUploadBusy) return;
    const uploadPath = currentPath;
    const results = [];
    uploadInput.value = '';
    setFileUploadState(true, 0, files.length);
    try {
      for (let index = 0; index < files.length; index += 1) {
        const file = files[index];
        try {
          await uploadFileToDirectory(file, uploadPath);
          results.push({ ok: true, file: file });
        } catch (error) {
          results.push({ ok: false, file: file, error: error });
        }
        setFileUploadState(true, index + 1, files.length);
      }

      const successes = results.filter(item => item.ok);
      const failures = results.filter(item => !item.ok);
      if (successes.length && currentPath === uploadPath) loadDir(currentPath);
      if (failures.length) {
        showToast('上传完成：成功 ' + successes.length + ' 个，失败 ' + failures.length + ' 个');
        alert(
          '以下文件上传失败：\n'
          + failures.map(item => (
            '- ' + item.file.name + '：' + ((item.error && item.error.message) || 'Network Error')
          )).join('\n')
        );
      } else if (successes.length === 1) {
        showToast('已上传：' + successes[0].file.name);
      } else {
        showToast('已上传 ' + successes.length + ' 个文件');
      }
    } finally {
      setFileUploadState(false, 0, 0);
    }
  }

  uploadTrigger.addEventListener('click', event => {
    if (fileUploadBusy) event.preventDefault();
  });
  uploadTrigger.addEventListener('keydown', event => {
    if (!['Enter', ' '].includes(event.key) || fileUploadBusy) return;
    event.preventDefault();
    uploadInput.click();
  });
  uploadInput.addEventListener('change', () => {
    uploadSelectedFiles(uploadInput.files);
  });

  // Back
  const btnBack = document.getElementById('btn-back');
  btnBack.addEventListener('click', () => {
    if (!currentPath) return;
    const parent = currentPath.includes('/') ? currentPath.substring(0, currentPath.lastIndexOf('/')) : '';
    loadDir(parent);
  });

  // Mkdir
  document.getElementById('btn-mkdir').addEventListener('click', () => {
    const name = prompt('文件夹名称');
    if (!name) return;
    const path = currentPath ? currentPath + '/' + name : name;
    fetch(API + '/mkdir', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({path})})
      .then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(() => loadDir(currentPath))
      .catch(err => alert('创建失败: ' + err.message));
  });

  // 刷新
  document.getElementById('btn-refresh').addEventListener('click', () => loadDir(currentPath));

  // 编辑模式
  document.getElementById('btn-edit').addEventListener('click', () => {
    if (editMode && selectedFiles.size > 0) {
      // 批量删除
      if (!confirm('删除选中的 ' + selectedFiles.size + ' 个文件？')) return;
      const promises = Array.from(selectedFiles).map(p =>
        fetch(API + '/rm?path=' + encodeURIComponent(p), {method:'DELETE'})
          .then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); })
      );
      Promise.all(promises)
        .then(() => { showToast('删除成功'); selectedFiles.clear(); setEditMode(false); loadDir(currentPath); })
        .catch(err => alert('删除失败: ' + err.message));
    } else {
      setEditMode(!editMode);
    }
  });

  function setEditMode(on) {
    editMode = on;
    selectedFiles.clear();
    fileList.classList.toggle('edit-mode', on);
    const btn = document.getElementById('btn-edit');
    btn.textContent = on ? '完成' : '编辑';
    btn.style.color = 'var(--yellow)';
    btn.style.borderColor = 'var(--yellow)';
  }

  // 排序切换
  document.getElementById('btn-sort').addEventListener('click', () => {
    sortBy = sortBy === 'time' ? 'name' : 'time';
    document.getElementById('btn-sort').textContent = sortBy === 'time' ? '时间↓' : '名称↓';
    loadDir(currentPath);
  });

  // Initial load
  loadDir('');
