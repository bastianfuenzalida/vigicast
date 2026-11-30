/* VigiCast player Service Worker: offline shell + media cache with HTTP Range support. */
'use strict';

var SHELL_CACHE = 'vc-shell-v2';
var MEDIA_CACHE = 'vc-media-v1';
var SHELL = ['./', './index.html', './player.js', './live.js', './layout.js', './player.css'];

self.addEventListener('install', function (e) {
  e.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then(function (c) {
        return c.addAll(SHELL);
      })
      .then(function () {
        return self.skipWaiting();
      }),
  );
});

self.addEventListener('activate', function (e) {
  e.waitUntil(
    caches
      .keys()
      .then(function (keys) {
        return Promise.all(
          keys
            .filter(function (k) {
              return k !== SHELL_CACHE && k !== MEDIA_CACHE;
            })
            .map(function (k) {
              return caches.delete(k);
            }),
        );
      })
      .then(function () {
        return self.clients.claim();
      }),
  );
});

function rangeResponse(resp, range) {
  return resp.blob().then(function (blob) {
    var size = blob.size;
    var m = /bytes=(\d*)-(\d*)/.exec(range || '');
    var start = 0,
      end = size - 1;
    if (m) {
      if (m[1] === '' && m[2] !== '') {
        start = Math.max(0, size - Number(m[2]));
      } else {
        start = Number(m[1] || 0);
        if (m[2] !== '') end = Math.min(Number(m[2]), size - 1);
      }
    }
    if (start >= size) {
      return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + size } });
    }
    return new Response(blob.slice(start, end + 1), {
      status: 206,
      statusText: 'Partial Content',
      headers: {
        'Content-Type': resp.headers.get('Content-Type') || 'application/octet-stream',
        'Content-Range': 'bytes ' + start + '-' + end + '/' + size,
        'Content-Length': String(end - start + 1),
        'Accept-Ranges': 'bytes',
      },
    });
  });
}

var inflight = {};
function cacheFull(url) {
  if (inflight[url]) return inflight[url];
  inflight[url] = caches
    .open(MEDIA_CACHE)
    .then(function (cache) {
      return cache.match(url).then(function (hit) {
        if (hit) return;
        return fetch(url, { credentials: 'same-origin' }).then(function (r) {
          if (r.ok && r.status === 200) return cache.put(url, r);
        });
      });
    })
    .catch(function () {
      /* retry next time */
    })
    .then(function () {
      delete inflight[url];
    });
  return inflight[url];
}

function handleMedia(req) {
  var url = new URL(req.url).pathname;
  return caches.open(MEDIA_CACHE).then(function (cache) {
    return cache.match(url).then(function (hit) {
      var range = req.headers.get('range');
      if (hit) return range ? rangeResponse(hit, range) : hit;
      cacheFull(url);
      return fetch(req);
    });
  });
}

self.addEventListener('fetch', function (e) {
  var req = e.request;
  if (req.method !== 'GET') return;
  var url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (url.pathname.indexOf('/media/files/') === 0) {
    e.respondWith(handleMedia(req));
    return;
  }

  if (url.pathname.indexOf('/player/') === 0 || url.pathname.indexOf('/branding/') === 0) {
    // network first so updates arrive, cache as offline fallback
    e.respondWith(
      fetch(req)
        .then(function (r) {
          if (r.ok) {
            var copy = r.clone();
            caches.open(SHELL_CACHE).then(function (c) {
              c.put(req, copy);
            });
          }
          return r;
        })
        .catch(function () {
          return caches.match(req, { ignoreSearch: true }).then(function (hit) {
            return hit || caches.match('./index.html');
          });
        }),
    );
  }
});

self.addEventListener('message', function (e) {
  var data = e.data || {};
  if (data.type !== 'cache-media' || !Array.isArray(data.urls)) return;
  var wanted = {};
  data.urls.forEach(function (u) {
    wanted[new URL(u, self.location.origin).pathname] = true;
  });
  e.waitUntil(
    caches
      .open(MEDIA_CACHE)
      .then(function (cache) {
        return cache.keys().then(function (keys) {
          // drop media no longer in the playlist
          return Promise.all(
            keys.map(function (k) {
              var p = new URL(k.url).pathname;
              return wanted[p] ? null : cache.delete(k);
            }),
          );
        });
      })
      .then(function () {
        // download sequentially to avoid saturating a small device
        return Object.keys(wanted).reduce(function (p, u) {
          return p.then(function () {
            return cacheFull(u);
          });
        }, Promise.resolve());
      }),
  );
});
