"use client";

import { ClipboardCopy, FileDown, FolderOpen, RefreshCw, ShieldCheck } from "lucide-react";
import { useState, type ReactNode } from "react";
import { api, asRequestError } from "@/lib/client/api";
import { desktop } from "@/lib/client/desktop";
import { FILENAME_TOKENS, renderFileName } from "@/lib/shared/filename";
import type { CookieBrowser, DepName, SystemStatus } from "@/lib/shared/types";
import { useApp } from "./app-context";
import { DependencyList } from "./onboarding";
import { Button, Card, Field, Segmented, Select, Toggle } from "./ui";

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Card className="space-y-4 p-5">
      <h2 className="text-base font-semibold">{title}</h2>
      {children}
    </Card>
  );
}

function TextSetting({ value, onCommit, placeholder, disabled, mono }: { value: string; onCommit: (v: string) => void; placeholder?: string; disabled?: boolean; mono?: boolean }) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft !== null && draft !== value) onCommit(draft);
    setDraft(null);
  };
  return (
    <input
      value={draft ?? value}
      disabled={disabled}
      placeholder={placeholder}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
      spellCheck={false}
      className={`h-9 w-full min-w-0 rounded-lg border border-line bg-canvas px-2.5 text-sm outline-none focus:border-accent disabled:opacity-50 ${mono ? "font-mono" : ""}`}
    />
  );
}

export function SettingsView() {
  const { settings, saveSettings, t, desktopMode, system, toast } = useApp();
  const [checking, setChecking] = useState(false);

  const checkUpdates = async () => {
    setChecking(true);
    try {
      await api<SystemStatus>("/api/system", { method: "POST", body: { action: "checkUpdates" } });
      toast("success", t.settings.upToDate);
    } catch (error) {
      toast("error", t.errors[asRequestError(error).code][0], asRequestError(error).message);
    } finally {
      setChecking(false);
    }
  };

  const copyReport = async () => {
    const report = await (await fetch("/api/system/diagnostics")).text();
    await navigator.clipboard.writeText(report);
    toast("success", t.common.copied);
  };

  const browseFolder = async () => {
    const folder = await desktop()?.pickFolder(settings.outputDir);
    if (folder) void saveSettings({ outputDir: folder });
  };
  const browseCookies = async () => {
    const file = await desktop()?.pickCookies();
    if (file) void saveSettings({ cookiesFile: file });
  };

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 p-5 pb-16">
      <Section title={t.settings.general}>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t.settings.language}>
            <Segmented
              value={settings.language}
              onChange={(language) => saveSettings({ language })}
              options={[
                { value: "tr", label: "Türkçe" },
                { value: "en", label: "English" },
              ]}
            />
          </Field>
          <Field label={t.settings.theme}>
            <Segmented
              value={settings.theme}
              onChange={(theme) => saveSettings({ theme })}
              options={[
                { value: "dark", label: t.settings.dark },
                { value: "light", label: t.settings.light },
                { value: "system", label: t.settings.system },
              ]}
            />
          </Field>
        </div>
        <Toggle checked={settings.notifications} onChange={(notifications) => saveSettings({ notifications })} label={t.settings.notifications} />
      </Section>

      <Section title={t.settings.downloads}>
        <Field label={t.settings.outputFolder} hint={desktopMode ? undefined : t.settings.webFolder}>
          <div className="flex gap-2">
            <TextSetting value={settings.outputDir} onCommit={(outputDir) => saveSettings({ outputDir })} disabled={!desktopMode} mono />
            {desktopMode && (
              <Button onClick={browseFolder}>
                <FolderOpen className="h-4 w-4" /> {t.common.browse}
              </Button>
            )}
          </div>
        </Field>
        <Field label={t.settings.template} hint={`${t.settings.templateHint} ${FILENAME_TOKENS.join("  ")}`}>
          <TextSetting value={settings.filenameTemplate} onCommit={(filenameTemplate) => saveSettings({ filenameTemplate })} mono />
          <p className="truncate font-mono text-xs text-muted">
            → {renderFileName(settings.filenameTemplate, { title: "Örnek video", uploader: "Kanal", id: "abc123", quality: "1080p", start: 65, end: 95 })}.mp4
          </p>
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t.settings.concurrency}>
            <Segmented value={settings.concurrency} onChange={(concurrency) => saveSettings({ concurrency })} options={[1, 2, 3, 4, 5, 6].map((n) => ({ value: n, label: n }))} />
          </Field>
          <Field label={t.settings.preset}>
            <Segmented
              value={settings.encodePreset}
              onChange={(encodePreset) => saveSettings({ encodePreset })}
              options={[
                { value: "fast", label: t.settings.presetFast },
                { value: "balanced", label: t.settings.presetBalanced },
                { value: "quality", label: t.settings.presetQuality },
              ]}
            />
          </Field>
        </div>
        <Toggle checked={settings.hardwareAccel} onChange={(hardwareAccel) => saveSettings({ hardwareAccel })} label={t.settings.hardware} />
        <p className="text-xs text-muted">
          {t.settings.detected}: {system?.hardwareEncoders.join(", ") || "—"}
        </p>
      </Section>

      {desktopMode && (
        <Section title={t.settings.network}>
          <Field label={t.settings.cookies} hint={t.settings.cookiesHint}>
            <Select
              value={settings.cookiesFromBrowser}
              onChange={(value) => saveSettings({ cookiesFromBrowser: value as CookieBrowser })}
              options={[
                { value: "", label: t.common.off },
                { value: "firefox", label: "Firefox" },
                { value: "chrome", label: "Chrome" },
                { value: "edge", label: "Edge" },
                { value: "brave", label: "Brave" },
                { value: "opera", label: "Opera" },
                { value: "vivaldi", label: "Vivaldi" },
                { value: "chromium", label: "Chromium" },
              ]}
            />
          </Field>
          <Field label={t.settings.cookiesFile}>
            <div className="flex gap-2">
              <TextSetting value={settings.cookiesFile} onCommit={(cookiesFile) => saveSettings({ cookiesFile })} placeholder="C:\…\cookies.txt" mono />
              <Button onClick={browseCookies}>{t.common.browse}</Button>
            </div>
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t.settings.proxy}>
              <TextSetting value={settings.proxy} onCommit={(proxy) => saveSettings({ proxy })} placeholder="http://127.0.0.1:8080" mono />
            </Field>
            <Field label={t.settings.rateLimit}>
              <TextSetting value={String(settings.rateLimitMBps)} onCommit={(v) => saveSettings({ rateLimitMBps: Number(v.replace(",", ".")) || 0 })} />
            </Field>
          </div>
        </Section>
      )}

      <Section title={t.settings.components}>
        <DependencyList />
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="primary" loading={checking} onClick={checkUpdates}>
            {!checking && <RefreshCw className="h-4 w-4" />} {checking ? t.settings.checking : t.settings.checkUpdates}
          </Button>
          {(["ytdlp", "ffmpeg", "deno"] as DepName[]).map((name) => (
            <Button key={name} size="sm" variant="ghost" onClick={() => api("/api/system", { method: "POST", body: { action: "install", name } })}>
              {t.settings.reinstall}: {name === "ytdlp" ? "yt-dlp" : name === "ffmpeg" ? "FFmpeg" : "Deno"}
            </Button>
          ))}
        </div>
        {system?.lastUpdateCheck && (
          <p className="text-xs text-muted">
            {t.settings.lastCheck}: {new Date(system.lastUpdateCheck).toLocaleString(settings.language)}
          </p>
        )}
        <Toggle checked={settings.autoUpdate} onChange={(autoUpdate) => saveSettings({ autoUpdate })} label={t.settings.autoUpdate} />
        <Field label={t.settings.channel}>
          <Segmented
            value={settings.ytdlpChannel}
            onChange={(ytdlpChannel) => saveSettings({ ytdlpChannel })}
            options={[
              { value: "stable", label: t.settings.stable },
              { value: "nightly", label: t.settings.nightly },
            ]}
          />
        </Field>
      </Section>

      <Section title={t.settings.diagnostics}>
        <p className="text-sm text-muted">{t.settings.diagnosticsHint}</p>
        <div className="flex flex-wrap gap-2">
          <Button onClick={copyReport}>
            <ClipboardCopy className="h-4 w-4" /> {t.settings.copyReport}
          </Button>
          <a href="/api/system/diagnostics" download="kesit-diagnostics.txt" className="inline-flex h-9 items-center gap-2 rounded-lg border border-line px-3.5 text-sm font-medium hover:bg-raised">
            <FileDown className="h-4 w-4" /> {t.settings.saveReport}
          </a>
        </div>
      </Section>

      <Section title={t.settings.about}>
        <div className="flex items-center gap-3">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/icon.svg" alt="" className="h-12 w-12" />
          <div>
            <p className="font-semibold">Kesit</p>
            <p className="text-xs text-muted">
              {t.settings.version} {system?.appVersion ?? ""} · yt-dlp (Unlicense) · FFmpeg (GPL) · Deno (MIT)
            </p>
          </div>
        </div>
        <ul className="space-y-1.5">
          {t.setup.terms.map((line) => (
            <li key={line} className="flex gap-2 text-xs text-muted">
              <ShieldCheck className="h-4 w-4 shrink-0 text-accent" /> {line}
            </li>
          ))}
        </ul>
      </Section>
    </div>
  );
}
