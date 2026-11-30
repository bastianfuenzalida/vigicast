import { and, asc, eq } from 'drizzle-orm';
import type { DB } from '../db/client.js';
import {
  cameras,
  motionMasks,
  recorders,
  zones,
  type StreamKind,
  ruleSources,
  rules,
} from '../db/schema.js';
import type { SecretBox } from '../lib/crypto.js';
import { maskUrl } from '../lib/crypto.js';
import { badRequest, notFound } from '../lib/errors.js';
import type { Ffmpeg } from '../lib/ffmpeg.js';
import { buildRtspUrl, getDriver, RTSP_TEMPLATES, type RecorderConn } from '../recorders/index.js';
import { detStreamKey } from '../frigate/generator.js';

export type CameraRow = typeof cameras.$inferSelect;
export type RecorderRow = typeof recorders.$inferSelect;

export interface CameraUrls {
  main: string;
  sub: string;
  detect: string;
  view: string;
}

export function recorderConn(rec: RecorderRow, secrets: SecretBox): RecorderConn {
  return {
    brand: rec.brand,
    host: rec.host,
    rtspPort: rec.rtspPort,
    httpPort: rec.httpPort,
    useHttps: rec.useHttps,
    username: rec.username,
    password: secrets.decryptOpt(rec.passwordEnc),
    rtspTemplate: rec.rtspTemplate,
  };
}

export class CameraService {
  private snapshotCache = new Map<number, { at: number; jpeg: Buffer }>();

  constructor(
    private readonly db: DB,
    private readonly secrets: SecretBox,
    private readonly ffmpeg: Ffmpeg,
    private readonly go2rtcUrl: string,
  ) {}

  list(): CameraRow[] {
    return this.db.select().from(cameras).orderBy(asc(cameras.sortOrder), asc(cameras.id)).all();
  }

  get(id: number): CameraRow {
    const cam = this.db.select().from(cameras).where(eq(cameras.id, id)).get();
    if (!cam) throw notFound('camera_not_found');
    return cam;
  }

  /** Resolves the real (credentialed) RTSP URLs of a camera. Never send these to clients. */
  resolveUrls(cam: CameraRow, recorderCache?: Map<number, RecorderRow>): CameraUrls {
    let main = '';
    let sub = '';
    if (cam.sourceType === 'recorder') {
      if (!cam.recorderId || !cam.channel) throw badRequest('camera_missing_channel');
      const rec =
        recorderCache?.get(cam.recorderId) ??
        this.db.select().from(recorders).where(eq(recorders.id, cam.recorderId)).get();
      if (!rec) throw badRequest('recorder_not_found');
      const template =
        rec.rtspTemplate || RTSP_TEMPLATES[rec.brand] || getDriver(rec.brand).defaultRtspTemplate;
      if (!template) throw badRequest('recorder_missing_template');
      const conn = recorderConn(rec, this.secrets);
      main = buildRtspUrl(template, conn, cam.channel, 'main');
      sub = buildRtspUrl(template, conn, cam.channel, 'sub');
    } else {
      main = this.secrets.decryptOpt(cam.rtspMainEnc);
      sub = this.secrets.decryptOpt(cam.rtspSubEnc) || main;
      if (!main) throw badRequest('camera_missing_url');
    }
    const pick = (k: StreamKind) => (k === 'main' ? main : sub);
    return { main, sub, detect: pick(cam.detectStream), view: pick(cam.viewStream) };
  }

  maskedUrls(cam: CameraRow): Partial<CameraUrls> {
    try {
      const u = this.resolveUrls(cam);
      return {
        main: maskUrl(u.main),
        sub: maskUrl(u.sub),
        detect: maskUrl(u.detect),
        view: maskUrl(u.view),
      };
    } catch {
      return {};
    }
  }

  zonesOf(cameraId: number) {
    return this.db
      .select()
      .from(zones)
      .where(eq(zones.cameraId, cameraId))
      .orderBy(asc(zones.id))
      .all();
  }

  masksOf(cameraId: number) {
    return this.db
      .select()
      .from(motionMasks)
      .where(eq(motionMasks.cameraId, cameraId))
      .orderBy(asc(motionMasks.id))
      .all();
  }

  /**
   * JPEG snapshot. Tries go2rtc (fast, when Frigate already has the stream) and falls back
   * to ffmpeg directly against the camera.
   */
  async snapshot(cameraId: number, maxAgeMs = 3000): Promise<Buffer> {
    const cached = this.snapshotCache.get(cameraId);
    if (cached && Date.now() - cached.at < maxAgeMs) return cached.jpeg;
    const cam = this.get(cameraId);
    let jpeg: Buffer | null = null;
    try {
      const res = await fetch(`${this.go2rtcUrl}/api/frame.jpeg?src=${detStreamKey(cam.id)}`, {
        signal: AbortSignal.timeout(4000),
      });
      if (res.ok && res.headers.get('content-type')?.includes('image'))
        jpeg = Buffer.from(await res.arrayBuffer());
    } catch {
      /* fall back to ffmpeg */
    }
    if (!jpeg) jpeg = await this.ffmpeg.snapshot(this.resolveUrls(cam).detect);
    this.snapshotCache.set(cameraId, { at: Date.now(), jpeg });
    return jpeg;
  }

  /** Cameras shown with viewMode "annotated" by at least one ENABLED rule. */
  annotatedInUseIds(): Set<number> {
    const rows = this.db
      .select({ cameraId: ruleSources.cameraId })
      .from(ruleSources)
      .innerJoin(
        rules,
        and(
          eq(rules.id, ruleSources.ruleId),
          eq(rules.enabled, true),
          eq(rules.viewMode, 'annotated'),
        ),
      )
      .all();
    return new Set(rows.map((r) => r.cameraId));
  }

  saveViewSize(cameraId: number, width: number, height: number) {
    this.db
      .update(cameras)
      .set({ viewWidth: width, viewHeight: height, updatedAt: Date.now() })
      .where(eq(cameras.id, cameraId))
      .run();
  }

  saveDetectSize(cameraId: number, width: number, height: number) {
    this.db
      .update(cameras)
      .set({ detectWidth: width, detectHeight: height, updatedAt: Date.now() })
      .where(eq(cameras.id, cameraId))
      .run();
  }

  probe(cam: CameraRow, stream: StreamKind) {
    const urls = this.resolveUrls(cam);
    return this.ffmpeg.probe(stream === 'main' ? urls.main : urls.sub);
  }
}
