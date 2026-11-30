import { and, asc, eq, inArray } from 'drizzle-orm';
import type { DB } from '../db/client.js';
import {
  cameras,
  media,
  playlistItems,
  playlists,
  ruleScreens,
  ruleSources,
  rules,
  screens,
} from '../db/schema.js';
import type { AppSettings } from '../settings/service.js';
import type { ScreenDisplay } from '../rules/engine.js';

export const DEFAULT_BANNER: Record<string, string> = {
  es: '📹 Zona videovigilada – {camera}',
  en: '📹 CCTV monitored area – {camera}',
};

export function brandingPayload(s: AppSettings) {
  return {
    productName: s.branding.productName,
    siteName: s.siteName,
    primaryColor: s.branding.primaryColor,
    accentColor: s.branding.accentColor,
    logoUrl: s.branding.logoFile ? `/branding/${s.branding.logoFile}` : null,
    language: s.language,
  };
}

/** Cameras a screen may display: those referenced by enabled rules that target it. */
export function screenCameras(
  db: DB,
  screenId: number,
): { id: number; name: string; prewarm: boolean }[] {
  const rows = db
    .select({
      cameraId: ruleSources.cameraId,
      prewarm: rules.prewarm,
      name: cameras.name,
      camEnabled: cameras.enabled,
    })
    .from(ruleScreens)
    .innerJoin(rules, and(eq(rules.id, ruleScreens.ruleId), eq(rules.enabled, true)))
    .innerJoin(ruleSources, eq(ruleSources.ruleId, rules.id))
    .innerJoin(cameras, eq(cameras.id, ruleSources.cameraId))
    .where(eq(ruleScreens.screenId, screenId))
    .all();
  const out = new Map<number, { id: number; name: string; prewarm: boolean }>();
  for (const r of rows) {
    if (!r.camEnabled) continue;
    const cur = out.get(r.cameraId);
    out.set(r.cameraId, {
      id: r.cameraId,
      name: r.name,
      prewarm: (cur?.prewarm ?? false) || r.prewarm,
    });
  }
  return [...out.values()].sort((a, b) => a.id - b.id);
}

export function buildPlayerConfig(db: DB, settings: AppSettings, screenId: number) {
  const screen = db.select().from(screens).where(eq(screens.id, screenId)).get();
  if (!screen) return null;
  let playlist: { id: number; name: string; items: unknown[] } | null = null;
  if (screen.playlistId) {
    const pl = db.select().from(playlists).where(eq(playlists.id, screen.playlistId)).get();
    if (pl) {
      const items = db
        .select({ item: playlistItems, m: media })
        .from(playlistItems)
        .innerJoin(media, eq(media.id, playlistItems.mediaId))
        .where(
          and(
            eq(playlistItems.playlistId, pl.id),
            eq(playlistItems.enabled, true),
            eq(media.status, 'ready'),
          ),
        )
        .orderBy(asc(playlistItems.position))
        .all();
      playlist = {
        id: pl.id,
        name: pl.name,
        items: items.map(({ item, m }) => ({
          id: item.id,
          mediaId: m.id,
          kind: m.kind,
          url: `/media/files/${m.fileName}`,
          durationMs:
            m.kind === 'image'
              ? (item.durationSeconds ?? settings.defaultImageSeconds) * 1000
              : (m.durationMs ?? null),
          // Phase 2 fields (validity / time windows) are passed through for forward compatibility.
          validFrom: item.validFrom,
          validTo: item.validTo,
          timeWindows: item.timeWindows,
        })),
      };
    }
  }
  return {
    type: 'config' as const,
    screen: { id: screen.id, name: screen.name, location: screen.location },
    branding: brandingPayload(settings),
    playlist,
    cameras: screenCameras(db, screenId).map((c) => ({ ...c, liveUrl: `/live/${c.id}` })),
    heartbeatSeconds: 15,
    serverTime: Date.now(),
  };
}

export function renderBanner(
  template: string | null,
  cameraNames: string[],
  settings: AppSettings,
): string {
  const tpl = template ?? DEFAULT_BANNER[settings.language] ?? DEFAULT_BANNER.es;
  return tpl
    .replaceAll('{camera}', cameraNames.join(' · '))
    .replaceAll('{site}', settings.siteName);
}

export function buildShowCommand(db: DB, settings: AppSettings, display: ScreenDisplay) {
  const cams = display.cameraIds.length
    ? db
        .select({
          id: cameras.id,
          name: cameras.name,
          viewWidth: cameras.viewWidth,
          viewHeight: cameras.viewHeight,
          detectWidth: cameras.detectWidth,
          detectHeight: cameras.detectHeight,
        })
        .from(cameras)
        .where(inArray(cameras.id, display.cameraIds))
        .all()
    : [];
  type Cam = (typeof cams)[number];
  const ordered = display.cameraIds
    .map((id) => cams.find((c) => c.id === id))
    .filter((c): c is Cam => !!c);
  const size = (w: number | null, h: number | null) => (w && h ? { w, h } : null);
  return {
    type: 'show_camera' as const,
    ruleId: display.ruleId,
    mode: display.mode,
    pip: { position: display.pipPosition, size: display.pipSize },
    // viewMode per camera: 'annotated' → the player shows the boxed MJPEG instead of MSE.
    cameras: ordered.map((c) => ({
      id: c.id,
      name: c.name,
      viewMode: display.viewMode,
      // fit (contain | cover | fill | adapt) + known resolutions for "adapt" before the first
      // frame: live uses the view stream (falls back to detect), annotated the detect stream.
      fit: display.fitMode,
      viewSize: size(c.viewWidth, c.viewHeight) ?? size(c.detectWidth, c.detectHeight),
      detectSize: size(c.detectWidth, c.detectHeight),
      liveUrl: `/live/${c.id}`,
      annotatedUrl: `/live-annotated/${c.id}`,
    })),
    banner: renderBanner(
      display.bannerText,
      ordered.map((c) => c.name),
      settings,
    ),
    sound: display.sound,
    pauseAds: display.pauseAds,
  };
}
