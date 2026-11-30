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
    this.mseTimer = null;
    this.phase = 'idle'; // mediasource → ws → mse → data
    this.lastError = null;
    this.retries = 0; // total reconnects
    this.nextRetryAt = 0;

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
    clearTimeout(this.mseTimer);
    this.nextRetryAt = 0;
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

  /**
   * Records the real cause (shown in ?debug=1 and the heartbeat) and retries with exponential
   * backoff + jitter: 1, 2, 4, 8, 16, 30 s…
   */
  LiveStream.prototype.scheduleReconnect = function (reason) {
    var self = this;
    clearTimeout(this.mseTimer);
    this.teardown();
    if (reason) this.lastError = String(reason).slice(0, 120);
    if (!this.wanted) return;
    this.setState('error'); // the TV only shows ⚠; the cause is in ?debug=1 and the heartbeat
    var base = Math.min(30000, 1000 * Math.pow(2, this.retry++));
    var delay = Math.round(base * (0.8 + Math.random() * 0.4));
    this.retries++;
    this.nextRetryAt = Date.now() + delay;
    clearTimeout(this.timer);
    this.timer = setTimeout(function () {
      self.nextRetryAt = 0;
      if (self.wanted) self.connect();
    }, delay);
  };

  /** One-line diagnostic for ?debug=1. */
  LiveStream.prototype.describe = function () {
    var d = this.state;
    if (this.state === 'connecting') d += '[' + this.phase + ']';
    if (this.lastError && this.state !== 'playing') d += ' err="' + this.lastError + '"';
    if (this.retries) d += ' retries=' + this.retries;
    if (this.nextRetryAt)
      d += ' next=' + Math.max(0, Math.round((this.nextRetryAt - Date.now()) / 1000)) + 's';
    return d;
  };

  LiveStream.prototype.connect = function () {
    var self = this;
    this.teardown();
    if (!window.MediaSource) {
      this.setState('error', 'MSE no soportado');
      return;
    }
    this.phase = 'mediasource';
    this.setState('connecting');
    this.lastDataAt = Date.now();
    var ms = new MediaSource();
    this.ms = ms;
    var msUrl = URL.createObjectURL(ms);
    ms.addEventListener(
      'sourceopen',
      function () {
        URL.revokeObjectURL(msUrl); // attached: the URL is no longer needed
        if (self.ms !== ms) return;
        self.phase = 'ws';
        var q = self.opts.token ? '?token=' + encodeURIComponent(self.opts.token) : '';
        var ws = new WebSocket(wsUrl(self.opts.liveUrl + q));
        ws.binaryType = 'arraybuffer';
        self.ws = ws;
        ws.onopen = function () {
          self.phase = 'mse';
          ws.send(JSON.stringify({ type: 'mse', value: supportedCodecs() }));
          // go2rtc answers {type:"mse"} quickly once the camera stream is up
          clearTimeout(self.mseTimer);
          self.mseTimer = setTimeout(function () {
            if (self.ws === ws && !self.sb) self.scheduleReconnect('no_mse_reply_10s');
          }, 10000);
        };
        ws.onmessage = function (ev) {
          self.lastDataAt = Date.now();
          if (typeof ev.data === 'string') self.onText(ev.data);
          else self.onBinary(ev.data);
        };
        ws.onerror = function () {
          /* onclose follows */
        };
        ws.onclose = function (ev) {
          // core forwards the upstream cause in the close reason (e.g. "upstream_error ECONNREFUSED")
          if (self.ws === ws) {
            self.scheduleReconnect('ws_closed ' + ev.code + (ev.reason ? ' ' + ev.reason : ''));
          }
        };
      },
      { once: true },
    );
    this.video.src = msUrl;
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
        this.phase = 'data';
        clearTimeout(this.mseTimer);
      } catch (e) {
        this.scheduleReconnect('codec_unsupported ' + msg.value);
      }
    } else if (msg.type === 'error') {
      // go2rtc error text (e.g. codecs not matched / camera unreachable): keep it visible
      this.scheduleReconnect('go2rtc: ' + String(msg.value || 'error'));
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
      this.scheduleReconnect('append_failed ' + (e && e.name));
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
      this.scheduleReconnect(
        this.state === 'playing' ? 'stalled_10s' : 'no_data_10s (' + this.phase + ')',
      );
    }
  };

  // ------------------------------------------------------------------ annotated (MJPEG) view

  var STALL_MS = 10000;
  var MAX_FAILURES = 3;
  var MAX_BUFFER = 8 * 1024 * 1024;
  var FPS_WINDOW_MS = 5000;

  function indexOfMarker(buf, a, b, from) {
    for (var i = from || 0; i < buf.length - 1; i++) if (buf[i] === a && buf[i + 1] === b) return i;
    return -1;
  }

  /**
   * Frigate debug MJPEG (bounding boxes) proxied by core at /live-annotated/{id}.
   * Read with fetch() and split into JPEG frames (SOI FFD8 … EOI FFD9). Each frame is decoded
   * off the main thread with createImageBitmap() and drawn on a <canvas> only once decoded, so
   * the previous frame stays on screen meanwhile (no flicker, no object URLs). If a frame
   * arrives while the previous one is still decoding it is dropped.
   * Watchdog: no frame in 10 s → reopen; after 3 consecutive failures → onFallback(reason).
   * Never pre-warmed (costs Frigate CPU).
   * @param {object} opts { cameraId, name, url, token, onState(state), onFallback(reason) }
   */
  function AnnotatedStream(opts) {
    this.opts = opts;
    this.state = 'idle';
    this.wanted = false;
    this.failures = 0;
    this.lastFrameAt = 0;
    this.lastError = null;
    this.frames = 0; // frames received
    this.drawn = 0; // frames drawn
    this.dropped = 0; // frames skipped because the previous one was still decoding
    this.decodeErrors = 0;
    this.drawTimes = []; // timestamps of drawn frames (last FPS_WINDOW_MS)
    this.decoding = false;
    this.gen = 0; // bumped on stop: late decodes from a closed stream are discarded
    this.ctrl = null;
    this.reader = null;
    this.retryTimer = null;

    var tile = document.createElement('div');
    tile.className = 'tile annotated';
    tile.dataset.camera = String(opts.cameraId);
    var canvas = document.createElement('canvas');
    canvas.width = 0;
    canvas.height = 0;
    var label = document.createElement('div');
    label.className = 'label';
    label.textContent = opts.name || '';
    var st = document.createElement('div');
    st.className = 'live-state';
    tile.appendChild(canvas);
    tile.appendChild(label);
    tile.appendChild(st);
    this.tile = tile;
    this.canvas = canvas;
    this.ctx2d = canvas.getContext('2d', { alpha: false });
    this.stateEl = st;

    var self = this;
    this.watchdog = setInterval(function () {
      if (self.wanted && self.ctrl && Date.now() - self.lastFrameAt > STALL_MS) self.fail('stall');
    }, 2000);
  }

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

  /** Drawn frames per second over the last 5 s. */
  AnnotatedStream.prototype.fps = function () {
    var cutoff = Date.now() - FPS_WINDOW_MS;
    while (this.drawTimes.length && this.drawTimes[0] < cutoff) this.drawTimes.shift();
    return Math.round((this.drawTimes.length / (FPS_WINDOW_MS / 1000)) * 10) / 10;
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

  /** Clears the canvas and frees its backing store. */
  AnnotatedStream.prototype.clearCanvas = function () {
    this.gen++;
    this.decoding = false;
    this.canvas.width = 0;
    this.canvas.height = 0;
    this.drawTimes = [];
  };

  AnnotatedStream.prototype.stop = function () {
    this.wanted = false;
    clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.abort();
    this.clearCanvas();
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
    clearTimeout(this.retryTimer);
    this.retryTimer = null;
    if (this.failures >= MAX_FAILURES) {
      // keep the last frame on the canvas: the player decides when to switch views
      this.wanted = false;
      this.setState('error', reason);
      if (this.opts.onFallback) this.opts.onFallback(reason);
      return;
    }
    this.setState('error');
    var self = this;
    this.retryTimer = setTimeout(function () {
      self.retryTimer = null;
      if (self.wanted) self.connect();
    }, 1000);
  };

  AnnotatedStream.prototype.showFrame = function (bytes) {
    var self = this;
    this.lastFrameAt = Date.now();
    this.frames++;
    if (this.state !== 'playing') {
      this.failures = 0;
      this.setState('playing');
    }
    if (this.decoding) {
      this.dropped++;
      return;
    }
    this.decoding = true;
    var gen = this.gen;
    createImageBitmap(new Blob([bytes], { type: 'image/jpeg' })).then(
      function (bmp) {
        if (gen !== self.gen) {
          bmp.close();
          return; // stream closed while decoding
        }
        self.decoding = false;
        if (self.canvas.width !== bmp.width || self.canvas.height !== bmp.height) {
          self.canvas.width = bmp.width; // internal resolution = frame resolution
          self.canvas.height = bmp.height;
          if (self.opts.onFrameSize) self.opts.onFrameSize(bmp.width, bmp.height);
        }
        self.ctx2d.drawImage(bmp, 0, 0);
        bmp.close();
        self.drawn++;
        self.drawTimes.push(Date.now());
      },
      function () {
        if (gen === self.gen) self.decoding = false;
        self.decodeErrors++; // corrupt frame: the previous one stays on screen
      },
    );
  };

  AnnotatedStream.prototype.connect = function () {
    var self = this;
    this.abort();
    if (!window.fetch || !window.ReadableStream || !window.createImageBitmap) {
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
        if (self.ctrl !== ctrl) return res.body.cancel();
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
