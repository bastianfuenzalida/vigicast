import { spawn } from 'node:child_process';

export interface RunResult {
  code: number | null;
  stdout: Buffer;
  stderr: string;
  timedOut: boolean;
}

export function run(cmd: string, args: string[], timeoutMs = 30_000): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const out: Buffer[] = [];
    let err = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);
    child.stdout.on('data', (d: Buffer) => out.push(d));
    child.stderr.on('data', (d: Buffer) => {
      if (err.length < 20_000) err += d.toString();
    });
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout: Buffer.concat(out), stderr: err, timedOut });
    });
  });
}

export interface ProbeStream {
  codec: string;
  type: 'video' | 'audio' | string;
  width?: number;
  height?: number;
  fps?: number;
  profile?: string;
}

export interface ProbeResult {
  ok: boolean;
  error?: string;
  durationMs?: number;
  streams: ProbeStream[];
}

const rtspArgs = (url: string) => (url.startsWith('rtsp') ? ['-rtsp_transport', 'tcp'] : []);

function parseFps(rate?: string): number | undefined {
  if (!rate) return undefined;
  const [n, d] = rate.split('/').map(Number);
  if (!n || !d) return undefined;
  return Math.round((n / d) * 100) / 100;
}

export class Ffmpeg {
  constructor(
    private readonly ffmpegPath: string,
    private readonly ffprobePath: string,
  ) {}

  async probe(input: string, timeoutMs = 15_000): Promise<ProbeResult> {
    try {
      const r = await run(
        this.ffprobePath,
        ['-v', 'error', ...rtspArgs(input), '-show_streams', '-show_format', '-of', 'json', input],
        timeoutMs,
      );
      if (r.timedOut) return { ok: false, error: 'timeout', streams: [] };
      if (r.code !== 0)
        return {
          ok: false,
          error: r.stderr.trim().split('\n').pop() || 'ffprobe_failed',
          streams: [],
        };
      const json = JSON.parse(r.stdout.toString() || '{}');
      const streams: ProbeStream[] = (json.streams ?? []).map((s: Record<string, unknown>) => ({
        codec: String(s.codec_name ?? ''),
        type: String(s.codec_type ?? ''),
        width: s.width as number | undefined,
        height: s.height as number | undefined,
        fps: parseFps((s.avg_frame_rate as string) || (s.r_frame_rate as string)),
        profile: s.profile as string | undefined,
      }));
      const dur = Number(json.format?.duration);
      return {
        ok: true,
        streams,
        durationMs: Number.isFinite(dur) ? Math.round(dur * 1000) : undefined,
      };
    } catch (e) {
      return { ok: false, error: (e as Error).message, streams: [] };
    }
  }

  /** Grab a single JPEG frame. */
  async snapshot(input: string, timeoutMs = 15_000): Promise<Buffer> {
    const r = await run(
      this.ffmpegPath,
      [
        '-hide_banner',
        '-loglevel',
        'error',
        ...rtspArgs(input),
        '-i',
        input,
        '-frames:v',
        '1',
        '-q:v',
        '4',
        '-f',
        'image2',
        '-c:v',
        'mjpeg',
        'pipe:1',
      ],
      timeoutMs,
    );
    if (r.timedOut) throw new Error('timeout');
    if (r.code !== 0 || r.stdout.length === 0)
      throw new Error(r.stderr.trim().split('\n').pop() || 'snapshot_failed');
    return r.stdout;
  }

  async exec(args: string[], timeoutMs = 30 * 60_000): Promise<void> {
    const r = await run(
      this.ffmpegPath,
      ['-hide_banner', '-loglevel', 'error', '-y', ...args],
      timeoutMs,
    );
    if (r.timedOut) throw new Error('ffmpeg timeout');
    if (r.code !== 0)
      throw new Error(r.stderr.trim().split('\n').slice(-3).join(' ') || 'ffmpeg failed');
  }
}
