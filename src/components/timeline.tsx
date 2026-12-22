"use client";

import { GripVertical } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { formatTime } from "@/lib/shared/time";
import type { MediaInfo, Segment } from "@/lib/shared/types";

const TICKS = [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600];
export const MIN_SELECTION = 0.1;

type DragMode = "start" | "end" | "move" | "seek";

export function Timeline({
  media,
  duration,
  selection,
  onSelection,
  time,
  onSeek,
  clips,
  zoom,
}: {
  media: MediaInfo;
  duration: number;
  selection: Segment;
  onSelection: (update: (current: Segment) => Segment) => void;
  time: number;
  onSeek: (time: number) => void;
  clips: Segment[];
  zoom: number;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(800);
  const [hover, setHover] = useState<number | null>(null);
  const hasVideo = media.formats.some((f) => f.hasVideo);

  useEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width || 800));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // Keep the selection start visible when zooming.
  useEffect(() => {
    const element = scroller.current;
    if (element && zoom > 1 && duration) element.scrollLeft = (selection.start / duration) * element.scrollWidth - element.clientWidth / 3;
    // Only react to zoom changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [zoom]);

  const percent = (t: number) => `${duration ? (Math.max(0, Math.min(t, duration)) / duration) * 100 : 0}%`;
  const timeAt = (clientX: number) => {
    const rect = track.current!.getBoundingClientRect();
    return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)) * duration;
  };

  const drag = (mode: DragMode) => (event: React.PointerEvent) => {
    if (event.button !== 0 || !duration) return;
    event.preventDefault();
    event.stopPropagation();
    // Commit a time typed but not yet confirmed before the drag changes the selection.
    if (document.activeElement instanceof HTMLInputElement) document.activeElement.blur();
    const origin = timeAt(event.clientX);
    const initial = selection;
    let base: Segment | null = null;
    const apply = (clientX: number) => {
      const t = Math.round(timeAt(clientX) * 1000) / 1000;
      if (mode === "seek") return onSeek(t);
      if (mode === "start") {
        onSelection((s) => ({ ...s, start: Math.max(0, Math.min(t, s.end - MIN_SELECTION)) }));
        onSeek(Math.max(0, Math.min(t, initial.end - MIN_SELECTION)));
      } else if (mode === "end") {
        onSelection((s) => ({ ...s, end: Math.min(duration, Math.max(t, s.start + MIN_SELECTION)) }));
        onSeek(Math.min(duration, Math.max(t, initial.start + MIN_SELECTION)));
      } else {
        onSelection((s) => {
          base ??= s;
          const length = base.end - base.start;
          const start = Math.round(Math.max(0, Math.min(duration - length, base.start + (t - origin))) * 1000) / 1000;
          return { ...s, start, end: start + length };
        });
        onSeek(Math.max(0, initial.start + (t - origin)));
      }
    };
    if (mode === "seek") apply(event.clientX);
    const move = (e: PointerEvent) => apply(e.clientX);
    const up = (e: PointerEvent) => {
      window.removeEventListener("pointermove", move);
      // A click on the selected area (without dragging) seeks instead of moving.
      if (mode === "move" && Math.abs(timeAt(e.clientX) - origin) < duration / 1000) onSeek(timeAt(e.clientX));
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up, { once: true });
  };

  const keys = (edge: "start" | "end") => (event: React.KeyboardEvent) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    event.stopPropagation();
    const delta = (event.key === "ArrowLeft" ? -1 : 1) * (event.shiftKey ? 1 : 0.1);
    const value =
      edge === "start"
        ? Math.max(0, Math.min(selection.end - MIN_SELECTION, selection.start + delta))
        : Math.min(duration, Math.max(selection.start + MIN_SELECTION, selection.end + delta));
    onSelection((s) => ({ ...s, [edge]: Math.round(value * 1000) / 1000 }));
    onSeek(value);
  };

  const inner = width * zoom;
  const tick = TICKS.find((s) => (s / Math.max(duration, 1)) * inner >= 70) ?? 3600;
  const ticks = duration ? Array.from({ length: Math.floor(duration / tick) + 1 }, (_, i) => i * tick) : [];
  const frameCount = hasVideo ? Math.max(6, Math.min(80, Math.round(inner / 96))) : 0;

  return (
    <div ref={scroller} className="overflow-x-auto pb-1">
      <div style={{ width: `${zoom * 100}%` }} className="min-w-full select-none">
        <div className="relative h-5 text-[10px] text-muted">
          {ticks.map((t) => (
            <span
              key={t}
              className={`absolute top-0 whitespace-nowrap ${t === 0 ? "" : t / duration > 0.96 ? "-translate-x-full" : "-translate-x-1/2"}`}
              style={{ left: percent(t) }}
            >
              {formatTime(t)}
            </span>
          ))}
        </div>
        <div
          ref={track}
          data-testid="timeline"
          className="relative h-[72px] cursor-pointer touch-none rounded-lg"
          onPointerDown={drag("seek")}
          onPointerMove={(e) => setHover(timeAt(e.clientX))}
          onPointerLeave={() => setHover(null)}
        >
          <div className="absolute inset-0 overflow-hidden rounded-lg bg-raised">
            {hasVideo && duration ? (
              <div className="flex h-full">
                {Array.from({ length: frameCount }, (_, i) => {
                  const at = Math.round(((i + 0.5) * duration * 10) / frameCount) / 10;
                  return (
                    <div key={i} className="h-full min-w-0 flex-1 overflow-hidden">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={`/api/media/${media.id}/frame?t=${at}`}
                        alt=""
                        loading="lazy"
                        draggable={false}
                        className="h-full w-full object-cover opacity-0 transition-opacity duration-500"
                        onLoad={(e) => e.currentTarget.classList.remove("opacity-0")}
                      />
                    </div>
                  );
                })}
              </div>
            ) : duration && duration <= 3600 ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={`/api/media/${media.id}/waveform`} alt="" draggable={false} className="h-full w-full" />
            ) : null}
          </div>
          <div className="absolute inset-y-0 left-0 rounded-l-lg bg-black/55" style={{ width: percent(selection.start) }} />
          <div className="absolute inset-y-0 right-0 rounded-r-lg bg-black/55" style={{ left: percent(selection.end) }} />
          <div
            className="absolute inset-y-0 cursor-grab border-y-[3px] border-clip active:cursor-grabbing"
            style={{ left: percent(selection.start), width: `calc(${percent(selection.end)} - ${percent(selection.start)})` }}
            onPointerDown={drag("move")}
          >
            {(["start", "end"] as const).map((edge) => (
              <div
                key={edge}
                role="slider"
                tabIndex={0}
                aria-label={edge}
                aria-valuemin={0}
                aria-valuemax={duration}
                aria-valuenow={selection[edge]}
                data-testid={`handle-${edge}`}
                onPointerDown={drag(edge)}
                onKeyDown={keys(edge)}
                className={`absolute -inset-y-[3px] grid w-3.5 cursor-ew-resize place-items-center bg-clip text-black/70 ${
                  edge === "start" ? "-left-3.5 rounded-l-md" : "-right-3.5 rounded-r-md"
                }`}
              >
                <GripVertical className="h-4 w-4" />
              </div>
            ))}
          </div>
          <div className="pointer-events-none absolute -inset-y-1 w-0.5 rounded-full bg-white shadow-[0_0_6px_rgba(0,0,0,0.8)]" style={{ left: percent(time) }} />
          {hover !== null && (
            <div className="pointer-events-none absolute -top-6 -translate-x-1/2 rounded bg-ink px-1.5 py-0.5 font-mono text-[10px] text-canvas" style={{ left: percent(hover) }}>
              {formatTime(hover, { ms: true })}
            </div>
          )}
        </div>
        <div className="relative mt-1 h-1.5">
          {clips.map((clip, i) => (
            <div
              key={i}
              title={clip.name ?? `${i + 1}`}
              className="absolute h-1.5 rounded-full bg-accent"
              style={{ left: percent(clip.start), width: `calc(${percent(clip.end)} - ${percent(clip.start)})` }}
            />
          ))}
        </div>
      </div>
    </div>
  );
}
