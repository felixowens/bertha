# Changelog

What changed in each release of bertha and its SDKs, newest first. bertha, the JavaScript
SDK (`@bigbertha/sdk` on npm) and the Rust SDK (`bigbertha` on crates.io) share one
version number, so an SDK can move to a version that changed nothing in it.

Install or upgrade bertha with `deploy/install.sh`, or let `bertha-update` move to each
release by itself (see `deploy/README.md`).

## Unreleased

## 0.16.1 · 2026-12-22

### JavaScript SDK

- In Firefox, a `TypeError` or `ReferenceError` thrown in a callback by another origin's
  script arrives with its message and stack too. 0.16.0 only read errors the script made
  itself, with `new Error()`.

## 0.16.0 · 2026-12-22

### Upgrading

- Upgrade bertha before the JavaScript SDK. The SDK now reads errors that used to arrive
  as `Script error.`, and this bertha drops the ones an in-app browser's script threw. If
  you ignored a `Script error.` issue, errors it covered from scripts like analytics or
  payments can arrive as issues of their own.

### bertha

- An error the browser hid (`Script error.`) says so in place of its empty stack.
- A script an iPhone app injects into its in-app browser (`user-script:2`) counts as
  injected code, so the injected code filter drops errors thrown wholly inside it.

### Agents

- `get_issue` and `get_event` say when the browser hid an error, and which of the page's
  scripts could have thrown it.

### JavaScript SDK

- An error thrown in a timer, animation frame or event listener by another origin's
  script, or one an in-app browser injected, arrives with its message and stack instead of
  `Script error.`. `callbacks: false` turns this off; the README says what it changes for
  debuggers and thrown strings.
- A `Script error.` that's still hidden lists the page's scripts loaded from other origins
  without `crossorigin`, as `scriptsWithoutCrossorigin`.
- A page opened inside Snapchat, Instagram, Facebook, Messenger, TikTok, LinkedIn,
  Pinterest, X or the Google app has the app as its browser, like `Snapchat 14 (in-app)`,
  where it used to say Safari or Chrome.

## 0.15.0 · 2026-12-14

### Upgrading

- Three inbound filters are on for every project, existing ones included: bertha now
  drops browser events from automated browsers, from crawlers, and errors thrown wholly
  inside a browser extension or an in-app browser's script. They no longer make issues or
  alerts. Project settings → Filters counts what each dropped, shows the last one and
  turns each off. If your app filters these itself (a crawler list, a `beforeSend` on
  `navigator.webdriver`), you can delete that.

### bertha

- Project settings has a Filters section: a switch for each inbound filter, what it
  dropped today and over 30 days, and the last event it dropped with its user agent.
  Server errors are never filtered.
- bertha takes Content Security Policy reports straight from browsers. Add the "CSP
  reports" headers from the project's setup to your policy: `report-uri` (and `report-to`)
  at `/ingest/v1/csp?key=<ingest key>`. Each blocked source under each directive is its
  own issue, so resolving one doesn't reopen on another; a report-only policy makes
  warnings, an enforced one errors. Reports caused by extensions and in-app browsers are
  dropped by the injected code filter. An app that forwards its own `/csp-report` handler
  to bertha can drop it.
- Frames from a Safari extension that runs out of an app's bundle
  (`file:///Applications/….appex/…`) and from Facebook's in-app `pcm.js` are no longer
  marked as the app's code, so they stop deciding how an error groups.

### Agents

- `get_project` shows each inbound filter, what it dropped and the last event it dropped.
  `update_project` turns them on and off with `filter_automated_browsers`,
  `filter_crawlers` and `filter_injected_code`.

### JavaScript SDK

- Frames from an app-bundled Safari extension and from Facebook's in-app `pcm.js` are
  marked as not the app's, like other extension frames.

## 0.14.1 · 2026-12-14

### bertha

- Marking an agent's report done now says how it ended: shipped, deferred or rejected,
  with an optional note. Settings → Agents shows the outcome on the report. Reports marked
  done before this still read "Done".

### Agents

- `list_reports` reads back what agents reported and asked for about bertha, in full. The
  owner's token reads every report; a collaborator's reads their own agents'.
- `update_report` records how a report ended (shipped, deferred or rejected, with a note
  saying the release or the reason) and marks it done, or reopens it. Only the owner's
  token can. The agent that sent a report reads its outcome with `list_reports`.

## 0.14.0 · 2026-12-08

### Upgrading

- Tokens made by the owner can now change things beyond issues: add and edit projects,
  monitors and alert rules (see Agents). They couldn't before, and the new-token dialog
  said so. Revoke any owner token you wouldn't trust with that, under Settings → Agents.
  Collaborators' tokens gain only reads of their own projects.

### Agents

- An agent can set an app up by itself. `create_project` answers with the ingest key and
  the snippets that install the SDK, `get_project` says whether bertha has heard from the
  app and what it's running, and `update_project` writes its brief, repo, log settings and
  the rest.
- `save_monitor` adds, edits and pauses uptime monitors, `check_monitor` runs a check now
  (after a fix, say), and `list_monitors` lists them.
- `get_alerts` shows the rules, destinations and the last alerts sent, and
  `save_alert_rule` adds a rule or changes one, to destinations that already exist.
- `get_overview` says how the apps are doing in one call, and `list_releases` lists
  deploys.
- All the writes are the owner's alone. Rotating a key, deleting anything, alert
  destinations and the team stay in the app.
- Tools that take a project accept a bertha link to it, as well as its key, name or id.

## 0.13.4 · 2026-11-25

### bertha

- Frames from scripts an in-app browser injects (`iabjs://`, used by Facebook, Instagram
  and Messenger on Android) are no longer counted as the app's code, including in events
  already stored. They're labelled `injected` (it was `extension`), along with extension
  and hidden Safari frames, and an issue made only of them says it's probably not yours.
- Tightened UI copy across pages, dialogs, errors, and alerts: removed duplicated permission and triage error sentences, fixed the failed invite-email recovery hint to point at Resend, fixed the all-paused uptime summary (`All monitors paused.`), and made confirmation labels and empty states consistent.

### JavaScript SDK

- Frames in `iabjs://` scripts, which in-app browsers inject, are sent as not the app's
  code, like extension frames.
- Shortened `bertha test` and `bertha sourcemaps upload` CLI output.

## 0.13.3 · 2026-11-17

### JavaScript SDK

- Tags are scrubbed like error fields: a tag whose name looks secret (`api_key`,
  `session`) is dropped, and emails and tokens in the rest are redacted, as the Rust SDK
  already did.
- A 503 that says how long to wait (Retry-After) is waited out, like a 429.
- A send that gets no answer in 10 seconds counts as offline and is tried again, instead
  of waiting as long as the runtime does.
- The page's request spans are sent again when bertha can't be reached, up to three
  times. Before, a failed send lost them.

## 0.13.2 · 2026-11-17

### Upgrading

- `BERTHA_FIXED_NOW` is now for test builds only, like `BERTHA_CHECK_EVERY_SECONDS`. A
  release build with it set won't start: remove it from `/etc/bertha/env`. It stopped
  the clock and every worker, so monitors, alerts and expiry were off.

### bertha

- A monitor that was down and then paused, or edited to a URL that answered, could never
  go down again: its old incident stayed open, and the next outage showed as up, sent
  no alert and was checked every few seconds. Saving such a monitor now ends the
  incident, and upgrading closes any that were left open.
- An error stays one issue when its source maps arrive after the deploy, or are later
  removed by retention. Before, the same error opened a second issue, with a second
  "new issue" alert.
- A release that bertha first hears of from an event now starts at the time bertha
  received it. Before, it took the time from the reporting device's clock, and one
  running slow could make a new release count as old code, hiding a regression in it.
- One event in a batch that doesn't fit the ingest format, such as a numeric user id, is
  rejected alone. Before, the whole batch was refused and dropped.
- An SDK that retries an event is not counted twice, even when the retry groups into a
  different issue.
- Changing which projects someone sees unassigns them from issues in projects they've
  lost, so issues aren't left assigned to someone who can't open them.
- Only the owner can save monitors, also when the change doesn't come through the app.
- Monitor checks and webhooks no longer follow a redirect to this machine or its local
  network, such as `127.0.0.1` or `10.0.0.0/8`. A check that ends there fails with
  "Redirected to a local address".
- Moving to the next issue with an older event open now shows that issue's newest event,
  not a stale one.
- An event that fails to load when stepping through events now says so, instead of
  leaving the old one up.
- The merge dialog's search and a project's connect page show an error you can retry
  when they can't load, instead of loading forever.

### JavaScript SDK

- A batch that bertha fails to take (an HTTP 5xx error) is kept and tried again, like
  one that couldn't reach bertha. Before, it was dropped.
- `setUser` and tags send their values as strings, so an id like `42` no longer gets the
  event refused.

### Rust SDK

- A batch that bertha fails to take (an HTTP 5xx error) is kept and tried again, like
  one that couldn't reach bertha. Before, it was dropped.

### Running bertha

- `install.sh` upgrades work again after the first one. The backup step refused to
  overwrite the previous `before-upgrade.db`, so every later upgrade stopped there.
- An older bertha now starts on a database a newer one migrated, so `install.sh` can roll
  back an upgrade that fails its health check.
- bertha refuses to start a second server on the same database file. Two would check
  every monitor twice and send every alert twice.
- If a background worker (uptime, alerts, fixes or housekeeping) crashes, bertha shuts down
  with an error so systemd or Docker restarts it. Before, it kept serving while monitors
  or alerts had quietly stopped.

## 0.13.1 · 2026-11-06

### bertha

- Opening a trace for an event that no longer exists now shows no trace, instead of an error.

## 0.13.0 · 2026-11-04

### Upgrading

- The Rust SDK's `opentelemetry` feature now uses opentelemetry 0.33. Move your
  `opentelemetry`, `opentelemetry_sdk` and `opentelemetry-otlp` to 0.33 and
  `tracing-opentelemetry` to 0.34 with it.

### JavaScript SDK

- A batch that can't reach bertha is kept and tried again every 30 seconds, for up to 5
  minutes, so a network blip loses nothing. Before, it was dropped after three quick
  retries.

### Rust SDK

- A batch that can't reach bertha is kept and tried again every 30 seconds, for up to 5
  minutes, so a network blip loses nothing. Before, it was dropped after three quick
  retries.
- With the new `otlp` feature, `bigbertha::span_exporter()` is an OTLP span exporter for
  bertha that tries a batch again for up to 5 minutes. opentelemetry-otlp's own exporter
  gives up after 10 seconds. See Traces in the SDK's README.
- OpenTelemetry's own errors, such as a span export that timed out, are sent as warnings
  instead of opening an issue.

## 0.12.6 · 2026-10-28

### bertha

- The overview's numbers say what they're compared against, as in "vs 2 the 24h before".
  "Yesterday" meant the 24 hours before the last 24, not the calendar day, and a flat
  "±0%" didn't say there were any.
- When bertha reports its own errors (`BERTHA_REPORT_TO`), its releases now carry the
  commit they were built from. Before, they had none, so a fixed triage on one of
  bertha's own issues waited forever and the issue never resolved when the fix shipped.

## 0.12.5 · 2026-10-28

### bertha

- A tab left open across an update no longer goes blank when you open a page. The page's
  code from the old version is gone, so bertha reloads once into the new one. If a page
  still can't load, it says so inside the app with a Reload button.

## 0.12.4 · 2026-10-27

### bertha

- Issue alerts name the issue in the subject, with its message and short id, as in
  "New issue in Kiln: TypeError: x is undefined (KILN-4F)". Before, every TypeError in a
  project had the same subject, so mail clients threaded them all together. Webhooks get
  the same title; if one matches on `title`, check it still does.

## 0.12.3 · 2026-10-25

### bertha

- The logs page filters by environment, with an Env control beside Level like the issues
  page's. Clicking a line's environment sets it, and "Alert on this search" carries it
  into the new rule.

## 0.12.2 · 2026-10-25

### JavaScript SDK

- `log.*` takes the request as a third argument, `{ req }`, and a line lands on that
  request's trace, as an error does. Before, a line inside a request took Sentry's trace
  id when Sentry was running, and had no trace at all on Node without OpenTelemetry. Pass
  `{ req }` where the request is in reach; `{ trace }` sets one outright.

## 0.12.1 · 2026-10-23

### bertha

- Log lines are coloured by level, so a page of them scans at a glance: errors and
  crashes red, warnings amber, info and debug grey. The volume strip, the level filter
  and patterns use the same colours.

## 0.12.0 · 2026-10-23

### bertha

- A project is connected as soon as anything arrives with its key: a heartbeat, a log
  line, traces, source maps, a deploy or an error. Before, it stayed "awaiting first
  event" until the app threw, which a working app may never do. Its status now reads
  "Not connected" until then.
- Once connected, a new project's setup and its settings say which release is running in
  which environment and when it was last seen, then "No errors yet" until the first
  error. Projects that already sent anything show as connected after upgrading.
- Setup shows a command that sends a test event from your machine, to see an error
  arrive without breaking anything.

### JavaScript SDK

- `bertha test` sends one error marked as a test, with the message "bertha test event"
  and the tag `test: true`, using `BERTHA_URL` and `BERTHA_KEY` or `--url` and `--key`.
  It's sent in development unless `--env` says otherwise.

## 0.11.1 · 2026-10-23

### Rust SDK

- A heartbeat that doesn't arrive, because the app started before its network or bertha
  was up, is sent again a minute later instead of 20 minutes later. Until it arrives,
  bertha doesn't know the release is running.

## 0.11.0 · 2026-10-23

### Running bertha

- bertha can report its own errors to one of its projects. Set `BERTHA_REPORT_TO` to the
  project's key, id or name and restart. The server's errors, panics and log lines go
  there, and so do the app's uncaught errors in the browser, with stacks that read as
  `src/…`. A failure to take bertha's own reports stays in the log, so it can't loop.
  See "bertha's own errors" in `deploy/README.md`.

## 0.10.1 · 2026-10-23

### JavaScript SDK

- Uncaught errors from scripts with no URL, like the ones Chrome and Safari add to pages
  on iOS, now arrive with frames, marked as not the app's. Before, Safari's stack for
  them was dropped and the event came without frames. When an error's stack gives
  nothing, the event's file, line and column stand in.

## 0.10.0 · 2026-10-23

### bertha

- Logs. Apps send their log lines, `info` included, and bertha keeps them for 14 days by
  default (1 to 90, per project in its settings), in a file of their own beside the
  database. The Logs page searches them by words and `key:value` fields, follows new
  lines live, charts volume by level, and groups lines into patterns so you can see which
  messages are most common. Issues still only come from exceptions: a fallback that
  worked is a log line, not an issue.
- An issue's event shows the log lines on its trace, or else from just before it, with
  the line the error was logged as marked.
- A new alert trigger, "A log search matches enough lines", fires when a search matches a number of
  lines within a window.
- Logs arrive over OTLP/HTTP at `/ingest/v1/logs` with the project's key, so any
  OpenTelemetry logger can send them. Each project takes up to 2,000 lines a minute; past
  that they're dropped and counted.

### Agents

- `search_logs` and `log_patterns` read the logs. `get_issue` and `get_event` say how
  many lines sit around the event, and the triage steps now include reading them.

### JavaScript SDK

- `log.debug`, `log.info`, `log.warn` and `log.error(message, fields?)` send log lines,
  batched in the background. `logLevel` (default `"info"`, or `"off"`) sets what's sent,
  and `captureConsole: true` also sends `console.*`. An error line links to the issue
  event it was reported as.

### Rust SDK

- The `tracing` layer sends every event at or above `log_level` (default `info`, or
  `BERTHA_LOG_LEVEL`; `off` turns it off) as a log line, with its fields and trace.
  ERROR events are still reported as issues, and `WARN` and `INFO` still become
  breadcrumbs. `bigbertha::log::{debug, info, warn, error}` log without `tracing`.

### Running bertha

- Logs live in `<database>.logs.db` next to the database. `bertha backup` leaves it out;
  add it to Litestream if you want it replicated. `deploy/README.md` shows how to forward
  the stdout of apps without an SDK through the OpenTelemetry Collector or Vector.

## 0.9.2 · 2026-10-22

### bertha

- The version beside the wordmark links to its release notes.

### Running bertha

- Each release's notes on GitHub now come from this file.

## 0.9.1 · 2026-10-22

### JavaScript SDK

- Request headers whose names say they hold a secret (`x-auth-token`, `x-session-id`…) are
  no longer sent, and the rest are scrubbed like any text. A `referer` carrying `?token=`
  went out as it was before.

### Rust SDK

- The same header scrubbing as the JavaScript SDK.

## 0.9.0 · 2026-10-21

### bertha

- Rust frames group and read well: std, tokio and dependency frames aren't the app's
  code, and build hashes on function names no longer split an issue in two.
- A server project's setup page offers a Rust snippet beside the JavaScript one. The
  choice is remembered in the browser.

### Rust SDK

- First release of `bigbertha`. It reports panics, errors with their `source()` chain,
  anyhow errors with their backtrace, and `tracing` ERROR events. The tower layer puts the
  request on every report for axum or any tower service, and answers panics with a 500.
  See `server/crates/bigbertha/README.md`.

## 0.8.1 · 2026-10-21

### JavaScript SDK

- A server error stays on the request's trace when another tracer's span is active.
  Sentry runs OpenTelemetry on its own trace ids, so 0.8.0 cut such errors off from the
  page that sent the request.

## 0.8.0 · 2026-10-20

### bertha

- bertha takes OpenTelemetry traces over OTLP/HTTP with the project's key. An event's page
  draws its request as a waterfall across services. Spans are kept for an hour, and a
  trace for good once an error event names it.

### Agents

- `get_trace` reads an event's trace.

### JavaScript SDK

- After an error, the browser sends the page's requests as spans.
- Events land on the OpenTelemetry span that was active when they were captured.
- `otlp()` gives an OTel exporter bertha's endpoint and key.

### Running bertha

- The Docker docs say where `BERTHA_GITHUB_TOKEN` goes.

## 0.7.0 · 2026-10-20

### bertha

- A fixed triage records its PR or commit. With `BERTHA_GITHUB_TOKEN` set, bertha watches
  the PR merge and resolves the issue in the first production release that contains it,
  and events from older builds no longer reopen it.
- Without a token, or for a project that turns watching off, the fix shows as waiting to
  ship, and "Mark shipped" resolves it.

### Agents

- `update_issue` with `fix_shipped` marks a fix shipped.

## 0.6.1 · 2026-10-20

### bertha

- An issue's event tags show in its breakdown, and `key:value` in the search box finds
  issues by any tag.

## 0.6.0 · 2026-10-20

### bertha

- Triages: a person or agent claims an issue, records what they found, tried and fixed,
  and ends with an outcome.
- Each project has a brief, written by the owner, that agents read with every issue.
- Issues take labels, with a filter, bulk labelling and the `l` key.

### Agents

- `start_triage`, `update_triage` and labels through `update_issue`. `get_issue` includes
  the brief and earlier triages.

## 0.5.7 · 2026-10-19

### Agents

- `report_problem` and `request_feature` put a report in front of the owner, with the
  issue and tool the agent was on. Settings → Agents lists them, and the owner marks them
  done. Collaborators see only their own.

## 0.5.6 · 2026-10-19

### bertha

- Links to bertha's own issues show their short id.

## 0.5.5 · 2026-10-19

### bertha

- Notes and commit messages name links the way you'd say them (#212, a41c9e2,
  api/cart.ts:88, owner/repo#3) and link the shorthand too. Event data links its URLs and
  keeps every character.
- `/issues/KILN-4F` opens the issue.

## 0.5.4 · 2026-10-19

### bertha

- Errors whose frames have no function names, common in a browser's async stacks, group
  by their message too. Every plain `Error` thrown in one file fell into one issue before.

## 0.5.3 · 2026-10-19

### bertha

- A merge shows in the kept issue's activity.

## 0.5.2 · 2026-10-19

### Agents

- `merge_issues` folds an issue split by grouping into another, like the app's merge
  dialog. It can't be undone.

## 0.5.1 · 2026-10-19

### JavaScript SDK

- `captureException` takes the framework's request as `req` (Koa, Express, Strapi), so
  events from your own error middleware carry headers, the client's IP and the trace.
- `wrapHandler` says the error escaped the handler.

## 0.5.0 · 2026-10-19

### bertha

- Events say where, how and in what state an error surfaced, and a server error lists the
  page error whose request caused it, and the reverse.
- Frames in browser extensions and Safari's hidden scripts aren't the app's code, and an
  issue made only of them says so.
- Releases record whether they were deployed, first seen in an event or first reported by
  a running process. A full commit sha as the release is taken as its commit.

### JavaScript SDK

- Browser events carry the page, how the error surfaced (onerror, a rejection, a
  boundary), the page's state and the visitor's IP. Requests carry a W3C `traceparent`.
- Server events add request headers without credentials, the host, versions and the
  error's own fields.
- `@bigbertha/sdk/react` has an `ErrorBoundary` that reports React's component stack.
- `withBertha` records the deploy on Vercel.

## 0.4.1 · 2026-10-19

### bertha

- Breadcrumb times keep their milliseconds, so breadcrumbs show the order things happened
  in.

## 0.4.0 · 2026-10-19

### Agents

- `get_issue` shows every frame, the source of the throw and the app's frames, and where
  the app's code called into a dependency. It says plainly when an event came without a
  request, user or breadcrumbs.
- `list_events` shows an issue's newest events one per line.

### JavaScript SDK

- The Node SDK sends the running commit with its heartbeat, from `BERTHA_COMMIT` or the
  host (Heroku, Render, Railway, Vercel, GitHub Actions), so a release no deploy recorded
  still names its code. `bertha deploy` falls back to the same variables.
- Unnamed async frames (`at async /app/x.js:1:2`) read their source lines again.

## 0.3.0 · 2026-10-18

### Agents

- Agents triage through MCP. Any member makes a personal access token under Settings →
  Agents and connects Claude Code or Codex to `/mcp`. A token acts as its member, sees only
  their projects, and can't touch settings.
- An issue can be named by its link, id or short id, so "please triage <link>" is enough.
  What an agent writes shows with the token's name.

### Running bertha

- `bertha token create` makes a token from the command line.

## 0.2.1 · 2026-10-18

### bertha

- Motion that says where things went: pages and late blocks settle in, a highlight slides
  between nav items and tabs, and menus and dialogs animate out as well as in. Reduced
  motion turns it all off.
- The sidebar scrolls only its middle, so a long project list never scrolls the page.
- An owner's live updates include projects made after the page opened.

### JavaScript SDK

- Node frames without a source map send their source lines, read from disk.
- V8's stack limit goes from 10 frames to 50, unless the app set its own.

## 0.2.0 · 2026-10-18

### bertha

- Projects in the sidebar, a projects index and a home for each project. Project settings
  edit its details, and a project can have several monitors.
- Colour is a traffic light: red is act now, amber look soon, green fine, and an ordinary
  error is grey. A fatal error reads "Crash", and levels differ by shape too.
- Resolve in the next release, merge issues, and email on assignment.
- Destinations can be edited and deleted, with a delivery log and a degraded trigger.
- Invites show when they expire and can be resent.
- Releases show the next deploy and fixes holding. A printable uptime report per client.

## 0.1.10 · 2026-10-18

### bertha

- The running version shows beside the wordmark.

## 0.1.9 · 2026-10-18

### bertha

- Only bundled code counts as minified, so a devtools eval or a Node file run as it is no
  longer asks for source maps that can't exist.

### Running bertha

- Docker deploys move to the latest release by themselves. `bertha-update` builds the new
  image while the old one serves, takes a checked backup, switches over, and rolls back if
  `/healthz` doesn't answer within 60s.

## 0.1.8 · 2026-10-18

### bertha

- A release named by a commit sha shows its first 7 characters, with the full sha on
  hover.

## 0.1.7 · 2026-10-18

### JavaScript SDK

- With Sentry's SDK also installed, the process exits after an uncaught exception again.

## 0.1.6 · 2026-10-18

### JavaScript SDK

- Types resolve for projects on `moduleResolution: "node"`.
- CSS source maps are removed from the build like JS maps.

## 0.1.5 · 2026-10-18

### JavaScript SDK

- `withBertha` keeps Next's server source maps, which Vercel's build output needs.
  `keepMaps` also takes a function.

## 0.1.4 · 2026-10-18

### JavaScript SDK

- Works beside Sentry's bundler plugin: a bundle that already had a debug id gets
  bertha's runtime line, so its frames match their maps.
- A Vercel preview reports as staging, not production.

## 0.1.3 · 2026-10-18

### Running bertha

- bertha runs in Docker behind Traefik, with daily backups and a tested restore. See
  `deploy/docker`.
- `BERTHA_TRUSTED_PROXIES` lets bertha read the client's address from a proxy that isn't on
  localhost.

## 0.1.2 · 2026-10-18

### Running bertha

- No changes to bertha or the SDKs. The README gained screenshots.

## 0.1.1 · 2026-10-18

### Upgrading

- The SDK is now `@bigbertha/sdk` on npm, under the MIT license. Replace `@bertha/sdk` in
  your imports and `package.json`.

### Running bertha

- `install.sh` downloads with curl.

## 0.1.0 · 2026-10-18

### bertha

- First release: issues grouped from events, releases and deploys, uptime monitors with
  incidents, alert rules with email and webhook delivery, invites and per-project access,
  sign-in by emailed link, and live updates.

### JavaScript SDK

- Browser, Node, edge, Next.js and Vite, with source maps matched by debug id, and the
  `bertha deploy` and `bertha sourcemaps upload` commands.

### Running bertha

- One static binary with a hardened systemd unit, Caddy, `install.sh` (upgrades with a
  backup, a health check and rollback) and Litestream.
