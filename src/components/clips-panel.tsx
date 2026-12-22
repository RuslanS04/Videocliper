"use client";

import { Download, Layers, ListPlus, Play, Scissors, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import { api, asRequestError } from "@/lib/client/api";
import { formatTime } from "@/lib/shared/time";
import type { Cue, MediaInfo, Segment, SubtitleTrack } from "@/lib/shared/types";
import { useApp } from "./app-context";
import { Badge, Button, Card, Select, Toggle, cx } from "./ui";

const trackKey = (t: SubtitleTrack) => `${t.auto ? "a" : "s"}:${t.lang}`;

function preferredTrack(tracks: SubtitleTrack[], lang: string): string {
  const found =
    tracks.find((t) => !t.auto && t.lang.startsWith(lang)) ??
    tracks.find((t) => !t.auto && t.lang.startsWith("en")) ??
    tracks.find((t) => t.auto && t.lang.endsWith("-orig")) ??
    tracks[0];
  return found ? trackKey(found) : "";
}

function Transcript({ media, selection, onSelect, time }: { media: MediaInfo; selection: Segment; onSelect: (s: Segment) => void; time: number }) {
  const { t, settings, errorText } = useApp();
  const [track, setTrack] = useState(() => preferredTrack(media.subtitles, settings.language));
  const [cues, setCues] = useState<Cue[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [pending, setPending] = useState<number | null>(null);
  const [kind, lang] = track.split(":");
  const query = `lang=${encodeURIComponent(lang ?? "")}${kind === "a" ? "&auto=1" : ""}`;

  const load = async (key = track) => {
    setLoading(true);
    setError(null);
    try {
      const [k, l] = key.split(":");
      const result = await api<{ cues: Cue[] }>(`/api/media/${media.id}/subtitles?lang=${encodeURIComponent(l)}${k === "a" ? "&auto=1" : ""}`);
      setCues(result.cues);
    } catch (failure) {
      const e = asRequestError(failure);
      setError(`${errorText(e.code).title}: ${e.message}`);
    } finally {
      setLoading(false);
    }
  };

  const visible = useMemo(() => {
    const needle = search.trim().toLocaleLowerCase();
    return (cues ?? []).filter((c) => !needle || c.text.toLocaleLowerCase().includes(needle));
  }, [cues, search]);

  if (!media.subtitles.length) return <p className="p-4 text-sm text-muted">{t.editor.noSubtitles}</p>;

  const pick = (cue: Cue) => {
    if (pending !== null && cue.end > pending) {
      onSelect({ start: pending, end: cue.end });
      setPending(null);
    } else {
      onSelect({ start: cue.start, end: cue.end });
      setPending(cue.start);
    }
  };

  return (
    <div className="space-y-2 p-3">
      <div className="flex flex-wrap gap-2">
        <Select
          className="!w-56"
          value={track}
          onChange={(value) => {
            setTrack(value);
            if (cues) void load(value);
          }}
          options={media.subtitles.map((s) => ({ value: trackKey(s), label: s.auto ? `${s.name} (${t.editor.autoCaption})` : s.name }))}
        />
        {!cues ? (
          <Button variant="primary" loading={loading} onClick={() => load()}>
            {t.editor.loadTranscript}
          </Button>
        ) : (
          <>
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t.common.search}
              className="h-9 min-w-0 flex-1 rounded-lg border border-line bg-canvas px-2.5 text-sm outline-none focus:border-accent"
            />
            <a
              href={`/api/media/${media.id}/subtitles?${query}&download=1&start=${selection.start}&end=${selection.end}`}
              className="inline-flex h-9 items-center gap-2 rounded-lg border border-line px-3 text-sm hover:bg-raised"
            >
              <Download className="h-4 w-4" /> {t.editor.downloadSrt}
            </a>
          </>
        )}
      </div>
      {error && <p className="text-xs text-bad">{error}</p>}
      {cues && <p className="text-xs text-muted">{t.editor.transcriptHint}</p>}
      {cues && (
        <ul className="max-h-72 overflow-y-auto rounded-xl border border-line">
          {visible.map((cue, i) => {
            const inside = cue.start >= selection.start - 0.01 && cue.end <= selection.end + 0.01;
            const current = time >= cue.start && time < cue.end;
            return (
              <li key={`${cue.start}-${i}`} style={{ contentVisibility: "auto", containIntrinsicSize: "36px" }}>
                <button
                  type="button"
                  onClick={() => pick(cue)}
                  className={cx("flex w-full cursor-pointer gap-3 px-3 py-1.5 text-left text-sm hover:bg-raised", inside && "bg-clip/10", current && "font-semibold")}
                >
                  <span className="w-14 shrink-0 font-mono text-xs leading-5 text-muted">{formatTime(cue.start)}</span>
                  <span>{cue.text}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

export function ClipsPanel({
  media,
  duration,
  selection,
  onSelect,
  onPlay,
  clips,
  setClips,
  merge,
  setMerge,
  time,
}: {
  media: MediaInfo;
  duration: number;
  selection: Segment;
  onSelect: (segment: Segment) => void;
  onPlay: (segment: Segment) => void;
  clips: Segment[];
  setClips: React.Dispatch<React.SetStateAction<Segment[]>>;
  merge: boolean;
  setMerge: (value: boolean) => void;
  time: number;
}) {
  const { t } = useApp();
  const [tab, setTab] = useState<"clips" | "transcript" | "chapters">("clips");
  const [every, setEvery] = useState("60");

  const split = () => {
    const size = Number(every);
    if (!(size >= 1)) return;
    const parts: Segment[] = [];
    for (let start = selection.start; start < selection.end - 0.5 && parts.length < 100; start += size) {
      parts.push({ start, end: Math.min(selection.end, start + size) });
    }
    setClips(parts);
  };

  const tabs = [
    { id: "clips" as const, label: t.editor.clips, count: clips.length },
    { id: "transcript" as const, label: t.editor.transcript, count: media.subtitles.length ? undefined : 0 },
    { id: "chapters" as const, label: t.editor.chapters, count: media.chapters.length },
  ];

  return (
    <Card>
      <div className="flex gap-1 border-b border-line px-2 pt-2" role="tablist">
        {tabs.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            onClick={() => setTab(item.id)}
            className={cx(
              "-mb-px cursor-pointer border-b-2 px-3 py-2 text-sm font-medium",
              tab === item.id ? "border-accent text-ink" : "border-transparent text-muted hover:text-ink",
            )}
          >
            {item.label}
            {!!item.count && <span className="ml-1.5 rounded-full bg-raised px-1.5 text-xs">{item.count}</span>}
          </button>
        ))}
      </div>

      {tab === "clips" && (
        <div className="p-3">
          {!clips.length && <p className="px-1 py-2 text-sm text-muted">{t.editor.noClips}</p>}
          <ul className="space-y-1.5">
            {clips.map((clip, i) => (
              <li key={i} className="flex flex-wrap items-center gap-2 rounded-xl bg-raised px-3 py-2">
                <Badge tone="accent">{i + 1}</Badge>
                <input
                  value={clip.name ?? ""}
                  placeholder={t.editor.clipName(i + 1)}
                  onChange={(e) => setClips((list) => list.map((c, j) => (j === i ? { ...c, name: e.target.value } : c)))}
                  className="h-7 w-40 rounded-md border border-transparent bg-transparent px-1.5 text-sm outline-none focus:border-line focus:bg-surface"
                />
                <button type="button" onClick={() => onSelect(clip)} className="cursor-pointer font-mono text-xs text-muted hover:text-ink">
                  {formatTime(clip.start, { ms: true })} – {formatTime(clip.end, { ms: true })}
                </button>
                <Badge tone="clip">{formatTime(clip.end - clip.start)}</Badge>
                <div className="ml-auto flex">
                  <Button size="icon" variant="ghost" className="!h-7 !w-7" onClick={() => onPlay(clip)} aria-label="Play">
                    <Play className="h-3.5 w-3.5" />
                  </Button>
                  <Button size="icon" variant="ghost" className="!h-7 !w-7" onClick={() => setClips((list) => list.map((c, j) => (j === i ? { ...selection, name: c.name } : c)))} aria-label={t.editor.setStart} title={t.common.change}>
                    <Scissors className="h-3.5 w-3.5" />
                  </Button>
                  <Button size="icon" variant="ghost" className="!h-7 !w-7" onClick={() => setClips((list) => list.filter((_, j) => j !== i))} aria-label={t.common.delete}>
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </li>
            ))}
          </ul>
          <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-line pt-3">
            <span className="text-xs text-muted">{t.editor.splitEvery}</span>
            <input value={every} onChange={(e) => setEvery(e.target.value.replace(/[^\d.]/g, ""))} inputMode="decimal" className="h-8 w-20 rounded-md border border-line bg-canvas px-2 text-sm" />
            <Button size="sm" onClick={split} disabled={!duration}>
              <Layers className="h-3.5 w-3.5" /> {t.editor.split}
            </Button>
            {clips.length > 0 && (
              <Button size="sm" variant="ghost" onClick={() => setClips([])}>
                {t.editor.clearClips}
              </Button>
            )}
            <div className="ml-auto">
              <Toggle checked={merge && clips.length > 1} disabled={clips.length < 2} onChange={setMerge} label={t.editor.merge} />
            </div>
          </div>
        </div>
      )}

      {tab === "transcript" && <Transcript media={media} selection={selection} onSelect={onSelect} time={time} />}

      {tab === "chapters" && (
        <div className="p-3">
          {!media.chapters.length ? (
            <p className="px-1 py-2 text-sm text-muted">{t.editor.noChapters}</p>
          ) : (
            <>
              <Button size="sm" className="mb-2" onClick={() => setClips(media.chapters.map((c) => ({ start: c.start, end: c.end, name: c.title })))}>
                <ListPlus className="h-3.5 w-3.5" /> {t.editor.addChapters}
              </Button>
              <ul className="max-h-72 overflow-y-auto rounded-xl border border-line">
                {media.chapters.map((chapter) => (
                  <li key={`${chapter.start}-${chapter.title}`}>
                    <button type="button" onClick={() => onSelect(chapter)} className="flex w-full cursor-pointer gap-3 px-3 py-2 text-left text-sm hover:bg-raised">
                      <span className="w-16 shrink-0 font-mono text-xs text-muted">{formatTime(chapter.start)}</span>
                      <span className="flex-1">{chapter.title}</span>
                      <span className="text-xs text-muted">{formatTime(chapter.end - chapter.start)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </Card>
  );
}
