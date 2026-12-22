"use client";

import { Keyboard, Play, Plus, Repeat, TriangleAlert, ZoomIn } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { formatTime, parseTime } from "@/lib/shared/time";
import type { MediaInfo, Segment } from "@/lib/shared/types";
import { useApp } from "./app-context";
import { ClipsPanel } from "./clips-panel";
import { OptionsPanel } from "./options-panel";
import { Player, type PlayerHandle } from "./player";
import { MIN_SELECTION, Timeline } from "./timeline";
import { Badge, Button, Card, Modal, cx } from "./ui";

const defaultEnd = (duration: number) => (duration > 90 ? 30 : duration);
const round = (t: number) => Math.round(t * 1000) / 1000;

function TimeInput({ label, value, onCommit, testId }: { label: string; value: number; onCommit: (t: number) => void; testId: string }) {
  const { t } = useApp();
  // A draft exists only while the user is typing, so dragging the timeline always shows through.
  const [draft, setDraft] = useState<string | null>(null);
  const pending = useRef<string | null>(null);
  const [invalid, setInvalid] = useState(false);
  const change = (text: string | null) => {
    pending.current = text;
    setDraft(text);
  };
  const commit = () => {
    const text = pending.current;
    if (text === null) return;
    change(null);
    const parsed = parseTime(text);
    setInvalid(parsed === null);
    if (parsed !== null) onCommit(parsed);
  };
  return (
    <label className="flex flex-col gap-1">
      <span className="text-[11px] font-semibold uppercase tracking-wide text-muted">{label}</span>
      <input
        data-testid={testId}
        value={draft ?? formatTime(value, { ms: true })}
        onFocus={(e) => {
          setInvalid(false);
          e.currentTarget.select();
        }}
        onChange={(e) => change(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
          if (e.key === "Escape") {
            change(null);
            e.currentTarget.blur();
          }
        }}
        aria-invalid={invalid}
        title={invalid ? t.editor.invalidTime : "h:mm:ss.ms"}
        className={cx("h-9 w-32 rounded-lg border bg-canvas px-2.5 font-mono text-sm outline-none focus:border-accent", invalid ? "border-bad" : "border-line")}
      />
    </label>
  );
}

export function Editor({ media, active, onClose }: { media: MediaInfo; active: boolean; onClose: () => void }) {
  const { t } = useApp();
  const [duration, setDuration] = useState(media.duration ?? 0);
  const [selection, setSelection] = useState<Segment>({ start: 0, end: defaultEnd(media.duration ?? 0) });
  const [time, setTime] = useState(0);
  const [clips, setClips] = useState<Segment[]>([]);
  const [merge, setMerge] = useState(false);
  const [mode, setMode] = useState<"range" | "full">("range");
  const [zoom, setZoom] = useState(1);
  const [loop, setLoop] = useState(false);
  const [help, setHelp] = useState(false);
  const player = useRef<PlayerHandle>(null);
  const fps = Math.round(Math.max(0, ...media.formats.map((f) => f.fps ?? 0))) || 30;

  const onDuration = useCallback(
    (value: number) => {
      if (media.duration) return;
      setDuration(value);
      setSelection((s) => (s.end > 0 ? s : { start: 0, end: defaultEnd(value) }));
    },
    [media.duration],
  );

  const setStart = useCallback(
    (value: number) =>
      setSelection((s) => {
        const start = round(Math.max(0, Math.min(value, duration - MIN_SELECTION)));
        return { ...s, start, end: start >= s.end - MIN_SELECTION ? duration : s.end };
      }),
    [duration],
  );
  const setEnd = useCallback(
    (value: number) =>
      setSelection((s) => {
        const end = round(Math.min(duration, Math.max(value, MIN_SELECTION)));
        return { ...s, end, start: end <= s.start + MIN_SELECTION ? 0 : s.start };
      }),
    [duration],
  );

  const playSelection = useCallback((repeat: boolean) => player.current?.playRange(selection.start, selection.end, repeat), [selection]);

  useEffect(() => {
    if (!active) player.current?.pause();
  }, [active]);

  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (e.ctrlKey || e.metaKey || e.altKey || target.closest("input, textarea, select, [role=slider], [role=dialog]")) return;
      const p = player.current;
      if (!p || (e.key === " " && target.closest("button"))) return;
      const actions: Record<string, () => void> = {
        " ": () => p.toggle(),
        i: () => setStart(p.currentTime()),
        ı: () => setStart(p.currentTime()),
        o: () => setEnd(p.currentTime()),
        ArrowLeft: () => p.step(e.shiftKey ? -1 : -5),
        ArrowRight: () => p.step(e.shiftKey ? 1 : 5),
        ",": () => p.step(-1 / fps),
        ".": () => p.step(1 / fps),
        l: () => {
          setLoop(true);
          playSelection(true);
        },
      };
      const action = actions[e.key.length === 1 ? e.key.toLocaleLowerCase("en") : e.key];
      if (action) {
        e.preventDefault();
        action();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, fps, setStart, setEnd, playSelection]);

  const length = Math.max(0, selection.end - selection.start);

  return (
    <div className="mx-auto grid w-full max-w-[1500px] items-start gap-5 p-4 lg:grid-cols-[minmax(0,1fr)_330px] lg:p-5 2xl:grid-cols-[minmax(0,1fr)_380px]">
      <div className="min-w-0 space-y-4">
        <div className="flex items-center gap-3">
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-base font-semibold" title={media.title}>
              {media.title}
            </h2>
            <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-muted">
              <Badge tone="accent">{media.extractor === "local" ? media.url.split(/[\\/]/).pop() : media.extractor}</Badge>
              {media.uploader && <span className="truncate">{media.uploader}</span>}
              {duration > 0 && <Badge>{formatTime(duration)}</Badge>}
              {media.formats.some((f) => f.quality) && <Badge>{Math.max(...media.formats.map((f) => f.quality ?? 0))}p</Badge>}
            </div>
          </div>
          <Button onClick={onClose}>
            <Plus className="h-4 w-4" /> {t.editor.newVideo}
          </Button>
        </div>

        {media.isLive && (
          <div className="flex gap-2 rounded-xl border border-clip/40 bg-clip/10 p-3 text-sm">
            <TriangleAlert className="h-4 w-4 shrink-0 text-clip" /> {t.editor.live}
          </div>
        )}

        <Player ref={player} media={media} duration={duration} fps={fps} onTime={setTime} onDuration={onDuration} />

        <Card className="p-3">
          <div className="mb-2 flex flex-wrap items-center gap-2">
            <Button size="sm" onClick={() => playSelection(loop)}>
              <Play className="h-3.5 w-3.5" /> {t.editor.playSelection}
            </Button>
            <Button size="sm" variant="ghost" aria-pressed={loop} onClick={() => setLoop(!loop)} className={loop ? "!bg-accent-soft !text-accent" : ""}>
              <Repeat className="h-3.5 w-3.5" /> {t.editor.loop}
            </Button>
            <div className="flex-1" />
            <label className="flex items-center gap-2 text-xs text-muted">
              <ZoomIn className="h-3.5 w-3.5" />
              <input type="range" min={1} max={Math.max(2, Math.min(40, Math.ceil(duration / 10)))} step={1} value={zoom} onChange={(e) => setZoom(Number(e.target.value))} aria-label={t.editor.zoom} className="w-28" />
              <span className="w-7 tabular-nums">{zoom}×</span>
            </label>
            <Button size="icon" variant="ghost" onClick={() => setHelp(true)} aria-label={t.editor.shortcuts} title={t.editor.shortcuts}>
              <Keyboard className="h-4 w-4" />
            </Button>
          </div>

          <Timeline
            media={media}
            duration={duration}
            selection={selection}
            onSelection={(update) => {
              setSelection(update);
              setMode("range");
            }}
            time={time}
            onSeek={(t2) => player.current?.seek(t2)}
            clips={clips}
            zoom={zoom}
          />

          <div className="mt-2 flex flex-wrap items-end gap-3">
            <div className="flex items-end gap-1.5">
              <TimeInput testId="start-input" label={t.editor.start} value={selection.start} onCommit={(v) => { setStart(v); player.current?.seek(v); }} />
              <Button size="sm" variant="ghost" className="h-9" title={t.editor.setStart} onClick={() => setStart(player.current?.currentTime() ?? 0)}>
                ⇤ I
              </Button>
            </div>
            <div className="flex items-end gap-1.5">
              <TimeInput testId="end-input" label={t.editor.end} value={selection.end} onCommit={(v) => { setEnd(v); player.current?.seek(v); }} />
              <Button size="sm" variant="ghost" className="h-9" title={t.editor.setEnd} onClick={() => setEnd(player.current?.currentTime() ?? duration)}>
                O ⇥
              </Button>
            </div>
            <div className="flex h-9 items-center rounded-lg bg-clip/12 px-3 text-sm">
              <span className="mr-1.5 text-xs text-muted">{t.editor.length}</span>
              <span data-testid="selection-length" className="font-mono font-semibold text-clip">{formatTime(length, { ms: true })}</span>
            </div>
            <div className="flex-1" />
            <Button onClick={() => setClips((c) => [...c, { ...selection }])} disabled={length < MIN_SELECTION}>
              <Plus className="h-4 w-4" /> {t.editor.addClip}
            </Button>
          </div>
        </Card>

        <ClipsPanel
          media={media}
          duration={duration}
          selection={selection}
          onSelect={(s) => {
            setSelection({ start: s.start, end: Math.min(s.end, duration || s.end) });
            player.current?.seek(s.start);
            setMode("range");
          }}
          onPlay={(s) => player.current?.playRange(s.start, s.end, false)}
          clips={clips}
          setClips={setClips}
          merge={merge}
          setMerge={setMerge}
          time={time}
        />
      </div>

      <div className="lg:sticky lg:top-5">
        <OptionsPanel media={media} duration={duration} mode={mode} setMode={setMode} selection={selection} clips={clips} merge={merge} />
      </div>

      {help && (
        <Modal title={t.editor.shortcuts} onClose={() => setHelp(false)}>
          <ul className="space-y-2">
            {t.editor.shortcutList.map(([key, action]) => (
              <li key={key} className="flex justify-between gap-4 text-sm">
                <kbd className="rounded-md border border-line bg-raised px-2 py-0.5 font-mono text-xs">{key}</kbd>
                <span className="text-muted">{action}</span>
              </li>
            ))}
          </ul>
        </Modal>
      )}
    </div>
  );
}
