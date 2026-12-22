"use client";

import { ChevronDown, Download, FolderOpen, Scissors, Zap } from "lucide-react";
import { useState } from "react";
import { api, asRequestError } from "@/lib/client/api";
import { desktop } from "@/lib/client/desktop";
import { availableFps, availableQualities, estimateSize, pickQuality, selectFormats, videoReencodeReasons } from "@/lib/shared/formats";
import { formatBytes, formatTime } from "@/lib/shared/time";
import {
  AUDIO_CONTAINERS,
  isAudioContainer,
  VIDEO_CONTAINERS,
  type AudioBitrate,
  type AudioContainer,
  type JobView,
  type MediaInfo,
  type OutputOptions,
  type Segment,
  type SubtitleMode,
  type VideoContainer,
  type VideoCodecPref,
} from "@/lib/shared/types";
import { useApp } from "./app-context";
import { Badge, Button, Card, Field, ProgressBar, Segmented, Select, Toggle, cx } from "./ui";

const CODEC_LABELS: Record<string, string> = { h264: "H.264", h265: "H.265", vp9: "VP9", av1: "AV1", aac: "AAC", opus: "Opus", mp3: "MP3" };

function languageName(code: string, locale: string): string {
  try {
    return new Intl.DisplayNames([locale], { type: "language" }).of(code) ?? code;
  } catch {
    return code;
  }
}

function LatestJobs({ media }: { media: MediaInfo }) {
  const { jobs, t, navigate, errorText } = useApp();
  const recent = jobs.filter((j) => j.sourceUrl === media.url).slice(0, 3);
  if (!recent.length) return null;
  return (
    <div className="space-y-2 border-t border-line pt-3">
      {recent.map((job: JobView) => (
        <button key={job.id} type="button" onClick={() => navigate("queue")} className="block w-full cursor-pointer space-y-1 text-left">
          <div className="flex justify-between gap-2 text-xs">
            <span className="truncate">{job.outputName ?? (job.segments ? job.segments.map((s) => `${formatTime(s.start)}–${formatTime(s.end)}`).join(", ") : t.queue.fullVideo)}</span>
            <span className={cx("shrink-0", job.status === "failed" ? "text-bad" : job.status === "completed" ? "text-good" : "text-muted")}>
              {job.status === "running" ? `${t.stage[job.stage]} ${Math.round(job.progress * 100)}%` : job.status === "failed" ? errorText(job.errorCode).title : t.status[job.status]}
            </span>
          </div>
          {(job.status === "running" || job.status === "queued") && <ProgressBar value={job.progress} indeterminate={job.status === "running" && job.progress === 0} />}
        </button>
      ))}
    </div>
  );
}

export function OptionsPanel({
  media,
  duration,
  mode,
  setMode,
  selection,
  clips,
  merge,
}: {
  media: MediaInfo;
  duration: number;
  mode: "range" | "full";
  setMode: (mode: "range" | "full") => void;
  selection: Segment;
  clips: Segment[];
  merge: boolean;
}) {
  const { t, settings, saveSettings, toast, desktopMode, system } = useApp();
  const [audioLang, setAudioLang] = useState<string | null>(null);
  const [subtitles, setSubtitles] = useState<{ key: string; mode: SubtitleMode | "off" }>({ key: "", mode: "off" });
  const [advanced, setAdvanced] = useState(false);
  const [busy, setBusy] = useState(false);

  const hasVideo = media.formats.some((f) => f.hasVideo);
  const hasAudio = media.formats.some((f) => f.hasAudio);
  const saved = settings.output;
  const container = !hasVideo && !isAudioContainer(saved.container) ? settings.lastAudioContainer : saved.container;
  const audioOutput = isAudioContainer(container);
  const track = media.subtitles.find((s) => `${s.auto ? "a" : "s"}:${s.lang}` === subtitles.key) ?? media.subtitles[0];
  const output: OutputOptions = {
    ...saved,
    container,
    audioLang,
    subtitles: subtitles.mode !== "off" && track && !audioOutput ? { lang: track.lang, auto: track.auto, mode: subtitles.mode } : null,
  };
  const update = (patch: Partial<OutputOptions>) => {
    const next: OutputOptions = { ...saved, container, ...patch, audioLang: null, subtitles: null };
    void saveSettings({
      output: next,
      ...(isAudioContainer(next.container) ? { lastAudioContainer: next.container as AudioContainer } : { lastVideoContainer: next.container as VideoContainer }),
    });
  };

  const qualities = availableQualities(media.formats);
  const effectiveQuality = output.quality === "best" ? "best" : (pickQuality(qualities, output.quality) ?? "best");
  const sourceFps = availableFps(media.formats, output.quality);
  const maxFps = sourceFps[0] ?? 0;
  const fpsOptions = [...new Set([...sourceFps, ...[30, 24].filter((f) => maxFps > f + 1)])];

  const selected = selectFormats(media.formats, output);
  const segments = mode === "full" ? null : clips.length ? clips : [selection];
  const seconds = segments ? segments.reduce((a, s) => a + Math.max(0, s.end - s.start), 0) : duration;
  const estimate = estimateSize(selected, output, duration, seconds);
  const reasons = selected.video
    ? videoReencodeReasons({ codec: selected.video.vcodec, quality: selected.video.quality, fps: selected.video.fps }, output, mode === "range")
    : [];
  const count = segments?.length ?? 1;
  const gifTooLong = container === "gif" && seconds > 120;
  const label =
    mode === "full" ? t.options.download : clips.length > 1 && merge ? t.options.downloadMerged(count) : count > 1 ? t.options.downloadClips(count) : t.options.downloadClip;

  const submit = async () => {
    setBusy(true);
    try {
      if (settings.notifications && typeof Notification !== "undefined" && Notification.permission === "default") void Notification.requestPermission();
      await api("/api/jobs", {
        method: "POST",
        body: { requests: [{ mediaId: media.id, segments, merge: merge && count > 1, output }] },
      });
      toast("info", t.options.added, media.title);
    } catch (error) {
      const e = asRequestError(error);
      toast("error", t.errors[e.code][0], e.message);
    } finally {
      setBusy(false);
    }
  };

  const changeFolder = async () => {
    const folder = await desktop()?.pickFolder(settings.outputDir);
    if (folder) void saveSettings({ outputDir: folder });
  };

  return (
    <Card className="space-y-4 p-4" >
      <Segmented
        value={mode}
        onChange={setMode}
        options={[
          { value: "range", label: clips.length ? `${t.options.range} (${clips.length})` : t.options.range },
          { value: "full", label: t.options.full },
        ]}
      />

      <Segmented
        value={audioOutput ? "audio" : "video"}
        onChange={(kind) => update({ container: kind === "audio" ? settings.lastAudioContainer : settings.lastVideoContainer })}
        options={[
          { value: "video", label: t.options.video, disabled: !hasVideo },
          { value: "audio", label: t.options.audio, disabled: !hasAudio, title: hasAudio ? undefined : t.options.noAudio },
        ]}
      />

      <Field label={t.options.format}>
        <Segmented
          wrap
          label={t.options.format}
          value={container}
          onChange={(value) => update({ container: value })}
          options={(audioOutput ? AUDIO_CONTAINERS : VIDEO_CONTAINERS).map((c) => ({ value: c, label: c.toUpperCase() }))}
        />
      </Field>

      {!audioOutput && qualities.length > 0 && (
        <Field label={t.options.quality}>
          <Segmented
            wrap
            label={t.options.quality}
            value={effectiveQuality}
            onChange={(value) => update({ quality: value })}
            options={[{ value: "best" as const, label: t.options.best }, ...qualities.map((q) => ({ value: q, label: `${q}p` }))]}
          />
        </Field>
      )}

      {!audioOutput && fpsOptions.length > 0 && container !== "gif" && (
        <Field label={t.options.fps}>
          <Segmented
            label={t.options.fps}
            value={output.fps === "source" || !fpsOptions.includes(output.fps) ? "source" : output.fps}
            onChange={(value) => update({ fps: value })}
            options={[{ value: "source" as const, label: t.common.source }, ...fpsOptions.slice(0, 4).map((f) => ({ value: f, label: `${f}` }))]}
          />
        </Field>
      )}

      {!audioOutput && container !== "gif" && (
        <Field label={t.options.codec}>
          <Select
            label={t.options.codec}
            value={output.vcodec}
            onChange={(value) => update({ vcodec: value as VideoCodecPref })}
            options={(["auto", "h264", "h265", "vp9", "av1"] as const).map((c) => {
              const native = media.formats.some((f) => f.hasVideo && f.vcodec === c);
              return { value: c, label: c === "auto" ? t.common.auto : `${CODEC_LABELS[c]}${native ? " ✓" : ""}` };
            })}
          />
        </Field>
      )}

      {media.audioTracks.length > 1 && !output.removeAudio && (
        <Field label={t.options.audioTrack}>
          <Select
            label={t.options.audioTrack}
            value={audioLang ?? media.audioTracks[0].lang}
            onChange={setAudioLang}
            options={media.audioTracks.map((a) => ({ value: a.lang, label: `${languageName(a.lang, settings.language)} (${a.lang})` }))}
          />
        </Field>
      )}

      {(audioOutput || (!output.removeAudio && container !== "gif" && hasAudio)) && container !== "wav" && container !== "flac" && (
        <Field label={t.options.bitrate}>
          <Select
            label={t.options.bitrate}
            value={String(output.audioBitrate)}
            onChange={(value) => update({ audioBitrate: value === "original" ? "original" : (Number(value) as AudioBitrate) })}
            options={[
              { value: "original", label: t.options.originalBitrate },
              ...[320, 256, 192, 128, 96, 64].map((b) => ({ value: String(b), label: `${b} kbps` })),
            ]}
          />
        </Field>
      )}

      {mode === "range" && container !== "gif" && (
        <Field label={t.options.cutMode} hint={output.cutMode === "fast" ? t.options.fastHint : t.options.preciseHint}>
          <div className="grid grid-cols-2 gap-2">
            {(["fast", "precise"] as const).map((value) => (
              <button
                key={value}
                type="button"
                aria-pressed={output.cutMode === value}
                onClick={() => update({ cutMode: value })}
                className={cx(
                  "flex cursor-pointer flex-col items-start gap-1 rounded-xl border p-2.5 text-left text-xs font-medium",
                  output.cutMode === value ? "border-accent bg-accent-soft text-ink" : "border-line text-muted hover:text-ink",
                )}
              >
                {value === "fast" ? <Zap className="h-4 w-4 text-accent" /> : <Scissors className="h-4 w-4 text-accent" />}
                {value === "fast" ? t.options.fast : t.options.precise}
              </button>
            ))}
          </div>
        </Field>
      )}

      <div>
        <button type="button" onClick={() => setAdvanced(!advanced)} aria-expanded={advanced} className="flex w-full cursor-pointer items-center justify-between text-xs font-semibold uppercase tracking-wide text-muted hover:text-ink">
          {t.options.advanced}
          <ChevronDown className={cx("h-4 w-4 transition", advanced && "rotate-180")} />
        </button>
        {advanced && (
          <div className="mt-3 space-y-3">
            {!audioOutput && (
              <>
                <Field label={t.options.aspect}>
                  <Segmented
                    label={t.options.aspect}
                    value={output.aspect}
                    onChange={(value) => update({ aspect: value })}
                    options={(["original", "9:16", "1:1", "4:5", "16:9"] as const).map((a) => ({ value: a, label: a === "original" ? t.options.original : a }))}
                  />
                </Field>
                {output.aspect !== "original" && (
                  <Field label={t.options.fit}>
                    <Segmented
                      label={t.options.fit}
                      value={output.aspectFit}
                      onChange={(value) => update({ aspectFit: value })}
                      options={[
                        { value: "crop", label: t.options.crop },
                        { value: "blur", label: t.options.blur },
                        { value: "pad", label: t.options.pad },
                      ]}
                    />
                  </Field>
                )}
              </>
            )}
            {container !== "gif" && <Toggle checked={output.normalizeAudio} onChange={(v) => update({ normalizeAudio: v })} label={t.options.normalize} />}
            <Toggle checked={output.fade} onChange={(v) => update({ fade: v })} label={t.options.fade} />
            {!audioOutput && container !== "gif" && <Toggle checked={output.removeAudio} onChange={(v) => update({ removeAudio: v })} label={t.options.mute} />}
            {!audioOutput && media.subtitles.length > 0 && (
              <Field label={t.options.subtitles}>
                <Select
                  label={t.options.subtitles}
                  value={subtitles.mode}
                  onChange={(value) => setSubtitles((s) => ({ ...s, mode: value as SubtitleMode | "off" }))}
                  options={[
                    { value: "off", label: t.common.off },
                    { value: "file", label: t.options.subtitleFile },
                    ...(container !== "gif" ? [{ value: "embed", label: t.options.subtitleEmbed }] : []),
                    { value: "burn", label: t.options.subtitleBurn },
                  ]}
                />
                {subtitles.mode !== "off" && track && (
                  <Select
                    value={`${track.auto ? "a" : "s"}:${track.lang}`}
                    onChange={(key) => setSubtitles((s) => ({ ...s, key }))}
                    options={media.subtitles.map((s) => ({ value: `${s.auto ? "a" : "s"}:${s.lang}`, label: s.auto ? `${s.name} (${t.editor.autoCaption})` : s.name }))}
                  />
                )}
              </Field>
            )}
          </div>
        )}
      </div>

      <div className="space-y-2 rounded-xl bg-raised p-3 text-xs">
        <div className="flex justify-between">
          <span className="text-muted">{t.editor.length}</span>
          <span className="font-mono">{formatTime(seconds)}</span>
        </div>
        <div className="flex justify-between">
          <span className="text-muted">{t.options.estimated}</span>
          <span className="font-semibold" data-testid="estimate">≈ {formatBytes(estimate)}</span>
        </div>
        {selected.video && !audioOutput && (
          <div className="flex flex-wrap gap-1">
            {selected.video.quality && <Badge>{selected.video.quality}p</Badge>}
            {selected.video.fps && <Badge>{Math.round(selected.video.fps)} fps</Badge>}
            {selected.video.vcodec && <Badge>{CODEC_LABELS[selected.video.vcodec] ?? selected.video.vcodec}</Badge>}
            {selected.audio?.acodec && !output.removeAudio && <Badge>{CODEC_LABELS[selected.audio.acodec] ?? selected.audio.acodec}</Badge>}
          </div>
        )}
        {reasons.length > 0 && (
          <p className="text-clip">
            {t.options.reencode}: {reasons.map((r) => t.options.reasons[r]).join(", ")}
          </p>
        )}
        {reasons.length > 0 && !!system?.hardwareEncoders.length && settings.hardwareAccel && <p className="text-muted">⚡ {system.hardwareEncoders[0]}</p>}
        <div className="flex items-center gap-2 border-t border-line pt-2">
          <FolderOpen className="h-3.5 w-3.5 shrink-0 text-muted" />
          {/* RTL container keeps the end of long paths visible; <bdi> keeps the path itself left-to-right. */}
          <span className="min-w-0 flex-1 truncate text-left text-muted" title={settings.outputDir} dir="rtl">
            <bdi dir="ltr">{settings.outputDir}</bdi>
          </span>
          {desktopMode && (
            <button type="button" onClick={changeFolder} className="cursor-pointer font-medium text-accent">
              {t.common.change}
            </button>
          )}
        </div>
      </div>

      {gifTooLong && <p className="text-xs text-bad">{t.options.gifLimit}</p>}

      <Button
        variant="primary"
        size="lg"
        className="w-full"
        loading={busy}
        disabled={media.isLive || gifTooLong || seconds <= 0 || (!selected.video && !selected.audio)}
        onClick={submit}
        data-testid="download"
      >
        <Download className="h-4 w-4" /> {label}
      </Button>

      <LatestJobs media={media} />
    </Card>
  );
}
