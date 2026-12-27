// Auto-backup: writes all maps into a folder the user chose (Chrome and Edge on a computer).
(function () {
  'use strict';

  const LATEST = 'mindmap-latest.json';
  const WRITTEN_KEY = 'mindmap-backup-ids'; // ids of the maps this browser last put in the folder
  const KEEP_DAYS = 14;
  const DELAY = 3000;

  let app;        // { maps(), add(maps), onState(), notify(message) }
  let timer = null;
  let queue = Promise.resolve();
  const info = { state: 'off', folder: '', time: null, waiting: [] };
  // state: 'off', 'ok', 'paused' (needs permission), 'held' (folder has unknown data), 'error'

  const supported = () => typeof window.showDirectoryPicker === 'function';

  // The folder handle can only be stored in IndexedDB.
  function db(mode, action) {
    return new Promise((resolve, reject) => {
      const open = indexedDB.open('mindmap-backup', 1);
      open.onupgradeneeded = () => open.result.createObjectStore('kv');
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const tx = open.result.transaction('kv', mode);
        const request = action(tx.objectStore('kv'));
        tx.oncomplete = () => { open.result.close(); resolve(request.result); };
        tx.onabort = () => { open.result.close(); reject(tx.error); };
      };
    });
  }
  const folder = () => db('readonly', s => s.get('folder'));

  function set(state, extra = {}) {
    const worse = state !== info.state && ['paused', 'held', 'error'].includes(state);
    Object.assign(info, { waiting: [] }, extra, { state });
    app.onState();
    if (worse) app.notify('Auto-backup stopped. Open Backup to fix it.');
  }

  async function allowed(dir) {
    return !dir.queryPermission || await dir.queryPermission({ mode: 'readwrite' }) === 'granted';
  }

  // Text of a file in the folder, or null when there is none.
  async function read(dir, name) {
    try {
      return await (await (await dir.getFileHandle(name)).getFile()).text();
    } catch (e) {
      if (e.name === 'NotFoundError') return null;
      throw e;
    }
  }

  async function write(dir, name, text) {
    const out = await (await dir.getFileHandle(name, { create: true })).createWritable();
    await out.write(text);
    await out.close(); // the old file stays until here
  }

  function written() {
    try { return JSON.parse(localStorage.getItem(WRITTEN_KEY)) || []; } catch (e) { return []; }
  }
  const forget = () => localStorage.removeItem(WRITTEN_KEY);

  async function writeAll(replace) {
    const dir = await folder();
    if (!dir) return set('off', { folder: '' });
    const where = { folder: dir.name };
    if (!await allowed(dir)) return set('paused', where);

    const maps = app.maps();
    const old = await read(dir, LATEST);
    if (old !== null) {
      const waiting = Core.unknownMaps(old, maps, written());
      if (!waiting || waiting.length) {
        if (!replace) return set('held', { ...where, waiting: waiting || [] });
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        await write(dir, `mindmap-before-replace-${stamp}.json`, old);
      }
    }

    const text = Core.backup(maps);
    await write(dir, LATEST, text);
    await write(dir, `mindmap-${new Date().toLocaleDateString('en-CA')}.json`, text);
    localStorage.setItem(WRITTEN_KEY, JSON.stringify(maps.map(m => m.id)));

    const names = [];
    for await (const name of dir.keys()) names.push(name);
    for (const name of Core.oldBackups(names, KEEP_DAYS)) await dir.removeEntry(name);

    set('ok', { ...where, time: new Date() });
  }

  // One write at a time.
  function run(replace = false) {
    clearTimeout(timer);
    timer = null;
    queue = queue.then(() => writeAll(replace)).catch(e => set('error', { folder: info.folder, message: e.message }));
    return queue;
  }

  function changed() {
    if (!app || !supported()) return;
    clearTimeout(timer);
    timer = setTimeout(run, DELAY);
  }

  async function connect() {
    let dir;
    try {
      dir = await window.showDirectoryPicker({ id: 'mindmap-backup', mode: 'readwrite' });
    } catch (e) {
      if (e.name !== 'AbortError') app.notify('Could not open that folder');
      return;
    }
    await db('readwrite', s => s.put(dir, 'folder'));
    forget(); // a different folder: check what is in it
    await run();
    if (info.state === 'ok') app.notify('Auto-backup is on');
  }

  async function stop() {
    clearTimeout(timer);
    await queue;
    await db('readwrite', s => s.delete('folder'));
    forget();
    set('off', { folder: '' });
  }

  async function allow() {
    const dir = await folder();
    if (dir?.requestPermission) await dir.requestPermission({ mode: 'readwrite' });
    await run();
  }

  // Takes the maps that are only in the folder, then backs up everything.
  async function load() {
    const maps = info.waiting;
    if (!maps.length) return;
    app.add(maps);
    await run();
    app.notify(`Loaded ${maps.length} map(s) from the folder`);
  }

  function init(hooks) {
    app = hooks;
    if (!supported()) return;
    // Catch up on anything not written before the page was last closed.
    run();
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden' && timer) run();
    });
  }

  window.Backup = { info, supported, init, changed, connect, stop, allow, run, load, forget };
})();
