import * as pdfjsLib from 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.0.269/build/pdf.min.mjs';
pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.0.269/build/pdf.worker.min.mjs';

const DB_NAME = 'scanvault_db';
const DB_STORE = 'handles';
const HANDLE_KEY = 'root_dir_handle';

const DEFAULT_SETTINGS = {
  darkMode: true,
  viewerDark: true,
  thumbnails: false,
  jpegQuality: 0.92,
  sortOrder: {}
};

const state = {
  settings: { ...DEFAULT_SETTINGS },
  rootHandle: null,
  pathStack: [],
  entries: [],
  selectedNames: new Set(),
  selectMode: false,
  activeMenuEntry: null,
  // Scan session (native camera)
  capturedPages: [], // [{ dataUrl }]
  activePageIndex: -1,
  retakeMode: false,
  // Cropper
  cropImg: null,
  cropCorners: [],
  draggingCornerIdx: -1,
  // PDF viewer
  viewerFile: null,
  viewerPdf: null,
  viewerZoom: 1.0,
  viewerMatches: [],
  viewerMatchIdx: -1
};

const $ = (id) => document.getElementById(id);

function toast(msg, ms = 2400) {
  const el = $('toast');
  el.textContent = msg;
  el.style.display = 'block';
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { el.style.display = 'none'; }, ms);
}

// --- Hardware Back Button / Browser History Management ---
function pushModalState(modalName) {
  history.pushState({ modal: modalName }, '');
}

window.addEventListener('popstate', () => {
  // Close top-most open modal instead of exiting the app
  if ($('cropModal').style.display !== 'none') {
    $('cropModal').style.display = 'none';
    return;
  }
  if ($('viewerModal').style.display !== 'none') {
    closeViewerInternal();
    return;
  }
  if ($('settingsModal').style.display !== 'none') {
    $('settingsModal').style.display = 'none';
    return;
  }
  if ($('scanSessionModal').style.display !== 'none') {
    $('scanSessionModal').style.display = 'none';
    return;
  }
  if ($('itemMenuModal').style.display !== 'none') {
    $('itemMenuModal').style.display = 'none';
    return;
  }
  if ($('folderDeleteModal').style.display !== 'none') {
    $('folderDeleteModal').style.display = 'none';
    return;
  }
  if (state.pathStack.length > 1) {
    state.pathStack.pop();
    refreshEntries($('searchInput').value);
  }
});

// --- IndexedDB for FileSystemDirectoryHandle persistence ---
function openHandleDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(DB_STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function saveRootHandle(handle) {
  const db = await openHandleDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(DB_STORE, 'readwrite');
    tx.objectStore(DB_STORE).put(handle, HANDLE_KEY);
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });
}

async function loadSavedHandle() {
  try {
    const db = await openHandleDB();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(DB_STORE, 'readonly');
      const req = tx.objectStore(DB_STORE).get(HANDLE_KEY);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

function loadSettings() {
  try {
    const raw = localStorage.getItem('scanvault_settings');
    if (raw) state.settings = { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
  } catch {}
  applyTheme();
}

function saveSettings() {
  localStorage.setItem('scanvault_settings', JSON.stringify(state.settings));
  applyTheme();
}

function applyTheme() {
  document.documentElement.setAttribute('data-theme', state.settings.darkMode ? 'dark' : 'light');
  $('themeToggleBtn').textContent = state.settings.darkMode ? '☀️' : '🌙';
  $('settingsDarkMode').checked = state.settings.darkMode;
  $('settingsViewerDark').checked = state.settings.viewerDark;
  $('settingsThumbnails').checked = state.settings.thumbnails;
  $('settingsQuality').value = state.settings.jpegQuality;
}

function currentDirHandle() {
  if (!state.pathStack.length) return state.rootHandle;
  return state.pathStack[state.pathStack.length - 1].handle;
}

function currentPathKey() {
  return '/' + state.pathStack.map((p) => p.name).join('/');
}

async function ensurePermission(handle, mode = 'readwrite') {
  if (!handle) return false;
  if ((await handle.queryPermission({ mode })) === 'granted') return true;
  if ((await handle.requestPermission({ mode })) === 'granted') return true;
  return false;
}

async function pickRootFolder() {
  if (!('showDirectoryPicker' in window)) {
    toast('File System Access API requires Chrome/Edge on HTTPS.');
    return;
  }
  try {
    const handle = await window.showDirectoryPicker({ mode: 'readwrite' });
    state.rootHandle = handle;
    state.pathStack = [{ name: handle.name, handle }];
    await saveRootHandle(handle);
    $('permissionBanner').style.display = 'none';
    await refreshEntries();
    toast(`Linked folder: ${handle.name}`);
  } catch (err) {
    if (err.name !== 'AbortError') toast('Could not link folder.');
  }
}

async function reconnectRootFolder() {
  const saved = await loadSavedHandle();
  if (!saved) return pickRootFolder();
  const ok = await ensurePermission(saved, 'readwrite');
  if (ok) {
    state.rootHandle = saved;
    if (!state.pathStack.length) state.pathStack = [{ name: saved.name, handle: saved }];
    $('permissionBanner').style.display = 'none';
    await refreshEntries();
    toast('Folder access restored.');
  } else {
    toast('Permission not granted.');
  }
}

async function refreshEntries(query = '') {
  const dir = currentDirHandle();
  const listEl = $('explorerList');
  listEl.innerHTML = '';

  if (!dir) {
    $('emptyState').style.display = 'block';
    listEl.appendChild($('emptyState'));
    return;
  }

  const q = query.trim().toLowerCase();
  const items = [];

  if (q) {
    await collectRecursive(state.rootHandle, '', q, items);
  } else {
    for await (const [name, handle] of dir.entries()) {
      items.push({ name, kind: handle.kind, handle, relPath: name });
    }
    const order = state.settings.sortOrder[currentPathKey()] || [];
    items.sort((a, b) => {
      const ia = order.indexOf(a.name);
      const ib = order.indexOf(b.name);
      if (ia !== -1 || ib !== -1) return (ia === -1 ? 9999 : ia) - (ib === -1 ? 9999 : ib);
      if (a.kind !== b.kind) return a.kind === 'directory' ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
  }

  state.entries = items;
  updateBreadcrumb();

  if (!items.length) {
    listEl.innerHTML = '<div class="empty-state"><p>No matching PDFs or folders.</p></div>';
    return;
  }

  for (const item of items) {
    const row = document.createElement('div');
    row.className = 'entry-row' + (state.selectedNames.has(item.relPath) ? ' selected' : '');
    row.draggable = !q;
    row.dataset.name = item.name;

    const iconDiv = document.createElement('div');
    iconDiv.className = 'entry-icon';
    if (item.kind === 'directory') {
      iconDiv.textContent = '📁';
    } else if (state.settings.thumbnails && item.name.toLowerCase().endsWith('.pdf')) {
      iconDiv.textContent = 'PDF';
      renderPdfThumbnail(item.handle, iconDiv);
    } else {
      iconDiv.textContent = 'PDF';
    }

    const metaDiv = document.createElement('div');
    metaDiv.className = 'entry-meta';
    metaDiv.innerHTML = `<div class="entry-name">${escapeHtml(item.name)}</div><div class="entry-sub">${q ? item.relPath : (item.kind === 'directory' ? 'Folder' : 'PDF Document')}</div>`;

    const mainDiv = document.createElement('div');
    mainDiv.className = 'entry-main';
    mainDiv.append(iconDiv, metaDiv);

    let pressTimer = null;
    mainDiv.addEventListener('pointerdown', () => {
      pressTimer = setTimeout(() => {
        state.selectMode = true;
        toggleSelect(item.relPath);
      }, 520);
    });
    mainDiv.addEventListener('pointerup', () => clearTimeout(pressTimer));
    mainDiv.addEventListener('pointerleave', () => clearTimeout(pressTimer));
    mainDiv.addEventListener('click', () => {
      if (state.selectMode) {
        toggleSelect(item.relPath);
        return;
      }
      if (item.kind === 'directory') {
        state.pathStack.push({ name: item.name, handle: item.handle });
        refreshEntries();
      } else {
        openPdfViewer(item);
      }
    });

    const controls = document.createElement('div');
    controls.className = 'entry-controls';

    const menuBtn = document.createElement('button');
    menuBtn.className = 'icon-btn small';
    menuBtn.textContent = '⋮';
    menuBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      openItemMenu(item);
    });
    controls.appendChild(menuBtn);

    if (!q) {
      const handleEl = document.createElement('span');
      handleEl.className = 'drag-handle';
      handleEl.textContent = '⋮⋮';
      handleEl.title = 'Drag to reorder';
      controls.appendChild(handleEl);
    }

    row.append(mainDiv, controls);

    if (!q) {
      row.addEventListener('dragstart', () => row.classList.add('dragging'));
      row.addEventListener('dragend', () => {
        row.classList.remove('dragging');
        const names = [...listEl.querySelectorAll('.entry-row')].map((el) => el.dataset.name);
        state.settings.sortOrder[currentPathKey()] = names;
        saveSettings();
      });
      row.addEventListener('dragover', (e) => {
        e.preventDefault();
        const dragging = listEl.querySelector('.dragging');
        if (!dragging || dragging === row) return;
        const rect = row.getBoundingClientRect();
        const before = e.clientY < rect.top + rect.height / 2;
        listEl.insertBefore(dragging, before ? row : row.nextSibling);
      });
    }

    listEl.appendChild(row);
  }
}

async function collectRecursive(dirHandle, prefix, q, out) {
  for await (const [name, handle] of dirHandle.entries()) {
    const relPath = prefix ? `${prefix}/${name}` : name;
    if (name.toLowerCase().includes(q)) {
      out.push({ name, kind: handle.kind, handle, relPath });
    }
    if (handle.kind === 'directory') {
      await collectRecursive(handle, relPath, q, out);
    }
  }
}

function updateBreadcrumb() {
  const names = state.pathStack.map((p) => p.name);
  $('breadcrumbBar').textContent = names.length ? '/' + names.join('/') : '/ (No folder linked)';
  $('backFolderBtn').style.display = state.pathStack.length > 1 ? 'inline-block' : 'none';
}

function toggleSelect(relPath) {
  if (state.selectedNames.has(relPath)) state.selectedNames.delete(relPath);
  else state.selectedNames.add(relPath);
  updateBatchBar();
  refreshEntries($('searchInput').value);
}

function updateBatchBar() {
  const count = state.selectedNames.size;
  $('batchBar').style.display = state.selectMode ? 'flex' : 'none';
  $('batchCountText').textContent = `${count} selected`;
}

// --- High-DPI PDF Viewer with Selectable Text Layer, Zoom & Find in PDF ---
async function openPdfViewer(item) {
  const file = await item.handle.getFile();
  state.viewerFile = file;
  state.viewerZoom = 1.0;
  state.viewerMatches = [];
  state.viewerMatchIdx = -1;
  $('viewerTitle').textContent = file.name;
  $('viewerZoomLabel').textContent = '100%';
  $('viewerFindBar').style.display = 'none';
  $('viewerFindInput').value = '';
  $('viewerFindCount').textContent = '0/0';

  const container = $('viewerContainer');
  container.innerHTML = '<p class="muted">Rendering high-DPI PDF...</p>';
  container.classList.toggle('doc-dark', state.settings.viewerDark);
  $('viewerModal').style.display = 'flex';
  pushModalState('viewer');

  const bytes = new Uint8Array(await file.arrayBuffer());
  state.viewerPdf = await pdfjsLib.getDocument({ data: bytes }).promise;
  await renderPdfPages();
}

function closeViewerInternal() {
  $('viewerModal').style.display = 'none';
  state.viewerPdf = null;
  state.viewerFile = null;
}

async function renderPdfPages() {
  const pdf = state.viewerPdf;
  if (!pdf) return;
  const container = $('viewerContainer');
  container.innerHTML = '';

  const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
  const availWidth = Math.max(280, container.clientWidth - 24);

  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p);
    const baseVp = page.getViewport({ scale: 1 });
    const cssScale = (availWidth / baseVp.width) * state.viewerZoom;
    const viewport = page.getViewport({ scale: cssScale });

    const wrap = document.createElement('div');
    wrap.className = 'pdf-page-wrap';
    wrap.style.width = `${Math.floor(viewport.width)}px`;
    wrap.style.height = `${Math.floor(viewport.height)}px`;
    wrap.style.setProperty('--scale-factor', viewport.scale);

    // High-DPI crisp canvas
    const canvas = document.createElement('canvas');
    canvas.width = Math.floor(viewport.width * dpr);
    canvas.height = Math.floor(viewport.height * dpr);
    canvas.style.width = `${Math.floor(viewport.width)}px`;
    canvas.style.height = `${Math.floor(viewport.height)}px`;
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    await page.render({ canvasContext: ctx, viewport }).promise;
    wrap.appendChild(canvas);

    // Selectable & searchable text layer
    const textLayerDiv = document.createElement('div');
    textLayerDiv.className = 'textLayer';
    textLayerDiv.style.width = `${Math.floor(viewport.width)}px`;
    textLayerDiv.style.height = `${Math.floor(viewport.height)}px`;
    wrap.appendChild(textLayerDiv);

    const textContent = await page.getTextContent();
    pdfjsLib.renderTextLayer({
      textContentSource: textContent,
      container: textLayerDiv,
      viewport,
      textDivs: []
    });

    container.appendChild(wrap);
  }

  // Re-apply active find highlight after zoom/resize
  const q = $('viewerFindInput').value.trim();
  if (q) runFindInPdf(q);
}

function runFindInPdf(rawQuery) {
  const q = rawQuery.trim().toLowerCase();
  document.querySelectorAll('.pdf-match, .pdf-match-active').forEach((el) => {
    el.classList.remove('pdf-match', 'pdf-match-active');
  });
  state.viewerMatches = [];
  state.viewerMatchIdx = -1;

  if (!q) {
    $('viewerFindCount').textContent = '0/0';
    return;
  }

  const spans = $('viewerContainer').querySelectorAll('.textLayer span');
  spans.forEach((sp) => {
    if (sp.textContent && sp.textContent.toLowerCase().includes(q)) {
      sp.classList.add('pdf-match');
      state.viewerMatches.push(sp);
    }
  });

  if (state.viewerMatches.length) {
    state.viewerMatchIdx = 0;
    focusMatch(0);
  } else {
    $('viewerFindCount').textContent = '0/0';
  }
}

function focusMatch(idx) {
  if (!state.viewerMatches.length) return;
  document.querySelectorAll('.pdf-match-active').forEach((el) => el.classList.remove('pdf-match-active'));
  const target = state.viewerMatches[idx];
  target.classList.add('pdf-match-active');
  target.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' });
  $('viewerFindCount').textContent = `${idx + 1}/${state.viewerMatches.length}`;
}

async function renderPdfThumbnail(fileHandle, targetEl) {
  try {
    const file = await fileHandle.getFile();
    const bytes = new Uint8Array(await file.arrayBuffer());
    const pdf = await pdfjsLib.getDocument({ data: bytes }).promise;
    const page = await pdf.getPage(1);
    const viewport = page.getViewport({ scale: 0.22 });
    const canvas = document.createElement('canvas');
    canvas.width = viewport.width;
    canvas.height = viewport.height;
    await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
    targetEl.innerHTML = '';
    const img = document.createElement('img');
    img.src = canvas.toDataURL('image/jpeg', 0.6);
    targetEl.appendChild(img);
  } catch {}
}

// --- Native Camera Batch Session ---
function renderScanSession() {
  const count = state.capturedPages.length;
  $('scanSessionTitle').textContent = `Scanned Pages (${count})`;
  const box = $('scanThumbs');
  box.innerHTML = '';
  state.capturedPages.forEach((p, idx) => {
    const img = document.createElement('img');
    img.src = p.dataUrl;
    img.className = 'thumb-item' + (idx === state.activePageIndex ? ' active' : '');
    img.addEventListener('click', () => {
      state.activePageIndex = idx;
      renderScanSession();
    });
    box.appendChild(img);
  });

  if (state.activePageIndex >= 0 && state.capturedPages[state.activePageIndex]) {
    $('scanActivePreview').src = state.capturedPages[state.activePageIndex].dataUrl;
    $('scanActivePreview').style.display = 'block';
  } else {
    $('scanActivePreview').style.display = 'none';
  }
}

// --- Interactive Draggable 4-Point Cropper ---
function openCropper(dataUrl) {
  const img = new Image();
  img.onload = () => {
    state.cropImg = img;
    const canvas = $('cropCanvas');
    canvas.width = img.width;
    canvas.height = img.height;
    resetCropCorners();
    drawCropper();
    $('cropModal').style.display = 'flex';
    pushModalState('crop');
  };
  img.src = dataUrl;
}

function resetCropCorners() {
  const img = state.cropImg;
  if (!img) return;
  const padX = img.width * 0.06;
  const padY = img.height * 0.06;
  state.cropCorners = [
    { x: padX, y: padY },
    { x: img.width - padX, y: padY },
    { x: img.width - padX, y: img.height - padY },
    { x: padX, y: img.height - padY }
  ];
}

function drawCropper() {
  const canvas = $('cropCanvas');
  const img = state.cropImg;
  if (!img) return;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0);

  // Subtle dark overlay outside polygon
  ctx.save();
  ctx.fillStyle = 'rgba(0,0,0,0.45)';
  ctx.beginPath();
  ctx.rect(0, 0, canvas.width, canvas.height);
  state.cropCorners.forEach((pt, i) => (i === 0 ? ctx.moveTo(pt.x, pt.y) : ctx.lineTo(pt.x, pt.y)));
  ctx.closePath();
  ctx.fill('evenodd');
  ctx.restore();

  // Crop border
  ctx.strokeStyle = '#38bdf8';
  ctx.lineWidth = Math.max(4, canvas.width * 0.006);
  ctx.beginPath();
  state.cropCorners.forEach((pt, i) => (i === 0 ? ctx.moveTo(pt.x, pt.y) : ctx.lineTo(pt.x, pt.y)));
  ctx.closePath();
  ctx.stroke();

  // Big draggable corner handles
  const r = Math.max(22, canvas.width * 0.032);
  for (const pt of state.cropCorners) {
    ctx.fillStyle = '#38bdf8';
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = Math.max(3, r * 0.16);
    ctx.stroke();
  }
}

function canvasPointFromEvent(canvas, e) {
  const rect = canvas.getBoundingClientRect();
  return {
    x: (e.clientX - rect.left) * (canvas.width / rect.width),
    y: (e.clientY - rect.top) * (canvas.height / rect.height)
  };
}

function setupCropperDrag() {
  const canvas = $('cropCanvas');
  canvas.addEventListener('pointerdown', (e) => {
    const pt = canvasPointFromEvent(canvas, e);
    const hitRadius = Math.max(44, canvas.width * 0.08);
    let best = -1;
    let bestDist = Infinity;
    state.cropCorners.forEach((c, i) => {
      const d = Math.hypot(c.x - pt.x, c.y - pt.y);
      if (d < bestDist && d <= hitRadius) {
        bestDist = d;
        best = i;
      }
    });
    if (best !== -1) {
      state.draggingCornerIdx = best;
      canvas.setPointerCapture(e.pointerId);
    }
  });

  canvas.addEventListener('pointermove', (e) => {
    if (state.draggingCornerIdx === -1) return;
    const pt = canvasPointFromEvent(canvas, e);
    state.cropCorners[state.draggingCornerIdx] = {
      x: Math.max(0, Math.min(canvas.width, pt.x)),
      y: Math.max(0, Math.min(canvas.height, pt.y))
    };
    drawCropper();
  });

  const stopDrag = () => { state.draggingCornerIdx = -1; };
  canvas.addEventListener('pointerup', stopDrag);
  canvas.addEventListener('pointercancel', stopDrag);
}

// --- Full-Resolution PDF Generation ---
async function createPdfFromImages(dataUrls, baseName = 'Scan') {
  const dir = currentDirHandle();
  if (!dir) return toast('Link a folder first.');
  const { jsPDF } = window.jspdf;
  const pdf = new jsPDF({ unit: 'pt', format: 'a4', compress: true });

  for (let i = 0; i < dataUrls.length; i++) {
    if (i > 0) pdf.addPage();
    const img = new Image();
    img.src = dataUrls[i];
    await new Promise((r) => (img.onload = r));
    const pageW = pdf.internal.pageSize.getWidth();
    const pageH = pdf.internal.pageSize.getHeight();
    const ratio = Math.min(pageW / img.width, pageH / img.height);
    const w = img.width * ratio;
    const h = img.height * ratio;
    pdf.addImage(dataUrls[i], 'JPEG', (pageW - w) / 2, (pageH - h) / 2, w, h, undefined, 'FAST');
  }

  const blob = pdf.output('blob');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const fileName = `${baseName}_${stamp}.pdf`;
  const fh = await dir.getFileHandle(fileName, { create: true });
  const writable = await fh.createWritable();
  await writable.write(blob);
  await writable.close();
  await refreshEntries($('searchInput').value);
  toast(`Saved ${fileName}`);
}

// --- Item Menu, Rename, Delete, Share ---
function openItemMenu(item) {
  state.activeMenuEntry = item;
  $('itemMenuTitle').textContent = item.name;
  $('menuOpenBtn').style.display = item.kind === 'file' ? 'block' : 'none';
  $('menuShareBtn').style.display = item.kind === 'file' ? 'block' : 'none';
  $('itemMenuModal').style.display = 'flex';
  pushModalState('menu');
}

async function deleteFolderWithChoice(folderEntry, recursive) {
  const parentDir = currentDirHandle();
  if (!recursive) {
    for await (const [childName, childHandle] of folderEntry.handle.entries()) {
      if (childHandle.kind === 'file') {
        const file = await childHandle.getFile();
        const dest = await parentDir.getFileHandle(childName, { create: true });
        const w = await dest.createWritable();
        await w.write(await file.arrayBuffer());
        await w.close();
      }
    }
  }
  await parentDir.removeEntry(folderEntry.name, { recursive: true });
  await refreshEntries($('searchInput').value);
  toast(recursive ? 'Folder and contents deleted.' : 'Folder deleted; files kept.');
}

async function shareFiles(files) {
  if (!files.length) return;
  if (navigator.canShare && navigator.canShare({ files })) {
    await navigator.share({ files });
  } else {
    for (const f of files) {
      const url = URL.createObjectURL(f);
      const a = document.createElement('a');
      a.href = url; a.download = f.name; a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
    }
  }
}

function escapeHtml(s) {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// --- Event Wiring ---
function bindEvents() {
  setupCropperDrag();

  // Re-render PDF neatly on phone rotation (landscape/portrait)
  window.addEventListener('resize', () => {
    if ($('viewerModal').style.display !== 'none' && state.viewerPdf) {
      clearTimeout(window._resizePdfT);
      window._resizePdfT = setTimeout(() => renderPdfPages(), 220);
    }
  });

  $('linkFolderBtn').addEventListener('click', pickRootFolder);
  $('emptyLinkBtn').addEventListener('click', pickRootFolder);
  $('settingsPickFolderBtn').addEventListener('click', pickRootFolder);
  $('reconnectFolderBtn').addEventListener('click', reconnectRootFolder);
  $('settingsReconnectBtn').addEventListener('click', reconnectRootFolder);

  $('backFolderBtn').addEventListener('click', () => {
    state.pathStack.pop();
    refreshEntries($('searchInput').value);
  });

  $('newFolderBtn').addEventListener('click', async () => {
    const dir = currentDirHandle();
    if (!dir) return toast('Link a folder first.');
    const name = prompt('New subfolder name:');
    if (!name) return;
    await dir.getDirectoryHandle(name.trim(), { create: true });
    await refreshEntries($('searchInput').value);
    toast('Subfolder created.');
  });

  $('themeToggleBtn').addEventListener('click', () => {
    state.settings.darkMode = !state.settings.darkMode;
    saveSettings();
  });

  $('selectModeBtn').addEventListener('click', () => {
    state.selectMode = !state.selectMode;
    if (!state.selectMode) state.selectedNames.clear();
    updateBatchBar();
    refreshEntries($('searchInput').value);
  });
  $('batchCancelBtn').addEventListener('click', () => {
    state.selectMode = false;
    state.selectedNames.clear();
    updateBatchBar();
    refreshEntries($('searchInput').value);
  });
  $('batchDeleteBtn').addEventListener('click', async () => {
    const dir = currentDirHandle();
    for (const rel of [...state.selectedNames]) {
      const name = rel.split('/').pop();
      await dir.removeEntry(name, { recursive: true });
    }
    state.selectedNames.clear();
    state.selectMode = false;
    updateBatchBar();
    await refreshEntries($('searchInput').value);
    toast('Deleted selected items.');
  });
  $('batchShareBtn').addEventListener('click', async () => {
    const files = [];
    for (const entry of state.entries) {
      if (entry.kind === 'file' && state.selectedNames.has(entry.relPath)) {
        files.push(await entry.handle.getFile());
      }
    }
    await shareFiles(files);
  });

  $('searchInput').addEventListener('input', (e) => {
    const v = e.target.value;
    $('clearSearchBtn').style.display = v ? 'inline-block' : 'none';
    refreshEntries(v);
  });
  $('clearSearchBtn').addEventListener('click', () => {
    $('searchInput').value = '';
    $('clearSearchBtn').style.display = 'none';
    refreshEntries('');
  });

  // FAB Speed Dial
  $('fabBtn').addEventListener('click', () => {
    const m = $('fabMenu');
    m.style.display = m.style.display === 'flex' ? 'none' : 'flex';
  });
  document.querySelectorAll('.fab-item').forEach((btn) => {
    btn.addEventListener('click', () => {
      $('fabMenu').style.display = 'none';
      const action = btn.dataset.action;
      if (action === 'scan') {
        state.capturedPages = [];
        state.activePageIndex = -1;
        state.retakeMode = false;
        $('nativeCameraInput').click();
      }
      if (action === 'images') $('galleryInput').click();
      if (action === 'files') $('filesInput').click();
      if (action === 'import-pdf') $('pdfImportInput').click();
    });
  });

  // Native Phone Camera result (full original camera quality)
  $('nativeCameraInput').addEventListener('change', (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = reader.result;
      if (state.retakeMode && state.activePageIndex >= 0) {
        state.capturedPages[state.activePageIndex] = { dataUrl };
      } else {
        state.capturedPages.push({ dataUrl });
        state.activePageIndex = state.capturedPages.length - 1;
      }
      state.retakeMode = false;
      renderScanSession();
      if ($('scanSessionModal').style.display === 'none') {
        $('scanSessionModal').style.display = 'flex';
        pushModalState('scan');
      }
      openCropper(dataUrl);
    };
    reader.readAsDataURL(file);
  });

  // Scan Session controls
  $('closeScanSessionBtn').addEventListener('click', () => {
    history.back();
  });
  $('addScanPageBtn').addEventListener('click', () => {
    state.retakeMode = false;
    $('nativeCameraInput').click();
  });
  $('retakeScanBtn').addEventListener('click', () => {
    state.retakeMode = true;
    $('nativeCameraInput').click();
  });
  $('cropActiveBtn').addEventListener('click', () => {
    if (state.activePageIndex >= 0 && state.capturedPages[state.activePageIndex]) {
      openCropper(state.capturedPages[state.activePageIndex].dataUrl);
    }
  });
  $('deleteScanPageBtn').addEventListener('click', () => {
    if (state.activePageIndex < 0) return;
    state.capturedPages.splice(state.activePageIndex, 1);
    state.activePageIndex = state.capturedPages.length - 1;
    renderScanSession();
  });
  $('doneScanBtn').addEventListener('click', async () => {
    if (!state.capturedPages.length) return toast('Add at least one page.');
    const urls = state.capturedPages.map((p) => p.dataUrl);
    $('scanSessionModal').style.display = 'none';
    await createPdfFromImages(urls, 'CameraScan');
  });

  // Cropper controls
  $('cancelCropBtn').addEventListener('click', () => history.back());
  $('resetCropBtn').addEventListener('click', () => { resetCropCorners(); drawCropper(); });
  $('applyCropBtn').addEventListener('click', () => {
    const img = state.cropImg;
    if (!img) return;
    const xs = state.cropCorners.map((c) => c.x);
    const ys = state.cropCorners.map((c) => c.y);
    const minX = Math.max(0, Math.min(...xs));
    const maxX = Math.min(img.width, Math.max(...xs));
    const minY = Math.max(0, Math.min(...ys));
    const maxY = Math.min(img.height, Math.max(...ys));
    const out = document.createElement('canvas');
    out.width = Math.max(100, Math.round(maxX - minX));
    out.height = Math.max(100, Math.round(maxY - minY));
    out.getContext('2d').drawImage(img, minX, minY, out.width, out.height, 0, 0, out.width, out.height);
    const croppedUrl = out.toDataURL('image/jpeg', state.settings.jpegQuality);
    if (state.activePageIndex >= 0) {
      state.capturedPages[state.activePageIndex] = { dataUrl: croppedUrl };
      renderScanSession();
    }
    history.back();
  });

  const handleImagePick = async (e) => {
    const files = [...e.target.files];
    e.target.value = '';
    if (!files.length) return;
    const urls = await Promise.all(
      files.map((f) => new Promise((res) => {
        const r = new FileReader();
        r.onload = () => res(r.result);
        r.readAsDataURL(f);
      }))
    );
    await createPdfFromImages(urls, 'GalleryScan');
  };
  $('galleryInput').addEventListener('change', handleImagePick);
  $('filesInput').addEventListener('change', handleImagePick);

  $('pdfImportInput').addEventListener('change', async (e) => {
    const dir = currentDirHandle();
    if (!dir) return toast('Link a folder first.');
    for (const f of [...e.target.files]) {
      const fh = await dir.getFileHandle(f.name, { create: true });
      const w = await fh.createWritable();
      await w.write(await f.arrayBuffer());
      await w.close();
    }
    e.target.value = '';
    await refreshEntries($('searchInput').value);
    toast('Imported PDF(s).');
  });

  // Item menu actions
  $('menuCloseBtn').addEventListener('click', () => history.back());
  $('menuOpenBtn').addEventListener('click', () => {
    $('itemMenuModal').style.display = 'none';
    if (state.activeMenuEntry) openPdfViewer(state.activeMenuEntry);
  });
  $('menuShareBtn').addEventListener('click', async () => {
    $('itemMenuModal').style.display = 'none';
    if (state.activeMenuEntry) shareFiles([await state.activeMenuEntry.handle.getFile()]);
  });
  $('menuRenameBtn').addEventListener('click', async () => {
    const item = state.activeMenuEntry;
    $('itemMenuModal').style.display = 'none';
    if (!item || item.kind !== 'file') return toast('Folder rename requires OS file manager.');
    const nextName = prompt('New PDF name:', item.name);
    if (!nextName || nextName === item.name) return;
    const finalName = nextName.toLowerCase().endsWith('.pdf') ? nextName : nextName + '.pdf';
    const dir = currentDirHandle();
    const file = await item.handle.getFile();
    const dest = await dir.getFileHandle(finalName, { create: true });
    const w = await dest.createWritable();
    await w.write(await file.arrayBuffer());
    await w.close();
    await dir.removeEntry(item.name);
    await refreshEntries($('searchInput').value);
    toast('Renamed.');
  });
  $('menuDeleteBtn').addEventListener('click', async () => {
    const item = state.activeMenuEntry;
    $('itemMenuModal').style.display = 'none';
    if (!item) return;
    if (item.kind === 'directory') {
      $('folderDeleteDesc').textContent = `Folder "${item.name}"`;
      $('folderDeleteModal').style.display = 'flex';
      pushModalState('folderDelete');
    } else {
      await currentDirHandle().removeEntry(item.name);
      await refreshEntries($('searchInput').value);
      toast('Deleted PDF.');
    }
  });
  $('deleteFolderRecursiveBtn').addEventListener('click', async () => {
    $('folderDeleteModal').style.display = 'none';
    await deleteFolderWithChoice(state.activeMenuEntry, true);
  });
  $('deleteFolderKeepBtn').addEventListener('click', async () => {
    $('folderDeleteModal').style.display = 'none';
    await deleteFolderWithChoice(state.activeMenuEntry, false);
  });
  $('cancelFolderDeleteBtn').addEventListener('click', () => history.back());

  // Viewer controls (Back, Zoom, Find in PDF, Dark Mode, Share)
  $('closeViewerBtn').addEventListener('click', () => history.back());
  $('viewerThemeBtn').addEventListener('click', () => {
    $('viewerContainer').classList.toggle('doc-dark');
  });
  $('viewerShareBtn').addEventListener('click', () => {
    if (state.viewerFile) shareFiles([state.viewerFile]);
  });
  $('viewerZoomInBtn').addEventListener('click', () => {
    state.viewerZoom = Math.min(3.0, +(state.viewerZoom + 0.25).toFixed(2));
    $('viewerZoomLabel').textContent = `${Math.round(state.viewerZoom * 100)}%`;
    renderPdfPages();
  });
  $('viewerZoomOutBtn').addEventListener('click', () => {
    state.viewerZoom = Math.max(0.5, +(state.viewerZoom - 0.25).toFixed(2));
    $('viewerZoomLabel').textContent = `${Math.round(state.viewerZoom * 100)}%`;
    renderPdfPages();
  });
  $('viewerFindToggleBtn').addEventListener('click', () => {
    const bar = $('viewerFindBar');
    const open = bar.style.display === 'none';
    bar.style.display = open ? 'flex' : 'none';
    if (open) $('viewerFindInput').focus();
    else runFindInPdf('');
  });
  $('viewerFindCloseBtn').addEventListener('click', () => {
    $('viewerFindBar').style.display = 'none';
    $('viewerFindInput').value = '';
    runFindInPdf('');
  });
  $('viewerFindInput').addEventListener('input', (e) => runFindInPdf(e.target.value));
  $('viewerFindNextBtn').addEventListener('click', () => {
    if (!state.viewerMatches.length) return;
    state.viewerMatchIdx = (state.viewerMatchIdx + 1) % state.viewerMatches.length;
    focusMatch(state.viewerMatchIdx);
  });
  $('viewerFindPrevBtn').addEventListener('click', () => {
    if (!state.viewerMatches.length) return;
    state.viewerMatchIdx = (state.viewerMatchIdx - 1 + state.viewerMatches.length) % state.viewerMatches.length;
    focusMatch(state.viewerMatchIdx);
  });

  // Settings modal & JSON config export/import
  $('openSettingsBtn').addEventListener('click', () => {
    $('settingsFolderStatus').textContent = state.rootHandle ? `Linked: ${state.rootHandle.name}` : 'Not linked';
    $('settingsModal').style.display = 'flex';
    pushModalState('settings');
  });
  $('closeSettingsBtn').addEventListener('click', () => history.back());
  $('settingsDarkMode').addEventListener('change', (e) => { state.settings.darkMode = e.target.checked; saveSettings(); });
  $('settingsViewerDark').addEventListener('change', (e) => { state.settings.viewerDark = e.target.checked; saveSettings(); });
  $('settingsThumbnails').addEventListener('change', (e) => { state.settings.thumbnails = e.target.checked; saveSettings(); refreshEntries($('searchInput').value); });
  $('settingsQuality').addEventListener('change', (e) => { state.settings.jpegQuality = Math.min(1, Math.max(0.75, Number(e.target.value) || 0.92)); saveSettings(); });

  $('exportConfigBtn').addEventListener('click', () => {
    const payload = {
      app: 'ScanVault PWA',
      exportedAt: new Date().toISOString(),
      rootFolderName: state.rootHandle ? state.rootHandle.name : null,
      settings: state.settings
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = 'scanvault-config.json'; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    toast('Exported config JSON.');
  });

  $('importConfigBtn').addEventListener('click', () => $('settingsImportInput').click());
  $('settingsImportInput').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      if (parsed.settings) {
        state.settings = { ...DEFAULT_SETTINGS, ...parsed.settings };
        saveSettings();
        await refreshEntries($('searchInput').value);
        toast('Imported config JSON.');
      }
    } catch {
      toast('Invalid JSON file.');
    }
  });
}

// --- Boot ---
(async function init() {
  loadSettings();
  bindEvents();

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  if (!('showDirectoryPicker' in window)) {
    $('permissionBanner').style.display = 'block';
    $('permissionText').textContent = 'File System Access API is unavailable in this browser. Use Chrome 132+ on Android over HTTPS.';
    return;
  }

  const saved = await loadSavedHandle();
  if (saved) {
    state.rootHandle = saved;
    const granted = (await saved.queryPermission({ mode: 'readwrite' })) === 'granted';
    if (granted) {
      state.pathStack = [{ name: saved.name, handle: saved }];
      await refreshEntries();
    } else {
      $('permissionBanner').style.display = 'block';
      $('reconnectFolderBtn').style.display = 'inline-block';
      $('permissionText').textContent = `Reconnect write access to "${saved.name}" to view and save PDFs.`;
    }
  } else {
    $('permissionBanner').style.display = 'block';
  }
})();
