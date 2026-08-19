"use client";

import { useEffect, useRef, useState } from "react";
import type { ReelSpec } from "@/lib/types";

// ───────────────────────────────────────────────────────────────────────────
// Reel Studio — composition, not generation. Renders the ReelSpec (real
// product photo, logo, copy, palette, trend hook) as a 9:16 motion-graphics
// ad on a canvas, with the jingle underneath, exactly how a template editor
// would cut it. Export captures the canvas + audio to a real video file
// entirely client-side (MediaRecorder) — zero model cost, zero drift.
// ───────────────────────────────────────────────────────────────────────────

const W = 720;
const H = 1280;
const DUR = 8; // seconds

// scene windows (seconds): hook → product (Ken Burns) → subhead → CTA
const S1 = { in: 0.0, out: 2.1 };
const S2 = { in: 1.9, out: 5.1 };
const S3 = { in: 4.9, out: 6.5 };
const S4 = { in: 6.3, out: 8.0 };

const easeOut = (t: number) => 1 - Math.pow(1 - t, 3);
const clamp01 = (t: number) => Math.max(0, Math.min(1, t));
// 0→1 fade-in over `f`s, hold, fade-out over `f`s inside [a,b]
const window01 = (t: number, a: number, b: number, f = 0.35) =>
  clamp01((t - a) / f) * clamp01((b - t) / f);

export default function ReelStudio({ spec }: { spec: ReelSpec }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const audioSrcRef = useRef<MediaElementAudioSourceNode | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const rafRef = useRef(0);
  const imgsRef = useRef<{ product?: HTMLImageElement; logo?: HTMLImageElement }>({});
  const fontsRef = useRef({ display: "sans-serif", body: "sans-serif" });
  const [ready, setReady] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [exporting, setExporting] = useState(false);

  // Preload assets + resolve the site's real font faces for canvas use.
  useEffect(() => {
    let alive = true;
    const style = getComputedStyle(document.body);
    const v = (name: string, fb: string) =>
      style.getPropertyValue(name).trim() || fb;
    fontsRef.current = {
      display: v("--font-display", "sans-serif"),
      body: v("--font-body", "sans-serif"),
    };
    const load = (src: string) =>
      new Promise<HTMLImageElement | undefined>((resolve) => {
        const img = new Image();
        img.crossOrigin = "anonymous";
        img.onload = () => resolve(img);
        img.onerror = () => resolve(undefined);
        img.src = src;
      });
    (async () => {
      const [product, logo] = await Promise.all([
        load(spec.productImage),
        spec.logoUrl ? load(spec.logoUrl) : Promise.resolve(undefined),
      ]);
      if (!alive) return;
      imgsRef.current = { product, logo };
      setReady(true);
      draw(3.4); // poster frame: mid Ken Burns on the product
    })();
    return () => {
      alive = false;
      cancelAnimationFrame(rafRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [spec.productImage, spec.logoUrl]);

  function draw(t: number) {
    const ctx = canvasRef.current?.getContext("2d");
    if (!ctx) return;
    const { product, logo } = imgsRef.current;
    const [c1 = "#6366f1", c2 = "#0ea5e9"] = spec.palette;
    const F = fontsRef.current;

    // base
    ctx.globalAlpha = 1;
    ctx.fillStyle = "#0a0a0a";
    ctx.fillRect(0, 0, W, H);

    // ── S1: trend hook on brand gradient ──────────────────────────────────
    const a1 = window01(t, S1.in, S1.out);
    if (a1 > 0) {
      ctx.globalAlpha = a1;
      const g = ctx.createLinearGradient(0, 0, W, H);
      g.addColorStop(0, c1);
      g.addColorStop(1, c2);
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = "rgba(0,0,0,0.25)";
      ctx.fillRect(0, 0, W, H);
      const rise = (1 - easeOut(clamp01((t - S1.in) / 0.9))) * 60;
      ctx.fillStyle = "#ffffff";
      ctx.font = `800 58px ${F.display}`;
      wrapText(ctx, spec.hook, W / 2, H / 2 - 40 + rise, W - 140, 70, 5);
      ctx.font = `600 26px ${F.body}`;
      ctx.fillStyle = "rgba(255,255,255,0.75)";
      ctx.textAlign = "center";
      ctx.fillText(spec.brand.toUpperCase(), W / 2, 140);
    }

    // ── S2: THE product, Ken Burns ────────────────────────────────────────
    const a2 = window01(t, S2.in, S2.out);
    if (a2 > 0 && product) {
      ctx.globalAlpha = a2;
      const p = clamp01((t - S2.in) / (S2.out - S2.in));
      drawCover(ctx, product, 1.04 + 0.1 * p); // slow push-in
      const g = ctx.createLinearGradient(0, H * 0.55, 0, H);
      g.addColorStop(0, "rgba(10,10,10,0)");
      g.addColorStop(1, "rgba(10,10,10,0.85)");
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, H);
      const rise = (1 - easeOut(clamp01((t - S2.in - 0.4) / 0.8))) * 50;
      ctx.fillStyle = "#ffffff";
      ctx.font = `800 64px ${F.display}`;
      wrapText(ctx, spec.headline, W / 2, H - 260 + rise, W - 120, 74, 3);
    }

    // ── S3: subhead card ─────────────────────────────────────────────────
    const a3 = window01(t, S3.in, S3.out);
    if (a3 > 0) {
      ctx.globalAlpha = a3;
      ctx.fillStyle = "#0a0a0a";
      ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = c1;
      ctx.fillRect(0, H / 2 - 4, W * easeOut(clamp01((t - S3.in) / 0.6)), 8);
      ctx.fillStyle = "#ffffff";
      ctx.font = `700 44px ${F.display}`;
      wrapText(ctx, spec.subhead, W / 2, H / 2 - 120, W - 140, 58, 4);
    }

    // ── S4: logo + CTA ───────────────────────────────────────────────────
    const a4 = window01(t, S4.in, S4.out, 0.3);
    if (a4 > 0) {
      ctx.globalAlpha = a4;
      ctx.fillStyle = "#0a0a0a";
      ctx.fillRect(0, 0, W, H);
      if (logo) {
        const s = 150;
        ctx.drawImage(logo, W / 2 - s / 2, H / 2 - 230, s, s);
      }
      ctx.fillStyle = "#ffffff";
      ctx.textAlign = "center";
      ctx.font = `800 54px ${F.display}`;
      ctx.fillText(spec.brand, W / 2, H / 2 + (logo ? 20 : -60));
      // pulsing CTA pill
      const pulse = 1 + 0.04 * Math.sin((t - S4.in) * 6);
      ctx.font = `700 ${Math.round(30 * pulse)}px ${F.body}`;
      const tw = ctx.measureText(spec.cta).width;
      const pw = tw + 90;
      const ph = 84 * pulse;
      ctx.fillStyle = c1;
      roundRect(ctx, W / 2 - pw / 2, H / 2 + 90 - ph / 2 + 40, pw, ph, ph / 2);
      ctx.fill();
      ctx.fillStyle = "#0a0a0a";
      ctx.fillText(spec.cta, W / 2, H / 2 + 140);
    }
    ctx.globalAlpha = 1;
  }

  function stop() {
    cancelAnimationFrame(rafRef.current);
    setPlaying(false);
    const audio = audioRef.current;
    if (audio) {
      audio.pause();
      audio.currentTime = 0;
    }
  }

  function play(onDone?: () => void) {
    if (!ready) return;
    stop();
    setPlaying(true);
    const audio = audioRef.current;
    if (audio && spec.musicUrl) {
      audio.currentTime = 0;
      void audio.play().catch(() => {});
    }
    const t0 = performance.now();
    const tick = () => {
      const t = (performance.now() - t0) / 1000;
      if (t >= DUR) {
        draw(DUR - 0.01);
        stop();
        onDone?.();
        return;
      }
      draw(t);
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
  }

  async function exportVideo() {
    const canvas = canvasRef.current;
    if (!canvas || exporting || !ready) return;
    setExporting(true);
    try {
      const stream = canvas.captureStream(30);
      // Mix the jingle into the recording.
      const audio = audioRef.current;
      if (audio && spec.musicUrl) {
        if (!audioCtxRef.current) {
          audioCtxRef.current = new AudioContext();
          audioSrcRef.current = audioCtxRef.current.createMediaElementSource(audio);
          audioSrcRef.current.connect(audioCtxRef.current.destination);
        }
        const dest = audioCtxRef.current.createMediaStreamDestination();
        audioSrcRef.current!.connect(dest);
        for (const track of dest.stream.getAudioTracks()) stream.addTrack(track);
      }
      const mime = MediaRecorder.isTypeSupported("video/webm;codecs=vp9")
        ? "video/webm;codecs=vp9"
        : "video/webm";
      const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 6_000_000 });
      const chunks: Blob[] = [];
      rec.ondataavailable = (e) => e.data.size > 0 && chunks.push(e.data);
      const finished = new Promise<void>((resolve) => (rec.onstop = () => resolve()));
      rec.start(250);
      await new Promise<void>((resolve) => play(resolve));
      rec.stop();
      await finished;
      const blob = new Blob(chunks, { type: "video/webm" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `${spec.brand.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-reel.webm`;
      a.click();
      URL.revokeObjectURL(a.href);
    } finally {
      setExporting(false);
    }
  }

  return (
    <div className="card mt-4 flex flex-col gap-4 p-4 sm:flex-row">
      <div className="relative w-fit shrink-0">
        <canvas
          ref={canvasRef}
          width={W}
          height={H}
          className="w-44 border border-line bg-black"
          onClick={() => (playing ? stop() : play())}
        />
        {!playing && ready && (
          <button
            onClick={() => play()}
            className="absolute inset-0 grid place-items-center text-4xl text-white/90 transition hover:text-acid"
            aria-label="Play reel"
          >
            ▶
          </button>
        )}
        {spec.staged && (
          <span className="mono-label absolute left-2 top-2 border border-coral/60 bg-black/70 px-2 py-0.5 !text-coral backdrop-blur-sm">
            ≈ AI-STAGED SHOT
          </span>
        )}
      </div>
      <div className="min-w-0 flex-1">
        <div className="mono-label !text-ink">🎬 REEL — CUT FROM YOUR REAL ASSETS</div>
        <p className="mt-1 text-xs leading-relaxed text-ink-dim">
          Assembled like an editor would: trend hook → your product ({spec.staged ? "AI-staged hero — paste a product photo to make it exact" : "pixel-exact photo"}) → message → CTA,
          in your brand palette{spec.musicUrl ? ", jingle underneath" : ""}. 8 seconds, 9:16, ready for stories, reels, and shorts.
        </p>
        <div className="mt-3 flex gap-2">
          <button onClick={() => (playing ? stop() : play())} disabled={!ready}
            className="mono-label border border-line px-3 py-1.5 transition hover:border-ink-dim hover:text-ink disabled:opacity-40">
            {playing ? "■ STOP" : "▶ PLAY"}
          </button>
          <button onClick={exportVideo} disabled={!ready || exporting}
            className="mono-label border border-acid/50 bg-acid/10 px-3 py-1.5 !text-acid transition hover:bg-acid/20 disabled:opacity-40">
            {exporting ? "RECORDING…" : "↓ EXPORT VIDEO"}
          </button>
        </div>
        {spec.musicUrl && <audio ref={audioRef} src={spec.musicUrl} preload="auto" />}
      </div>
    </div>
  );
}

/* ---------------------------- canvas helpers ---------------------------- */

function drawCover(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  zoom: number
) {
  const scale = Math.max(W / img.width, H / img.height) * zoom;
  const dw = img.width * scale;
  const dh = img.height * scale;
  ctx.drawImage(img, (W - dw) / 2, (H - dh) / 2, dw, dh);
}

function wrapText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  maxWidth: number,
  lineHeight: number,
  maxLines: number
) {
  ctx.textAlign = "center";
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let line = "";
  for (const word of words) {
    const test = line ? `${line} ${word}` : word;
    if (ctx.measureText(test).width > maxWidth && line) {
      lines.push(line);
      line = word;
      if (lines.length === maxLines - 1) break;
    } else {
      line = test;
    }
  }
  if (line && lines.length < maxLines) lines.push(line);
  lines.forEach((l, i) => ctx.fillText(l, x, y + i * lineHeight));
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
