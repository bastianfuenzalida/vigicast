import { layout, type Fit } from '../layout';

const TV_W = 320;
const TV_H = 180;

/**
 * Miniature of the TV (16:9) showing where the camera frame goes and how the camera image
 * fills it — computed with the same player/layout.js the TV uses. The circle and the grid
 * make cropping (cover) and distortion (fill) visible.
 */
export function FitPreview({
  mode,
  pipPosition,
  pipSize,
  fit,
  camW,
  camH,
}: {
  mode: 'full' | 'pip' | 'split';
  pipPosition: string;
  pipSize: number;
  fit: Fit;
  camW: number;
  camH: number;
}) {
  const isPip = mode === 'pip';
  const frame = isPip
    ? layout.pipFrame(pipPosition, pipSize, TV_W, TV_H, fit, camW, camH)
    : { x: 0, y: 0, w: TV_W, h: TV_H };
  const img = layout.contentRect(fit, frame.w, frame.h, camW, camH, isPip);
  // a circle of diameter 40 % of the source height, centred in the source image
  const d = camH * 0.4;
  const circle = {
    left: img.x + (camW / 2 - d / 2) * img.sx,
    top: img.y + (camH / 2 - d / 2) * img.sy,
    width: d * img.sx,
    height: d * img.sy,
  };
  return (
    <div
      className="relative overflow-hidden rounded-md bg-gradient-to-br from-amber-200 to-rose-300"
      style={{ width: TV_W, height: TV_H }}
    >
      <div className="absolute inset-0 flex items-center justify-center text-xs font-semibold text-rose-900/40">
        AD
      </div>
      <div
        className={`absolute overflow-hidden bg-black ${isPip ? 'rounded border-2 border-brand' : ''}`}
        style={{ left: frame.x, top: frame.y, width: frame.w, height: frame.h }}
      >
        <div
          className="absolute"
          style={{
            left: img.x,
            top: img.y,
            width: img.w,
            height: img.h,
            backgroundColor: '#334155',
            backgroundImage:
              'linear-gradient(rgba(255,255,255,.18) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,.18) 1px, transparent 1px)',
            backgroundSize: `${img.w / 8}px ${img.h / 6}px`,
          }}
        />
        <div
          className="absolute rounded-full border-2 border-emerald-400 bg-emerald-400/30"
          style={circle}
        />
      </div>
      <div className="absolute right-1 bottom-1 rounded bg-black/50 px-1 text-[10px] text-white">
        {camW}×{camH}
      </div>
    </div>
  );
}
