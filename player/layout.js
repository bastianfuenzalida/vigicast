/* global module */
/*
 * VigiCast — camera image layout (single source of truth).
 * Used by the player (<video>, annotated <canvas>, future "live_ai" overlay), by the admin
 * preview and by the core tests. Plain ES5, no dependencies.
 *
 * Fit modes:
 *   contain  whole image, bars where the aspect differs
 *   cover    fill the frame, cropping the overflowing edges (default)
 *   fill     stretch to the frame (distorts)
 *   adapt    PiP only: the frame takes the camera's real aspect (no bars, no crop); the
 *            configured size applies to the frame's longer side. Elsewhere behaves as contain.
 */
(function (root) {
  'use strict';

  var FITS = ['contain', 'cover', 'fill', 'adapt'];
  var DEFAULT_ASPECT = 16 / 9;
  /** PiP margins, as fractions of the screen (bottom leaves room for the banner). */
  var MARGIN = { left: 0.02, right: 0.02, top: 0.03, bottom: 0.12 };
  var MAX_PIP_HEIGHT = 0.85;

  function normFit(fit) {
    return FITS.indexOf(fit) >= 0 ? fit : 'cover';
  }

  function aspectOf(w, h) {
    return w > 0 && h > 0 ? w / h : DEFAULT_ASPECT;
  }

  /** CSS object-fit for <video>/<canvas>. In "adapt" the frame already has the image aspect. */
  function objectFit(fit, isPip) {
    fit = normFit(fit);
    if (fit === 'adapt') return isPip ? 'fill' : 'contain';
    return fit;
  }

  /**
   * Where a srcW×srcH image is drawn inside a frameW×frameH frame (frame coordinates).
   * With "cover" the rect is larger than the frame (x/y negative = cropped part).
   * Returns { x, y, w, h, sx, sy } where sx/sy scale source pixels to frame pixels.
   */
  function contentRect(fit, frameW, frameH, srcW, srcH, isPip) {
    var f = objectFit(fit, isPip);
    if (!(srcW > 0 && srcH > 0)) {
      srcW = frameW;
      srcH = frameH;
    }
    var sx, sy;
    if (f === 'fill') {
      sx = frameW / srcW;
      sy = frameH / srcH;
    } else {
      var s =
        f === 'cover'
          ? Math.max(frameW / srcW, frameH / srcH)
          : Math.min(frameW / srcW, frameH / srcH);
      sx = sy = s;
    }
    var w = srcW * sx;
    var h = srcH * sy;
    return { x: (frameW - w) / 2, y: (frameH - h) / 2, w: w, h: h, sx: sx, sy: sy };
  }

  /**
   * Maps a box in SOURCE pixels ({x, y, w, h}) to frame pixels using the same transform as the
   * image, clipped to the frame. Returns null when the box is entirely cropped out (cover).
   */
  function mapBox(box, rect, frameW, frameH) {
    var x1 = rect.x + box.x * rect.sx;
    var y1 = rect.y + box.y * rect.sy;
    var x2 = x1 + box.w * rect.sx;
    var y2 = y1 + box.h * rect.sy;
    var cx1 = Math.max(0, x1);
    var cy1 = Math.max(0, y1);
    var cx2 = Math.min(frameW, x2);
    var cy2 = Math.min(frameH, y2);
    if (cx2 <= cx1 || cy2 <= cy1) return null;
    return { x: cx1, y: cy1, w: cx2 - cx1, h: cy2 - cy1 };
  }

  /**
   * PiP frame on a screenW×screenH screen, in pixels.
   * sizePct: % of the screen width. Fixed frames are 16:9 with width = sizePct; in "adapt" the
   * frame takes the camera aspect and sizePct applies to its longer side.
   */
  function pipFrame(position, sizePct, screenW, screenH, fit, srcW, srcH) {
    var long = (Math.max(5, Math.min(100, sizePct || 35)) / 100) * screenW;
    var aspect = normFit(fit) === 'adapt' ? aspectOf(srcW, srcH) : DEFAULT_ASPECT;
    var w, h;
    if (aspect >= 1) {
      w = long;
      h = long / aspect;
    } else {
      h = long;
      w = long * aspect;
    }
    var maxH = screenH * MAX_PIP_HEIGHT;
    if (h > maxH) {
      w = w * (maxH / h);
      h = maxH;
    }
    var left = position === 'tl' || position === 'bl';
    var top = position === 'tl' || position === 'tr';
    var x = left ? screenW * MARGIN.left : screenW - screenW * MARGIN.right - w;
    var y = top ? screenH * MARGIN.top : screenH - screenH * MARGIN.bottom - h;
    return { x: x, y: y, w: w, h: h };
  }

  var api = {
    FITS: FITS,
    DEFAULT_ASPECT: DEFAULT_ASPECT,
    normFit: normFit,
    objectFit: objectFit,
    contentRect: contentRect,
    mapBox: mapBox,
    pipFrame: pipFrame,
  };
  root.VigiLayout = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
