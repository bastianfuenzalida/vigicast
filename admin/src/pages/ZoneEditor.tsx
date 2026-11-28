import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, type Camera, type Mask, type Point, type Zone } from '../api';
import { useI18n } from '../i18n';
import {
  Badge,
  Button,
  Field,
  Loading,
  PageHeader,
  Toggle,
  useAction,
  useData,
  useFeedback,
} from '../ui';

const LABELS = ['person', 'dog', 'cat', 'car', 'bicycle', 'motorcycle'];
const COLORS = ['#22c55e', '#3b82f6', '#f59e0b', '#ef4444', '#a855f7', '#14b8a6'];
const MASK_COLOR = '#64748b';
const HIT = 9;

interface Shape {
  kind: 'zone' | 'mask';
  id?: number;
  name: string;
  points: Point[];
  objects: string[];
  minScore: number;
  inertia: number;
  color: string;
  enabled: boolean;
  dirty: boolean;
}

const zoneToShape = (z: Zone): Shape => ({ kind: 'zone', ...z, dirty: false });
const maskToShape = (m: Mask): Shape => ({
  kind: 'mask',
  id: m.id,
  name: m.name,
  points: m.points,
  objects: [],
  minScore: 0,
  inertia: 0,
  color: MASK_COLOR,
  enabled: true,
  dirty: false,
});

function pointInPolygon([x, y]: Point, poly: Point[]) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

const clamp = (v: number) => Math.min(1, Math.max(0, v));

export function ZoneEditorPage() {
  const { id } = useParams();
  const camId = Number(id);
  const { t } = useI18n();
  const { confirm, toast } = useFeedback();
  const { busy, run } = useAction();
  const cam = useData<Camera & { zones: Zone[]; masks: Mask[] }>(`/api/cameras/${camId}`);

  const [shapes, setShapes] = useState<Shape[]>([]);
  const [sel, setSel] = useState<number | null>(null);
  const [drawing, setDrawing] = useState(false);
  const [nonce, setNonce] = useState(Date.now());
  const [imgOk, setImgOk] = useState(true);
  const [aspect, setAspect] = useState(16 / 9);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ vertex: number } | null>(null);

  useEffect(() => {
    if (!cam.data) return;
    setShapes([...cam.data.zones.map(zoneToShape), ...cam.data.masks.map(maskToShape)]);
  }, [cam.data]);

  const current = sel !== null ? shapes[sel] : null;

  const update = useCallback((idx: number, patch: Partial<Shape>) => {
    setShapes((s) => s.map((sh, i) => (i === idx ? { ...sh, ...patch, dirty: true } : sh)));
  }, []);

  // ------------------------------------------------------------------ drawing
  const draw = useCallback(() => {
    const c = canvasRef.current;
    if (!c) return;
    const ctx = c.getContext('2d')!;
    const w = c.width;
    const h = c.height;
    const dpr = window.devicePixelRatio || 1;
    ctx.clearRect(0, 0, w, h);
    shapes.forEach((s, i) => {
      if (!s.points.length) return;
      const isSel = i === sel;
      ctx.beginPath();
      s.points.forEach(([x, y], k) => (k ? ctx.lineTo(x * w, y * h) : ctx.moveTo(x * w, y * h)));
      if (!(isSel && drawing)) ctx.closePath();
      ctx.fillStyle = s.color + (s.kind === 'mask' ? '88' : isSel ? '55' : '33');
      if (s.points.length >= 3) ctx.fill();
      ctx.lineWidth = (isSel ? 3 : 2) * dpr;
      ctx.strokeStyle = s.color;
      ctx.setLineDash(s.kind === 'mask' ? [6 * dpr, 4 * dpr] : s.enabled ? [] : [3 * dpr, 3 * dpr]);
      ctx.stroke();
      ctx.setLineDash([]);
      // label
      const [lx, ly] = s.points[0];
      ctx.font = `${12 * dpr}px system-ui`;
      ctx.fillStyle = '#fff';
      ctx.strokeStyle = '#000';
      ctx.lineWidth = 3 * dpr;
      ctx.strokeText(
        s.name || (s.kind === 'mask' ? 'mask' : 'zone'),
        lx * w + 6 * dpr,
        ly * h - 6 * dpr,
      );
      ctx.fillText(
        s.name || (s.kind === 'mask' ? 'mask' : 'zone'),
        lx * w + 6 * dpr,
        ly * h - 6 * dpr,
      );
      if (isSel) {
        s.points.forEach(([x, y]) => {
          ctx.beginPath();
          ctx.arc(x * w, y * h, 6 * dpr, 0, Math.PI * 2);
          ctx.fillStyle = '#fff';
          ctx.fill();
          ctx.lineWidth = 2 * dpr;
          ctx.strokeStyle = s.color;
          ctx.stroke();
        });
        if (!drawing && s.points.length >= 3) {
          s.points.forEach(([x, y], k) => {
            const [x2, y2] = s.points[(k + 1) % s.points.length];
            ctx.beginPath();
            ctx.arc(((x + x2) / 2) * w, ((y + y2) / 2) * h, 4 * dpr, 0, Math.PI * 2);
            ctx.fillStyle = s.color;
            ctx.fill();
          });
        }
      }
    });
  }, [shapes, sel, drawing]);

  // keep canvas pixel size in sync with the displayed size
  useEffect(() => {
    const wrap = wrapRef.current;
    const c = canvasRef.current;
    if (!wrap || !c) return;
    const ro = new ResizeObserver(() => {
      const dpr = window.devicePixelRatio || 1;
      c.width = Math.round(wrap.clientWidth * dpr);
      c.height = Math.round(wrap.clientHeight * dpr);
      draw();
    });
    ro.observe(wrap);
    return () => ro.disconnect();
  }, [draw]);

  useEffect(draw, [draw]);

  // ------------------------------------------------------------------ pointer interaction
  const toNorm = (e: React.PointerEvent | React.MouseEvent): Point => {
    const r = canvasRef.current!.getBoundingClientRect();
    return [clamp((e.clientX - r.left) / r.width), clamp((e.clientY - r.top) / r.height)];
  };
  const pxDist = (a: Point, b: Point) => {
    const r = canvasRef.current!.getBoundingClientRect();
    return Math.hypot((a[0] - b[0]) * r.width, (a[1] - b[1]) * r.height);
  };
  const hitVertex = (p: Point) =>
    current ? current.points.findIndex((q) => pxDist(p, q) <= HIT) : -1;
  const hitMid = (p: Point) => {
    if (!current || drawing || current.points.length < 3) return -1;
    return current.points.findIndex((q, k) => {
      const q2 = current.points[(k + 1) % current.points.length];
      return pxDist(p, [(q[0] + q2[0]) / 2, (q[1] + q2[1]) / 2]) <= HIT;
    });
  };

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const p = toNorm(e);
    if (sel !== null && current) {
      const v = hitVertex(p);
      if (v >= 0) {
        drag.current = { vertex: v };
        canvasRef.current!.setPointerCapture(e.pointerId);
        return;
      }
      const m = hitMid(p);
      if (m >= 0) {
        const pts = [...current.points];
        pts.splice(m + 1, 0, p);
        update(sel, { points: pts });
        drag.current = { vertex: m + 1 };
        canvasRef.current!.setPointerCapture(e.pointerId);
        return;
      }
      if (drawing) {
        update(sel, { points: [...current.points, p] });
        return;
      }
    }
    // select the top-most shape under the cursor
    for (let i = shapes.length - 1; i >= 0; i--) {
      if (shapes[i].points.length >= 3 && pointInPolygon(p, shapes[i].points)) {
        setSel(i);
        return;
      }
    }
    setSel(null);
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const c = canvasRef.current!;
    const p = toNorm(e);
    if (drag.current && sel !== null && current) {
      const pts = [...current.points];
      pts[drag.current.vertex] = p;
      update(sel, { points: pts });
      return;
    }
    c.style.cursor =
      hitVertex(p) >= 0 || hitMid(p) >= 0 ? 'grab' : drawing ? 'crosshair' : 'default';
  };

  const onPointerUp = () => {
    drag.current = null;
  };

  const onContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    if (sel === null || !current) return;
    const v = hitVertex(toNorm(e));
    if (v >= 0 && (drawing || current.points.length > 3))
      update(sel, { points: current.points.filter((_, i) => i !== v) });
  };

  const finish = useCallback(() => {
    if (!current) return;
    if (current.points.length < 3) {
      toast(t('zones.needPoints'), 'error');
      return;
    }
    setDrawing(false);
  }, [current, t, toast]);

  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).tagName === 'INPUT') return;
      if (e.key === 'Enter' && drawing) finish();
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [drawing, finish]);

  // ------------------------------------------------------------------ CRUD
  const add = (kind: 'zone' | 'mask') => {
    const zones = shapes.filter((s) => s.kind === 'zone').length;
    const s: Shape = {
      kind,
      name: kind === 'zone' ? `Zona ${zones + 1}` : `Máscara ${shapes.length - zones + 1}`,
      points: [],
      objects: ['person'],
      minScore: 0.6,
      inertia: 3,
      color: kind === 'zone' ? COLORS[zones % COLORS.length] : MASK_COLOR,
      enabled: true,
      dirty: true,
    };
    setShapes((list) => [...list, s]);
    setSel(shapes.length);
    setDrawing(true);
  };

  const save = async (idx: number) => {
    const s = shapes[idx];
    if (s.points.length < 3) return toast(t('zones.needPoints'), 'error');
    const r = await run(
      async () => {
        if (s.kind === 'zone') {
          const body = {
            name: s.name,
            points: s.points,
            objects: s.objects,
            minScore: s.minScore,
            inertia: s.inertia,
            color: s.color,
            enabled: s.enabled,
          };
          return s.id
            ? api.put<Zone>(`/api/zones/${s.id}`, body)
            : api.post<Zone>(`/api/cameras/${camId}/zones`, body);
        }
        const body = { name: s.name, points: s.points };
        return s.id
          ? api.put<Mask>(`/api/masks/${s.id}`, body)
          : api.post<Mask>(`/api/cameras/${camId}/masks`, body);
      },
      `${t('common.saved')} — ${t('zones.applyReminder')}`,
    );
    if (r) {
      setDrawing(false);
      setShapes((list) =>
        list.map((x, i) =>
          i === idx ? (s.kind === 'zone' ? zoneToShape(r as Zone) : maskToShape(r as Mask)) : x,
        ),
      );
    }
  };

  const remove = async (idx: number) => {
    const s = shapes[idx];
    if (!(await confirm(t('common.confirmDelete', { name: s.name })))) return;
    if (s.id) {
      const ok = await run(
        () => api.del(s.kind === 'zone' ? `/api/zones/${s.id}` : `/api/masks/${s.id}`),
        t('common.deleted'),
      );
      if (!ok) return;
    }
    setShapes((list) => list.filter((_, i) => i !== idx));
    setSel(null);
    setDrawing(false);
  };

  if (!cam.data) return <Loading />;

  return (
    <>
      <PageHeader
        title={t('zones.title', { camera: cam.data.name })}
        subtitle={t('zones.drawHint')}
        actions={
          <>
            <Link to="/cameras">
              <Button>← {t('common.back')}</Button>
            </Link>
            <Button
              onClick={() => {
                setImgOk(true);
                setNonce(Date.now());
              }}
            >
              ↻ {t('zones.reloadSnapshot')}
            </Button>
          </>
        }
      />
      <div className="grid gap-6 lg:grid-cols-[1fr_340px]">
        <div>
          <div
            ref={wrapRef}
            className="relative w-full overflow-hidden rounded-xl bg-slate-800 select-none"
            style={{ aspectRatio: String(aspect) }}
          >
            {imgOk && (
              <img
                src={`/api/cameras/${camId}/snapshot?t=${nonce}`}
                alt=""
                draggable={false}
                className="absolute inset-0 h-full w-full object-fill"
                onLoad={(e) => {
                  const i = e.currentTarget;
                  if (i.naturalWidth && i.naturalHeight)
                    setAspect(i.naturalWidth / i.naturalHeight);
                }}
                onError={() => setImgOk(false)}
              />
            )}
            {!imgOk && (
              <div className="absolute inset-0 flex items-center justify-center p-6 text-center text-sm text-slate-300">
                {t('zones.noSnapshot')}
              </div>
            )}
            <canvas
              ref={canvasRef}
              className="absolute inset-0 h-full w-full touch-none"
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onContextMenu={onContextMenu}
            />
          </div>
          {drawing && current && (
            <div className="mt-3 flex items-center gap-3 text-sm">
              <Badge color="blue">{t('zones.points', { n: current.points.length })}</Badge>
              <Button size="sm" variant="primary" onClick={finish}>
                {t('zones.finish')}
              </Button>
            </div>
          )}
        </div>

        <div className="space-y-4">
          <div className="flex gap-2">
            <Button variant="primary" onClick={() => add('zone')}>
              + {t('zones.addZone')}
            </Button>
            <Button onClick={() => add('mask')}>+ {t('zones.addMask')}</Button>
          </div>
          {!shapes.length && <p className="text-sm text-slate-500">{t('zones.noZones')}</p>}
          <div className="space-y-2">
            {shapes.map((s, i) => (
              <button
                key={s.id ?? `new-${i}`}
                onClick={() => {
                  setSel(i);
                  setDrawing(s.points.length < 3);
                }}
                className={`flex w-full items-center gap-2 rounded-md border px-3 py-2 text-left text-sm ${i === sel ? 'border-brand bg-brand/5' : 'border-slate-200 bg-white hover:bg-slate-50'}`}
              >
                <span className="h-3 w-3 rounded-sm" style={{ background: s.color }} />
                <span className="flex-1 truncate">{s.name}</span>
                {s.kind === 'mask' && <Badge>mask</Badge>}
                {s.dirty && <Badge color="amber">●</Badge>}
              </button>
            ))}
          </div>

          {current && sel !== null && (
            <div className="card space-y-3 p-4">
              <Field label={current.kind === 'zone' ? t('zones.zoneName') : t('zones.maskName')}>
                <input
                  className="input"
                  value={current.name}
                  onChange={(e) => update(sel, { name: e.target.value })}
                />
              </Field>
              {current.kind === 'zone' && (
                <>
                  <Field label={t('zones.objects')}>
                    <div className="flex flex-wrap gap-2">
                      {LABELS.map((l) => (
                        <label key={l} className="flex items-center gap-1.5 text-sm">
                          <input
                            type="checkbox"
                            checked={current.objects.includes(l)}
                            onChange={(e) => {
                              const objs = e.target.checked
                                ? [...current.objects, l]
                                : current.objects.filter((o) => o !== l);
                              if (objs.length) update(sel, { objects: objs });
                            }}
                          />
                          {t(`zones.labels.${l}`)}
                        </label>
                      ))}
                    </div>
                  </Field>
                  <Field label={`${t('zones.minScore')}: ${Math.round(current.minScore * 100)}%`}>
                    <input
                      type="range"
                      min={0.3}
                      max={0.95}
                      step={0.05}
                      className="w-full"
                      value={current.minScore}
                      onChange={(e) => update(sel, { minScore: Number(e.target.value) })}
                    />
                  </Field>
                  <Field label={t('zones.inertia')} hint={t('zones.inertiaHint')}>
                    <input
                      type="number"
                      min={1}
                      max={30}
                      className="input"
                      value={current.inertia}
                      onChange={(e) => update(sel, { inertia: Number(e.target.value) })}
                    />
                  </Field>
                  <Field label={t('zones.color')}>
                    <div className="flex gap-2">
                      {COLORS.map((c) => (
                        <button
                          key={c}
                          type="button"
                          onClick={() => update(sel, { color: c })}
                          className={`h-6 w-6 rounded-full border-2 ${current.color === c ? 'border-slate-900' : 'border-white'}`}
                          style={{ background: c }}
                        />
                      ))}
                    </div>
                  </Field>
                  <Toggle
                    checked={current.enabled}
                    onChange={(v) => update(sel, { enabled: v })}
                    label={t('common.enabled')}
                  />
                </>
              )}
              {current.kind === 'mask' && (
                <p className="text-xs text-slate-500">{t('zones.masksHint')}</p>
              )}
              <div className="flex gap-2 pt-2">
                <Button
                  variant="primary"
                  loading={busy}
                  disabled={!current.dirty}
                  onClick={() => save(sel)}
                >
                  {t('common.save')}
                </Button>
                {!drawing && (
                  <Button
                    onClick={() => {
                      update(sel, { points: [] });
                      setDrawing(true);
                    }}
                  >
                    ✎
                  </Button>
                )}
                <div className="flex-1" />
                <Button variant="ghost" onClick={() => remove(sel)}>
                  🗑 {t('common.delete')}
                </Button>
              </div>
            </div>
          )}
        </div>
      </div>
    </>
  );
}
