import { useEffect, useRef, useState } from 'react';

interface LiveStreamLike {
  tile: HTMLElement;
  start(): void;
  destroy(): void;
}
declare global {
  interface Window {
    VigiLive?: {
      LiveStream: new (o: {
        cameraId: number;
        name: string;
        liveUrl: string;
        onState?: (s: string) => void;
      }) => LiveStreamLike;
    };
  }
}

let loader: Promise<void> | null = null;
/** Reuses the player's go2rtc MSE client (served at /player/live.js). */
function loadLive(): Promise<void> {
  if (window.VigiLive) return Promise.resolve();
  if (!loader) {
    loader = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = '/player/live.js';
      s.onload = () => resolve();
      s.onerror = () => reject(new Error('live.js'));
      document.head.appendChild(s);
    });
  }
  return loader;
}

export function LivePreview({ cameraId, name }: { cameraId: number; name: string }) {
  const host = useRef<HTMLDivElement>(null);
  const [state, setState] = useState('connecting');
  useEffect(() => {
    let stream: LiveStreamLike | null = null;
    let cancelled = false;
    loadLive()
      .then(() => {
        if (cancelled || !host.current || !window.VigiLive) return;
        stream = new window.VigiLive.LiveStream({
          cameraId,
          name,
          liveUrl: `/live/${cameraId}`,
          onState: setState,
        });
        stream.tile.classList.add('on', 'playing-host');
        Object.assign(stream.tile.style, {
          position: 'relative',
          inset: 'auto',
          opacity: '1',
          width: '100%',
          aspectRatio: '16/9',
          background: '#000',
        });
        const v = stream.tile.querySelector('video');
        if (v) Object.assign(v.style, { width: '100%', height: '100%', objectFit: 'contain' });
        stream.tile
          .querySelectorAll<HTMLElement>('.label,.live-state')
          .forEach((el) => (el.style.display = 'none'));
        host.current.appendChild(stream.tile);
        stream.start();
      })
      .catch(() => setState('error'));
    return () => {
      cancelled = true;
      stream?.destroy();
    };
  }, [cameraId, name]);
  return (
    <div className="relative overflow-hidden rounded-lg bg-black">
      <div ref={host} />
      {state !== 'playing' && (
        <div className="absolute inset-0 flex items-center justify-center text-sm text-slate-300">
          {state === 'error' ? '⚠' : '…'}
        </div>
      )}
    </div>
  );
}
