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
  console.log('wopi-iframe-refresh.js loaded');
  function computeLeadMs(ttlSec, defaultLeadMs) {
    console.log('computeLeadMs', ttlSec, defaultLeadMs);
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
    return (apiBase || '/api') + '/wopi/refresh-token?' + qs.toString();
  }

  var activeTimer = null;

  function schedule(nextInMs, fn) {
    if (activeTimer) clearTimeout(activeTimer);
    activeTimer = setTimeout(fn, Math.max(1000, nextInMs));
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

    function refresh() {
      var url = buildRefreshUrl(apiBase, { filename: filename, mode: mode, userId: userId, userName: userName });
      fetchJson(url).then(function (data) {
        if (!data || !data.url || !data.accessTokenTtl) return;
        // Swap iframe src to the refreshed URL; CODE supports reloading the editor
        iframe.src = data.url;
        console.log('iframe.src', iframe);
        var lead = computeLeadMs(data.accessTokenTtl, refreshLeadMs);
        var nextIn = Math.max(1000, data.accessTokenTtl * 1000 - lead);
        schedule(nextIn, refresh);
      }).catch(function (err) {
        // backoff and retry in 30s
        schedule(30 * 1000, refresh);
      });
    }

    // If the current iframe already has a URL generated via /api/wopi/iframe-url,
    // attempt to fetch its TTL by calling refresh once to get baseline and schedule.
    refresh();
  }

  window.WopiIframeRefresher = {
    start: start
  };
})();


