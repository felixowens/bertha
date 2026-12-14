import { useEffect, useState } from "react"
import { cn } from "cn"
import { KeyRound, Pause, Pencil, Play, Plus, Trash2 } from "lucide-react"
import type { FilterUsage, InboundFilter, LogLevel, Monitor, Project, ProjectFilters, ProjectLogSettings, ProjectSetup } from "../contract/domain"
import type { MonitorInput } from "../contract/actions"
import type { ProjectSettingsPage } from "../contract/pages"
import { backend } from "@/data/backend"
import { useLoadable, type Ready } from "@/data/useLoadable"
import { TopBar } from "@/components/shell/TopBar"
import { useShell, isOwner } from "@/components/shell/ShellContext"
import { FirstEvent, KeyField, Snippets } from "@/components/projects/Setup"
import { ProjectHeader } from "@/components/projects/ProjectHeader"
import { ProjectFields, draftOf, inputOf, type ProjectDraft } from "@/components/projects/ProjectFields"
import { MonitorForm } from "@/components/uptime/MonitorForm"
import { Ribbon } from "@/components/charts/cells"
import { Button } from "@/components/ui/button"
import { Dialog, Field, Input, Select, Switch } from "@/components/ui/form"
import { Avatar, Mono, Square, toneText } from "@/components/ui/primitives"
import { toast } from "@/components/ui/toast"
import { ProseInput } from "@/components/ui/prose"
import { Markdown } from "@/lib/markdown"
import { EmptyState, ErrorState, InlineError, Skeleton } from "@/components/ui/states"
import { bytes, num, plural, stamp } from "@/lib/format"
import { LOG_LEVELS } from "@/lib/logs"
import { envShort, logLevelAtLeast, monitorLabel, monitorTone, runtimeLabel } from "@/lib/meaning"
import { Link, navigate } from "@/lib/router"
import { useResetState } from "@/lib/useResetState"

type Data = Ready<ProjectSettingsPage>

/** One settings block: what it is on the left, the controls on the right. */
function Block({ id, title, children, intro, danger }: { id?: string; title: string; intro?: React.ReactNode; children: React.ReactNode; danger?: boolean }) {
  return (
    <section id={id} className="grid scroll-mt-20 gap-x-10 gap-y-4 border-b border-hairline px-4 py-8 last:border-b-0 md:px-6 lg:grid-cols-[260px_minmax(0,1fr)]">
      <div>
        <h2 className={cn("text-sm font-medium", danger ? "text-danger" : "text-foreground")}>{title}</h2>
        {intro && <div className="mt-1.5 text-sm text-faint">{intro}</div>}
      </div>
      <div className="flex min-w-0 max-w-2xl flex-col gap-4">{children}</div>
    </section>
  )
}

function Connection({ data, onRotated }: { data: Data; onRotated: (s: ProjectSetup) => void }) {
  const owner = isOwner(useShell())
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [fresh, setFresh] = useState(false)
  const [shown, setShown] = useState(false)
  const rotate = async () => {
    setBusy(true)
    setError(null)
    const r = await backend.rotateIngestKey(data.project.id)
    setBusy(false)
    setConfirm(false)
    if (r.ok) {
      setFresh(true)
      setShown(true)
      onRotated(r.value)
      toast({ tone: "warn", body: "New key issued. The old one stopped working just now." })
    } else setError(r.failure === "permission_denied" ? `${r.message} Ask the owner to rotate it.` : r.message)
  }
  return (
    <Block title="Connection" intro="The key your app's error client sends with every event. The snippet sets it up and tags each deploy.">
      <FirstEvent setup={data.setup} lastEventAt={data.project.lastEventAt} hide={shown ? undefined : data.setup.ingestKey} />
      <div className="flex flex-col gap-1.5">
        <div className="flex items-baseline justify-between gap-4">
          <span className="text-xs text-muted-foreground">Connection key</span>
          {fresh && <span className="text-xs text-warn">Redeploy every app that uses this project.</span>}
        </div>
        <KeyField key={data.setup.ingestKey} value={data.setup.ingestKey} fresh={fresh} shown={shown} onShownChange={setShown} />
        {error && <InlineError className="mt-1">{error}</InlineError>}
      </div>
      <Snippets snippets={data.setup.snippets} hide={shown ? undefined : data.setup.ingestKey} />
      {owner ? (
        <div>
          <Button variant="outline" size="sm" onClick={() => setConfirm(true)}>
            <KeyRound /> Rotate key
          </Button>
        </div>
      ) : (
        <p className="text-xs text-faint">Only the owner can rotate the key.</p>
      )}
      <Dialog
        open={confirm}
        onOpenChange={setConfirm}
        title="Rotate the connection key?"
        description="The current key stops working the moment you confirm. Events from apps still using it are dropped until they're redeployed with the new one."
      >
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={() => setConfirm(false)}>
            Cancel
          </Button>
          <Button variant="destructive" disabled={busy} onClick={() => void rotate()}>
            {busy ? "Rotating…" : "Rotate key"}
          </Button>
        </div>
      </Dialog>
    </Block>
  )
}

function SourceMaps({ setup, projectKey }: { setup: ProjectSetup; projectKey: string }) {
  const sm = setup.sourceMaps
  const cmd = setup.snippets.flatMap((s) => s.code.split("\n")).find((l) => l.includes("--sourcemaps")) ?? `npx bertha-cli release --project ${projectKey.toLowerCase()} --sourcemaps ./build`
  return (
    <Block id="source-maps" title="Source maps" intro="With them, stack traces show your original files and line numbers instead of minified chunks.">
      {sm.latestRelease === null ? (
        <p className="flex items-center gap-2 text-sm text-faint">
          <Square tone="void" hollow /> No releases yet. Upload maps with your first deploy.
        </p>
      ) : sm.uploaded ? (
        <p className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          <Square tone="ok" /> Uploaded for <Mono className="text-foreground">{sm.latestRelease}</Mono>, the latest release.
        </p>
      ) : (
        <div className="rounded-lg border border-warn/30 bg-warn/5 p-4">
          <p className="flex flex-wrap items-center gap-2 text-sm text-foreground">
            <Square tone="warn" /> Missing for <Mono>{sm.latestRelease}</Mono>, the latest release.
          </p>
          <p className="mt-1 pl-4 text-sm text-muted-foreground">Its stack traces show minified code. Add this to the build step, after the build:</p>
          <pre className="mt-3 overflow-x-auto rounded-md border border-hairline bg-sidebar p-3 font-mono text-xs text-foreground">{cmd}</pre>
        </div>
      )}
    </Block>
  )
}

function Details({ data, onSaved }: { data: Data; onSaved: (p: Project) => void }) {
  const shell = useShell()
  const owner = isOwner(shell)
  const p = data.project
  const [draft, setDraft] = useState<ProjectDraft>(() => draftOf(p))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<{ kind: "name_taken" | "invalid_name" | "permission_denied"; message: string } | null>(null)
  const saved = JSON.stringify(inputOf(draftOf(p)))
  const dirty = JSON.stringify(inputOf(draft)) !== saved

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    const r = await backend.updateProject(p.id, { ...inputOf(draft), brief: data.brief })
    setBusy(false)
    if (r.ok) {
      onSaved(r.value)
      setDraft(draftOf(r.value))
      shell.reload()
      toast({ tone: "ok", body: "Project saved." })
    } else setError({ kind: r.failure, message: r.message })
  }

  if (!owner)
    return (
      <Block title="Details" intro="Only the owner can change these.">
        <dl className="flex flex-col text-sm">
          {(
            [
              ["Name", p.name],
              ["Client", p.client ?? "Personal project"],
              ["Site", p.url ? <Mono key="u">{p.url}</Mono> : "—"],
              ["Repository", p.repoUrl ? <Mono key="r">{p.repoUrl}</Mono> : "—"],
              ["Runs on", p.runtimes.map((r) => runtimeLabel[r]).join(", ")],
              ["Environments", p.environments.map((e) => envShort[e]).join(", ")],
            ] as [string, React.ReactNode][]
          ).map(([k, v]) => (
            <div key={k} className="flex justify-between gap-4 border-b border-hairline py-2 last:border-b-0">
              <dt className="text-faint">{k}</dt>
              <dd className="truncate text-foreground">{v}</dd>
            </div>
          ))}
        </dl>
      </Block>
    )

  return (
    <Block title="Details">
      <form onSubmit={submit} className="flex flex-col gap-5">
        <ProjectFields
          draft={draft}
          onChange={(d) => {
            setDraft(d)
            setError(null)
          }}
          nameError={error?.kind === "name_taken" || error?.kind === "invalid_name" ? error.message : undefined}
        />
        {error?.kind === "permission_denied" && <InlineError>{error.message}</InlineError>}
        <div className="flex items-center gap-2">
          <Button type="submit" size="sm" disabled={!dirty || busy || !draft.name.trim() || !draft.runtimes.length}>
            {busy ? "Saving…" : "Save details"}
          </Button>
          {dirty && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => {
                setDraft(draftOf(p))
                setError(null)
              }}
            >
              Discard changes
            </Button>
          )}
        </div>
      </form>
    </Block>
  )
}

const BRIEF_LIMIT = 4000

/** What anyone triaging should know first. Agents read it with every issue. */
function Brief({ data, onSaved }: { data: Data; onSaved: (brief: string | null) => void }) {
  const owner = isOwner(useShell())
  const p = data.project
  const [draft, setDraft] = useState(data.brief ?? "")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const dirty = draft.trim() !== (data.brief ?? "")
  const intro = "What anyone triaging this project should know first: the stack, where it runs, known noise. People and agents see it with every issue."

  if (!owner)
    return (
      <Block id="brief" title="Brief" intro={intro}>
        {data.brief ? (
          <div className="text-sm text-muted-foreground">
            <Markdown source={data.brief} repoUrl={p.repoUrl} />
          </div>
        ) : (
          <p className="text-sm text-faint">No brief yet. Only the owner can write one.</p>
        )}
      </Block>
    )

  const save = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    const brief = draft.trim() || null
    try {
      const r = await backend.updateProject(p.id, { ...inputOf(draftOf(p)), brief })
      if (r.ok) {
        onSaved(brief)
        setDraft(brief ?? "")
        toast({ tone: "ok", body: brief ? "Brief saved." : "Brief removed." })
      } else setError(r.message)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Block id="brief" title="Brief" intro={intro}>
      <form onSubmit={save} className="flex flex-col gap-4">
        <Field label="Brief" hint="Markdown. Short and specific beats complete." error={error ?? undefined}>
          {(id, d) => (
            <ProseInput
              id={id}
              describedBy={d}
              label="Brief"
              rows={7}
              value={draft}
              invalid={!!error}
              onChange={(v) => {
                setDraft(v)
                setError(null)
              }}
              repoUrl={p.repoUrl}
              limit={BRIEF_LIMIT}
              placeholder={"e.g. Next.js on Vercel. Payments through Stripe.\n\n- `ResizeObserver loop` errors are browser noise."}
            />
          )}
        </Field>
        <div className="flex items-center gap-2">
          <Button type="submit" size="sm" disabled={!dirty || busy || draft.trim().length > BRIEF_LIMIT}>
            {busy ? "Saving…" : "Save brief"}
          </Button>
          {dirty && (
            <Button type="button" size="sm" variant="ghost" onClick={() => setDraft(data.brief ?? "")}>
              Discard changes
            </Button>
          )}
        </div>
      </form>
    </Block>
  )
}

const WATCHING: Record<Data["fixWatching"], React.ReactNode> = {
  on: null,
  off: "Mark fixes shipped from the issue.",
  no_token: (
    <>
      Set <Mono className="text-foreground">BERTHA_GITHUB_TOKEN</Mono> to watch fixes automatically. Until then, mark fixes shipped from the issue.
    </>
  ),
  not_github: "Only GitHub repos are watched. Mark fixes shipped from the issue.",
  no_repo: "Add a repository URL above to watch fixes automatically. Until then, mark fixes shipped from the issue.",
}

/** Whether a fixed triage's PR is followed to production, which resolves the issue. */
function FixWatching({ data, onSaved }: { data: Data; onSaved: (watchFixes: boolean) => void }) {
  const owner = isOwner(useShell())
  const p = data.project
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const intro = "When a triage is marked fixed with a PR, bertha follows it until a production release contains it, then resolves the issue."

  const save = async (watchFixes: boolean) => {
    setBusy(true)
    setError(null)
    const r = await backend.updateProject(p.id, { ...inputOf(draftOf(p)), brief: data.brief, watchFixes })
    setBusy(false)
    if (r.ok) {
      onSaved(watchFixes)
      toast({ tone: "quiet", body: watchFixes ? "Watching fixes on GitHub." : "Stopped watching fixes." })
    } else setError(r.message)
  }

  return (
    <Block id="fixes" title="Fixes" intro={intro}>
      <div className="flex items-start gap-3">
        {owner && <Switch checked={data.watchFixes} onChange={(v) => !busy && void save(v)} label="Watch fixes on GitHub" />}
        <div className="min-w-0">
          <p className="text-sm text-foreground">Watch fixes on GitHub</p>
          {(WATCHING[data.fixWatching] || !owner) && (
            <p className="mt-0.5 text-sm text-pretty text-muted-foreground">
              {WATCHING[data.fixWatching]}
              {!owner && (
                <span className="text-faint">
                  {WATCHING[data.fixWatching] ? " " : ""}Only the owner can change this.
                </span>
              )}
            </p>
          )}
        </div>
      </div>
      {error && <InlineError>{error}</InlineError>}
    </Block>
  )
}

/** What the project's logs keep, and how much they hold. */
function Logs({ data, onSaved }: { data: Data; onSaved: (logs: ProjectLogSettings) => void }) {
  const owner = isOwner(useShell())
  const p = data.project
  // The form follows what was saved.
  const [minLevel, setMinLevel] = useResetState<LogLevel>(data.logs.minLevel, [data.logs])
  const [days, setDays] = useResetState(String(data.logs.retentionDays), [data.logs])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const n = Number(days)
  const daysOk = Number.isInteger(n) && n >= 1 && n <= 90
  const changed = minLevel !== data.logs.minLevel || n !== data.logs.retentionDays
  const u = data.logUsage

  const save = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!daysOk || !changed) return
    setBusy(true)
    setError(null)
    const logs = { minLevel, retentionDays: n }
    try {
      const r = await backend.updateProject(p.id, { ...inputOf(draftOf(p)), brief: data.brief, logs })
      if (r.ok) {
        onSaved(logs)
        toast({ tone: "quiet", body: `Keeping ${logLevelAtLeast[minLevel].toLowerCase()} for ${plural(n, "day")}.` })
      } else setError(r.message)
    } catch (err) {
      setError(err instanceof Error ? err.message : "bertha couldn't save this. Nothing was changed.")
    }
    setBusy(false)
  }

  return (
    <Block
      id="logs"
      title="Logs"
      intro={
        <>
          Lines the app logs, kept to search and to see around each error.{" "}
          <Link to={`/projects/${p.id}/logs`} className="text-muted-foreground underline decoration-border underline-offset-4 hover:text-foreground">
            Open its logs
          </Link>
        </>
      }
    >
      <dl className="grid grid-cols-2 gap-x-6 gap-y-3 rounded-lg border border-hairline bg-card px-4 py-3 sm:grid-cols-4">
        <div>
          <dt className="text-xs text-faint">Lines kept</dt>
          <dd><Mono className="text-sm text-foreground">{num(u.lines)}</Mono></dd>
        </div>
        <div>
          <dt className="text-xs text-faint">Size</dt>
          <dd><Mono className="text-sm text-foreground">{bytes(u.bytes)}</Mono></dd>
        </div>
        <div>
          <dt className="text-xs text-faint">Oldest</dt>
          <dd><Mono className="text-sm text-foreground">{u.oldest ? stamp(u.oldest) : "—"}</Mono></dd>
        </div>
        <div>
          <dt className="text-xs text-faint">Dropped today</dt>
          <dd className="flex items-center gap-1.5">
            {u.droppedToday > 0 && <Square tone="warn" />}
            <Mono className={cn("text-sm", u.droppedToday > 0 ? "text-warn" : "text-foreground")}>{num(u.droppedToday)}</Mono>
          </dd>
        </div>
      </dl>
      {u.droppedToday > 0 && (
        <p className="text-sm text-pretty text-muted-foreground">
          It sent more than 2,000 lines a minute, so bertha dropped the rest. {owner ? "Raise the minimum level below, or log less." : "Its owner can raise the minimum level."}
        </p>
      )}
      {owner ? (
        <form onSubmit={save} className="flex flex-col gap-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Keep lines at">
              {(id, d) => (
                <Select id={id} aria-describedby={d} value={minLevel} onChange={(e) => setMinLevel(e.target.value as LogLevel)}>
                  {[...LOG_LEVELS].reverse().map((l) => (
                    <option key={l} value={l}>
                      {logLevelAtLeast[l]}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label="Keep them for" hint={daysOk ? "1 to 90 days." : undefined} error={daysOk ? undefined : "Logs can be kept for 1 to 90 days."}>
              {(id, d) => (
                <div className="relative">
                  <Input id={id} aria-describedby={d} aria-invalid={!daysOk} inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value.trim())} className="pr-14 font-mono" />
                  <span className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-sm text-faint">days</span>
                </div>
              )}
            </Field>
          </div>
          {error && <InlineError>{error}</InlineError>}
          <div>
            <Button type="submit" size="sm" disabled={busy || !changed || !daysOk}>
              {busy ? "Saving…" : "Save"}
            </Button>
          </div>
        </form>
      ) : (
        <p className="text-sm text-muted-foreground">
          Keeps {logLevelAtLeast[data.logs.minLevel].toLowerCase()} for <Mono className="text-foreground">{plural(data.logs.retentionDays, "day")}</Mono>.
          <span className="text-faint"> Only the owner can change these.</span>
        </p>
      )}
    </Block>
  )
}

const FILTERS: Record<InboundFilter, { key: keyof ProjectFilters; title: string; drops: string }> = {
  automated_browser: { key: "automatedBrowser", title: "Automated browsers", drops: "Browsers driven by a script or with nobody at them: test runners, scrapers and headless Chrome." },
  crawler: { key: "crawler", title: "Crawlers", drops: "Search, link preview and SEO bots, by their user agent." },
  injected_code: { key: "injectedCode", title: "Injected code", drops: "Errors and CSP reports from code the page didn't load: browser extensions and in-app browsers." },
}

/** What bertha drops as it arrives because it isn't the app's fault, and how much. */
function Filters({ data, onSaved }: { data: Data; onSaved: (filters: ProjectFilters) => void }) {
  const owner = isOwner(useShell())
  const p = data.project
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const save = async (f: FilterUsage, on: boolean) => {
    setBusy(true)
    setError(null)
    const filters = { ...data.filters, [FILTERS[f.filter].key]: on }
    try {
      const r = await backend.updateProject(p.id, { ...inputOf(draftOf(p)), brief: data.brief, filters })
      if (r.ok) {
        onSaved(filters)
        const what = FILTERS[f.filter].title.toLowerCase()
        toast({ tone: "quiet", body: on ? `Dropping events from ${what}.` : `Keeping events from ${what}.` })
      } else setError(r.message)
    } catch (err) {
      setError(err instanceof Error ? err.message : "bertha couldn't save this. Nothing was changed.")
    }
    setBusy(false)
  }

  return (
    <Block
      id="filters"
      title="Filters"
      intro="Browser events that aren't the app's fault. bertha drops them as they arrive: they make no issues and send no alerts. It keeps a count, and the last one of each."
    >
      <ul className="divide-y divide-hairline rounded-lg border border-hairline bg-card">
        {data.filtered.map((f) => {
          const { key, title, drops } = FILTERS[f.filter]
          const on = data.filters[key]
          return (
            <li key={f.filter} className="flex flex-col gap-3 px-4 py-3.5">
              <div className="flex items-start gap-3">
                {owner && <Switch checked={on} onChange={(v) => !busy && void save(f, v)} label={title} />}
                <div className="min-w-0 flex-1">
                  <p className="text-sm text-foreground">
                    {title}
                    {!owner && <span className="text-faint"> · {on ? "On" : "Off"}</span>}
                  </p>
                  <p className="mt-0.5 text-sm text-pretty text-muted-foreground">{drops}</p>
                </div>
                <p className="shrink-0 text-right text-xs text-faint">
                  <Mono className="text-sm text-foreground">{num(f.droppedToday)}</Mono> today
                  <br />
                  <Mono className="text-muted-foreground">{num(f.dropped30d)}</Mono> in 30 days
                </p>
              </div>
              {f.last && (
                <div className="min-w-0 rounded-md bg-raised px-3 py-2">
                  <p className="text-xs text-faint">
                    Last dropped <Mono>{stamp(f.last.at)}</Mono>
                  </p>
                  <Mono className="mt-1 block text-xs break-words text-foreground">{f.last.message}</Mono>
                  {f.last.userAgent && <Mono className="mt-1 block text-xs break-words text-faint">{f.last.userAgent}</Mono>}
                </div>
              )}
            </li>
          )
        })}
      </ul>
      {error && <InlineError>{error}</InlineError>}
      <p className="text-sm text-pretty text-faint">
        An error on your server is kept, whoever made the request.{!owner && " Only the owner can change these."}
      </p>
    </Block>
  )
}

function Monitors({ data, onChange }: { data: Data; onChange: () => void }) {
  const shell = useShell()
  const owner = isOwner(shell)
  const [editing, setEditing] = useState<Monitor | "new" | null>(null)
  const [pausing, setPausing] = useState<string | null>(null)
  const ms = data.monitors

  const pause = async (m: Monitor) => {
    setPausing(m.id)
    const paused = m.state !== "paused"
    const r = await backend.saveMonitor({
      id: m.id,
      projectId: m.projectId,
      name: m.name,
      url: m.url,
      intervalSeconds: m.intervalSeconds as MonitorInput["intervalSeconds"],
      paused,
    })
    setPausing(null)
    if (r.ok) {
      toast({
        tone: "quiet",
        body: paused ? (
          <>
            Paused <span className="text-foreground">{m.name}</span>. Checks and alerts are off.
          </>
        ) : (
          <>
            Resumed <span className="text-foreground">{m.name}</span>.
          </>
        ),
      })
      onChange()
      shell.reload()
    } else toast({ tone: "danger", body: r.message })
  }

  return (
    <Block id="uptime" title="Uptime" intro="URLs checked on a schedule. When one stops answering, the project shows as down.">
      {ms.length ? (
        <ul className="overflow-hidden rounded-lg border border-hairline bg-card">
          {ms.map((m) => (
            <li key={m.id} className="flex flex-col gap-2.5 border-b border-hairline p-4 last:border-b-0">
              <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
                <Link to={`/uptime/${m.id}`} className="flex min-w-0 items-center gap-2 text-sm text-foreground underline-fade">
                  <Square tone={monitorTone[m.state]} hollow={m.state === "paused"} />
                  <span className="truncate">{m.name}</span>
                </Link>
                <Mono className={cn("text-xs", m.state === "up" ? "text-faint" : toneText[monitorTone[m.state]])}>
                  {monitorLabel[m.state].toLowerCase()} · {m.uptime30d.toFixed(2)}% · every {m.intervalSeconds / 60}m
                </Mono>
              </div>
              <Mono className="truncate text-xs text-faint">{m.url}</Mono>
              <Ribbon states={m.recent.map((s) => (s ? monitorTone[s] : "void"))} cellClass="h-4 w-[5px]" label={`Last ${m.recent.length} checks`} />
              {owner && (
                <div className="flex gap-1">
                  <Button variant="ghost" size="sm" className="-ml-2 text-muted-foreground" onClick={() => setEditing(m)}>
                    <Pencil /> Edit
                  </Button>
                  <Button variant="ghost" size="sm" className="text-muted-foreground" disabled={pausing === m.id} onClick={() => void pause(m)}>
                    {m.state === "paused" ? <Play /> : <Pause />} {m.state === "paused" ? "Resume" : "Pause"}
                  </Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-dashed border-border px-4 py-3">
          <span className="text-sm text-faint">
            No monitors. bertha won't notice if {data.project.url ? <Mono>{data.project.url.replace(/^https?:\/\//, "")}</Mono> : "the site"} goes down.
          </span>
        </div>
      )}
      {owner && (
        <div>
          <Button variant="outline" size="sm" onClick={() => setEditing("new")}>
            <Plus /> {ms.length ? "Add another monitor" : "Add monitor"}
          </Button>
        </div>
      )}
      {owner && (
        <MonitorForm
          key={editing === null ? "closed" : editing === "new" ? "new" : editing.id}
          open={editing !== null}
          onOpenChange={(o) => !o && setEditing(null)}
          projects={[data.project]}
          initial={editing && editing !== "new" ? editing : undefined}
          onSaved={(m) => {
            toast({
              tone: "quiet",
              body:
                editing === "new" ? (
                  <>
                    Monitoring <span className="text-foreground">{m.name}</span> — first check passed.
                  </>
                ) : (
                  <>
                    Saved <span className="text-foreground">{m.name}</span>.
                  </>
                ),
            })
            onChange()
            shell.reload()
          }}
          onDeleted={() => {
            toast({ tone: "quiet", body: "Monitor deleted." })
            onChange()
            shell.reload()
          }}
        />
      )}
    </Block>
  )
}

function Members({ data }: { data: Data }) {
  const shell = useShell()
  return (
    <Block
      title="Who can see it"
      intro={
        isOwner(shell) ? (
          <>
            Collaborators see only the projects they're given.{" "}
            <Link to="/settings/team" className="text-muted-foreground underline decoration-border underline-offset-4 hover:text-foreground">
              Manage on Team
            </Link>
          </>
        ) : (
          "Collaborators see only the projects they're given."
        )
      }
    >
      <ul className="overflow-hidden rounded-lg border border-hairline">
        {data.members.map((m) => (
          <li key={m.id} className="flex items-center gap-3 border-b border-hairline px-4 py-2.5 last:border-b-0">
            <Avatar name={m.name} />
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm text-foreground">
                {m.name}
                {m.id === shell.viewer.id && <span className="text-faint"> (you)</span>}
              </div>
              {m.name !== m.email && <Mono className="block truncate text-xs text-faint">{m.email}</Mono>}
            </div>
            <Mono className="shrink-0 text-xs text-faint">
              {m.joinedAt === null ? "invited" : m.role === "owner" ? "owner · all projects" : plural(m.projectIds === "all" ? 0 : m.projectIds.length, "project")}
            </Mono>
          </li>
        ))}
      </ul>
    </Block>
  )
}

function Delete({ data }: { data: Data }) {
  const shell = useShell()
  const [open, setOpen] = useState(false)
  // Opening or closing starts afresh.
  const [typed, setTyped] = useResetState("", [open])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useResetState<{ kind: string; message: string } | null>(null, [open])
  const p = data.project
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    const r = await backend.deleteProject(p.id, typed)
    setBusy(false)
    if (r.ok) {
      setOpen(false)
      toast({
        tone: "quiet",
        body: (
          <>
            Deleted <span className="text-foreground">{p.name}</span> and its events.
          </>
        ),
      })
      shell.reload()
      navigate("/projects")
    } else setError({ kind: r.failure, message: r.message })
  }
  return (
    <Block danger title="Delete project">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-danger/25 px-4 py-3">
        <span className="text-sm text-muted-foreground">
          {p.unresolvedIssues ? `Permanently removes ${plural(p.unresolvedIssues, "unresolved issue")}, all events, releases, and monitors.` : "Permanently removes all issues, events, releases, and monitors."}
        </span>
        <Button variant="destructive" size="sm" onClick={() => setOpen(true)}>
          <Trash2 /> Delete project
        </Button>
      </div>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title={`Delete ${p.name}?`}
        description="Permanently removes all issues, events, releases, and monitors for everyone. Apps still sending to this project will receive errors."
      >
        <form onSubmit={submit} className="flex flex-col gap-4">
          <Field
            label={`Type the project name to confirm`}
            hint={
              <>
                Exactly: <Mono className="text-foreground">{p.name}</Mono>
              </>
            }
            error={
              error?.kind === "name_mismatch" ? (
                <>
                  That doesn't match. Type <Mono className="text-foreground">{p.name}</Mono> exactly; capitals count.
                </>
              ) : undefined
            }
          >
            {(id, d) => (
              <Input
                id={id}
                aria-describedby={d}
                aria-invalid={error?.kind === "name_mismatch"}
                autoFocus
                autoComplete="off"
                spellCheck={false}
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
              />
            )}
          </Field>
          {error?.kind === "permission_denied" && <InlineError>{error.message}</InlineError>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="destructive" disabled={busy || !typed.trim()}>
              {busy ? "Deleting…" : "Delete project"}
            </Button>
          </div>
        </form>
      </Dialog>
    </Block>
  )
}

export function ProjectSettings({ projectId }: { projectId: string }) {
  const shell = useShell()
  const page = useLoadable<Data>(() => backend.getProjectSettings(projectId), [projectId], { route: "/projects/:projectId/settings" })
  const { state } = page

  // Arriving at #source-maps from a stack trace: scroll once the block exists.
  useEffect(() => {
    if (state.status === "ready" && location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView()
  }, [state.status])

  const known = shell.projects.find((x) => x.id === projectId)
  const name = state.status === "ready" ? state.data.project.name : (known?.name ?? "Project")
  const crumbs = [{ label: "Projects", to: "/projects" }, { label: name, to: `/projects/${projectId}` }, { label: "Settings" }]
  if (state.status === "loading")
    return (
      <>
        <TopBar crumbs={crumbs} />
        {known ? (
          <ProjectHeader project={known} active="settings" />
        ) : (
          <div className="flex flex-col gap-4 px-4 pt-4 md:px-6 md:pt-6">
            <Skeleton className="h-7 w-64" />
            <Skeleton className="h-4 w-80" />
          </div>
        )}
        <div className="flex flex-col gap-4 p-4 md:p-6" aria-busy>
          <Skeleton className="h-40" />
          <Skeleton className="h-24" />
        </div>
      </>
    )
  if (state.status === "error")
    return (
      <>
        <TopBar crumbs={crumbs} />
        {known && <ProjectHeader project={known} active="settings" />}
        <ErrorState className="p-6 md:p-10" message={state.message} onRetry={page.reload} />
      </>
    )
  if (state.status === "empty")
    return (
      <>
        <TopBar crumbs={[{ label: "Project not found" }]} />
        <EmptyState
          className="p-6 md:p-10"
          cells="void"
          title="No such project"
          action={
            <Button variant="outline" size="sm" asChild>
              <Link to="/projects">All projects</Link>
            </Button>
          }
        >
          It was deleted, or you don't have access to it.
        </EmptyState>
      </>
    )

  const data = state.data
  const p = data.project
  const refresh = async () => {
    const fresh = await backend.getProjectSettings(projectId)
    if (fresh) page.set(() => fresh)
  }
  return (
    <>
      <TopBar crumbs={crumbs} />
      <ProjectHeader project={p} active="settings" monitors={data.monitors} />
      <Details
        data={data}
        onSaved={(project) => {
          page.set((d) => ({ ...d, project }))
          // A new repository can change whether its fixes are watched.
          void refresh()
        }}
      />
      <Brief data={data} onSaved={(brief) => page.set((d) => ({ ...d, brief }))} />
      <FixWatching data={data} onSaved={() => void refresh()} />
      <Connection data={data} onRotated={(setup) => page.set((d) => ({ ...d, setup }))} />
      <SourceMaps setup={data.setup} projectKey={p.key} />
      <Logs data={data} onSaved={(logs) => page.set((d) => ({ ...d, logs }))} />
      <Filters data={data} onSaved={(filters) => page.set((d) => ({ ...d, filters }))} />
      <Monitors data={data} onChange={page.reload} />
      <Members data={data} />
      {isOwner(shell) && <Delete data={data} />}
    </>
  )
}
