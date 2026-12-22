"use client";

import Hls from "hls.js";
import { ChevronLeft, ChevronRight, Loader2, Maximize, Music2, Pause, Play, Volume2, VolumeX, Wand2 } from "lucide-react";
import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import { api, asRequestError } from "@/lib/client/api";
import { formatTime } from "@/lib/shared/time";
import type { MediaInfo, PreviewSource } from "@/lib/shared/types";
import { useApp } from "./app-context";
import { Button, cx } from "./ui";

export interface PlayerHandle {
  seek: (time: number) => void;
  toggle: () => void;
  pause: () => void;
  step: (seconds: number) => void;
  currentTime: () => number;
  playRange: (start: number, end: number, loop: boolean) => void;
}

function useHls(ref: React.RefObject<HTMLMediaElement | null>, url: string | null, onError: () => void) {
  useEffect(() => {
    const element = ref.current;
    if (!element || !url) return;
    if (Hls.isSupported()) {
      const hls = new Hls({ maxBufferLength: 20, backBufferLength: 30 });
      let recovered = false;
      hls.on(Hls.Events.ERROR, (_, data) => {
        if (!data.fatal) return;
        if (data.type === Hls.ErrorTypes.MEDIA_ERROR && !recovered) {
          recovered = true;
          hls.recoverMediaError();
        } else {
          hls.destroy();
          onError();
        }
      });
      hls.loadSource(url);
      hls.attachMedia(element);
      return () => hls.destroy();
    }
    element.src = url;
  }, [ref, url, onError]);
}

export function Player({
  media,
  ref,
  onTime,
  onDuration,
  duration,
  fps,
}: {
  media: MediaInfo;
  ref: Ref<PlayerHandle>;
  onTime: (time: number) => void;
  onDuration: (duration: number) => void;
  duration: number;
  fps: number;
}) {
  const { t, errorText } = useApp();
  const [source, setSource] = useState<PreviewSource>(media.preview);
  const [failed, setFailed] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [generationError, setGenerationError] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [rate, setRate] = useState(1);
  const [waiting, setWaiting] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const range = useRef<{ start: number; end: number; loop: boolean } | null>(null);

  const isAudio = source.type === "audio";
  const main = useCallback((): HTMLMediaElement | null => (isAudio ? audioRef.current : videoRef.current), [isAudio]);
  const onError = useCallback(() => setFailed(true), []);

  const videoSrc = source.type === "progressive" || source.type === "dual" ? source.url : null;
  const audioSrc = source.type === "dual" ? source.audioUrl : source.type === "audio" && !source.hls ? source.url : null;
  useHls(videoRef, source.type === "hls" ? source.url : null, onError);
  useHls(audioRef, source.type === "audio" && source.hls ? source.url : null, onError);

  // Keep the separate audio stream locked to the video.
  useEffect(() => {
    if (source.type !== "dual") return;
    const video = videoRef.current;
    const audio = audioRef.current;
    if (!video || !audio) return;
    const align = () => {
      if (Math.abs(audio.currentTime - video.currentTime) > 0.2) audio.currentTime = video.currentTime;
    };
    const play = () => {
      align();
      void audio.play().catch(() => {});
    };
    const pause = () => audio.pause();
    const seek = () => (audio.currentTime = video.currentTime);
    const speed = () => (audio.playbackRate = video.playbackRate);
    video.addEventListener("playing", play);
    video.addEventListener("pause", pause);
    video.addEventListener("waiting", pause);
    video.addEventListener("seeking", seek);
    video.addEventListener("timeupdate", align);
    video.addEventListener("ratechange", speed);
    return () => {
      video.removeEventListener("playing", play);
      video.removeEventListener("pause", pause);
      video.removeEventListener("waiting", pause);
      video.removeEventListener("seeking", seek);
      video.removeEventListener("timeupdate", align);
      video.removeEventListener("ratechange", speed);
    };
  }, [source]);

  useEffect(() => {
    const element = source.type === "dual" ? audioRef.current : main();
    if (element) {
      element.volume = volume;
      element.muted = muted;
    }
    const player = main();
    if (player) player.playbackRate = rate;
  }, [volume, muted, rate, source, main]);

  // Smooth playhead and range/loop playback.
  useEffect(() => {
    if (!playing) return;
    let frame = 0;
    const tick = () => {
      const element = main();
      if (element) {
        const current = element.currentTime;
        setTime(current);
        onTime(current);
        const active = range.current;
        if (active && current >= active.end) {
          if (active.loop) element.currentTime = active.start;
          else {
            element.pause();
            element.currentTime = active.end;
            range.current = null;
          }
        }
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing, main, onTime]);

  const seek = useCallback(
    (to: number) => {
      const element = main();
      const clamped = Math.max(0, Math.min(to, duration || to));
      if (element) element.currentTime = clamped;
      setTime(clamped);
      onTime(clamped);
    },
    [main, duration, onTime],
  );

  const toggle = useCallback(() => {
    const element = main();
    if (!element) return;
    if (element.paused) {
      range.current = null;
      void element.play().catch(() => {});
    } else element.pause();
  }, [main]);

  useImperativeHandle(
    ref,
    () => ({
      seek: (to) => {
        range.current = null;
        seek(to);
      },
      toggle,
      pause: () => main()?.pause(),
      step: (seconds) => {
        main()?.pause();
        seek((main()?.currentTime ?? time) + seconds);
      },
      currentTime: () => main()?.currentTime ?? time,
      playRange: (start, end, loop) => {
        const element = main();
        if (!element) return;
        range.current = { start, end, loop };
        element.currentTime = start;
        void element.play().catch(() => {});
      },
    }),
    [seek, toggle, main, time],
  );

  const generate = async () => {
    setGenerating(true);
    setGenerationError(null);
    try {
      const { url } = await api<{ url: string }>(`/api/media/${media.id}/preview`, { method: "POST" });
      setSource({ type: "progressive", url });
      setFailed(false);
    } catch (error) {
      const e = asRequestError(error);
      setGenerationError(`${errorText(e.code).title}: ${e.message}`);
    } finally {
      setGenerating(false);
    }
  };

  const events = {
    onPlay: () => setPlaying(true),
    onPause: () => setPlaying(false),
    onWaiting: () => setWaiting(true),
    onPlaying: () => setWaiting(false),
    onCanPlay: () => setWaiting(false),
    onSeeked: () => {
      const current = main()?.currentTime ?? 0;
      setTime(current);
      onTime(current);
    },
    onLoadedMetadata: (e: React.SyntheticEvent<HTMLMediaElement>) => {
      const d = e.currentTarget.duration;
      if (Number.isFinite(d) && d > 0) onDuration(d);
    },
    onError: (e: React.SyntheticEvent<HTMLMediaElement>) => {
      if (e.currentTarget.getAttribute("src")) setFailed(true);
    },
  };

  const unavailable = source.type === "none" || failed;

  return (
    <div ref={boxRef} className="overflow-hidden rounded-2xl border border-line bg-black">
      <div className="relative aspect-video max-h-[52vh] w-full">
        {source.type !== "none" && source.type !== "audio" && (
          <video
            ref={videoRef}
            src={videoSrc ?? undefined}
            muted={source.type === "dual"}
            playsInline
            preload="metadata"
            className="h-full w-full cursor-pointer object-contain"
            onClick={toggle}
            {...events}
          />
        )}
        {(source.type === "dual" || source.type === "audio") && (
          <audio ref={audioRef} src={audioSrc ?? undefined} preload="metadata" {...(source.type === "audio" ? events : {})} />
        )}
        {source.type === "audio" && (
          <button type="button" onClick={toggle} className="absolute inset-0 grid cursor-pointer place-items-center">
            {media.thumbnail ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={media.thumbnail} alt="" className="h-full w-full object-contain opacity-80" />
            ) : (
              <Music2 className="h-20 w-20 text-white/50" />
            )}
          </button>
        )}
        {unavailable && (
          <div className="absolute inset-0 grid place-items-center bg-black/80 p-6 text-center">
            {media.thumbnail && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={media.thumbnail} alt="" className="absolute inset-0 h-full w-full object-contain opacity-30" />
            )}
            <div className="relative space-y-3 text-white">
              <p className="text-sm">{generating ? t.editor.generatingPreview : t.editor.previewUnavailable}</p>
              <Button variant="primary" loading={generating} onClick={generate}>
                <Wand2 className="h-4 w-4" /> {t.editor.generatePreview}
              </Button>
              {generationError && <p className="max-w-md text-xs text-rose-300">{generationError}</p>}
            </div>
          </div>
        )}
        {waiting && playing && !unavailable && (
          <Loader2 className="pointer-events-none absolute left-1/2 top-1/2 h-10 w-10 -translate-x-1/2 -translate-y-1/2 animate-spin text-white/80" />
        )}
      </div>

      <div className="flex items-center gap-1 border-t border-white/10 bg-[#0f1017] px-2 py-1.5 text-white">
        <button type="button" onClick={toggle} disabled={unavailable} aria-label="Play/Pause" className="grid h-8 w-8 cursor-pointer place-items-center rounded-md hover:bg-white/10 disabled:opacity-40">
          {playing ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
        </button>
        {!isAudio && (
          <>
            <button type="button" onClick={() => seek((main()?.currentTime ?? 0) - 1 / fps)} aria-label="Previous frame" title="," className="grid h-8 w-7 cursor-pointer place-items-center rounded-md hover:bg-white/10">
              <ChevronLeft className="h-4 w-4" />
            </button>
            <button type="button" onClick={() => seek((main()?.currentTime ?? 0) + 1 / fps)} aria-label="Next frame" title="." className="grid h-8 w-7 cursor-pointer place-items-center rounded-md hover:bg-white/10">
              <ChevronRight className="h-4 w-4" />
            </button>
          </>
        )}
        <span className="ml-1 whitespace-nowrap font-mono text-xs tabular-nums text-white/85">
          {formatTime(time, { ms: true })} <span className="text-white/40">/ {formatTime(duration)}</span>
        </span>
        <div className="flex-1" />
        <select
          aria-label="Speed"
          value={rate}
          onChange={(e) => setRate(Number(e.target.value))}
          className="h-7 cursor-pointer rounded-md bg-white/10 px-1 text-xs !text-white [&>option]:!text-black"
        >
          {[0.25, 0.5, 1, 1.25, 1.5, 2].map((r) => (
            <option key={r} value={r}>
              {r}×
            </option>
          ))}
        </select>
        <button type="button" onClick={() => setMuted(!muted)} aria-label="Mute" className="grid h-8 w-8 cursor-pointer place-items-center rounded-md hover:bg-white/10">
          {muted || volume === 0 ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
        </button>
        <input
          type="range"
          aria-label="Volume"
          min={0}
          max={1}
          step={0.05}
          value={muted ? 0 : volume}
          onChange={(e) => {
            setVolume(Number(e.target.value));
            setMuted(false);
          }}
          className={cx("hidden w-20 xl:block")}
        />
        {!isAudio && (
          <button type="button" onClick={() => void boxRef.current?.requestFullscreen()} aria-label="Fullscreen" className="grid h-8 w-8 cursor-pointer place-items-center rounded-md hover:bg-white/10">
            <Maximize className="h-4 w-4" />
          </button>
        )}
      </div>
    </div>
  );
}
