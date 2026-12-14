import type { Backend, IssueChange } from "../contract/actions"
import type {
  AccessToken,
  AgentReport,
  Activity,
  Environment,
  FilterUsage,
  FixWatch,
  Event,
  Issue,
  IssueFilter,
  IssueSummary,
  LogFilter,
  ProjectFilters,
  LogLine,
  LogList,
  LogVolume,
  LogPattern,
  Member,
  Monitor,
  Project,
  ProjectHealth,
  ProjectSetup,
  RelatedEvent,
  Result,
  TimeRange,
  TimeSeries,
  Triage,
  UptimeCheck,
} from "../contract/domain"
import { alertRules, deliveries, destinations } from "../../fixtures/alerts"
import { events } from "../../fixtures/events"
import { issues as issueFixtures } from "../../fixtures/issues"
import { monitorHistory, monitorRelatedIssues, monitors } from "../../fixtures/monitors"
import { overviews } from "../../fixtures/overview"
import { accessTokens, agentReports, members as memberFixtures } from "../../fixtures/people"
import { briefs as briefFixtures, projectSetups, projects } from "../../fixtures/projects"
import { releases } from "../../fixtures/releases"
import { DEFAULT_FILTER } from "@/components/issues/filters"
import { invites, shells } from "../../fixtures/shell"
import { liveReplay } from "../../fixtures/live"
import { DEFAULT_LOG_SETTINGS, liveLogs, logDrops, logLines, logSettings } from "../../fixtures/logs"
import { DEFAULT_FILTERS, INBOUND_FILTERS, filterSettings, filteredDays } from "../../fixtures/filters"
import { BUCKET_SECONDS, LOG_LEVELS, RANGE_MS as LOG_RANGE_MS, atLeast, matchesLine, parseLogQuery, patternIdOf, templateOf, worse } from "@/lib/logs"
import { traces } from "../../fixtures/traces"
import type { ActiveScenario } from "./scenario"
import { KEY_PATTERN, keyFromName, uniqueKey } from "@/lib/keys"
import { LABEL_LIMIT, normalizeLabel } from "@/lib/labels"
import { splitQuery } from "@/lib/search"
import { parseRepo } from "@/lib/links"

const H = 3600e3
const D = 24 * H
const RANGE_MS: Record<TimeRange, number> = { "24h": D, "7d": 7 * D, "30d": 30 * D }
const HEALTH_RANK: Record<ProjectHealth, number> = { down: 0, regressed: 1, new_issues: 2, healthy: 3, awaiting_first_event: 4 }
const sum = (xs: (number | null)[]) => xs.reduce<number>((a, b) => a + (b ?? 0), 0)

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const never = <T>() => new Promise<T>(() => {})

const MCP_URL = "https://bertha.bishop.barden.dev/mcp"

/** The fixtures' "now". Every relative time in the prototype is measured from here. */
export const NOW = new Date("2026-10-13T09:12:00Z")

/** Messages a real backend would send with each failure kind. */
const MESSAGES: Record<string, string> = {
  not_found: "This issue no longer exists.",
  permission_denied: "You don't have access to do that any more.",
  conflict: "Someone changed one of these issues a moment ago. Showing the current state.",
  name_taken: "A project with that name already exists.",
  invalid_name: "Use at least one letter or number.",
  key_taken: "Another project already uses that key.",
  invalid_key: "Use 2–6 capital letters or digits, starting with a letter.",
  different_projects: "Only issues in the same project can be merged.",
  name_mismatch: "That doesn't match the project name.",
  invalid_url: "Enter a full URL, starting with https://.",
  unreachable: "The first check failed: DNS lookup for that host returned nothing.",
  no_destination: "Pick at least one destination.",
  no_trigger: "Pick at least one trigger.",
  invalid_email: "That isn't a complete email address.",
  invalid_webhook: "Webhook URLs must start with https://.",
  delivery_failed: "The webhook returned 410 Gone. It may have been deleted on the other side.",
  already_member: "They already have access.",
  cannot_remove_owner: "The owner can't be removed.",
  invite_expired: "This invitation expired. Invitations last 7 days.",
  invite_used: "This invitation was already accepted.",
  unknown_email: "There's no account for that email.",
  in_progress: "Someone is already triaging this issue.",
  concluded: "That triage has ended. Start a new one to add to it.",
  no_fix: "That issue has no fixed triage to ship. Resolve it instead.",
}

/** Where one operation's failure reads differently from the shared message. */
const OP_MESSAGES: Record<string, string> = {
  "createAccessToken.invalid_name": "Enter a name up to 60 characters.",
  "revokeAccessToken.not_found": "That token was already revoked.",
  "setAgentReportDone.not_found": "That report no longer exists.",
  "setAgentReportDone.permission_denied": "Only the owner can mark reports done. Nothing was changed.",
  "updateTriage.permission_denied": "Only whoever started a triage can write it down. Nothing was changed.",
}

const clone = <T>(v: T): T => structuredClone(v)

/** Small seeded generator so synthesised series are stable between renders. */
function seeded(seed: string) {
  let h = 2166136261
  for (const c of seed) h = Math.imul(h ^ c.charCodeAt(0), 16777619)
  return () => {
    h = Math.imul(h ^ (h >>> 15), 2246822507)
    h = Math.imul(h ^ (h >>> 13), 3266489909)
    return ((h ^= h >>> 16) >>> 0) / 4294967296
  }
}

export function createFixtureBackend(scenario: ActiveScenario): Backend {
  const viewerKind = scenario.params.viewer === "collaborator" ? "collaborator" : "owner"
  const shell = clone(shells[viewerKind])
  const viewer = shell.viewer
  const canSee = (projectId: string) => viewer.projectIds === "all" || viewer.projectIds.includes(projectId)

  // In-memory state so triage feels real within a session.
  const issues: Issue[] = clone(issueFixtures)
  const members: Member[] = clone(memberFixtures)
  const rules = clone(alertRules)
  const dests = clone(destinations)
  const setups: ProjectSetup[] = clone(projectSetups)
  const monitorList: Monitor[] = clone(monitors)
  const projectList: Project[] = clone(projects)
  const briefs: Record<string, string> = clone(briefFixtures)
  const history = clone(monitorHistory)
  const sent = clone(deliveries)
  const tokens: AccessToken[] = clone(accessTokens)
  // The owner reads every agent's reports; a collaborator only their own.
  const reports: AgentReport[] =
    scenario.params.reports === "none" ? [] : clone(agentReports).filter((r) => viewerKind === "owner" || r.by.id === viewer.id)
  // Marked done before outcomes existed, or without saying how.
  if (scenario.params.reports === "done") for (const r of reports) r.done = true
  const now = NOW.getTime()
  // The calm scenario: every monitor that's running is up, and its recent checks agree.
  if (scenario.params.allHealthy === "true") {
    for (const m of monitorList) if (m.state !== "paused") Object.assign(m, { state: "up", recent: m.recent.map((r) => (r === null ? null : "up")) })
  }
  const pollCount = new Map<string, number>()
  // What arrives when an app is deployed with the key and hasn't hit an error yet.
  const connectByHeartbeat = (projectId: string, ms: number) => {
    const setup = setups.find((s) => s.projectId === projectId)
    const p = projectList.find((x) => x.id === projectId)
    if (!setup || setup.connection) return
    const at = new Date(ms).toISOString()
    setup.connection = { at, via: "heartbeat", running: { release: "1.0.0", environment: p?.environments[0] ?? "production", lastSeenAt: at } }
    if (p?.health === "awaiting_first_event") p.health = "healthy"
  }
  // `?connected=heartbeat`: the project being set up has sent a heartbeat a few minutes ago.
  if (scenario.params.connected === "heartbeat" && scenario.params.projectId) connectByHeartbeat(scenario.params.projectId, now - 2 * 60_000)
  // `?github=none` is a bertha with no BERTHA_GITHUB_TOKEN.
  const hasToken = scenario.params.github !== "none"
  const watchFixes: Record<string, boolean> = Object.fromEntries(projectList.map((p) => [p.id, scenario.params.watchFixes !== "off"]))
  const BY_HAND = "Mark it shipped once it's deployed."
  const fixWatching = (projectId: string): "on" | "off" | "no_token" | "not_github" | "no_repo" => {
    const url = projectOf(projectId).repoUrl
    if (!url) return "no_repo"
    if (parseRepo(url)?.forge !== "github") return "not_github"
    if (!watchFixes[projectId]) return "off"
    return hasToken ? "on" : "no_token"
  }
  const NOT_WATCHED = {
    off: "Fix watching is off for this project.",
    no_token: "Set BERTHA_GITHUB_TOKEN to have bertha watch fixes.",
    not_github: "bertha only watches fixes on GitHub repos.",
    no_repo: "The project has no repo set, so bertha can't watch fixes.",
  } as const
  /** A fix as shown: a waiting one bertha can't follow reads as unwatched, with why. */
  const shownWatch = (w: FixWatch, projectId: string): FixWatch => {
    if (w.state !== "waiting_merge" && w.state !== "waiting_release") return w
    const watching = fixWatching(projectId)
    if (watching !== "on") return { ...w, state: "unwatched", problem: `${NOT_WATCHED[watching]} ${BY_HAND}` }
    return w.problem ? { ...w, state: "unwatched" } : w
  }
  const shownIssue = (i: Issue): Issue => ({ ...i, triages: i.triages.map((t) => (t.watch ? { ...t, watch: shownWatch(t.watch, i.projectId) } : t)) })
  const latestFix = (i: Issue) => {
    const t = i.triages[0]
    return t?.outcome === "fixed" && t.watch ? t : null
  }
  const fixOf = (i: Issue): IssueSummary["fix"] => {
    const t = latestFix(i)
    if (!t?.watch || i.status === "resolved") return null
    return { pr: t.watch.pr, state: shownWatch(t.watch, i.projectId).state }
  }
  const productionRelease = (projectId: string) =>
    releases.filter((r) => r.projectId === projectId && r.environment === "production").sort((a, b) => b.deployedAt.localeCompare(a.deployedAt))[0]?.version ?? null
  /** What a fixed triage's fix names, as the server reads it. */
  const firstWatch = (fix: string | null, projectId: string, pr?: number, commit?: string): FixWatch => {
    const repo = parseRepo(projectOf(projectId).repoUrl)
    let n = pr ?? null
    let sha = commit?.trim().toLowerCase() || null
    if (n === null && sha === null && fix) {
      const url = [...fix.matchAll(/https?:\/\/(?:www\.)?github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/g)].find((m) => repo && m[1]!.toLowerCase() === repo.path.toLowerCase())
      const ref = fix.match(/(?:^|[^\w/.#-])#(\d+)\b/)
      n = url ? Number(url[2]) : ref ? Number(ref[1]) : null
      if (n === null) sha = fix.match(/\b(?=[0-9a-f]*[a-f])(?=[0-9a-f]*\d)[0-9a-f]{7,40}\b/)?.[0] ?? null
    }
    if (n !== null) return { pr: n, commit: null, state: "waiting_merge", release: null, problem: null }
    if (sha !== null) return { pr: null, commit: sha, state: "waiting_release", release: null, problem: null }
    return { pr: null, commit: null, state: "unwatched", release: null, problem: `The fix names no PR or commit, so bertha can't watch it. ${BY_HAND}` }
  }

  /** `&shell=ready` keeps the frame loaded, so a page's own loading state shows. */
  const read = async <T>(value: () => T, empty: T, shellRead = false): Promise<T> => {
    if (shellRead && scenario.params.shell === "ready") return value()
    if (scenario.reads === "loading") return never()
    await wait(260)
    if (scenario.reads === "error") throw new Error("bertha couldn't reach the server. Check your connection and try again.")
    return scenario.reads === "empty" ? empty : value()
  }

  /** If the scenario forces one of this operation's failures, return it. */
  const forced = <F extends string>(op: keyof Backend, kinds: readonly F[]): F | null => {
    const f = scenario.failure
    if (!f) return null
    if (f.op !== null && f.op !== op) return null
    return (kinds as readonly string[]).includes(f.kind) ? (f.kind as F) : null
  }
  const fail = <F extends string>(failure: F) => ({ ok: false, failure, message: MESSAGES[failure] ?? failure }) as const
  const mutate = async <T, F extends string>(op: keyof Backend, kinds: readonly F[], run: () => Result<T, F>): Promise<Result<T, F>> => {
    await wait(420)
    const f = forced(op, kinds)
    return f ? { ...fail(f), message: OP_MESSAGES[`${op}.${f}`] ?? MESSAGES[f] ?? f } : run()
  }

  const summary = (i: Issue): IssueSummary => {
    const { firstRelease: _a, regressedIn: _b, tags: _c, activity: _d, triages: _e, ...s } = i
    return { ...s, fix: fixOf(i) }
  }
  /** The stored trend is 30 days; each range gets exactly its own span. */
  const trendFor = (i: IssueSummary, range: TimeRange): TimeSeries => {
    const counts = i.trend.counts
    if (range === "30d") return i.trend
    if (range === "7d") return { bucket: "day", start: new Date(new Date(i.trend.start).getTime() + (counts.length - 7) * D).toISOString(), counts: counts.slice(-7) }
    // The last day spread over 24 hours, quiet at night, nothing outside first/last seen.
    const rnd = seeded(i.id)
    const start = Math.floor((now - 23 * H) / H) * H
    const first = new Date(i.firstSeen).getTime()
    const last = new Date(i.lastSeen).getTime()
    const w = Array.from({ length: 24 }, (_, h) => {
      const at = start + h * H
      if (at + H <= first || at > last) return 0
      return (new Date(at).getUTCHours() < 6 ? 0.3 : 1) * (0.4 + rnd())
    })
    const total = counts.at(-1) ?? 0
    const ws = sum(w) || 1
    return { bucket: "hour", start: new Date(start).toISOString(), counts: w.map((x) => Math.round((total * x) / ws)) }
  }
  /** A trend never reads 0 in the bucket where the issue was last seen. */
  const withLastSeen = (t: TimeSeries, lastSeen: string): TimeSeries => {
    const step = t.bucket === "hour" ? H : D
    const at = Math.floor((new Date(lastSeen).getTime() - new Date(t.start).getTime()) / step)
    if (at < 0 || at >= t.counts.length || (t.counts[at] ?? 0) > 0) return t
    return { ...t, counts: t.counts.map((c, i) => (i === at ? 1 : c)) }
  }
  const inRange = (iso: string, range: TimeRange) => new Date(iso).getTime() >= now - RANGE_MS[range]
  const summaryIn = (i: Issue | IssueSummary, range: TimeRange): IssueSummary => {
    const s = "tags" in i ? summary(i) : i
    const trend = withLastSeen(trendFor(s, range), s.lastSeen)
    return { ...s, trend, eventsInRange: sum(trend.counts), isNew: inRange(s.firstSeen, range) }
  }
  const projectOf = (id: string) => projectList.find((p) => p.id === id)!
  const visibleIssues = () => issues.filter((i) => canSee(i.projectId))
  const visibleProjects = () => projectList.filter((p) => canSee(p.id))
  const byHealth = (a: Project, b: Project) => HEALTH_RANK[a.health] - HEALTH_RANK[b.health] || a.name.localeCompare(b.name)
  /** Releases with `quietSinceDeploy` counted from the issues, so the count and its list agree. */
  const resolvedBefore = (projectId: string, at: string) =>
    issues.filter((i) => i.projectId === projectId && i.status === "resolved" && i.lastSeen < at && i.activity.some((a) => a.kind === "resolved" && a.at <= at))
  const withHeld = <R extends (typeof releases)[number]>(r: R): R => ({ ...r, quietSinceDeploy: resolvedBefore(r.projectId, r.deployedAt).length })

  // ── Logs ───────────────────────────────────────────────────────────────
  // `&logs=` steers them: `none` (no project has sent any), `dropped` (kiln went past its
  // rate cap), `loading` or `error`. `&eventLogs=` does the same for an issue's Logs section.
  const logMode = scenario.params.logs
  const logStore: LogLine[] = logMode === "none" || scenario.reads === "empty" ? [] : clone(logLines)
  const keepLogs = clone(logSettings)
  const keepOf = (projectId: string) => keepLogs[projectId] ?? DEFAULT_LOG_SETTINGS

  // ── Inbound filters ──── `&filters=quiet`: nothing has been dropped; `off`: all three are off.
  const filterMode = scenario.params.filters
  const filtersOn: Record<string, ProjectFilters> = clone(filterSettings)
  const filtersOf = (projectId: string): ProjectFilters =>
    filterMode === "off" ? { automatedBrowser: false, crawler: false, injectedCode: false } : (filtersOn[projectId] ?? DEFAULT_FILTERS)
  const filteredFor = (projectId: string): FilterUsage[] => {
    const days = filterMode === "quiet" || scenario.reads === "empty" ? [] : filteredDays.filter((d) => d.projectId === projectId)
    const day = (at: number | string) => Math.floor((typeof at === "number" ? at : Date.parse(at)) / 86_400_000)
    return INBOUND_FILTERS.map((filter) => {
      const mine = days.filter((d) => d.filter === filter && day(d.last.at) > day(now) - 30)
      return {
        filter,
        droppedToday: sum(mine.filter((d) => day(d.last.at) === day(now)).map((d) => d.dropped)),
        dropped30d: sum(mine.map((d) => d.dropped)),
        last: clone(mine.at(-1)?.last ?? null),
      }
    })
  }
  const ms = (l: LogLine) => Date.parse(l.at)
  /** Lines are ordered by time, then id; a cursor is the line it's after or before. */
  const cursorOf = (l: LogLine | null, at = now) => (l ? `${l.at}|${l.id}` : `${new Date(at).toISOString()}|`)
  const beforeCursor = (l: LogLine, c: string) => {
    const [at, id = ""] = c.split("|")
    return l.at < at! || (l.at === at && id !== "" && l.id < id)
  }
  const afterCursor = (l: LogLine, c: string) => {
    const [at, id = ""] = c.split("|")
    return l.at > at! || (l.at === at && l.id > id)
  }
  const templates = new Map<string, string>()
  const templateFor = (l: LogLine) => {
    let t = templates.get(l.id)
    if (t === undefined) templates.set(l.id, (t = templateOf(l.message)))
    return t
  }
  /** The latest moment bertha has lines for: the tail moves it on. */
  const logNow = () => Math.max(now, logStore.length ? ms(logStore.at(-1)!) : 0)
  const inProjects = (f: LogFilter) => (l: LogLine) => canSee(l.projectId) && (!f.projectIds.length || f.projectIds.includes(l.projectId))
  const logEnd = (f: LogFilter) => (f.until ? Math.min(Date.parse(f.until), logNow()) : logNow())
  const matching = (f: LogFilter, end: number, from = end - LOG_RANGE_MS[f.range]) => {
    const search = parseLogQuery(f.query)
    const scoped = inProjects(f)
    return logStore.filter(
      (l) =>
        scoped(l) &&
        ms(l) > from &&
        ms(l) <= end &&
        atLeast(l.level, f.minLevel) &&
        (f.environment === "all" || l.environment === f.environment) &&
        matchesLine(l, search) &&
        (!f.patternId || patternIdOf(l.projectId, templateFor(l)) === f.patternId),
    )
  }
  const volumeOf = (f: LogFilter, lines: LogLine[], end: number): LogVolume => {
    const step = BUCKET_SECONDS[f.range] * 1000
    const n = LOG_RANGE_MS[f.range] / step
    const start = Math.floor(end / step) * step - (n - 1) * step
    const first = logStore.find(inProjects(f))
    const oldest = first ? ms(first) : Infinity
    const latest = logNow()
    const blank = () => Array.from({ length: n }, (_, i) => (start + (i + 1) * step <= oldest || start + i * step > latest ? null : 0))
    const byLevel = Object.fromEntries(LOG_LEVELS.map((lv) => [lv, blank()])) as LogVolume["byLevel"]
    for (const l of lines) {
      const i = Math.floor((ms(l) - start) / step)
      const row = byLevel[l.level]
      if (i >= 0 && i < n) row[i] = (row[i] ?? 0) + 1
    }
    return { start: new Date(start).toISOString(), bucketSeconds: step / 1000, byLevel }
  }
  const droppedFor = (f: LogFilter) => (logMode === "dropped" ? logDrops.filter((d) => inProjects(f)({ projectId: d.projectId } as LogLine)) : [])
  const logRead = async <T>(value: () => T): Promise<T> => {
    if (logMode === "loading" || scenario.reads === "loading") return never()
    await wait(260)
    if (logMode === "error" || scenario.reads === "error") throw new Error("bertha couldn't load the logs. Check your connection and try again.")
    return value()
  }
  const PAGE = 200

  const issueEvents = (issueId: string) => events.filter((e) => e.issueId === issueId).sort((a, b) => b.receivedAt.localeCompare(a.receivedAt))

  /** Events beyond the few in the fixtures are copies of the latest, shifted in time. */
  const eventAt = (issue: Issue, index: number): Event => {
    const known = issueEvents(issue.id)
    if (known[index]) return clone(known[index])
    const base: Event = known[0]
      ? clone(known[0])
      : {
          id: "",
          issueId: issue.id,
          receivedAt: issue.lastSeen,
          release: issue.firstRelease,
          environment: issue.environments[0] ?? "production",
          level: issue.level,
          exception: issue.culprit
            ? {
                type: issue.type,
                message: issue.message,
                frames: [{ file: issue.culprit, function: null, line: null, column: null, inApp: true, mapped: true, context: null }],
                data: {},
                componentStack: null,
              }
            : null,
          mechanism: null,
          trace: null,
          breadcrumbs: [],
          request: null,
          user: null,
          context: {
            browser: null,
            os: null,
            runtime: null,
            userAgent: null,
            viewport: null,
            online: null,
            visible: null,
            navigation: null,
            automated: null,
            pageAgeMs: null,
            referrer: null,
            language: null,
            timezone: null,
            connection: null,
            host: null,
            versions: {},
          },
          tags: {},
        }
    const span = new Date(issue.lastSeen).getTime() - new Date(issue.firstSeen).getTime()
    const total = Math.max(issue.eventCount, 1)
    const t = new Date(issue.lastSeen).getTime() - (span * index) / Math.max(total - 1, 1)
    return { ...base, id: `${issue.id}~${index}`, receivedAt: new Date(t).toISOString() }
  }
  const indexOf = (issue: Issue, eventId: string) => {
    const known = issueEvents(issue.id).findIndex((e) => e.id === eventId)
    if (known >= 0) return known
    const m = eventId.match(/~(\d+)$/)
    return m ? Number(m[1]) : 0
  }
  const cursorAt = (issue: Issue, index: number) => {
    const total = Math.max(issue.eventCount, 1)
    const id = (i: number) => issueEvents(issue.id)[i]?.id ?? `${issue.id}~${i}`
    return {
      index,
      total,
      newerId: index > 0 ? id(index - 1) : null,
      olderId: index < total - 1 ? id(index + 1) : null,
    }
  }

  /** Other issues' newest events in the same trace, in projects the viewer can see. */
  const relatedTo = (event: Event): RelatedEvent[] => {
    const trace = event.trace?.traceId
    if (!trace) return []
    const seen = new Set<string>()
    return events
      .filter((e) => e.trace?.traceId === trace && e.issueId !== event.issueId)
      .sort((a, b) => b.receivedAt.localeCompare(a.receivedAt))
      .flatMap((e) => {
        const issue = issues.find((i) => i.id === e.issueId)
        if (!issue || !canSee(issue.projectId) || seen.has(issue.id)) return []
        seen.add(issue.id)
        return [{ issue: summary(issue), eventId: e.id, receivedAt: e.receivedAt }]
      })
  }

  const assignableFor = (projectId: string) =>
    members.filter((m) => m.joinedAt && (m.projectIds === "all" || m.projectIds.includes(projectId))).map(({ id, name, email }) => ({ id, name, email }))

  const applyChange = (issue: Issue, change: IssueChange) => {
    const at = NOW.toISOString()
    const by = { id: viewer.id, name: viewer.name, email: viewer.email }
    let entry: Activity
    if (change.kind === "label") {
      const added = change.add.filter((l) => !issue.labels.includes(l))
      const removed = change.remove.filter((l) => issue.labels.includes(l) && !change.add.includes(l))
      if (!added.length && !removed.length) return
      issue.labels = [...issue.labels.filter((l) => !removed.includes(l)), ...added].sort()
      issue.activity.unshift({ kind: "labelled", at, by, added, removed })
      return
    }
    const fix = latestFix(issue)
    switch (change.kind) {
      case "fix_shipped": {
        if (!fix?.watch) return
        if (issue.status === "resolved" && fix.watch.state === "shipped") return
        const release = productionRelease(issue.projectId)
        fix.watch = { ...fix.watch, state: "shipped", release, problem: null }
        if (issue.status !== "resolved") Object.assign(issue, { status: "resolved", snooze: null, isRegression: false })
        entry = { kind: "fix_shipped", at, by, triageId: fix.id, pr: fix.watch.pr, commit: fix.watch.commit, release }
        break
      }
      case "resolve":
        issue.status = "resolved"
        issue.snooze = null
        issue.isRegression = false
        // Resolving by hand stops bertha following the fix.
        if (fix?.watch && fix.watch.state !== "shipped") fix.watch = { ...fix.watch, state: "shipped", release: productionRelease(issue.projectId), problem: null }
        entry = { kind: "resolved", at, by }
        break
      case "ignore":
        issue.status = "ignored"
        issue.snooze = null
        entry = { kind: "ignored", at, by }
        break
      case "reopen":
        issue.status = "unresolved"
        issue.snooze = null
        entry = { kind: "reopened", at, by }
        break
      case "snooze":
        issue.status = "snoozed"
        issue.snooze = change.snooze
        entry = { kind: "snoozed", at, by, snooze: change.snooze }
        break
      case "assign": {
        const to = change.personId ? (assignableFor(issue.projectId).find((p) => p.id === change.personId) ?? null) : null
        issue.assignee = to
        entry = { kind: "assigned", at, by, to }
        break
      }
    }
    issue.activity.unshift(entry)
  }

  const matches = (issue: Issue, i: IssueSummary, f: IssueFilter) => {
    if (f.ids && !f.ids.includes(i.id)) return false
    if (!inRange(i.lastSeen, f.range)) return false
    if (f.newInRange && !inRange(i.firstSeen, f.range)) return false
    if (f.projectIds.length && !f.projectIds.includes(i.projectId)) return false
    if (f.status !== "all" && i.status !== f.status) return false
    if (f.levels.length && !f.levels.includes(i.level)) return false
    if (f.environment !== "all" && !i.environments.includes(f.environment)) return false
    if (f.assignee === "me" && i.assignee?.id !== viewer.id) return false
    if (f.assignee === "unassigned" && i.assignee) return false
    const { text, labels: queryLabels, tags } = splitQuery(f.query)
    if (tags.some(([k, v]) => !issue.tags.some((t) => t.key.toLowerCase() === k && t.values.some((x) => x.value.toLowerCase() === v)))) return false
    if ([...f.labels, ...queryLabels].some((l) => !i.labels.includes(normalizeLabel(l) ?? l.toLowerCase()))) return false
    if (f.triage === "active" && !i.triage) return false
    if (f.triage === "never" && issue.triages.length) return false
    if (f.triage === "fix_waiting" && (issue.status === "resolved" || !latestFix(issue) || latestFix(issue)?.watch?.state === "shipped")) return false
    const q = text.trim().toLowerCase()
    const tagValues = issue.tags.filter((t) => t.key === "user" || t.key === "url" || t.key === "release").flatMap((t) => t.values.map((v) => v.value))
    if (q && ![i.type, i.message, i.culprit ?? "", i.shortId, ...tagValues].some((s) => s.toLowerCase().includes(q))) return false
    return true
  }
  const sorters: Record<IssueFilter["sort"], (a: IssueSummary, b: IssueSummary) => number> = {
    last_seen: (a, b) => b.lastSeen.localeCompare(a.lastSeen),
    first_seen: (a, b) => b.firstSeen.localeCompare(a.firstSeen),
    events: (a, b) => b.eventsInRange - a.eventsInRange,
    users: (a, b) => b.userCount - a.userCount,
  }

  /** Hourly events from 24h before to 24h after a deploy (not in the fixtures); hours to come are null. */
  const aroundDeploy = (releaseId: string, eventCount: number, broke: boolean): TimeSeries => {
    const rnd = seeded(releaseId)
    const base = Math.max(1, Math.round(eventCount / 160))
    const counts = Array.from({ length: 48 }, (_, h) => {
      const after = h >= 24
      const lift = after && broke ? 2.6 + rnd() * 0.8 : 1
      const quiet = h % 24 < 6 ? 0.35 : 1
      return Math.round(base * lift * quiet * (0.55 + rnd() * 0.9))
    })
    const start = new Date(new Date(releases.find((r) => r.id === releaseId)!.deployedAt).getTime() - 24 * H)
    start.setUTCMinutes(0, 0, 0)
    const shown = counts.map((c, h) => (start.getTime() + (h + 1) * H > now ? null : c))
    return { bucket: "hour", start: start.toISOString(), counts: shown }
  }

  /** Daily uptime over 90 days: 100 except on incident days, null before it existed or while paused. */
  const uptimeByDay = (m: Monitor): TimeSeries => {
    const rnd = seeded(m.id)
    const start = Math.floor(now / D) * D - 89 * D
    const incidents = history[m.id]?.incidents ?? []
    const counts = Array.from({ length: 90 }, (_, d) => {
      const from = start + d * D
      if (m.state === "paused" && from >= new Date(m.since).getTime()) return null
      let downMs = 0
      for (const inc of incidents) {
        const a = Math.max(from, new Date(inc.startedAt).getTime())
        const b = Math.min(from + D, inc.resolvedAt ? new Date(inc.resolvedAt).getTime() : now)
        if (b > a) downMs += b - a
      }
      // A blip now and then that never became an incident.
      if (!downMs && rnd() < 0.06) downMs = (1 + Math.floor(rnd() * 3)) * m.intervalSeconds * 1000
      return Math.round(10000 * (1 - downMs / D)) / 100
    })
    return { bucket: "day", start: new Date(start).toISOString(), counts }
  }

  const ENVIRONMENTS: Environment[] = ["production", "staging", "development"]

  return {
    // ── Reads ────────────────────────────────────────────────────────────
    getShell: () =>
      read(
        () => {
          const vis = visibleIssues()
          const order = shell.projects.map((p) => p.id)
          return {
            ...shell,
            projects: visibleProjects().sort((a, b) => {
              const ia = order.indexOf(a.id),
                ib = order.indexOf(b.id)
              return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib)
            }),
            // Each view counts exactly what opening it lists.
            savedViews: shell.savedViews.map((v) => {
              const f = { ...DEFAULT_FILTER, ...v.filter }
              return { ...v, count: vis.filter((i) => matches(i, summaryIn(i, f.range), f)).length }
            }),
            counts: {
              unresolved: vis.filter((i) => i.status === "unresolved").length,
              assignedToMe: vis.filter((i) => i.status === "unresolved" && i.assignee?.id === viewer.id).length,
              monitorsDown: monitorList.filter((m) => canSee(m.projectId) && m.state === "down").length,
            },
          }
        },
        shell,
        true,
      ),

    getOverview: (range, projectId) =>
      read(() => {
        if (projectId && !canSee(projectId)) return null
        const inScope = (id: string) => canSee(id) && (!projectId || id === projectId)
        const o = clone(overviews[range])
        const scoped = !!projectId || viewer.projectIds !== "all"
        const order = o.projects.map((p) => p.id)
        o.project = projectId ? clone(projectOf(projectId)) : null
        o.brief = projectId ? (briefs[projectId] ?? null) : null
        o.projects = projectList.filter((p) => inScope(p.id)).sort((a, b) => (order.indexOf(a.id) + 1 || 999) - (order.indexOf(b.id) + 1 || 999))
        if (!o.projects.length) return null
        // A project seen in the range had at least that one event in it.
        o.projectEvents = Object.fromEntries(o.projects.map((p) => [p.id, Math.max(o.projectEvents[p.id] ?? 0, p.lastEventAt && inRange(p.lastEventAt, range) ? 1 : 0)]))
        const fromFixture = o.attention.filter((i) => inScope(i.projectId)).map((a) => a.id)
        const extra = projectId
          ? issues
              .filter(
                (i) =>
                  i.projectId === projectId &&
                  !fromFixture.includes(i.id) &&
                  i.status === "unresolved" &&
                  inRange(i.lastSeen, range) &&
                  (i.isRegression || inRange(i.firstSeen, range)),
              )
              .sort((a, b) => b.lastSeen.localeCompare(a.lastSeen))
              .map((i) => i.id)
          : []
        o.attention = [...fromFixture, ...extra]
          .slice(0, 8)
          .map((id) => issues.find((i) => i.id === id))
          .filter((i): i is Issue => !!i && i.status === "unresolved")
          .map((i) => summaryIn(i, range))
        o.monitorsAttention = monitorList
          .filter((m) => inScope(m.projectId) && (m.state === "down" || m.state === "degraded"))
          .sort((a, b) => (a.state === "down" ? 0 : 1) - (b.state === "down" ? 0 : 1))
        o.releases = o.releases.filter((r) => inScope(r.projectId))
        // Counted from the issues, so the cards agree with the lists they open.
        const seen = issues.filter((i) => inScope(i.projectId))
        o.kpis.newIssues.value = seen.filter((i) => inRange(i.firstSeen, range)).length
        o.kpis.regressions.value = seen.filter((i) => i.isRegression && i.status === "unresolved" && inRange(i.lastSeen, range)).length
        if (scoped) {
          // The KPIs and the chart cover only what this viewer (or this project) includes.
          const all = sum(Object.values(overviews[range].projectEvents))
          const mine = sum(Object.values(o.projectEvents))
          const share = all ? mine / all : 0
          const mons = monitorList.filter((m) => inScope(m.projectId) && m.state !== "paused")
          o.kpis.events = { value: mine, previous: Math.round(o.kpis.events.previous * share), trend: o.kpis.events.trend.map((x) => Math.round(x * share)) }
          o.kpis.newIssues.previous = Math.round(o.kpis.newIssues.previous * share)
          o.kpis.regressions.previous = Math.round(o.kpis.regressions.previous * share)
          if (mons.length) o.kpis.uptime = { ...o.kpis.uptime, value: Math.round((100 * sum(mons.map((m) => m.uptime30d))) / mons.length) / 100 }
          // Rounded cumulatively, so the chart adds up to the Events KPI exactly.
          const { fatal, error, warning } = o.events.byLevel
          const cells = [...fatal, ...error, ...warning]
          const chartTotal = sum(cells.map((x) => x ?? 0))
          let exact = 0
          let given = 0
          const fitted = cells.map((x) => {
            if (x === null) return null
            exact += chartTotal ? (x * mine) / chartTotal : 0
            const n = Math.round(exact) - given
            given += n
            return n
          })
          const n = fatal.length
          o.events = { ...o.events, byLevel: { fatal: fitted.slice(0, n), error: fitted.slice(n, 2 * n), warning: fitted.slice(2 * n) } }
        }
        if (scenario.params.allHealthy === "true") {
          o.projects = o.projects.map((p) => (p.health === "awaiting_first_event" ? p : { ...p, health: "healthy" }))
          o.attention = []
          o.monitorsAttention = []
          o.kpis.newIssues = { ...o.kpis.newIssues, value: 0 }
          o.kpis.regressions = { ...o.kpis.regressions, value: 0 }
          o.kpis.uptime = { ...o.kpis.uptime, value: 100 }
        }
        return o
      }, null),

    listProjects: (range) =>
      read(
        () => {
          const list = visibleProjects().sort(byHealth)
          return {
            projects: list,
            projectEvents: Object.fromEntries(list.map((p) => [p.id, overviews[range].projectEvents[p.id] ?? 0])),
            monitors: monitorList.filter((m) => canSee(m.projectId)),
          }
        },
        { projects: [], projectEvents: {}, monitors: [] },
      ),

    listIssues: (filter) =>
      read(
        () => {
          const list = visibleIssues()
            .map((i) => ({ issue: i, s: summaryIn(i, filter.range) }))
            .filter(({ issue, s }) => matches(issue, s, filter))
            .map(({ s }) => s)
            .sort(sorters[filter.sort])
          const shown = new Set(list.map((i) => i.projectId))
          const assignable = members
            .filter((m) => m.joinedAt !== null && (m.projectIds === "all" || [...shown].every((id) => (m.projectIds as string[]).includes(id))))
            .map(({ id, name, email }) => ({ id, name, email }))
          const counts = new Map<string, number>()
          for (const i of visibleIssues()) {
            if (filter.projectIds.length && !filter.projectIds.includes(i.projectId)) continue
            for (const l of i.labels) counts.set(l, (counts.get(l) ?? 0) + 1)
          }
          const labels = [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
          return { issues: list, total: list.length, assignable, labels }
        },
        { issues: [], total: 0, assignable: [], labels: [] },
      ),

    getIssue: (issueId) =>
      read(() => {
        const issue = issues.find((i) => (i.id === issueId || i.shortId.toLowerCase() === issueId.toLowerCase()) && canSee(i.projectId))
        if (!issue) return null
        const project = projectOf(issue.projectId)
        const startIndex = scenario.params.eventId ? indexOf(issue, scenario.params.eventId) : 0
        const event = eventAt(issue, startIndex)
        return {
          issue: clone(shownIssue(issue)),
          project,
          event,
          cursor: cursorAt(issue, startIndex),
          related: relatedTo(event),
          history: issue.trend,
          releases: releases.filter((r) => r.projectId === issue.projectId && r.deployedAt >= issue.trend.start),
          assignable: assignableFor(issue.projectId),
        }
      }, null),

    getEvent: async (issueId, which) => {
      await wait(160)
      const issue = issues.find((i) => i.id === issueId)!
      const total = Math.max(issue.eventCount, 1)
      const index = which === "latest" ? 0 : which === "oldest" ? total - 1 : indexOf(issue, which.eventId)
      const event = eventAt(issue, index)
      return { event, cursor: cursorAt(issue, index), related: relatedTo(event) }
    },

    // `&trace=` steers it: `none` (no spans arrived), `loading`, `error`, or `hidden`
    // (practice-sync reports to a project the viewer can't see).
    getTrace: async (_issueId, eventId) => {
      const mode = scenario.params.trace
      if (mode === "loading") return never()
      await wait(320)
      if (mode === "error") throw new Error("bertha couldn't load this trace. Check your connection and try again.")
      const make = traces[eventId]
      if (!make || mode === "none") return null
      const trace = make()
      if (mode !== "hidden") return trace
      const blank = { projectId: null, service: "", name: "", attributes: {}, statusMessage: null, event: null }
      return { ...trace, spans: trace.spans.map((s) => (s.service === "practice-sync" ? { ...s, ...blank } : s)) }
    },

    // `&eventLogs=` steers it: `none` (the project sends no logs), `loading` or `error`.
    getEventLogs: async (issueId, eventId) => {
      const mode = scenario.params.eventLogs
      if (mode === "loading") return never()
      await wait(300)
      if (mode === "error") throw new Error("bertha couldn't load the logs for this event. Check your connection and try again.")
      const issue = issues.find((i) => i.id === issueId && canSee(i.projectId))
      if (!issue) return null
      const event = eventAt(issue, indexOf(issue, eventId))
      const projectHasLogs = mode !== "none" && logStore.some((l) => l.projectId === issue.projectId)
      const at = Date.parse(event.receivedAt)
      const traceId = event.trace?.traceId
      const onTrace = traceId && projectHasLogs ? logStore.filter((l) => l.traceId === traceId && canSee(l.projectId)) : []
      const scope = onTrace.length ? "trace" : "nearby"
      const lines = onTrace.length
        ? onTrace
        : projectHasLogs
          ? logStore.filter((l) => l.projectId === issue.projectId && ms(l) >= at - 120e3 && ms(l) <= at + 30e3)
          : []
      const from = onTrace.length ? onTrace[0]!.at : new Date(at - 120e3).toISOString()
      const to = onTrace.length ? onTrace.at(-1)!.at : new Date(at + 30e3).toISOString()
      const shown = clone(lines.slice(-PAGE))
      return { scope, lines: shown, eventLineId: shown.find((l) => l.event?.eventId === event.id)?.id ?? null, from, to, projectHasLogs }
    },

    listLogs: (filter, page) =>
      logRead((): LogList => {
        const end = logEnd(filter)
        const inRange = matching(filter, end)
        let lines: LogLine[]
        if (page && "newer" in page) {
          // Following: whatever arrived since, from the live end.
          const all = matching({ ...filter, until: null }, logNow(), -Infinity).filter((l) => afterCursor(l, page.newer))
          lines = all.slice(0, PAGE)
        } else {
          const pool = page ? inRange.filter((l) => beforeCursor(l, page.older)) : inRange
          lines = pool.slice(-PAGE)
        }
        const firstIndex = lines.length ? inRange.indexOf(lines[0]!) : -1
        const older = lines.length && (firstIndex > 0 || (firstIndex < 0 && inRange.some((l) => beforeCursor(l, cursorOf(lines[0]!))))) ? `${lines[0]!.at}|${lines[0]!.id}` : null
        return {
          lines: clone(lines),
          older: page && "newer" in page ? null : older,
          newer: lines.length ? cursorOf(lines.at(-1)!) : page && "newer" in page ? page.newer : cursorOf(null, end),
          total: Math.min(inRange.length, 10_000),
          volume: volumeOf(filter, inRange, end),
          dropped: droppedFor(filter),
        }
      }),

    listLogPatterns: (filter) =>
      logRead(() => {
        const end = logEnd(filter)
        const lines = matching({ ...filter, patternId: null }, end)
        const volume = volumeOf(filter, lines, end)
        const groups = new Map<string, LogLine[]>()
        for (const l of lines) {
          const id = patternIdOf(l.projectId, templateFor(l))
          groups.set(id, [...(groups.get(id) ?? []), l])
        }
        const step = volume.bucketSeconds * 1000
        const start = Date.parse(volume.start)
        const patterns: LogPattern[] = [...groups].map(([id, ls]) => {
          const counts = volume.byLevel.info.map((c) => (c === null ? null : 0))
          for (const l of ls) {
            const i = Math.floor((ms(l) - start) / step)
            if (counts[i] !== undefined && counts[i] !== null) counts[i] += 1
          }
          const template = templateFor(ls[0]!)
          const ever = logStore.filter((l) => l.projectId === ls[0]!.projectId && templateFor(l) === template)
          return {
            id,
            projectId: ls[0]!.projectId,
            template,
            level: ls.reduce((w, l) => worse(w, l.level), ls[0]!.level),
            count: ls.length,
            counts,
            firstSeen: ever[0]!.at,
            lastSeen: ls.at(-1)!.at,
            sample: clone(ls.at(-1)!),
          }
        })
        patterns.sort((a, b) => b.count - a.count || b.lastSeen.localeCompare(a.lastSeen))
        return { patterns: patterns.slice(0, 100), volume }
      }),

    listReleases: (projectId) =>
      read(
        () => ({
          releases: releases
            .filter((r) => canSee(r.projectId) && (!projectId || r.projectId === projectId))
            .map(withHeld)
            .sort((a, b) => b.deployedAt.localeCompare(a.deployedAt)),
          projects: visibleProjects(),
        }),
        { releases: [], projects: [] },
      ),

    getRelease: (releaseId) =>
      read(() => {
        const found = releases.find((r) => r.id === releaseId && canSee(r.projectId))
        if (!found) return null
        const release = withHeld(found)
        const sameLine = releases
          .filter((r) => r.projectId === release.projectId && r.environment === release.environment)
          .sort((a, b) => b.deployedAt.localeCompare(a.deployedAt))
          .map(withHeld)
        const at = sameLine.findIndex((r) => r.id === release.id)
        const inProject = issues.filter((i) => i.projectId === release.projectId)
        const deployed = new Date(release.deployedAt).getTime()
        return {
          release,
          project: projectOf(release.projectId),
          previous: sameLine[at + 1] ?? null,
          next: sameLine[at - 1] ?? null,
          newIssues: inProject.filter((i) => i.firstRelease === release.version).map(summary),
          regressedIssues: inProject.filter((i) => i.regressedIn === release.version).map(summary),
          heldFixes: resolvedBefore(release.projectId, release.deployedAt).map(summary),
          around: aroundDeploy(release.id, release.eventCount, release.newIssues + release.regressedIssues > 0),
          afterHours: Math.max(0, Math.min(24, Math.floor((now - deployed) / H))),
        }
      }, null),

    listMonitors: () =>
      read(
        () => ({
          monitors: monitorList.filter((m) => canSee(m.projectId)),
          projects: visibleProjects(),
        }),
        { monitors: [], projects: [] },
      ),

    getMonitor: (monitorId) =>
      read(() => {
        const monitor = monitorList.find((m) => m.id === monitorId && canSee(m.projectId))
        if (!monitor) return null
        const h = history[monitorId] ?? { checks: [], incidents: [], responseTimes: { bucket: "hour", start: NOW.toISOString(), counts: [] } }
        const relatedIssues = (monitorRelatedIssues[monitorId] ?? [])
          .map((id) => issues.find((i) => i.id === id))
          .filter((i) => !!i)
          .map(summary)
        return { monitor: clone(monitor), project: projectOf(monitor.projectId), ...clone(h), relatedIssues, uptimeByDay: uptimeByDay(monitor) }
      }, null),

    getProjectSettings: (projectId) =>
      read(() => {
        const project = projectList.find((p) => p.id === projectId && canSee(p.id))
        if (!project) return null
        return {
          project: clone(project),
          brief: briefs[projectId] ?? null,
          watchFixes: watchFixes[projectId] ?? true,
          fixWatching: fixWatching(projectId),
          setup: clone(setups.find((s) => s.projectId === projectId)!),
          monitors: project.monitorIds.map((id) => monitorList.find((m) => m.id === id)).filter((m): m is Monitor => !!m),
          members: members.filter((m) => m.projectIds === "all" || m.projectIds.includes(projectId)),
          logs: clone(keepOf(projectId)),
          filters: { ...filtersOf(projectId) },
          filtered: filteredFor(projectId),
          logUsage: (() => {
            const own = logStore.filter((l) => l.projectId === projectId)
            return {
              lines: own.length,
              bytes: own.reduce((n, l) => n + JSON.stringify(l).length, 0),
              oldest: own[0]?.at ?? null,
              droppedToday: sum(droppedFor({ projectIds: [projectId] } as LogFilter).map((d) => d.lines)),
            }
          })(),
        }
      }, null),

    getProjectSetup: async (projectId) => {
      await wait(200)
      const setup = clone(setups.find((s) => s.projectId === projectId)!)
      // A freshly created project hears a heartbeat after a few polls, then its first
      // error a few after that. "new-project-waiting" holds the listening state and
      // "new-project-connected" the connected one with no errors, for screenshots.
      const n = (pollCount.get(projectId) ?? 0) + 1
      pollCount.set(projectId, n)
      const stored = setups.find((s) => s.projectId === projectId)!
      const p = projectList.find((x) => x.id === projectId)
      if (!setup.connection && scenario.id !== "new-project-waiting" && n >= 3) {
        connectByHeartbeat(projectId, NOW.getTime())
        setup.connection = clone(stored.connection)
      }
      if (setup.connection && !setup.firstEventAt && !scenario.params.connected && n >= 6) {
        setup.firstEventAt = stored.firstEventAt = NOW.toISOString()
        if (p) Object.assign(p, { lastEventAt: setup.firstEventAt, events24h: 1 })
      }
      return setup
    },

    getAlerts: () =>
      read(() => ({ rules: clone(rules), destinations: clone(dests), deliveries: clone(sent), projects: visibleProjects(), environments: ENVIRONMENTS }), {
        rules: [],
        destinations: [],
        deliveries: [],
        projects: visibleProjects(),
        environments: ENVIRONMENTS,
      }),

    getTeam: () => read(() => ({ members: clone(members), projects: visibleProjects() }), { members: [], projects: visibleProjects() }),

    getInvite: (token) => read(() => invites[token] ?? null, null),

    getAgents: () => read(() => ({ tokens: clone(tokens), reports: clone(reports), mcpUrl: MCP_URL }), { tokens: [], reports: [], mcpUrl: MCP_URL }),

    // ── Issues ───────────────────────────────────────────────────────────
    updateIssues: (ids, change) =>
      mutate("updateIssues", ["not_found", "permission_denied", "conflict", "no_fix"] as const, () => {
        const targets = issues.filter((i) => ids.includes(i.id))
        if (targets.length !== ids.length) return fail("not_found")
        if (change.kind === "fix_shipped" && targets.some((i) => !latestFix(i))) return fail("no_fix")
        if (change.kind === "label") {
          const bad = [...change.add, ...change.remove].find((l) => normalizeLabel(l) === null)
          if (bad !== undefined) throw new Error(`"${bad}" can't be a label. Use letters, digits and dashes, up to 32 characters. Nothing was changed.`)
          change = { kind: "label", add: change.add.map((l) => normalizeLabel(l)!), remove: change.remove.map((l) => normalizeLabel(l)!) }
          const { add, remove } = change
          if (targets.some((i) => new Set([...i.labels.filter((l) => !remove.includes(l)), ...add]).size > LABEL_LIMIT))
            throw new Error(`An issue can have at most ${LABEL_LIMIT} labels. Remove one first. Nothing was changed.`)
        }
        targets.forEach((i) => applyChange(i, change))
        return { ok: true, value: targets.map(summary) }
      }),

    addIssueNote: (issueId, body) =>
      mutate("addIssueNote", ["not_found"] as const, () => {
        const issue = issues.find((i) => i.id === issueId)
        if (!issue) return fail("not_found")
        issue.activity.unshift({ kind: "note", at: NOW.toISOString(), by: { id: viewer.id, name: viewer.name, email: viewer.email }, body })
        return { ok: true, value: clone(issue) }
      }),

    startTriage: (issueId, takeOver) =>
      mutate("startTriage", ["not_found", "in_progress"] as const, () => {
        const issue = issues.find((i) => i.id === issueId && canSee(i.projectId))
        if (!issue) return fail("not_found")
        const at = NOW.toISOString()
        const open = issue.triages.find((t) => t.state !== "done")
        if (open && open.by.id === viewer.id && open.via === null) {
          Object.assign(open, { updatedAt: at, state: "active" })
          issue.triage = { by: open.by, via: null, since: open.startedAt }
          return { ok: true, value: clone(open) }
        }
        if (open && open.state === "active" && !takeOver) {
          const own = open.by.id === viewer.id
          const mins = Math.max(1, Math.round((NOW.getTime() - new Date(open.startedAt).getTime()) / 60e3))
          const message = `${own ? "You" : open.by.name} started triaging this ${mins}m ago${open.via ? `, through ${open.via}` : ""}. ${own ? "Take it over if that one has stopped." : "Take it over only if they've stopped."}`
          return { ok: false, failure: "in_progress", message }
        }
        if (open) Object.assign(open, { state: "done", outcome: "abandoned", updatedAt: at })
        const triage: Triage = {
          id: `tr-${Date.now()}`,
          by: { id: viewer.id, name: viewer.name, email: viewer.email },
          via: null,
          startedAt: at,
          updatedAt: at,
          state: "active",
          outcome: null,
          found: null,
          tried: null,
          fix: null,
          release: productionRelease(issue.projectId),
          watch: null,
        }
        issue.triages.unshift(triage)
        issue.triage = { by: triage.by, via: null, since: at }
        return { ok: true, value: clone(triage) }
      }),

    updateTriage: (triageId, input) =>
      mutate("updateTriage", ["not_found", "permission_denied", "concluded"] as const, () => {
        const issue = issues.find((i) => canSee(i.projectId) && i.triages.some((t) => t.id === triageId))
        const triage = issue?.triages.find((t) => t.id === triageId)
        if (!issue || !triage) return fail("not_found")
        if (triage.state === "done") return fail("concluded")
        const mine = triage.by.id === viewer.id
        const abandoning =
          viewer.role === "owner" && input.outcome === "abandoned" && input.found === undefined && input.tried === undefined && input.fix === undefined && input.pr === undefined && input.commit === undefined
        if (!mine && !abandoning) return { ...fail("permission_denied"), message: OP_MESSAGES["updateTriage.permission_denied"]! }
        const text = (v: string | undefined, was: string | null) => (v === undefined ? was : v.trim() || null)
        Object.assign(triage, {
          found: text(input.found, triage.found),
          tried: text(input.tried, triage.tried),
          fix: text(input.fix, triage.fix),
          updatedAt: NOW.toISOString(),
          ...(input.outcome ? { outcome: input.outcome, state: "done" } : { state: "active" }),
        })
        if (input.outcome === "fixed") triage.watch = firstWatch(triage.fix, issue.projectId, input.pr, input.commit)
        issue.triage = triage.state === "active" ? { by: triage.by, via: triage.via, since: triage.startedAt } : null
        return { ok: true, value: clone(triage.watch ? { ...triage, watch: shownWatch(triage.watch, issue.projectId) } : triage) }
      }),

    mergeIssues: (targetId, sourceIds) =>
      mutate("mergeIssues", ["not_found", "different_projects"] as const, () => {
        const target = issues.find((i) => i.id === targetId && canSee(i.projectId))
        const sources = sourceIds.map((id) => issues.find((i) => i.id === id && canSee(i.projectId)))
        if (!target || sources.some((s) => !s)) return fail("not_found")
        const from = sources as Issue[]
        if (from.some((s) => s.projectId !== target.projectId)) return fail("different_projects")
        for (const s of from) {
          target.eventCount += s.eventCount
          target.eventsInRange += s.eventsInRange
          target.userCount += s.userCount
          if (s.firstSeen < target.firstSeen) target.firstSeen = s.firstSeen
          if (s.lastSeen > target.lastSeen) target.lastSeen = s.lastSeen
          target.trend = { ...target.trend, counts: target.trend.counts.map((c, k) => (c === null && s.trend.counts[k] === null ? null : (c ?? 0) + (s.trend.counts[k] ?? 0))) }
          target.activity.push(...s.activity.filter((a) => a.kind === "note"))
          issues.splice(issues.indexOf(s), 1)
        }
        target.activity.push({ kind: "merged", at: NOW.toISOString(), by: { id: viewer.id, name: viewer.name, email: viewer.email }, from: from.map((s) => s.shortId) })
        target.activity.sort((a, b) => b.at.localeCompare(a.at))
        return { ok: true, value: clone(target) }
      }),

    // ── Projects ─────────────────────────────────────────────────────────
    createProject: (input) =>
      mutate("createProject", ["name_taken", "invalid_name", "key_taken", "invalid_key"] as const, () => {
        if (!/[\p{L}\p{N}]/u.test(input.name)) return fail("invalid_name")
        if (projectList.some((p) => p.name.toLowerCase() === input.name.trim().toLowerCase())) return fail("name_taken")
        const taken = projectList.map((p) => p.key)
        const key = input.key?.trim().toUpperCase()
        if (key !== undefined && key !== "" && !KEY_PATTERN.test(key)) return fail("invalid_key")
        if (key && taken.includes(key)) return fail("key_taken")
        // Setup content comes from the never-connected fixture project.
        const base = setups.find((s) => s.projectId === "p-recipes")!
        const id = `p-${Date.now()}`
        const ingestKey = Math.random().toString(16).slice(2, 10) + base.ingestKey.slice(8)
        const project: Project = {
          id,
          key: key || uniqueKey(keyFromName(input.name), taken),
          name: input.name.trim(),
          client: input.client,
          url: input.url,
          repoUrl: input.repoUrl,
          runtimes: input.runtimes,
          environments: input.environments,
          health: "awaiting_first_event",
          lastEventAt: null,
          events24h: 0,
          unresolvedIssues: 0,
          monitorIds: [],
        }
        const snippets = base.snippets
          .filter((sn) => sn.label !== "Rust" || input.runtimes.includes("server"))
          .map((sn) => ({ ...sn, code: sn.code.replaceAll(base.ingestKey, ingestKey) }))
        const setup: ProjectSetup = { ...clone(base), projectId: id, ingestKey, snippets }
        projectList.push(project)
        setups.push(setup)
        return { ok: true, value: { project: clone(project), setup: clone(setup) } }
      }),

    updateProject: (projectId, input) =>
      mutate("updateProject", ["name_taken", "invalid_name", "permission_denied"] as const, () => {
        if (viewer.role !== "owner") return fail("permission_denied")
        if (!/[\p{L}\p{N}]/u.test(input.name)) return fail("invalid_name")
        const name = input.name.trim()
        if (projectList.some((p) => p.id !== projectId && p.name.toLowerCase() === name.toLowerCase())) return fail("name_taken")
        const p = projectOf(projectId)
        const { brief, watchFixes: watch, logs, filters, ...fields } = input
        if (brief && brief.trim().length > 4000) throw new Error("A brief can be up to 4000 characters. Nothing was changed.")
        if (logs && !(Number.isInteger(logs.retentionDays) && logs.retentionDays >= 1 && logs.retentionDays <= 90))
          throw new Error("Logs can be kept for 1 to 90 days. Nothing was changed.")
        Object.assign(p, { ...fields, name })
        if (watch !== undefined) watchFixes[projectId] = watch
        if (logs) keepLogs[projectId] = { ...logs }
        if (filters) filtersOn[projectId] = { ...filters }
        if (brief?.trim()) briefs[projectId] = brief.trim()
        else delete briefs[projectId]
        return { ok: true, value: clone(p) }
      }),

    rotateIngestKey: (projectId) =>
      mutate("rotateIngestKey", ["permission_denied"] as const, () => {
        const s = setups.find((x) => x.projectId === projectId)!
        const next = s.ingestKey.replace(/.{8}$/, () => Math.random().toString(16).slice(2, 10))
        s.snippets = s.snippets.map((sn) => ({ ...sn, code: sn.code.replaceAll(s.ingestKey, next) }))
        s.ingestKey = next
        return { ok: true, value: clone(s) }
      }),

    deleteProject: (projectId, confirmName) =>
      mutate("deleteProject", ["name_mismatch", "permission_denied"] as const, () => {
        if (projectOf(projectId).name !== confirmName) return fail("name_mismatch")
        projectList.splice(
          projectList.findIndex((p) => p.id === projectId),
          1,
        )
        return { ok: true, value: null }
      }),

    // ── Uptime ───────────────────────────────────────────────────────────
    saveMonitor: (input) =>
      mutate("saveMonitor", ["invalid_url", "unreachable"] as const, () => {
        if (!/^https?:\/\/[^\s/]+\.[^\s/]+/.test(input.url)) return fail("invalid_url")
        const existing = monitorList.find((m) => m.id === input.id)
        const monitor: Monitor = {
          ...(existing ?? {
            state: "up",
            since: NOW.toISOString(),
            uptime30d: 100,
            latestResponseMs: 180,
            recent: Array(30)
              .fill(null)
              .map((_, i) => (i > 26 ? "up" : null)),
          }),
          id: input.id ?? `mon-${Date.now()}`,
          projectId: input.projectId,
          name: input.name,
          url: input.url,
          intervalSeconds: input.intervalSeconds,
          ...(input.paused ? { state: "paused" as const } : existing?.state === "paused" ? { state: "up" as const } : {}),
        }
        if (existing) Object.assign(existing, monitor)
        else {
          monitorList.push(monitor)
          projectOf(input.projectId).monitorIds.push(monitor.id)
        }
        return { ok: true, value: clone(monitor) }
      }),

    deleteMonitor: (monitorId) =>
      mutate("deleteMonitor", ["not_found", "permission_denied"] as const, () => {
        const i = monitorList.findIndex((m) => m.id === monitorId && canSee(m.projectId))
        if (i < 0) return fail("not_found")
        if (viewer.role !== "owner") return fail("permission_denied")
        const [m] = monitorList.splice(i, 1)
        const p = projectOf(m.projectId)
        p.monitorIds = p.monitorIds.filter((id) => id !== monitorId)
        return { ok: true, value: null }
      }),

    checkMonitorNow: (monitorId) =>
      mutate("checkMonitorNow", ["not_found"] as const, () => {
        const m = monitorList.find((x) => x.id === monitorId && canSee(x.projectId))
        if (!m) return fail("not_found")
        const last = history[monitorId]?.checks[0]
        const check: UptimeCheck =
          m.state === "down" && last
            ? { ...last, at: new Date().toISOString() }
            : { at: new Date().toISOString(), ok: true, httpStatus: 200, responseMs: m.latestResponseMs ?? 200, error: null, region: last?.region ?? "London" }
        history[monitorId]?.checks.unshift(check)
        m.recent = [...m.recent.slice(1), check.ok ? (m.state === "degraded" ? "degraded" : "up") : "down"]
        return { ok: true, value: check }
      }),

    // ── Alerts ───────────────────────────────────────────────────────────
    saveAlertRule: (input) =>
      mutate("saveAlertRule", ["no_destination", "no_trigger"] as const, () => {
        if (!input.triggers.length) return fail("no_trigger")
        if (!input.destinationIds.length) return fail("no_destination")
        const existing = rules.find((r) => r.id === input.id)
        const rule = { ...input, id: input.id ?? `a-${Date.now()}`, lastFiredAt: existing?.lastFiredAt ?? null }
        if (existing) Object.assign(existing, rule)
        else rules.push(rule)
        return { ok: true, value: rule }
      }),

    deleteAlertRule: (ruleId) =>
      mutate("deleteAlertRule", ["not_found"] as const, () => {
        const i = rules.findIndex((r) => r.id === ruleId)
        if (i < 0) return fail("not_found")
        rules.splice(i, 1)
        return { ok: true, value: null }
      }),

    saveDestination: (input) =>
      mutate("saveDestination", ["invalid_email", "invalid_webhook"] as const, () => {
        if (input.kind === "email" && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(input.address)) return fail("invalid_email")
        if (input.kind === "webhook" && !input.url.startsWith("https://")) return fail("invalid_webhook")
        const d = { ...input, id: input.id ?? `d-${Date.now()}` }
        const existing = dests.findIndex((x) => x.id === d.id)
        if (existing >= 0) dests.splice(existing, 1, d)
        else dests.push(d)
        return { ok: true, value: d }
      }),

    testDestination: async (destinationId) => {
      const r = await mutate("testDestination", ["delivery_failed"] as const, () => ({ ok: true, value: { deliveredAt: NOW.toISOString() } }))
      // The scenario breaks the webhooks (its message is a 410), not every destination.
      const email = dests.find((d) => d.id === destinationId)?.kind === "email"
      return !r.ok && email ? { ok: true, value: { deliveredAt: NOW.toISOString() } } : r
    },

    deleteDestination: (destinationId) =>
      mutate("deleteDestination", ["not_found"] as const, () => {
        const i = dests.findIndex((d) => d.id === destinationId)
        if (i < 0) return fail("not_found")
        dests.splice(i, 1)
        const rulesTurnedOff: string[] = []
        for (const r of rules) {
          if (!r.destinationIds.includes(destinationId)) continue
          r.destinationIds = r.destinationIds.filter((id) => id !== destinationId)
          if (!r.destinationIds.length && r.enabled) {
            r.enabled = false
            rulesTurnedOff.push(r.id)
          }
        }
        return { ok: true, value: { rulesTurnedOff } }
      }),

    // ── Team ─────────────────────────────────────────────────────────────
    inviteMember: (input) =>
      mutate("inviteMember", ["already_member", "invalid_email"] as const, () => {
        if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(input.email)) return fail("invalid_email")
        if (members.some((m) => m.email.toLowerCase() === input.email.toLowerCase())) return fail("already_member")
        const m: Member = {
          id: `m-${Date.now()}`,
          name: input.email,
          email: input.email,
          role: "collaborator",
          projectIds: input.projectIds,
          joinedAt: null,
          invitedAt: NOW.toISOString(),
          inviteExpiresAt: new Date(now + 7 * D).toISOString(),
        }
        members.push(m)
        return { ok: true, value: m }
      }),

    updateMemberAccess: (memberId, projectIds) =>
      mutate("updateMemberAccess", ["permission_denied"] as const, () => {
        const m = members.find((x) => x.id === memberId)!
        m.projectIds = projectIds
        return { ok: true, value: clone(m) }
      }),

    removeMember: (memberId) =>
      mutate("removeMember", ["cannot_remove_owner"] as const, () => {
        const i = members.findIndex((x) => x.id === memberId)
        if (members[i]?.role === "owner") return fail("cannot_remove_owner")
        members.splice(i, 1)
        return { ok: true, value: null }
      }),

    resendInvite: (memberId) =>
      mutate("resendInvite", ["not_found", "already_member"] as const, () => {
        const m = members.find((x) => x.id === memberId)
        if (!m) return fail("not_found")
        if (m.joinedAt) return fail("already_member")
        m.invitedAt = NOW.toISOString()
        m.inviteExpiresAt = new Date(now + 7 * D).toISOString()
        return { ok: true, value: clone(m) }
      }),

    acceptInvite: (token) =>
      mutate("acceptInvite", ["invite_expired", "invite_used"] as const, () => {
        if (token === "expired") return fail("invite_expired")
        if (token === "used") return fail("invite_used")
        return { ok: true, value: members.find((m) => m.id === "m-pending")! }
      }),

    // ── Agents ───────────────────────────────────────────────────────────
    createAccessToken: (name) =>
      mutate("createAccessToken", ["invalid_name"] as const, () => {
        const trimmed = name.trim()
        if (!/[\p{L}\p{N}]/u.test(trimmed)) return { ...fail("invalid_name"), message: OP_MESSAGES["createAccessToken.invalid_name"]! }
        const token: AccessToken = { id: `at-${Date.now()}`, name: trimmed, createdAt: NOW.toISOString(), lastUsedAt: null }
        tokens.unshift(token)
        return { ok: true, value: { token: clone(token), secret: "ba_7Qm2xVb9RkTn4LpWc8YdHs3Ef6Gj5Nu1" } }
      }),

    revokeAccessToken: (tokenId) =>
      mutate("revokeAccessToken", ["not_found"] as const, () => {
        const i = tokens.findIndex((t) => t.id === tokenId)
        if (i < 0) return { ...fail("not_found"), message: OP_MESSAGES["revokeAccessToken.not_found"]! }
        tokens.splice(i, 1)
        return { ok: true, value: null }
      }),

    setAgentReportDone: (reportId, done, outcome, note) =>
      mutate("setAgentReportDone", ["not_found", "permission_denied"] as const, () => {
        if (viewerKind !== "owner") return { ...fail("permission_denied"), message: OP_MESSAGES["setAgentReportDone.permission_denied"]! }
        const r = reports.find((x) => x.id === reportId)
        if (!r) return { ...fail("not_found"), message: OP_MESSAGES["setAgentReportDone.not_found"]! }
        r.done = done
        r.outcome = done ? outcome : null
        r.note = done ? note.trim() : ""
        return { ok: true, value: null }
      }),

    // ── Session ──────────────────────────────────────────────────────────
    signIn: (email) => mutate("signIn", ["unknown_email"] as const, () => ({ ok: true, value: { sentTo: email, returnsTo: "/" } })),

    // ── Live ─────────────────────────────────────────────────────────────
    // Quiet and connected by default. `live=replay` plays fixtures/live.ts; `live=down`
    // shows the stream dropping and retrying.
    subscribe: (listener) => {
      const timers: ReturnType<typeof setTimeout>[] = []
      const later = (ms: number, fn: () => void) => timers.push(setTimeout(fn, ms))
      if (scenario.params.live === "down") {
        listener.status("connecting")
        later(1_200, () => listener.status("down"))
      } else {
        listener.status("open")
        if (scenario.params.live === "replay")
          for (const { afterMs, event } of liveReplay) if (event.kind === "resync" || canSee(event.projectId)) later(afterMs, () => listener.event(clone(event)))
        // `live=tail` keeps lines arriving, a round every 12 seconds.
        if (scenario.params.live === "tail" || scenario.params.live === "replay") {
          let round = 0
          const play = () => {
            const base = logNow()
            for (const { afterMs, line } of liveLogs) {
              if (!canSee(line.projectId)) continue
              later(afterMs, () => {
                const at = new Date(base + afterMs).toISOString()
                logStore.push({ ...clone(line), id: `l-live${round}-${afterMs}`, at })
                listener.event({ kind: "logs", projectId: line.projectId, lines: 1 })
              })
            }
            round += 1
            later(12_000, play)
          }
          play()
        }
      }
      return () => timers.forEach(clearTimeout)
    },
  }
}
