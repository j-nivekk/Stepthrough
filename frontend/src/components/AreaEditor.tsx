import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type {
  CSSProperties,
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent,
  ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import {
  AREA_HANDLES,
  MIN_AREA_SIZE,
  areaFromPoints,
  clampArea,
  clampPoint,
  fitInside,
  moveArea,
  nudgeArea,
  resizeArea,
  roundArea,
} from '../lib/areaGeometry';
import type { Area, AreaHandle, Point } from '../lib/areaGeometry';
import { rangeFillStyle } from '../lib/rangeFill';

/** A box shown on the frame that cannot be changed here, such as the phone's status bar. */
export interface FixedArea {
  area: Area;
  label: string;
}

/** The words the editor uses, so that it can edit any kind of area. */
export interface AreaEditorCopy {
  /** Heading of the enlarged view, such as `ignore areas`. */
  title: string;
  /** One area, for screen readers: `ignored area` gives `ignored area 2`. */
  noun: string;
  /** What dragging on the frame does, for screen readers. */
  draw: string;
  /** The line under the frame while there are no areas. */
  empty: string;
  /** The line under the frame counting the areas, such as `3 areas ignored`. */
  count: (count: number) => string;
}

export interface AreaEditorProps {
  /** The recording to draw on; without one the frame is an empty box of the right shape. */
  videoUrl: string | null;
  /** The recording's size in pixels, for the frame's shape. */
  width: number;
  height: number;
  durationMs: number;
  /** The areas, as shares of the frame (0 to 1). */
  areas: Area[];
  onChange: (areas: Area[]) => void;
  fixedAreas?: FixedArea[];
  maxAreas?: number;
  /** The smallest an area can be, as a share of the frame on each axis. */
  minSize?: number;
  copy: AreaEditorCopy;
}

/** The inline frame is at most this tall; the enlarged view uses most of the window. */
const INLINE_MAX_HEIGHT = 340;
/**
 * A press that moves less than this is a click: it selects, or on the empty frame deselects, and draws nothing. A box
 * drawn narrower or shorter than this is dropped; anything larger grows to the smallest size if it needs to.
 */
const DRAG_THRESHOLD_PX = 4;

type Drag =
  | { kind: 'draw'; pointerId: number; origin: Point; clientX: number; clientY: number; moved: boolean }
  | { kind: 'move'; pointerId: number; index: number; start: Area; origin: Point; clientX: number; clientY: number; moved: boolean }
  | { kind: 'resize'; pointerId: number; index: number; handle: AreaHandle; start: Area; origin: Point };

function percentBox(area: Area): CSSProperties {
  return {
    left: `${area.x * 100}%`,
    top: `${area.y * 100}%`,
    width: `${area.width * 100}%`,
    height: `${area.height * 100}%`,
  };
}

function replaceAt(areas: Area[], index: number, area: Area): Area[] {
  return areas.map((current, other) => (other === index ? area : current));
}

interface AreaStageProps {
  areas: Area[];
  autoFocus?: boolean;
  copy: AreaEditorCopy;
  fixedAreas: FixedArea[];
  frameMs: number;
  full: boolean;
  minSize: number;
  onChange: (areas: Area[]) => void;
  onSelect: (index: number | null) => void;
  selected: number | null;
  sizeStyle: CSSProperties;
  videoUrl: string | null;
}

/**
 * The frame with its areas. Drag on the empty frame to draw an area; press an area to select it and drag to move it;
 * drag a selected area's edges or corners to resize it. Arrow keys nudge the selected area (shift for ten times as
 * far), Delete or Backspace removes it, Escape deselects. Pointer events throughout, so a finger works as a mouse does.
 */
function AreaStage({
  areas,
  autoFocus,
  copy,
  fixedAreas,
  frameMs,
  full,
  minSize,
  onChange,
  onSelect,
  selected,
  sizeStyle,
  videoUrl,
}: AreaStageProps) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const dragRef = useRef<Drag | null>(null);
  // the area being moved or resized, shown as it goes and handed on when the pointer lets go
  const [live, setLive] = useState<{ index: number; area: Area } | null>(null);
  const [draft, setDraft] = useState<Area | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);

  useEffect(() => {
    const video = videoRef.current;
    if (video && Number.isFinite(frameMs)) {
      video.currentTime = frameMs / 1000;
    }
  }, [frameMs, videoUrl]);

  useEffect(() => {
    if (autoFocus) stageRef.current?.focus({ preventScroll: true });
  }, [autoFocus]);

  function pointAt(clientX: number, clientY: number): Point {
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return { x: 0, y: 0 };
    return { x: (clientX - rect.left) / rect.width, y: (clientY - rect.top) / rect.height };
  }

  function stopDrag() {
    const drag = dragRef.current;
    dragRef.current = null;
    setLive(null);
    setDraft(null);
    setDragging(null);
    if (drag && stageRef.current?.hasPointerCapture(drag.pointerId)) {
      stageRef.current.releasePointerCapture(drag.pointerId);
    }
  }

  function handlePointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (dragRef.current || event.button !== 0) return; // a second finger, or a right click
    const stage = stageRef.current;
    if (!stage) return;
    const target = event.target as HTMLElement;
    const point = pointAt(event.clientX, event.clientY);
    const areaElement = target.closest<HTMLElement>('[data-area-index]');
    const index = areaElement ? Number(areaElement.dataset.areaIndex) : -1;
    const handle = target.closest<HTMLElement>('[data-handle]')?.dataset.handle as AreaHandle | undefined;
    // no text selection, and focus goes where this says rather than where the browser would put it
    event.preventDefault();

    if (areaElement && areas[index]) {
      onSelect(index);
      areaElement.focus({ preventScroll: true });
      dragRef.current =
        handle && index === selected
          ? { kind: 'resize', pointerId: event.pointerId, index, handle, start: areas[index], origin: point }
          : {
              kind: 'move',
              pointerId: event.pointerId,
              index,
              start: areas[index],
              origin: point,
              clientX: event.clientX,
              clientY: event.clientY,
              moved: false,
            };
      setDragging(handle && index === selected ? handle : null);
    } else {
      onSelect(null);
      stage.focus({ preventScroll: true });
      if (full) return;
      dragRef.current = {
        kind: 'draw',
        pointerId: event.pointerId,
        origin: clampPoint(point),
        clientX: event.clientX,
        clientY: event.clientY,
        moved: false,
      };
    }
    try {
      stage.setPointerCapture(event.pointerId);
    } catch {
      // a pointer that is already gone: the drag still follows it while it stays over the frame
    }
  }

  function handlePointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (!drag || event.pointerId !== drag.pointerId) return;
    const point = pointAt(event.clientX, event.clientY);
    if (drag.kind !== 'resize' && !drag.moved) {
      if (Math.hypot(event.clientX - drag.clientX, event.clientY - drag.clientY) < DRAG_THRESHOLD_PX) return;
      drag.moved = true;
      setDragging(drag.kind);
    }
    if (drag.kind === 'draw') {
      setDraft(areaFromPoints(drag.origin, point));
    } else if (drag.kind === 'move') {
      setLive({ index: drag.index, area: moveArea(drag.start, point.x - drag.origin.x, point.y - drag.origin.y, minSize) });
    } else {
      setLive({
        index: drag.index,
        area: resizeArea(drag.start, drag.handle, point.x - drag.origin.x, point.y - drag.origin.y, minSize),
      });
    }
  }

  function handlePointerUp(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (!drag || event.pointerId !== drag.pointerId) return;
    const point = pointAt(event.clientX, event.clientY);
    stopDrag();
    if (drag.kind === 'draw') {
      // a line drawn along one axis is a slip, not an area
      if (!drag.moved) return;
      const drawn = areaFromPoints(drag.origin, point);
      const rect = stageRef.current?.getBoundingClientRect();
      if (rect && (drawn.width * rect.width < DRAG_THRESHOLD_PX || drawn.height * rect.height < DRAG_THRESHOLD_PX)) return;
      onChange([...areas, roundArea(clampArea(drawn, minSize))]);
      onSelect(areas.length);
    } else if (drag.kind === 'move') {
      if (!drag.moved) return;
      const moved = moveArea(drag.start, point.x - drag.origin.x, point.y - drag.origin.y, minSize);
      onChange(replaceAt(areas, drag.index, roundArea(moved)));
    } else {
      const resized = resizeArea(drag.start, drag.handle, point.x - drag.origin.x, point.y - drag.origin.y, minSize);
      onChange(replaceAt(areas, drag.index, roundArea(resized)));
    }
  }

  function handleKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const stage = stageRef.current;
    if (event.key.startsWith('Arrow') || event.key === 'Delete' || event.key === 'Backspace') {
      // the page's own keys (arrows step through the steps) stay out of it while the frame has focus
      event.preventDefault();
      event.stopPropagation();
      if (selected === null || !areas[selected] || dragRef.current || !stage) return;
      if (event.key === 'Delete' || event.key === 'Backspace') {
        onChange(areas.filter((_area, other) => other !== selected));
        onSelect(null);
        stage.focus({ preventScroll: true });
        return;
      }
      const rect = stage.getBoundingClientRect();
      const nudged = nudgeArea(areas[selected], event.key, event.shiftKey, rect.width, rect.height, minSize);
      if (nudged) onChange(replaceAt(areas, selected, roundArea(nudged)));
    } else if (event.key === 'Escape' && (selected !== null || dragRef.current)) {
      // Escape first lets go of the area; only a second one reaches whatever is around the frame
      event.preventDefault();
      event.stopPropagation();
      stopDrag();
      onSelect(null);
      stage?.focus({ preventScroll: true });
    }
  }

  return (
    <div
      aria-label={copy.draw}
      className={`area-editor-stage ${full ? 'full' : ''}`}
      data-drag={dragging ?? undefined}
      onKeyDown={handleKeyDown}
      onLostPointerCapture={(event) => {
        if (dragRef.current?.pointerId === event.pointerId) stopDrag();
      }}
      onPointerCancel={(event) => {
        if (dragRef.current?.pointerId === event.pointerId) stopDrag();
      }}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      ref={stageRef}
      role="application"
      style={sizeStyle}
      tabIndex={0}
    >
      {videoUrl ? (
        <video
          className="area-editor-frame"
          muted
          onLoadedMetadata={(event) => {
            event.currentTarget.currentTime = frameMs / 1000;
          }}
          playsInline
          preload="auto"
          ref={videoRef}
          src={videoUrl}
        />
      ) : (
        <div className="area-editor-frame placeholder">select a recording to draw on its frames</div>
      )}
      {fixedAreas.map((fixed) => (
        <div className="area-editor-fixed" key={fixed.label} style={percentBox(fixed.area)}>
          <span>{fixed.label}</span>
        </div>
      ))}
      {areas.map((area, index) => {
        const isSelected = index === selected;
        const shown = live && live.index === index ? live.area : area;
        return (
          <div
            aria-label={`${copy.noun} ${index + 1}`}
            aria-pressed={isSelected}
            className={`area-editor-box ${isSelected ? 'selected' : ''}`}
            data-area-index={index}
            key={index}
            onFocus={() => onSelect(index)}
            role="button"
            style={percentBox(shown)}
            tabIndex={0}
          >
            {isSelected
              ? AREA_HANDLES.map((handle) => (
                  <span aria-hidden="true" className={`area-editor-handle ${handle}`} data-handle={handle} key={handle} />
                ))
              : null}
          </div>
        );
      })}
      {draft ? <div className="area-editor-box draft" style={percentBox(draft)} /> : null}
    </div>
  );
}

/** Measures the space a box has, so the enlarged frame can be as large as fits. */
function useBoxSize(ref: { current: HTMLElement | null }, active: boolean): { width: number; height: number } {
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const element = ref.current;
    if (!active || !element) return;
    const measure = () => {
      // the content box: the padding is room for the grips that stand out past the frame
      const style = getComputedStyle(element);
      setSize({
        width: element.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
        height: element.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom),
      });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [active, ref]);
  return size;
}

/**
 * Draw, move and resize boxes on a frame of a recording. Areas come in and go out as shares of the frame (0 to 1);
 * fixed areas are shown but cannot be changed. "enlarge" opens the same areas on a frame that uses most of the
 * window; both edit the same areas, and a change shows in both.
 */
export function AreaEditor({
  videoUrl,
  width,
  height,
  durationMs,
  areas,
  onChange,
  fixedAreas = [],
  maxAreas = Number.POSITIVE_INFINITY,
  minSize = MIN_AREA_SIZE,
  copy,
}: AreaEditorProps) {
  const [frameMs, setFrameMs] = useState(Math.min(500, Math.max(0, durationMs - 1)));
  const [selected, setSelected] = useState<number | null>(null);
  const [enlarged, setEnlarged] = useState(false);
  const enlargeRef = useRef<HTMLButtonElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const wellRef = useRef<HTMLDivElement | null>(null);
  const wasEnlarged = useRef(false);
  const titleId = useId();
  const well = useBoxSize(wellRef, enlarged);

  const aspect = width > 0 && height > 0 ? width / height : 16 / 9;
  const full = areas.length >= maxAreas;
  const selectedIndex = selected !== null && selected < areas.length ? selected : null;

  useEffect(() => {
    // areas changed from outside (reset, another recording): a selection past the end goes
    if (selected !== null && selected >= areas.length) setSelected(null);
  }, [areas.length, selected]);

  useEffect(() => {
    // focus goes back to "enlarge" when the enlarged view closes
    if (wasEnlarged.current && !enlarged) enlargeRef.current?.focus({ preventScroll: true });
    wasEnlarged.current = enlarged;
  }, [enlarged]);

  function handleDialogKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    // no key reaches the page behind (space plays the preview there, k marks a step)
    event.stopPropagation();
    if (event.key === 'Escape') {
      event.preventDefault();
      setEnlarged(false);
    } else if (event.key === 'Tab') {
      // focus stays in the dialog
      const stops = [
        ...(dialogRef.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), [tabindex="0"]') ?? []),
      ];
      if (!stops.length) return;
      const here = stops.indexOf(document.activeElement as HTMLElement);
      const next = here === -1 ? 0 : (here + (event.shiftKey ? -1 : 1) + stops.length) % stops.length;
      event.preventDefault();
      stops[next]?.focus();
    }
  }

  const stageProps = {
    areas,
    copy,
    fixedAreas,
    frameMs,
    full,
    minSize,
    onChange,
    onSelect: setSelected,
    selected: selectedIndex,
    videoUrl,
  };

  const scrubber = (
    <label className="area-editor-scrub">
      <span>frame</span>
      <input
        aria-label="frame to draw on"
        disabled={!videoUrl || durationMs <= 0}
        max={Math.max(0, durationMs - 1)}
        min={0}
        onChange={(event) => setFrameMs(Number(event.target.value))}
        step={100}
        style={rangeFillStyle(frameMs, 0, Math.max(0, durationMs - 1))}
        type="range"
        value={frameMs}
      />
      <span className="area-editor-scrub-time">{(frameMs / 1000).toFixed(1)}s</span>
    </label>
  );

  /** These buttons go away once pressed, so focus moves to the frame of the same view (keys keep working there). */
  function focusFrame(button: HTMLElement) {
    button
      .closest('.area-editor-dialog, .area-editor')
      ?.querySelector<HTMLElement>('.area-editor-stage')
      ?.focus({ preventScroll: true });
  }

  function footer(extra: ReactNode) {
    let line: string;
    if (selectedIndex !== null) {
      line = 'drag to move, drag an edge or corner to resize, arrow keys to nudge';
    } else if (!areas.length) {
      line = copy.empty;
    } else if (full) {
      line = `${copy.count(areas.length)}, the most there can be; click one to move, resize or remove it`;
    } else {
      line = `${copy.count(areas.length)}; click one to move, resize or remove it`;
    }
    return (
      <div className="area-editor-footer">
        <span aria-live="polite">{line}</span>
        <span className="area-editor-actions">
          {selectedIndex !== null ? (
            <button
              className="analysis-task-link subtle"
              onClick={(event) => {
                focusFrame(event.currentTarget);
                onChange(areas.filter((_area, other) => other !== selectedIndex));
                setSelected(null);
              }}
              type="button"
            >
              remove
            </button>
          ) : null}
          {areas.length ? (
            <button
              className="analysis-task-link subtle"
              onClick={(event) => {
                focusFrame(event.currentTarget);
                onChange([]);
                setSelected(null);
              }}
              type="button"
            >
              clear all
            </button>
          ) : null}
          {extra}
        </span>
      </div>
    );
  }

  const fitted = fitInside(well.width, well.height, aspect);

  return (
    <div className="area-editor">
      <AreaStage
        {...stageProps}
        sizeStyle={{ aspectRatio: `${width || 16} / ${height || 9}`, width: `min(100%, ${INLINE_MAX_HEIGHT * aspect}px)` }}
      />
      {scrubber}
      {footer(
        <button
          aria-haspopup="dialog"
          className="analysis-task-link subtle"
          onClick={() => setEnlarged(true)}
          ref={enlargeRef}
          type="button"
        >
          enlarge
        </button>,
      )}
      {enlarged
        ? createPortal(
            <div
              className="area-editor-overlay"
              onPointerDown={(event) => {
                if (event.target === event.currentTarget) setEnlarged(false);
              }}
            >
              <div
                aria-labelledby={titleId}
                aria-modal="true"
                className="area-editor-dialog"
                onKeyDown={handleDialogKeyDown}
                ref={dialogRef}
                role="dialog"
              >
                <div className="area-editor-dialog-head">
                  <h2 id={titleId}>{copy.title}</h2>
                  <button className="analysis-pill success" onClick={() => setEnlarged(false)} type="button">
                    done
                  </button>
                </div>
                <div className="area-editor-well" ref={wellRef}>
                  {fitted.width > 0 && fitted.height > 0 ? (
                    <AreaStage
                      {...stageProps}
                      autoFocus
                      sizeStyle={{ width: `${Math.floor(fitted.width)}px`, height: `${Math.floor(fitted.height)}px` }}
                    />
                  ) : null}
                </div>
                {scrubber}
                {footer(null)}
              </div>
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}
