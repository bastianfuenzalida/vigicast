import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

// Same file the player and the admin preview use.
const require = createRequire(import.meta.url);
const L = require('../../player/layout.js') as {
  objectFit(fit: string, isPip: boolean): string;
  contentRect(
    fit: string,
    fw: number,
    fh: number,
    sw: number,
    sh: number,
    isPip?: boolean,
  ): { x: number; y: number; w: number; h: number; sx: number; sy: number };
  mapBox(
    box: { x: number; y: number; w: number; h: number },
    rect: { x: number; y: number; w: number; h: number; sx: number; sy: number },
    fw: number,
    fh: number,
  ): { x: number; y: number; w: number; h: number } | null;
  pipFrame(
    pos: string,
    size: number,
    sw: number,
    sh: number,
    fit: string,
    srcW?: number,
    srcH?: number,
  ): { x: number; y: number; w: number; h: number };
};

const round = (r: Record<string, number> | null) =>
  r && Object.fromEntries(Object.entries(r).map(([k, v]) => [k, Math.round(v * 100) / 100]));

const SOURCES = {
  '16:9': [1920, 1080],
  '4:3': [640, 480],
  '704x480': [704, 480],
} as const;

describe('contentRect en un marco 16:9 (1920×1080)', () => {
  it('contain: imagen completa con barras', () => {
    expect(round(L.contentRect('contain', 1920, 1080, ...SOURCES['16:9']))).toEqual({
      x: 0,
      y: 0,
      w: 1920,
      h: 1080,
      sx: 1,
      sy: 1,
    });
    expect(round(L.contentRect('contain', 1920, 1080, ...SOURCES['4:3']))).toEqual({
      x: 240,
      y: 0,
      w: 1440,
      h: 1080,
      sx: 2.25,
      sy: 2.25,
    });
    // 704×480 (aspect 1.467) → height-bound: scale 2.25, width 1584, bars of 168 px each side
    expect(round(L.contentRect('contain', 1920, 1080, ...SOURCES['704x480']))).toEqual({
      x: 168,
      y: 0,
      w: 1584,
      h: 1080,
      sx: 2.25,
      sy: 2.25,
    });
  });

  it('cover: llena el marco recortando (offset negativo = parte recortada)', () => {
    expect(round(L.contentRect('cover', 1920, 1080, ...SOURCES['16:9']))).toEqual({
      x: 0,
      y: 0,
      w: 1920,
      h: 1080,
      sx: 1,
      sy: 1,
    });
    expect(round(L.contentRect('cover', 1920, 1080, ...SOURCES['4:3']))).toEqual({
      x: 0,
      y: -180,
      w: 1920,
      h: 1440,
      sx: 3,
      sy: 3,
    });
    // 704×480 → width-bound: scale 2.7273, height 1309.09, cropped 114.55 px top and bottom
    expect(round(L.contentRect('cover', 1920, 1080, ...SOURCES['704x480']))).toEqual({
      x: 0,
      y: -114.55,
      w: 1920,
      h: 1309.09,
      sx: 2.73,
      sy: 2.73,
    });
  });

  it('fill: estira (escala distinta por eje)', () => {
    expect(round(L.contentRect('fill', 1920, 1080, ...SOURCES['4:3']))).toEqual({
      x: 0,
      y: 0,
      w: 1920,
      h: 1080,
      sx: 3,
      sy: 2.25,
    });
    expect(round(L.contentRect('fill', 1920, 1080, ...SOURCES['704x480']))).toEqual({
      x: 0,
      y: 0,
      w: 1920,
      h: 1080,
      sx: 2.73,
      sy: 2.25,
    });
  });

  it('adapt: en PiP el marco ya tiene la proporción (equivale a fill); fuera de PiP es contain', () => {
    expect(L.objectFit('adapt', true)).toBe('fill');
    expect(L.objectFit('adapt', false)).toBe('contain');
    // frame built with the camera aspect → no bars, no crop, uniform scale
    expect(round(L.contentRect('adapt', 660, 450, ...SOURCES['704x480'], true))).toEqual({
      x: 0,
      y: 0,
      w: 660,
      h: 450,
      sx: 0.94,
      sy: 0.94,
    });
    expect(round(L.contentRect('adapt', 1920, 1080, ...SOURCES['4:3'], false))).toEqual({
      x: 240,
      y: 0,
      w: 1440,
      h: 1080,
      sx: 2.25,
      sy: 2.25,
    });
  });
});

describe('mapBox: las cajas siguen la misma transformación que la imagen', () => {
  it('cover 4:3 → desplaza por el recorte y escala ×3', () => {
    const rect = L.contentRect('cover', 1920, 1080, 640, 480);
    // a person at source (100,200) 50×100 → frame (300, 600-180=420) 150×300
    expect(round(L.mapBox({ x: 100, y: 200, w: 50, h: 100 }, rect, 1920, 1080))).toEqual({
      x: 300,
      y: 420,
      w: 150,
      h: 300,
    });
    // a box in the cropped top band is clipped / dropped
    expect(L.mapBox({ x: 10, y: 0, w: 20, h: 40 }, rect, 1920, 1080)).toBeNull();
    expect(round(L.mapBox({ x: 10, y: 40, w: 20, h: 40 }, rect, 1920, 1080))).toEqual({
      x: 30,
      y: 0,
      w: 60,
      h: 60,
    });
  });

  it('contain 704×480 → offset por las barras laterales', () => {
    const rect = L.contentRect('contain', 1920, 1080, 704, 480);
    expect(round(L.mapBox({ x: 0, y: 0, w: 704, h: 480 }, rect, 1920, 1080))).toEqual({
      x: 168,
      y: 0,
      w: 1584,
      h: 1080,
    });
  });
});

describe('pipFrame en pantalla 1920×1080 (35 %)', () => {
  it('marco fijo 16:9 en las cuatro esquinas, respetando márgenes', () => {
    expect(round(L.pipFrame('br', 35, 1920, 1080, 'cover'))).toEqual({
      x: 1209.6,
      y: 572.4,
      w: 672,
      h: 378,
    });
    expect(round(L.pipFrame('tl', 35, 1920, 1080, 'contain'))).toEqual({
      x: 38.4,
      y: 32.4,
      w: 672,
      h: 378,
    });
    expect(round(L.pipFrame('tr', 35, 1920, 1080, 'fill'))).toEqual({
      x: 1209.6,
      y: 32.4,
      w: 672,
      h: 378,
    });
    expect(round(L.pipFrame('bl', 35, 1920, 1080, 'cover'))).toEqual({
      x: 38.4,
      y: 572.4,
      w: 672,
      h: 378,
    });
  });

  it('adapt: el marco toma la proporción de la cámara; el tamaño va al lado mayor', () => {
    expect(round(L.pipFrame('br', 35, 1920, 1080, 'adapt', ...SOURCES['16:9']))).toEqual({
      x: 1209.6,
      y: 572.4,
      w: 672,
      h: 378,
    });
    expect(round(L.pipFrame('br', 35, 1920, 1080, 'adapt', ...SOURCES['4:3']))).toEqual({
      x: 1209.6,
      y: 446.4,
      w: 672,
      h: 504,
    });
    expect(round(L.pipFrame('br', 35, 1920, 1080, 'adapt', ...SOURCES['704x480']))).toEqual({
      x: 1209.6,
      y: 492.22,
      w: 672,
      h: 458.18,
    });
    // portrait camera (9:16): the longer side is the height
    expect(round(L.pipFrame('tl', 35, 1920, 1080, 'adapt', 1080, 1920))).toEqual({
      x: 38.4,
      y: 32.4,
      w: 378,
      h: 672,
    });
  });

  it('adapt sin resolución conocida usa 16:9; nunca supera el 85 % del alto', () => {
    expect(round(L.pipFrame('br', 35, 1920, 1080, 'adapt'))).toEqual({
      x: 1209.6,
      y: 572.4,
      w: 672,
      h: 378,
    });
    const big = L.pipFrame('tl', 70, 1920, 1080, 'adapt', 1080, 1920);
    expect(big.h).toBeCloseTo(918);
    expect(big.w / big.h).toBeCloseTo(1080 / 1920);
  });
});
