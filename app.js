/* Rail Ledger: UI, local storage, Google Drive sync. Depends on core.js (window.Core). */
(function () {
  'use strict';
  const C = window.Core;
  const CFG = window.RL_CONFIG || {};
  const SCOPE = 'https://www.googleapis.com/auth/drive';
  const LS_DATA = 'rl.data', LS_SET = 'rl.settings', LS_TOKEN = 'rl.token', LS_BASE = 'rl.syncbase', LS_CONFLICTS = 'rl.conflicts';
  const TYPE_ICON = { 'Locomotive': '🚂', 'Passenger car': '🚃', 'Freight car': '🚋', 'Multiple unit': '🚆', 'Caboose / Brake van': '🚞', 'Accessory': '🔩', 'Building': '🏠', 'Track / Turnout': '🛤️', 'Controller / DCC': '🎛️', 'Decoder': '💾', 'Other': '🧩' };
  const APP_VERSION = window.RL_VERSION || '?';
  const SCALES = ['Z', 'N', 'TT', 'HO', 'OO', 'S', 'O', 'G', 'Other'];

  const $ = (s, el) => (el || document).querySelector(s);
  const $$ = (s, el) => [...(el || document).querySelectorAll(s)];
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  /* ---------------- state ---------------- */
  function loadJSON(key, fallback) { try { const v = JSON.parse(localStorage.getItem(key)); return v || fallback; } catch (e) { return fallback; } }
  let data = C.fixPreorderScale(C.withAssetIds(C.seedLists(normalizeData(loadJSON(LS_DATA, C.emptyData())))));
  let settings = Object.assign({ currency: '$', highValue: 200, labelNudgeX: 0, labelNudgeY: 0, poRemindDays: 7, poRemindHidden: '', folderId: '', signedIn: false, lastSync: 0, email: '' }, loadJSON(LS_SET, {}));
  let conflicts = loadJSON(LS_CONFLICTS, []);
  const ui = { view: 'collection', q: '', type: '', scale: '', sort: 'name', dupsOnly: false, poFilter: 'open', report: 'insurance', draft: null, importKind: '', status: { cls: '', text: '' }, shopq: '', labels: { kind: 'location', sel: { location: new Set(), item: new Set() }, q: '', start: 1, outline: false } };

  function normalizeData(d) {
    const out = C.emptyData(); for (const t of C.TABLES) out[t] = Array.isArray(d && d[t]) ? d[t].filter(r => r && r.id) : [];
    for (const t of Object.keys(d || {})) if (!(t in out) && Array.isArray(d[t])) out[t] = d[t].filter(r => r && r.id); // tables from a newer version
    return out;
  }
  function persistLocal() { data = C.fixPreorderScale(C.withAssetIds(data)); try { updateSnapshot(); } catch (e) { /* ignore */ } try { localStorage.setItem(LS_DATA, JSON.stringify(data)); } catch (e) { toast('Could not save on this device (storage full?)'); } }
  function saveSettings() { try { localStorage.setItem(LS_SET, JSON.stringify(settings)); } catch (e) { /* ignore */ } }
  function money(n) { return settings.currency + Number(n || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('show'), 3200); }
  const find = (table, id) => data[table].find(r => r.id === id && !r.deleted);

  function upsert(table, rec) {
    rec.updatedAt = Date.now();
    const i = data[table].findIndex(r => r.id === rec.id);
    if (i >= 0) data[table][i] = rec; else data[table].push(rec);
    persistLocal(); scheduleSync();
  }
  function remove(table, id) {
    const i = data[table].findIndex(r => r.id === id); if (i < 0) return;
    const old = data[table][i];
    data[table][i] = { id, deleted: true, updatedAt: Date.now() };
    persistLocal(); scheduleSync();
    if (table === 'items' || table === 'preorders') cleanupPhotos(old.photos || []);
  }

  /* ---------------- photos (IndexedDB + Drive) ---------------- */
  const idb = {
    db: null,
    open() {
      if (this.db) return Promise.resolve(this.db);
      return new Promise((res, rej) => {
        const r = indexedDB.open('rail-ledger', 1);
        r.onupgradeneeded = () => r.result.createObjectStore('photos');
        r.onsuccess = () => { this.db = r.result; res(this.db); };
        r.onerror = () => rej(r.error);
      });
    },
    async tx(mode, fn) {
      const db = await this.open();
      return new Promise((res, rej) => {
        const t = db.transaction('photos', mode); const req = fn(t.objectStore('photos'));
        t.oncomplete = () => res(req && req.result); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error);
      });
    },
    get(id) { return this.tx('readonly', s => s.get(id)); },
    put(id, blob) { return this.tx('readwrite', s => s.put(blob, id)); },
    del(id) { return this.tx('readwrite', s => s.delete(id)); }
  };
  const urlCache = new Map();

  async function resizeImage(file, max, quality) {
    let src, w, h;
    try { src = await createImageBitmap(file, { imageOrientation: 'from-image' }); w = src.width; h = src.height; }
    catch (e) {
      src = await new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = rej; im.src = URL.createObjectURL(file); });
      w = src.naturalWidth; h = src.naturalHeight;
    }
    const k = Math.min(1, max / Math.max(w, h));
    const cv = document.createElement('canvas'); cv.width = Math.round(w * k); cv.height = Math.round(h * k);
    cv.getContext('2d').drawImage(src, 0, 0, cv.width, cv.height);
    return new Promise((res, rej) => cv.toBlob(b => b ? res(b) : rej(new Error('Could not encode image')), 'image/jpeg', quality));
  }

  // v3.22: add photos to many models at once (v3.24: and to pre-orders, from a photo pack). Takes a photo pack (.json) or picture files whose names start with the Asset ID.
  async function importPhotos(files) {
    if (!files.length) return;
    let entries = [], bad = 0;
    for (const f of files) {
      if (/\.json$/i.test(f.name) || f.type === 'application/json') {
        try { const list = C.parsePhotoPack(JSON.parse(await f.text())); if (!list) throw new Error('bad'); entries = entries.concat(list); } catch (e) { bad++; }
      } else entries.push({ assetId: C.assetIdFromName(f.name), file: f });
    }
    const plan = C.planPhotoImport(data.items, entries, data.preorders);
    if (!plan.add.length) return toast(bad ? 'That is not a Rail Ledger photo pack.' : 'No photos to add. ' + plan.hasPhoto + ' already have one, ' + plan.unmatched + ' did not match a model or pre-order.');
    const count = (n, word) => n + ' ' + word + (n === 1 ? '' : 's');
    const what = list => [['items', 'model'], ['preorders', 'pre-order']].map(([t, word]) => [list.filter(x => x.table === t).length, word]).filter(([n]) => n).map(([n, word]) => count(n, word)).join(' and ');
    if (!confirm('Add photos to ' + what(plan.add) + '?' + (plan.hasPhoto ? '\n' + plan.hasPhoto + ' skipped: already has a photo.' : '') + (plan.unmatched ? '\n' + plan.unmatched + ' skipped: no matching model or pre-order.' : ''))) return;
    let failed = 0; const added = [];
    for (const { table, id, entry } of plan.add) {
      try {
        const src = entry.file || await (await fetch(entry.image)).blob(), blob = await resizeImage(src, 1600, 0.82), ph = { id: C.uid(), driveId: '' };
        if (entry.source) ph.source = entry.source;
        await idb.put(ph.id, blob);
        const i = find(table, id); // look it up again: a sync may have replaced the record meanwhile
        if (!i || (i.photos || []).length) { idb.del(ph.id).catch(() => { }); continue; }
        i.photos = [ph]; i.updatedAt = Date.now(); added.push({ table });
        if (added.length % 10 === 0) toast('Adding photos… ' + added.length + ' of ' + plan.add.length);
      } catch (err) { failed++; }
    }
    persistLocal(); scheduleSync(); render();
    toast((added.length ? 'Photos added to ' + what(added) : 'No photos added') + (failed ? ', ' + failed + ' could not be read' : '') + (settings.signedIn ? '. Keep the app open while they upload to Drive.' : '.'));
  }

  async function photoURL(p) {
    if (urlCache.has(p.id)) return urlCache.get(p.id);
    let blob = null;
    try { blob = await idb.get(p.id); } catch (e) { /* ignore */ }
    if (!blob && p.driveId && drive.hasToken()) {
      try { blob = await drive.downloadBlob(p.driveId); try { await idb.put(p.id, blob); } catch (e) { /* ignore */ } } catch (e) { /* ignore */ }
    }
    if (!blob) return null;
    const u = URL.createObjectURL(blob); urlCache.set(p.id, u); return u;
  }
  function hydratePhotos(root) {
    $$('img[data-photo]', root).forEach(async img => {
      const u = await photoURL({ id: img.dataset.photo, driveId: img.dataset.drive || '' });
      if (u) { img.src = u; img.hidden = false; const fb = img.parentElement.querySelector('.fb'); if (fb) fb.hidden = true; }
    });
  }
  // Call this after the record is saved or removed. A received pre-order shares its photos with the model it became,
  // so a photo that another record still uses is kept.
  function cleanupPhotos(photos) {
    const used = C.photoIdsInUse(data);
    for (const p of photos) {
      if (used.has(p.id)) continue;
      idb.del(p.id).catch(() => { });
      urlCache.delete(p.id);
      if (p.driveId && drive.hasToken()) drive.trash(p.driveId).catch(() => { });
    }
  }
  const photoImg = p => `<img data-photo="${esc(p.id)}" data-drive="${esc(p.driveId || '')}" alt="Photo" hidden>`;

  /* ---------------- Google Drive ---------------- */
  const drive = {
    token: null, exp: 0, client: null, pending: null,
    hasToken() { return !!this.token && Date.now() < this.exp - 30000; },
    // Keep the (one-hour) access token across app restarts so reopening the app does not need a new sign-in.
    restore() { const t = loadJSON(LS_TOKEN, null); if (t && t.t && t.exp > Date.now() + 60000) { this.token = t.t; this.exp = t.exp; } },
    setToken(t, exp) { this.token = t; this.exp = exp; try { if (t) localStorage.setItem(LS_TOKEN, JSON.stringify({ t, exp })); else localStorage.removeItem(LS_TOKEN); } catch (e) { /* ignore */ } },
    clearToken() { this.setToken(null, 0); },
    initClient() {
      if (this.client) return true;
      if (!CFG.googleClientId || !window.google || !google.accounts || !google.accounts.oauth2) return false;
      this.client = google.accounts.oauth2.initTokenClient({
        client_id: CFG.googleClientId, scope: SCOPE,
        callback: r => {
          const p = this.pending; this.pending = null; if (!p) return;
          if (r.error) return p.rej(new Error(r.error_description || r.error));
          this.setToken(r.access_token, Date.now() + (r.expires_in || 3600) * 1000); p.res(this.token);
        },
        error_callback: e => { const p = this.pending; this.pending = null; if (p) p.rej(new Error(e && e.type ? e.type : 'sign-in failed')); }
      });
      return true;
    },
    // Google's token popup must be opened from a tap (browsers block it otherwise), so only call this inside a click handler.
    // prompt '' + login_hint: if you have already approved the app, the popup closes by itself with no extra clicks.
    request() {
      if (this.pending) return this.pending.promise;
      let res, rej; const promise = new Promise((a, b) => { res = a; rej = b; });
      if (!CFG.googleClientId) { rej(new Error('Google Client ID is not set yet. See README step 1.')); return promise; }
      if (!this.initClient()) { rej(new Error('Google sign-in is not available (offline?).')); return promise; }
      this.pending = { res, rej, promise };
      const opts = { prompt: '' }; if (settings.email) opts.login_hint = settings.email;
      try { this.client.requestAccessToken(opts); } catch (e) { this.pending = null; rej(e); }
      return promise;
    },
    async api(url, opts) {
      if (!this.hasToken()) throw new Error('Sign in to Google to sync.');
      const r = await fetch(url, Object.assign({}, opts, { headers: Object.assign({}, (opts && opts.headers) || {}, { Authorization: 'Bearer ' + this.token }) }));
      if (r.status === 401) { this.clearToken(); throw new Error('Google session expired. Tap Sync to sign in again.'); }
      if (!r.ok) { const t = await r.text().catch(() => ''); throw new Error('Google Drive error ' + r.status + (t ? ': ' + t.slice(0, 140) : '')); }
      return r;
    },
    async list(q, fields) {
      const u = 'https://www.googleapis.com/drive/v3/files?pageSize=100&supportsAllDrives=true&includeItemsFromAllDrives=true&q=' + encodeURIComponent(q) + '&fields=' + encodeURIComponent('files(' + fields + ')');
      return (await (await this.api(u)).json()).files || [];
    },
    async ensureFolder() {
      if (settings.folderId) {
        try { const r = await this.api('https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(settings.folderId) + '?supportsAllDrives=true&fields=id,trashed'); const f = await r.json(); if (!f.trashed) return settings.folderId; } catch (e) { if (!/404/.test(e.message)) throw e; }
        settings.folderId = '';
      }
      const name = (CFG.driveFolderName || 'Rail Ledger Collection').replace(/'/g, "\\'");
      const found = await this.list("mimeType='application/vnd.google-apps.folder' and trashed=false and name='" + name + "'", 'id,name,ownedByMe');
      let id;
      if (found.length) id = (found.find(f => f.ownedByMe) || found[0]).id;
      else {
        const r = await this.api('https://www.googleapis.com/drive/v3/files?fields=id', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: CFG.driveFolderName || 'Rail Ledger Collection', mimeType: 'application/vnd.google-apps.folder' }) });
        id = (await r.json()).id;
      }
      settings.folderId = id; saveSettings(); return id;
    },
    async findData(folderId) {
      const files = await this.list("'" + folderId + "' in parents and trashed=false and name='collection.json'", 'id,name,modifiedTime');
      return files[0] || null;
    },
    async readJSON(id) { return (await this.api('https://www.googleapis.com/drive/v3/files/' + id + '?alt=media&supportsAllDrives=true')).json(); },
    async writeJSON(folderId, fileId, obj, name) {
      const body = JSON.stringify(obj);
      if (fileId) return this.api('https://www.googleapis.com/upload/drive/v3/files/' + fileId + '?uploadType=media&supportsAllDrives=true', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body });
      const mp = multipart({ name: name || 'collection.json', parents: [folderId], mimeType: 'application/json' }, new Blob([body]), 'application/json');
      return this.api('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id', { method: 'POST', headers: { 'Content-Type': mp.type }, body: mp.body });
    },
    async ensureSubfolder(parentId, name) {
      const found = await this.list("mimeType='application/vnd.google-apps.folder' and trashed=false and '" + parentId + "' in parents and name='" + name.replace(/'/g, "\\'") + "'", 'id');
      if (found.length) return found[0].id;
      const r = await this.api('https://www.googleapis.com/drive/v3/files?supportsAllDrives=true&fields=id', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, parents: [parentId], mimeType: 'application/vnd.google-apps.folder' }) });
      return (await r.json()).id;
    },
    async uploadPhoto(folderId, name, blob) {
      const mp = multipart({ name, parents: [folderId], mimeType: 'image/jpeg' }, blob, 'image/jpeg');
      const r = await this.api('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id', { method: 'POST', headers: { 'Content-Type': mp.type }, body: mp.body });
      return (await r.json()).id;
    },
    async downloadBlob(id) { return (await this.api('https://www.googleapis.com/drive/v3/files/' + id + '?alt=media&supportsAllDrives=true')).blob(); },
    async trash(id) { return this.api('https://www.googleapis.com/drive/v3/files/' + id + '?supportsAllDrives=true', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ trashed: true }) }); }
  };
  function multipart(meta, blob, mime) {
    const b = 'rl' + Math.random().toString(36).slice(2) + Date.now();
    const pre = '--' + b + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' + JSON.stringify(meta) + '\r\n--' + b + '\r\nContent-Type: ' + mime + '\r\n\r\n';
    return { body: new Blob([pre, blob, '\r\n--' + b + '--']), type: 'multipart/related; boundary=' + b };
  }

  /* ---------------- sync ---------------- */
  let syncing = false, syncTimer = null, dirty = false;
  function setStatus(cls, text) { ui.status = { cls, text }; renderChip(); }
  function renderChip() {
    const s = ui.status;
    $('#syncchip').innerHTML = '<span class="dot ' + esc(s.cls) + '"></span><span>' + esc(s.text) + '</span><button class="btn small" data-action="sync-now">Sync</button>';
  }
  function scheduleSync() {
    dirty = true;
    if (!drive.hasToken()) { if (!syncing) setStatus(drive.pending ? 'busy' : 'err', drive.pending ? 'Reconnecting to Google…' : settings.signedIn ? 'Not synced: tap Sync' : 'Saved on this device only'); return; }
    clearTimeout(syncTimer); syncTimer = setTimeout(() => sync(false), 2500);
  }
  function validRemote(r) { return !!r && typeof r === 'object' && !Array.isArray(r) && C.TABLES.some(t => Array.isArray(r[t])) && C.TABLES.every(t => r[t] === undefined || Array.isArray(r[t])); }

  /* automatic weekly backup to Drive (v3.18): a dated copy of collection.json in a Backups folder, last 8 kept.
     Checked at most once a day per device; any device can make it, and they all see the same folder. */
  const BACKUP_EVERY = 7, BACKUP_KEEP = 8;
  async function runBackup(folderId, force) {
    const td = today();
    if (!force && settings.backupChecked === td) return false;
    const bf = await drive.ensureSubfolder(folderId, 'Backups');
    const files = await drive.list("'" + bf + "' in parents and trashed=false", 'id,name');
    const plan = C.backupPlan(files, td, BACKUP_EVERY, BACKUP_KEEP);
    settings.backupChecked = td; settings.backupFolderId = bf; settings.lastBackup = plan.latest; saveSettings();
    if (!plan.due && !force) return false;
    const name = C.backupName(td), same = files.find(f => f.name === name);
    await drive.writeJSON(bf, same && same.id, JSON.parse(C.stableStringify(data)), name);
    const after = C.backupPlan(await drive.list("'" + bf + "' in parents and trashed=false", 'id,name'), td, BACKUP_EVERY, BACKUP_KEEP);
    for (const id of after.remove) { try { await drive.trash(id); } catch (e) { /* ignore */ } }
    settings.lastBackup = td; saveSettings();
    return true;
  }
  function backupHtml() {
    const folder = settings.backupFolderId ? linkTag('https://drive.google.com/drive/folders/' + encodeURIComponent(settings.backupFolderId), 'Open backups in Drive ↗') : '';
    return '<p><b>Automatic backup:</b> once a week the app saves a dated copy of your collection in a <b>Backups</b> folder inside your Rail Ledger Drive folder, and keeps the last ' + BACKUP_KEEP + '. Photos are already stored in Drive. ' +
      (settings.signedIn ? 'Last backup: <b>' + esc(settings.lastBackup || 'not yet') + '</b>.' : 'It starts when you sign in with Google.') + '</p>' +
      (settings.signedIn ? '<div class="row"><button class="btn small" data-action="backup-now">💾 Back up to Drive now</button>' + (folder ? '<span>' + folder + '</span>' : '') + '</div><p class="muted">To go back to a backup: download it from the Backups folder, then use Restore backup below.</p>' : '');
  }

  async function sync(interactive) {
    if (syncing) return;
    syncing = true; setStatus('busy', 'Syncing…');
    try {
      if (!drive.hasToken()) {
        if (!interactive) throw new Error('needs-tap');
        await drive.request(); settings.signedIn = true; saveSettings(); autoRenew = true;
      }
      if (!settings.email) {
        try { const a = await (await drive.api('https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)')).json(); settings.email = (a.user && a.user.emailAddress) || ''; saveSettings(); } catch (e) { /* optional */ }
      }
      const folderId = await drive.ensureFolder();
      const file = await drive.findData(folderId);
      let remote = null;
      if (file) { remote = await drive.readJSON(file.id); if (!validRemote(remote)) throw new Error('collection.json in Drive is not a Rail Ledger file. Not overwriting it.'); remote = normalizeData(remote); }
      const found = remote ? C.findConflicts(data, remote, loadJSON(LS_BASE, null)) : [];
      data = C.purgeTombstones(C.mergeData(data, remote), 90 * 86400000);
      if (found.length) addConflicts(found);
      // upload photos that only exist on this device
      const photoRecs = C.live(data.items).concat(C.live(data.preorders)), uploaded = new Map();
      for (const it of photoRecs) for (const p of (it.photos || [])) if (p.driveId) uploaded.set(p.id, p.driveId);
      for (const it of photoRecs) {
        let changed = false;
        for (const p of (it.photos || [])) {
          if (p.driveId) continue;
          if (uploaded.has(p.id)) { p.driveId = uploaded.get(p.id); changed = true; continue; } // shared with a received pre-order
          let blob = null; try { blob = await idb.get(p.id); } catch (e) { /* ignore */ }
          if (!blob) continue;
          p.driveId = await drive.uploadPhoto(folderId, p.id + '.jpg', blob); uploaded.set(p.id, p.driveId); changed = true;
        }
        if (changed) it.updatedAt = Date.now();
      }
      persistLocal();
      if (!remote || C.stableStringify(remote) !== C.stableStringify(data)) await drive.writeJSON(folderId, file && file.id, JSON.parse(C.stableStringify(data)));
      settings.lastSync = Date.now(); saveSettings(); dirty = false;
      try { await runBackup(folderId, false); } catch (e) { console.warn('Backup skipped', e); }
      try { localStorage.setItem(LS_BASE, JSON.stringify(C.syncBase(data))); } catch (e) { /* ignore */ }
      setStatus('ok', 'Synced ' + new Date(settings.lastSync).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }));
      render();
    } catch (e) {
      persistLocal();
      let msg = e && e.message ? e.message : 'Sync failed';
      if (msg === 'needs-tap') msg = autoRenew ? 'Reconnects to Google on your next tap' : 'Not connected to Google. Tap Sync';
      else if (/popup_failed_to_open|failed to open/i.test(msg)) msg = 'Sign-in popup was blocked. Tap Sync';
      else if (/popup_closed|access_denied/i.test(msg)) msg = 'Sign-in was cancelled';
      else if (/Failed to fetch|NetworkError/i.test(msg)) msg = 'Offline. Changes are saved on this device';
      setStatus('err', msg.slice(0, 110));
    } finally { syncing = false; }
  }

  /* ---------------- sync conflicts ---------------- */
  const TABLE_NOUN = { items: 'Model', preorders: 'Pre-order', wishlist: 'Wish list item' };
  const SKIP_DIFF = { id: 1, updatedAt: 1, createdAt: 1, photos: 1, maintenance: 1, cvs: 1, itemId: 1 };
  function humanKey(k) { return k.replace(/([A-Z])/g, ' $1').replace(/^./, c => c.toUpperCase()); }
  function saveConflicts() { try { localStorage.setItem(LS_CONFLICTS, JSON.stringify(conflicts.slice(-20))); } catch (e) { /* ignore */ } }
  function addConflicts(list) {
    conflicts = conflicts.filter(c => !list.some(n => n.table === c.table && n.id === c.id)).concat(list.map(c => Object.assign({ at: Date.now() }, c)));
    saveConflicts();
    if (!dlg.open) showConflicts(); else toast('⚠️ Edited on two devices at once. See Settings.');
  }
  function conflictDiff(kept, lost) {
    if (kept.deleted || lost.deleted) return kept.deleted ? 'It was deleted on one device and edited on the other. The delete was kept.' : 'It was deleted on one device and edited on the other. The edit was kept.';
    const keys = [...new Set(Object.keys(kept).concat(Object.keys(lost)))].filter(k => !SKIP_DIFF[k] && typeof (kept[k] ?? lost[k]) !== 'object' && String(kept[k] ?? '') !== String(lost[k] ?? ''));
    if (!keys.length) return 'Photos, service history or CV settings differ.';
    return keys.slice(0, 5).map(k => esc(humanKey(k)) + ': kept <b>' + (esc(kept[k]) || '<i>blank</i>') + '</b>, other was <b>' + (esc(lost[k]) || '<i>blank</i>') + '</b>').join('<br>') + (keys.length > 5 ? '<br>…and ' + (keys.length - 5) + ' more' : '');
  }
  function showConflicts() {
    if (!conflicts.length) return;
    const when = t => t ? new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';
    const body = '<div class="dlg-body"><p>These were changed on this device <b>and</b> on another device before they could sync. The newer edit was kept. You can switch to the other version.</p>' +
      conflicts.map((c, idx) => '<div class="hint" style="margin-top:10px"><b>' + esc(TABLE_NOUN[c.table] || 'Record') + ': ' + esc(c.kept.name || c.lost.name || 'Untitled') + '</b><br>' +
        '<span class="muted">Kept the version from ' + (c.keptFrom === 'this' ? 'this device' : 'another device') + ' (' + when(c.kept.updatedAt) + '). Other version: ' + when(c.lost.updatedAt) + '.</span><br>' +
        conflictDiff(c.kept, c.lost) + '<div class="row" style="margin-top:6px"><button class="btn small" data-action="conflict-restore" data-idx="' + idx + '">Use the other version</button></div></div>').join('') + '</div>';
    openDialog('Edited on two devices', body, '<span class="spacer"></span><button class="btn primary" data-action="conflict-dismiss">OK, keep these</button>');
  }

  /* ---------------- quiet Google reconnect ---------------- */
  // Browsers only allow Google's sign-in popup right after a tap. So when the one-hour token has run out (or is about
  // to), the next tap anywhere in the app renews it. If you approved the app before, the popup closes by itself.
  let autoRenew = true;
  function needsRenew() { return settings.signedIn && !!CFG.googleClientId && !drive.pending && !syncing && (!drive.token || Date.now() > drive.exp - 5 * 60000); }
  document.addEventListener('click', e => {
    if (!autoRenew || !needsRenew() || !navigator.onLine) return;
    const el = e.target.closest('button, .btn, [data-action]'); if (!el) return;
    const a = el.dataset.action; if (a === 'sync-now' || a === 'sign-out') return;
    if (!drive.initClient()) return;
    setStatus('busy', 'Reconnecting to Google…');
    drive.request().then(() => sync(false)).catch(err => {
      autoRenew = false; // don't keep popping up; the Sync button still works
      const m = (err && err.message) || '';
      setStatus('err', /closed|denied/i.test(m) ? 'Not connected to Google. Tap Sync' : /failed|blocked/i.test(m) ? 'Sign-in popup was blocked. Tap Sync' : 'Not connected to Google. Tap Sync');
    });
  }, true);
  setInterval(() => { if (settings.signedIn && !drive.hasToken() && !syncing && !drive.pending && ui.status.cls === 'ok') setStatus('', autoRenew ? 'Reconnects to Google on your next tap' : 'Not connected to Google. Tap Sync'); }, 60000);

  /* ---------------- helpers for views ---------------- */
  const today = () => C.todayStr();
  const iconFor = t => TYPE_ICON[t] || '🧩';
  function uniq(list) { return [...new Set(list.map(s => (s || '').trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b)); }
  function datalist(id, vals) { return '<datalist id="' + id + '">' + vals.map(v => '<option value="' + esc(v) + '">').join('') + '</datalist>'; }
  function fld(name, label, value, opts) {
    opts = opts || {};
    const id = 'f_' + name, cls = opts.wide ? ' class="wide"' : '', v = value == null ? '' : value;
    let input;
    if (opts.options) {
      const list = opts.options.slice(); if (v && !list.includes(v)) list.push(v);
      input = '<select id="' + id + '" name="' + name + '">' + (opts.blank === false ? '' : '<option value=""></option>') + list.map(o => '<option' + (o === v ? ' selected' : '') + '>' + esc(o) + '</option>').join('') + '</select>';
    } else if (opts.textarea) {
      input = '<textarea id="' + id + '" name="' + name + '" rows="' + (opts.rows || 3) + '" placeholder="' + esc(opts.placeholder || '') + '">' + esc(v) + '</textarea>';
    } else {
      input = '<input id="' + id + '" name="' + name + '" type="' + (opts.type || 'text') + '" value="' + esc(v) + '"' + (opts.step ? ' step="' + opts.step + '"' : '') + (opts.min != null ? ' min="' + opts.min + '"' : '') + (opts.list ? ' list="' + opts.list + '"' : '') + (opts.required ? ' required' : '') + (opts.inputmode ? ' inputmode="' + opts.inputmode + '"' : '') + ' autocomplete="off">';
    }
    return '<div' + cls + '><label for="' + id + '">' + esc(label) + '</label>' + input + '</div>';
  }
  /* ---------- web link box (v3.26) ---------- */
  // Once the box holds a web address it shows as a clickable link. "Change" brings the address back for editing.
  const LINK_TEXT = 'CLICK HERE - WEBLINK';
  function webLink(v) { v = String(v || '').trim(); if (!v || /\s/.test(v)) return ''; const u = C.safeUrl(v); return u && new URL(u).hostname.includes('.') ? u : ''; }
  function urlFld(name, label, value) {
    const u = webLink(value), id = 'f_' + name;
    return '<div class="wide urlfld"><label for="' + id + '">' + esc(label) + '</label>' +
      '<input id="' + id + '" name="' + name + '" type="text" inputmode="url" value="' + esc(value) + '" placeholder="Paste or drop a web link here" autocomplete="off"' + (u ? ' hidden' : '') + '>' +
      '<div class="urlbox"' + (u ? '' : ' hidden') + '><a href="' + esc(u) + '" title="' + esc(u) + '" target="_blank" rel="noopener noreferrer">' + LINK_TEXT + '</a><span class="spacer"></span><button type="button" class="btn small" data-action="url-change">Change</button><button type="button" class="btn small danger" data-action="url-clear" aria-label="Remove link">✕</button></div></div>';
  }
  function showUrl(box) {
    const inp = $('input', box), u = webLink(inp.value), a = $('a', box);
    if (u) { a.href = u; a.title = u; } else a.removeAttribute('href');
    inp.hidden = !!u; $('.urlbox', box).hidden = !u;
  }
  function editUrl(box, clear) { const inp = $('input', box); if (clear) inp.value = ''; inp.hidden = false; $('.urlbox', box).hidden = true; inp.focus(); inp.select(); }
  const urlBoxOf = e => e.target.closest && e.target.closest('.urlfld');
  document.addEventListener('focusout', e => { const box = urlBoxOf(e); if (box && e.target.matches('input')) showUrl(box); });
  document.addEventListener('input', e => { const box = urlBoxOf(e); if (box && e.inputType === 'insertFromPaste') showUrl(box); });
  document.addEventListener('dragover', e => { if (urlBoxOf(e)) e.preventDefault(); });
  document.addEventListener('drop', e => {
    const box = urlBoxOf(e); if (!box) return;
    const dt = e.dataTransfer, list = (dt.getData('text/uri-list') || '').split(/\r?\n/).find(x => x && x[0] !== '#');
    const u = webLink(list || dt.getData('text/plain'));
    e.preventDefault(); // never leave the app to open what was dropped
    if (!u) { toast('That is not a web link'); return; }
    $('input', box).value = u; showUrl(box);
  });
  /* ---------- pick lists (Manufacturer, Railroad / Railway, Era) ---------- */
  const PICK_LABEL = Object.fromEntries(C.PICK_LISTS);
  const ADD_NEW = '__add__';
  function pickOptions(list, value) {
    const vals = C.listValues(data, list), v = (value || '').trim();
    const off = v && !vals.some(x => x.toLowerCase() === v.toLowerCase());
    return '<option value=""></option>' + (off ? '<option value="' + esc(v) + '" selected>' + esc(v) + ' (not on list)</option>' : '') +
      vals.map(o => '<option value="' + esc(o) + '"' + (!off && v && o.toLowerCase() === v.toLowerCase() ? ' selected' : '') + '>' + esc(o) + '</option>').join('') +
      '<option value="' + ADD_NEW + '">＋ Add new…</option>';
  }
  // Which type-dependent fields show: Power / Locomotive type for locomotives, Car class for cars. Blank type shows both.
  function typeShows(type) { const loco = !type || C.LOCO_TYPES.includes(type), car = !type || C.CAR_TYPES.includes(type); return { loco, car, rolling: loco || car }; }
  function applyTypeShows(form) {
    const sel = form && $('select[name="type"]', form); if (!sel || form.dataset.form !== 'item') return;
    const sh = typeShows(sel.value);
    for (const el of $$('[data-show]', form)) el.hidden = !sh[el.dataset.show];
  }
  function pickFld(name, label, value, list, show, curType) {
    const id = 'f_' + name;
    const vis = show ? ' data-show="' + show + '"' + (typeShows(curType)[show] ? '' : ' hidden') : '';
    return '<div' + vis + '><label for="' + id + '">' + esc(label) + '</label><select id="' + id + '" name="' + name + '" data-pick="' + list + '" data-prev="' + esc(value || '') + '">' + pickOptions(list, value) + '</select>' +
      '<div class="pickadd" hidden><input name="' + name + '__new" placeholder="New ' + esc((PICK_LABEL[list] || list).toLowerCase()) + '" autocomplete="off"><button type="button" class="btn small" data-action="pick-add" data-field="' + name + '">Add</button><button type="button" class="btn small" data-action="pick-cancel" data-field="' + name + '" aria-label="Cancel">✕</button></div></div>';
  }
  // Adds a value to a pick list (or brings back one that was removed). Returns the stored spelling.
  function addToList(list, value) {
    const v = String(value || '').trim().replace(/\s+/g, ' '); if (!v) return '';
    const id = C.listKey(list, v), cur = data.lists.find(r => r.id === id);
    if (cur && !cur.deleted) return cur.value;
    upsert('lists', { id, list, value: v });
    return v;
  }
  // Turns "＋ Add new…" choices into real values (adding them to their list) before a form is saved.
  function resolvePicks(form, f) {
    for (const sel of $$('select[data-pick]', form)) {
      const k = sel.name;
      if (f[k] === ADD_NEW) f[k] = (f[k + '__new'] || '').trim() ? addToList(sel.dataset.pick, f[k + '__new']) : (sel.dataset.prev || '');
      delete f[k + '__new'];
    }
    return f;
  }
  function pickAdd(field) {
    const sel = $('#f_' + field), box = sel && sel.nextElementSibling; if (!sel || !box) return;
    const inp = $('input', box), v = addToList(sel.dataset.pick, inp.value);
    if (!v) { inp.focus(); return; }
    sel.innerHTML = pickOptions(sel.dataset.pick, v); sel.dataset.prev = v; inp.value = ''; box.hidden = true;
    toast('Added “' + v + '” to the ' + (PICK_LABEL[sel.dataset.pick] || '') + ' list');
  }
  function pickCancel(field) {
    const sel = $('#f_' + field), box = sel && sel.nextElementSibling; if (!sel || !box) return;
    sel.innerHTML = pickOptions(sel.dataset.pick, sel.dataset.prev); $('input', box).value = ''; box.hidden = true;
  }
  function manageList(list, filter) {
    const vals = C.listValues(data, list), q = (filter || '').toLowerCase(), extra = C.valuesNotOnList(data, list);
    const shown = q ? vals.filter(v => v.toLowerCase().includes(q)) : vals;
    const body = '<div class="dlg-body"><form data-form="picklist" data-list="' + list + '" class="row"><input name="value" placeholder="Add a new value" autocomplete="off" style="flex:1;min-width:180px"><button class="btn primary" type="submit">Add</button></form>' +
      (extra.length ? '<div class="hint" style="margin-top:10px">' + extra.length + ' value' + (extra.length === 1 ? ' is' : 's are') + ' used in your records but not on this list: ' + esc(extra.slice(0, 8).join(', ')) + (extra.length > 8 ? '…' : '') + ' <button class="btn small" data-action="pick-add-used" data-list="' + list + '">Add ' + (extra.length === 1 ? 'it' : 'them') + '</button></div>' : '') +
      '<div class="row" style="margin-top:10px"><input id="pickfilter" data-list="' + list + '" placeholder="Search ' + vals.length + ' values" value="' + esc(filter || '') + '" autocomplete="off"></div>' +
      '<ul class="picklist">' + shown.map(v => '<li><span>' + esc(v) + '</span><button class="btn small danger" data-action="pick-remove" data-list="' + list + '" data-value="' + esc(v) + '" aria-label="Remove ' + esc(v) + '">✕</button></li>').join('') + (shown.length ? '' : '<li class="muted">No matches.</li>') + '</ul>' +
      '<p class="muted">Removing a value only takes it off the drop-down. Models that already use it keep it.</p></div>';
    openDialog((PICK_LABEL[list] || list) + ' list', body, '<span class="spacer"></span><button class="btn primary" data-action="close-dlg">Done</button>');
    if (filter) { const fi = $('#pickfilter'); fi.focus(); fi.setSelectionRange(fi.value.length, fi.value.length); }
  }

  function formValues(form) { const o = {}; new FormData(form).forEach((v, k) => { o[k] = typeof v === 'string' ? v : ''; }); return o; }
  const numOrBlank = v => (v === '' || v == null ? '' : C.num(v));
  function kv(label, value) { return value === '' || value == null ? '' : '<dt>' + esc(label) + '</dt><dd>' + value + '</dd>'; }
  function linkTag(url, text) { const u = C.safeUrl(url); return u ? '<a href="' + esc(u) + '" target="_blank" rel="noopener noreferrer">' + esc(text || u) + '</a>' : ''; }

  /* ---------------- dialog ---------------- */
  const dlg = $('#dlg');
  function openDialog(title, body, foot) {
    dlg.innerHTML = '<div class="dlg-head"><h2>' + esc(title) + '</h2><button type="button" class="btn small" data-action="close-dlg" aria-label="Close">✕</button></div>' + body + (foot ? '<div class="dlg-foot">' + foot + '</div>' : '');
    if (!dlg.open) dlg.showModal();
    hydratePhotos(dlg);
  }
  function formDialog(title, kind, id, bodyHtml, extraAttrs) {
    // The form wraps body + footer so the Save button submits it.
    dlg.innerHTML = '<form data-form="' + kind + '" data-id="' + esc(id || '') + '" ' + (extraAttrs || '') + '>' +
      '<div class="dlg-head"><h2>' + esc(title) + '</h2><button type="button" class="btn small" data-action="close-dlg" aria-label="Close">✕</button></div>' +
      '<div class="dlg-body">' + bodyHtml + '</div>' +
      '<div class="dlg-foot"><button type="button" class="btn" data-action="close-dlg">Cancel</button><button type="submit" class="btn primary">Save</button></div></form>';
    if (!dlg.open) dlg.showModal();
    hydratePhotos(dlg);
  }
  dlg.addEventListener('close', () => { if (ui.draft && ui.draft.cancel) ui.draft.cancel(); ui.draft = null; });

  /* ---------------- item views ---------------- */
  function itemServiceTag(i) {
    const d = C.serviceDue(i, today()); if (!d) return '';
    if (d.neverServiced && !d.due) return '<span class="tag warn">Set a start date for service</span>';
    if (d.overdue) return '<span class="tag bad">Service overdue</span>';
    if (d.daysUntil <= 30) return '<span class="tag warn">Service in ' + d.daysUntil + 'd</span>';
    return '';
  }
  // Duplicate units (v3.30): the filter lapses by itself once no record has a quantity of 2 or more.
  function showingDups() { return ui.dupsOnly && C.duplicateUnits(data.items).units > 0; }
  function dupUnitsHtml() {
    const d = C.duplicateUnits(data.items); if (!d.units) return '';
    const on = showingDups();
    return '<div class="dupnote"><span>' + (on ? d.records + ' model' + (d.records === 1 ? '' : 's') + ', ' : 'includes ') + d.units + ' duplicate unit' + (d.units === 1 ? '' : 's') + '</span>' +
      '<button class="btn small' + (on ? ' primary' : '') + '" data-action="toggle-dups">' + (on ? 'Show all' : 'Show duplicates') + '</button></div>';
  }
  function filteredItems() {
    const q = ui.q.trim().toLowerCase(), dups = showingDups();
    const list = C.live(data.items).filter(i => (!dups || C.qty(i) > 1) && (!ui.type || i.type === ui.type) && (!ui.scale || i.scale === ui.scale) &&
      (!q || [i.name, i.manufacturer, i.productLine, i.productCode, i.upc, i.railroad, i.roadNumber, i.livery, i.location, i.notes, i.era, i.power, i.locoType, i.carClass, i.assetId, i.dccSound, i.dccAddress, i.vendor, i.decoder, i.decoderType].join(' ').toLowerCase().includes(q)));
    const by = {
      name: (a, b) => (a.name || '').localeCompare(b.name || ''),
      recent: (a, b) => (b.createdAt || b.updatedAt || 0) - (a.createdAt || a.updatedAt || 0),
      value: (a, b) => (C.num(b.currentValue) || C.num(b.purchasePrice)) - (C.num(a.currentValue) || C.num(a.purchasePrice)),
      location: (a, b) => (a.location || '~').localeCompare(b.location || '~') || (a.name || '').localeCompare(b.name || '')
    };
    return list.sort(by[ui.sort] || by.name);
  }
  function viewCollection() {
    const all = C.live(data.items);
    const scales = uniq(all.map(i => i.scale)), types = uniq(all.map(i => i.type));
    const rep = C.insuranceReport(data.items, settings.highValue);
    return '<div class="stats"><div class="stat"><b>' + rep.records + '</b><span>Records</span></div><div class="stat"><b>' + rep.units + '</b><span>Total units</span>' + dupUnitsHtml() + '</div><div class="stat"><b>' + money(rep.value) + '</b><span>Estimated value</span></div></div>' +
      '<div class="toolbar"><input type="search" placeholder="Search name, maker, code, location…" value="' + esc(ui.q) + '" data-filter="q" aria-label="Search">' +
      '<select data-filter="type" aria-label="Type"><option value="">All types</option>' + types.map(t => '<option' + (t === ui.type ? ' selected' : '') + '>' + esc(t) + '</option>').join('') + '</select>' +
      '<select data-filter="scale" aria-label="Scale"><option value="">All scales</option>' + scales.map(t => '<option' + (t === ui.scale ? ' selected' : '') + '>' + esc(t) + '</option>').join('') + '</select>' +
      (tableView() ? '<button class="btn small" data-action="tv-cols">☰ Columns</button>' : '<select data-filter="sort" aria-label="Sort"><option value="name"' + (ui.sort === 'name' ? ' selected' : '') + '>Sort: name</option><option value="recent"' + (ui.sort === 'recent' ? ' selected' : '') + '>Sort: newest</option><option value="value"' + (ui.sort === 'value' ? ' selected' : '') + '>Sort: value</option><option value="location"' + (ui.sort === 'location' ? ' selected' : '') + '>Sort: location</option></select>') +
      '<div class="seg viewtoggle" role="group" aria-label="View"><button class="btn small' + (tableView() ? '' : ' primary') + '" data-action="set-cview" data-v="cards" aria-pressed="' + !tableView() + '">▦ Cards</button><button class="btn small' + (tableView() ? ' primary' : '') + '" data-action="set-cview" data-v="table" aria-pressed="' + tableView() + '">☰ Table</button></div>' +
      '<span class="spacer"></span><button class="btn" data-action="scan">📷 Scan</button><button class="btn primary" data-action="add-item">＋ Add model</button></div><div id="results"></div>';
  }
  function renderResults() {
    const box = $('#results'); if (!box) return;
    const list = filteredItems();
    if (!C.live(data.items).length) { box.innerHTML = '<div class="empty"><p><b>Your collection is empty.</b></p><p>Add a model, or import a spreadsheet from Settings.</p><button class="btn primary" data-action="add-item">＋ Add your first model</button></div>'; return; }
    if (!list.length) { box.innerHTML = '<div class="empty">No models match your search.</div>'; return; }
    if (tableView()) return renderTable(box, list);
    const dups = showingDups();
    box.innerHTML = '<div class="cards">' + list.map(i => {
      const ph = (i.photos || [])[0], q = C.qty(i);
      return '<div class="card" tabindex="0" role="button" data-action="open-item" data-id="' + esc(i.id) + '"><div class="thumb"><span class="fb">' + iconFor(i.type) + '</span>' + (ph ? photoImg(ph) : '') + (dups ? '<span class="qtybadge">×' + q + '</span>' : '') + '</div><div class="body"><div class="t">' + esc(i.name) + (q > 1 && !dups ? ' <span class="muted">×' + q + '</span>' : '') + '</div><div class="s">' + esc([i.manufacturer, i.productCode].filter(Boolean).join(' · ')) + '</div>' +
        (i.scale ? '<span class="tag">' + esc(i.scale) + '</span>' : '') + (i.location ? '<span class="tag">📍 ' + esc(i.location) + '</span>' : '') + itemServiceTag(i) + '</div></div>';
    }).join('') + '</div>';
    hydratePhotos(box);
  }

  /* car weight (v3.13) */
  function fmtOz(oz) { return (Math.round(oz * 100) / 100) + ' oz (' + Math.round(oz * C.OZ_TO_G) + ' g)'; }
  function weightHtml(i) {
    if (i && C.LOCO_TYPES.includes(i.type)) return '<span class="muted">The NMRA weight guide is for cars, so there is no recommended weight for locomotives.</span>';
    const w = C.weightCheck(i || {}, settings.weightTolPct);
    if (w.status === 'noscale') return '<span class="muted">Recommended weight: set the scale to ' + C.NMRA_WEIGHT.scales.map(r => r.scale).join(', ') + ' to see it.</span>';
    if (w.status === 'nolength') return '<span class="muted">Recommended weight: enter the car body length.</span>';
    const rec = 'NMRA recommended weight: <b>' + fmtOz(w.recommended) + '</b> <span class="muted">(' + esc(w.row.scale) + ': ' + w.row.initial + ' oz + ' + w.row.perInch + ' oz per inch)</span>';
    const range = '<br>Range (±' + w.tolPct + '%): <b>' + w.low + ' – ' + w.recommended + ' – ' + w.high + ' oz</b> <span class="muted">(low – target – high)</span>';
    if (w.status === 'noweight') return rec + range;
    const d = Math.abs(w.diff), act = Math.round(C.num(i.carWeight) * 100) / 100;
    return rec + range + '<br>' + (w.status === 'ok' ? '<span class="tag wtok">✓ ' + act + ' oz is within range</span>' : w.status === 'light' ? '<span class="tag wtbad">' + d + ' oz light</span> <span class="muted">Add about ' + d + ' oz, low in the car.</span>' : '<span class="tag wtbad">' + d + ' oz heavy</span> <span class="muted">Extra weight adds drag.</span>');
  }

  function hasCamera() { return DEV.device === 'ipad' || DEV.device === 'iphone' || (navigator.maxTouchPoints || 0) > 1; }
  function pickPhoto(camera) { // must run straight from a tap
    let inp = $('#quickphoto');
    if (!inp) { inp = document.createElement('input'); inp.type = 'file'; inp.accept = 'image/*'; inp.id = 'quickphoto'; inp.hidden = true; document.body.appendChild(inp); }
    if (camera) inp.setAttribute('capture', 'environment'); else inp.removeAttribute('capture');
    inp.value = ''; inp.click();
  }
  function addrHint(addr, id) { const u = C.addressUsers(data.items, addr, id); return u.length ? '<span class="tag wtbad">⚠️ Address ' + esc(String(addr).trim()) + ' is already used by ' + esc(u.map(x => x.name).join(', ')) + '</span>' : ''; }

  /* track test log (v3.20) */
  function testsHtml(i) {
    const list = (i.tests || []).filter(t => C.isDate(t.date)).slice().sort((a, b) => b.date.localeCompare(a.date));
    const rows = list.slice(0, 6).map(t => '<tr><td>' + esc(t.date) + '</td><td>' + (t.result === 'problem' ? ((t.problems || []).map(k => '<span class="tag wtbad">' + esc(C.testProblemLabel(k)) + '</span>').join(' ') || '<span class="tag wtbad">Problem</span>') : '<span class="tag wtok">✓ Ran well</span>') + '<div class="muted">' + esc([t.where, t.note].filter(Boolean).join(' · ')) + '</div></td><td class="num"><button class="btn small danger" data-action="del-test" data-id="' + esc(i.id) + '" data-tid="' + esc(t.id) + '" aria-label="Delete test">✕</button></td></tr>').join('');
    return '<h3 class="section">Track tests</h3>' + (rows ? '<div class="tablewrap"><table><tr><th>Date</th><th>Result</th><th></th></tr>' + rows + '</table></div>' + (list.length > 6 ? '<p class="muted">' + (list.length - 6) + ' older runs in Reports ▸ Track tests.</p>' : '') : '<p class="muted">No test runs yet.</p>') +
      '<p><button class="btn" data-action="log-test" data-id="' + esc(i.id) + '">🛤 Log test run</button></p>';
  }
  function logTestDialog(i) {
    formDialog('Test run: ' + (i.name || 'model'), 'test', i.id,
      '<div class="grid">' + fld('date', 'Date', today(), { type: 'date', required: true }) + fld('where', 'Where (layout, club, test track)', '') + '</div>' +
      '<div class="row" style="margin:12px 0"><label class="inline"><input type="radio" name="result" value="ok" checked> ✓ Ran well</label><label class="inline"><input type="radio" name="result" value="problem"> ⚠️ Had a problem</label></div>' +
      '<div id="testprobs" hidden><p style="margin:0 0 6px"><b>What happened?</b></p><ul class="checklist">' + C.TEST_PROBLEMS.map(([k, l]) => '<li><label><input type="checkbox" name="problem" value="' + k + '"><span>' + esc(l) + '</span></label></li>').join('') + '</ul></div>' +
      '<div class="grid" style="margin-top:10px">' + fld('note', 'Notes (where on the layout, what you tried)', '', { textarea: true, rows: 2, wide: true }) + '</div>');
  }

  /* service checklist (v3.12) */
  function serviceWorkHtml(m) {
    const tasks = (m.tasks || []).map(k => esc(C.serviceTaskLabel(k)));
    const note = (m.note || '').trim();
    const showNote = note && !(tasks.length && note === 'Serviced');
    return (tasks.length ? '<div>' + tasks.map(t => '✓ ' + t).join('<br>') + '</div>' : '') + (showNote ? '<div' + (tasks.length ? ' class="muted"' : '') + '>' + esc(note) + '</div>' : '');
  }
  function serviceLastDoneHtml(i) {
    const last = C.lastDoneByTask(i), tasks = C.serviceTasksFor(i).filter(t => last[t.key]);
    if (!tasks.length) return '';
    return '<details class="svlast"><summary>Last done, by task</summary><dl class="kv">' + tasks.map(t => kv(t.label, esc(last[t.key]))).join('') + '</dl></details>';
  }
  function serviceFormHtml(i, from) {
    const groups = [];
    for (const t of C.serviceTasksFor(i)) { let g = groups.find(x => x.name === t.group); if (!g) groups.push(g = { name: t.group, tasks: [] }); g.tasks.push(t); }
    const boxes = groups.map(g => '<div class="svgroup"><div class="svgh">' + esc(g.name) + '</div><ul class="checklist svlist">' + g.tasks.map(t =>
      '<li><label><input type="checkbox" name="task" value="' + esc(t.key) + '"><span><b>' + esc(t.label) + '</b><span class="svtip">' + esc(t.tip) + '</span></span></label></li>').join('') + '</ul></div>').join('');
    return '<form data-form="service" data-id="' + esc(i.id) + '" data-from="' + esc(from) + '" class="svform">' +
      (from === 'service' && C.CAR_TYPES.includes(i.type) ? '<p class="hint" style="margin:0 0 8px">' + weightHtml(i) + '</p>' : '') + '<p class="muted" style="margin:0 0 8px">Tick what you did. Each tick is saved with the date, so you can see when every job was last done.</p>' + boxes +
      '<div class="grid" style="margin-top:10px"><div><label for="sv_date">Date</label><input id="sv_date" name="date" type="date" value="' + today() + '" required></div><div class="wide"><label for="sv_note">Notes (optional)</label><input id="sv_note" name="note" placeholder="Anything else, e.g. replaced coupler spring"></div><div><button class="btn primary" type="submit">Save service entry</button></div></div></form>';
  }
  function logServiceDialog(i) {
    openDialog('Log service: ' + (i.name || 'model'), '<div class="dlg-body">' + serviceFormHtml(i, 'service') + '</div>', '<span class="spacer"></span><button class="btn" data-action="close-dlg">Cancel</button>');
  }

  function showItem(id) {
    const i = find('items', id); if (!i) return;
    const q = C.qty(i);
    const price = [i.purchaseDate, i.purchasePrice !== '' && i.purchasePrice != null ? money(i.purchasePrice) + (q > 1 ? ' each' : '') : '', i.vendor].filter(Boolean).join(' · ');
    const due = C.serviceDue(i, today());
    const cvRows = (i.cvs || []).map(c => '<tr><td>CV' + c.cv + '</td><td>' + esc(c.value) + '</td><td class="muted">' + esc(c.note) + '</td></tr>').join('');
    const maint = (i.maintenance || []).map(m => '<tr><td>' + esc(m.date) + '</td><td>' + serviceWorkHtml(m) + '</td><td class="num"><button class="btn small danger" data-action="del-service" data-id="' + esc(i.id) + '" data-mid="' + esc(m.id) + '" aria-label="Delete entry">✕</button></td></tr>').join('');
    const body = '<div class="dlg-body">' +
      ((i.photos || []).length ? '<div class="photos">' + i.photos.map(p => '<div class="ph" data-action="photo-view" data-pid="' + esc(p.id) + '" data-drive="' + esc(p.driveId || '') + '">' + photoImg(p) + '</div>').join('') + '</div>' : '') +
      '<dl class="kv">' + kv('Type', esc(i.type)) + kv('Power', esc(i.power)) + kv('Locomotive type', esc(i.locoType)) + kv('Car class', esc(i.carClass)) + kv('Manufacturer', esc(i.manufacturer)) + kv('Product line', esc(i.productLine)) + kv('Product code', esc(i.productCode)) + kv('UPC / barcode', esc(i.upc)) + kv('Railroad / Railway', esc(i.railroad)) + kv('Road number', esc(i.roadNumber)) + kv('Scale', esc(i.scale)) + kv('Era', esc(i.era)) + kv('Livery', esc(i.livery)) + kv('Condition', esc(i.condition)) +
      kv('Quantity', q > 1 ? String(q) : '') + kv('Location', esc(i.location)) + kv('Purchased', esc(price)) + kv('Current value', i.currentValue !== '' && i.currentValue != null ? money(i.currentValue) : '') + kv('Replacement value', i.replacementValue !== '' && i.replacementValue != null ? money(i.replacementValue) : '') + kv('Asset ID', esc(i.assetId)) + kv('Notes', esc(i.notes).replace(/\n/g, '<br>')) + '</dl>' +
      ((i.dccSound || i.dccAddress || i.decoder || i.decoderType || i.decoderVersion || cvRows) ? '<h3 class="section">DCC</h3><dl class="kv">' + kv('DCC / sound', esc(i.dccSound)) + kv('Address', esc(i.dccAddress) + (C.addressUsers(data.items, i.dccAddress, i.id).length ? ' <span class="tag wtbad">also used by ' + esc(C.addressUsers(data.items, i.dccAddress, i.id).map(x => x.name).join(', ')) + '</span>' : '')) + kv('Decoder brand', esc(i.decoder)) + kv('Decoder type', esc(i.decoderType)) + kv('Decoder version', esc(i.decoderVersion)) + '</dl>' + (cvRows ? '<div class="tablewrap"><table><tr><th>CV</th><th>Value</th><th>Note</th></tr>' + cvRows + '</table></div>' : '') : '') +
      ((C.CAR_TYPES.includes(i.type) || i.carLength || i.carWeight) ? '<h3 class="section">Length and weight</h3><dl class="kv">' + kv('Body length', i.carLength !== '' && i.carLength != null ? esc(i.carLength) + ' in' : '') + kv('Actual weight', i.carWeight !== '' && i.carWeight != null ? esc(fmtOz(C.num(i.carWeight))) : '') + '</dl><p>' + weightHtml(i) + '</p>' : '') +
      '<h3 class="section">Maintenance</h3>' + (due ? '<p>' + (due.due ? 'Next service due <b>' + esc(due.due) + '</b> ' + (due.overdue ? '<span class="tag bad">overdue</span>' : '') : '<span class="warn">Add a service entry or purchase date to start the schedule.</span>') + '</p>' : '<p class="muted">No service interval set. Edit this model to add one.</p>') +
      (maint ? '<div class="tablewrap"><table><tr><th>Date</th><th>Work done</th><th></th></tr>' + maint + '</table></div>' : '') +
      testsHtml(i) + serviceLastDoneHtml(i) + '<h3 class="section">Log service</h3>' + serviceFormHtml(i, 'item') + '</div>';
    dlg.innerHTML = '<div class="dlg-head"><h2>' + esc(i.name) + '</h2><button type="button" class="btn small" data-action="close-dlg" aria-label="Close">✕</button></div>' + body +
      '<div class="dlg-foot"><button class="btn danger" data-action="delete-item" data-id="' + esc(i.id) + '">Delete</button><span class="spacer"></span><button class="btn" data-action="quick-photo" data-id="' + esc(i.id) + '">📷 Photo</button><button class="btn" data-action="label-item" data-id="' + esc(i.id) + '">🏷️ Label</button><button class="btn" data-action="clone-item" data-id="' + esc(i.id) + '">Clone</button><button class="btn primary" data-action="edit-item" data-id="' + esc(i.id) + '">Edit</button></div>';
    if (!dlg.open) dlg.showModal();
    hydratePhotos(dlg);
  }

  function itemFormHtml(i) {
    const v = i || {};
    return datalist('dl_scale', SCALES) + datalist('dl_loc', uniq(C.live(data.items).map(x => x.location).concat(C.listValues(data, 'location')))) +
      '<div class="grid">' + fld('name', 'Name / model *', v.name, { required: true, wide: true }) + fld('type', 'Type', v.type, { options: C.TYPES }) + pickFld('manufacturer', 'Manufacturer', v.manufacturer, 'manufacturer') + pickFld('productLine', 'Product line', v.productLine, 'productLine') + fld('productCode', 'Product code', v.productCode) + fld('upc', 'UPC / barcode', v.upc, { inputmode: 'numeric' }) +
      pickFld('railroad', 'Railroad / Railway', v.railroad, 'railroad') + fld('roadNumber', 'Road number', v.roadNumber) + fld('scale', 'Scale', v.scale, { list: 'dl_scale' }) + pickFld('era', 'Era', v.era, 'era') + fld('livery', 'Livery / paint scheme', v.livery) +
      pickFld('power', 'Power', v.power, 'power', 'loco', v.type) + pickFld('locoType', 'Locomotive type', v.locoType, 'locoType', 'loco', v.type) + pickFld('carClass', 'Car class', v.carClass, 'carClass', 'car', v.type) +
      pickFld('condition', 'Condition', v.condition, 'condition') + fld('quantity', 'Quantity', v.quantity == null ? 1 : v.quantity, { type: 'number', min: 1, step: 1, inputmode: 'numeric' }) + fld('location', 'Storage location / box', v.location, { list: 'dl_loc' }) + '<div><label>Asset ID</label><div class="assetid">' + (v.assetId && v.id ? esc(v.assetId) : '<span class="muted">Given automatically when you save</span>') + '</div></div></div>' +
      '<div id="duphint"></div>' +
      '<fieldset><legend>Purchase and value (per unit)</legend><div class="grid">' + fld('purchaseDate', 'Purchase date', v.purchaseDate, { type: 'date' }) + fld('purchasePrice', 'Price paid', v.purchasePrice, { type: 'number', step: '0.01', min: 0, inputmode: 'decimal' }) + pickFld('vendor', 'Vendor', v.vendor, 'vendor') +
      fld('currentValue', 'Current value', v.currentValue, { type: 'number', step: '0.01', min: 0, inputmode: 'decimal' }) + fld('replacementValue', 'Replacement value (insurance)', v.replacementValue, { type: 'number', step: '0.01', min: 0, inputmode: 'decimal' }) + '</div></fieldset>' +
      '<fieldset data-show="rolling"' + (typeShows(v.type).rolling ? '' : ' hidden') + '><legend>Length and weight</legend><div class="grid">' + fld('carLength', 'Body length (inches)', v.carLength, { type: 'number', step: '0.01', min: 0, inputmode: 'decimal' }) + fld('carWeight', 'Actual weight (oz)', v.carWeight, { type: 'number', step: '0.01', min: 0, inputmode: 'decimal' }) + '<div class="wide" id="wtcalc">' + weightHtml(v) + '</div></div><p class="muted" style="margin:6px 0 0">Measure the body end to end, not counting the couplers. For cars, the NMRA recommended weight fills in by itself from the scale and length. The Trains page adds these up.</p></fieldset>' +
      '<fieldset><legend>DCC</legend><div class="grid">' + pickFld('dccSound', 'DCC / sound', v.dccSound, 'dccSound') + fld('decoderVersion', 'Decoder version #', v.decoderVersion) + pickFld('decoder', 'Decoder brand', v.decoder, 'decoder') + pickFld('decoderType', 'Decoder type', v.decoderType, 'decoderType') + fld('dccAddress', 'Loco address', v.dccAddress) + '<div class="wide" id="addrhint">' + addrHint(v.dccAddress, v.id) + '</div>' + fld('cvsText', 'CV settings: one per line, e.g. CV3=10 # acceleration', C.cvsToText(v.cvs), { textarea: true, rows: 5, wide: true }) + '</div></fieldset>' +
      '<fieldset><legend>Service schedule</legend><div class="grid">' + fld('serviceIntervalMonths', 'Service every (months)', v.serviceIntervalMonths, { type: 'number', min: 1, step: 1, inputmode: 'numeric' }) + fld('lastServiced', 'Last serviced', v.lastServiced, { type: 'date' }) + '</div></fieldset>' +
      photosFieldset() +
      '<div class="grid" style="margin-top:12px">' + fld('notes', 'Notes', v.notes, { textarea: true, wide: true }) + '</div>';
  }
  function photosFieldset() { return '<fieldset><legend>Photos</legend><div class="photos" id="formphotos">' + photoThumbs(ui.draft.photos) + '</div><label class="btn small" style="cursor:pointer">📷 Add photos<input id="photoinput" type="file" accept="image/*" multiple hidden></label> <span class="muted" id="photomsg"></span></fieldset>'; }
  function photoThumbs(list) { return list.map((p, idx) => '<div class="ph"><span class="fb"></span>' + photoImg(p) + '<button type="button" class="x" data-action="photo-remove" data-idx="' + idx + '" aria-label="Remove photo">✕</button></div>').join(''); }

  function photoDraft(src) {
    return { photos: (src.photos || []).map(p => Object.assign({}, p)), added: [], saved: false, cancel() { if (!this.saved) this.added.forEach(p => { idb.del(p.id).catch(() => { }); urlCache.delete(p.id); }); } };
  }
  function editItem(id, prefill) {
    const existing = id ? find('items', id) : null;
    const src = existing || prefill || {};
    ui.draft = photoDraft(src);
    formDialog(existing ? 'Edit model' : 'Add model', 'item', existing ? existing.id : '', itemFormHtml(src));
  }
  function saveItem(form) {
    const f = resolvePicks(form, formValues(form)), id = form.dataset.id, existing = id ? find('items', id) : null;
    const rec = Object.assign({ id: C.uid(), createdAt: Date.now(), maintenance: [] }, existing || {});
    for (const k of ['name', 'type', 'manufacturer', 'productLine', 'productCode', 'upc', 'railroad', 'roadNumber', 'scale', 'era', 'livery', 'power', 'locoType', 'carClass', 'condition', 'purchaseDate', 'vendor', 'location', 'dccSound', 'dccAddress', 'decoder', 'decoderType', 'decoderVersion', 'lastServiced', 'notes']) rec[k] = (f[k] || '').trim();
    const sh = typeShows(rec.type); if (!sh.loco) { rec.power = ''; rec.locoType = ''; } if (!sh.car) rec.carClass = '';
    rec.quantity = Math.max(1, Math.floor(C.num(f.quantity)) || 1);
    for (const k of ['purchasePrice', 'currentValue', 'replacementValue', 'serviceIntervalMonths', 'carLength', 'carWeight']) rec[k] = numOrBlank(f[k]);
    if (!sh.rolling) { rec.carLength = ''; rec.carWeight = ''; }
    rec.cvs = C.parseCVs(f.cvsText);
    rec.photos = ui.draft.photos; ui.draft.saved = true;
    upsert('items', rec); cleanupPhotos((existing && existing.photos) || []); // drops only the photos that were removed
    dlg.close(); render(); toast('Saved');
  }

  /* ---------------- install helper (v3.16) ---------------- */
  // Chrome and Edge can install with one click (beforeinstallprompt). Safari on Mac, iPad and iPhone cannot be
  // installed by a web page (Apple does not allow it), so those get the 2-3 steps for that device.
  let installPrompt = null;
  const DEV = C.detectDevice(navigator.userAgent, navigator.maxTouchPoints);
  const APP_URL = C.appUrl(location.href);
  const DEV_NAME = { mac: 'Mac', ipad: 'iPad', iphone: 'iPhone' };
  function addDaysStr(d, n) { const x = new Date(d + 'T12:00:00'); x.setDate(x.getDate() + n); return C.todayStr(x.getTime()); }
  function isInstalled() { return (window.matchMedia && matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true; }
  window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); installPrompt = e; refreshInstall(); });
  window.addEventListener('appinstalled', () => { installPrompt = null; toast('Rail Ledger is installed. Open it from your Dock or apps.'); refreshInstall(); });
  const SHARE_ICON = '<svg class="ico" viewBox="0 0 24 24" aria-label="Share button"><path d="M12 3v12M8 7l4-4 4 4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><path d="M7 10H5v11h14V10h-2" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>';
  function installSteps(dev) {
    const here = dev === DEV.device, b = here ? DEV.browser : 'safari';
    const signIn = '<li>Open Rail Ledger from its new icon and go to <b>Settings ▸ Sign in with Google</b>. On the “Google hasn’t verified this app” screen, choose <b>Advanced</b>, then <b>Go to Rail Ledger</b>, and allow Drive access. Your collection then downloads from Drive.</li>';
    if (dev === 'mac') {
      if (here && installPrompt) return '<p><button class="btn primary big" data-action="install-now">⬇️ Install Rail Ledger on this Mac</button></p><p class="muted">One click. It then opens from the Dock or Launchpad like any app.</p><ol>' + signIn + '</ol>';
      if (here && (b === 'chrome' || b === 'edge')) return '<ol><li>Click the install icon <span class="kbd">⊕ 🖥</span> at the right end of the address bar, then <b>Install</b>.</li><li>No icon? ' + (b === 'edge' ? 'Use the <b>⋯</b> menu ▸ <b>Apps ▸ Install this site as an app</b>.' : 'Use the <b>⋮</b> menu ▸ <b>Cast, save and share ▸ Install page as app</b>.') + '</li>' + signIn + '</ol>';
      if (here && b === 'firefox') return '<p class="warn">Firefox cannot install web apps. Open the address above in <b>Safari</b> or <b>Chrome</b> instead.</p>';
      return '<ol>' + (here ? '' : '<li>On the Mac, open the address above in <b>Safari</b>.</li>') + '<li>In the menu bar at the top of the screen, choose <b>File ▸ Add to Dock…</b></li><li>Click <b>Add</b>. Rail Ledger now opens from the Dock and Launchpad.</li>' + signIn + '</ol><p class="muted">Needs macOS Sonoma (14) or newer. In Chrome or Edge, an Install button appears here instead.</p>';
    }
    const where = dev === 'ipad' ? 'at the top right, next to the address bar' : 'at the bottom of the screen';
    return '<ol>' + (here && b === 'safari' ? '' : '<li>On the ' + DEV_NAME[dev] + ', open the address in <b>Safari</b>: point the camera at the QR code above and tap the link, or open the link you sent yourself.</li>') +
      '<li>Tap the <b>Share</b> button ' + SHARE_ICON + ' ' + where + '. If you don’t see it, tap <b>•••</b> first.</li>' +
      '<li>Scroll down, tap <b>Add to Home Screen</b>, then <b>Add</b>.</li>' + signIn + '</ol>' +
      '<p class="muted">The installed app keeps its own sign-in, separate from Safari, which is why you sign in once more inside it. Installing also stops Safari from clearing the app’s data after weeks without use.</p>';
  }
  function installPanel() {
    const dev = ui.installFor || (DEV.device === 'other' ? 'mac' : DEV.device);
    const tab = d => '<button class="btn small' + (d === dev ? ' primary' : '') + '" data-action="install-for" data-dev="' + d + '">' + DEV_NAME[d] + (d === DEV.device ? ' (this device)' : '') + '</button>';
    let qr = ''; try { qr = qrSvg(APP_URL); } catch (e) { /* QR library missing: link only */ }
    return '<div class="installpanel"><div class="installlink"><div class="qr">' + qr + '</div><div><p style="margin-top:0">App address:<br><a href="' + esc(APP_URL) + '" target="_blank" rel="noopener"><b>' + esc(APP_URL) + '</b></a></p>' +
      '<div class="row"><button class="btn small" data-action="install-copy">📋 Copy link</button><button class="btn small" data-action="install-share">✉️ Send link</button></div>' +
      '<p class="muted">To set up an iPad or iPhone, scan the QR code with its camera, or send yourself the link.</p></div></div>' +
      '<p style="margin-bottom:4px"><b>Steps for:</b></p><div class="row">' + ['mac', 'ipad', 'iphone'].map(tab).join('') + '</div><div class="installsteps">' + installSteps(dev) + '</div></div>';
  }
  function installBanner() {
    if (isInstalled() || DEV.device === 'other' || ui.view === 'settings') return '';
    const h = settings.installHidden; if (h === 'never' || (h && h >= today())) return '';
    return '<div class="remind installbar" role="region" aria-label="Install"><div class="remind-h"><b>📲 Install Rail Ledger on this ' + DEV_NAME[DEV.device] + '</b><span class="spacer"></span>' +
      (installPrompt ? '<button class="btn small primary" data-action="install-now">Install</button>' : '<button class="btn small primary" data-action="install-how">Show me how</button>') +
      '<button class="btn small" data-action="install-hide" data-days="30">Not now</button><button class="btn small" data-action="install-hide" data-days="never">Don’t show again</button></div>' +
      '<p class="muted" style="margin:4px 0 0">You’re using Rail Ledger in a browser tab. Installed, it opens from its own icon, works offline and keeps its data safer.</p></div>';
  }
  function refreshInstall() {
    const box = dlg.open && $('.installpanel', dlg);
    if (box) box.outerHTML = installPanel();
    if (ui.view === 'settings' || $('.installbar')) render();
  }

  /* ---------------- pre-orders ---------------- */
  function remindDays() { const n = Math.floor(C.num(settings.poRemindDays)); return n >= 0 ? Math.min(n, 365) : 7; }
  // v3.18: service due within 14 days or overdue, shown with the pre-order reminders.
  const SV_REMIND_DAYS = 14;
  function serviceBanner() {
    const td = today(); if (settings.svRemindHidden === td || ui.view === 'service') return '';
    const r = C.serviceReminders(data.items, td, SV_REMIND_DAYS), all = r.late.map(x => [x, true]).concat(r.soon.map(x => [x, false]));
    if (!all.length) return '';
    const when = d => d === 0 ? 'today' : d === 1 ? 'tomorrow' : 'in ' + d + ' days';
    const li = ([x, late]) => '<li><button class="linkish" data-action="open-item" data-id="' + esc(x.item.id) + '">' + esc(x.item.name || 'Model') + '</button> ' + (late ? '<span class="tag bad">' + (-x.days) + 'd overdue</span>' : '<span class="tag warn">due ' + when(x.days) + '</span>') + ' <button class="btn small" data-action="service-done" data-id="' + esc(x.item.id) + '">🔧 Log service</button></li>';
    const MAX = 5;
    return '<div class="remind" role="region" aria-label="Service reminders"><div class="remind-h"><b>🔧 Service due</b><span class="spacer"></span><button class="btn small" data-action="nav" data-view="service">Open Service</button><button class="btn small" data-action="sv-remind-hide">Hide until tomorrow</button></div>' +
      '<ul>' + all.slice(0, MAX).map(li).join('') + '</ul>' + (all.length > MAX ? '<p class="muted">…and ' + (all.length - MAX) + ' more on the Service page.</p>' : '') + '</div>';
  }
  function reminderBanner() {
    const td = today(); if (settings.poRemindHidden === td) return '';
    const r = C.preorderReminders(data.preorders, td, remindDays());
    if (!r.late.length && !r.soon.length) return '';
    const when = d => d === 0 ? 'today' : d === 1 ? 'tomorrow' : 'in ' + d + ' days';
    const li = (x, late) => '<li><button class="linkish" data-action="edit-preorder" data-id="' + esc(x.record.id) + '">' + esc(x.record.name || 'Pre-order') + '</button> <span class="muted">' + esc([x.record.vendor, x.record.expectedDelivery].filter(Boolean).join(' · ')) + '</span> ' + (late ? '<span class="tag bad">' + (-x.days) + 'd late</span>' : '<span class="tag warn">' + when(x.days) + '</span>') + '</li>';
    return '<div class="remind" role="region" aria-label="Pre-order reminders"><div class="remind-h"><b>📦 Pre-order reminders</b><span class="spacer"></span>' +
      (ui.view !== 'preorders' ? '<button class="btn small" data-action="nav" data-view="preorders">Open pre-orders</button>' : '') +
      '<button class="btn small" data-action="po-remind-hide">Hide until tomorrow</button></div>' +
      (r.soon.length ? '<p>Arriving soon:</p><ul>' + r.soon.map(x => li(x, false)).join('') + '</ul>' : '') +
      (r.late.length ? '<p>Past the expected date. Check with the vendor, then mark it Received or change the date:</p><ul>' + r.late.map(x => li(x, true)).join('') + '</ul>' : '') + '</div>';
  }
  function calendarExport(id) {
    const td = today(), list = id ? [find('preorders', id)].filter(Boolean) : data.preorders;
    const ics = C.preorderICS(list, remindDays(), td);
    if (!ics.count) { toast(id ? 'This pre-order needs a future expected delivery date first' : 'No open pre-orders with a future expected delivery date'); return; }
    const p = id ? list[0] : null;
    const name = p ? 'Pre-order ' + String(p.name || 'model').replace(/[^\w .-]+/g, ' ').trim().slice(0, 40) + '.ics' : 'Rail Ledger pre-orders.ics';
    download(name, ics.text, 'text/calendar;charset=utf-8');
    toast('Calendar file made for ' + ics.count + ' pre-order' + (ics.count === 1 ? '' : 's') + '. Open it to add to Calendar.');
  }
  // The pre-orders picked by the Open / Received / All filter, soonest delivery first.
  function shownPreorders() {
    let list = C.live(data.preorders);
    if (ui.poFilter === 'open') list = list.filter(p => C.OUTSTANDING.includes(p.status || 'Ordered'));
    else if (ui.poFilter === 'done') list = list.filter(p => !C.OUTSTANDING.includes(p.status || 'Ordered'));
    list.sort((a, b) => (a.expectedDelivery || '9999').localeCompare(b.expectedDelivery || '9999') || (a.name || '').localeCompare(b.name || ''));
    return list;
  }
  // v3.25: what Print / save PDF puts on paper, whichever view is on screen. Hidden on screen.
  function preorderPrintHtml(list) {
    const shown = { open: 'Open orders', done: 'Received / cancelled', all: 'All orders' }[ui.poFilter];
    const total = list.reduce((n, p) => n + C.num(p.cost) * C.qty(p), 0), dep = list.reduce((n, p) => n + C.num(p.deposit), 0), units = list.reduce((n, p) => n + C.qty(p), 0);
    return '<div class="printonly"><p>' + shown + ' · ' + list.length + ' order' + (list.length === 1 ? '' : 's') + ' · printed ' + today() + '</p><table class="poprint"><thead><tr><th>Model</th><th>Vendor</th><th>Order #</th><th class="num">Qty</th><th class="num">Each</th><th class="num">Total</th><th class="num">Deposit</th><th>Ordered</th><th>Expected</th><th>Status</th></tr></thead><tbody>' +
      list.map(p => '<tr><td><b>' + esc(p.name) + '</b><div>' + esc([p.type, p.manufacturer, p.productCode, p.scale].filter(Boolean).join(' · ')) + '</div></td><td>' + esc(p.vendor) + '</td><td>' + esc(p.orderNumber) + '</td><td class="num">' + C.qty(p) + '</td><td class="num">' + money(p.cost) + '</td><td class="num">' + money(C.num(p.cost) * C.qty(p)) + '</td><td class="num">' + (C.num(p.deposit) ? money(p.deposit) : '') + '</td><td class="nw">' + esc(p.dateOrdered) + '</td><td class="nw">' + esc(p.expectedDelivery) + '</td><td>' + esc(p.status || 'Ordered') + '</td></tr>').join('') +
      '<tr class="pototal"><td colspan="3"><b>Total</b></td><td class="num"><b>' + units + '</b></td><td></td><td class="num"><b>' + money(total) + '</b></td><td class="num"><b>' + money(dep) + '</b></td><td colspan="3">' + (ui.poFilter === 'open' ? '<b>Balance to pay ' + money(Math.max(0, total - dep)) + '</b>' : '') + '</td></tr></tbody></table></div>';
  }
  function viewPreorders() {
    const td = today(), s = C.preorderSummary(data.preorders, td), list = shownPreorders();
    const cards = settings.preorderView !== 'list';
    const parts = list.map(p => {
      const q = C.qty(p), open = C.OUTSTANDING.includes(p.status || 'Ordered');
      let eta = esc(p.expectedDelivery || '');
      if (open && C.isDate(p.expectedDelivery)) { const d = C.daysBetween(td, p.expectedDelivery); eta += d < 0 ? ' <span class="tag bad">' + (-d) + 'd late</span>' : d <= 30 ? ' <span class="tag warn">in ' + d + 'd</span>' : ''; }
      return {
        p, q, eta,
        own: C.findDuplicates(data.items, p).length ? ' <span class="tag warn" title="You already own this product code">already own</span>' : '',
        sub: esc([p.manufacturer, p.productCode, p.scale].filter(Boolean).join(' · ')),
        order: p.orderNumber ? '<div class="muted">Order # ' + esc(p.orderNumber) + '</div>' : '',
        link: p.url ? linkTag(p.url, LINK_TEXT) : '',
        cost: (q > 1 ? '<div class="muted">' + q + ' × ' + money(p.cost) + '</div>' : '') + (C.num(p.deposit) ? '<div class="muted">deposit ' + money(p.deposit) + '</div>' : ''),
        status: '<span class="tag ' + (p.status === 'Received' ? 'ok' : p.status === 'Delayed' ? 'warn' : p.status === 'Cancelled' ? 'bad' : '') + '">' + esc(p.status || 'Ordered') + '</span>',
        actions: '<div class="actions">' + (open ? '<button class="btn small" data-action="receive-preorder" data-id="' + esc(p.id) + '">Received</button>' : '') + (open && C.isDate(p.expectedDelivery) && p.expectedDelivery >= td ? '<button class="btn small" data-action="po-calendar" data-id="' + esc(p.id) + '" aria-label="Add to Calendar" title="Add to Calendar">📅</button>' : '') + '<button class="btn small" data-action="edit-preorder" data-id="' + esc(p.id) + '">Edit</button><button class="btn small danger" data-action="delete-preorder" data-id="' + esc(p.id) + '" aria-label="Delete">✕</button></div>'
      };
    });
    // v3.23: cards show the photo; the list stays text only.
    const cardsHtml = () => '<div class="cards">' + parts.map(x => {
      const p = x.p, ph = (p.photos || [])[0];
      return '<div class="card pocard"><div class="poopen" tabindex="0" role="button" data-action="edit-preorder" data-id="' + esc(p.id) + '"><div class="thumb"><span class="fb">' + iconFor(p.type) + '</span>' + (ph ? photoImg(ph) : '') + '</div><div class="body"><div class="t">' + esc(p.name) + '</div><div class="s">' + x.sub + '</div>' + x.status + x.own +
        '<div class="podetail">' + (p.vendor ? '<div>' + esc(p.vendor) + '</div>' : '') + x.order + '<div><b>' + money(C.num(p.cost) * x.q) + '</b></div>' + x.cost + (p.dateOrdered ? '<div class="muted">Ordered ' + esc(p.dateOrdered) + '</div>' : '') + (x.eta ? '<div>Expected ' + x.eta + '</div>' : '') + '</div></div></div>' +
        '<div class="pofoot">' + (x.link ? '<div>' + x.link + '</div>' : '') + x.actions + '</div></div>';
    }).join('') + '</div>';
    // v3.27: every fact has its own column. Below 1560 px each order becomes a block of labelled facts (see .potable in styles.css).
    const listHtml = () => '<div class="tablewrap"><table class="potable"><thead><tr><th>Model</th><th>Type</th><th>Vendor</th><th>Order #</th><th>Web link</th><th class="num">Cost</th><th>Ordered</th><th>Expected</th><th>Status</th><th></th></tr></thead><tbody>' + parts.map(x => {
      const p = x.p, td = (label, html, cls) => '<td data-label="' + label + '" class="nw' + (cls || '') + (html ? '' : ' none') + '">' + html + '</td>';
      return '<tr><td class="pomodel"><b>' + esc(p.name) + '</b>' + x.own + '<div class="muted">' + x.sub + '</div></td>' + td('Type', esc(p.type), ' wrap') + td('Vendor', esc(p.vendor), ' wrap') + td('Order #', esc(p.orderNumber)) + td('Web link', x.link) +
        td('Cost', money(C.num(p.cost) * x.q) + x.cost, ' num') + td('Ordered', esc(p.dateOrdered)) + td('Expected', x.eta) + td('Status', x.status) + '<td class="poact">' + x.actions + '</td></tr>';
    }).join('') + '</tbody></table></div>';
    return '<div class="noprint"><div class="stats"><div class="stat"><b>' + s.count + '</b><span>Open orders (' + s.units + ' units)</span></div><div class="stat"><b>' + money(s.total) + '</b><span>Total on order</span></div><div class="stat"><b>' + money(s.deposits) + '</b><span>Deposits paid</span></div><div class="stat"><b>' + money(s.balance) + '</b><span>Balance still to pay</span></div><div class="stat"><b class="' + (s.overdue ? 'bad' : '') + '">' + s.overdue + '</b><span>Past expected date</span></div></div>' +
      '<div class="toolbar"><select data-filter="poFilter" aria-label="Filter"><option value="open"' + (ui.poFilter === 'open' ? ' selected' : '') + '>Open orders</option><option value="done"' + (ui.poFilter === 'done' ? ' selected' : '') + '>Received / cancelled</option><option value="all"' + (ui.poFilter === 'all' ? ' selected' : '') + '>All</option></select><div class="seg viewtoggle" role="group" aria-label="View"><button class="btn small' + (cards ? ' primary' : '') + '" data-action="set-poview" data-v="cards" aria-pressed="' + cards + '">▦ Cards</button><button class="btn small' + (cards ? '' : ' primary') + '" data-action="set-poview" data-v="list" aria-pressed="' + !cards + '">☰ List</button></div><span class="spacer"></span><button class="btn" data-action="po-print"' + (list.length ? '' : ' disabled') + '>🖨 Print / save PDF</button><button class="btn" data-action="po-csv"' + (list.length ? '' : ' disabled') + '>⬇︎ Export CSV</button><button class="btn" data-action="po-calendar" title="Calendar events with an alert ' + remindDays() + ' days before each expected delivery">📅 Add to Calendar</button><button class="btn primary" data-action="add-preorder">＋ Add pre-order</button></div>' +
      (list.length ? (cards ? cardsHtml() : listHtml()) : '<div class="empty">No pre-orders here yet.</div>') + '</div>' + preorderPrintHtml(list);
  }
  function preorderFormHtml(p) {
    const v = p || {};
    // A new pre-order starts at HO. One saved earlier with no scale keeps showing blank until you pick one.
    const scale = v.scale || (v.id ? '' : 'HO');
    return '<div class="grid">' + fld('name', 'Name / model *', v.name, { required: true, wide: true }) + fld('type', 'Type', v.type, { options: C.TYPES }) + pickFld('manufacturer', 'Manufacturer', v.manufacturer, 'manufacturer') + pickFld('productLine', 'Product line', v.productLine, 'productLine') + fld('productCode', 'Product code', v.productCode) + fld('upc', 'UPC / barcode', v.upc, { inputmode: 'numeric' }) + fld('scale', 'Scale', scale, { options: SCALES, blank: !scale }) + '</div><div id="duphint"></div>' +
      '<fieldset><legend>Order</legend><div class="grid">' + fld('cost', 'Cost each', v.cost, { type: 'number', step: '0.01', min: 0, inputmode: 'decimal' }) + fld('quantity', 'Quantity', v.quantity == null ? 1 : v.quantity, { type: 'number', min: 1, step: 1, inputmode: 'numeric' }) + fld('deposit', 'Deposit paid (total)', v.deposit, { type: 'number', step: '0.01', min: 0, inputmode: 'decimal' }) +
      pickFld('vendor', 'Vendor', v.vendor, 'vendor') + fld('orderNumber', 'Order #', v.orderNumber) + fld('dateOrdered', 'Date ordered', v.dateOrdered == null ? today() : v.dateOrdered, { type: 'date' }) + fld('expectedDelivery', 'Expected delivery', v.expectedDelivery, { type: 'date' }) + fld('status', 'Status', v.status || 'Ordered', { options: C.PREORDER_STATUSES, blank: false }) + urlFld('url', 'Vendor website link', v.url) + '</div></fieldset>' + photosFieldset() +
      '<div class="grid" style="margin-top:12px">' + fld('notes', 'Notes', v.notes, { textarea: true, wide: true }) + '</div>';
  }
  function editPreorder(id, prefill, fromWish) {
    const p = id ? find('preorders', id) : null;
    ui.draft = photoDraft(p || prefill || {});
    formDialog(p ? 'Edit pre-order' : 'Add pre-order', 'preorder', p ? p.id : '', preorderFormHtml(p || prefill), fromWish ? 'data-from-wish="' + esc(fromWish) + '"' : '');
  }
  function savePreorder(form) {
    const f = resolvePicks(form, formValues(form)), id = form.dataset.id, existing = id ? find('preorders', id) : null;
    const rec = Object.assign({ id: C.uid(), createdAt: Date.now() }, existing || {});
    for (const k of ['name', 'type', 'manufacturer', 'productLine', 'productCode', 'upc', 'scale', 'vendor', 'orderNumber', 'dateOrdered', 'expectedDelivery', 'status', 'notes']) rec[k] = (f[k] || '').trim();
    rec.url = C.safeUrl(f.url); rec.cost = numOrBlank(f.cost); rec.deposit = numOrBlank(f.deposit); rec.quantity = Math.max(1, Math.floor(C.num(f.quantity)) || 1);
    if (!rec.status) rec.status = 'Ordered';
    rec.photos = ui.draft.photos; ui.draft.saved = true;
    upsert('preorders', rec); cleanupPhotos((existing && existing.photos) || []);
    if (form.dataset.fromWish) remove('wishlist', form.dataset.fromWish);
    dlg.close(); render(); toast('Saved');
  }

  /* ---------------- wish list ---------------- */
  function viewWishlist() {
    const list = C.live(data.wishlist).sort((a, b) => C.PRIORITIES.indexOf(a.priority || 'Medium') - C.PRIORITIES.indexOf(b.priority || 'Medium') || (a.name || '').localeCompare(b.name || ''));
    const total = list.reduce((s, w) => s + C.num(w.price), 0);
    const rows = list.map(w => {
      const own = C.findDuplicates(data.items, w);
      return '<tr><td><b>' + esc(w.name) + '</b>' + (own.length ? ' <span class="tag bad">you already own this</span>' : '') + '<div class="muted">' + esc([w.manufacturer, w.productCode, w.scale, w.railroad, w.era].filter(Boolean).join(' · ')) + '</div></td><td>' + esc(w.type) + '</td><td>' + esc(w.vendor) + (w.url ? '<div>' + linkTag(w.url, 'Vendor page ↗') + '</div>' : '') + '</td><td class="num">' + (w.price !== '' && w.price != null ? money(w.price) : '') + '</td><td>' + esc(w.priority || 'Medium') + '</td><td><div class="actions"><button class="btn small" data-action="wish-to-preorder" data-id="' + esc(w.id) + '">Pre-order</button><button class="btn small" data-action="edit-wish" data-id="' + esc(w.id) + '">Edit</button><button class="btn small danger" data-action="delete-wish" data-id="' + esc(w.id) + '" aria-label="Delete">✕</button></div></td></tr>';
    }).join('');
    return '<div class="toolbar"><span class="muted">' + list.length + ' wanted · ' + money(total) + ' total</span><span class="spacer"></span><button class="btn' + (ui.gaps ? ' primary' : '') + '" data-action="gaps-toggle">🔍 What’s missing?</button><button class="btn primary" data-action="add-wish">＋ Add to wish list</button></div>' + (ui.gaps ? gapsHtml() : '') +
      (list.length ? '<div class="tablewrap"><table><tr><th>Model</th><th>Type</th><th>Vendor</th><th class="num">Price</th><th>Priority</th><th></th></tr>' + rows + '</table></div>' : '<div class="empty">Nothing on your wish list yet.</div>');
  }
  /* what's missing for a railroad and era (v3.20) */
  function gapsHtml() {
    const g = settings.gaps || {}, rrs = uniq(C.live(data.items).map(i => i.railroad)), eras = uniq(C.live(data.items).map(i => i.era).concat(C.listValues(data, 'era')));
    const rr = g.railroad && rrs.some(x => x === g.railroad) ? g.railroad : (rrs[0] || ''), era = g.era || '';
    const sel = (name, vals, v, blank) => '<select data-gaps="' + name + '"><option value="">' + esc(blank) + '</option>' + vals.map(x => '<option' + (x === v ? ' selected' : '') + '>' + esc(x) + '</option>').join('') + '</select>';
    const rows = C.rosterGaps(data.items, data.wishlist, rr, era).map(r => {
      const own = r.owned.length, wish = r.wished.length;
      return '<tr><td><b>' + esc(r.kind) + '</b></td><td>' + (own ? '<span class="tag wtok">✓ ' + own + '</span> <span class="muted">' + esc(r.owned.slice(0, 3).map(i => i.name).join(', ')) + (own > 3 ? '…' : '') + '</span>' : '<span class="tag wtbad">none yet</span>') + '</td><td>' + (wish ? '⭐ ' + wish : '') + '</td><td class="num">' + (!own && !wish ? '<button class="btn small" data-action="gap-add" data-kind="' + esc(r.kind) + '" data-type="' + esc(r.type) + '">＋ Wish list</button>' : '') + '</td></tr>';
    }).join('');
    return '<div class="gaps"><h3 class="section" style="margin-top:0">What’s missing?</h3><p class="muted">Pick your railroad and era. The list shows the usual kinds of equipment and which ones you have, so you can see the gaps. It goes by each model’s Car class, Locomotive type and name.</p>' +
      '<div class="row">' + sel('railroad', rrs, rr, 'Any railroad') + sel('era', eras, era, 'Any era') + '</div>' +
      '<div class="tablewrap" style="margin-top:8px"><table><tr><th>Kind</th><th>You own</th><th>Wish list</th><th></th></tr>' + rows + '</table></div></div>';
  }
  function editWish(id, prefill) {
    const w = id ? find('wishlist', id) : null, v = w || prefill || {};
    formDialog(w ? 'Edit wish list item' : 'Add to wish list', 'wish', w ? w.id : '', datalist('dl_scale', SCALES) +
      '<div class="grid">' + fld('name', 'Name / model *', v.name, { required: true, wide: true }) + fld('type', 'Type', v.type, { options: C.TYPES }) + pickFld('manufacturer', 'Manufacturer', v.manufacturer, 'manufacturer') + pickFld('productLine', 'Product line', v.productLine, 'productLine') + fld('productCode', 'Product code', v.productCode) + fld('upc', 'UPC / barcode', v.upc, { inputmode: 'numeric' }) + fld('scale', 'Scale', v.scale, { list: 'dl_scale' }) + pickFld('railroad', 'Railroad / Railway', v.railroad, 'railroad') + pickFld('era', 'Era', v.era, 'era') + fld('price', 'Price', v.price, { type: 'number', step: '0.01', min: 0, inputmode: 'decimal' }) + pickFld('vendor', 'Vendor', v.vendor, 'vendor') + fld('priority', 'Priority', v.priority || 'Medium', { options: C.PRIORITIES, blank: false }) + fld('url', 'Website link', v.url, { inputmode: 'url', wide: true }) + '</div><div id="duphint"></div><div class="grid" style="margin-top:12px">' + fld('notes', 'Notes', v.notes, { textarea: true, wide: true }) + '</div>');
  }
  function saveWish(form) {
    const f = resolvePicks(form, formValues(form)), id = form.dataset.id, existing = id ? find('wishlist', id) : null;
    const rec = Object.assign({ id: C.uid(), createdAt: Date.now() }, existing || {});
    for (const k of ['name', 'type', 'manufacturer', 'productLine', 'productCode', 'upc', 'scale', 'railroad', 'era', 'vendor', 'priority', 'notes']) rec[k] = (f[k] || '').trim();
    rec.url = C.safeUrl(f.url); rec.price = numOrBlank(f.price);
    upsert('wishlist', rec); dlg.close(); render(); toast('Saved');
  }

  /* ---------------- spare parts (v3.20) ---------------- */
  function partsBanner() {
    const td = today(); if (settings.partsRemindHidden === td || ui.view === 'parts') return '';
    const low = C.lowStock(data.parts); if (!low.length) return '';
    return '<div class="remind" role="region" aria-label="Low spare parts"><div class="remind-h"><b>🧰 Running low on spare parts</b><span class="spacer"></span><button class="btn small" data-action="nav" data-view="parts">Open Parts</button><button class="btn small" data-action="parts-remind-hide">Hide until tomorrow</button></div><ul>' +
      low.slice(0, 5).map(p => '<li><b>' + esc(p.name) + '</b> <span class="tag wtbad">' + C.num(p.qty) + ' left (alert at ' + C.num(p.minQty) + ')</span></li>').join('') + '</ul>' + (low.length > 5 ? '<p class="muted">…and ' + (low.length - 5) + ' more.</p>' : '') + '</div>';
  }
  function viewParts() {
    const q = (ui.partsq || '').toLowerCase(), cat = ui.partscat || '';
    const all = C.live(data.parts || []), low = new Set(C.lowStock(all).map(p => p.id));
    const list = all.filter(p => (!cat || p.category === cat) && (!q || [p.name, p.category, p.manufacturer, p.partNumber, p.location, p.notes].join(' ').toLowerCase().includes(q)))
      .sort((a, b) => (low.has(b.id) - low.has(a.id)) || String(a.category || '').localeCompare(String(b.category || '')) || String(a.name || '').localeCompare(String(b.name || '')));
    const value = all.reduce((s, p) => s + C.num(p.price) * C.num(p.qty), 0);
    return '<div class="toolbar"><input id="partsq" placeholder="Search parts…" value="' + esc(ui.partsq || '') + '" autocomplete="off"><select data-filter="partscat"><option value="">All categories</option>' + C.PART_CATEGORIES.map(c => '<option' + (c === cat ? ' selected' : '') + '>' + esc(c) + '</option>').join('') + '</select><span class="spacer"></span><button class="btn primary" data-action="add-part">＋ Add part</button></div>' +
      '<p class="muted">' + all.length + ' part' + (all.length === 1 ? '' : 's') + (low.size ? ' · <span class="tag wtbad">' + low.size + ' low</span>' : '') + (value ? ' · ' + money(value) + ' on hand' : '') + '</p>' +
      (list.length ? '<div class="tablewrap"><table><tr><th>Part</th><th>Category</th><th class="num">On hand</th><th class="num">Alert at</th><th>Location</th><th></th></tr>' + list.map(p => '<tr' + (low.has(p.id) ? ' class="lowrow"' : '') + '><td><b>' + esc(p.name) + '</b>' + (low.has(p.id) ? ' <span class="tag wtbad">Low: reorder</span>' : '') + '<div class="muted">' + esc([p.manufacturer, p.partNumber, p.vendor, p.price !== '' && p.price != null ? money(p.price) + ' each' : ''].filter(Boolean).join(' · ')) + '</div>' + (p.url ? linkTag(p.url, 'Store page ↗') : '') + '</td><td>' + esc(p.category) + '</td>' +
        '<td class="num"><span class="qtybox"><button class="btn small" data-action="part-qty" data-id="' + esc(p.id) + '" data-d="-1" aria-label="Use one">−</button><b>' + C.num(p.qty) + '</b><button class="btn small" data-action="part-qty" data-id="' + esc(p.id) + '" data-d="1" aria-label="Add one">＋</button></span></td><td class="num">' + (C.num(p.minQty) || '') + '</td><td>' + esc(p.location) + '</td><td><div class="actions"><button class="btn small" data-action="edit-part" data-id="' + esc(p.id) + '">Edit</button><button class="btn small danger" data-action="delete-part" data-id="' + esc(p.id) + '" aria-label="Delete">✕</button></div></td></tr>').join('') + '</table></div>'
        : '<div class="empty"><p><b>' + (all.length ? 'No parts match.' : 'No spare parts yet.') + '</b></p>' + (all.length ? '' : '<p>Add couplers, wheelsets, decoders, lubricants and so on. Set “Alert when down to” and the app warns you when you are running low. Use − and ＋ as you use or buy parts.</p>') + '</div>');
  }
  function editPart(id) {
    const p = id ? find('parts', id) : null, v = p || {};
    formDialog(p ? 'Edit part' : 'Add spare part', 'part', p ? p.id : '', datalist('dl_loc', uniq(C.live(data.items).map(x => x.location).concat(C.live(data.parts || []).map(x => x.location)).concat(C.listValues(data, 'location')))) +
      '<div class="grid">' + fld('name', 'Part name *', v.name, { required: true, wide: true, placeholder: '' }) + fld('category', 'Category', v.category, { options: C.PART_CATEGORIES }) + pickFld('manufacturer', 'Manufacturer', v.manufacturer, 'manufacturer') + fld('partNumber', 'Part number', v.partNumber) +
      fld('qty', 'On hand', v.qty == null ? 0 : v.qty, { type: 'number', min: 0, step: 1, inputmode: 'numeric' }) + fld('minQty', 'Alert when down to', v.minQty, { type: 'number', min: 0, step: 1, inputmode: 'numeric' }) + fld('location', 'Where it’s kept', v.location, { list: 'dl_loc' }) +
      fld('price', 'Price each', v.price, { type: 'number', step: '0.01', min: 0, inputmode: 'decimal' }) + pickFld('vendor', 'Vendor', v.vendor, 'vendor') + fld('url', 'Store link', v.url, { inputmode: 'url', wide: true }) + fld('notes', 'Notes (fits which models, size…)', v.notes, { textarea: true, rows: 2, wide: true }) + '</div>');
  }
  function savePart(form) {
    const f = resolvePicks(form, formValues(form)), id = form.dataset.id, existing = id ? find('parts', id) : null;
    const rec = Object.assign({ id: C.uid(), createdAt: Date.now() }, existing || {});
    for (const k of ['name', 'category', 'manufacturer', 'partNumber', 'location', 'vendor', 'notes']) rec[k] = (f[k] || '').trim();
    rec.qty = Math.max(0, Math.floor(C.num(f.qty))); rec.minQty = f.minQty === '' ? '' : Math.max(0, Math.floor(C.num(f.minQty))); rec.price = numOrBlank(f.price); rec.url = C.safeUrl(f.url);
    upsert('parts', rec); dlg.close(); render(); toast('Saved');
  }

  /* ---------------- service ---------------- */
  function serviceList() {
    const td = today();
    return C.live(data.items).map(i => ({ i, d: C.serviceDue(i, td) })).filter(x => x.d).sort((a, b) => (a.d.due || '0000').localeCompare(b.d.due || '0000'));
  }
  function viewService() {
    const list = serviceList(), noPlan = C.live(data.items).length - list.length;
    const rows = list.map(({ i, d }) => '<tr><td><a href="#" data-action="open-item" data-id="' + esc(i.id) + '">' + esc(i.name) + '</a><div class="muted">' + esc([i.manufacturer, i.productCode].filter(Boolean).join(' · ')) + '</div></td><td>' + esc(i.lastServiced || (d.neverServiced ? 'never' : '')) + '</td><td>' + esc(d.due || '—') + '</td><td>' + (!d.due ? '<span class="tag warn">needs start date</span>' : d.overdue ? '<span class="tag bad">' + (-d.daysUntil) + ' days overdue</span>' : d.daysUntil <= 30 ? '<span class="tag warn">due in ' + d.daysUntil + ' days</span>' : '<span class="tag ok">OK</span>') + '</td><td><button class="btn small" data-action="service-done" data-id="' + esc(i.id) + '">🔧 Log service</button></td></tr>').join('');
    return (list.length ? '<div class="tablewrap"><table><tr><th>Model</th><th>Last serviced</th><th>Next due</th><th>Status</th><th></th></tr>' + rows + '</table></div>' : '<div class="empty"><p><b>No service schedules yet.</b></p><p>Open a model, choose Edit and set "Service every (months)".</p></div>') +
      (noPlan > 0 && list.length ? '<p class="muted">' + noPlan + ' other record' + (noPlan === 1 ? '' : 's') + ' have no service schedule.</p>' : '');
  }

  /* ---------------- trains / consists (v3.19) ---------------- */
  function trainSummary(st) {
    const parts = [st.locos + ' loco' + (st.locos === 1 ? '' : 's') + ' + ' + st.cars + ' car' + (st.cars === 1 ? '' : 's'),
      st.lengthIn + ' in (' + st.lengthFt + ' ft)' + (st.scaleFeet ? ' · about ' + st.scaleFeet.toLocaleString() + ' scale feet' : ''),
      st.weightOz + ' oz (' + st.weightLb + ' lb)'];
    return parts.join(' · ');
  }
  function trainWarnings(st) {
    const w = [];
    if (st.missingLength.length) w.push('<span class="tag warn">' + st.missingLength.length + ' without a length</span>');
    if (st.missingWeight.length) w.push('<span class="tag warn">' + st.missingWeight.length + ' without a weight</span>');
    if (st.light.length) w.push('<span class="tag wtbad">' + st.light.length + ' light</span>');
    if (st.heavy.length) w.push('<span class="tag wtbad">' + st.heavy.length + ' heavy</span>');
    if (st.gone) w.push('<span class="tag">' + st.gone + ' deleted model' + (st.gone === 1 ? '' : 's') + ' left out</span>');
    return w.join(' ');
  }
  function viewTrains() {
    const list = C.live(data.trains || []).sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
    return '<div class="toolbar"><span class="muted">Group locomotives and cars into a train to see its total length and weight.</span><span class="spacer"></span><button class="btn primary" data-action="train-new">＋ New train</button></div>' +
      (list.length ? '<div class="trainlist">' + list.map(t => { const st = C.trainStats(t, data.items, settings.weightTolPct);
        return '<div class="traincard" tabindex="0" role="button" data-action="train-edit" data-id="' + esc(t.id) + '"><div class="t">🚆 ' + esc(t.name || 'Train') + '</div><div>' + esc(trainSummary(st)) + '</div><div>' + trainWarnings(st) + '</div>' + (t.notes ? '<div class="muted">' + esc(t.notes) + '</div>' : '') + '</div>'; }).join('') + '</div>'
        : '<div class="empty"><p><b>No trains yet.</b></p><p>Tap <b>＋ New train</b>, give it a name, then add a locomotive and cars in order from front to back.</p><p class="muted">Lengths and weights come from each model’s <b>Length and weight</b> section (Edit a model).</p></div>');
  }
  function editTrain(id) {
    const t = id ? find('trains', id) : null;
    ui.trainDraft = { id: t ? t.id : '', cars: t ? (t.cars || []).slice() : [], q: '' };
    formDialog(t ? 'Edit train' : 'New train', 'train', t ? t.id : '', '<div class="grid">' + fld('name', 'Train name *', t ? t.name : '', { required: true, wide: true }) + fld('notes', 'Notes', t ? t.notes : '', { wide: true }) + '</div><div id="trainparts">' + trainPartsHtml() + '</div>');
    if (t) $('.dlg-foot', dlg).insertAdjacentHTML('afterbegin', '<button type="button" class="btn danger" data-action="train-del" data-id="' + esc(t.id) + '">Delete</button><span class="spacer"></span>');
  }
  function trainPartsHtml() {
    const d = ui.trainDraft, st = C.trainStats({ cars: d.cars }, data.items, settings.weightTolPct);
    const byId = new Map(C.live(data.items).map(i => [i.id, i]));
    const rows = d.cars.map((id, idx) => { const i = byId.get(id); if (!i) return '';
      const w = C.LOCO_TYPES.includes(i.type) ? null : C.weightCheck(i, settings.weightTolPct);
      return '<li><span class="ic">' + iconFor(i.type) + '</span><span class="nm"><b>' + esc(i.name) + '</b><br><span class="muted">' + esc([i.carLength ? i.carLength + ' in' : 'no length', i.carWeight ? i.carWeight + ' oz' : 'no weight'].join(' · ')) + '</span>' +
        (w && (w.status === 'light' || w.status === 'heavy') ? ' <span class="tag wtbad">' + Math.abs(w.diff) + ' oz ' + w.status + '</span>' : '') + '</span>' +
        '<span class="trbtns"><button type="button" class="btn small" data-action="tr-move" data-idx="' + idx + '" data-dir="-1" aria-label="Move up"' + (idx === 0 ? ' disabled' : '') + '>↑</button><button type="button" class="btn small" data-action="tr-move" data-idx="' + idx + '" data-dir="1" aria-label="Move down"' + (idx === d.cars.length - 1 ? ' disabled' : '') + '>↓</button><button type="button" class="btn small danger" data-action="tr-rm" data-idx="' + idx + '" aria-label="Remove">✕</button></span></li>'; }).join('');
    return '<h3 class="section">In this train, front to back</h3>' +
      (d.cars.length ? '<div class="hint trstats"><b>' + esc(trainSummary(st)) + '</b><br>' + trainWarnings(st) + '</div><ol class="trlist">' + rows + '</ol>' : '<p class="muted">Nothing yet. Add models below, starting with the locomotive.</p>') +
      '<h3 class="section">Add models</h3><input id="trq" placeholder="Search name, road, number, code…" value="' + esc(d.q) + '" autocomplete="off"><ul class="boxlist trpick" id="trpick">' + trainPickHtml() + '</ul>';
  }
  function trainPickHtml() {
    const d = ui.trainDraft, q = (d.q || '').toLowerCase().split(/\s+/).filter(Boolean);
    const used = new Map(); d.cars.forEach(id => used.set(id, (used.get(id) || 0) + 1));
    const list = C.live(data.items).filter(i => (C.LOCO_TYPES.includes(i.type) || C.CAR_TYPES.includes(i.type) || !i.type) && (used.get(i.id) || 0) < C.qty(i) &&
      (!q.length || (hay => q.every(t => hay.includes(t)))([i.name, i.railroad, i.roadNumber, i.manufacturer, i.productCode, i.carClass, i.locoType, i.assetId].join(' ').toLowerCase())))
      .sort((a, b) => (C.LOCO_TYPES.includes(b.type) - C.LOCO_TYPES.includes(a.type)) || String(a.name || '').localeCompare(String(b.name || '')));
    const shown = list.slice(0, 40);
    return shown.map(i => '<li><button type="button" class="rowbtn" data-action="tr-add" data-id="' + esc(i.id) + '"><span class="ic">' + iconFor(i.type) + '</span><span><b>' + esc(i.name) + '</b><br><span class="muted">' + esc([i.type, i.carLength ? i.carLength + ' in' : '', i.carWeight ? i.carWeight + ' oz' : ''].filter(Boolean).join(' · ')) + '</span></span><span class="plus">＋</span></button></li>').join('') +
      (list.length > shown.length ? '<li class="muted" style="padding:8px 12px">' + (list.length - shown.length) + ' more. Type to narrow the list.</li>' : '') + (!list.length ? '<li class="muted" style="padding:8px 12px">No matching models.</li>' : '');
  }
  function refreshTrainParts() { const box = $('#trainparts', dlg); if (!box) return; box.innerHTML = trainPartsHtml(); }
  function saveTrain(form) {
    const f = formValues(form), d = ui.trainDraft, existing = d.id ? find('trains', d.id) : null;
    const rec = Object.assign({ id: C.uid(), createdAt: Date.now() }, existing || {});
    rec.name = (f.name || '').trim() || 'Train'; rec.notes = (f.notes || '').trim(); rec.cars = d.cars.slice();
    upsert('trains', rec); dlg.close(); render(); toast('Train saved');
  }

  /* ---------------- value over time (v3.20) ---------------- */
  // A snapshot of the totals is kept for each month (synced), so the value line grows from now on.
  function updateSnapshot() {
    if (!data.snapshots) data.snapshots = [];
    const next = C.snapshotRecord(data.items, today()), i = data.snapshots.findIndex(r => r.id === next.id), prev = i >= 0 ? data.snapshots[i] : null;
    if (!C.snapshotChanged(prev, next)) return false;
    next.updatedAt = Date.now(); if (i >= 0) data.snapshots[i] = next; else data.snapshots.push(next);
    return true;
  }
  function fmtMonth(m) { const [y, mo] = m.split('-'); return ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][+mo - 1] + ' ' + y; }
  function niceStep(v) { if (v <= 0) return 1; const p = Math.pow(10, Math.floor(Math.log10(v))), n = v / p; return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p; }
  function valueChartHtml() {
    const vs = C.valueSeries(data.items, data.snapshots, today()), pts = vs.points, tot = C.collectionTotals(data.items);
    const head = '<h2>Value over time</h2><div class="stats"><div class="stat"><b>' + money(tot.paid) + '</b><span>Total paid</span></div><div class="stat"><b>' + money(tot.value) + '</b><span>Current value</span></div><div class="stat"><b>' + money(tot.replacement) + '</b><span>Replacement value</span></div></div>';
    if (!pts.length) return head + '<div class="empty"><p>Add purchase dates and prices to your models to see this chart.</p></div>';
    const W = 720, H = 300, L = 64, R = 92, T = 16, B = 34, pw = W - L - R, ph = H - T - B;
    const raw = Math.max(1, ...pts.map(p => Math.max(p.paid, p.value || 0))), stepV = niceStep(raw / 4), maxV = Math.ceil(raw / stepV) * stepV, n = pts.length;
    const x = i => L + (n === 1 ? pw / 2 : i * pw / (n - 1)), y = v => T + ph - v / maxV * ph;
    const ticks = []; for (let v = 0; v <= maxV + 1e-9; v += stepV) ticks.push(v);
    const grid = ticks.map(v => '<line class="vgrid" x1="' + L + '" x2="' + (W - R) + '" y1="' + y(v) + '" y2="' + y(v) + '"/><text class="vtick" x="' + (L - 8) + '" y="' + (y(v) + 4) + '" text-anchor="end">' + esc(money(v).replace(/\.00$/, '')) + '</text>').join('');
    const step = Math.max(1, Math.ceil(n / 8));
    const xt = pts.map((p, i) => (i % step === 0 || i === n - 1) ? '<text class="vtick" x="' + x(i) + '" y="' + (H - 10) + '" text-anchor="middle">' + esc(fmtMonth(p.month)) + '</text>' : '').join('');
    const paidPath = pts.map((p, i) => (i ? 'L' : 'M') + x(i).toFixed(1) + ',' + y(p.paid).toFixed(1)).join('');
    const vp = pts.map((p, i) => [i, p.value]).filter(a => a[1] != null);
    const valPath = vp.map((a, k) => (k ? 'L' : 'M') + x(a[0]).toFixed(1) + ',' + y(a[1]).toFixed(1)).join('');
    const lastPaid = pts[n - 1].paid, lastVal = vp.length ? vp[vp.length - 1] : null;
    let ly1 = y(lastPaid), ly2 = lastVal ? y(lastVal[1]) : 0; if (lastVal && Math.abs(ly1 - ly2) < 16) { if (ly1 <= ly2) ly1 -= 8, ly2 += 8; else ly1 += 8, ly2 -= 8; }
    const svg = '<svg class="vchart" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Total paid and value over time">' + grid + xt +
      '<line class="vaxis" x1="' + L + '" x2="' + (W - R) + '" y1="' + y(0) + '" y2="' + y(0) + '"/>' +
      '<path class="vline s1" d="' + paidPath + '"/>' + (valPath ? '<path class="vline s2" d="' + valPath + '"/>' : '') +
      (n === 1 ? '<circle class="vdot s1" cx="' + x(0) + '" cy="' + y(lastPaid) + '" r="4"/>' : '') +
      vp.map(a => '<circle class="vdot s2" cx="' + x(a[0]) + '" cy="' + y(a[1]) + '" r="4"/>').join('') +
      '<text class="vlabel" x="' + (x(n - 1) + 8) + '" y="' + (ly1 + 4) + '">Paid</text>' + (lastVal ? '<text class="vlabel" x="' + (x(lastVal[0]) + 8) + '" y="' + (ly2 + 4) + '">Value</text>' : '') +
      '<line class="vcross" x1="0" x2="0" y1="' + T + '" y2="' + y(0) + '" style="display:none"/>' +
      pts.map((p, i) => '<rect class="vhit" x="' + (x(i) - pw / Math.max(1, n - 1) / 2) + '" y="' + T + '" width="' + (n === 1 ? pw : pw / (n - 1)) + '" height="' + ph + '" data-i="' + i + '"/>').join('') + '</svg>';
    ui.valuePts = pts;
    return head + '<div class="vlegend"><span><i class="sw s1"></i>Total paid (from purchase dates)</span><span><i class="sw s2"></i>Collection value (recorded monthly)</span></div>' +
      '<div class="vwrap">' + svg + '<div class="vtip" hidden></div></div>' +
      '<p class="muted">The paid line adds up each model’s price on its purchase date' + (vs.undated ? '. ' + vs.undated + ' model' + (vs.undated === 1 ? '' : 's') + ' without a purchase date (' + money(vs.undatedPaid) + ') are left out of the line' : '') + '. The value line starts this month: the app records your collection’s value once a month from now on, so it fills in over time.</p>' +
      '<details><summary>Show as a table</summary><div class="tablewrap"><table><tr><th>Month</th><th class="num">Total paid</th><th class="num">Value</th></tr>' + pts.slice().reverse().map(p => '<tr><td>' + esc(fmtMonth(p.month)) + '</td><td class="num">' + money(p.paid) + '</td><td class="num">' + (p.value == null ? '<span class="muted">not recorded</span>' : money(p.value)) + '</td></tr>').join('') + '</table></div></details>';
  }
  function wireValueChart() {
    const svg = $('.vchart'), tip = $('.vtip'), cross = svg && $('.vcross', svg); if (!svg) return;
    const show = r => { const p = ui.valuePts[+r.dataset.i]; if (!p) return; const cx = +r.getAttribute('x') + +r.getAttribute('width') / 2;
      cross.setAttribute('x1', cx); cross.setAttribute('x2', cx); cross.style.display = '';
      tip.innerHTML = '<b>' + esc(fmtMonth(p.month)) + '</b><br><i class="sw s1"></i>Paid ' + esc(money(p.paid)) + '<br><i class="sw s2"></i>Value ' + (p.value == null ? 'not recorded' : esc(money(p.value)));
      tip.hidden = false; const box = svg.getBoundingClientRect(), k = box.width / 720; tip.style.left = Math.min(box.width - 170, Math.max(0, cx * k + 10)) + 'px'; tip.style.top = '8px'; };
    svg.addEventListener('pointermove', e => { const r = e.target.closest && e.target.closest('.vhit'); if (r) show(r); });
    svg.addEventListener('pointerleave', () => { tip.hidden = true; cross.style.display = 'none'; });
  }

  /* ---------------- reports ---------------- */
  function viewReports() {
    const tabs = [['insurance', 'Insurance valuation'], ['summary', 'Collection summary'], ['orders', 'Pre-orders'], ['dups', 'Possible duplicates'], ['dcc', 'DCC addresses'], ['tests', 'Track tests'], ['value', 'Value over time'], ['custom', 'Custom report']];
    let body = '';
    if (ui.report === 'custom') {
      body = viewCustomReport();
    } else if (ui.report === 'dcc') {
      const r = C.dccReport(data.items);
      body = '<h2>DCC addresses</h2><p class="muted">Every locomotive and its decoder address. Two locos on the same address will move together, so each should have its own (unless you run them as a consist on purpose).</p>' +
        (r.clashes.length ? '<p><span class="tag wtbad">⚠️ ' + r.clashes.length + ' address' + (r.clashes.length === 1 ? ' is' : 'es are') + ' used more than once: ' + esc(r.clashes.join(', ')) + '</span></p>' : (r.rows.length ? '<p><span class="tag wtok">✓ No shared addresses</span></p>' : '')) +
        (r.rows.length ? '<div class="tablewrap"><table><tr><th>Address</th><th>Locomotive</th><th>Road number</th><th>Decoder</th><th>DCC / sound</th></tr>' + r.rows.map(x => '<tr class="rowlink" tabindex="0" data-action="open-item" data-id="' + esc(x.item.id) + '"><td>' + (x.address ? '<b>' + esc(x.item.dccAddress) + '</b>' + (x.clash ? ' <span class="tag wtbad">shared</span>' : '') : '<span class="muted">not set</span>') + '</td><td><a href="#">' + esc(x.item.name) + '</a><div class="muted">' + esc([x.item.railroad, x.item.assetId].filter(Boolean).join(' · ')) + '</div></td><td>' + esc(x.item.roadNumber) + '</td><td>' + esc([x.item.decoder, x.item.decoderType].filter(Boolean).join(' ')) + '</td><td>' + esc(x.item.dccSound) + '</td></tr>').join('') + '</table></div>' +
          (r.noAddress ? '<p class="muted">' + r.noAddress + ' locomotive' + (r.noAddress === 1 ? ' has' : 's have') + ' no address yet. Tip: many people use the road number (or its last 2–4 digits).</p>' : '') : '<div class="empty">No locomotives yet.</div>');
    } else if (ui.report === 'tests') {
      const L = C.testLog(data.items);
      const probs = t => t.result === 'problem' ? (t.problems || []).map(k => '<span class="tag wtbad">' + esc(C.testProblemLabel(k)) + '</span>').join(' ') || '<span class="tag wtbad">Problem</span>' : '<span class="tag wtok">✓ Ran well</span>';
      body = '<h2>Track tests</h2><p class="muted">Log a test run from a model’s details (🛤 Log test run). Models whose most recent run had a problem are listed first.</p>' +
        '<h3 class="section">Needs attention</h3>' + (L.problems.length ? '<div class="tablewrap"><table><tr><th>Model</th><th>Last run</th><th>Problem</th><th>Notes</th></tr>' + L.problems.map(x => '<tr class="rowlink" tabindex="0" data-action="open-item" data-id="' + esc(x.item.id) + '"><td><a href="#">' + esc(x.item.name) + '</a></td><td>' + esc(x.test.date) + '</td><td>' + probs(x.test) + '</td><td>' + esc([x.test.where, x.test.note].filter(Boolean).join(' · ')) + '</td></tr>').join('') + '</table></div>' : '<p class="muted">Nothing. Every model’s latest run went well.</p>') +
        '<h3 class="section">All test runs</h3>' + (L.all.length ? '<div class="tablewrap"><table><tr><th>Date</th><th>Model</th><th>Result</th><th>Where / notes</th></tr>' + L.all.slice(0, 200).map(x => '<tr class="rowlink" tabindex="0" data-action="open-item" data-id="' + esc(x.item.id) + '"><td>' + esc(x.test.date) + '</td><td><a href="#">' + esc(x.item.name) + '</a></td><td>' + probs(x.test) + '</td><td>' + esc([x.test.where, x.test.note].filter(Boolean).join(' · ')) + '</td></tr>').join('') + '</table></div>' : '<p class="muted">No test runs logged yet.</p>');
    } else if (ui.report === 'value') {
      if (updateSnapshot()) { persistLocal(); scheduleSync(); }
      body = valueChartHtml();
    } else if (ui.report === 'dups') {
      const g = C.duplicateGroups(data.items);
      body = '<h2>Possible duplicates</h2><p class="muted">Models with the same maker and product code, or the same UPC. Owning two of the same car is fine. If it is one model entered twice, open the extra one and Delete it, or keep one and set its Quantity to 2.</p>' +
        (g.length ? g.map(x => '<h3 class="section">' + esc(x.items[0].name || '') + ' <span class="muted" style="font-size:.85rem">· ' + esc(x.reason) + '</span></h3><div class="tablewrap"><table><tr><th>Asset ID</th><th>Name</th><th>Road number</th><th class="num">Qty</th><th>Location</th><th>Added</th></tr>' +
          x.items.map(i => '<tr class="rowlink" tabindex="0" data-action="open-item" data-id="' + esc(i.id) + '"><td>' + esc(i.assetId) + '</td><td><a href="#">' + esc(i.name) + '</a><div class="muted">' + esc([i.manufacturer, i.productCode, i.upc].filter(Boolean).join(' · ')) + '</div></td><td>' + esc(i.roadNumber) + '</td><td class="num">' + C.qty(i) + '</td><td>' + esc(i.location) + '</td><td>' + (i.createdAt ? esc(C.todayStr(i.createdAt)) : '') + '</td></tr>').join('') + '</table></div>').join('')
          : '<div class="empty"><p><b>No duplicates found.</b> 👍</p></div>');
    } else if (ui.report === 'insurance') {
      const r = C.insuranceReport(data.items, settings.highValue);
      const showPh = ui.insPhotos !== false, thumb = i => { const ph = (i.photos || [])[0]; return showPh ? '<td class="insph">' + (ph ? photoImg(ph) : '') + '</td>' : ''; };
      body = '<h2>Insurance valuation <span class="muted" style="font-size:.9rem">as of ' + esc(today()) + '</span></h2>' + (settings.email ? '<p class="muted" style="margin-top:-6px">Collection of ' + esc(settings.email) + '</p>' : '') +
        '<p class="noprint"><label class="inline"><input type="checkbox" data-insphotos' + (showPh ? ' checked' : '') + '> Show photos</label> <span class="muted">· Tip: tap 🖨 Print / save PDF, then choose Save as PDF to send it to your insurer.</span></p><div class="stats"><div class="stat"><b>' + r.records + '</b><span>Records (' + r.units + ' units)</span></div><div class="stat"><b>' + money(r.paid) + '</b><span>Total paid</span></div><div class="stat"><b>' + money(r.value) + '</b><span>Current value</span></div><div class="stat"><b>' + money(r.replacement) + '</b><span>Replacement value</span></div></div>' +
        '<h3 class="section">High-value items (replacement ≥ ' + money(settings.highValue) + ' each)</h3>' + (r.high.length ? '<div class="tablewrap"><table class="instable"><tr>' + (showPh ? '<th>Photo</th>' : '') + '<th>Asset ID</th><th>Model</th><th class="num">Qty</th><th class="num">Replacement each</th><th class="num">Total</th></tr>' + r.high.map(x => '<tr>' + thumb(x.item) + '<td>' + esc(x.item.assetId) + '</td><td>' + esc(x.item.name) + '<div class="muted">' + esc([x.item.manufacturer, x.item.productCode].filter(Boolean).join(' · ')) + '</div></td><td class="num">' + x.qty + '</td><td class="num">' + money(x.unitReplacement) + '</td><td class="num">' + money(x.replacement) + '</td></tr>').join('') + '</table></div>' : '<p class="muted">None above the threshold. You can change it in Settings.</p>') +
        '<h3 class="section">Full list</h3><div class="tablewrap"><table class="instable"><tr>' + (showPh ? '<th>Photo</th>' : '') + '<th>Asset ID</th><th>Model</th><th>Location</th><th class="num">Qty</th><th class="num">Paid</th><th class="num">Value</th><th class="num">Replacement</th></tr>' + r.rows.slice().sort((a, b) => (a.item.name || '').localeCompare(b.item.name || '')).map(x => '<tr>' + thumb(x.item) + '<td>' + esc(x.item.assetId) + '</td><td>' + esc(x.item.name) + '<div class="muted">' + esc([x.item.manufacturer, x.item.productCode, x.item.roadNumber ? '#' + x.item.roadNumber : ''].filter(Boolean).join(' · ')) + '</div></td><td>' + esc(x.item.location) + '</td><td class="num">' + x.qty + '</td><td class="num">' + money(x.paid) + '</td><td class="num">' + money(x.value) + '</td><td class="num">' + money(x.replacement) + '</td></tr>').join('') + '</table></div>';
    } else if (ui.report === 'summary') {
      const block = (title, key) => '<h3 class="section">By ' + title + '</h3><div class="tablewrap"><table><tr><th>' + esc(title) + '</th><th class="num">Records</th><th class="num">Units</th><th class="num">Paid</th><th class="num">Value</th></tr>' + C.summaryBy(data.items, key).map(r => '<tr><td>' + esc(r.key) + '</td><td class="num">' + r.records + '</td><td class="num">' + r.units + '</td><td class="num">' + money(r.paid) + '</td><td class="num">' + money(r.value) + '</td></tr>').join('') + '</table></div>';
      body = '<h2>Collection summary</h2>' + block('type', 'type') + block('scale', 'scale') + block('manufacturer', 'manufacturer') + block('location', 'location');
    } else {
      const s = C.preorderSummary(data.preorders, today()), open = C.live(data.preorders).filter(p => C.OUTSTANDING.includes(p.status || 'Ordered')).sort((a, b) => (a.expectedDelivery || '9999').localeCompare(b.expectedDelivery || '9999'));
      body = '<h2>Outstanding pre-orders</h2><div class="stats"><div class="stat"><b>' + s.count + '</b><span>Open orders</span></div><div class="stat"><b>' + money(s.total) + '</b><span>Total</span></div><div class="stat"><b>' + money(s.deposits) + '</b><span>Deposits paid</span></div><div class="stat"><b>' + money(s.balance) + '</b><span>Balance to pay</span></div></div>' +
        (open.length ? '<div class="tablewrap"><table><tr><th>Model</th><th>Vendor</th><th>Ordered</th><th>Expected</th><th class="num">Total</th></tr>' + open.map(p => '<tr><td>' + esc(p.name) + '</td><td>' + esc(p.vendor) + '</td><td>' + esc(p.dateOrdered) + '</td><td>' + esc(p.expectedDelivery) + '</td><td class="num">' + money(C.num(p.cost) * C.qty(p)) + '</td></tr>').join('') + '</table></div>' : '<p class="muted">No open pre-orders.</p>');
    }
    return '<div class="toolbar">' + tabs.map(t => '<button class="btn small' + (ui.report === t[0] ? ' primary' : '') + '" data-action="set-report" data-report="' + t[0] + '">' + t[1] + '</button>').join('') + '<span class="spacer"></span><button class="btn small" data-action="print">🖨 Print / save PDF</button></div>' + body;
  }

  /* ---------------- collection table view (v3.10) ---------------- */
  // Card or table is remembered on this device, along with the table's columns and sort.
  const TV_DEFAULT = ['name', 'assetId', 'type', 'manufacturer', 'productCode', 'railroad', 'roadNumber', 'era', 'quantity', 'purchasePrice', 'location'];
  function tableView() { return settings.collectionView === 'table'; }
  function tvSettings() {
    const c = settings.collectionTable || {}, known = new Set(C.CUSTOM_COLUMNS.map(x => x[0]));
    const cols = Array.isArray(c.cols) ? c.cols.filter(k => known.has(k)) : TV_DEFAULT.slice();
    return { cols, sort: known.has(c.sort) ? c.sort : 'name', dir: c.dir === 'desc' ? 'desc' : 'asc' };
  }
  function saveTv(patch) { settings.collectionTable = Object.assign(tvSettings(), patch); saveSettings(); }
  function renderTable(box, list) {
    const tv = tvSettings(), cols = C.CUSTOM_COLUMNS.map(x => x[0]).filter(k => tv.cols.includes(k));
    if (!cols.length) { box.innerHTML = '<div class="empty">No columns chosen. <button class="btn small" data-action="tv-cols">☰ Choose columns</button></div>'; return; }
    const r = C.customReport(list, cols, { sort: tv.sort, dir: tv.dir, today: today() });
    box.innerHTML = '<div class="tablewrap"><table class="crtable ctable">' + reportTableHtml(r, 'tv-sort', true) + '</table></div>';
  }
  function showTvCols() {
    const tv = tvSettings();
    const boxes = C.CUSTOM_COLUMNS.map(([k, label]) => '<li><label class="inline"><input type="checkbox" data-tvcol="' + k + '"' + (tv.cols.includes(k) ? ' checked' : '') + '> ' + esc(label) + '</label></li>').join('');
    openDialog('Table columns', '<div class="dlg-body"><div class="row" style="margin-bottom:8px"><button class="btn small" data-action="tv-all">Select all</button><button class="btn small" data-action="tv-none">Clear</button><button class="btn small" data-action="tv-default">Reset to default</button></div><ul class="crcols">' + boxes + '</ul></div>',
      '<span class="spacer"></span><button class="btn primary" data-action="close-dlg">Done</button>');
  }
  // Shared by the custom report and the collection table: header (click to sort), rows, total row.
  function reportTableHtml(r, sortAction, clickable) {
    const NW = ['assetId', 'productCode', 'upc', 'purchaseDate', 'lastServiced', 'nextService'];
    const cell = (c, v) => c.kind === 'money' ? (v === '' ? '' : money(v)) : esc(v);
    const cls = c => c.kind !== 'text' ? ' class="num"' : NW.includes(c.key) ? ' class="nw"' : '';
    const head = r.cols.map(c => '<th class="' + (c.kind !== 'text' ? 'num ' : '') + 'sortable" data-action="' + sortAction + '" data-key="' + c.key + '">' + esc(c.label) + (r.sort === c.key ? (r.dir === 'desc' ? ' ▼' : ' ▲') : '') + '</th>').join('');
    const body = r.rows.map(x => '<tr' + (clickable ? ' class="rowlink" tabindex="0" data-action="open-item" data-id="' + esc(x.item.id) + '"' : '') + '>' + r.cols.map((c, k) => '<td' + cls(c) + '>' + cell(c, x.cells[k]) + '</td>').join('') + '</tr>').join('');
    const foot = Object.keys(r.totals).length ? '<tr class="totals">' + r.cols.map((c, k) => '<td' + (c.kind !== 'text' ? ' class="num"' : '') + '>' + (c.key in r.totals ? (c.kind === 'money' ? money(r.totals[c.key]) : String(r.totals[c.key])) : (k === 0 ? 'Total' : '')) + '</td>').join('') + '</tr>' : '';
    return '<tr>' + head + '</tr>' + body + foot;
  }

  /* ---------------- custom report (v3.9) ---------------- */
  // The chosen columns and sort are remembered on this device; the filters reset each visit.
  function crSettings() {
    const c = settings.customReport || {};
    const known = new Set(C.CUSTOM_COLUMNS.map(x => x[0]));
    const cols = Array.isArray(c.cols) ? c.cols.filter(k => known.has(k)) : C.CUSTOM_DEFAULT.slice();
    return { cols, sort: known.has(c.sort) ? c.sort : 'name', dir: c.dir === 'desc' ? 'desc' : 'asc' };
  }
  function saveCr(patch) { settings.customReport = Object.assign(crSettings(), patch); saveSettings(); }
  function crFilters() { return ui.cr || (ui.cr = { q: '', type: '', scale: '', location: '' }); }
  function crData() {
    const cr = crSettings(), f = crFilters();
    // columns keep the order of the list, so the report reads like the model form
    const cols = C.CUSTOM_COLUMNS.map(x => x[0]).filter(k => cr.cols.includes(k));
    return C.customReport(data.items, cols, { q: f.q, type: f.type, scale: f.scale, location: f.location, sort: cr.sort, dir: cr.dir, today: today() });
  }
  function viewCustomReport() {
    const cr = crSettings(), f = crFilters(), all = C.live(data.items);
    const sel = (k, label, vals) => '<select data-cr="' + k + '" aria-label="' + label + '"><option value="">All ' + label.toLowerCase() + '</option>' + vals.map(v => '<option' + (v === f[k] ? ' selected' : '') + '>' + esc(v) + '</option>').join('') + '</select>';
    const boxes = C.CUSTOM_COLUMNS.map(([k, label]) => '<li><label class="inline"><input type="checkbox" data-crcol="' + k + '"' + (cr.cols.includes(k) ? ' checked' : '') + '> ' + esc(label) + '</label></li>').join('');
    return '<div class="noprint crpanel"><details open id="crcols"><summary><b>Columns</b> <span class="muted" id="crcount"></span></summary>' +
      '<div class="row" style="margin:8px 0"><button class="btn small" data-action="cr-all">Select all</button><button class="btn small" data-action="cr-none">Clear</button><button class="btn small" data-action="cr-default">Reset to default</button></div>' +
      '<ul class="crcols">' + boxes + '</ul></details>' +
      '<div class="crfilters"><input type="search" id="crq" placeholder="Filter: name, code, road…" value="' + esc(f.q) + '" aria-label="Filter models" autocomplete="off">' +
      sel('type', 'Types', uniq(all.map(i => i.type))) + sel('scale', 'Scales', uniq(all.map(i => i.scale))) + sel('location', 'Locations', uniq(all.map(i => i.location))) +
      '<span class="spacer"></span><button class="btn small" data-action="cr-csv">⬇︎ Export CSV</button></div>' +
      '<p class="muted">Tap a column heading to sort by it; tap again to reverse. With many columns, choose Landscape in the print window.</p></div>' +
      '<div id="crbody"></div>';
  }
  function renderCustom() {
    const box = $('#crbody'); if (!box) return;
    const r = crData(), cnt = $('#crcount');
    if (cnt) cnt.textContent = '(' + r.cols.length + ' of ' + C.CUSTOM_COLUMNS.length + ' chosen)';
    if (!r.cols.length) { box.innerHTML = '<div class="empty">Tick at least one column above.</div>'; return; }
    const units = r.rows.reduce((n, x) => n + C.qty(x.item), 0);
    box.innerHTML = '<h2>Custom report <span class="muted" style="font-size:.9rem">' + r.rows.length + ' model' + (r.rows.length === 1 ? '' : 's') + (units !== r.rows.length ? ', ' + units + ' units' : '') + ' · ' + esc(today()) + '</span></h2>' +
      (r.rows.length ? '<div class="tablewrap"><table class="crtable">' + reportTableHtml(r, 'cr-sort', false) + '</table></div>' : '<div class="empty">No models match these filters.</div>');
  }

  /* ---------------- settings ---------------- */
  // v3.28: each section is a card that folds. What is open is remembered on this device; until a card is touched, SET_CLOSED ones start folded.
  const SET_CLOSED = ['weight', 'install'];
  function setCard(id, icon, title, about, body) {
    const saved = (settings.setOpen || {})[id], open = saved === undefined ? !SET_CLOSED.includes(id) : saved;
    return '<details class="setcard" id="' + id + '" data-setcard="' + id + '"' + (open ? ' open' : '') + '><summary><span class="seticon" aria-hidden="true">' + icon + '</span><span class="sethead"><h2>' + title + '</h2><span class="muted">' + about + '</span></span></summary><div class="setbody">' + body + '</div></details>';
  }
  function viewSettings() {
    const configured = !!CFG.googleClientId;
    const csvBtns = (action, verb, tail) => [['items', 'models'], ['preorders', 'pre-orders'], ['wishlist', 'wish list']].map(([k, n]) => '<button class="btn" data-action="' + action + '" data-kind="' + k + '">' + verb + ' ' + n + tail + '</button>').join('');
    return (conflicts.length ? '<div class="hint" style="margin-bottom:14px">⚠️ ' + conflicts.length + ' record' + (conflicts.length === 1 ? ' was' : 's were') + ' edited on two devices at once. <button class="btn small" data-action="show-conflicts">Review</button></div>' : '') +
      '<input id="photopack" type="file" accept="image/*,.json,application/json" multiple hidden><input id="csvfile" type="file" accept=".csv,text/csv" hidden><input id="jsonfile" type="file" accept=".json,application/json" hidden>' +
      '<div class="setcards">' +
      setCard('drive', '☁️', 'Google Drive', 'Sign in, sync, and share a collection', '<div class="row">' +
        (configured ? '<button class="btn primary" data-action="sync-now">' + (settings.signedIn ? 'Sync now' : 'Sign in with Google') + '</button>' + (settings.signedIn ? '<button class="btn" data-action="sign-out">Sign out on this device</button>' : '') : '<div class="hint">Google sync is not set up yet. Add your Client ID to <code>config.js</code> (README, step 1). Everything still works on this device in the meantime.</div>') + '</div>' +
        '<p class="muted">Data is stored as <code>collection.json</code> plus photos in the Drive folder “' + esc(CFG.driveFolderName || 'Rail Ledger Collection') + '”. ' + (settings.folderId ? 'Folder ID: <code>' + esc(settings.folderId) + '</code>' : '') + '</p>' +
        '<form data-form="folder" class="setsub"><label for="folderlink">Using a shared collection? Paste the Drive folder link or ID</label><div class="setline"><input id="folderlink" name="folder" placeholder="https://drive.google.com/drive/folders/…" value=""><button class="btn" type="submit">Use this folder</button></div></form>') +
      setCard('prefs', '🎛️', 'Preferences', 'Currency, high-value threshold and pre-order reminders', '<form data-form="prefs" class="grid setform">' + fld('currency', 'Currency symbol', settings.currency) + fld('highValue', 'High-value threshold (each)', settings.highValue, { type: 'number', min: 0, step: '1' }) + fld('poRemindDays', 'Pre-order reminder (days before delivery)', remindDays(), { type: 'number', min: 0, max: 365, step: '1' }) + '<div><button class="btn" type="submit">Save</button></div></form>') +
      setCard('lists', '📋', 'Drop-down lists', 'The choices offered in the model, pre-order and wish list forms', '<div class="row">' +
        C.PICK_LISTS.map(([k, label]) => '<button class="btn" data-action="pick-manage" data-list="' + k + '">' + esc(label) + ' (' + C.listValues(data, k).length + ')</button>').join('') + '</div><p class="muted">Tap a list to add or delete values. Changes sync to your other devices.</p>') +
      setCard('transfer', '🔄', 'Import, export and backup', 'Spreadsheets, photo packs and safety copies',
        '<section class="setsub"><h3>📥 Bring in</h3><div class="row">' + csvBtns('import-csv', 'Import', ' (CSV)') + '<button class="btn" data-action="import-photos">Add photos to many models or pre-orders</button></div>' +
        '<p class="muted">CSV import recognises common headers (Name, Maker, Cat No, Scale, Qty, Price Paid…). Import adds records; it never overwrites existing ones.</p></section>' +
        '<section class="setsub"><h3>📤 Send out</h3><div class="row">' + csvBtns('export-csv', 'Export', '') + '</div><p class="muted">Each list saves as a CSV file you can open in Numbers or Excel.</p></section>' +
        '<section class="setsub"><h3>💾 Backup and restore</h3>' + backupHtml() + '<div class="row"><button class="btn" data-action="export-json">Full backup (JSON)</button><button class="btn" data-action="import-json">Restore backup</button></div></section>') +
      setCard('weight', '⚖️', 'Car weight table (NMRA)', 'Recommended car weights by scale, and your allowed range', '<p class="muted">Recommended weight = starting weight + weight per inch of car body length. Source: ' + linkTag(C.NMRA_WEIGHT.url, C.NMRA_WEIGHT.source) + '.</p><form data-form="weighttol" class="grid"><div><label for="f_weightTolPct">Allowed range ± (percent)</label><input id="f_weightTolPct" name="weightTolPct" type="number" min="0" max="50" step="0.1" inputmode="decimal" value="' + esc(C.weightTol(settings.weightTolPct)) + '"></div><div class="row" style="align-items:flex-end"><button class="btn" type="submit">Save</button><button class="btn" type="button" data-action="weighttol-reset">Reset to default (' + C.WEIGHT_TOL_DEFAULT + '%)</button></div></form><p class="muted">A car whose actual weight is within this percent of the recommended weight shows in green. The NMRA gives no tolerance, so this is your own choice. It is saved on this device.</p><div class="tablewrap"><table><tr><th>Scale</th><th class="num">Starting weight</th><th class="num">Plus per inch</th><th class="num">Example: 6 in car</th></tr>' + C.NMRA_WEIGHT.scales.map(r => '<tr><td>' + esc(r.scale) + '</td><td class="num">' + r.initial + ' oz</td><td class="num">' + r.perInch + ' oz</td><td class="num">' + C.recommendedWeight(r.scale, 6) + ' oz</td></tr>').join('') + '</table></div>') +
      setCard('install', '📲', 'Install on your devices', 'App address, QR code and steps for Mac, iPad and iPhone', (isInstalled() ? '<p><span class="tag wtok">✓ You are using the installed app on this device</span></p>' : '') + installPanel() +
        (settings.installHidden ? '<p><button class="btn small" data-action="install-unhide">Show the install reminder again</button></p>' : '')) +
      setCard('about', 'ℹ️', 'About', 'Version and updates', '<p>Rail Ledger version <b>' + esc(APP_VERSION) + '</b> <button class="btn small" data-action="check-update">Check for updates</button></p><p class="muted">The app checks for a new version every minute while it is open, and when you tap Sync.</p>') +
      '</div>';
  }

  /* ---------------- QR labels, scanner, shop check (v3.5) ---------------- */
  const appBase = () => location.origin + location.pathname;
  function qrSvg(text) {
    const q = window.qrcode(0, 'M'); q.addData(text); q.make();
    const n = q.getModuleCount(), m = 2; let d = '';
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) d += 'M' + (c + m) + ' ' + (r + m) + 'h1v1h-1z';
    return '<svg class="qr" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + (n + 2 * m) + ' ' + (n + 2 * m) + '" shape-rendering="crispEdges" aria-hidden="true"><rect width="100%" height="100%" fill="#fff"/><path fill="#000" d="' + d + '"/></svg>';
  }
  function labelEntries() {
    const L = ui.labels;
    if (L.kind === 'location') return labelLocations().filter(x => L.sel.location.has(x.location.toLowerCase()))
      .map(x => ({ link: C.labelLink(appBase(), 'location', x.location), title: x.location, sub: 'Storage · scan to see what is inside', sub2: '' }));
    return C.live(data.items).filter(i => L.sel.item.has(i.id)).sort(byName)
      .map(i => ({ link: C.labelLink(appBase(), 'item', i.id), title: i.name || 'Untitled model', sub: [i.manufacturer, i.productCode].filter(Boolean).join(' · '), sub2: [i.scale, i.railroad, i.location ? '📍 ' + i.location : ''].filter(Boolean).join(' · ') }));
  }
  const byName = (a, b) => (a.name || '').localeCompare(b.name || '', undefined, { numeric: true });
  function labelLocations() {
    const list = C.locationCounts(data.items), seen = new Set(list.map(x => x.location.toLowerCase()));
    C.listValues(data, 'location').forEach(l => { if (!seen.has(l.toLowerCase())) { seen.add(l.toLowerCase()); list.push({ location: l, records: 0, units: 0, extra: true }); } });
    return list;
  }
  function labelHtml(e, slot, outline) {
    const long = e.title.length > 26;
    return '<div class="lbl' + (outline ? ' outline' : '') + '" style="left:' + slot.x + 'in;top:' + slot.y + 'in">' + qrSvg(e.link) +
      '<div class="lt"><b class="' + (long ? 'long' : '') + '">' + esc(e.title) + '</b>' + (e.sub ? '<span>' + esc(e.sub) + '</span>' : '') + (e.sub2 ? '<span>' + esc(e.sub2) + '</span>' : '') + '<small>Rail Ledger</small></div></div>';
  }
  function printLabels() {
    const entries = labelEntries(); if (!entries.length) return toast('Tick at least one label first.');
    const slots = C.labelSlots(entries.length, ui.labels.start), S = C.LABEL_SHEET;
    const nx = C.num(settings.labelNudgeX), ny = C.num(settings.labelNudgeY), pages = [];
    slots.forEach((s, k) => { (pages[s.page] = pages[s.page] || []).push(labelHtml(entries[k], { x: s.x + nx, y: s.y + ny }, ui.labels.outline)); });
    let sheet = $('#printsheet'); if (!sheet) { sheet = document.createElement('div'); sheet.id = 'printsheet'; document.body.appendChild(sheet); }
    sheet.innerHTML = pages.map(p => '<div class="lblpage" style="width:' + S.pageW + 'in;height:' + S.pageH + 'in">' + p.join('') + '</div>').join('');
    let st = $('#labelpagestyle'); if (!st) { st = document.createElement('style'); st.id = 'labelpagestyle'; document.head.appendChild(st); }
    st.textContent = '@page { size: 8.5in 11in; margin: 0; }';
    document.body.classList.add('printlabels');
    const done = () => { document.body.classList.remove('printlabels'); st.textContent = ''; sheet.innerHTML = ''; window.removeEventListener('afterprint', done); };
    window.addEventListener('afterprint', done);
    setTimeout(() => window.print(), 50);
  }
  function viewLabels() {
    const L = ui.labels, isLoc = L.kind === 'location';
    return '<p class="muted">For 1" × 2⅝" address labels, 30 per sheet: Avery 5160 (laser) or 8160 / 18660 (inkjet). Print from your Mac at 100% scale. Scan a label with the 📷 Scan button to open that box or model.</p>' +
      '<div class="seg" role="group" aria-label="Label kind"><button class="btn' + (isLoc ? ' on' : '') + '" data-action="lbl-kind" data-kind="location" aria-pressed="' + isLoc + '">📍 Storage boxes and shelves</button><button class="btn' + (!isLoc ? ' on' : '') + '" data-action="lbl-kind" data-kind="item" aria-pressed="' + !isLoc + '">🚂 Models</button></div>' +
      '<div class="lblwrap"><div class="lblpick">' +
      (isLoc ? '<form data-form="lbl-extra" class="shopbar"><input name="loc" placeholder="New box or shelf name (e.g. Tote 4)" aria-label="New box or shelf name" maxlength="60"><button class="btn primary" type="submit">Save box</button></form>'
        : '<div class="row"><input type="search" data-lblq placeholder="Search models" value="' + esc(L.q) + '" aria-label="Search models"></div>') +
      '<div class="row" style="margin:8px 0"><button class="btn small" data-action="lbl-all">Select all shown</button><button class="btn small" data-action="lbl-none">Clear</button></div><div id="lbllist"></div></div>' +
      '<div class="lblside" id="lblside"></div></div>';
  }
  // Box and shelf names are saved in the synced 'lists' table (list 'location'), so empty boxes survive restarts and reach other devices.
  function saveBox(loc) { return addToList('location', loc); }
  function dropBox(loc) { if (C.onList(data, 'location', loc)) remove('lists', C.listKey('location', loc)); }
  function renameLocation(loc) {
    const items = C.itemsAt(data.items, loc), to = (prompt('Rename “' + loc + '” to:', loc) || '').trim().slice(0, 60);
    if (!to || to === loc) return;
    if (items.length && !confirm('Move ' + items.length + ' model' + (items.length === 1 ? '' : 's') + ' from “' + loc + '” to “' + to + '”? This syncs to your other devices. Reprint the label afterwards, because the old one points to the old name.')) return;
    items.forEach(i => { i.location = to; upsert('items', i); });
    const wasSel = ui.labels.sel.location.delete(loc.trim().toLowerCase());
    if (C.onList(data, 'location', loc) || !items.length) { dropBox(loc); saveBox(to); }
    if (wasSel) ui.labels.sel.location.add(to.toLowerCase());
    render(); toast('Renamed to “' + to + '”');
  }
  function deleteLocation(loc) {
    const items = C.itemsAt(data.items, loc);
    if (items.length && !confirm('“' + loc + '” holds ' + items.length + ' model' + (items.length === 1 ? '' : 's') + '. Delete the location anyway? The models stay in your collection with no storage location. This syncs to your other devices.')) return;
    items.forEach(i => { i.location = ''; upsert('items', i); });
    ui.labels.sel.location.delete(loc.trim().toLowerCase()); dropBox(loc); render(); toast('Deleted “' + loc + '”');
  }
  function labelListItems() {
    const q = ui.labels.q.trim().toLowerCase();
    return C.live(data.items).filter(i => !q || [i.name, i.manufacturer, i.productCode, i.location, i.railroad].join(' ').toLowerCase().includes(q)).sort(byName);
  }
  function renderLabelList() {
    const box = $('#lbllist'); if (!box) return;
    const L = ui.labels;
    if (L.kind === 'location') {
      const list = labelLocations();
      box.innerHTML = list.length ? '<ul class="checklist">' + list.map(x => { const k = x.location.toLowerCase(); return '<li><label><input type="checkbox" data-lbl="location" value="' + esc(k) + '"' + (L.sel.location.has(k) ? ' checked' : '') + '><span><b>' + esc(x.location) + '</b><span class="muted"> · ' + (x.extra ? 'empty for now' : x.records + ' model' + (x.records === 1 ? '' : 's')) + '</span></span></label>' +
        '<button type="button" class="btn small" data-action="lbl-rename" data-loc="' + esc(x.location) + '" aria-label="Rename ' + esc(x.location) + '">✎</button><button type="button" class="btn small danger" data-action="lbl-delete" data-loc="' + esc(x.location) + '" aria-label="Delete ' + esc(x.location) + '">✕</button></li>'; }).join('') + '</ul>'
        : '<div class="empty">No storage locations yet. Fill in “Storage location / box” on your models, or add a name above.</div>';
    } else {
      const list = labelListItems();
      box.innerHTML = list.length ? '<ul class="checklist">' + list.map(i => '<li><label><input type="checkbox" data-lbl="item" value="' + esc(i.id) + '"' + (L.sel.item.has(i.id) ? ' checked' : '') + '><span><b>' + esc(i.name) + '</b><span class="muted"> · ' + esc([i.manufacturer, i.productCode, i.location ? '📍 ' + i.location : ''].filter(Boolean).join(' · ')) + '</span></span></label></li>').join('') + '</ul>'
        : '<div class="empty">No models match.</div>';
    }
    renderLabelSide();
  }
  function renderLabelSide() {
    const box = $('#lblside'); if (!box) return;
    const L = ui.labels, n = labelEntries().length, slots = C.labelSlots(n, L.start), sheets = n ? slots[slots.length - 1].page + 1 : 0;
    const onFirst = new Map(slots.filter(s => s.page === 0).map((s, k) => [s.pos, k + 1]));
    let cells = '';
    for (let p = 1; p <= C.PER_SHEET; p++) cells += '<button type="button" class="cell' + (p < L.start ? ' used' : onFirst.has(p) ? ' fill' : '') + (p === L.start ? ' start' : '') + '" data-action="lbl-start" data-pos="' + p + '" aria-label="Start at position ' + p + '">' + (p < L.start ? '' : onFirst.has(p) ? onFirst.get(p) : '') + '</button>';
    const r = Math.ceil(L.start / 3), c = (L.start - 1) % 3 + 1;
    box.innerHTML = '<h3 class="section" style="margin-top:0">Sheet</h3><p class="muted">Tap the first empty label on your sheet. Grey ones are already used.</p><div class="sheet">' + cells + '</div>' +
      '<p>Start: row ' + r + ', column ' + c + '<br><b>' + n + ' label' + (n === 1 ? '' : 's') + '</b>' + (sheets > 1 ? ' on ' + sheets + ' sheets' : '') + '</p>' +
      '<label class="inline"><input type="checkbox" data-lbloutline' + (L.outline ? ' checked' : '') + '> Draw outlines (for a test on plain paper)</label>' +
      '<details><summary>Printer alignment</summary><p class="muted">Print a test on plain paper, hold it over a label sheet against a light, and nudge if the boxes are off. Inches; negative moves left or up.</p><form data-form="lbl-nudge" class="grid">' +
      fld('labelNudgeX', 'Move right', settings.labelNudgeX || 0, { type: 'number', step: '0.01' }) + fld('labelNudgeY', 'Move down', settings.labelNudgeY || 0, { type: 'number', step: '0.01' }) + '<div><button class="btn" type="submit">Save</button></div></form></details>' +
      '<div class="row" style="margin-top:12px"><button class="btn primary" data-action="lbl-print"' + (n ? '' : ' disabled') + '>🖨️ Print labels</button></div>' +
      '<p class="muted">In the print window choose US Letter, Scale 100% (not “fit to page”) and turn off headers and footers.</p>';
  }

  /* scanner */
  let scan = null;
  function loadJsQR() {
    if (window.jsQR) return Promise.resolve();
    return new Promise((res, rej) => { const s = document.createElement('script'); s.src = 'lib/jsqr.min.js'; s.onload = res; s.onerror = rej; document.head.appendChild(s); });
  }
  // Box barcodes (UPC / EAN) where the browser can't read them itself, e.g. Safari on iPad. Loaded only when needed.
  function loadZXing() {
    if (window.ZXing) return Promise.resolve();
    return new Promise((res, rej) => { const s = document.createElement('script'); s.src = 'lib/zxing.min.js'; s.onload = res; s.onerror = rej; document.head.appendChild(s); });
  }
  function zxingReader() {
    const Z = window.ZXing, hints = new Map();
    hints.set(Z.DecodeHintType.POSSIBLE_FORMATS, [Z.BarcodeFormat.EAN_13, Z.BarcodeFormat.UPC_A, Z.BarcodeFormat.EAN_8, Z.BarcodeFormat.UPC_E]);
    hints.set(Z.DecodeHintType.TRY_HARDER, true);
    const r = new Z.MultiFormatReader(); r.setHints(hints); return r;
  }
  const BOX_FORMATS = ['ean_13', 'upc_a', 'ean_8', 'upc_e'];
  function stopScan() { if (!scan) return; scan.stop = true; (scan.stream ? scan.stream.getTracks() : []).forEach(t => t.stop()); scan = null; }
  async function openScanner() {
    openDialog('Scan a label or barcode', '<div class="dlg-body"><div class="scanbox"><video id="scanvid" playsinline muted autoplay></video><div class="aim"></div></div><p id="scanmsg" class="muted">Point the camera at a Rail Ledger label, or at the barcode on a box. Hold barcodes level and fill the frame.</p></div>');
    const msg = $('#scanmsg');
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { msg.textContent = 'This browser cannot use the camera here.'; return; }
    stopScan(); const me = scan = { stop: false };
    try {
      me.stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
      if (me.stop) { me.stream.getTracks().forEach(t => t.stop()); return; }
      const v = $('#scanvid'); v.srcObject = me.stream; await v.play();
      let detector = null, boxNative = false, reader = null, frame = 0;
      try {
        if ('BarcodeDetector' in window) {
          const have = await BarcodeDetector.getSupportedFormats();
          if (have.includes('qr_code')) { const f = ['qr_code'].concat(BOX_FORMATS.filter(x => have.includes(x))); boxNative = f.length > 1; detector = new BarcodeDetector({ formats: f }); }
        }
      } catch (e) { detector = null; boxNative = false; }
      if (!detector) await loadJsQR();
      if (!boxNative) { try { await loadZXing(); reader = zxingReader(); } catch (e) { reader = null; } }
      const cv = document.createElement('canvas'), ctx = cv.getContext('2d', { willReadFrequently: true });
      const tick = async () => {
        if (me.stop) return;
        let text = '';
        try {
          if (v.videoWidth) {
            if (detector) { const r = await detector.detect(v); if (r[0]) text = r[0].rawValue; }
            const needCanvas = !text && (!detector || (reader && frame % 2 === 0));
            if (needCanvas) {
              const k = Math.min(1, (reader ? 1280 : 800) / v.videoWidth); cv.width = Math.round(v.videoWidth * k); cv.height = Math.round(v.videoHeight * k);
              ctx.drawImage(v, 0, 0, cv.width, cv.height);
              if (!detector) { const img = ctx.getImageData(0, 0, cv.width, cv.height); const r = window.jsQR(img.data, cv.width, cv.height, { inversionAttempts: 'dontInvert' }); if (r) text = r.data; }
              if (!text && reader && frame % 2 === 0) {
                try { const Z = window.ZXing; text = reader.decodeWithState(new Z.BinaryBitmap(new Z.HybridBinarizer(new Z.HTMLCanvasElementLuminanceSource(cv)))).getText(); } catch (e) { /* no barcode in this frame */ }
              }
            }
            frame++;
          }
        } catch (e) { /* keep trying */ }
        if (me.stop) return;
        if (text) {
          const t = C.parseLabelLink(text);
          if (t) { stopScan(); openLabelTarget(t); return; }
          if (C.looksLikeBarcode(text)) { stopScan(); openBarcode(text.trim()); return; }
          msg.textContent = 'That code is not a Rail Ledger label or a box barcode.';
        }
        setTimeout(tick, 120);
      };
      tick();
    } catch (err) {
      stopScan();
      msg.textContent = err && err.name === 'NotAllowedError' ? 'Camera access was turned down. Allow the camera for Rail Ledger (iPad: Settings ▸ Safari ▸ Camera) and try again.' : 'Could not start the camera.';
    }
  }
  dlg.addEventListener('close', stopScan);
  function openLabelTarget(t) {
    if (t.kind === 'item') {
      if (find('items', t.value)) return showItem(t.value);
      return openDialog('Model not found', '<div class="dlg-body"><p>' + (C.live(data.items).length ? 'That model is not in this collection. It may have been deleted.' : noDataHint()) + '</p></div>');
    }
    showBox(t.value);
  }
  // A scanned box barcode: one matching model opens it; otherwise Shop check shows owned / on order / wish list.
  function openBarcode(code) {
    const hits = C.live(data.items).filter(i => C.sameBarcode(i.upc, code));
    if (hits.length === 1) return showItem(hits[0].id);
    if (dlg.open) dlg.close();
    ui.shopq = code; ui.view = 'shop'; render(); window.scrollTo(0, 0);
  }
  function noDataHint() { return 'This copy of Rail Ledger has no models yet. On iPad, open Rail Ledger from your Home Screen and use 📷 Scan there, or sign in to Google here under Settings.'; }
  function showBox(loc) {
    const list = C.itemsAt(data.items, loc).sort(byName); if (list.length) loc = list[0].location.trim();
    const units = list.reduce((s, i) => s + C.qty(i), 0);
    const rows = list.map(i => '<li><button type="button" data-action="open-item" data-id="' + esc(i.id) + '"><span class="ic">' + iconFor(i.type) + '</span><span><b>' + esc(i.name) + '</b>' + (C.qty(i) > 1 ? ' <span class="muted">×' + C.qty(i) + '</span>' : '') + '<br><span class="muted">' + esc([i.manufacturer, i.productCode, i.scale].filter(Boolean).join(' · ')) + '</span></span></button></li>').join('');
    openDialog('📍 ' + loc, '<div class="dlg-body">' + (list.length ? '<p>' + list.length + ' model' + (list.length === 1 ? '' : 's') + (units !== list.length ? ', ' + units + ' units' : '') + '</p><ul class="boxlist">' + rows + '</ul>'
      : '<p>' + (C.live(data.items).length ? 'Nothing is stored at “' + esc(loc) + '” right now.' : noDataHint()) + '</p>') + '</div>',
      '<button class="btn" data-action="scan">📷 Scan another</button><span class="spacer"></span><button class="btn" data-action="label-box" data-loc="' + esc(loc) + '">🏷️ Label</button>');
  }
  function handleHash() {
    const t = C.parseLabelLink(location.hash); if (!t) return;
    history.replaceState(null, '', location.pathname + location.search);
    openLabelTarget(t);
  }

  /* shop check */
  function viewShop() {
    return '<div class="shopbar"><input type="search" id="shopq" placeholder="Product code, barcode, name or maker" value="' + esc(ui.shopq) + '" aria-label="Do I own this?" autocomplete="off" autocapitalize="off" spellcheck="false"><button class="btn" data-action="scan">📷 Scan</button></div>' +
      '<div id="shopres"></div><p class="muted">Works offline. Searches models, pre-orders and the wish list on this device' + (settings.lastSync ? ' (last synced ' + esc(new Date(settings.lastSync).toLocaleString()) + ')' : '') + '. Dashes, spaces and capitals in product codes don’t matter.</p>';
  }
  function renderShop() {
    const box = $('#shopres'); if (!box) return;
    const q = ui.shopq.trim(); if (!q) { box.innerHTML = '<div class="verdict">Type a product code or name.</div>'; return; }
    const r = C.ownSearch(data, q), owned = r.items, po = r.preorders.filter(x => C.OUTSTANDING.includes(x.record.status || 'Ordered')), wish = r.wishlist;
    const exact = owned.some(x => x.match === 'code');
    let verdict;
    if (exact) { const u = owned.filter(x => x.match === 'code').reduce((s, x) => s + C.qty(x.record), 0); verdict = '<div class="verdict yes">✅ You own this' + (u > 1 ? ' (' + u + ' units)' : '') + '</div>'; }
    else if (owned.length) verdict = '<div class="verdict maybe">🤔 ' + owned.length + ' possible match' + (owned.length === 1 ? '' : 'es') + ' in your collection</div>';
    else if (po.length) verdict = '<div class="verdict maybe">📦 Already on order</div>';
    else verdict = '<div class="verdict no">❌ Not in your collection' + (wish.length ? ', but it is on your wish list' : '') + '</div>';
    const row = (inner, action, id) => '<li><button type="button"' + (action ? ' data-action="' + action + '" data-id="' + esc(id) + '"' : '') + '>' + inner + '</button></li>';
    const sub = rec => esc([rec.manufacturer, rec.productCode, rec.scale].filter(Boolean).join(' · '));
    const addBc = !owned.length && C.looksLikeBarcode(q) ? '<p><button class="btn" data-action="add-item-upc" data-upc="' + esc(q) + '">＋ Add a model with this barcode</button></p>' : '';
    box.innerHTML = verdict + addBc +
      (owned.length ? '<h3 class="section">Owned</h3><ul class="boxlist">' + owned.map(x => { const i = x.record; return row('<span class="ic">' + iconFor(i.type) + '</span><span><b>' + esc(i.name) + '</b>' + (C.qty(i) > 1 ? ' <span class="muted">×' + C.qty(i) + '</span>' : '') + '<br><span class="muted">' + sub(i) + (i.location ? ' · 📍 ' + esc(i.location) : '') + (i.purchasePrice !== '' && i.purchasePrice != null ? ' · paid ' + money(i.purchasePrice) : '') + '</span></span>', 'open-item', i.id); }).join('') + '</ul>' : '') +
      (po.length ? '<h3 class="section">On order</h3><ul class="boxlist">' + po.map(x => { const p = x.record; return row('<span class="ic">📦</span><span><b>' + esc(p.name) + '</b><br><span class="muted">' + sub(p) + ' · ' + esc(p.status || 'Ordered') + (p.vendor ? ' · ' + esc(p.vendor) : '') + (p.expectedDelivery ? ' · due ' + esc(p.expectedDelivery) : '') + '</span></span>', 'edit-preorder', p.id); }).join('') + '</ul>' : '') +
      (wish.length ? '<h3 class="section">Wish list</h3><ul class="boxlist">' + wish.map(x => { const w = x.record; return row('<span class="ic">⭐</span><span><b>' + esc(w.name) + '</b><br><span class="muted">' + sub(w) + (w.price !== '' && w.price != null ? ' · ' + money(w.price) : '') + '</span></span>', 'edit-wish', w.id); }).join('') + '</ul>' : '');
  }

  /* ---------------- shell ---------------- */
  const VIEWS = [['collection', '🚂', 'Collection'], ['shop', '🔎', 'Shop check'], ['preorders', '📦', 'Pre-orders'], ['wishlist', '⭐', 'Wish list'], ['service', '🔧', 'Service'], ['trains', '🚆', 'Trains'], ['parts', '🧰', 'Parts'], ['reports', '📊', 'Reports'], ['labels', '🏷️', 'Labels'], ['settings', '⚙️', 'Settings']];
  function renderNav() {
    const openPO = C.preorderSummary(data.preorders, today()).count, overdue = serviceList().filter(x => x.d.overdue).length;
    const badge = { preorders: openPO, service: overdue, parts: C.lowStock(data.parts).length };
    $('#nav').innerHTML = '<div class="brand"><img src="icons/logo-96.png" alt="" width="48" height="48"><span>Rail Ledger<span class="ver">Version ' + esc(APP_VERSION) + '</span></span></div>' + VIEWS.map(v => '<button data-action="nav" data-view="' + v[0] + '"' + navCls(v[0]) + (ui.view === v[0] ? ' aria-current="page"' : '') + '><span aria-hidden="true">' + v[1] + '</span><span>' + v[2] + '</span>' + (badge[v[0]] ? '<span class="badge">' + badge[v[0]] + '</span>' : '') + '</button>').join('') +
      '<button data-action="nav-more" class="nav-more"' + (moreViews().includes(ui.view) ? ' aria-current="page"' : '') + '><span aria-hidden="true">☰</span><span>More</span></button>';
  }
  // v3.17: on phones the bottom bar has room for 4 tabs + More; these views move into the More menu there.
  // v3.20: iPad in portrait (bottom bar, 601-820 px wide) also gets a More tab for these.
  const PHONE_MORE = ['wishlist', 'trains', 'parts', 'reports', 'labels', 'settings'];
  const MD_MORE = ['trains', 'parts', 'labels', 'settings'];
  function navCls(v) { const c = (PHONE_MORE.includes(v) ? ' nav-extra' : '') + (MD_MORE.includes(v) ? ' nav-extra-md' : ''); return c ? ' class="' + c.trim() + '"' : ''; }
  function moreViews() { const w = window.innerWidth || 1024; return w <= 600 ? PHONE_MORE : w <= 820 ? MD_MORE : []; }
  function showMoreMenu() {
    const mv = moreViews().length ? moreViews() : PHONE_MORE, items = VIEWS.filter(v => mv.includes(v[0]));
    openDialog('More', '<div class="dlg-body"><div class="moremenu">' + items.map(v => '<button class="btn' + (ui.view === v[0] ? ' primary' : '') + '" data-action="more-go" data-view="' + v[0] + '"><span aria-hidden="true">' + v[1] + '</span> ' + esc(v[2]) + '</button>').join('') + '</div></div>');
  }
  function render() {
    renderNav();
    const v = VIEWS.find(x => x[0] === ui.view) || VIEWS[0];
    $('#title').textContent = v[2];
    const html = { collection: viewCollection, preorders: viewPreorders, wishlist: viewWishlist, service: viewService, reports: viewReports, settings: viewSettings, shop: viewShop, labels: viewLabels, trains: viewTrains, parts: viewParts }[ui.view]();
    $('#main').innerHTML = installBanner() + serviceBanner() + partsBanner() + reminderBanner() + html;
    if (ui.view === 'collection') renderResults();
    if (ui.view === 'shop') renderShop();
    if (ui.view === 'reports' && ui.report === 'custom') renderCustom();
    if (ui.view === 'preorders' || (ui.view === 'reports' && ui.report === 'insurance')) hydratePhotos($('#main'));
    if (ui.view === 'reports' && ui.report === 'value') wireValueChart();
    if (ui.view === 'labels') renderLabelList();
    renderChip();
  }

  /* ---------------- file helpers ---------------- */
  function download(name, text, mime) {
    const a = document.createElement('a'); const blob = new Blob([text], { type: mime || 'text/csv;charset=utf-8' });
    a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }
  const COLS = { items: C.ITEM_COLUMNS, preorders: C.PREORDER_COLUMNS, wishlist: C.WISHLIST_COLUMNS };
  function readFile(input) { return new Promise((res, rej) => { const f = input.files && input.files[0]; if (!f) return rej(new Error('no file')); const r = new FileReader(); r.onload = () => res(String(r.result)); r.onerror = () => rej(r.error); r.readAsText(f); }); }

  /* ---------------- events ---------------- */
  const actions = {
    'nav-more'() { showMoreMenu(); },
    'more-go'(el) { dlg.close(); actions.nav(el); },
    nav(el) { ui.view = el.dataset.view; render(); window.scrollTo(0, 0); if (ui.view === 'shop') { const q = $('#shopq'); if (q) q.focus(); } },
    scan() { openScanner(); },
    'label-item'(el) { ui.labels.kind = 'item'; ui.labels.sel.item.add(el.dataset.id); dlg.close(); ui.view = 'labels'; render(); window.scrollTo(0, 0); toast('Added to the labels to print'); },
    'label-box'(el) { const l = el.dataset.loc; ui.labels.kind = 'location'; if (!C.itemsAt(data.items, l).length) saveBox(l); ui.labels.sel.location.add(l.trim().toLowerCase()); dlg.close(); ui.view = 'labels'; render(); window.scrollTo(0, 0); },
    'lbl-kind'(el) { ui.labels.kind = el.dataset.kind; render(); },
    'lbl-start'(el) { ui.labels.start = +el.dataset.pos; renderLabelSide(); },
    'lbl-all'() { const L = ui.labels; if (L.kind === 'location') labelLocations().forEach(x => L.sel.location.add(x.location.toLowerCase())); else labelListItems().forEach(i => L.sel.item.add(i.id)); renderLabelList(); },
    'lbl-none'() { ui.labels.sel[ui.labels.kind].clear(); renderLabelList(); },
    'lbl-print'() { printLabels(); },
    'lbl-rename'(el) { renameLocation(el.dataset.loc); },
    'lbl-delete'(el) { deleteLocation(el.dataset.loc); },
    'close-dlg'() { dlg.close(); },
    'add-item'() { editItem(null); },
    'add-item-upc'(el) { editItem(null, { upc: el.dataset.upc }); },
    // v3.21: on iPad/iPhone ask "Take photo" or "Choose photo"; on a Mac (no camera option) go straight to the picker.
    'quick-photo'(el, e) {
      if (e) { e.preventDefault(); e.stopPropagation(); }
      const id = el.dataset.id, i = find('items', id); if (!i) return;
      const fromDetails = !!(dlg.open && $('[data-action="edit-item"][data-id="' + id + '"]', dlg));
      ui.quickPhotoFor = id; ui.photoFromDetails = fromDetails;
      if (!hasCamera()) { pickPhoto(false); return; }
      openDialog('Add a photo', '<div class="dlg-body"><p class="muted" style="margin-top:0">' + esc(i.name || 'Model') + '</p><div class="moremenu"><button class="btn" data-action="photo-src" data-src="camera">📷 Take photo</button><button class="btn" data-action="photo-src" data-src="library">🖼 Choose photo</button></div></div>',
        '<span class="spacer"></span><button class="btn" data-action="photo-cancel">Cancel</button>');
    },
    'photo-src'(el) {
      if (ui.photoFromDetails) showItem(ui.quickPhotoFor); else dlg.close();
      pickPhoto(el.dataset.src === 'camera');
    },
    'photo-cancel'() { if (ui.photoFromDetails) showItem(ui.quickPhotoFor); else dlg.close(); },
    'open-item'(el, e) { e.preventDefault(); showItem(el.dataset.id); },
    'edit-item'(el) { editItem(el.dataset.id); },
    'clone-item'(el) { const s = find('items', el.dataset.id); if (!s) return; const copy = Object.assign({}, s, { photos: [], maintenance: [], name: s.name }); delete copy.id; delete copy.assetId; editItem(null, copy); },
    'delete-item'(el) { const i = find('items', el.dataset.id); if (i && confirm('Delete “' + i.name + '”? This syncs to your other devices.')) { remove('items', i.id); dlg.close(); render(); toast('Deleted'); } },
    'del-service'(el) { const i = find('items', el.dataset.id); if (!i) return; i.maintenance = (i.maintenance || []).filter(m => m.id !== el.dataset.mid); const dates = i.maintenance.map(m => m.date).sort(); i.lastServiced = dates.length ? dates[dates.length - 1] : ''; upsert('items', i); showItem(i.id); render(); },
    'weighttol-reset'() { settings.weightTolPct = C.WEIGHT_TOL_DEFAULT; saveSettings(); render(); toast('Weight range reset to ±' + C.WEIGHT_TOL_DEFAULT + '%'); },
    'service-done'(el) { const i = find('items', el.dataset.id); if (!i) return; logServiceDialog(i); },
    'photo-view'(el) { photoURL({ id: el.dataset.pid, driveId: el.dataset.drive }).then(u => { if (u) lightbox(u); }); },
    'photo-remove'(el) { if (!ui.draft) return; ui.draft.photos.splice(+el.dataset.idx, 1); $('#formphotos').innerHTML = photoThumbs(ui.draft.photos); hydratePhotos($('#formphotos')); },
    'add-preorder'() { editPreorder(null); },
    'po-calendar'(el) { calendarExport(el.dataset.id || ''); },
    'install-now'() {
      if (!installPrompt) { toast('Use the steps shown to install.'); return; }
      const p = installPrompt; installPrompt = null; p.prompt();
      (p.userChoice || Promise.resolve({})).then(c => { if (c.outcome !== 'accepted') toast('Not installed. You can install any time from Settings.'); refreshInstall(); });
    },
    'install-how'() { openDialog('Install Rail Ledger', '<div class="dlg-body">' + installPanel() + '</div>', '<span class="spacer"></span><button class="btn primary" data-action="close-dlg">Done</button>'); },
    'install-for'(el) { ui.installFor = el.dataset.dev; refreshInstall(); },
    'install-copy'() {
      const done = () => toast('Link copied'), fail = () => toast('Copy failed. The link is ' + APP_URL);
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(APP_URL).then(done, fail); else fail();
    },
    'install-share'() {
      if (navigator.share) { navigator.share({ title: 'Rail Ledger', text: 'Open this in Safari and add it to your Home Screen:', url: APP_URL }).catch(() => { }); return; }
      location.href = 'mailto:?subject=' + encodeURIComponent('Rail Ledger app link') + '&body=' + encodeURIComponent('Open this on your iPad in Safari, then Share ▸ Add to Home Screen:\n' + APP_URL);
    },
    'install-hide'(el) {
      const d = el.dataset.days; settings.installHidden = d === 'never' ? 'never' : addDaysStr(today(), 30);
      saveSettings(); render(); toast(d === 'never' ? 'Hidden. You’ll find install steps in Settings.' : 'Hidden for 30 days. Install steps are in Settings.');
    },
    'install-unhide'() { settings.installHidden = ''; saveSettings(); render(); toast('Install reminder turned back on'); },
    'train-new'() { editTrain(null); },
    'add-part'() { editPart(null); },
    'edit-part'(el) { editPart(el.dataset.id); },
    'delete-part'(el) { const p = find('parts', el.dataset.id); if (!p || !confirm('Delete “' + (p.name || 'part') + '”?')) return; remove('parts', p.id); render(); toast('Deleted'); },
    'part-qty'(el) { const p = find('parts', el.dataset.id); if (!p) return; p.qty = Math.max(0, C.num(p.qty) + (+el.dataset.d)); upsert('parts', p); render(); if (C.lowStock([p]).length && +el.dataset.d < 0) toast('Running low on ' + p.name); },
    'parts-remind-hide'() { settings.partsRemindHidden = today(); saveSettings(); render(); toast('Hidden until tomorrow'); },
    'log-test'(el) { const i = find('items', el.dataset.id); if (i) logTestDialog(i); },
    'del-test'(el) { const i = find('items', el.dataset.id); if (!i) return; i.tests = (i.tests || []).filter(t => t.id !== el.dataset.tid); upsert('items', i); showItem(i.id); render(); },
    'gaps-toggle'() { ui.gaps = !ui.gaps; render(); },
    'gap-add'(el) { const g = settings.gaps || {}, rr = ($('[data-gaps="railroad"]') || {}).value || '', era = ($('[data-gaps="era"]') || {}).value || '';
      editWish(null, { name: [rr.replace(/\s*\(.*\)$/, ''), el.dataset.kind].filter(Boolean).join(' '), type: el.dataset.type, railroad: rr, era, priority: 'Medium' }); },
    'train-edit'(el) { editTrain(el.dataset.id); },
    'train-del'(el) { const t = find('trains', el.dataset.id); if (!t || !confirm('Delete the train “' + (t.name || '') + '”? The models stay in your collection.')) return; remove('trains', t.id); dlg.close(); render(); toast('Train deleted'); },
    'tr-add'(el) { ui.trainDraft.cars.push(el.dataset.id); const y = ($('#trpick', dlg) || {}).scrollTop; refreshTrainParts(); const p = $('#trpick', dlg); if (p && y) p.scrollTop = y; },
    'tr-rm'(el) { ui.trainDraft.cars.splice(+el.dataset.idx, 1); refreshTrainParts(); },
    'tr-move'(el) { const c = ui.trainDraft.cars, i = +el.dataset.idx, j = i + (+el.dataset.dir); if (j < 0 || j >= c.length) return; [c[i], c[j]] = [c[j], c[i]]; refreshTrainParts(); },
    'sv-remind-hide'() { settings.svRemindHidden = today(); saveSettings(); render(); toast('Service reminders hidden until tomorrow'); },
    'backup-now'(el) {
      if (!drive.hasToken()) { toast('Tap Sync to connect to Google first.'); return; }
      el.disabled = true; toast('Backing up…');
      drive.ensureFolder().then(f => runBackup(f, true)).then(() => { render(); toast('Backup saved to Drive'); }).catch(err => { el.disabled = false; toast('Backup failed: ' + (err.message || err)); });
    },
    'po-remind-hide'() { settings.poRemindHidden = today(); saveSettings(); render(); toast('Reminders hidden until tomorrow'); },
    'edit-preorder'(el) { editPreorder(el.dataset.id); },
    'delete-preorder'(el) { const p = find('preorders', el.dataset.id); if (p && confirm('Delete the pre-order for “' + p.name + '”?')) { remove('preorders', p.id); render(); } },
    'receive-preorder'(el) {
      const p = find('preorders', el.dataset.id); if (!p) return;
      if (!confirm('Mark “' + p.name + '” as received and add it to your collection?')) return;
      const item = C.itemFromPreorder(p, today()); item.createdAt = Date.now();
      p.status = 'Received'; p.receivedDate = today(); p.itemId = item.id;
      upsert('items', item); upsert('preorders', p); render(); toast('Added to your collection');
    },
    'add-wish'() { editWish(null); },
    'edit-wish'(el) { editWish(el.dataset.id); },
    'delete-wish'(el) { const w = find('wishlist', el.dataset.id); if (w && confirm('Remove “' + w.name + '” from the wish list?')) { remove('wishlist', w.id); render(); } },
    'wish-to-preorder'(el) { const w = find('wishlist', el.dataset.id); if (!w) return; editPreorder(null, { name: w.name, type: w.type, manufacturer: w.manufacturer, productCode: w.productCode, scale: w.scale, cost: w.price, vendor: w.vendor, url: w.url, notes: w.notes }, w.id); },
    'set-report'(el) { ui.report = el.dataset.report; render(); },
    'set-cview'(el) { settings.collectionView = el.dataset.v === 'table' ? 'table' : 'cards'; saveSettings(); render(); },
    // Both ways clear the search boxes, so the list always matches what the button says.
    'toggle-dups'() { ui.dupsOnly = !showingDups(); ui.q = ''; ui.type = ''; ui.scale = ''; render(); },
    'po-print'() { window.print(); },
    'po-csv'() { download('rail-ledger-preorders-' + { open: 'open', done: 'received-cancelled', all: 'all' }[ui.poFilter] + '-' + today() + '.csv', C.recordsToCSV(shownPreorders(), C.PREORDER_COLUMNS)); },
    'url-change'(el) { editUrl(el.closest('.urlfld')); },
    'url-clear'(el) { editUrl(el.closest('.urlfld'), true); },
    'set-poview'(el) { settings.preorderView = el.dataset.v === 'list' ? 'list' : 'cards'; saveSettings(); render(); },
    'tv-cols'() { showTvCols(); },
    'tv-sort'(el) { const tv = tvSettings(), k = el.dataset.key; saveTv({ sort: k, dir: tv.sort === k && tv.dir === 'asc' ? 'desc' : 'asc' }); renderResults(); },
    'tv-all'() { saveTv({ cols: C.CUSTOM_COLUMNS.map(x => x[0]) }); $$('[data-tvcol]').forEach(b => { b.checked = true; }); renderResults(); },
    'tv-none'() { saveTv({ cols: [] }); $$('[data-tvcol]').forEach(b => { b.checked = false; }); renderResults(); },
    'tv-default'() { saveTv({ cols: TV_DEFAULT.slice() }); $$('[data-tvcol]').forEach(b => { b.checked = TV_DEFAULT.includes(b.dataset.tvcol); }); renderResults(); },
    'cr-sort'(el) { const cr = crSettings(), k = el.dataset.key; saveCr({ sort: k, dir: cr.sort === k && cr.dir === 'asc' ? 'desc' : 'asc' }); renderCustom(); },
    'cr-all'() { saveCr({ cols: C.CUSTOM_COLUMNS.map(x => x[0]) }); $$('[data-crcol]').forEach(b => { b.checked = true; }); renderCustom(); },
    'cr-none'() { saveCr({ cols: [] }); $$('[data-crcol]').forEach(b => { b.checked = false; }); renderCustom(); },
    'cr-default'() { saveCr({ cols: C.CUSTOM_DEFAULT.slice() }); $$('[data-crcol]').forEach(b => { b.checked = C.CUSTOM_DEFAULT.includes(b.dataset.crcol); }); renderCustom(); },
    'cr-csv'() { const r = crData(); if (!r.cols.length) return toast('Tick at least one column first.'); download('rail-ledger-custom-report-' + today() + '.csv', C.customReportCSV(r)); },
    print() { window.print(); },
    'sync-now'() { sync(true); checkForUpdate(); },
    'check-update'() { checkForUpdate(); toast('Checking for a new version…'); },
    'conflict-restore'(el) {
      const c = conflicts[+el.dataset.idx]; if (!c) return;
      if (c.lost.deleted) remove(c.table, c.id); else upsert(c.table, Object.assign({}, c.lost));
      const r = data[c.table].find(x => x.id === c.id); // make sure it beats the kept version even if device clocks differ
      if (r && r.updatedAt <= (c.kept.updatedAt || 0)) { r.updatedAt = c.kept.updatedAt + 1; persistLocal(); }
      conflicts.splice(+el.dataset.idx, 1); saveConflicts(); render(); toast('Switched to the other version');
      if (conflicts.length) showConflicts(); else dlg.close();
    },
    'conflict-dismiss'() { conflicts = []; saveConflicts(); dlg.close(); render(); },
    'show-conflicts'() { showConflicts(); },
    'pick-add'(el) { pickAdd(el.dataset.field); },
    'pick-cancel'(el) { pickCancel(el.dataset.field); },
    'pick-manage'(el) { manageList(el.dataset.list); },
    'pick-remove'(el) {
      const list = el.dataset.list, v = el.dataset.value;
      if (!confirm('Remove “' + v + '” from the ' + (PICK_LABEL[list] || '') + ' list? Models that use it keep it.')) return;
      const filter = ($('#pickfilter') || {}).value;
      remove('lists', C.listKey(list, v)); manageList(list, filter); render(); toast('Removed');
    },
    'pick-add-used'(el) { const list = el.dataset.list; C.valuesNotOnList(data, list).forEach(v => addToList(list, v)); manageList(list); render(); toast('Added'); },
    'sign-out'() {
      const t = drive.token; drive.clearToken(); settings.signedIn = false; settings.email = ''; saveSettings();
      try { if (t && window.google && google.accounts && google.accounts.oauth2) google.accounts.oauth2.revoke(t, () => { }); } catch (e) { /* ignore */ }
      setStatus('', 'Signed out on this device'); render();
    },
    'export-csv'(el) { const k = el.dataset.kind; download('rail-ledger-' + k + '-' + today() + '.csv', C.recordsToCSV(data[k], COLS[k])); },
    'export-json'() { download('rail-ledger-backup-' + today() + '.json', JSON.stringify(data, null, 1), 'application/json'); },
    'import-photos'() { const f = $('#photopack'); f.value = ''; f.click(); },
    'import-csv'(el) { ui.importKind = el.dataset.kind; const f = $('#csvfile'); f.value = ''; f.click(); },
    'import-json'() { const f = $('#jsonfile'); f.value = ''; f.click(); }
  };
  function lightbox(url) {
    const d = document.createElement('dialog'); d.className = 'lightbox';
    d.innerHTML = '<div class="dlg-head"><h2>Photo</h2><button type="button" class="btn small" aria-label="Close">✕</button></div><div class="dlg-body"><img alt="Photo" src="' + esc(url) + '"></div>';
    document.body.appendChild(d); d.showModal();
    d.addEventListener('close', () => d.remove()); d.addEventListener('click', e => { if (e.target === d || e.target.closest('button')) d.close(); });
  }

  // v3.18: press and hold a collection card for 3 seconds, then let go, to add a photo.
  // The photo picker opens on release because iPad and iPhone only allow it straight after a touch.
  const LP_MS = 3000;
  let lp = null, lpSuppress = false;
  function lpCancel() { if (!lp) return; clearTimeout(lp.timer); lp.card.classList.remove('lp-hold', 'lp-ready'); lp = null; }
  document.addEventListener('pointerdown', e => {
    const card = e.target.closest && e.target.closest('.card[data-action="open-item"]');
    if (!card || (e.pointerType === 'mouse' && e.button !== 0)) return;
    lpCancel();
    lp = { card, x: e.clientX, y: e.clientY, ready: false, timer: setTimeout(() => {
      if (!lp) return; lp.ready = true; card.classList.add('lp-ready');
      if (navigator.vibrate) navigator.vibrate(30);
      toast('Let go to add a photo');
    }, LP_MS) };
    card.classList.add('lp-hold');
  });
  document.addEventListener('pointermove', e => { if (lp && Math.hypot(e.clientX - lp.x, e.clientY - lp.y) > 12) lpCancel(); });
  document.addEventListener('pointercancel', lpCancel);
  document.addEventListener('pointerup', () => {
    if (!lp) return;
    const ready = lp.ready, id = lp.card.dataset.id; lpCancel();
    if (ready) { lpSuppress = true; setTimeout(() => { lpSuppress = false; }, 800); actions['quick-photo']({ dataset: { id } }); }
  });
  document.addEventListener('contextmenu', e => { if (e.target.closest && e.target.closest('.card[data-action="open-item"]') && (lp || lpSuppress)) e.preventDefault(); });
  document.addEventListener('click', e => {
    if (lpSuppress && e.target.closest && e.target.closest('.card')) { e.preventDefault(); e.stopPropagation(); lpSuppress = false; return; }
    const el = e.target.closest('[data-action]'); if (!el) return;
    const fn = actions[el.dataset.action]; if (fn) fn(el, e);
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Enter' && e.target.closest && e.target.closest('.pickadd')) { e.preventDefault(); pickAdd(e.target.name.replace(/__new$/, '')); return; }
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches && e.target.matches('.card[data-action], tr.rowlink')) { e.preventDefault(); showItem(e.target.dataset.id); }
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches && e.target.matches('.poopen')) { e.preventDefault(); editPreorder(e.target.dataset.id); }
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches && e.target.matches('.traincard')) { e.preventDefault(); editTrain(e.target.dataset.id); }
    if (e.key === 'Enter' && e.target.id === 'trq') e.preventDefault();
  });
  function onFilter(e) {
    const k = e.target.dataset && e.target.dataset.filter; if (!k) return;
    ui[k] = e.target.value;
    if (ui.view === 'collection') renderResults(); else render();
  }
  document.addEventListener('input', e => {
    onFilter(e);
    if (e.target.id === 'shopq') { ui.shopq = e.target.value; renderShop(); return; }
    if (e.target.id === 'partsq') { ui.partsq = e.target.value; const pos = e.target.selectionStart; render(); const n = $('#partsq'); if (n) { n.focus(); try { n.setSelectionRange(pos, pos); } catch (er) { /* ignore */ } } return; }
    if (e.target.name === 'dccAddress' && e.target.form && e.target.form.dataset.form === 'item') { const h = $('#addrhint', e.target.form); if (h) h.innerHTML = addrHint(e.target.value, e.target.form.dataset.id); return; }
    if (e.target.id === 'trq' && ui.trainDraft) { ui.trainDraft.q = e.target.value; const p = $('#trpick', dlg); if (p) p.innerHTML = trainPickHtml(); return; }
    if (e.target.id === 'crq') { crFilters().q = e.target.value; renderCustom(); return; }
    if (e.target.matches && e.target.matches('[data-lblq]')) { ui.labels.q = e.target.value; renderLabelList(); return; }
    if (e.target.id === 'pickfilter') { manageList(e.target.dataset.list, e.target.value); return; }
    const form = e.target.closest && e.target.closest('form[data-form]');
    if (form && form.dataset.form === 'item' && ['carLength', 'carWeight', 'scale'].includes(e.target.name)) { const f = formValues(form), box = $('#wtcalc', form); if (box) box.innerHTML = weightHtml(f); }
    if (form && (e.target.name === 'productCode' || e.target.name === 'manufacturer') && ['item', 'preorder', 'wish'].includes(form.dataset.form)) {
      const f = formValues(form), dups = C.findDuplicates(data.items, f, form.dataset.form === 'item' ? form.dataset.id : null);
      $('#duphint').innerHTML = dups.length ? '<div class="hint">⚠️ You already own ' + dups.map(d => '“' + esc(d.name) + '”' + (C.qty(d) > 1 ? ' (×' + C.qty(d) + ')' : '')).join(', ') + ' with this product code.</div>' : '';
    }
  });
  // toggle events do not bubble, so this one listens in the capture phase
  document.addEventListener('toggle', e => {
    const id = e.target.dataset && e.target.dataset.setcard; if (!id || !e.target.isConnected) return;
    const was = (settings.setOpen || {})[id], shown = was === undefined ? !SET_CLOSED.includes(id) : was;
    if (shown !== e.target.open) { settings.setOpen = Object.assign({}, settings.setOpen, { [id]: e.target.open }); saveSettings(); }
  }, true);
  document.addEventListener('change', async e => {
    if (e.target.dataset && e.target.dataset.filter) return onFilter(e);
    if (e.target.dataset && e.target.dataset.lbl) { const set = ui.labels.sel[e.target.dataset.lbl]; if (e.target.checked) set.add(e.target.value); else set.delete(e.target.value); renderLabelSide(); return; }
    if (e.target.matches && e.target.matches('[data-lbloutline]')) { ui.labels.outline = e.target.checked; return; }
    if (e.target.name === 'type' && e.target.form) { applyTypeShows(e.target.form); return; }
    if (e.target.dataset && e.target.dataset.cr) { crFilters()[e.target.dataset.cr] = e.target.value; renderCustom(); return; }
    if (e.target.dataset && e.target.dataset.tvcol) { const cols = new Set(tvSettings().cols); if (e.target.checked) cols.add(e.target.dataset.tvcol); else cols.delete(e.target.dataset.tvcol); saveTv({ cols: [...cols] }); renderResults(); return; }
    if (e.target.dataset && e.target.dataset.crcol) { const cols = new Set(crSettings().cols); if (e.target.checked) cols.add(e.target.dataset.crcol); else cols.delete(e.target.dataset.crcol); saveCr({ cols: [...cols] }); renderCustom(); return; }
    if (e.target.dataset && e.target.dataset.pick) {
      const box = e.target.nextElementSibling;
      if (e.target.value === ADD_NEW) { box.hidden = false; $('input', box).focus(); }
      else { box.hidden = true; e.target.dataset.prev = e.target.value; }
      return;
    }
    if (e.target.matches && e.target.matches('[data-gaps]')) { settings.gaps = Object.assign({}, settings.gaps, { [e.target.dataset.gaps]: e.target.value }); saveSettings(); render(); return; }
    if (e.target.name === 'result' && e.target.form && e.target.form.dataset.form === 'test') { const b = $('#testprobs', e.target.form); if (b) b.hidden = e.target.value !== 'problem'; return; }
    if (e.target.matches && e.target.matches('[data-insphotos]')) { ui.insPhotos = e.target.checked; render(); return; }
    if (e.target.id === 'quickphoto') {
      const i = find('items', ui.quickPhotoFor), file = e.target.files && e.target.files[0]; if (!i || !file) return;
      toast('Adding photo…');
      try {
        const blob = await resizeImage(file, 1600, 0.82), ph = { id: C.uid(), driveId: '' };
        await idb.put(ph.id, blob);
        i.photos = (i.photos || []).concat([ph]); upsert('items', i); render();
        if (dlg.open && $('[data-action="edit-item"][data-id="' + i.id + '"]', dlg)) showItem(i.id);
        toast('Photo added' + (settings.signedIn ? '. It uploads to Drive on the next sync.' : ''));
      } catch (err) { toast('Could not add that photo on this device.'); }
      e.target.value = ''; return;
    }
    if (e.target.id === 'photoinput' && ui.draft) {
      const msg = $('#photomsg'); msg.textContent = 'Processing…';
      try {
        for (const file of e.target.files) {
          const blob = await resizeImage(file, 1600, 0.82), p = { id: C.uid(), driveId: '' };
          await idb.put(p.id, blob); ui.draft.photos.push(p); ui.draft.added.push(p);
        }
        $('#formphotos').innerHTML = photoThumbs(ui.draft.photos); hydratePhotos($('#formphotos')); msg.textContent = '';
      } catch (err) { msg.textContent = 'Could not add that photo on this device.'; }
      e.target.value = '';
    } else if (e.target.id === 'photopack') {
      await importPhotos([...e.target.files]); e.target.value = '';
    } else if (e.target.id === 'csvfile') {
      try {
        const kind = ui.importKind, text = await readFile(e.target), res = C.importCSV(text, COLS[kind]);
        if (!res.records.length) return toast('No rows found. Check that the first row has column headings.');
        if (!confirm('Import ' + res.records.length + ' record' + (res.records.length === 1 ? '' : 's') + (res.skipped ? ' (' + res.skipped + ' rows without a name skipped)' : '') + '?')) return;
        res.records.forEach(r => { r.createdAt = r.updatedAt; if (kind === 'items') { r.photos = []; r.maintenance = []; } if (kind === 'preorders' && !r.status) r.status = 'Ordered'; data[kind].push(r); });
        persistLocal(); scheduleSync(); render(); toast('Imported ' + res.records.length);
      } catch (err) { if (err.message !== 'no file') toast('Could not read that file.'); }
    } else if (e.target.id === 'jsonfile') {
      try {
        const obj = JSON.parse(await readFile(e.target)); if (!validRemote(obj)) throw new Error('bad');
        if (!confirm('Merge this backup into your collection? Newer edits win.')) return;
        data = C.mergeData(data, normalizeData(obj)); persistLocal(); scheduleSync(); render(); toast('Backup merged');
      } catch (err) { if (err.message !== 'no file') toast('That is not a Rail Ledger backup.'); }
    }
  });
  document.addEventListener('submit', e => {
    const form = e.target.closest('form[data-form]'); if (!form) return;
    e.preventDefault();
    const kind = form.dataset.form;
    if (kind === 'item') saveItem(form);
    else if (kind === 'preorder') savePreorder(form);
    else if (kind === 'wish') saveWish(form);
    else if (kind === 'train') saveTrain(form);
    else if (kind === 'part') savePart(form);
    else if (kind === 'test') {
      const i = find('items', form.dataset.id), f = formValues(form); if (!i) return;
      const result = f.result === 'problem' ? 'problem' : 'ok', problems = result === 'problem' ? [...form.querySelectorAll('input[name="problem"]:checked')].map(x => x.value) : [];
      i.tests = [{ id: C.uid(), date: C.isDate(f.date) ? f.date : today(), result, problems, where: (f.where || '').trim(), note: (f.note || '').trim() }].concat(i.tests || []);
      upsert('items', i); showItem(i.id); render(); toast(result === 'ok' ? 'Test run logged ✓' : 'Problem logged');
    }
    else if (kind === 'service') {
      const i = find('items', form.dataset.id), f = formValues(form); if (!i) return;
      const tasks = [...form.querySelectorAll('input[name="task"]:checked')].map(x => x.value), note = (f.note || '').trim();
      const entry = { id: C.uid(), date: C.isDate(f.date) ? f.date : today(), note: note || (tasks.length ? '' : 'Serviced') };
      if (tasks.length) entry.tasks = tasks;
      i.maintenance = [entry].concat(i.maintenance || []);
      const last = i.maintenance.map(m => m.date).sort().pop(); i.lastServiced = last;
      upsert('items', i);
      if (form.dataset.from === 'service') { dlg.close(); render(); } else { showItem(i.id); render(); }
      toast('Service logged' + (tasks.length ? ' (' + tasks.length + ' job' + (tasks.length === 1 ? '' : 's') + ')' : ''));
    } else if (kind === 'picklist') {
      const list = form.dataset.list, v = addToList(list, formValues(form).value);
      if (v) { manageList(list); render(); toast('Added “' + v + '”'); const i = $('input[name="value"]', dlg); if (i) i.focus(); }
    } else if (kind === 'lbl-extra') {
      const v = (formValues(form).loc || '').trim().slice(0, 60); if (!v) return;
      const saved = saveBox(v); ui.labels.sel.location.add(v.toLowerCase()); render();
      toast('Saved “' + saved + '”' + (settings.signedIn ? '. It syncs to your other devices.' : ''));
    } else if (kind === 'lbl-nudge') {
      const f = formValues(form), clamp = x => Math.max(-0.5, Math.min(0.5, C.num(x)));
      settings.labelNudgeX = clamp(f.labelNudgeX); settings.labelNudgeY = clamp(f.labelNudgeY); saveSettings(); renderLabelSide(); toast('Alignment saved on this device');
    } else if (kind === 'weighttol') {
      settings.weightTolPct = C.weightTol(formValues(form).weightTolPct); saveSettings(); render(); toast('Weight range set to ±' + settings.weightTolPct + '%');
    } else if (kind === 'prefs') {
      const f = formValues(form); settings.currency = (f.currency || '$').trim().slice(0, 4) || '$'; settings.highValue = Math.max(0, C.num(f.highValue)); settings.poRemindDays = Math.min(365, Math.max(0, Math.floor(C.num(f.poRemindDays)))); saveSettings(); render(); toast('Saved');
    } else if (kind === 'folder') {
      const raw = (formValues(form).folder || '').trim(); if (!raw) return;
      const m = raw.match(/folders\/([A-Za-z0-9_-]+)/) || raw.match(/[?&]id=([A-Za-z0-9_-]+)/) || raw.match(/^([A-Za-z0-9_-]{10,})$/);
      if (!m) return toast('That does not look like a Drive folder link.');
      settings.folderId = m[1]; saveSettings(); toast('Folder set. Syncing…'); sync(true);
    }
  });

  /* ---------------- app updates ---------------- */
  let swReg = null;
  function checkForUpdate() { if (swReg && navigator.onLine) swReg.update().catch(() => { }); }

  /* ---------------- start ---------------- */
  try { if (updateSnapshot()) persistLocal(); } catch (e) { /* ignore */ } // v3.20: record this month's value
  render();
  drive.restore();
  handleHash();
  window.addEventListener('hashchange', handleHash);
  setStatus('', !settings.signedIn ? 'Saved on this device only' : drive.hasToken() ? 'Connecting…' : 'Reconnects to Google on your next tap');
  if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
    // When a new upload has been installed in the background, offer a reload so the new version takes over.
    const hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController || $('#updatebar')) return;
      const b = document.createElement('button'); b.id = 'updatebar'; b.type = 'button'; b.textContent = 'Update available. Tap to reload';
      b.addEventListener('click', () => location.reload()); document.body.appendChild(b);
    });
    // updateViaCache 'none': fetch sw.js AND version.js fresh each check, so a new upload is noticed straight away.
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(reg => {
      swReg = reg;
      document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkForUpdate(); });
      setInterval(() => { if (document.visibilityState === 'visible') checkForUpdate(); }, 60000); // every minute while open
    }).catch(() => { });
  }
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => { });
  // Reopened within the hour: the saved token still works, so sync straight away with no sign-in.
  if (settings.signedIn && drive.hasToken()) sync(false);
  if (conflicts.length) showConflicts();
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && drive.hasToken() && Date.now() - settings.lastSync > 60000) sync(false); });
  window.addEventListener('online', () => { if (drive.hasToken() && dirty) sync(false); });
})();
