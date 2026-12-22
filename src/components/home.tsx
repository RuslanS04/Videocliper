"use client";

import { ArrowRight, ClipboardPaste, FileVideo, Link2, ListChecks, Loader2, MonitorDown, Scissors, ShieldCheck, TriangleAlert, Zap } from "lucide-react";
import { useEffect, useState } from "react";
import { api, asRequestError } from "@/lib/client/api";
import { desktop } from "@/lib/client/desktop";
import { formatBytes, formatTime } from "@/lib/shared/time";
import { DEFAULT_OUTPUT, type OutputOptions, type PlaylistInfo, type ReleaseFile } from "@/lib/shared/types";
import { useApp } from "./app-context";
import type { Loader } from "./app";
import { Button, Card, Select, cx } from "./ui";

const PLATFORMS = ["YouTube", "Instagram", "X", "TikTok", "Facebook", "Vimeo", "Reddit", "Twitch", "Dailymotion", "SoundCloud"];

function usePresets() {
  const { settings, t } = useApp();
  const presets: Array<{ value: string; label: string; output: OutputOptions }> = [
    { value: "saved", label: `${t.home.preset}: ${settings.output.container.toUpperCase()} · ${settings.output.quality === "best" ? t.options.best : `${settings.output.quality}p`}`, output: settings.output },
    { value: "best", label: `MP4 · ${t.options.best}`, output: { ...DEFAULT_OUTPUT } },
    { value: "1080", label: "MP4 · 1080p", output: { ...DEFAULT_OUTPUT, quality: 1080 } },
    { value: "720", label: "MP4 · 720p", output: { ...DEFAULT_OUTPUT, quality: 720 } },
    { value: "mp3", label: "MP3 · 320 kbps", output: { ...DEFAULT_OUTPUT, container: "mp3", audioBitrate: 320 } },
    { value: "m4a", label: "M4A", output: { ...DEFAULT_OUTPUT, container: "m4a" } },
  ];
  return presets;
}

function Playlist({ playlist, loader }: { playlist: PlaylistInfo; loader: Loader }) {
  const { t, toast, navigate } = useApp();
  const presets = usePresets();
  const [preset, setPreset] = useState("saved");
  const [selected, setSelected] = useState(() => new Set(playlist.entries.map((_, i) => i)));
  const [busy, setBusy] = useState(false);

  const queue = async () => {
    setBusy(true);
    const output = presets.find((p) => p.value === preset)!.output;
    try {
      const requests = playlist.entries.filter((_, i) => selected.has(i)).map((e) => ({ url: e.url, title: e.title, segments: null, merge: false, output }));
      await api("/api/jobs", { method: "POST", body: { requests } });
      toast("info", t.options.added);
      navigate("queue");
    } catch (error) {
      toast("error", t.errors[asRequestError(error).code][0], asRequestError(error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="p-4">
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <ListChecks className="h-5 w-5 text-accent" />
        <div className="min-w-0 flex-1">
          <p className="text-xs text-muted">{t.playlist.title}</p>
          <p className="truncate font-semibold">{playlist.title}</p>
        </div>
        <Button size="sm" variant="ghost" onClick={() => setSelected(selected.size ? new Set() : new Set(playlist.entries.map((_, i) => i)))}>
          {selected.size ? t.playlist.none : t.playlist.selectAll}
        </Button>
        <div className="w-60">
          <Select value={preset} onChange={setPreset} options={presets} />
        </div>
        <Button variant="primary" disabled={!selected.size} loading={busy} onClick={queue}>
          {t.playlist.queue(selected.size)}
        </Button>
      </div>
      <ul className="max-h-[45vh] divide-y divide-line overflow-y-auto rounded-xl border border-line">
        {playlist.entries.map((entry, i) => (
          <li key={`${entry.url}-${i}`} className="flex items-center gap-3 px-3 py-2">
            <input
              type="checkbox"
              checked={selected.has(i)}
              aria-label={entry.title}
              onChange={() => {
                const next = new Set(selected);
                if (next.has(i)) next.delete(i);
                else next.add(i);
                setSelected(next);
              }}
              className="h-4 w-4 accent-(--accent)"
            />
            <span className="w-7 text-right text-xs text-muted">{i + 1}</span>
            <span className="min-w-0 flex-1 truncate text-sm">{entry.title}</span>
            <span className="text-xs text-muted">{entry.duration ? formatTime(entry.duration) : ""}</span>
            <Button size="sm" variant="ghost" onClick={() => loader.openUrl(entry.url)}>
              <Scissors className="h-3.5 w-3.5" /> {t.playlist.open}
            </Button>
          </li>
        ))}
      </ul>
    </Card>
  );
}

function Releases() {
  const { t } = useApp();
  const [files, setFiles] = useState<ReleaseFile[] | null>(null);
  useEffect(() => {
    api<{ files: ReleaseFile[] }>("/api/releases").then((r) => setFiles(r.files)).catch(() => setFiles([]));
  }, []);
  return (
    <Card className="flex flex-wrap items-center gap-4 p-4">
      <div className="grid h-11 w-11 place-items-center rounded-xl bg-accent-soft text-accent">
        <MonitorDown className="h-5 w-5" />
      </div>
      <div className="min-w-0 flex-1">
        <p className="font-semibold">{t.home.getWindows}</p>
        <p className="text-xs leading-relaxed text-muted">{files && !files.length ? t.home.notBuilt : t.home.webNotice}</p>
      </div>
      <div className="flex flex-wrap gap-2">
        {files?.map((file) => (
          <a
            key={file.name}
            href={`/api/releases/${encodeURIComponent(file.name)}`}
            className={cx(
              "inline-flex h-9 items-center gap-2 rounded-lg px-3.5 text-sm font-medium",
              file.kind === "installer" ? "bg-accent text-accent-ink hover:brightness-110" : "border border-line hover:bg-raised",
            )}
          >
            {file.kind === "installer" ? t.home.installer : t.home.portable}
            <span className="text-xs opacity-75">{formatBytes(file.size)}</span>
          </a>
        ))}
      </div>
    </Card>
  );
}

export function Home({ loader }: { loader: Loader }) {
  const { t, desktopMode, jobs, errorText, toast, navigate } = useApp();
  const presets = usePresets();
  const [url, setUrl] = useState("");
  const [batch, setBatch] = useState(false);
  const [batchText, setBatchText] = useState("");
  const [preset, setPreset] = useState("saved");
  const [adding, setAdding] = useState(false);
  const links = batchText.split(/\s+/).filter((l) => /^(https?:\/\/|[\w-]+\.[a-z]{2,}\/)/i.test(l));
  const recent = jobs.filter((j) => j.status === "completed").slice(0, 4);
  const failure = loader.error ? errorText(loader.error.code, loader.error.message) : null;

  const paste = async () => {
    const text = (desktop() ? await desktop()!.readClipboard() : await navigator.clipboard.readText().catch(() => "")).trim();
    if (!text) return;
    setUrl(text);
    if (/^https?:\/\/\S+$/.test(text)) void loader.openUrl(text);
  };

  const addBatch = async () => {
    setAdding(true);
    const output = presets.find((p) => p.value === preset)!.output;
    try {
      await api("/api/jobs", { method: "POST", body: { requests: links.map((link) => ({ url: link, segments: null, merge: false, output })) } });
      setBatchText("");
      toast("info", t.options.added);
      navigate("queue");
    } catch (error) {
      const e = asRequestError(error);
      toast("error", t.errors[e.code][0], e.message);
    } finally {
      setAdding(false);
    }
  };

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-5 py-10">
      <div className="text-center">
        <h2 className="mx-auto max-w-2xl text-balance text-3xl font-bold tracking-tight sm:text-4xl">{t.home.title}</h2>
        <p className="mx-auto mt-3 max-w-xl text-pretty text-sm text-muted">{t.home.subtitle}</p>
      </div>

      <Card className="p-3 shadow-xl shadow-accent/5">
        <div className="mb-2 flex justify-end">
          <Button size="sm" variant="ghost" onClick={() => setBatch(!batch)}>
            <Link2 className="h-3.5 w-3.5" /> {batch ? t.home.single : t.home.batch}
          </Button>
        </div>
        {batch ? (
          <div className="space-y-3">
            <textarea
              value={batchText}
              onChange={(e) => setBatchText(e.target.value)}
              placeholder={t.home.batchPlaceholder}
              rows={5}
              className="w-full resize-y rounded-xl border border-line bg-canvas p-3 font-mono text-xs outline-none focus:border-accent"
            />
            <div className="flex flex-wrap justify-end gap-2">
              <div className="w-64">
                <Select value={preset} onChange={setPreset} options={presets} />
              </div>
              <Button variant="primary" disabled={!links.length} loading={adding} onClick={addBatch}>
                {t.home.batchAdd(links.length)}
              </Button>
            </div>
          </div>
        ) : (
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (url.trim()) void loader.openUrl(url.trim());
            }}
          >
            <div className="flex min-w-0 flex-1 items-center gap-2 rounded-xl border border-line bg-canvas pl-3 focus-within:border-accent">
              <Link2 className="h-4 w-4 shrink-0 text-muted" />
              <input
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder={t.home.placeholder}
                aria-label={t.home.placeholder}
                autoFocus
                spellCheck={false}
                className="h-12 min-w-0 flex-1 bg-transparent text-sm outline-none"
              />
              <Button variant="ghost" size="sm" onClick={paste} className="mr-1.5">
                <ClipboardPaste className="h-4 w-4" /> <span className="hidden sm:inline">{t.home.paste}</span>
              </Button>
            </div>
            <Button type="submit" variant="primary" size="lg" disabled={!url.trim()} loading={loader.loading === "url"}>
              {t.home.analyze} <ArrowRight className="h-4 w-4" />
            </Button>
          </form>
        )}
        <div className="mt-3 flex flex-wrap justify-center gap-1.5 pb-1">
          {PLATFORMS.map((p) => (
            <span key={p} className="rounded-full bg-raised px-2.5 py-1 text-[11px] font-medium text-muted">
              {p}
            </span>
          ))}
          <span className="rounded-full px-2 py-1 text-[11px] text-muted">+1800</span>
        </div>
      </Card>

      {loader.loading === "url" && (
        <Card className="flex items-center gap-4 p-4">
          <div className="h-20 w-36 animate-pulse rounded-lg bg-raised" />
          <div className="flex-1 space-y-2">
            <div className="h-3 w-2/3 animate-pulse rounded bg-raised" />
            <div className="h-3 w-1/3 animate-pulse rounded bg-raised" />
            <p className="flex items-center gap-2 pt-1 text-xs text-muted">
              <Loader2 className="h-3.5 w-3.5 animate-spin" /> {t.home.analyzing}
            </p>
          </div>
          <Button variant="ghost" size="sm" onClick={loader.reset}>
            {t.common.cancel}
          </Button>
        </Card>
      )}

      {failure && (
        <Card className="border-bad/40 p-4">
          <div className="flex gap-3">
            <TriangleAlert className="mt-0.5 h-5 w-5 shrink-0 text-bad" />
            <div className="min-w-0 flex-1">
              <p className="font-semibold">{failure.title}</p>
              {failure.hint && <p className="text-sm text-muted">{failure.hint}</p>}
              <details className="mt-2 text-xs text-muted">
                <summary className="cursor-pointer">{t.common.details}</summary>
                <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap rounded-lg bg-raised p-3 font-mono">{loader.error?.detail || failure.message}</pre>
              </details>
            </div>
            {["LOGIN_REQUIRED", "BOT_CHECK", "AGE_RESTRICTED", "PRIVATE", "COOKIES", "DEPENDENCY"].includes(loader.error!.code) && (
              <Button size="sm" onClick={() => navigate("settings")}>
                {t.nav.settings}
              </Button>
            )}
          </div>
        </Card>
      )}

      {loader.playlist && <Playlist key={loader.playlist.url} playlist={loader.playlist} loader={loader} />}

      <button
        type="button"
        onClick={() => loader.chooseFile()}
        className="group flex cursor-pointer flex-col items-center gap-2 rounded-2xl border-2 border-dashed border-line px-6 py-7 text-center transition hover:border-accent hover:bg-accent-soft/40"
      >
        <FileVideo className="h-7 w-7 text-muted group-hover:text-accent" />
        <span className="text-sm text-muted">{t.home.drop}</span>
        <span className="text-sm font-semibold text-accent">{t.home.chooseFile}</span>
      </button>

      <div className="grid gap-3 sm:grid-cols-3">
        {[
          { icon: Zap, text: t.home.featurePartial },
          { icon: Scissors, text: t.home.featureLossless },
          { icon: ShieldCheck, text: t.home.featureLocal },
        ].map(({ icon: Icon, text }) => (
          <div key={text} className="flex items-center gap-3 rounded-xl border border-line bg-surface px-4 py-3 text-xs text-muted">
            <Icon className="h-4 w-4 shrink-0 text-accent" /> {text}
          </div>
        ))}
      </div>

      {recent.length > 0 && (
        <div>
          <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">{t.home.recent}</p>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {recent.map((job) => (
              <button key={job.id} type="button" onClick={() => navigate("history")} className="cursor-pointer text-left">
                <div className="aspect-video overflow-hidden rounded-xl border border-line bg-raised">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  {job.thumbnail && <img src={job.thumbnail} alt="" className="h-full w-full object-cover" />}
                </div>
                <p className="mt-1.5 truncate text-xs">{job.outputName ?? job.title}</p>
              </button>
            ))}
          </div>
        </div>
      )}

      {!desktopMode && <Releases />}
    </div>
  );
}
