import { useEffect, useRef, useState } from 'react';
import {
  BACKDROP_CHANGED_EVENT,
  getEntryBackdropState,
  type EntryBackdropState,
} from '../lib/entryBackdrop';
import { getSharedBackdropEngine, type RectBox } from '../lib/entryBackdropEngine';

const STEP_MS = 95;
/** Throttle intermediate pointer-stroke repaints (fields) to <= ~30 fps inside rAF, never inside pointermove. */
const POINTER_PAINT_MS = 32;
const FONT_SPEC = '12px "Maple Mono", ui-monospace, "SF Mono", Menlo, Consolas, monospace';

function toRectBox(el: Element | null): RectBox | null {
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return { left: r.left, top: r.top, width: r.width, height: r.height };
}

function isDarkTheme(): boolean {
  return typeof document !== 'undefined' && document.documentElement.dataset.theme === 'dark';
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

/** Animated ASCII backdrop shared across the start screens (login, set-password, project selection).
 *  Picks one of six scenes automatically per browser session, continues seamlessly from login into the
 *  project list, and can be switched or toggled for the session via `/backdrop` in the command bar. */
export function EntryBackdrop() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [backdrop, setBackdrop] = useState<EntryBackdropState>(() => getEntryBackdropState());

  useEffect(() => {
    const sync = () => setBackdrop(getEntryBackdropState());
    window.addEventListener(BACKDROP_CHANGED_EVENT, sync);
    return () => window.removeEventListener(BACKDROP_CHANGED_EVENT, sync);
  }, []);

  useEffect(() => {
    if (!backdrop.enabled) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    // Opaque canvas matches .entry-screen's --bg so the compositor skips full-screen alpha blending.
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) return;

    const engine = getSharedBackdropEngine();
    const scene = backdrop.scene;
    const screen = canvas.closest('.entry-screen');
    const contentEl = screen?.querySelector('.entry-stage, .account-gate') ?? null;

    let dark = isDarkTheme();
    let reduced = prefersReducedMotion();
    let rafId: number | null = null;
    let lastStep = 0;
    let lastPaint = 0;
    let dirtyPaint = false;
    let resizeDirty = false;
    let safeZonesDirty = false;
    let safeZonesImmediate = false;

    function measureSafeZones(immediate = false) {
      const host = screen ?? document;
      const currentContent = host.querySelector('.entry-stage, .account-gate');
      const corners: RectBox[] = [];
      const navBox = toRectBox(host.querySelector('.stage-pill'));
      const watermarkBox = toRectBox(document.querySelector('.app-watermark-shell'));
      if (navBox) corners.push(navBox);
      if (watermarkBox) corners.push(watermarkBox);
      engine.setSafeZones({ content: toRectBox(currentContent), corners }, immediate);
    }

    function applyCanvasSize(immediateSafe = false) {
      if (!canvas || !ctx) return;
      const width = canvas.clientWidth || window.innerWidth;
      const height = canvas.clientHeight || window.innerHeight;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.max(1, Math.floor(width * dpr));
      canvas.height = Math.max(1, Math.floor(height * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      // Set font/baseline once on resize rather than re-parsing CSS font strings every frame.
      ctx.font = FONT_SPEC;
      ctx.textBaseline = 'top';
      const cellW = Math.max(6.8, ctx.measureText('M').width);
      engine.setViewport(width, height, cellW, dpr);
      measureSafeZones(immediateSafe);
      engine.render(ctx, scene, dark);
      lastPaint = performance.now();
    }

    function stopLoop() {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
    }

    /** Under reduced-motion, coalesce resize/scroll/theme repaints into a single one-shot rAF. */
    function scheduleStaticFlush() {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        if (!ctx) return;
        if (resizeDirty) {
          resizeDirty = false;
          safeZonesDirty = false;
          applyCanvasSize(true);
        } else if (safeZonesDirty) {
          safeZonesDirty = false;
          measureSafeZones(safeZonesImmediate);
          engine.render(ctx, scene, dark);
        } else if (dirtyPaint) {
          dirtyPaint = false;
          engine.render(ctx, scene, dark);
        }
      });
    }

    function tickLoop(now: number) {
      rafId = null;
      if (reduced || document.hidden || !ctx) return;

      if (resizeDirty) {
        resizeDirty = false;
        safeZonesDirty = false;
        dirtyPaint = false;
        applyCanvasSize(true);
      } else {
        if (safeZonesDirty) {
          safeZonesDirty = false;
          measureSafeZones(safeZonesImmediate);
          dirtyPaint = true;
        }
        if (now - lastStep >= STEP_MS) {
          lastStep = now;
          dirtyPaint = false;
          engine.step(scene, now);
          engine.render(ctx, scene, dark);
          lastPaint = now;
        } else if (dirtyPaint && now - lastPaint >= POINTER_PAINT_MS) {
          dirtyPaint = false;
          engine.render(ctx, scene, dark);
          lastPaint = now;
        }
      }

      rafId = window.requestAnimationFrame(tickLoop);
    }

    function startLoop() {
      stopLoop();
      if (reduced || document.hidden) return;
      lastStep = performance.now();
      rafId = window.requestAnimationFrame(tickLoop);
    }

    const hadPreviousFrame = engine.tick > 0;
    applyCanvasSize(!hadPreviousFrame);
    if (reduced) {
      if (!hadPreviousFrame) engine.warmForStatic(scene);
      engine.render(ctx, scene, dark);
    } else {
      startLoop();
    }

    let cancelled = false;
    void document.fonts?.ready.then(() => {
      if (cancelled) return;
      engine.invalidateFont();
      resizeDirty = true;
      if (reduced) scheduleStaticFlush();
    });

    const onResize = () => {
      resizeDirty = true;
      if (reduced) scheduleStaticFlush();
    };
    const onScroll = () => {
      safeZonesDirty = true;
      safeZonesImmediate = true;
      if (reduced) scheduleStaticFlush();
    };
    const onVisibility = () => {
      if (document.hidden) stopLoop();
      else startLoop();
    };
    const onPointerMove = (event: PointerEvent) => {
      if (reduced) return;
      if (engine.handlePointerMove(event.clientX, event.clientY, scene, performance.now())) {
        dirtyPaint = true;
      }
    };
    const onPointerLeave = () => engine.handlePointerLeave();

    window.addEventListener('resize', onResize, { passive: true });
    window.addEventListener('scroll', onScroll, { passive: true });
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pointermove', onPointerMove, { passive: true });
    document.documentElement.addEventListener('pointerleave', onPointerLeave);

    const ro =
      typeof ResizeObserver !== 'undefined' && contentEl
        ? new ResizeObserver(() => {
            safeZonesDirty = true;
            safeZonesImmediate = false;
            if (reduced) scheduleStaticFlush();
          })
        : null;
    if (ro && contentEl) ro.observe(contentEl);

    const mo = new MutationObserver(() => {
      const nextDark = isDarkTheme();
      if (nextDark !== dark) {
        dark = nextDark;
        dirtyPaint = true;
        if (reduced) scheduleStaticFlush();
        else if (!document.hidden && ctx) {
          engine.render(ctx, scene, dark);
          lastPaint = performance.now();
          dirtyPaint = false;
        }
      }
    });
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

    const motionQuery =
      typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
    const onMotionChange = () => {
      reduced = prefersReducedMotion();
      if (reduced) {
        stopLoop();
        engine.render(ctx, scene, dark);
      } else {
        startLoop();
      }
    };
    motionQuery?.addEventListener('change', onMotionChange);

    return () => {
      cancelled = true;
      stopLoop();
      ro?.disconnect();
      mo.disconnect();
      motionQuery?.removeEventListener('change', onMotionChange);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('scroll', onScroll);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pointermove', onPointerMove);
      document.documentElement.removeEventListener('pointerleave', onPointerLeave);
    };
  }, [backdrop.enabled, backdrop.scene]);

  if (!backdrop.enabled) return null;
  return <canvas aria-hidden="true" className="entry-backdrop" ref={canvasRef} />;
}
