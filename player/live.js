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

  window.VigiLive = { LiveStream: LiveStream, supportedCodecs: supportedCodecs };
})();
