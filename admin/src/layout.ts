// Same layout math the TV uses (player/layout.js attaches itself to globalThis.VigiLayout).
import '../../player/layout.js';

export type Fit = 'contain' | 'cover' | 'fill' | 'adapt';
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface ContentRect extends Rect {
  sx: number;
  sy: number;
}

interface VigiLayoutApi {
  normFit(fit: string): Fit;
  objectFit(fit: string, isPip: boolean): string;
  contentRect(
    fit: string,
    fw: number,
    fh: number,
    sw: number,
    sh: number,
    isPip?: boolean,
  ): ContentRect;
  mapBox(box: Rect, rect: ContentRect, fw: number, fh: number): Rect | null;
  pipFrame(
    pos: string,
    size: number,
    sw: number,
    sh: number,
    fit: string,
    srcW?: number,
    srcH?: number,
  ): Rect;
}

export const layout = (globalThis as unknown as { VigiLayout: VigiLayoutApi }).VigiLayout;
