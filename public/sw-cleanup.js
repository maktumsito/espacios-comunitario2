// One-time cleanup for legacy v1-v3 SW caches that could have cached Vite dev /src/* modules.
(function () {
  if (typeof window === 'undefined' || !('caches' in window)) return;
  var LEGACY_PREFIX = 'espacios-comunitarios-sw-v';
  var CURRENT_CACHE = 'espacios-comunitarios-sw-v4';
  var RELOAD_FLAG = 'sw_v4_cache_purged';

  caches.keys().then(function (keys) {
    var stale = keys.filter(function (k) {
      return k.indexOf(LEGACY_PREFIX) === 0 && k !== CURRENT_CACHE;
    });
    if (!stale.length) return;
    return Promise.all(stale.map(function (k) { return caches.delete(k); })).then(function () {
      if ('serviceWorker' in navigator) {
        return navigator.serviceWorker.getRegistrations().then(function (regs) {
          return Promise.all(regs.map(function (r) { return r.update().catch(function () {}); }));
        });
      }
    }).then(function () {
      try {
        if (!sessionStorage.getItem(RELOAD_FLAG)) {
          sessionStorage.setItem(RELOAD_FLAG, '1');
          window.location.reload();
        }
      } catch (e) {}
    });
  }).catch(function () {});
})();
