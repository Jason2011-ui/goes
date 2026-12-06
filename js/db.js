(function (root) {
  const DB_NAME = 'velocity';
  const DB_VER = 2;
  let dbp = null;

  function open() {
    if (dbp) return dbp;
    dbp = new Promise(function (res, rej) {
      let req;
      try { req = indexedDB.open(DB_NAME, DB_VER); }
      catch (e) { rej(e); return; }
      req.onupgradeneeded = function () {
        const db = req.result;
        if (!db.objectStoreNames.contains('rides')) db.createObjectStore('rides', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
        if (!db.objectStoreNames.contains('routes')) db.createObjectStore('routes', { keyPath: 'id' });
      };
      req.onsuccess = function () { res(req.result); };
      req.onerror = function () { rej(req.error || new Error('IndexedDB failed to open')); };
    });
    dbp.catch(function () { dbp = null; });
    return dbp;
  }

  function op(store, mode, fn) {
    return open().then(function (db) {
      return new Promise(function (res, rej) {
        const t = db.transaction(store, mode);
        let result;
        const r = fn(t.objectStore(store));
        r.onsuccess = function () { result = r.result; };
        r.onerror = function () { rej(r.error || new Error('Request failed')); };
        t.oncomplete = function () { res(result); };
        t.onerror = function () { rej(t.error || new Error('Transaction failed')); };
        t.onabort = function () { rej(t.error || new Error('Transaction aborted')); };
      });
    });
  }

  root.VDb = {
    ready: open,
    all: function () { return op('rides', 'readonly', function (s) { return s.getAll(); }); },
    putRide: function (r) { return op('rides', 'readwrite', function (s) { return s.put(r); }); },
    delRide: function (id) { return op('rides', 'readwrite', function (s) { return s.delete(id); }); },
    getRide: function (id) { return op('rides', 'readonly', function (s) { return s.get(id); }); },
    allRoutes: function () { return op('routes', 'readonly', function (s) { return s.getAll(); }); },
    putRoute: function (r) { return op('routes', 'readwrite', function (s) { return s.put(r); }); },
    delRoute: function (id) { return op('routes', 'readwrite', function (s) { return s.delete(id); }); },
    get: function (k) { return op('kv', 'readonly', function (s) { return s.get(k); }); },
    set: function (k, v) { return op('kv', 'readwrite', function (s) { return s.put(v, k); }); },
    del: function (k) { return op('kv', 'readwrite', function (s) { return s.delete(k); }); }
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
