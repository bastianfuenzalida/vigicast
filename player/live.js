/* VigiCast — live camera stream over go2rtc's WebSocket MSE protocol (proxied by core at /live/{id}). */
(function () {
  'use strict';

  var CODECS = [
    'avc1.640029',
    'avc1.64002A',
    'avc1.640033',
    'avc1.4D401F',
    'avc1.42E01E',
    'hvc1.1.6.L153.B0',
    'mp4a.40.2',
    'mp4a.40.5',
    'flac',
    'opus',
  ];

  function supportedCodecs() {
    if (!window.MediaSource) return '';
    return CODECS.filter(function (c) {
      return MediaSource.isTypeSupported('video/mp4; codecs="' + c + '"');
    }).join(',');
  }

  function wsUrl(path) {
    return (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + path;
  }

  /**
   * @param {object} opts { cameraId, name, liveUrl, token, onState(state) }
   * state: idle | connecting | playing | error
   */
  function LiveStream(opts) {
    this.opts = opts;
    this.state = 'idle';
    this.wanted = false;
    this.retry = 0;
    this.queue = [];
    this.lastDataAt = 0;
    this.ws = null;
    this.ms = null;
    this.sb = null;
    this.timer = null;

    var tile = document.createElement('div');
    tile.className = 'tile';
    tile.dataset.camera = String(opts.cameraId);
    var video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.setAttribute('playsinline', '');
    video.disablePictureInPicture = true;
    var label = document.createElement('div');
    label.className = 'label';
    label.textContent = opts.name || '';
    var st = document.createElement('div');
    st.className = 'live-state';
    tile.appendChild(video);
    tile.appendChild(label);
    tile.appendChild(st);
    this.tile = tile;
    this.video = video;
    this.stateEl = st;

    var self = this;
    this.watchdog = setInterval(function () {
      self.checkHealth();
    }, 3000);
  }

  LiveStream.prototype.setName = function (name) {
    this.opts.name = name;
    this.tile.querySelector('.label').textContent = name || '';
  };

  LiveStream.prototype.setState = function (s, text) {
    this.state = s;
    this.tile.classList.toggle('playing', s === 'playing');
    this.stateEl.textContent = text || (s === 'connecting' ? '…' : s === 'error' ? '⚠' : '');
    if (this.opts.onState) this.opts.onState(s);
  };

  LiveStream.prototype.start = function () {
    this.wanted = true;
    if (this.state === 'idle' || this.state === 'error') this.connect();
  };

  LiveStream.prototype.stop = function () {
    this.wanted = false;
    clearTimeout(this.timer);
    this.teardown();
    this.setState('idle');
  };

  LiveStream.prototype.destroy = function () {
    this.stop();
    clearInterval(this.watchdog);
    if (this.tile.parentNode) this.tile.parentNode.removeChild(this.tile);
  };

  LiveStream.prototype.teardown = function () {
    if (this.ws) {
      this.ws.onclose = this.ws.onmessage = this.ws.onerror = null;
      try {
        this.ws.close();
      } catch (e) {
        /* ignore */
      }
    }
    this.ws = null;
    this.sb = null;
    this.queue = [];
    if (this.ms) {
      try {
        if (this.ms.readyState === 'open') this.ms.endOfStream();
      } catch (e) {
        /* ignore */
      }
    }
    this.ms = null;
    try {
      this.video.removeAttribute('src');
      this.video.load();
    } catch (e) {
      /* ignore */
    }
  };

  LiveStream.prototype.scheduleReconnect = function () {
    var self = this;
    this.teardown();
    if (!this.wanted) return;
    this.setState('error');
    var delay = Math.min(15000, 1000 * Math.pow(2, this.retry++));
    clearTimeout(this.timer);
    this.timer = setTimeout(function () {
      if (self.wanted) self.connect();
    }, delay);
  };

  LiveStream.prototype.connect = function () {
    var self = this;
    this.teardown();
    if (!window.MediaSource) {
      this.setState('error', 'MSE no soportado');
      return;
    }
    this.setState('connecting');
    this.lastDataAt = Date.now();
    var ms = new MediaSource();
    this.ms = ms;
    ms.addEventListener(
      'sourceopen',
      function () {
        if (self.ms !== ms) return;
        var q = self.opts.token ? '?token=' + encodeURIComponent(self.opts.token) : '';
        var ws = new WebSocket(wsUrl(self.opts.liveUrl + q));
        ws.binaryType = 'arraybuffer';
        self.ws = ws;
        ws.onopen = function () {
          ws.send(JSON.stringify({ type: 'mse', value: supportedCodecs() }));
        };
        ws.onmessage = function (ev) {
          self.lastDataAt = Date.now();
          if (typeof ev.data === 'string') self.onText(ev.data);
          else self.onBinary(ev.data);
        };
        ws.onerror = function () {
          /* onclose follows */
        };
        ws.onclose = function () {
          if (self.ws === ws) self.scheduleReconnect();
        };
      },
      { once: true },
    );
    this.video.src = URL.createObjectURL(ms);
  };

  LiveStream.prototype.onText = function (text) {
    var msg;
    try {
      msg = JSON.parse(text);
    } catch (e) {
      return;
    }
    if (msg.type === 'mse') {
      try {
        var sb = this.ms.addSourceBuffer(msg.value);
        sb.mode = 'segments';
        var self = this;
        sb.addEventListener('updateend', function () {
          self.onUpdateEnd();
        });
        this.sb = sb;
      } catch (e) {
        this.setState('error', 'codec');
        this.scheduleReconnect();
      }
    } else if (msg.type === 'error') {
      this.setState('error', String(msg.value || 'error').slice(0, 80));
      this.scheduleReconnect();
    }
  };

  LiveStream.prototype.onBinary = function (data) {
    if (!this.sb) return;
    this.queue.push(new Uint8Array(data));
    this.flush();
  };

  LiveStream.prototype.flush = function () {
    var sb = this.sb;
    if (!sb || sb.updating || this.queue.length === 0) return;
    var total = 0,
      i;
    for (i = 0; i < this.queue.length; i++) total += this.queue[i].length;
    var buf = new Uint8Array(total),
      off = 0;
    for (i = 0; i < this.queue.length; i++) {
      buf.set(this.queue[i], off);
      off += this.queue[i].length;
    }
    this.queue = [];
    try {
      sb.appendBuffer(buf);
    } catch (e) {
      // QuotaExceeded or decode error: start over.
      this.scheduleReconnect();
    }
  };

  LiveStream.prototype.onUpdateEnd = function () {
    var sb = this.sb,
      v = this.video;
    if (!sb) return;
    var b = sb.buffered;
    if (b.length) {
      var end = b.end(b.length - 1);
      var start = b.start(0);
      // keep a short buffer: trim old data and stay close to the live edge
      if (!sb.updating && end - start > 20) {
        try {
          sb.remove(start, end - 10);
          return;
        } catch (e) {
          /* ignore */
        }
      }
      if (end - v.currentTime > 1.5 || v.currentTime < start)
        v.currentTime = Math.max(start, end - 0.3);
      if (v.paused) {
        var p = v.play();
        if (p && p.catch)
          p.catch(function () {
            /* ignore */
          });
      }
      if (this.state !== 'playing') {
        this.retry = 0;
        this.setState('playing');
      }
    }
    this.flush();
  };

  LiveStream.prototype.checkHealth = function () {
    if (!this.wanted) return;
    if (
      (this.state === 'playing' || this.state === 'connecting') &&
      Date.now() - this.lastDataAt > 10000
    ) {
      this.scheduleReconnect();
    }
  };

  // ------------------------------------------------------------------ annotated (MJPEG) view

  var STALL_MS = 10000;
  var MAX_FAILURES = 3;
  var MAX_BUFFER = 8 * 1024 * 1024;

  function indexOfMarker(buf, a, b, from) {
    for (var i = from || 0; i < buf.length - 1; i++) if (buf[i] === a && buf[i + 1] === b) return i;
    return -1;
  }

  /**
   * Frigate debug MJPEG (bounding boxes) proxied by core at /live-annotated/{id}.
   * Read with fetch() and split into JPEG frames (SOI FFD8 … EOI FFD9) so that every frame is
   * observable: if none arrives in 10 s the stream is reopened; after 3 failures onFallback()
   * lets the player switch to the MSE "live" view. Never pre-warmed (costs Frigate CPU).
   * @param {object} opts { cameraId, name, url, token, onState(state), onFallback(reason) }
   */
  function AnnotatedStream(opts) {
    this.opts = opts;
    this.state = 'idle';
    this.wanted = false;
    this.failures = 0;
    this.lastFrameAt = 0;
    this.frames = 0; // frames received
    this.dropped = 0; // frames skipped because the previous one was still decoding
    this.urlsAlive = 0; // object URLs not yet revoked (should stay ≤ 2)
    this.ctrl = null;
    this.reader = null;
    this.retryTimer = null;
    this.shownUrl = null; // object URL currently displayed
    this.pendingUrl = null; // object URL being decoded by the <img>

    var tile = document.createElement('div');
    tile.className = 'tile annotated';
    tile.dataset.camera = String(opts.cameraId);
    var img = document.createElement('img');
    img.alt = '';
    img.decoding = 'async';
    var label = document.createElement('div');
    label.className = 'label';
    label.textContent = opts.name || '';
    var st = document.createElement('div');
    st.className = 'live-state';
    tile.appendChild(img);
    tile.appendChild(label);
    tile.appendChild(st);
    this.tile = tile;
    this.img = img;
    this.stateEl = st;

    var self = this;
    // A frame is decoded: the previously shown one can be freed.
    img.onload = function () {
      if (!self.pendingUrl) return;
      self.revoke(self.shownUrl);
      self.shownUrl = self.pendingUrl;
      self.pendingUrl = null;
    };
    // Corrupt frame: free it and keep showing the previous one.
    img.onerror = function () {
      if (!self.pendingUrl) return;
      self.revoke(self.pendingUrl);
      self.pendingUrl = null;
    };
    this.watchdog = setInterval(function () {
      if (self.wanted && self.ctrl && Date.now() - self.lastFrameAt > STALL_MS) self.fail('stall');
    }, 2000);
  }

  AnnotatedStream.prototype.revoke = function (url) {
    if (!url) return;
    URL.revokeObjectURL(url);
    this.urlsAlive--;
  };

  /** Frees every object URL and blanks the image (on stop / hide / destroy). */
  AnnotatedStream.prototype.releaseFrames = function () {
    this.img.removeAttribute('src');
    this.revoke(this.pendingUrl);
    this.revoke(this.shownUrl);
    this.pendingUrl = null;
    this.shownUrl = null;
  };

  AnnotatedStream.prototype.setState = function (s, text) {
    this.state = s;
    this.tile.classList.toggle('playing', s === 'playing');
    this.stateEl.textContent = text || (s === 'connecting' ? '…' : s === 'error' ? '⚠' : '');
    if (this.opts.onState) this.opts.onState(s);
  };

  AnnotatedStream.prototype.setName = function (name) {
    this.opts.name = name;
    this.tile.querySelector('.label').textContent = name || '';
  };

  AnnotatedStream.prototype.start = function () {
    this.wanted = true;
    if (!this.ctrl && !this.retryTimer) this.connect();
  };

  /** Cancels the body reader and aborts the fetch (closes the connection to core/Frigate). */
  AnnotatedStream.prototype.abort = function () {
    if (this.reader) {
      var r = this.reader;
      this.reader = null;
      try {
        r.cancel().catch(function () {});
      } catch (e) {
        /* ignore */
      }
    }
    if (this.ctrl) {
      var c = this.ctrl;
      this.ctrl = null;
      try {
        c.abort();
      } catch (e) {
        /* ignore */
      }
    }
  };

  AnnotatedStream.prototype.stop = function () {
    this.wanted = false;
    clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.abort();
    this.releaseFrames();
    this.setState('idle');
  };

  AnnotatedStream.prototype.destroy = function () {
    this.stop();
    clearInterval(this.watchdog);
    if (this.tile.parentNode) this.tile.parentNode.removeChild(this.tile);
  };

  AnnotatedStream.prototype.fail = function (reason) {
    this.abort();
    if (!this.wanted) return;
    this.failures++;
    this.lastError = reason;
    if (this.failures >= MAX_FAILURES) {
      this.stop();
      this.setState('error', reason);
      if (this.opts.onFallback) this.opts.onFallback(reason);
      return;
    }
    this.setState('error');
    var self = this;
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(function () {
      self.retryTimer = null;
      if (self.wanted) self.connect();
    }, 1000);
  };

  /**
   * At most two object URLs are alive: the one shown and the one decoding. If a frame arrives
   * while the previous is still decoding (slow device), it is dropped instead of queued.
   */
  AnnotatedStream.prototype.showFrame = function (bytes) {
    this.lastFrameAt = Date.now();
    this.frames++;
    if (this.pendingUrl) {
      this.dropped++;
    } else {
      this.pendingUrl = URL.createObjectURL(new Blob([bytes], { type: 'image/jpeg' }));
      this.urlsAlive++;
      this.img.src = this.pendingUrl;
    }
    if (this.state !== 'playing') {
      this.failures = 0;
      this.setState('playing');
    }
  };

  AnnotatedStream.prototype.connect = function () {
    var self = this;
    this.abort();
    if (!window.fetch || !window.ReadableStream) {
      this.failures = MAX_FAILURES - 1;
      this.fail('unsupported');
      return;
    }
    var ctrl = new AbortController();
    this.ctrl = ctrl;
    this.lastFrameAt = Date.now();
    this.setState('connecting');
    var q = this.opts.token ? '?token=' + encodeURIComponent(this.opts.token) : '';
    fetch(this.opts.url + q, { signal: ctrl.signal, credentials: 'same-origin', cache: 'no-store' })
      .then(function (res) {
        if (!res.ok || !res.body) throw new Error('HTTP ' + res.status);
        if (self.ctrl !== ctrl) return res.body && res.body.cancel();
        var reader = res.body.getReader();
        self.reader = reader;
        var buf = new Uint8Array(0);
        function pump() {
          return reader.read().then(function (r) {
            if (self.ctrl !== ctrl) return reader.cancel().catch(function () {});
            if (r.done) throw new Error('ended');
            var next = new Uint8Array(buf.length + r.value.length);
            next.set(buf, 0);
            next.set(r.value, buf.length);
            buf = next;
            for (;;) {
              var s = indexOfMarker(buf, 0xff, 0xd8, 0);
              if (s < 0) {
                buf = new Uint8Array(0);
                break;
              }
              var e = indexOfMarker(buf, 0xff, 0xd9, s + 2);
              if (e < 0) {
                if (s > 0) buf = buf.slice(s);
                break;
              }
              self.showFrame(buf.slice(s, e + 2));
              buf = buf.slice(e + 2);
            }
            if (buf.length > MAX_BUFFER) buf = new Uint8Array(0);
            return pump();
          });
        }
        return pump();
      })
      .catch(function (err) {
        if (self.ctrl !== ctrl) return; // aborted on purpose
        self.fail(String((err && err.message) || err).slice(0, 60));
      });
  };

  window.VigiLive = {
    LiveStream: LiveStream,
    AnnotatedStream: AnnotatedStream,
    supportedCodecs: supportedCodecs,
  };
})();
