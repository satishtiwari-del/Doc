// Lightweight helper to auto-refresh Collabora WOPI iframe before token expiry
// Usage:
// <script src="/public/wopi-iframe-refresh.js"></script>
// window.WopiIframeRefresher.start({
//   iframe: document.getElementById('collaboraFrame'),
//   filename: '1st.docx',
//   userId: 'user1',
//   userName: 'Admin User',
//   mode: 'edit', // or 'view'
//   apiBase: '/api',
//   refreshLeadMs: 10 * 60 * 1000, // refresh 10 minutes before expiry
// });

(function () {
  console.log('[WOPI] wopi-iframe-refresh.js loaded');
  function emit(name, detail) {
    try { window.dispatchEvent(new CustomEvent('wopi-refresh', { detail: { name: name, ...(detail || {}) } })); } catch {}
  }
  function computeLeadMs(ttlSec, defaultLeadMs) {
    console.log('[WOPI] computeLeadMs ttlSec=%s defaultLeadMs=%s', ttlSec, defaultLeadMs);
    var ttlMs = (ttlSec || 3600) * 1000;
    var lead = typeof defaultLeadMs === 'number' ? defaultLeadMs : Math.min(10 * 60 * 1000, Math.max(2 * 60 * 1000, Math.floor(ttlMs * 0.2)));
    // ensure at least 2 minutes, at most half of TTL
    if (lead > Math.floor(ttlMs / 2)) lead = Math.floor(ttlMs / 2);
    if (lead < 2 * 60 * 1000) lead = 2 * 60 * 1000;
    return lead;
  }

  function fetchJson(url, opts) {
    return fetch(url, opts).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    });
  }

  function buildRefreshUrl(apiBase, params) {
    var qs = new URLSearchParams();
    qs.set('filename', params.filename);
    if (params.mode) qs.set('mode', params.mode);
    if (params.userId) qs.set('userId', params.userId);
    if (params.userName) qs.set('userName', params.userName);
    var base = String(apiBase || '/api');
    if (base.endsWith('/')) base = base.slice(0, -1);
    return base + '/wopi/refresh-token?' + qs.toString();
  }

  var activeTimer = null;
  var isRefreshing = false;
  var destroyed = false;

  function schedule(nextInMs, fn) {
    if (activeTimer) clearTimeout(activeTimer);
    var delay = Math.max(1000, nextInMs);
    emit('scheduled', { nextInMs: delay });
    activeTimer = setTimeout(function(){ if (!destroyed) fn(); }, delay);
  }

  function parseTtlFromSrc(src) {
    try {
      if (!src) return null;
      var u = new URL(src, window.location.origin);
      var ttl = u.searchParams.get('access_token_ttl');
      return ttl ? Number(ttl) : null;
    } catch {
      return null;
    }
  }

  function start(options) {
    var iframe = options.iframe;
    if (!iframe) throw new Error('WopiIframeRefresher: iframe is required');
    var apiBase = options.apiBase || '/api';
    var filename = options.filename;
    var userId = options.userId || 'currentUser';
    var userName = options.userName || 'Current User';
    var mode = options.mode || 'edit';
    var refreshLeadMs = options.refreshLeadMs;
    console.log('[WOPI] Refresher.start apiBase=%s filename=%s mode=%s', apiBase, filename, mode);

    function refresh() {
      if (isRefreshing) { try { console.log('[WOPI] refresh already in progress, skipping'); } catch {} return; }
      isRefreshing = true;
      emit('start', { filename: filename });
      try { console.log('[WOPI] Refresher.refresh invoked'); } catch {}
      var url = buildRefreshUrl(apiBase, { filename: filename, mode: mode, userId: userId, userName: userName });
      try { console.log('[WOPI] GET %s', url); } catch {}
      fetchJson(url).then(function (data) {
        if (!data || !data.url || !data.accessTokenTtl) { console.warn('[WOPI] invalid refresh response', data); return; }
        // Swap iframe src to the refreshed URL; CODE supports reloading the editor
        var prev = iframe.getAttribute('src') || '';
        if (prev !== data.url) {
          iframe.src = data.url;
        }
        try { console.log('[WOPI] iframe src updated', { prevSrcLen: prev.length, newSrcLen: String(data.url||'').length, ttl: data.accessTokenTtl }); } catch {}
        var lead = computeLeadMs(data.accessTokenTtl, refreshLeadMs);
        var nextIn = Math.max(1000, data.accessTokenTtl * 1000 - lead);
        try { console.log('[WOPI] scheduling next refresh in %sms (lead=%s)', nextIn, lead); } catch {}
        schedule(nextIn, refresh);
        emit('done', { filename: filename, nextInMs: nextIn, ttlSec: data.accessTokenTtl });
      }).catch(function (err) {
        // backoff and retry in 30s
        console.error('[WOPI] refresh failed', err);
        emit('error', { message: String(err && (err.message || err)) });
        schedule(30 * 1000, refresh);
      }).finally(function(){
        isRefreshing = false;
      });
    }

    // First schedule based on current iframe URL's TTL if available to avoid immediate reload.
    var currentSrc = iframe.getAttribute('src') || '';
    var currentTtl = parseTtlFromSrc(currentSrc);
    if (currentTtl && currentTtl > 0) {
      var lead0 = computeLeadMs(currentTtl, refreshLeadMs);
      var next0 = Math.max(1000, currentTtl * 1000 - lead0);
      try { console.log('[WOPI] Using existing iframe TTL=%s, scheduling first refresh in %sms', currentTtl, next0); } catch {}
      schedule(next0, refresh);
    } else {
      // Fall back to fetching a fresh token once to establish schedule
      refresh();
    }

    try {
      window.addEventListener('beforeunload', function(){ destroyed = true; if (activeTimer) clearTimeout(activeTimer); });
      window.addEventListener('unload', function(){ destroyed = true; if (activeTimer) clearTimeout(activeTimer); });
    } catch {}
  }

  window.WopiIframeRefresher = {
    start: start
  };
})();


