"use client";

import { CheckCircle2, Download, History, Info, Languages, ListVideo, Loader2, Moon, PlusCircle, Settings2, Sun, TriangleAlert, Upload, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, asRequestError, type RequestError } from "@/lib/client/api";
import { desktop } from "@/lib/client/desktop";
import type { AnalyzeResult, MediaInfo, PlaylistInfo, Settings } from "@/lib/shared/types";
import { AppProvider, useApp, type View } from "./app-context";
import { Editor } from "./editor";
import { Home } from "./home";
import { JobsView } from "./jobs-view";
import { Onboarding } from "./onboarding";
import { SettingsView } from "./settings-view";
import { cx } from "./ui";

export function App({ initialSettings, desktopMode }: { initialSettings: Settings; desktopMode: boolean }) {
  return (
    <AppProvider initialSettings={initialSettings} desktopMode={desktopMode}>
      <Shell />
    </AppProvider>
  );
}

export interface Loader {
  loading: "url" | "file" | null;
  error: RequestError | null;
  playlist: PlaylistInfo | null;
  openUrl: (url: string) => Promise<void>;
  openFile: (file: File) => Promise<void>;
  chooseFile: () => Promise<void>;
  reset: () => void;
}

function useLoader(): Loader & { fileInput: React.RefObject<HTMLInputElement | null> } {
  const { setMedia, navigate } = useApp();
  const [loading, setLoading] = useState<Loader["loading"]>(null);
  const [error, setError] = useState<RequestError | null>(null);
  const [playlist, setPlaylist] = useState<PlaylistInfo | null>(null);
  const request = useRef<AbortController | null>(null);
  const fileInput = useRef<HTMLInputElement | null>(null);

  const load = useCallback(
    async (kind: "url" | "file", run: (signal: AbortSignal) => Promise<AnalyzeResult | MediaInfo>) => {
      request.current?.abort();
      const controller = new AbortController();
      request.current = controller;
      setLoading(kind);
      setError(null);
      setPlaylist(null);
      navigate("new");
      setMedia(null);
      try {
        const result = await run(controller.signal);
        if (controller.signal.aborted) return;
        if ("kind" in result) {
          if (result.kind === "media") setMedia(result.media);
          else setPlaylist(result.playlist);
        } else setMedia(result);
      } catch (failure) {
        if (!controller.signal.aborted) setError(asRequestError(failure));
      } finally {
        if (request.current === controller) setLoading(null);
      }
    },
    [navigate, setMedia],
  );

  const openUrl = useCallback(
    (url: string) => load("url", (signal) => api<AnalyzeResult>("/api/analyze", { method: "POST", body: { url }, signal })),
    [load],
  );

  const openFile = useCallback(
    (file: File) =>
      load("file", async (signal) => {
        const bridge = desktop();
        const path = bridge?.getPathForFile(file);
        if (path) return api<MediaInfo>("/api/local", { method: "POST", body: { path }, signal });
        const response = await fetch(`/api/local/upload?name=${encodeURIComponent(file.name)}`, { method: "POST", body: file, signal });
        const data = await response.json();
        if (!response.ok) throw Object.assign(new Error(data.error?.message), { code: data.error?.code });
        return data as MediaInfo;
      }),
    [load],
  );

  const chooseFile = useCallback(async () => {
    const bridge = desktop();
    if (!bridge) return fileInput.current?.click();
    const path = await bridge.pickVideo();
    if (path) await load("file", (signal) => api<MediaInfo>("/api/local", { method: "POST", body: { path }, signal }));
  }, [load]);

  const reset = useCallback(() => {
    request.current?.abort();
    setLoading(null);
    setError(null);
    setPlaylist(null);
    setMedia(null);
  }, [setMedia]);

  return { loading, error, playlist, openUrl, openFile, chooseFile, reset, fileInput };
}

const NAV: Array<{ view: View; icon: typeof PlusCircle }> = [
  { view: "new", icon: PlusCircle },
  { view: "queue", icon: ListVideo },
  { view: "history", icon: History },
  { view: "settings", icon: Settings2 },
];

function Shell() {
  const { view, navigate, t, jobs, system, settings, saveSettings, media, connected, toasts, dismiss } = useApp();
  const loader = useLoader();
  const [dragging, setDragging] = useState(false);
  const depth = useRef(0);
  const active = jobs.filter((j) => j.status === "running" || j.status === "queued").length;
  const dark = settings.theme !== "light";

  // Files and links can be dropped anywhere in the window.
  useEffect(() => {
    const relevant = (e: DragEvent) => !!e.dataTransfer && (e.dataTransfer.types.includes("Files") || e.dataTransfer.types.includes("text/uri-list"));
    const enter = (e: DragEvent) => {
      if (!relevant(e)) return;
      e.preventDefault();
      depth.current++;
      setDragging(true);
    };
    const over = (e: DragEvent) => relevant(e) && e.preventDefault();
    const leave = (e: DragEvent) => {
      if (!relevant(e)) return;
      depth.current = Math.max(0, depth.current - 1);
      if (!depth.current) setDragging(false);
    };
    const drop = (e: DragEvent) => {
      if (!relevant(e)) return;
      e.preventDefault();
      depth.current = 0;
      setDragging(false);
      const file = e.dataTransfer!.files[0];
      if (file) void loader.openFile(file);
      else {
        const url = (e.dataTransfer!.getData("text/uri-list") || e.dataTransfer!.getData("text/plain")).split("\n")[0]?.trim();
        if (url) void loader.openUrl(url);
      }
    };
    window.addEventListener("dragenter", enter);
    window.addEventListener("dragover", over);
    window.addEventListener("dragleave", leave);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragenter", enter);
      window.removeEventListener("dragover", over);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("drop", drop);
    };
  }, [loader]);

  const title = view === "new" ? t.nav.new : view === "queue" ? t.queue.title : view === "history" ? t.queue.historyTitle : t.settings.title;

  return (
    <div className="flex h-screen overflow-hidden">
      <aside className="flex w-[68px] shrink-0 flex-col border-r border-line bg-surface xl:w-56">
        <button type="button" onClick={() => navigate("new")} className="titlebar !pr-0 flex h-14 cursor-pointer items-center gap-2.5 px-3.5 xl:px-4">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/icon.svg" alt="" className="h-9 w-9" />
          <span className="hidden text-lg font-bold tracking-tight xl:block">Kesit</span>
        </button>
        <nav className="flex-1 space-y-1 px-2.5 py-3">
          {NAV.map(({ view: target, icon: Icon }) => (
            <button
              key={target}
              type="button"
              onClick={() => navigate(target)}
              aria-current={view === target ? "page" : undefined}
              title={t.nav[target]}
              className={cx(
                "relative flex w-full cursor-pointer items-center justify-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition xl:justify-start",
                view === target ? "bg-accent-soft text-accent" : "text-muted hover:bg-raised hover:text-ink",
              )}
            >
              <Icon className="h-[18px] w-[18px]" />
              <span className="hidden xl:block">{t.nav[target]}</span>
              {target === "queue" && active > 0 && (
                <span className="absolute right-1 top-1 min-w-5 rounded-full bg-accent px-1.5 text-center text-[11px] font-semibold text-accent-ink xl:static xl:ml-auto">
                  {active}
                </span>
              )}
            </button>
          ))}
        </nav>
        <div className="border-t border-line p-3 text-xs text-muted">
          <div className="flex items-center justify-center gap-2 xl:justify-start" title={system?.deps.ytdlp.version ?? ""}>
            <span className={cx("h-2 w-2 rounded-full", !connected ? "bg-bad" : system?.ready ? "bg-good" : "animate-pulse bg-clip")} />
            <span className="hidden truncate xl:block">
              {!connected || !system ? t.common.loading : system.ready ? `yt-dlp ${system.deps.ytdlp.version ?? ""}` : t.setup.installing}
            </span>
          </div>
        </div>
      </aside>

      <main className="flex min-w-0 flex-1 flex-col">
        <header className="titlebar flex h-14 shrink-0 items-center justify-between gap-3 border-b border-line pl-5">
          <h1 className="truncate text-sm font-semibold">{title}</h1>
          <div className="flex items-center gap-1">
            {!connected && <span className="mr-2 text-xs text-bad">{t.toast.disconnected}</span>}
            <button
              type="button"
              aria-label={t.settings.theme}
              title={t.settings.theme}
              onClick={() => saveSettings({ theme: dark ? "light" : "dark" })}
              className="grid h-9 w-9 cursor-pointer place-items-center rounded-lg text-muted hover:bg-raised hover:text-ink"
            >
              {dark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
            <button
              type="button"
              aria-label={t.settings.language}
              title={t.settings.language}
              onClick={() => saveSettings({ language: settings.language === "tr" ? "en" : "tr" })}
              className="flex h-9 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs font-semibold text-muted hover:bg-raised hover:text-ink"
            >
              <Languages className="h-4 w-4" />
              {settings.language.toUpperCase()}
            </button>
          </div>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {/* The editor stays mounted so selections survive switching tabs. */}
          <div className={view === "new" ? "h-full" : "hidden"}>
            {media ? <Editor key={media.id} media={media} active={view === "new"} onClose={loader.reset} /> : <Home loader={loader} />}
          </div>
          {view === "queue" && <JobsView mode="queue" />}
          {view === "history" && <JobsView mode="history" />}
          {view === "settings" && <SettingsView />}
        </div>
      </main>

      <input
        ref={loader.fileInput}
        type="file"
        accept="video/*,audio/*,.mkv,.avi,.ts,.flv,.wmv,.m4a,.flac"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) void loader.openFile(file);
        }}
      />

      {dragging && (
        <div className="pointer-events-none fixed inset-0 z-40 grid place-items-center bg-black/55 backdrop-blur-sm">
          <div className="flex flex-col items-center gap-3 rounded-3xl border-2 border-dashed border-accent bg-surface px-12 py-10">
            <Upload className="h-10 w-10 text-accent" />
            <p className="font-medium">{t.home.dropActive}</p>
          </div>
        </div>
      )}

      {loader.loading === "file" && (
        <div className="fixed bottom-5 left-1/2 z-40 flex -translate-x-1/2 items-center gap-2 rounded-full border border-line bg-surface px-4 py-2 text-sm shadow-xl">
          <Loader2 className="h-4 w-4 animate-spin text-accent" /> {t.home.uploading}
        </div>
      )}

      <div className="pointer-events-none fixed bottom-4 right-4 z-[60] flex w-80 flex-col gap-2" aria-live="polite">
        {toasts.map((item) => (
          <div key={item.id} className="pointer-events-auto flex gap-3 rounded-xl border border-line bg-surface p-3.5 shadow-xl">
            {item.kind === "success" ? (
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-good" />
            ) : item.kind === "error" ? (
              <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0 text-bad" />
            ) : item.title === t.options.added ? (
              <Download className="mt-0.5 h-4 w-4 shrink-0 text-accent" />
            ) : (
              <Info className="mt-0.5 h-4 w-4 shrink-0 text-accent" />
            )}
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium">{item.title}</p>
              {item.message && <p className="mt-0.5 line-clamp-2 break-words text-xs text-muted">{item.message}</p>}
            </div>
            <button type="button" onClick={() => dismiss(item.id)} className="h-5 cursor-pointer text-muted hover:text-ink" aria-label={t.common.close}>
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        ))}
      </div>

      <Onboarding />
    </div>
  );
}
