/* VigiCast Player — vanilla JS, designed for Raspberry Pi / TV boxes. */
(function () {
  'use strict';

  var VERSION = '0.1.0';
  var TOKEN_KEY = 'vigicast.token';
  var CONFIG_KEY = 'vigicast.config';
  var COOKIE = 'vc_player';
  var params = new URLSearchParams(location.search);
  var DEBUG = params.get('debug') === '1';
  var startedAt = Date.now();

  var I18N = {
    es: {
      noContent: 'Sin contenido asignado',
      pairCode: 'Código de emparejamiento',
      pairHelp: 'En el panel ve a Pantallas → Agregar pantalla e ingresa este código.',
      connecting: 'Conectando…',
    },
    en: {
      noContent: 'No content assigned',
      pairCode: 'Pairing code',
      pairHelp: 'In the admin panel go to Screens → Add screen and enter this code.',
      connecting: 'Connecting…',
    },
  };
  var lang = (navigator.language || 'es').slice(0, 2) === 'en' ? 'en' : 'es';

  function $(sel) {
    return document.querySelector(sel);
  }
  function t(k) {
    return (I18N[lang] || I18N.es)[k] || k;
  }
  function applyI18n() {
    var els = document.querySelectorAll('[data-i18n]');
    for (var i = 0; i < els.length; i++) els[i].textContent = t(els[i].getAttribute('data-i18n'));
  }

  // ------------------------------------------------------------------ storage (defensive)
  var store = {
    get: function (k) {
      try {
        return localStorage.getItem(k);
      } catch (e) {
        return null;
      }
    },
    set: function (k, v) {
      try {
        localStorage.setItem(k, v);
      } catch (e) {
        /* ignore */
      }
    },
    del: function (k) {
      try {
        localStorage.removeItem(k);
      } catch (e) {
        /* ignore */
      }
    },
  };

  function readCookie(name) {
    var m = document.cookie.match(new RegExp('(?:^|; )' + name + '=([^;]*)'));
    return m ? decodeURIComponent(m[1]) : null;
  }

  function getToken() {
    return params.get('token') || store.get(TOKEN_KEY) || readCookie(COOKIE);
  }

  function saveToken(tok) {
    store.set(TOKEN_KEY, tok);
    var secure = location.protocol === 'https:' ? '; Secure' : '';
    document.cookie =
      COOKIE +
      '=' +
      encodeURIComponent(tok) +
      '; path=/; max-age=315360000; SameSite=Strict' +
      secure;
  }

  function clearToken() {
    store.del(TOKEN_KEY);
    store.del(CONFIG_KEY);
    document.cookie = COOKIE + '=; path=/; max-age=0';
  }

  // ------------------------------------------------------------------ state
  var state = {
    ws: null,
    wsState: 'closed',
    retry: 0,
    config: null,
    paired: false,
    lastPong: null,
    latencyMs: null,
    showing: null, // last show_camera message
    hideOnDisconnectTimer: null,
  };

  // ------------------------------------------------------------------ branding
  function applyBranding(b) {
    if (!b) return;
    if (b.language) lang = b.language;
    applyI18n();
    var root = document.documentElement.style;
    if (b.primaryColor) root.setProperty('--primary', b.primaryColor);
    if (b.accentColor) root.setProperty('--accent', b.accentColor);
    var logos = document.querySelectorAll('.logo');
    for (var i = 0; i < logos.length; i++) {
      if (b.logoUrl) logos[i].setAttribute('src', b.logoUrl);
      else logos[i].removeAttribute('src');
    }
    var prods = document.querySelectorAll('.product');
    for (var j = 0; j < prods.length; j++) prods[j].textContent = b.productName || 'VigiCast';
    document.title = (b.productName || 'VigiCast') + ' Player';
  }

  // ------------------------------------------------------------------ playlist / ads
  var ads = {
    items: [],
    index: -1,
    slots: [],
    active: 0,
    timer: null,
    paused: false,
    current: null,
    lastTime: -1,
    lastProgressAt: Date.now(),
    failures: 0,
  };

  function makeSlot() {
    var el = document.createElement('div');
    el.className = 'slot';
    $('#ads').appendChild(el);
    return el;
  }
  ads.slots = [makeSlot(), makeSlot()];

  function sameItems(a, b) {
    if (a.length !== b.length) return false;
    for (var i = 0; i < a.length; i++) {
      if (a[i].id !== b[i].id || a[i].url !== b[i].url || a[i].durationMs !== b[i].durationMs)
        return false;
    }
    return true;
  }

  function setPlaylist(items) {
    items = (items || []).filter(function (i) {
      // phase 2 validity window, evaluated client-side as a safety net
      var now = Date.now();
      if (i.validFrom && now < i.validFrom) return false;
      if (i.validTo && now > i.validTo) return false;
      return true;
    });
    if (sameItems(items, ads.items)) return;
    var currentId = ads.current && ads.current.id;
    ads.items = items;
    cacheMedia(items);
    $('#empty').classList.toggle('hidden', items.length > 0);
    if (!items.length) {
      stopAds();
      return;
    }
    // keep the current item playing if it still exists; otherwise start over
    var idx = -1;
    for (var i = 0; i < items.length; i++) if (items[i].id === currentId) idx = i;
    if (idx >= 0) ads.index = idx;
    else {
      ads.index = -1;
      nextAd();
    }
  }

  function stopAds() {
    clearTimeout(ads.timer);
    ads.current = null;
    ads.slots.forEach(function (s) {
      s.classList.remove('on');
      s.innerHTML = '';
    });
  }

  function nextAd() {
    clearTimeout(ads.timer);
    if (!ads.items.length) return;
    ads.index = (ads.index + 1) % ads.items.length;
    playItem(ads.items[ads.index]);
  }

  function playItem(item) {
    var slotIdx = 1 - ads.active;
    var slot = ads.slots[slotIdx];
    var old = ads.slots[ads.active];
    slot.innerHTML = '';
    var single = ads.items.length === 1;

    function show() {
      ads.failures = 0;
      slot.classList.add('on');
      old.classList.remove('on');
      ads.active = slotIdx;
      ads.current = item;
      ads.lastProgressAt = Date.now();
      ads.lastTime = -1;
      setTimeout(function () {
        // release the previous element after the crossfade
        if (ads.slots[ads.active] !== old) {
          var v = old.querySelector('video');
          if (v) {
            v.pause();
            v.removeAttribute('src');
            v.load();
          }
          old.innerHTML = '';
        }
      }, 800);
    }

    function fail() {
      ads.failures++;
      clearTimeout(ads.timer);
      // all items failing → back off instead of spinning
      var delay = ads.failures >= ads.items.length ? 10000 : 500;
      ads.timer = setTimeout(nextAd, delay);
    }

    if (item.kind === 'image') {
      var img = new Image();
      img.onload = function () {
        show();
        scheduleImage(item);
      };
      img.onerror = fail;
      img.src = item.url;
      slot.appendChild(img);
    } else {
      var v = document.createElement('video');
      v.playsInline = true;
      v.setAttribute('playsinline', '');
      v.preload = 'auto';
      v.loop = single;
      v.muted = false;
      v.src = item.url;
      v.addEventListener('ended', function () {
        if (!single) nextAd();
      });
      v.addEventListener('error', fail);
      var started = false;
      v.addEventListener('canplay', function () {
        if (started) return;
        started = true;
        var p = v.play();
        if (p && p.catch) {
          p.catch(function () {
            v.muted = true; // autoplay with sound blocked → retry muted
            v.play().catch(fail);
          });
        }
        show();
        if (ads.paused) v.pause();
      });
      slot.appendChild(v);
    }
  }

  function scheduleImage(item) {
    clearTimeout(ads.timer);
    if (ads.items.length === 1) return;
    if (ads.paused) return;
    ads.timer = setTimeout(nextAd, item.durationMs || 10000);
  }

  function currentVideo() {
    return ads.slots[ads.active].querySelector('video');
  }

  function pauseAds(pause) {
    if (ads.paused === pause) return;
    ads.paused = pause;
    var v = currentVideo();
    if (pause) {
      clearTimeout(ads.timer);
      if (v) v.pause();
    } else {
      ads.lastProgressAt = Date.now();
      if (v)
        v.play().catch(function () {
          /* ignore */
        });
      else if (ads.current && ads.current.kind === 'image') scheduleImage(ads.current);
    }
  }

  // Freeze watchdog: reload the page if the playing video makes no progress for 20 s.
  setInterval(function () {
    var v = currentVideo();
    if (!v || ads.paused || !ads.current) return;
    if (v.currentTime !== ads.lastTime) {
      ads.lastTime = v.currentTime;
      ads.lastProgressAt = Date.now();
    } else if (Date.now() - ads.lastProgressAt > 20000) {
      location.reload();
    }
  }, 2000);

  // ------------------------------------------------------------------ media cache (Service Worker)
  function cacheMedia(items) {
    if (!navigator.serviceWorker || !navigator.serviceWorker.controller) return;
    var urls = items.map(function (i) {
      return i.url;
    });
    navigator.serviceWorker.controller.postMessage({ type: 'cache-media', urls: urls });
  }

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker
      .register('sw.js', { scope: './' })
      .then(function () {
        return navigator.serviceWorker.ready;
      })
      .then(function () {
        if (ads.items.length)
          setTimeout(function () {
            cacheMedia(ads.items);
          }, 2000);
      })
      .catch(function () {
        /* not available (http on non-localhost) */
      });
  }

  // ------------------------------------------------------------------ cameras
  var streams = {}; // cameraId -> LiveStream (MSE)
  var annotated = {}; // cameraId -> AnnotatedStream (MJPEG with boxes); never pre-warmed
  var annotatedFallback = {}; // cameraId -> { at, reason }: fell back to MSE after 3 failures
  var FALLBACK_RETRY_MS = 10 * 60 * 1000;
  var camsEl = $('#cams');

  function useAnnotated(cam) {
    if (cam.viewMode !== 'annotated' || !window.VigiLive.AnnotatedStream) return false;
    var fb = annotatedFallback[cam.id];
    if (fb && Date.now() - fb.at < FALLBACK_RETRY_MS) return false;
    delete annotatedFallback[cam.id];
    return true;
  }

  function ensureAnnotated(cam) {
    var a = annotated[cam.id];
    if (!a) {
      a = new window.VigiLive.AnnotatedStream({
        cameraId: cam.id,
        name: cam.name,
        url: cam.annotatedUrl || '/live-annotated/' + cam.id,
        token: getToken(),
        onFallback: function (reason) {
          requestFallback(cam, reason);
        },
        onFrameSize: function () {
          applyLayout(); // "adapt": the frame takes the real aspect of the detection frames
        },
      });
      annotated[cam.id] = a;
      camsEl.appendChild(a.tile);
    } else if (cam.name) a.setName(cam.name);
    return a;
  }

  function closeAnnotated(id) {
    var a = annotated[id];
    if (!a) return;
    a.destroy();
    delete annotated[id];
  }

  var pendingFallback = {}; // cameraId -> { at, reason }: waiting for the MSE stream to play

  function isShowing(id) {
    return (
      !!state.showing &&
      state.showing.cameras.some(function (c) {
        return c.id === id;
      })
    );
  }

  /**
   * Annotated view failed 3 times. Only switch to "live" once that MSE stream is actually
   * playing; until then keep the last annotated frame on screen and keep retrying it.
   */
  function requestFallback(cam, reason) {
    var live = ensureStream(cam);
    live.start();
    if (live.state === 'playing') return commitFallback(cam.id, reason);
    pendingFallback[cam.id] = { at: Date.now(), reason: reason };
    heartbeat.last = 0;
    var a = annotated[cam.id];
    if (a && isShowing(cam.id)) {
      a.failures = 0;
      a.start();
    }
  }

  function commitFallback(id, reason) {
    delete pendingFallback[id];
    annotatedFallback[id] = { at: Date.now(), reason: reason };
    heartbeat.last = 0; // report it in the next heartbeat tick
    if (isShowing(Number(id))) showCamera(state.showing); // re-render with the MSE view
  }

  function onLiveState(id, st) {
    if (st === 'playing' && pendingFallback[id]) commitFallback(id, pendingFallback[id].reason);
  }

  function ensureStream(cam) {
    var s = streams[cam.id];
    if (!s) {
      s = new window.VigiLive.LiveStream({
        cameraId: cam.id,
        name: cam.name,
        liveUrl: cam.liveUrl || '/live/' + cam.id,
        token: getToken(),
        onState: function (st) {
          onLiveState(cam.id, st);
        },
      });
      streams[cam.id] = s;
      s.video.addEventListener('loadedmetadata', applyLayout);
      s.video.addEventListener('resize', applyLayout); // videoWidth/videoHeight changed
      camsEl.appendChild(s.tile);
    } else if (cam.name) s.setName(cam.name);
    return s;
  }

  function syncPrewarm(cameras) {
    var keep = {};
    (cameras || []).forEach(function (c) {
      keep[c.id] = true;
      var s = ensureStream(c);
      s.prewarm = !!c.prewarm;
      if (c.prewarm) s.start();
    });
    Object.keys(streams).forEach(function (id) {
      var s = streams[id];
      var visible =
        state.showing &&
        state.showing.cameras.some(function (c) {
          return String(c.id) === id;
        });
      if (!keep[id] && !visible) {
        s.destroy();
        delete streams[id];
      } else if (keep[id] && !s.prewarm && !visible) {
        s.stop();
      }
    });
  }

  function layoutSplit(tiles) {
    var n = tiles.length;
    var cols = n <= 1 ? 1 : 2;
    var rows = Math.ceil(n / cols);
    tiles.forEach(function (tile, i) {
      var r = Math.floor(i / cols),
        c = i % cols;
      tile.style.left = (c * 100) / cols + '%';
      tile.style.top = (r * 100) / rows + '%';
      tile.style.width = 100 / cols + '%';
      tile.style.height = 100 / rows + '%';
      tile.style.right = 'auto';
      tile.style.bottom = 'auto';
    });
  }

  function clearTileStyles(tile) {
    tile.style.left =
      tile.style.top =
      tile.style.width =
      tile.style.height =
      tile.style.right =
      tile.style.bottom =
        '';
  }

  // ------------------------------------------------------------------ image fit (player/layout.js)
  var shown = []; // [{ tile, cam, kind: 'live' | 'annotated' }] currently on screen

  /** Best known resolution of what the tile displays (real frames first, then saved sizes). */
  function sourceSize(it) {
    if (it.kind === 'live') {
      var s = streams[it.cam.id];
      if (s && s.video.videoWidth) return { w: s.video.videoWidth, h: s.video.videoHeight };
      return it.cam.viewSize || it.cam.detectSize || null;
    }
    var a = annotated[it.cam.id];
    if (a && a.canvas.width) return { w: a.canvas.width, h: a.canvas.height };
    return it.cam.detectSize || it.cam.viewSize || null;
  }

  /**
   * Applies the rule's fit to <video>/<canvas> (object-fit) and, in PiP, places the frame
   * (16:9, or the camera aspect with "adapt"). A future box overlay must use
   * VigiLayout.contentRect()/mapBox() with the same fit so boxes stay aligned.
   */
  function applyLayout() {
    if (!state.showing || !window.VigiLayout) return;
    var msg = state.showing;
    var isPip = (msg.mode || 'full') === 'pip';
    shown.forEach(function (it) {
      var fit = window.VigiLayout.normFit(it.cam.fit);
      var el = it.tile.querySelector('video, canvas');
      if (el) el.style.objectFit = window.VigiLayout.objectFit(fit, isPip);
      it.tile.dataset.fit = fit;
      if (!isPip) return;
      var size = sourceSize(it) || {};
      var r = window.VigiLayout.pipFrame(
        msg.pip && msg.pip.position,
        msg.pip && msg.pip.size,
        window.innerWidth,
        window.innerHeight,
        fit,
        size.w,
        size.h,
      );
      var st = it.tile.style;
      st.left = r.x + 'px';
      st.top = r.y + 'px';
      st.width = r.w + 'px';
      st.height = r.h + 'px';
      st.right = 'auto';
      st.bottom = 'auto';
    });
  }
  window.addEventListener('resize', applyLayout);

  function showCamera(msg) {
    clearTimeout(state.hideOnDisconnectTimer);
    var first = !state.showing;
    state.showing = msg;
    var mode = msg.mode || 'full';
    camsEl.className = 'mode-' + mode + ' pos-' + ((msg.pip && msg.pip.position) || 'br');
    camsEl.style.setProperty('--pip-w', ((msg.pip && msg.pip.size) || 35) + 'vw');
    var liveIds = {};
    var annotIds = {};
    var onTiles = [];
    shown = [];
    (msg.cameras || []).forEach(function (c, i) {
      if (mode !== 'split' && i > 0) return;
      var tile;
      if (useAnnotated(c)) {
        annotIds[c.id] = true;
        var a = ensureAnnotated(c);
        a.start();
        tile = a.tile;
      } else {
        liveIds[c.id] = true;
        var s = ensureStream(c);
        s.start();
        tile = s.tile;
      }
      shown.push({ tile: tile, cam: c, kind: annotIds[c.id] ? 'annotated' : 'live' });
      clearTileStyles(tile);
      tile.classList.add('on');
      onTiles.push(tile);
    });
    if (mode === 'split') layoutSplit(onTiles);
    applyLayout();
    Object.keys(streams).forEach(function (id) {
      if (!liveIds[id]) streams[id].tile.classList.remove('on');
    });
    Object.keys(annotated).forEach(function (id) {
      if (annotIds[id]) return;
      annotated[id].tile.classList.remove('on');
      closeAnnotated(id); // MJPEG is opened on show and closed on hide
    });
    var banner = $('#banner');
    if (msg.banner) {
      banner.querySelector('.text').textContent = msg.banner;
      banner.classList.add('visible');
    } else banner.classList.remove('visible');
    pauseAds(!!msg.pauseAds);
    if (first && msg.sound && msg.sound !== 'none') playSound(msg.sound);
  }

  function hideCamera() {
    clearTimeout(state.hideOnDisconnectTimer);
    var prev = state.showing;
    state.showing = null;
    shown = [];
    Object.keys(streams).forEach(function (id) {
      streams[id].tile.classList.remove('on');
    });
    Object.keys(annotated).forEach(function (id) {
      annotated[id].tile.classList.remove('on');
    });
    $('#banner').classList.remove('visible');
    pauseAds(false);
    // MJPEG costs Frigate CPU: cancel the reader and free its frames right after the fade
    // (skipping any that a new show_camera turned back on meanwhile).
    setTimeout(function () {
      Object.keys(annotated).forEach(function (id) {
        if (!annotated[id].tile.classList.contains('on')) closeAnnotated(id);
      });
    }, 350);
    // close non-prewarmed streams once the fade is over
    setTimeout(function () {
      if (state.showing) return;
      pendingFallback = {};
      if (prev)
        prev.cameras.forEach(function (c) {
          var s = streams[c.id];
          if (s && !s.prewarm) s.stop();
        });
    }, 2000);
  }

  var audioCtx = null;
  function playSound(kind) {
    try {
      audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
      var notes =
        kind === 'beep'
          ? [
              [880, 0, 0.15],
              [880, 0.25, 0.15],
            ]
          : [
              [660, 0, 0.25],
              [880, 0.2, 0.35],
            ];
      notes.forEach(function (n) {
        var o = audioCtx.createOscillator();
        var g = audioCtx.createGain();
        o.type = 'sine';
        o.frequency.value = n[0];
        var t0 = audioCtx.currentTime + n[1];
        g.gain.setValueAtTime(0.0001, t0);
        g.gain.exponentialRampToValueAtTime(0.3, t0 + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + n[2]);
        o.connect(g).connect(audioCtx.destination);
        o.start(t0);
        o.stop(t0 + n[2] + 0.05);
      });
    } catch (e) {
      /* no audio */
    }
  }

  // ------------------------------------------------------------------ overlays
  function showPairing(code) {
    $('#pairing .code').textContent = code;
    $('#pairing .server').textContent = location.host;
    $('#pairing').classList.remove('hidden');
  }

  function identify(name, ms) {
    var el = $('#identify');
    el.textContent = name;
    el.classList.remove('hidden');
    clearTimeout(identify.timer);
    identify.timer = setTimeout(function () {
      el.classList.add('hidden');
    }, ms || 5000);
  }

  // ------------------------------------------------------------------ config
  function applyConfig(cfg, fromCache) {
    state.config = cfg;
    state.paired = true;
    $('#pairing').classList.add('hidden');
    applyBranding(cfg.branding);
    setPlaylist(cfg.playlist ? cfg.playlist.items : []);
    syncPrewarm(cfg.cameras);
    if (!fromCache) store.set(CONFIG_KEY, JSON.stringify(cfg));
  }

  // ------------------------------------------------------------------ websocket
  function send(msg) {
    if (state.ws && state.ws.readyState === 1) state.ws.send(JSON.stringify(msg));
  }

  function connect() {
    state.wsState = 'connecting';
    var ws;
    try {
      ws = new WebSocket(
        (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws/player',
      );
    } catch (e) {
      return scheduleReconnect();
    }
    state.ws = ws;
    ws.onopen = function () {
      state.wsState = 'open';
      state.retry = 0;
      $('#status-dot').classList.remove('offline');
      send({
        type: 'hello',
        token: getToken(),
        version: VERSION,
        info: { userAgent: navigator.userAgent, width: screen.width, height: screen.height },
      });
    };
    ws.onmessage = function (ev) {
      var msg;
      try {
        msg = JSON.parse(ev.data);
      } catch (e) {
        return;
      }
      handle(msg);
    };
    ws.onclose = function () {
      if (state.ws !== ws) return;
      state.wsState = 'closed';
      $('#status-dot').classList.add('offline');
      // core owns the dwell timer; if we lose it while a camera is up, hide after 15 s
      if (state.showing) {
        clearTimeout(state.hideOnDisconnectTimer);
        state.hideOnDisconnectTimer = setTimeout(hideCamera, 15000);
      }
      scheduleReconnect();
    };
    ws.onerror = function () {
      /* onclose follows */
    };
  }

  function scheduleReconnect() {
    var base = Math.min(30000, 1000 * Math.pow(2, state.retry++));
    setTimeout(connect, base / 2 + Math.random() * (base / 2));
  }

  function handle(msg) {
    switch (msg.type) {
      case 'pairing':
        state.paired = false;
        applyBranding(msg.branding);
        stopAds();
        $('#empty').classList.add('hidden');
        showPairing(msg.code);
        break;
      case 'paired':
        saveToken(msg.token);
        $('#pairing').classList.add('hidden');
        // re-open live streams with the new token later
        break;
      case 'unpaired':
        clearToken();
        state.config = null;
        hideCamera();
        syncPrewarm([]);
        break;
      case 'config':
        applyConfig(msg, false);
        break;
      case 'show_camera':
        showCamera(msg);
        break;
      case 'hide_camera':
        hideCamera();
        break;
      case 'reload':
        location.reload();
        break;
      case 'identify':
        identify(msg.name, msg.durationMs);
        break;
      case 'pong':
        if (state.lastPing) state.latencyMs = Date.now() - state.lastPing;
        break;
    }
  }

  function heartbeat() {
    if (!state.paired) return;
    var v = currentVideo();
    send({
      type: 'heartbeat',
      version: VERSION,
      uptimeS: Math.round((Date.now() - startedAt) / 1000),
      currentMedia: ads.current
        ? {
            id: ads.current.id,
            mediaId: ads.current.mediaId,
            kind: ads.current.kind,
            url: ads.current.url,
          }
        : null,
      state: !ads.items.length ? 'empty' : ads.paused ? 'paused' : 'playing',
      videoTime: v ? Math.round(v.currentTime) : null,
      showingCameras: state.showing
        ? state.showing.cameras.map(function (c) {
            return c.id;
          })
        : [],
      streams: Object.keys(streams).map(function (id) {
        var x = streams[id];
        return {
          id: Number(id),
          state: x.state,
          phase: x.phase,
          lastError: x.lastError,
          retries: x.retries,
        };
      }),
      annotated: Object.keys(annotated).map(function (id) {
        var a = annotated[id];
        return {
          id: Number(id),
          state: a.state,
          frames: a.frames,
          drawn: a.drawn,
          dropped: a.dropped,
          fps: a.fps(),
          failures: a.failures,
          lastError: a.lastError,
        };
      }),
      annotatedFallbackPending: Object.keys(pendingFallback).map(Number),
      // cameras whose annotated view failed 3 times and fell back to the MSE live view
      annotatedFallback: Object.keys(annotatedFallback).map(function (id) {
        return {
          id: Number(id),
          at: annotatedFallback[id].at,
          reason: annotatedFallback[id].reason,
        };
      }),
      resolution: window.innerWidth + 'x' + window.innerHeight,
      fps: fps.value,
      latencyMs: state.latencyMs,
    });
  }

  setInterval(function () {
    var secs = (state.config && state.config.heartbeatSeconds) || 15;
    if (Date.now() - (heartbeat.last || 0) >= secs * 1000 - 50) {
      heartbeat.last = Date.now();
      heartbeat();
    }
  }, 1000);

  setInterval(function () {
    state.lastPing = Date.now();
    send({ type: 'ping' });
  }, 10000);

  // ------------------------------------------------------------------ debug overlay
  var fps = { value: null, frames: 0, last: performance.now() };
  (function loop(now) {
    fps.frames++;
    if (now - fps.last >= 1000) {
      fps.value = Math.round((fps.frames * 1000) / (now - fps.last));
      fps.frames = 0;
      fps.last = now;
    }
    requestAnimationFrame(loop);
  })(performance.now());

  /** Chromium-only (performance.memory); other browsers show "n/d". */
  function memoryText() {
    var m = window.performance && performance.memory;
    if (!m) return 'n/d';
    var mb = function (b) {
      return Math.round(b / 1048576) + ' MB';
    };
    return (
      mb(m.usedJSHeapSize) +
      ' / ' +
      mb(m.totalJSHeapSize) +
      ' (límite ' +
      mb(m.jsHeapSizeLimit) +
      ')'
    );
  }

  if (DEBUG) {
    var dbg = $('#debug');
    dbg.classList.remove('hidden');
    setInterval(function () {
      var lines = [
        'VigiCast player ' + VERSION,
        'WS: ' +
          state.wsState +
          (state.latencyMs != null ? '  RTT ' + state.latencyMs + ' ms' : ''),
        'FPS: ' + fps.value,
        'Pantalla: ' +
          (state.config ? state.config.screen.name + ' (#' + state.config.screen.id + ')' : '—'),
        'Item: ' +
          (ads.current ? ads.current.kind + ' ' + ads.current.url : '—') +
          (ads.paused ? ' [pausa]' : ''),
        'Playlist: ' + ads.items.length + ' items',
        'Cámara: ' +
          (state.showing
            ? state.showing.mode +
              ' ' +
              state.showing.cameras
                .map(function (c) {
                  return c.name;
                })
                .join(', ')
            : '—'),
        'Streams: ' +
          (Object.keys(streams)
            .map(function (id) {
              return id + ':' + streams[id].describe() + (streams[id].prewarm ? ' (prewarm)' : '');
            })
            .join('  ') || '—'),
        'MJPEG: ' +
          (Object.keys(annotated)
            .map(function (id) {
              var x = annotated[id];
              return (
                id +
                ':' +
                x.state +
                ' ' +
                x.fps() +
                ' fps (5 s) · ' +
                x.drawn +
                '/' +
                x.frames +
                ' dibujados/recibidos · ' +
                x.dropped +
                ' desc.' +
                (x.lastError && x.state !== 'playing' ? ' err="' + x.lastError + '"' : '')
              );
            })
            .join('  ') || '—') +
          (Object.keys(pendingFallback).length
            ? '  esperando vivo para fallback: ' + Object.keys(pendingFallback).join(',')
            : '') +
          (Object.keys(annotatedFallback).length
            ? '  fallback→live: ' + Object.keys(annotatedFallback).join(',')
            : ''),
        'Memoria JS: ' + memoryText(),
        'SW: ' + (navigator.serviceWorker && navigator.serviceWorker.controller ? 'activo' : 'no'),
      ];
      dbg.textContent = lines.join('\n');
    }, 500);
  }

  // ------------------------------------------------------------------ boot
  document.addEventListener('contextmenu', function (e) {
    e.preventDefault();
  });
  applyI18n();
  // offline start: play the last known config until the server answers
  var cached = store.get(CONFIG_KEY);
  if (cached && getToken()) {
    try {
      applyConfig(JSON.parse(cached), true);
    } catch (e) {
      /* ignore */
    }
  }
  connect();
})();
