"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api, asRequestError } from "@/lib/client/api";
import { desktop } from "@/lib/client/desktop";
import { dictionaries, type Dictionary } from "@/lib/shared/i18n";
import type { ErrorCode, JobView, MediaInfo, Settings, SystemStatus } from "@/lib/shared/types";

export type View = "new" | "queue" | "history" | "settings";

export interface Toast {
  id: number;
  kind: "success" | "error" | "info";
  title: string;
  message?: string;
}

interface AppContextValue {
  settings: Settings;
  saveSettings: (patch: Partial<Settings>) => Promise<void>;
  t: Dictionary;
  desktopMode: boolean;
  jobs: JobView[];
  system: SystemStatus | null;
  connected: boolean;
  view: View;
  navigate: (view: View) => void;
  media: MediaInfo | null;
  setMedia: (media: MediaInfo | null) => void;
  toasts: Toast[];
  toast: (kind: Toast["kind"], title: string, message?: string) => void;
  dismiss: (id: number) => void;
  errorText: (code: ErrorCode | null | undefined, message?: string | null) => { title: string; hint: string; message: string };
}

const AppContext = createContext<AppContextValue | null>(null);

export function useApp(): AppContextValue {
  const value = useContext(AppContext);
  if (!value) throw new Error("AppProvider missing");
  return value;
}

export function AppProvider({
  initialSettings,
  desktopMode,
  children,
}: {
  initialSettings: Settings;
  desktopMode: boolean;
  children: ReactNode;
}) {
  const [settings, setSettings] = useState(initialSettings);
  const [jobs, setJobs] = useState<JobView[]>([]);
  const [system, setSystem] = useState<SystemStatus | null>(null);
  const [connected, setConnected] = useState(true);
  const [view, setView] = useState<View>("new");
  const [media, setMedia] = useState<MediaInfo | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const toastId = useRef(0);
  const knownStatus = useRef(new Map<string, JobView["status"]>());
  const t = dictionaries[settings.language];
  const tRef = useRef(t);
  const notifyRef = useRef(settings.notifications);

  useEffect(() => {
    tRef.current = t;
    notifyRef.current = settings.notifications;
    document.documentElement.lang = settings.language;
  }, [t, settings.language, settings.notifications]);

  const dismiss = useCallback((id: number) => setToasts((list) => list.filter((x) => x.id !== id)), []);
  const toast = useCallback(
    (kind: Toast["kind"], title: string, message?: string) => {
      const id = ++toastId.current;
      setToasts((list) => [...list.slice(-3), { id, kind, title, message }]);
      setTimeout(() => dismiss(id), kind === "error" ? 8000 : 4500);
    },
    [dismiss],
  );

  const saveSettings = useCallback(
    async (patch: Partial<Settings>) => {
      setSettings((current) => ({ ...current, ...patch }));
      try {
        setSettings(await api<Settings>("/api/settings", { method: "PUT", body: patch }));
      } catch (error) {
        const failure = asRequestError(error);
        setSettings(await api<Settings>("/api/settings").catch(() => initialSettings));
        const text = tRef.current.errors[failure.code];
        toast("error", text[0], failure.message);
      }
    },
    [initialSettings, toast],
  );

  // Theme (also used by the desktop title bar).
  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      const dark = settings.theme === "dark" || (settings.theme === "system" && media.matches);
      document.documentElement.classList.toggle("dark", dark);
      desktop()?.setTheme(dark ? "dark" : "light");
    };
    localStorage.setItem("kesit-theme", settings.theme);
    apply();
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [settings.theme]);

  // Live updates.
  useEffect(() => {
    let initialized = false;
    const track = (job: JobView) => {
      const previous = knownStatus.current.get(job.id);
      knownStatus.current.set(job.id, job.status);
      if (!initialized || !previous || previous === job.status) return;
      const dictionary = tRef.current;
      if (job.status === "completed" || job.status === "failed") {
        const title = job.status === "completed" ? dictionary.toast.completed : dictionary.toast.failed;
        const message = job.status === "completed" ? (job.outputName ?? job.title) : `${dictionary.errors[job.errorCode ?? "UNKNOWN"][0]} — ${job.title}`;
        toast(job.status === "completed" ? "success" : "error", title, message);
        if (notifyRef.current && typeof Notification !== "undefined" && (document.hidden || !document.hasFocus())) {
          if (Notification.permission === "granted") new Notification(title, { body: message });
          else if (Notification.permission === "default") void Notification.requestPermission();
        }
      }
    };
    const source = new EventSource("/api/events");
    source.onopen = () => setConnected(true);
    source.onerror = () => setConnected(false);
    source.onmessage = (event) => {
      const data = JSON.parse(event.data) as
        | { type: "snapshot"; jobs: JobView[] }
        | { type: "job"; job: JobView }
        | { type: "removed"; id: string }
        | { type: "system"; status: SystemStatus | null }
        | { type: "ping" };
      if (data.type === "snapshot") {
        data.jobs.forEach(track);
        initialized = true;
        setJobs(data.jobs);
      } else if (data.type === "job") {
        track(data.job);
        setJobs((list) => {
          const index = list.findIndex((j) => j.id === data.job.id);
          if (index === -1) return [data.job, ...list];
          const next = [...list];
          next[index] = data.job;
          return next;
        });
      } else if (data.type === "removed") {
        setJobs((list) => list.filter((j) => j.id !== data.id));
      } else if (data.type === "system" && data.status) {
        setSystem(data.status);
      }
    };
    return () => source.close();
  }, [toast]);

  // Taskbar progress in the desktop app.
  useEffect(() => {
    const running = jobs.filter((j) => j.status === "running");
    desktop()?.setProgress(running.length ? running.reduce((a, j) => a + j.progress, 0) / running.length : -1);
  }, [jobs]);

  const errorText = useCallback(
    (code: ErrorCode | null | undefined, message?: string | null) => {
      const [title, hint] = t.errors[code ?? "UNKNOWN"] ?? t.errors.UNKNOWN;
      return { title, hint, message: message ?? "" };
    },
    [t],
  );

  const value = useMemo<AppContextValue>(
    () => ({
      settings,
      saveSettings,
      t,
      desktopMode,
      jobs,
      system,
      connected,
      view,
      navigate: setView,
      media,
      setMedia,
      toasts,
      toast,
      dismiss,
      errorText,
    }),
    [settings, saveSettings, t, desktopMode, jobs, system, connected, view, media, toasts, toast, dismiss, errorText],
  );

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}
