// Domain nouns for bertha, in the owner's own language. Pure types only.
//
// The vocabulary:
//   Project  — one app or site being watched (a personal project or a client site).
//   Event    — one occurrence of an error, as reported by the app.
//   Issue    — events grouped by fingerprint: "the same error". The unit people triage.
//   Release  — a deploy of a project; issues are "new in" or "regressed in" a release.
//   Monitor  — an uptime check that requests a URL on an interval.
//   Incident — a stretch of time a monitor was down.
//   Member   — someone with access: the owner, or a collaborator limited to some projects.
//   Log line — one line an app logged. Kept for a while and searched; never an issue.

/** ISO 8601 date or date-time string. */
export type IsoDate = string

/** Markdown. Used only for notes people leave on issues. */
export type Prose = string

/** Every page's data is wrapped so loading, empty and error states are explicit. */
export type Loadable<T> = { status: "loading" } | { status: "ready"; data: T } | { status: "empty" } | { status: "error"; message: string; retryable: boolean }

/** Mutation outcome with named failure kinds. */
export type Result<T, Failure extends string> = { ok: true; value: T } | { ok: false; failure: Failure; message: string }

// ── Shared ──────────────────────────────────────────────────────────────

export type TimeRange = "24h" | "7d" | "30d"

export type Environment = "production" | "staging" | "development"

/** Severity of an issue or event. */
export type Level = "fatal" | "error" | "warning"

/**
 * Bucketed counts, oldest first. `null` means no data for that bucket (the app sent
 * nothing at all, e.g. it was down or not yet connected), which is different from 0.
 */
export type TimeSeries = {
  bucket: "hour" | "day"
  start: IsoDate
  counts: (number | null)[]
}

/** Event counts per day split by level, for stacked charts. Arrays align with `start`. */
export type LevelSeries = {
  bucket: "hour" | "day"
  start: IsoDate
  byLevel: Record<Level, (number | null)[]>
}

/** A headline number with its comparison period and a small trend. */
export type Kpi = {
  value: number
  /** Same measure over the previous period of equal length. */
  previous: number
  trend: number[]
}

export type Person = {
  id: string
  name: string
  email: string
}

// ── Projects ────────────────────────────────────────────────────────────

/** Where the project's code runs; decides which setup instructions apply. */
export type Runtime = "browser" | "server" | "edge"

/** Why a project needs attention right now, if it does. Worst one wins. */
export type ProjectHealth =
  | "down" // its monitor is failing
  | "regressed" // a resolved issue came back
  | "new_issues" // issues first seen in the last 24h
  | "healthy"
  | "awaiting_first_event" // created, and nothing has arrived with its key yet

export type Project = {
  id: string
  /** Short uppercase prefix used in issue ids, e.g. "KILN" → KILN-4F. */
  key: string
  name: string
  /** The client this is for; null for the owner's own projects. */
  client: string | null
  url: string | null
  /** Where the code lives, e.g. "https://github.com/me/kiln"; commits link into it. */
  repoUrl: string | null
  runtimes: Runtime[]
  environments: Environment[]
  health: ProjectHealth
  lastEventAt: IsoDate | null
  events24h: number
  unresolvedIssues: number
  /** Uptime monitors watching this project, oldest first. */
  monitorIds: string[]
}

export type SetupSnippet = { label: string; code: string }

/** What first arrived with a project's key. */
export type ConnectionVia = "event" | "heartbeat" | "logs" | "traces" | "sourcemaps" | "deploy"

export type ProjectConnection = {
  /** When the first thing arrived, and what it was. */
  at: IsoDate
  via: ConnectionVia
  /** The latest release heard from by heartbeat or event; null if none has been. */
  running: { release: string; environment: Environment; lastSeenAt: IsoDate } | null
}

/** What someone needs to connect an app to bertha. */
export type ProjectSetup = {
  projectId: string
  /** Connection key the app's error client is configured with. */
  ingestKey: string
  /**
   * Copy-paste setup for the project's runtimes, one per SDK. The JavaScript one comes
   * first, labelled by what it sets up ("Next.js", "Vite", "Node"); server projects also
   * get "Rust".
   */
  snippets: SetupSnippet[]
  /** The first error event. A connected app may have sent none. */
  firstEventAt: IsoDate | null
  /** Set once anything arrives with the project's key; null while nothing has. */
  connection: ProjectConnection | null
  /** Whether stack traces for the latest release can be shown as original source. */
  sourceMaps: { latestRelease: string | null; uploaded: boolean }
}

// ── Issues and events ───────────────────────────────────────────────────

export type IssueStatus = "unresolved" | "resolved" | "ignored" | "snoozed"

/** A snooze lifts on a date or after N more events, whichever was chosen. */
export type Snooze = { kind: "until"; until: IsoDate } | { kind: "events"; total: number; remaining: number }

export type IssueSummary = {
  id: string
  /** Human id, project key + suffix, e.g. "KILN-4F". */
  shortId: string
  projectId: string
  /** Error class, e.g. "TypeError", "ChunkLoadError", "UnhandledRejection". */
  type: string
  message: string
  /** Where it happens: function, route or file. Null when there is no stack. */
  culprit: string | null
  level: Level
  status: IssueStatus
  snooze: Snooze | null
  assignee: Person | null
  firstSeen: IsoDate
  lastSeen: IsoDate
  /** Every event ever. */
  eventCount: number
  /** Events within the selected range. */
  eventsInRange: number
  /** Distinct users ever affected; 0 when the app reports no user at all. */
  userCount: number
  environments: Environment[]
  /** Events per hour (24h range) or per day (7d/30d), spanning exactly the range. */
  trend: TimeSeries
  /** First seen within the selected range. */
  isNew: boolean
  /** Was resolved, then happened again. */
  isRegression: boolean
  /** Who is triaging it now; null unless a triage is active (not stale). */
  triage: { by: Person; via: string | null; since: IsoDate } | null
  /** Lowercase `[a-z0-9-]`, up to 32 characters, at most 10 per issue. Sorted. */
  labels: string[]
  /** The latest triage's fix while the issue isn't resolved; null when it didn't end fixed. */
  fix: { pr: number | null; state: FixWatch["state"] } | null
}

/**
 * One go at an issue, by a person or their agent, and what came of it. While one is
 * active nobody else starts another, so two people don't chase the same error.
 * `stale`: active, but with no update for two hours; anyone can start over it.
 */
export type Triage = {
  id: string
  by: Person
  /** The access token's name when an agent did it. */
  via: string | null
  startedAt: IsoDate
  updatedAt: IsoDate
  state: "active" | "stale" | "done"
  /** Null until it ends. */
  outcome: "fixed" | "not_a_bug" | "cant_fix" | "needs_data" | "abandoned" | null
  /** The cause and what was learned, including data bertha didn't have. */
  found: Prose | null
  /** What was tried that didn't work. */
  tried: Prose | null
  /** The change, with its PR or commit. */
  fix: Prose | null
  /** The release the issue was on when the triage started. */
  release: string | null
  /** How the fix is getting to production; null unless the outcome is `fixed`. */
  watch: FixWatch | null
}

/**
 * bertha follows a fix from its PR to a production release, then resolves the issue.
 * `waiting_merge`: the PR is open. `waiting_release`: merged (or a bare commit), not yet
 * in a release. `shipped`: in `release`, or marked shipped by hand. `closed`: the PR
 * closed without merging. `unwatched`: bertha can't follow it (`problem` says why), so
 * someone marks it shipped by hand.
 */
export type FixWatch = {
  pr: number | null
  /** The commit the triage named, or the PR's merge commit once it merged. */
  commit: string | null
  state: "waiting_merge" | "waiting_release" | "shipped" | "closed" | "unwatched"
  /** Where it shipped; null until then, or when marked shipped with no releases. */
  release: string | null
  /** Why bertha isn't following it, or what GitHub last answered. */
  problem: string | null
}

/** How affected users, browsers, URLs etc. break down for an issue. */
export type TagKey = "url" | "browser" | "os" | "release" | "environment" | "user"

export type TagBreakdown = {
  /** A `TagKey`, or a tag the app sent with its events (`area`, `tenant`…). */
  key: string
  /** Number of distinct values seen; `values` holds only the top few. */
  distinct: number
  values: { value: string; count: number }[]
}

export type Activity =
  | { kind: "first_seen"; at: IsoDate; release: string | null }
  | { kind: "regressed"; at: IsoDate; release: string | null }
  | { kind: "resolved" | "ignored" | "reopened"; at: IsoDate; by: Person; via?: string }
  | { kind: "snoozed"; at: IsoDate; by: Person; via?: string; snooze: Snooze }
  | { kind: "unsnoozed"; at: IsoDate; reason: "date_passed" | "event_threshold" }
  | { kind: "assigned"; at: IsoDate; by: Person; via?: string; to: Person | null }
  | { kind: "note"; at: IsoDate; by: Person; via?: string; body: Prose }
  /** On the issue that was kept: the short ids of the issues folded into it. */
  | { kind: "merged"; at: IsoDate; by: Person; via?: string; from: string[] }
  | { kind: "labelled"; at: IsoDate; by: Person; via?: string; added: string[]; removed: string[] }
  /** A triage's fix reached `release`, which resolved the issue. `by` is null when bertha saw it ship. */
  | { kind: "fix_shipped"; at: IsoDate; by: Person | null; via?: string; triageId: string; pr: number | null; commit: string | null; release: string | null }

export type Issue = IssueSummary & {
  firstRelease: string | null
  /** Release the latest regression appeared in. */
  regressedIn: string | null
  tags: TagBreakdown[]
  /** Newest first. */
  triages: Triage[]
  /** Newest first. */
  activity: Activity[]
}

export type StackFrame = {
  file: string
  function: string | null
  line: number | null
  column: number | null
  /** The project's own code, as opposed to dependencies or the runtime. */
  inApp: boolean
  /** Shown as original source; false means minified/bundled code. */
  mapped: boolean
  /** Source lines around `line`; null when source is unavailable. */
  context: { startLine: number; lines: string[]; highlight: number } | null
}

export type Breadcrumb = {
  at: IsoDate
  category: "navigation" | "fetch" | "click" | "console" | "log"
  level: "info" | "warning" | "error"
  message: string
}

/** Who hit the error, as far as the app reported it. Any field may be missing. */
export type AffectedUser = {
  id: string | null
  email: string | null
  ip: string | null
}

/** How an error reached the SDK. `handled: false` means nothing in the app caught it. */
export type Mechanism = {
  /** The hook: `onerror`, `onunhandledrejection`, `uncaughtException`, `ErrorBoundary`, `captureException`… */
  handler: string
  handled: boolean
}

export type Event = {
  id: string
  issueId: string
  receivedAt: IsoDate
  release: string | null
  environment: Environment
  level: Level
  /** Null for errors reported without a stack (e.g. a logged message). */
  exception: {
    type: string
    message: string
    /** Innermost (where it was thrown) first. */
    frames: StackFrame[]
    /** The error's own fields (`code`, `status`…), stringified. */
    data: Record<string, string>
    /** React's component stack, from an error boundary. */
    componentStack: string | null
  } | null
  mechanism: Mechanism | null
  /** W3C trace context: events sharing a trace id came from the same page load or request. */
  trace: { traceId: string; spanId: string | null } | null
  /** Oldest first, ending just before the error. */
  breadcrumbs: Breadcrumb[]
  /** In a browser, the page; on a server, the request being handled. */
  request: {
    method: string
    url: string
    status: number | null
    /** Server-side only, without credentials. */
    headers: Record<string, string>
  } | null
  user: AffectedUser | null
  context: {
    browser: string | null
    os: string | null
    runtime: string | null
    userAgent: string | null
    /** e.g. "1194×702 @2x". */
    viewport: string | null
    online: boolean | null
    /** Whether the page was visible. */
    visible: boolean | null
    /** How the page was reached. */
    navigation: "navigate" | "reload" | "back_forward" | "prerender" | null
    /** Driven by automation (`navigator.webdriver`). */
    automated: boolean | null
    /** How long the page had been open. */
    pageAgeMs: number | null
    referrer: string | null
    language: string | null
    timezone: string | null
    /** Effective connection type, e.g. "4g", "3g (save data)". */
    connection: string | null
    /** The server host or dyno. */
    host: string | null
    /** Framework and runtime versions, e.g. `{ react: "18.3.1", next: "15.3.1" }`. */
    versions: Record<string, string>
  }
  tags: Record<string, string>
}

/** An event of another issue on the same trace (the page load or request). */
export type RelatedEvent = {
  issue: IssueSummary
  eventId: string
  receivedAt: IsoDate
}

/**
 * One span of a kept trace, sent by the apps over OTLP. Times are milliseconds from the
 * trace's start and may be fractional.
 */
export type TraceSpan = {
  id: string
  /** Null for a root: the trace's first span, or one whose parent never arrived. */
  parentId: string | null
  /** Null when the span came from a project the viewer can't see; then `name` and `service` are empty. */
  projectId: string | null
  /** OTel `service.name`, else the project's name, e.g. "harbour-bookings". */
  service: string
  runtime: Runtime
  /** e.g. "GET /book/[practice]/slots", "prisma slot.findMany". */
  name: string
  kind: "server" | "client" | "internal" | "producer" | "consumer"
  startMs: number
  durationMs: number
  status: "ok" | "error" | "unset"
  /** The span's status description, e.g. "connect ETIMEDOUT 10.4.2.17:443". */
  statusMessage: string | null
  attributes: Record<string, string>
  /** An error event recorded on this span: this issue's or another's the viewer can see. */
  event: {
    eventId: string
    issue: Pick<IssueSummary, "id" | "shortId" | "level" | "type" | "message">
  } | null
  /**
   * A failed call into a service that sent no spans for it (not instrumented, or it
   * never answered): its host. Null otherwise.
   */
  silent: string | null
}

/** The spans of an event's trace, kept because an error happened in it. */
export type EventTrace = {
  traceId: string
  startedAt: IsoDate
  durationMs: number
  /** Parents before children, siblings by start. At most 2,000. */
  spans: TraceSpan[]
  /** Spans past the 2,000 shown. */
  truncated: number
}

/** Position within an issue's events, newest = index 0. */
export type EventCursor = {
  index: number
  total: number
  newerId: string | null
  olderId: string | null
}

// ── Logs ────────────────────────────────────────────────────────────────

/** Severity of a log line, lowest first. */
export type LogLevel = "debug" | "info" | "warning" | "error" | "fatal"

/** One line an app logged, sent by an SDK or over OTLP. */
export type LogLine = {
  id: string
  projectId: string
  at: IsoDate
  level: LogLevel
  message: string
  /** Structured fields the app logged with it, stringified. */
  fields: Record<string, string>
  /** OTel `service.name` or the SDK's app name; null when none was sent. */
  service: string | null
  release: string | null
  environment: Environment
  traceId: string | null
  spanId: string | null
  /** The issue event this line was also reported as, when the viewer can see it. */
  event: { issueId: string; eventId: string } | null
}

/** How far back the logs page looks. */
export type LogRange = "1h" | "24h" | "7d" | "30d"

export type LogFilter = {
  /** Empty = every project the viewer can see. */
  projectIds: string[]
  /** Lines at this level and above. */
  minLevel: LogLevel
  /** Lines from this environment; with an `environment:` search, both must match. */
  environment: Environment | "all"
  /**
   * Words over the message, all of which must match; `"quoted phrases"` match as a whole.
   * `key:value` tokens match a field exactly (any case); `release:`, `service:`,
   * `environment:` and `trace:` match those.
   */
  query: string
  range: LogRange
  /** The range ends here; null = now, and the page follows new lines. */
  until: IsoDate | null
  /** Only lines of this pattern. */
  patternId: string | null
}

/**
 * Lines per bucket across the range, split by level. Buckets are 1 minute for 1h, 15
 * minutes for 24h, 2 hours for 7d and 8 hours for 30d. `null` is a bucket bertha has no
 * logs for (before the oldest kept line, or still to come), which is different from 0.
 */
export type LogVolume = {
  start: IsoDate
  bucketSeconds: number
  byLevel: Record<LogLevel, (number | null)[]>
}

/** Lines the project sent past its rate cap, so bertha didn't keep them. */
export type LogDrop = { projectId: string; lines: number; since: IsoDate }

export type LogList = {
  /** Oldest first, up to 200 per page. */
  lines: LogLine[]
  /** Where to continue towards older lines; null when there are none in the range. */
  older: string | null
  /** Where to continue with lines that arrive after the last one. */
  newer: string
  /** Lines in the range matching the filter, counted up to 10,000. */
  total: number
  volume: LogVolume
  dropped: LogDrop[]
}

/**
 * Lines with the same message once numbers, ids, hex, quoted strings, paths and URLs are
 * replaced, e.g. "TikWM failed, fell back to yt-dlp" or "GET <path> took <n>ms".
 */
export type LogPattern = {
  id: string
  projectId: string
  /** The message with each replaced part shown as `<…>`. */
  template: string
  /** The worst level seen. */
  level: LogLevel
  /** Lines in the range. */
  count: number
  /** Lines per bucket, aligned with the list's `volume`. */
  counts: (number | null)[]
  firstSeen: IsoDate
  lastSeen: IsoDate
  /** The latest line. */
  sample: LogLine
}

export type LogPatternList = {
  /** Most lines first, up to 100. */
  patterns: LogPattern[]
  volume: LogVolume
}

/** The lines around one event. */
export type EventLogs = {
  /** `trace`: the lines on the event's trace; `nearby`: the project's lines from 2 minutes before to 30 seconds after. */
  scope: "trace" | "nearby"
  /** Oldest first, up to 200. */
  lines: LogLine[]
  /** The line logged as this event, if there is one. */
  eventLineId: string | null
  from: IsoDate
  to: IsoDate
  /** Whether the project has sent any logs at all. */
  projectHasLogs: boolean
}

/** Alert when a log search matches this many lines within the window. */
export type LogMatch = { query: string; minLevel: LogLevel; count: number; withinMinutes: number }

/** What a project keeps. */
export type ProjectLogSettings = {
  /** Lines below this level are dropped when they arrive. */
  minLevel: LogLevel
  /** 1 to 90. */
  retentionDays: number
}

export type LogUsage = {
  lines: number
  bytes: number
  oldest: IsoDate | null
  /** Lines dropped today past the rate cap (2,000 a minute) or the size cap (1 GB). */
  droppedToday: number
}

// ── Inbound filters ─────────────────────────────────────────────────────

/**
 * A reason bertha drops a browser's event as it arrives, because it isn't the app's
 * fault: a browser driven by a script, a crawler, or an error thrown wholly inside code
 * the page didn't load (an extension's, or a script an in-app browser injects).
 */
export type InboundFilter = "automated_browser" | "crawler" | "injected_code"

/** Which filters a project has on. A new project has them all. */
export type ProjectFilters = { automatedBrowser: boolean; crawler: boolean; injectedCode: boolean }

/** All bertha keeps of a dropped event. */
export type FilteredSample = { at: IsoDate; message: string; userAgent: string | null }

export type FilterUsage = {
  filter: InboundFilter
  droppedToday: number
  dropped30d: number
  /** The last event it dropped; null if it dropped nothing in 30 days. */
  last: FilteredSample | null
}

// ── Releases ────────────────────────────────────────────────────────────

export type Release = {
  id: string
  projectId: string
  version: string
  environment: Environment
  /** When it went out; for `event` and `heartbeat`, when bertha first saw it. */
  deployedAt: IsoDate
  /** What announced it: a deploy from CI, a running process, or only an event. */
  source: "deploy" | "heartbeat" | "event"
  commit: { sha: string; message: string; author: string } | null
  newIssues: number
  regressedIssues: number
  /** Issues resolved before this deploy that have stayed quiet since. */
  quietSinceDeploy: number
  eventCount: number
}

// ── Uptime ──────────────────────────────────────────────────────────────

export type MonitorState = "up" | "down" | "degraded" | "paused"

export type Monitor = {
  id: string
  projectId: string
  name: string
  url: string
  intervalSeconds: number
  state: MonitorState
  /** When the current state began. */
  since: IsoDate
  /** Percentage, 0–100, over the last 30 days. */
  uptime30d: number
  latestResponseMs: number | null
  /** Most recent checks, oldest first, one cell each; null = no check (paused). */
  recent: (MonitorState | null)[]
}

export type UptimeCheck = {
  at: IsoDate
  ok: boolean
  httpStatus: number | null
  responseMs: number | null
  /** Why it failed, in plain words: "Timed out after 10s", "TLS certificate expired". */
  error: string | null
  region: string
}

export type Incident = {
  id: string
  startedAt: IsoDate
  resolvedAt: IsoDate | null
  cause: string
  failedChecks: number
}

// ── People and alerts ───────────────────────────────────────────────────

export type Member = Person & {
  role: "owner" | "collaborator"
  /** Projects they can see. The owner always sees all. */
  projectIds: string[] | "all"
  /** Null while the invitation is pending. */
  joinedAt: IsoDate | null
  /** When the current invitation was sent; null once joined. */
  invitedAt: IsoDate | null
  /** When the current invitation stops working (may be past); null once joined. */
  inviteExpiresAt: IsoDate | null
}

/**
 * Lets an agent reach bertha's MCP endpoint as the member who made it, seeing only what
 * they see. The secret is shown once, when it's made.
 */
export type AccessToken = {
  id: string
  /** Says which agent it is, e.g. "claude on laptop". Shown as "via" in issue activity. */
  name: string
  createdAt: IsoDate
  lastUsedAt: IsoDate | null
}

/**
 * An agent telling the owner that bertha itself got in its way (a tool failed, misled it
 * or left out data it needed), or asking for something bertha doesn't do yet.
 */
export type AgentReport = {
  id: string
  kind: "problem" | "request"
  /** One line, e.g. "get_issue doesn't show which page the error was on". */
  summary: string
  /** Markdown: what it was doing, what it got and what would have helped. May be empty. */
  details: string
  /** The MCP tool it was using, e.g. "get_issue". */
  tool: string | null
  /** The issue it was working on; null if none, or the viewer can no longer see it. */
  issue: { id: string; shortId: string } | null
  /** The bertha version that served it, e.g. "0.5.6". */
  version: string
  by: Person
  /** The access token's name. */
  via: string
  at: IsoDate
  /** The owner marked it dealt with. */
  done: boolean
  /** How it was dealt with; null while open, or when it was marked done without saying. */
  outcome: AgentReportOutcome | null
  /** Markdown: the release it shipped in, or why not. May be empty. */
  note: string
}

/** Shipped: bertha does it now. Deferred: wanted, not yet. Rejected: it won't be done. */
export type AgentReportOutcome = "shipped" | "deferred" | "rejected"

export type AlertDestination = { id: string; kind: "email"; address: string } | { id: string; kind: "webhook"; label: string; url: string }

export type AlertTrigger = "new_issue" | "regression" | "spike" | "monitor_down" | "monitor_degraded" | "monitor_recovered" | "log_match"

export type AlertRule = {
  id: string
  name: string
  projectIds: string[] | "all"
  environments: Environment[]
  triggers: AlertTrigger[]
  // OPEN: is a per-rule spike threshold enough, or does each project need its own?
  /** Required when triggers include "spike". */
  spike: { events: number; withinMinutes: number } | null
  /** Required when triggers include "log_match". */
  logMatch: LogMatch | null
  destinationIds: string[]
  enabled: boolean
  lastFiredAt: IsoDate | null
}

/** One alert that bertha tried to send. */
export type AlertDelivery = {
  id: string
  at: IsoDate
  ruleId: string
  destinationId: string
  ok: boolean
  /** Why it failed, in plain words; null when it went out. */
  error: string | null
  /** What it was about, e.g. "New issue KILN-4F in Kiln & Clay". */
  summary: string
}

export type IssueFilter = {
  projectIds: string[]
  status: IssueStatus | "all"
  levels: Level[]
  environment: Environment | "all"
  assignee: "me" | "unassigned" | "anyone"
  /**
   * Free text over type, message, culprit, short id, and user, URL and release values.
   * `label:x` tokens in it work like `labels`; `key:value` tokens match a tag value exactly
   * (any case), and every one must match.
   */
  query: string
  /** `events` sorts by events within the range. */
  sort: "last_seen" | "first_seen" | "events" | "users"
  /** Only issues seen within the range. */
  range: TimeRange
  /** Only issues first seen within the range: what the New issues card counts. */
  newInRange?: true
  /** When set, only these issues (a triage queue); other fields still apply. */
  ids?: string[]
  /** Only issues with every one of these labels. */
  labels: string[]
  /**
   * `active`: someone is on it now. `never`: nobody has triaged it. `fix_waiting`: not
   * resolved, and the latest triage ended fixed.
   */
  triage?: "active" | "never" | "fix_waiting"
}

// OPEN: built-in presets only for now; user-defined saved views later?
/** Shortcut filters shown alongside navigation, with live counts. */
export type SavedView = {
  id: string
  name: string
  count: number
  filter: Partial<IssueFilter>
}

// ── Live ────────────────────────────────────────────────────────────────
/**
 * A nudge that something changed, so open pages can refetch what they show. Each one
 * names a single project and only reaches people who can see it.
 */
export type LiveEvent =
  | {
      kind: "ingested"
      projectId: string
      events: number
      /** Issues seen for the first time. */
      newIssues: string[]
      /** Resolved issues that came back. */
      regressed: string[]
      /** Every other issue that got events, including ignored and snoozed ones. */
      touched: string[]
    }
  /** Someone triaged, noted or assigned issues. */
  | { kind: "issuesChanged"; projectId: string; issueIds: string[] }
  /** Log lines arrived; at most one a second per project. */
  | { kind: "logs"; projectId: string; lines: number }
  /** A monitor went up, down or degraded. */
  | { kind: "monitor"; projectId: string; monitorId: string; state: MonitorState }
  /** The stream missed changes (it dropped, or fell behind): refetch everything shown. */
  | { kind: "resync" }

/** Whether change notices are arriving. Drives the live dot. */
export type LiveStatus = "connecting" | "open" | "down"
