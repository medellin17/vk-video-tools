// ==UserScript==
// @name         VK Video Tools
// @namespace    local.vkdl
// @version      2.0
// @description  Перехват потоков VK Video, выбор качества, панель скачивания и ранняя проверка доступа
// @match        https://vkvideo.ru/*
// @match        https://vk.com/video*
// @match        https://vk.com/clip*
// @match        https://vk.ru/*
// @run-at       document-start
// @grant        none
// ==/UserScript==

(function () {
  'use strict';

  var STREAM_RE = /\.mp4([?#]|$)|(\.m3u8|\.mpd)([?#]|$)|(\/hls\/|\/dash\/|\/stream\/)/i;
  var VIDEO_TYPE_RE = /video\/|mpegURL|dash\+xml/i;

  var state = {
    urls: new Map(),
    token: null,
    info: null,
    selected: 0,
    enriching: false,
    panel: null,
    statusEl: null,
    selectEl: null,
    countEl: null
  };

  /* ---------- утилиты ---------- */

  function fmtDuration(sec) {
    sec = Math.max(0, Math.floor(sec || 0));
    return Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0');
  }

  function guessLabel(u) {
    if (/\.mp4([?#]|$)/i.test(u)) return 'MP4';
    if (/\.m3u8([?#]|$)/i.test(u)) return 'HLS';
    if (/\.mpd([?#]|$)/i.test(u)) return 'DASH';
    return 'stream';
  }

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).catch(function () { fallbackCopy(text); });
    } else {
      fallbackCopy(text);
    }
  }

  function fallbackCopy(text) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.style.cssText = 'position:fixed;top:-1000px;opacity:0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); } catch (e) {}
    ta.remove();
  }

  function commandFor(entry) {
    return 'yt-dlp --no-playlist -f "bestvideo+bestaudio/best" ' +
      '--merge-output-format mp4 -o "vk.%(ext)s" "' + entry.url + '"';
  }

  /* ---------- сбор потоков ---------- */

  function addUrl(raw) {
    if (!raw) return;
    try {
      var u = new URL(String(raw), location.href).href;
      if (STREAM_RE.test(u) && !state.urls.has(u)) {
        state.urls.set(u, { url: u, label: guessLabel(u), enriched: false });
        renderList();
      }
    } catch (e) {}
  }

  function rescan() {
    performance.getEntriesByType('resource').forEach(function (e) { addUrl(e.name); });
  }

  function scanTags() {
    document.querySelectorAll('video').forEach(function (v) {
      addUrl(v.src);
      addUrl(v.currentSrc);
    });
  }

  function captureToken(body) {
    if (!body || typeof body !== 'string') return;
    var m = body.match(/access_token=(vk1\.[^&]+)/);
    if (m && !state.token) {
      state.token = decodeURIComponent(m[1]);
      fetchInfo();
    }
  }

  var origFetch = window.fetch;
  window.fetch = function (input) {
    var args = Array.prototype.slice.call(arguments);
    var raw = typeof input === 'string' ? input : (input && input.url);
    addUrl(raw);
    if (args[1] && args[1].body) captureToken(String(args[1].body));
    return origFetch.apply(this, args).then(function (resp) {
      try {
        if (VIDEO_TYPE_RE.test(resp.headers.get('content-type') || '')) {
          addUrl(resp.url || raw);
        }
      } catch (e) {}
      return resp;
    });
  };

  var origOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url) {
    this.__vkdlUrl = url;
    addUrl(url);
    return origOpen.apply(this, arguments);
  };

  var origSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function (body) {
    captureToken(String(body || ''));
    var self = this;
    this.addEventListener('load', function () {
      try {
        if (VIDEO_TYPE_RE.test(self.getResponseHeader('Content-Type') || '')) {
          addUrl(self.responseURL || self.__vkdlUrl);
        }
      } catch (e) {}
    });
    return origSend.apply(this, arguments);
  };

  /* ---------- проверка доступности через VK API ---------- */

  function videoId() {
    var m = location.pathname.match(/video(-?\d+)_(\d+)/);
    return m ? m[1] + '_' + m[2] : null;
  }

  async function fetchInfo() {
    if (!state.token || !videoId() || state.info) return;
    try {
      var body = new URLSearchParams();
      body.set('videos', videoId());
      body.set('access_token', state.token);
      var resp = await origFetch(
        'https://api.vk.ru/method/video.getByIds?v=5.289&client_id=52461373',
        { method: 'POST', body: body, credentials: 'include' }
      );
      var json = await resp.json();
      var items = json && json.response && json.response.items;
      state.info = (items && items[0]) || null;
    } catch (e) {
      state.info = null;
    }
    renderStatus();
  }

  function startInfoPolling() {
    var tries = 0;
    var timer = setInterval(function () {
      tries++;
      if (state.token || tries >= 20) {
        clearInterval(timer);
        if (state.token) fetchInfo();
      }
    }, 1000);
  }

  /* ---------- качество из манифеста ---------- */

  async function enrich() {
    if (state.enriching) return;
    state.enriching = true;
    var entries = Array.from(state.urls.values());
    for (var i = 0; i < entries.length; i++) {
      var e = entries[i];
      if (e.enriched) continue;
      e.enriched = true;
      try {
        if (/\.mpd([?#]|$)/i.test(e.url)) {
          var resp = await origFetch(e.url, { credentials: 'include' });
          var xml = new DOMParser().parseFromString(await resp.text(), 'application/xml');
          var reps = Array.from(xml.querySelectorAll('Representation'));
          if (reps.length) {
            var best = reps.reduce(function (a, b) {
              return (+b.getAttribute('bandwidth') || 0) > (+a.getAttribute('bandwidth') || 0) ? b : a;
            });
            var h = best.getAttribute('height');
            var bw = (+best.getAttribute('bandwidth') || 0) / 1048576;
            e.label = 'DASH ' + (h ? h + 'p' : best.getAttribute('id')) +
              ' · ' + (Math.round(bw * 10) / 10) + 'Mbps';
          }
        } else if (/\.m3u8([?#]|$)/i.test(e.url)) {
          var text = await (await origFetch(e.url, { credentials: 'include' })).text();
          var m = text.match(/RESOLUTION=(\d+)x(\d+)[^\n]*BANDWIDTH=(\d+)/);
          if (m) e.label = 'HLS ' + m[2] + 'p · ' + (Math.round(+m[3] / 104857) / 10) + 'Mbps';
        }
      } catch (err) {
        e.label = guessLabel(e.url) + ' (.meta недоступна)';
      }
      renderList();
    }
    state.enriching = false;
  }

  /* ---------- панель ---------- */

  function renderStatus() {
    if (!state.statusEl) return;
    var s = state.statusEl;
    if (state.info && state.info.content_restricted) {
      s.textContent = '⛔ ' + (state.info.content_restricted_message || 'Доступ ограничен');
      s.style.color = '#f88';
    } else if (state.info && state.info.title) {
      s.textContent = state.info.title + ' · ' + fmtDuration(state.info.duration);
      s.style.color = '#cfc';
    } else {
      s.textContent = 'Жду данные видео…';
      s.style.color = '#aaa';
    }
    if (state.countEl) state.countEl.textContent = state.urls.size + ' поток(ов)';
  }

  function renderList() {
    if (!state.selectEl) return;
    var entries = Array.from(state.urls.values());
    state.selectEl.innerHTML = '';
    if (!entries.length) {
      var empty = document.createElement('option');
      empty.textContent = 'потоки не найдены — нажми Play';
      state.selectEl.appendChild(empty);
    }
    entries.forEach(function (e, i) {
      var o = document.createElement('option');
      o.value = String(i);
      o.textContent = (i + 1) + '. ' + e.label + ' — ' + e.url.slice(8, 46) + '…';
      state.selectEl.appendChild(o);
    });
    state.selectEl.value = String(Math.min(state.selected, Math.max(0, entries.length - 1)));
    renderStatus();
  }

  function ensurePanel() {
    if (state.panel && document.body && document.body.contains(state.panel)) return;
    if (!document.body) { setTimeout(ensurePanel, 100); return; }

    var p = document.createElement('div');
    p.style.cssText = 'position:fixed;top:12px;right:12px;z-index:2147483647;width:288px;' +
      'background:rgba(18,18,22,.94);color:#eee;border:1px solid #3a3a44;border-radius:12px;' +
      'padding:12px;font:12px/1.4 system-ui,sans-serif;box-shadow:0 8px 30px rgba(0,0,0,.45);' +
      'backdrop-filter:blur(10px)';

    p.innerHTML =
      '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">' +
        '<b>VK Video Tools</b><span id="vkdl-count" style="color:#7a7a88"></span></div>' +
      '<div id="vkdl-status" style="color:#aaa;margin-bottom:8px;max-height:34px;overflow:hidden"></div>' +
      '<select id="vkdl-select" style="width:100%;background:#26262e;color:#eee;border:1px solid #444;' +
        'border-radius:8px;padding:6px;margin-bottom:8px"></select>' +
      '<div style="display:flex;gap:6px">' +
        '<button id="vkdl-dl" style="flex:1;background:#5ce;color:#0a1216;border:0;border-radius:8px;' +
          'padding:7px;font-weight:600;cursor:pointer">Скачать</button>' +
        '<button id="vkdl-copy" style="background:#333;color:#eee;border:1px solid #555;border-radius:8px;' +
          'padding:7px;cursor:pointer">Команда</button>' +
        '<button id="vkdl-ref" style="background:#333;color:#eee;border:1px solid #555;border-radius:8px;' +
          'padding:7px;cursor:pointer">↻</button>' +
      '</div>';

    document.body.appendChild(p);
    state.panel = p;
    state.statusEl = p.querySelector('#vkdl-status');
    state.selectEl = p.querySelector('#vkdl-select');
    state.countEl = p.querySelector('#vkdl-count');

    state.selectEl.addEventListener('change', function () {
      state.selected = +state.selectEl.value;
    });
    p.querySelector('#vkdl-dl').addEventListener('click', function () {
      download(state.selected);
    });
    p.querySelector('#vkdl-copy').addEventListener('click', function () {
      var entries = Array.from(state.urls.values());
      if (entries[state.selected]) {
        copyText(commandFor(entries[state.selected]));
      }
    });
    p.querySelector('#vkdl-ref').addEventListener('click', function () {
      refresh();
    });

    renderStatus();
    renderList();
    enrich();
  }

  /* ---------- скачивание ---------- */

  async function download(index) {
    rescan();
    scanTags();
    var entries = Array.from(state.urls.values());
    if (!entries.length) {
      console.warn('[vkdl] Потоков нет. Включи видео и нажми ↻');
      return;
    }
    var e = entries[typeof index === 'number' ? index : state.selected] || entries[0];

    if (/\.mp4([?#]|$)/i.test(e.url)) {
      try {
        var resp = await origFetch(e.url, { credentials: 'include' });
        if (!resp.ok) throw new Error('HTTP ' + resp.status);
        var blob = await resp.blob();
        var a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'vk_' + Date.now() + '.mp4';
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(function () { URL.revokeObjectURL(a.href); }, 60000);
      } catch (err) {
        console.warn('[vkdl] Прямая загрузка не вышла:', err.message);
        copyText(commandFor(e));
      }
    } else {
      copyText(commandFor(e));
      console.log('[vkdl] Команда скопирована:', commandFor(e));
    }
  }

  function refresh() {
    rescan();
    scanTags();
    renderList();
    enrich();
    return window.vkdl.list();
  }

  /* ---------- SPA-навигация и инициализация ---------- */

  function onNavigate() {
    state.info = null;
    state.selected = 0;
    setTimeout(refresh, 1200);
    setTimeout(startInfoPolling, 1200);
  }

  ['pushState', 'replaceState'].forEach(function (name) {
    var orig = history[name];
    history[name] = function () {
      var result = orig.apply(this, arguments);
      onNavigate();
      return result;
    };
  });
  window.addEventListener('popstate', onNavigate);

  window.vkdl = function (i) { return download(i); };
  window.vkdl.list = function () {
    rescan();
    return Array.from(state.urls.values()).map(function (e, i) {
      return i + ': ' + e.label + ' ' + e.url;
    });
  };
  window.vkdl.refresh = refresh;

  ensurePanel();
  rescan();
  startInfoPolling();

  new MutationObserver(function () {
    scanTags();
    ensurePanel();
  }).observe(document.documentElement || document, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ['src']
  });

  console.log('%c[VK Video Tools 2.0] готово', 'color:#5ce;font-weight:bold');
})();
