"use client";

import { Ban, Download, ExternalLink, FolderOpen, ListVideo, RotateCcw, Scissors, Trash2, TriangleAlert } from "lucide-react";
import { useMemo, useState } from "react";
import { api, asRequestError } from "@/lib/client/api";
import { desktop } from "@/lib/client/desktop";
import { formatBytes, formatTime } from "@/lib/shared/time";
import { isAudioContainer, type JobView } from "@/lib/shared/types";
import { useApp } from "./app-context";
import { Badge, Button, Card, Modal, ProgressBar, cx } from "./ui";

function JobCard({ job, onDelete }: { job: JobView; onDelete: (job: JobView) => void }) {
  const { t, desktopMode, errorText, toast, settings } = useApp();
  const [showLog, setShowLog] = useState(false);
  const active = job.status === "running" || job.status === "queued";
  const failure = job.status === "failed" ? errorText(job.errorCode, job.errorMessage) : null;
  const time = job.finishedAt ?? job.createdAt;
  const savedData = job.strategy === "direct" && job.downloadedBytes && job.sourceBytes && job.downloadedBytes < job.sourceBytes * 0.9;

  const action = async (name: "cancel" | "retry") => {
    try {
      await api(`/api/jobs/${job.id}`, { method: "POST", body: { action: name } });
    } catch (error) {
      toast("error", t.errors[asRequestError(error).code][0], asRequestError(error).message);
    }
  };
  const open = async () => {
    const result = await desktop()?.openPath(job.outputPath!);
    if (result) toast("error", t.errors.NOT_FOUND[0], result);
  };

  return (
    <Card className="p-3" >
      <div className="flex gap-3" data-testid="job" data-status={job.status}>
        <div className="relative h-[72px] w-32 shrink-0 overflow-hidden rounded-lg bg-raised">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {job.thumbnail ? <img src={job.thumbnail} alt="" className="h-full w-full object-cover" /> : <ListVideo className="absolute left-1/2 top-1/2 h-6 w-6 -translate-x-1/2 -translate-y-1/2 text-muted" />}
        </div>

        <div className="min-w-0 flex-1 space-y-1.5">
          <p className="truncate text-sm font-semibold" title={job.outputName ?? job.title}>
            {job.status === "completed" ? job.outputName : job.title}
          </p>
          <div className="flex flex-wrap items-center gap-1">
            <Badge tone="accent">{job.output.container.toUpperCase()}</Badge>
            {!isAudioContainer(job.output.container) && job.output.quality !== "best" && <Badge>{job.output.quality}p</Badge>}
            {job.merge ? (
              <Badge tone="clip">{t.queue.merged(job.segments!.length)}</Badge>
            ) : job.segments ? (
              <Badge tone="clip">
                <Scissors className="h-3 w-3" />
                {formatTime(job.segments[0].start)} – {formatTime(job.segments[0].end)}
              </Badge>
            ) : (
              <Badge>{t.queue.fullVideo}</Badge>
            )}
            {job.segments && job.output.cutMode === "precise" && <Badge>{t.options.precise}</Badge>}
            {job.extractor && job.extractor !== "local" && <Badge>{job.extractor}</Badge>}
          </div>

          {active && (
            <>
              <ProgressBar value={job.progress} indeterminate={job.status === "running" && job.progress === 0} />
              <div className="flex flex-wrap gap-x-3 text-xs text-muted">
                <span className="font-medium text-ink">{job.status === "queued" ? t.status.queued : t.stage[job.stage]}</span>
                {job.status === "running" && <span>{Math.round(job.progress * 100)}%</span>}
                {!!job.speed && <span>{formatBytes(job.speed)}/s</span>}
                {!!job.downloadedBytes && <span>{t.queue.fetched(formatBytes(job.downloadedBytes))}</span>}
                {job.eta !== null && job.status === "running" && (
                  <span>
                    {t.queue.remaining}: {formatTime(job.eta)}
                  </span>
                )}
              </div>
            </>
          )}

          {job.status === "completed" && (
            <div className="flex flex-wrap gap-x-3 text-xs text-muted">
              <span className="text-good">{t.status.completed}</span>
              <span>{formatBytes(job.outputSize)}</span>
              {savedData && <span>✂ {t.queue.saved(formatBytes(job.downloadedBytes), formatBytes(job.sourceBytes))}</span>}
              <span>{new Date(time).toLocaleString(settings.language)}</span>
            </div>
          )}

          {job.status === "canceled" && <p className="text-xs text-muted">{t.status.canceled}</p>}

          {failure && (
            <div className="rounded-lg bg-bad/10 p-2 text-xs">
              <p className="flex items-center gap-1.5 font-semibold text-bad">
                <TriangleAlert className="h-3.5 w-3.5" /> {failure.title}
              </p>
              {failure.hint && <p className="text-muted">{failure.hint}</p>}
            </div>
          )}

          {(job.status === "failed" || showLog) && job.log && (
            <button type="button" onClick={() => setShowLog(!showLog)} className="cursor-pointer text-xs text-muted underline">
              {t.queue.log}
            </button>
          )}
          {showLog && <pre className="max-h-52 overflow-auto whitespace-pre-wrap rounded-lg bg-raised p-2 font-mono text-[11px] text-muted">{job.log}</pre>}
        </div>

        <div className="flex shrink-0 flex-col items-end gap-1 sm:flex-row sm:items-start">
          {active && (
            <Button size="sm" variant="danger" onClick={() => action("cancel")} data-testid="cancel">
              <Ban className="h-3.5 w-3.5" /> {t.common.cancel}
            </Button>
          )}
          {job.status === "completed" && desktopMode && (
            <>
              <Button size="sm" variant="primary" onClick={open}>
                <ExternalLink className="h-3.5 w-3.5" /> {t.queue.open}
              </Button>
              <Button size="icon" variant="ghost" className="!h-8 !w-8" onClick={() => desktop()?.revealPath(job.outputPath!)} title={t.queue.reveal} aria-label={t.queue.reveal}>
                <FolderOpen className="h-4 w-4" />
              </Button>
            </>
          )}
          {job.status === "completed" && !desktopMode && (
            <a href={`/api/jobs/${job.id}/file`} download className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-accent px-2.5 text-xs font-medium text-accent-ink hover:brightness-110">
              <Download className="h-3.5 w-3.5" /> {t.queue.saveFile}
            </a>
          )}
          {!active && (
            <>
              <Button size="icon" variant="ghost" className="!h-8 !w-8" onClick={() => action("retry")} title={job.status === "completed" ? t.queue.again : t.common.retry} aria-label={t.common.retry} data-testid="retry">
                <RotateCcw className="h-4 w-4" />
              </Button>
              <Button size="icon" variant="ghost" className="!h-8 !w-8" onClick={() => onDelete(job)} title={t.common.delete} aria-label={t.common.delete}>
                <Trash2 className="h-4 w-4" />
              </Button>
            </>
          )}
        </div>
      </div>
    </Card>
  );
}

export function JobsView({ mode }: { mode: "queue" | "history" }) {
  const { jobs, t, toast, navigate } = useApp();
  const [search, setSearch] = useState("");
  const [deleting, setDeleting] = useState<JobView | null>(null);
  const [deleteFile, setDeleteFile] = useState(false);
  const [opened] = useState(() => Date.now());

  const list = useMemo(() => {
    const needle = search.trim().toLocaleLowerCase();
    if (mode === "queue") {
      const active = jobs.filter((j) => j.status === "running" || j.status === "queued").sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      // Recently finished jobs stay visible for a while so results are easy to reach.
      const recent = jobs.filter((j) => j.finishedAt && opened - Date.parse(j.finishedAt) < 60 * 60_000);
      return [...active, ...recent.filter((j) => !active.includes(j))];
    }
    return jobs
      .filter((j) => !["running", "queued"].includes(j.status))
      .filter((j) => !needle || `${j.title} ${j.outputName ?? ""} ${j.sourceUrl}`.toLocaleLowerCase().includes(needle));
  }, [jobs, mode, search, opened]);

  const remove = async () => {
    if (!deleting) return;
    try {
      await api(`/api/jobs/${deleting.id}${deleteFile ? "?file=1" : ""}`, { method: "DELETE" });
    } catch (error) {
      toast("error", t.errors[asRequestError(error).code][0], asRequestError(error).message);
    }
    setDeleting(null);
    setDeleteFile(false);
  };

  return (
    <div className={cx("mx-auto flex w-full max-w-4xl flex-col gap-3 p-5")}>
      {mode === "history" && (
        <div className="flex gap-2">
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t.common.search}
            className="h-9 min-w-0 flex-1 rounded-lg border border-line bg-surface px-3 text-sm outline-none focus:border-accent"
          />
          <Button onClick={() => api("/api/jobs", { method: "DELETE" })} disabled={!list.length}>
            <Trash2 className="h-4 w-4" /> {t.queue.clear}
          </Button>
        </div>
      )}
      {!list.length && (
        <div className="flex flex-col items-center gap-3 py-24 text-muted">
          <ListVideo className="h-10 w-10 opacity-50" />
          <p className="text-sm">{mode === "queue" ? t.queue.empty : t.queue.historyEmpty}</p>
          <Button variant="primary" onClick={() => navigate("new")}>
            {t.nav.new}
          </Button>
        </div>
      )}
      {list.map((job) => (
        <JobCard key={job.id} job={job} onDelete={setDeleting} />
      ))}

      {deleting && (
        <Modal title={t.queue.remove} onClose={() => setDeleting(null)}>
          <p className="mb-4 break-words text-sm text-muted">{deleting.outputName ?? deleting.title}</p>
          {deleting.outputPath && (
            <label className="mb-4 flex cursor-pointer items-center gap-2 text-sm">
              <input type="checkbox" checked={deleteFile} onChange={(e) => setDeleteFile(e.target.checked)} className="h-4 w-4 accent-(--accent)" />
              {t.queue.removeFile}
            </label>
          )}
          <div className="flex justify-end gap-2">
            <Button onClick={() => setDeleting(null)}>{t.common.cancel}</Button>
            <Button variant="primary" onClick={remove}>
              {t.common.delete}
            </Button>
          </div>
        </Modal>
      )}
    </div>
  );
}
