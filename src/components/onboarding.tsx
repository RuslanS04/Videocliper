"use client";

import { Check } from "lucide-react";
import { useState } from "react";
import { api } from "@/lib/client/api";
import type { DepName } from "@/lib/shared/types";
import { useApp } from "./app-context";
import { Button, Modal, ProgressBar } from "./ui";

const LABELS: Record<DepName, string> = { ytdlp: "yt-dlp", ffmpeg: "FFmpeg", deno: "Deno (JavaScript)" };

export function DependencyList() {
  const { system, t } = useApp();
  if (!system) return <p className="text-sm text-muted">{t.common.loading}</p>;
  return (
    <ul className="space-y-3">
      {(Object.keys(LABELS) as DepName[]).map((name) => {
        const dep = system.deps[name];
        return (
          <li key={name}>
            <div className="mb-1 flex justify-between gap-3 text-sm">
              <span className="font-medium">{LABELS[name]}</span>
              <span className={dep.state === "error" ? "text-bad" : "text-muted"}>
                {t.setup.states[dep.state]}
                {dep.state === "downloading" && dep.progress !== null ? ` ${Math.round(dep.progress * 100)}%` : ""}
                {dep.state === "ready" && dep.version ? ` · ${dep.version.slice(0, 24)}` : ""}
              </span>
            </div>
            <ProgressBar
              value={dep.state === "ready" ? 1 : (dep.progress ?? 0)}
              tone={dep.state === "ready" ? "good" : dep.state === "error" ? "bad" : "accent"}
              indeterminate={dep.state === "installing" || (dep.state === "downloading" && dep.progress === null)}
            />
            {dep.error && <p className="mt-1 break-words text-xs text-bad">{dep.error}</p>}
          </li>
        );
      })}
    </ul>
  );
}

export function Onboarding() {
  const { settings, saveSettings, system, t } = useApp();
  const [accepted, setAccepted] = useState(false);
  const [hidden, setHidden] = useState(false);

  if (!settings.termsAccepted) {
    return (
      <Modal title={t.setup.welcome}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/icon.svg" alt="" className="mb-4 h-14 w-14" />
        <ul className="mb-5 space-y-2.5">
          {t.setup.terms.map((line) => (
            <li key={line} className="flex gap-2.5 text-sm text-muted">
              <Check className="mt-0.5 h-4 w-4 shrink-0 text-accent" /> {line}
            </li>
          ))}
        </ul>
        <label className="mb-4 flex cursor-pointer items-center gap-2.5 text-sm">
          <input type="checkbox" checked={accepted} onChange={(e) => setAccepted(e.target.checked)} className="h-4 w-4 accent-(--accent)" />
          {t.setup.accept}
        </label>
        <Button variant="primary" className="w-full" disabled={!accepted} onClick={() => saveSettings({ termsAccepted: true })}>
          {t.setup.start}
        </Button>
      </Modal>
    );
  }

  if (!system || system.ready || hidden) return null;
  const failed = Object.values(system.deps).some((d) => d.state === "error");
  return (
    <Modal title={t.setup.installing}>
      <p className="mb-4 text-sm text-muted">{failed ? t.setup.failed : t.setup.installingHint}</p>
      <DependencyList />
      <div className="mt-5 flex justify-end gap-2">
        {failed && (
          <Button variant="primary" onClick={() => api("/api/system", { method: "POST", body: { action: "install" } })}>
            {t.common.retry}
          </Button>
        )}
        <Button onClick={() => setHidden(true)}>{t.setup.background}</Button>
      </div>
    </Modal>
  );
}
