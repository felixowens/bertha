//! The tools an agent triages with, under the token owner's own access. Something out
//! of the token's reach reads the same as something that doesn't exist. The tools that
//! set projects, monitors and alert rules up are in `manage`.

use bertha_core::api::{IssueChange, Outcome, TriageInput};
use bertha_core::domain::{
    AgentReportKind, AgentReportOutcome, AssigneeFilter, Environment, EnvironmentFilter, IssueFilter, IssueSort,
    IssueStatus, IssueSummary, Level, LogFilter, LogLevel, LogRange, Monitor, Project, Snooze, StatusFilter, TimeRange,
    TriageFilter, TriageOutcome,
};
use bertha_core::fixes::{github_repo, parse_pr};
use bertha_core::ids::{EventId, IssueId, MemberId};
use bertha_core::live::LiveEvent;
use bertha_core::time::{IsoDate, parse_millis};
use bertha_db::reports::{NewReport, SUMMARY_LIMIT};
use bertha_db::{EventWhich, Viewer, ref_segment};
use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};

use super::{manage, render};
use crate::app::AppState;
use crate::routes::mutations::{tell, tell_assignee};

/// Markdown for the agent, or a message saying what went wrong and what to do.
pub(super) type Reply = Result<String, String>;

const LIST_DEFAULT: usize = 25;
const LIST_MAX: usize = 100;
const EVENTS_DEFAULT: u32 = 20;
const EVENTS_MAX: u32 = 100;
const LOG_LINES_DEFAULT: usize = 100;
const LOG_LINES_MAX: usize = 200;

const ISSUE_REF: &str =
    "The issue: a bertha link like https://bertha.example.com/issues/i_…, its id, or its short id like KILN-4F.";

pub(super) fn read_only(title: &str) -> Value {
    json!({ "title": title, "readOnlyHint": true, "openWorldHint": false })
}

fn destructive(title: &str) -> Value {
    json!({ "title": title, "readOnlyHint": false, "destructiveHint": true, "idempotentHint": false, "openWorldHint": false })
}

pub(super) fn writes(title: &str, idempotent: bool) -> Value {
    json!({ "title": title, "readOnlyHint": false, "destructiveHint": false, "idempotentHint": idempotent, "openWorldHint": false })
}

/// Triage first, then setting things up, then the reports about bertha itself.
pub fn list() -> Value {
    let mut all = triage();
    all.extend(manage::list());
    all.extend(reports());
    Value::Array(all)
}

fn triage() -> Vec<Value> {
    vec![
        json!({
            "name": "get_issue",
            "description": "Everything about one issue, as markdown: what it is, its project and repo, its labels, the project's brief, who is triaging it and what earlier triages found, tried and fixed, counts, the latest event's full stack trace (every frame, with source lines for the app's code and the throw), breadcrumbs, request with its query, user, the deployed commit, tags, deploys in the last 30 days, and activity with notes. It says plainly when the app didn't send something. Start triage here.",
            "inputSchema": {
                "type": "object",
                "properties": { "issue": { "type": "string", "description": ISSUE_REF } },
                "required": ["issue"],
            },
            "annotations": read_only("Get an issue"),
        }),
        json!({
            "name": "get_event",
            "description": "One event of an issue in full: the oldest, the latest, or one by id. Use it to compare events, or to step through them with the ids each answer gives.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "issue": { "type": "string", "description": ISSUE_REF },
                    "event": { "type": "string", "description": "\"latest\" (the default), \"oldest\", or an event id." },
                },
                "required": ["issue"],
            },
            "annotations": read_only("Get an event"),
        }),
        json!({
            "name": "get_trace",
            "description": "The spans the apps sent for an event's trace (over OpenTelemetry), as an indented tree: each span's service, timing, status and attributes, which span the error happened in, the trace's other errors, and calls that failed into a service that sent no spans. Use it when an error depends on what another request or service did, or to see where the time went.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "issue": { "type": "string", "description": ISSUE_REF },
                    "event": { "type": "string", "description": "\"latest\" (the default), \"oldest\", or an event id." },
                },
                "required": ["issue"],
            },
            "annotations": read_only("Get an event's trace"),
        }),
        json!({
            "name": "search_logs",
            "description": "Log lines the apps sent (info and up by default), oldest first, one each: time, level, project, message, fields, and the trace and event it belongs to. With issue (and event), the lines around that event: on its trace, or else its project's lines from 2 minutes before to 30 seconds after it. Otherwise the newest lines matching the search. Use it to see what an app did before an error, or how often something it logs happens.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "issue": { "type": "string", "description": "Read the lines around this issue's event. The other filters are ignored then." },
                    "event": { "type": "string", "description": "With issue: \"latest\" (the default), \"oldest\", or an event id." },
                    "project": { "type": "string", "description": "A project's key (like KILN), name or id. Default every project you can see." },
                    "query": { "type": "string", "description": "Words that must all be in the message; \"quoted phrases\" match whole. key:value matches a field exactly, and release:, service:, environment: and trace: match those." },
                    "level": { "type": "string", "enum": ["debug", "info", "warning", "error", "fatal"], "description": "This level and up. Default info." },
                    "range": { "type": "string", "enum": ["1h", "24h", "7d", "30d"], "description": "Default 24h." },
                    "until": { "type": "string", "description": "The range ends here, as an ISO date. Default now." },
                    "pattern": { "type": "string", "description": "Only lines of this pattern, by the id log_patterns gives." },
                    "limit": { "type": "integer", "minimum": 1, "maximum": LOG_LINES_MAX, "description": "Default 100." },
                },
            },
            "annotations": read_only("Search logs"),
        }),
        json!({
            "name": "log_patterns",
            "description": "Log lines grouped by message once the numbers, ids, quoted strings and URLs are replaced, most lines first, up to 100: each pattern's count, level, first and last seen, and a sample. Use it to see what an app logs most, or how often a warning happens.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "project": { "type": "string", "description": "A project's key (like KILN), name or id. Default every project you can see." },
                    "query": { "type": "string", "description": "As in search_logs." },
                    "level": { "type": "string", "enum": ["debug", "info", "warning", "error", "fatal"], "description": "This level and up. Default info." },
                    "range": { "type": "string", "enum": ["1h", "24h", "7d", "30d"], "description": "Default 24h." },
                },
            },
            "annotations": read_only("List log patterns"),
        }),
        json!({
            "name": "list_events",
            "description": "An issue's newest events, one line each: time, release, environment, request with its query, user, message, the first app frame and tags. Use it to see what the failing events have in common, then get_event for one in full.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "issue": { "type": "string", "description": ISSUE_REF },
                    "limit": { "type": "integer", "minimum": 1, "maximum": EVENTS_MAX, "description": "Default 20." },
                },
                "required": ["issue"],
            },
            "annotations": read_only("List an issue's events"),
        }),
        json!({
            "name": "list_issues",
            "description": "Issues matching a filter, most recently seen first unless sorted otherwise. With no arguments: unresolved issues seen in the last 7 days, across every project you can see.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "project": { "type": "string", "description": "A project's key (like KILN), name or id." },
                    "status": { "type": "string", "enum": ["unresolved", "resolved", "ignored", "snoozed", "all"], "description": "Default unresolved." },
                    "query": { "type": "string", "description": "Words to find in the type, message, culprit, short id, or user, URL and release. label:name filters by a label, and key:value by a tag an event carried, like area:checkout or browser:safari." },
                    "labels": { "type": "array", "items": { "type": "string" }, "description": "Only issues with every one of these labels." },
                    "triage": { "type": "string", "enum": ["active", "never", "fix_waiting"], "description": "active: someone is triaging it now. never: nobody has triaged it yet. fix_waiting: its latest triage ended fixed and the fix hasn't shipped." },
                    "level": { "type": "string", "enum": ["fatal", "error", "warning"] },
                    "environment": { "type": "string", "enum": ["production", "staging", "development"] },
                    "assignee": { "type": "string", "enum": ["me", "unassigned", "anyone"], "description": "Default anyone." },
                    "sort": { "type": "string", "enum": ["last_seen", "first_seen", "events", "users"], "description": "Default last_seen." },
                    "range": { "type": "string", "enum": ["24h", "7d", "30d"], "description": "Only issues seen in this time. Default 7d." },
                    "limit": { "type": "integer", "minimum": 1, "maximum": LIST_MAX, "description": "Default 25." },
                },
            },
            "annotations": read_only("List issues"),
        }),
        json!({
            "name": "list_projects",
            "description": "The projects you can see, worst health first, with their keys, repos, sites, unresolved issues and uptime monitors, and which have a brief.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "range": { "type": "string", "enum": ["24h", "7d", "30d"], "description": "The time event counts cover. Default 24h." },
                },
            },
            "annotations": read_only("List projects"),
        }),
        json!({
            "name": "get_release",
            "description": "One deploy: its commit, the deploys either side of it, and the issues it brought, brought back or fixed.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "release": { "type": "string", "description": "A bertha link to the release, its id, or its version like 1.4.2." },
                    "project": { "type": "string", "description": "With a version: the project's key, name or id, when more than one project has that version." },
                },
                "required": ["release"],
            },
            "annotations": read_only("Get a release"),
        }),
        json!({
            "name": "get_monitor",
            "description": "One uptime monitor: its state, incidents, recent checks and the issues that started while it was down.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "monitor": { "type": "string", "description": "A bertha link to the monitor, its id, its name or the URL it checks." },
                },
                "required": ["monitor"],
            },
            "annotations": read_only("Get a monitor"),
        }),
        json!({
            "name": "add_note",
            "description": "Adds a note to an issue's activity, for the people who triage it: the cause, the fix, the commit or PR. It shows as yours, through this token's name. Markdown is fine.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "issue": { "type": "string", "description": ISSUE_REF },
                    "body": { "type": "string", "description": "The note." },
                },
                "required": ["issue", "body"],
            },
            "annotations": writes("Add a note", false),
        }),
        json!({
            "name": "start_triage",
            "description": "Claims an issue before you dig in, so nobody else does the same work at the same time. It answers with the triage's id for update_triage. If someone else is on it, it says who and since when; take_over only if they've stopped. Calling it again through the same token resumes your own triage. A triage nobody updates for 2 hours goes stale and anyone can start a new one.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "issue": { "type": "string", "description": ISSUE_REF },
                    "take_over": { "type": "boolean", "description": "Ends someone else's triage as abandoned and starts yours." },
                },
                "required": ["issue"],
            },
            "annotations": writes("Start triaging an issue", false),
        }),
        json!({
            "name": "update_triage",
            "description": "Writes down what your triage found, tried and fixed, for whoever meets this issue next. Write when it's worth recording, not as a running log. An outcome ends the triage: fixed (with the fix, and its pr or commit so bertha can resolve the issue when it ships), not_a_bug, cant_fix, needs_data (say what's missing) or abandoned. Each field replaces what was there; leave one out to keep it. Markdown is fine.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "triage": { "type": "string", "description": "The triage's id, from start_triage or get_issue (tr_…)." },
                    "found": { "type": "string", "description": "The cause, or what you learned about it." },
                    "tried": { "type": "string", "description": "What you tried, and what didn't work." },
                    "fix": { "type": "string", "description": "The fix, with its commit or PR." },
                    "outcome": { "type": "string", "enum": ["fixed", "not_a_bug", "cant_fix", "needs_data", "abandoned"] },
                    "pr": { "type": ["integer", "string"], "description": "fixed only: the fix's PR, as 196, #196 or its URL. bertha watches it merge and ship." },
                    "commit": { "type": "string", "description": "fixed only, when there's no PR: the fix's commit sha on the main branch." },
                },
                "required": ["triage"],
            },
            "annotations": writes("Record a triage", true),
        }),
        json!({
            "name": "update_issue",
            "description": "Triage an issue. resolve_in_next_release is the usual one after a fix is merged: events from the build running now don't reopen it, events from the next one do. resolve is for a fix that's already deployed. fix_shipped marks a fixed triage's fix deployed, when bertha isn't watching it, and resolves the issue in the release running now. ignore is for noise that can't be fixed. snooze hides it until a time or for a number of events. assign needs assignee. label adds and removes labels (lowercase letters, digits and dashes, at most 10 an issue).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "issue": { "type": "string", "description": ISSUE_REF },
                    "action": { "type": "string", "enum": ["resolve_in_next_release", "resolve", "fix_shipped", "ignore", "snooze", "reopen", "assign", "unassign", "label"] },
                    "until": { "type": "string", "description": "snooze only: an ISO 8601 time, like 2026-10-20T09:00:00Z." },
                    "events": { "type": "integer", "minimum": 1, "description": "snooze only: wake after this many more events." },
                    "assignee": { "type": "string", "description": "assign only: \"me\", or the email or name of someone get_issue lists as assignable." },
                    "add_labels": { "type": "array", "items": { "type": "string" }, "description": "label only: labels to add, like [\"flaky-network\"]." },
                    "remove_labels": { "type": "array", "items": { "type": "string" }, "description": "label only: labels to take off." },
                },
                "required": ["issue", "action"],
            },
            "annotations": writes("Triage an issue", true),
        }),
        json!({
            "name": "merge_issues",
            "description": "Folds issues that are the same error into one, when grouping split them (a different SDK, or a frame that moved). The others' events, counts, tags, users and notes move onto `into`, and the others are deleted. New events like theirs land on `into` too. It can't be undone, so compare the stacks with get_issue first. Only issues in the same project.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "into": { "type": "string", "description": "The issue to keep. Usually the one with the most recent events. Same forms as issue elsewhere." },
                    "issues": { "type": "array", "items": { "type": "string" }, "minItems": 1, "description": "The issues to fold into it, each a link, id or short id." },
                },
                "required": ["into", "issues"],
            },
            "annotations": destructive("Merge issues"),
        }),
    ]
}

fn reports() -> Vec<Value> {
    vec![
        json!({
            "name": "report_problem",
            "description": "Tells bertha's owner that bertha itself got in your way: a tool failed or answered wrongly, data you needed wasn't there, or a description misled you. Not for errors in the apps; those are issues. One report per problem, sent when you hit it. The owner reads it in bertha, with the issue you were on.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "summary": { "type": "string", "maxLength": SUMMARY_LIMIT, "description": "One line: what went wrong, like \"get_issue doesn't say which page the error was on\"." },
                    "details": { "type": "string", "description": "What you were doing, what you got, what you expected and how you worked round it. Markdown is fine." },
                    "tool": { "type": "string", "description": "The bertha tool it was about, like get_issue." },
                    "issue": { "type": "string", "description": "The issue you were working on, if any. Same forms as issue elsewhere." },
                },
                "required": ["summary", "details"],
            },
            "annotations": writes("Report a problem with bertha", false),
        }),
        json!({
            "name": "request_feature",
            "description": "Asks bertha's owner for something bertha doesn't do yet that would have helped you: a tool, an argument, or data a tool could return. Say what you were trying to do and what you'd have done with it. The owner reads it in bertha, with the issue you were on.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "summary": { "type": "string", "maxLength": SUMMARY_LIMIT, "description": "One line: what you'd like, like \"list_events filtered by release\"." },
                    "details": { "type": "string", "description": "What you were trying to do and how this would have helped. Markdown is fine." },
                    "tool": { "type": "string", "description": "The bertha tool it would change, if any." },
                    "issue": { "type": "string", "description": "The issue you were working on, if any. Same forms as issue elsewhere." },
                },
                "required": ["summary", "details"],
            },
            "annotations": writes("Request a feature in bertha", false),
        }),
        json!({
            "name": "list_reports",
            "description": "What agents reported and asked for about bertha itself, in full, newest first, with how each ended. The owner's token reads every report; anyone else's reads their own agents'. Use it in bertha's own checkout to work through them, or to see what became of a report you sent.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "show": { "type": "string", "enum": ["open", "done", "all"], "description": "Default open: the ones nobody has dealt with." },
                    "kind": { "type": "string", "enum": ["problem", "request"], "description": "Only problems, or only requests." },
                    "limit": { "type": "integer", "minimum": 1, "maximum": LIST_MAX, "description": "Default 25." },
                },
            },
            "annotations": read_only("List reports about bertha"),
        }),
        json!({
            "name": "update_report",
            "description": "Owner only. Records how a report about bertha was dealt with, and marks it done: shipped (bertha does it now), deferred (wanted, not yet) or rejected (it won't be done). reopen puts it back in the open list. The agent that sent it reads the outcome with list_reports.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "report": { "type": "string", "description": "The report's id from list_reports, like ar_…" },
                    "outcome": { "type": "string", "enum": ["shipped", "deferred", "rejected", "reopen"] },
                    "note": { "type": "string", "description": "For shipped, what changed and the release it's in. For deferred or rejected, why. Not needed to reopen. Markdown is fine." },
                },
                "required": ["report", "outcome"],
            },
            "annotations": writes("Update a report about bertha", true),
        }),
    ]
}

/// Runs a tool. `None` when there's no tool by that name.
pub async fn call(s: &AppState, v: &Viewer, name: &str, args: &Value) -> Option<Reply> {
    let reply = match name {
        "get_issue" => get_issue(s, v, parse(args)).await,
        "get_event" => get_event(s, v, parse(args)).await,
        "get_trace" => get_trace(s, v, parse(args)).await,
        "search_logs" => search_logs(s, v, parse(args)).await,
        "log_patterns" => log_patterns(s, v, parse(args)).await,
        "list_events" => list_events(s, v, parse(args)).await,
        "list_issues" => list_issues(s, v, parse(args)).await,
        "list_projects" => list_projects(s, v, parse(args)).await,
        "get_release" => get_release(s, v, parse(args)).await,
        "get_monitor" => get_monitor(s, v, parse(args)).await,
        "add_note" => add_note(s, v, parse(args)).await,
        "start_triage" => start_triage(s, v, parse(args)).await,
        "update_triage" => update_triage(s, v, parse(args)).await,
        "update_issue" => update_issue(s, v, parse(args)).await,
        "merge_issues" => merge_issues(s, v, parse(args)).await,
        "report_problem" => report(s, v, AgentReportKind::Problem, parse(args)).await,
        "request_feature" => report(s, v, AgentReportKind::Request, parse(args)).await,
        "list_reports" => list_reports(s, v, parse(args)).await,
        "update_report" => update_report(s, v, parse(args)).await,
        _ => return manage::call(s, v, name, args).await,
    };
    Some(reply)
}

/// The arguments, or (as the tool's answer) what's wrong with them.
pub(super) fn parse<T: DeserializeOwned>(args: &Value) -> Result<T, String> {
    serde_json::from_value(args.clone()).map_err(|e| format!("The arguments don't fit this tool: {e}."))
}

/// Infrastructure failures, said the way the app says them.
pub(super) fn db_error(e: bertha_db::Error) -> String {
    match e {
        bertha_db::Error::Invalid(m) => m,
        bertha_db::Error::Forbidden => "Only the owner can do that. Nothing was changed.".to_owned(),
        other => {
            tracing::error!(error = ?other, "an MCP tool failed");
            "Something went wrong on the server. Try again.".to_owned()
        }
    }
}

async fn issue_id(s: &AppState, v: &Viewer, reference: &str) -> Result<String, String> {
    s.db.find_issue(v, reference).await.map_err(db_error)?.ok_or_else(|| {
        format!(
            "No issue {} in projects you can see. Check the link or short id, or find it with list_issues.",
            reference.trim()
        )
    })
}

pub(super) async fn project_ref(s: &AppState, v: &Viewer, reference: &str) -> Result<Project, String> {
    let projects = s.db.shell(v).await.map_err(db_error)?.projects;
    let r = ref_segment(reference, "projects");
    let found =
        projects.iter().find(|p| p.id.0 == r || p.key.eq_ignore_ascii_case(r) || p.name.eq_ignore_ascii_case(r));
    match found {
        Some(p) => Ok(p.clone()),
        None => {
            let keys: Vec<&str> = projects.iter().map(|p| p.key.as_str()).collect();
            Err(format!("No project {r} that you can see. Yours are: {}.", keys.join(", ")))
        }
    }
}

#[derive(Deserialize)]
struct IssueArgs {
    issue: String,
}

async fn get_issue(s: &AppState, v: &Viewer, args: Result<IssueArgs, String>) -> Reply {
    let id = issue_id(s, v, &args?.issue).await?;
    let detail = s.db.issue_detail(v, &id).await.map_err(db_error)?;
    let detail = detail.ok_or("That issue has no events yet. Try again in a minute.")?;
    let brief = s.db.project_brief(v, &detail.project.id).await.map_err(db_error)?;
    let trace = s.db.event_trace(v, &id, &detail.event.id.0).await.map_err(db_error)?.flatten();
    let logs = s.db.event_logs(v, &id, &detail.event.id.0).await.map_err(db_error)?;
    let around = render::Around { trace: trace.as_ref(), logs: logs.as_ref() };
    Ok(render::issue(&detail, brief.as_deref(), around, &s.config.public_url))
}

#[derive(Deserialize)]
struct EventArgs {
    issue: String,
    event: Option<String>,
}

async fn get_event(s: &AppState, v: &Viewer, args: Result<EventArgs, String>) -> Reply {
    let args = args?;
    let id = issue_id(s, v, &args.issue).await?;
    let at = s.db.event_at(v, &id, &which(args.event.as_deref())).await.map_err(db_error)?;
    let at = at.ok_or(NO_SUCH_EVENT)?;
    let issue = s.db.issue_detail(v, &id).await.map_err(db_error)?.ok_or("That issue has no events yet.")?;
    let trace = s.db.event_trace(v, &id, &at.event.id.0).await.map_err(db_error)?.flatten();
    let logs = s.db.event_logs(v, &id, &at.event.id.0).await.map_err(db_error)?;
    Ok(render::event(
        &at.event,
        &at.cursor,
        &issue.issue.summary,
        &issue.releases,
        &at.related,
        render::Around { trace: trace.as_ref(), logs: logs.as_ref() },
        &s.config.public_url,
    ))
}

const NO_SUCH_EVENT: &str = "That issue has no event with that id. Use \"latest\", \"oldest\" or an id from get_issue.";

fn which(event: Option<&str>) -> EventWhich {
    match event.map(str::trim) {
        None | Some("" | "latest") => EventWhich::Latest,
        Some("oldest") => EventWhich::Oldest,
        Some(other) => EventWhich::Id(EventId(other.to_owned())),
    }
}

async fn get_trace(s: &AppState, v: &Viewer, args: Result<EventArgs, String>) -> Reply {
    let args = args?;
    let id = issue_id(s, v, &args.issue).await?;
    let at = s.db.event_at(v, &id, &which(args.event.as_deref())).await.map_err(db_error)?;
    let event = at.ok_or(NO_SUCH_EVENT)?.event;
    let Some(t) = &event.trace else {
        return Ok(format!(
            "Event `{}` has no trace: the app didn't send a trace id with it. The SDK adds one when the app runs under OpenTelemetry or gets a traceparent header.",
            event.id.0
        ));
    };
    let trace = s.db.event_trace(v, &id, &event.id.0).await.map_err(db_error)?.flatten();
    let Some(trace) = trace else {
        return Ok(format!(
            "Event `{}` is in trace `{}`, but bertha has no spans for it. Its apps don't send traces to bertha's OTLP endpoint, or sent them more than an hour before the event.",
            event.id.0, t.trace_id
        ));
    };
    Ok(render::trace(&trace, &event.id))
}

#[derive(Deserialize)]
struct LogArgs {
    issue: Option<String>,
    event: Option<String>,
    project: Option<String>,
    query: Option<String>,
    level: Option<String>,
    range: Option<String>,
    until: Option<String>,
    pattern: Option<String>,
    limit: Option<usize>,
}

impl LogArgs {
    async fn filter(&self, s: &AppState, v: &Viewer) -> Result<LogFilter, String> {
        let project_ids = match self.project.as_deref() {
            Some(p) if !p.trim().is_empty() => vec![project_ref(s, v, p).await?.id],
            _ => vec![],
        };
        let min_level = match self.level.as_deref() {
            None => LogLevel::Info,
            Some(l) => LogLevel::parse(l).ok_or("level is one of debug, info, warning, error or fatal.")?,
        };
        let range = match self.range.as_deref() {
            None => LogRange::Day,
            Some(r) => LogRange::parse(r).ok_or("range is one of 1h, 24h, 7d or 30d.")?,
        };
        let until = match self.until.as_deref().map(str::trim).filter(|u| !u.is_empty()) {
            None => None,
            Some(u) => {
                Some(IsoDate::from_millis(parse_millis(u).ok_or("until is an ISO date, like 2026-10-22T14:05:00Z.")?))
            }
        };
        Ok(LogFilter {
            project_ids,
            min_level,
            environment: EnvironmentFilter::ANY,
            query: self.query.clone().unwrap_or_default(),
            range,
            until,
            pattern_id: self.pattern.clone().filter(|p| !p.trim().is_empty()),
        })
    }
}

/// Project ids as their keys, for lines that span projects.
async fn project_keys(s: &AppState, v: &Viewer) -> Result<impl Fn(&str) -> String, String> {
    let projects = s.db.shell(v).await.map_err(db_error)?.projects;
    Ok(move |id: &str| projects.iter().find(|p| p.id.0 == id).map_or_else(|| id.to_owned(), |p| p.key.clone()))
}

async fn search_logs(s: &AppState, v: &Viewer, args: Result<LogArgs, String>) -> Reply {
    let args = args?;
    let key = project_keys(s, v).await?;
    if let Some(issue) = &args.issue {
        let id = issue_id(s, v, issue).await?;
        let at = s.db.event_at(v, &id, &which(args.event.as_deref())).await.map_err(db_error)?;
        let event = at.ok_or(NO_SUCH_EVENT)?.event;
        let logs = s.db.event_logs(v, &id, &event.id.0).await.map_err(db_error)?.ok_or(NO_SUCH_EVENT)?;
        return Ok(render::event_logs(&logs, &event.id, &key));
    }
    let filter = args.filter(s, v).await?;
    let limit = args.limit.unwrap_or(LOG_LINES_DEFAULT).clamp(1, LOG_LINES_MAX);
    let list = s.db.list_logs(v, &filter, None).await.map_err(db_error)?;
    Ok(render::logs(&list, limit, &key))
}

async fn log_patterns(s: &AppState, v: &Viewer, args: Result<LogArgs, String>) -> Reply {
    let args = args?;
    let key = project_keys(s, v).await?;
    let filter = args.filter(s, v).await?;
    let list = s.db.log_patterns(v, &filter).await.map_err(db_error)?;
    Ok(render::log_patterns(&list, &key))
}

#[derive(Deserialize)]
struct EventsArgs {
    issue: String,
    limit: Option<u32>,
}

async fn list_events(s: &AppState, v: &Viewer, args: Result<EventsArgs, String>) -> Reply {
    let args = args?;
    let id = issue_id(s, v, &args.issue).await?;
    let limit = args.limit.unwrap_or(EVENTS_DEFAULT).clamp(1, EVENTS_MAX);
    let issue = s.db.issue_detail(v, &id).await.map_err(db_error)?.ok_or("That issue has no events yet.")?;
    let events = s.db.recent_events(v, &id, limit).await.map_err(db_error)?.unwrap_or_default();
    Ok(render::events(&events, issue.cursor.total, &issue.issue.summary))
}

#[derive(Deserialize)]
struct ListArgs {
    project: Option<String>,
    status: Option<String>,
    query: Option<String>,
    level: Option<String>,
    environment: Option<String>,
    assignee: Option<String>,
    sort: Option<String>,
    range: Option<String>,
    limit: Option<usize>,
    #[serde(default)]
    labels: Vec<String>,
    triage: Option<String>,
}

pub(super) fn choice<T>(
    value: Option<&str>,
    field: &str,
    parse: impl Fn(&str) -> Option<T>,
) -> Result<Option<T>, String> {
    match value.map(str::trim).filter(|v| !v.is_empty()) {
        None => Ok(None),
        Some(v) => {
            parse(v).map(Some).ok_or_else(|| format!("{v} isn't a {field} bertha knows. See the tool's schema."))
        }
    }
}

async fn list_issues(s: &AppState, v: &Viewer, args: Result<ListArgs, String>) -> Reply {
    let a = args?;
    let mut filter = IssueFilter::default();
    let mut what = Vec::new();
    if let Some(p) = a.project.as_deref() {
        let project = project_ref(s, v, p).await?;
        what.push(format!("in {}", project.name));
        filter.project_ids = vec![project.id];
    }
    filter.status = match a.status.as_deref().map(str::trim) {
        None | Some("") => StatusFilter::Is(IssueStatus::Unresolved),
        Some("all") => StatusFilter::ANY,
        Some(other) => {
            StatusFilter::Is(choice(Some(other), "status", IssueStatus::parse)?.unwrap_or(IssueStatus::Unresolved))
        }
    };
    if let Some(l) = choice(a.level.as_deref(), "level", Level::parse)? {
        filter.levels = vec![l];
    }
    if let Some(e) = choice(a.environment.as_deref(), "environment", Environment::parse)? {
        filter.environment = EnvironmentFilter::Is(e);
    }
    if let Some(x) = choice(a.assignee.as_deref(), "assignee", AssigneeFilter::parse)? {
        filter.assignee = x;
    }
    if let Some(x) = choice(a.sort.as_deref(), "sort", IssueSort::parse)? {
        filter.sort = x;
    }
    if let Some(x) = choice(a.range.as_deref(), "range", TimeRange::parse)? {
        filter.range = x;
    }
    filter.query = a.query.unwrap_or_default().trim().to_owned();
    if !filter.query.is_empty() {
        what.push(format!("matching \"{}\"", filter.query));
    }
    filter.labels = a.labels.iter().map(|l| l.trim().to_owned()).filter(|l| !l.is_empty()).collect();
    if !filter.labels.is_empty() {
        what.push(format!("labelled {}", filter.labels.join(", ")));
    }
    filter.triage = choice(a.triage.as_deref(), "triage filter", TriageFilter::parse)?;
    match filter.triage {
        Some(TriageFilter::Active) => what.push("being triaged".to_owned()),
        Some(TriageFilter::Never) => what.push("never triaged".to_owned()),
        Some(TriageFilter::FixWaiting) => what.push("with a fix waiting to ship".to_owned()),
        None => {}
    }
    let status = match &filter.status {
        StatusFilter::Is(st) => format!("{st} issues"),
        StatusFilter::All(_) => "issues".to_owned(),
    };
    let what = std::iter::once(status)
        .chain(what)
        .chain([format!("seen in the last {}", render::range(filter.range))])
        .collect::<Vec<_>>()
        .join(" ");
    let limit = a.limit.unwrap_or(LIST_DEFAULT).clamp(1, LIST_MAX);
    let list = s.db.list_issues(v, &filter).await.map_err(db_error)?;
    Ok(render::issue_list(&list, limit, &what, &s.config.public_url))
}

#[derive(Deserialize)]
struct ProjectsArgs {
    range: Option<String>,
}

async fn list_projects(s: &AppState, v: &Viewer, args: Result<ProjectsArgs, String>) -> Reply {
    let range = choice(args?.range.as_deref(), "range", TimeRange::parse)?.unwrap_or(TimeRange::Day);
    let data = s.db.list_projects(v, range).await.map_err(db_error)?;
    let briefed = s.db.briefed_projects(v).await.map_err(db_error)?;
    Ok(render::projects(&data, &briefed))
}

#[derive(Deserialize)]
struct ReleaseArgs {
    release: String,
    project: Option<String>,
}

async fn get_release(s: &AppState, v: &Viewer, args: Result<ReleaseArgs, String>) -> Reply {
    let a = args?;
    let key = ref_segment(&a.release, "releases");
    let base = &s.config.public_url;
    if let Some(d) = s.db.release_detail(v, key).await.map_err(db_error)? {
        return Ok(render::release(&d, base));
    }
    let project = match a.project.as_deref() {
        Some(p) => Some(project_ref(s, v, p).await?),
        None => None,
    };
    let list = s.db.list_releases(v, project.as_ref().map(|p| p.id.0.as_str())).await.map_err(db_error)?;
    let found: Vec<_> = list.releases.iter().filter(|r| r.version == key).collect();
    let mut projects: Vec<_> = found.iter().map(|r| &r.project_id).collect();
    projects.dedup();
    if projects.len() > 1 {
        return Err(format!("More than one project has release {key}. Name the project too."));
    }
    // Newest first, so the latest deploy of that version, whichever environment.
    let Some(r) = found.first() else {
        return Err(format!("No release {key} in projects you can see."));
    };
    let d = s.db.release_detail(v, &r.id.0).await.map_err(db_error)?.ok_or("That release is gone.")?;
    Ok(render::release(&d, base))
}

#[derive(Deserialize)]
struct MonitorArgs {
    monitor: String,
}

async fn get_monitor(s: &AppState, v: &Viewer, args: Result<MonitorArgs, String>) -> Reply {
    let m = monitor_ref(s, v, &args?.monitor).await?;
    let d = s.db.monitor_detail(v, &m.id.0).await.map_err(db_error)?.ok_or("That monitor is gone.")?;
    Ok(render::monitor(&d, &s.config.public_url))
}

/// A monitor from its link, id, name or the URL it checks.
pub(super) async fn monitor_ref(s: &AppState, v: &Viewer, reference: &str) -> Result<Monitor, String> {
    let key = ref_segment(reference, "uptime");
    let mut monitors = s.db.list_monitors(v).await.map_err(db_error)?.monitors;
    let at = monitors.iter().position(|m| m.id.0 == key).or_else(|| {
        monitors
            .iter()
            .position(|m| m.name.eq_ignore_ascii_case(key) || m.url.trim_end_matches('/') == key.trim_end_matches('/'))
    });
    at.map(|i| monitors.swap_remove(i)).ok_or_else(|| format!("No monitor {key} in projects you can see."))
}

#[derive(Deserialize)]
struct NoteArgs {
    issue: String,
    body: String,
}

async fn add_note(s: &AppState, v: &Viewer, args: Result<NoteArgs, String>) -> Reply {
    let a = args?;
    let id = issue_id(s, v, &a.issue).await?;
    match s.db.add_issue_note(v, &id, &a.body).await.map_err(db_error)? {
        Outcome::Ok(issue) => {
            tell(s, std::iter::once(&issue.summary));
            let who = render::by_line(v);
            Ok(format!(
                "Added the note to {} as {who}.\n\n{}",
                issue.summary.short_id,
                render::issue_link(&s.config.public_url, &issue.summary)
            ))
        }
        Outcome::Failed(_, message) => Err(message),
    }
}

#[derive(Deserialize)]
struct ReportArgs {
    summary: String,
    #[serde(default)]
    details: String,
    tool: Option<String>,
    issue: Option<String>,
}

async fn report(s: &AppState, v: &Viewer, kind: AgentReportKind, args: Result<ReportArgs, String>) -> Reply {
    let a = args?;
    let issue = match a.issue.as_deref().map(str::trim) {
        Some(r) if !r.is_empty() => Some(issue_id(s, v, r).await?),
        _ => None,
    };
    let new = NewReport {
        kind,
        summary: &a.summary,
        details: &a.details,
        tool: a.tool.as_deref(),
        issue_id: issue.as_deref(),
        version: env!("CARGO_PKG_VERSION"),
    };
    let made = s.db.add_agent_report(v, &new).await.map_err(db_error)?;
    let what = match kind {
        AgentReportKind::Problem => "the problem",
        AgentReportKind::Request => "the request",
    };
    let on = made.issue.map(|i| format!(", with {}", i.short_id)).unwrap_or_default();
    Ok(format!(
        "Sent {what} to bertha's owner{on}. They read it under Settings → Agents: {}/settings/agents\n\nCarry on with the task; nothing else is needed from you.",
        s.config.public_url
    ))
}

#[derive(Deserialize)]
struct ListReportsArgs {
    show: Option<String>,
    kind: Option<String>,
    limit: Option<usize>,
}

async fn list_reports(s: &AppState, v: &Viewer, args: Result<ListReportsArgs, String>) -> Reply {
    let a = args?;
    let done = match a.show.as_deref().map(str::trim).unwrap_or("open") {
        "open" => Some(false),
        "done" => Some(true),
        "all" => None,
        other => return Err(format!("{other} isn't a value for show. Use open, done or all.")),
    };
    let kind = match a.kind.as_deref().map(str::trim) {
        None | Some("") => None,
        Some("problem") => Some(AgentReportKind::Problem),
        Some("request") => Some(AgentReportKind::Request),
        Some(other) => return Err(format!("{other} isn't a kind of report. Use problem or request.")),
    };
    let all = s.db.agent_reports(v).await.map_err(db_error)?;
    let matched: Vec<_> =
        all.iter().filter(|r| done.is_none_or(|d| r.done == d) && kind.is_none_or(|k| r.kind == k)).collect();
    let limit = a.limit.unwrap_or(LIST_DEFAULT).clamp(1, LIST_MAX);
    let what = match (done, kind) {
        (Some(false), None) => "open ",
        (Some(true), None) => "done ",
        (None, None) => "",
        (Some(false), Some(AgentReportKind::Problem)) => "open problem ",
        (Some(true), Some(AgentReportKind::Problem)) => "done problem ",
        (None, Some(AgentReportKind::Problem)) => "problem ",
        (Some(false), Some(AgentReportKind::Request)) => "open request ",
        (Some(true), Some(AgentReportKind::Request)) => "done request ",
        (None, Some(AgentReportKind::Request)) => "request ",
    };
    let shown = &matched[..matched.len().min(limit)];
    Ok(render::reports(shown, matched.len(), what, &s.config.public_url))
}

#[derive(Deserialize)]
struct UpdateReportArgs {
    report: String,
    outcome: String,
    #[serde(default)]
    note: String,
}

async fn update_report(s: &AppState, v: &Viewer, args: Result<UpdateReportArgs, String>) -> Reply {
    let a = args?;
    let id = a.report.trim();
    let outcome = match a.outcome.trim() {
        "reopen" => None,
        other => Some(
            AgentReportOutcome::parse(other)
                .ok_or_else(|| format!("{other} isn't an outcome. Use shipped, deferred, rejected or reopen."))?,
        ),
    };
    if outcome.is_some() && a.note.trim().is_empty() {
        return Err(
            "Say in note what shipped and in which release, or why it was deferred or rejected. Nothing was changed."
                .to_owned(),
        );
    }
    match s.db.set_agent_report_done(v, id, outcome.is_some(), outcome, &a.note).await.map_err(db_error)? {
        Outcome::Ok(()) => {
            let all = s.db.agent_reports(v).await.map_err(db_error)?;
            let summary = all.iter().find(|r| r.id.0 == id).map(|r| r.summary.as_str()).unwrap_or(id);
            let where_ = format!("{}/settings/agents", s.config.public_url);
            Ok(match outcome {
                Some(o) => format!(
                    "Marked \"{summary}\" done: {}. Whoever sent it reads that with list_reports, and under Settings → Agents: {where_}",
                    render::report_outcome(o).to_lowercase()
                ),
                None => format!("Reopened \"{summary}\". It's back in the open list: {where_}"),
            })
        }
        Outcome::Failed(_, message) => Err(message),
    }
}

#[derive(Deserialize)]
struct UpdateArgs {
    issue: String,
    action: String,
    until: Option<String>,
    events: Option<u32>,
    assignee: Option<String>,
    #[serde(default)]
    add_labels: Vec<String>,
    #[serde(default)]
    remove_labels: Vec<String>,
}

async fn update_issue(s: &AppState, v: &Viewer, args: Result<UpdateArgs, String>) -> Reply {
    let a = args?;
    let id = issue_id(s, v, &a.issue).await?;
    let change = match a.action.trim() {
        "resolve_in_next_release" => IssueChange::Resolve { in_next_release: Some(true) },
        "resolve" => IssueChange::Resolve { in_next_release: None },
        "fix_shipped" => IssueChange::FixShipped,
        "ignore" => IssueChange::Ignore,
        "reopen" => IssueChange::Reopen,
        "unassign" => IssueChange::Assign { person_id: None },
        "label" => {
            if a.add_labels.is_empty() && a.remove_labels.is_empty() {
                return Err("Say which labels to add or remove, with add_labels or remove_labels.".to_owned());
            }
            IssueChange::Label { add: a.add_labels.clone(), remove: a.remove_labels.clone() }
        }
        "snooze" => IssueChange::Snooze { snooze: snooze(&a, s.db.now())? },
        "assign" => {
            let who = a.assignee.as_deref().map(str::trim).filter(|w| !w.is_empty());
            let who = who.ok_or("Say who to assign it to: \"me\", or an email or name from get_issue.")?;
            IssueChange::Assign { person_id: Some(assignee(s, v, &id, who).await?) }
        }
        other => {
            return Err(format!(
                "{other} isn't an action. Use resolve_in_next_release, resolve, fix_shipped, ignore, snooze, reopen, assign, unassign or label."
            ));
        }
    };
    let changed = match s.db.update_issues(v, std::slice::from_ref(&id), &change, None).await.map_err(db_error)? {
        Outcome::Ok(changed) => changed,
        Outcome::Failed(_, message) => return Err(message),
    };
    tell(s, changed.iter());
    if let IssueChange::Assign { person_id: Some(to) } = &change
        && *to != v.member().id
    {
        tell_assignee(s, &v.member().name, &to.0, &changed).await;
    }
    let Some(issue) = changed.first() else { return Err("That issue is gone.".to_owned()) };
    let assignee = issue.assignee.as_ref().map_or("nobody".to_owned(), |p| p.name.clone());
    if let IssueChange::Label { .. } = change {
        let labels = if issue.labels.is_empty() { "no labels".to_owned() } else { issue.labels.join(", ") };
        return Ok(format!("{} has {labels}.\n\n{}", issue.short_id, render::issue_link(&s.config.public_url, issue)));
    }
    if let IssueChange::FixShipped = change {
        return Ok(format!(
            "{}\n\n{}",
            fix_shipped(s, v, issue).await?,
            render::issue_link(&s.config.public_url, issue)
        ));
    }
    let next = match change {
        IssueChange::Resolve { in_next_release: Some(true) } => {
            " Events from the release running now won't reopen it; events from the next one will."
        }
        _ => "",
    };
    Ok(format!(
        "{} is {}, assigned to {assignee}.{next}\n\n{}",
        issue.short_id,
        render::status(issue),
        render::issue_link(&s.config.public_url, issue)
    ))
}

#[derive(Deserialize)]
struct StartTriageArgs {
    issue: String,
    #[serde(default)]
    take_over: bool,
}

async fn start_triage(s: &AppState, v: &Viewer, args: Result<StartTriageArgs, String>) -> Reply {
    let a = args?;
    let id = issue_id(s, v, &a.issue).await?;
    let change = match s.db.start_triage(v, &id, a.take_over).await.map_err(db_error)? {
        Outcome::Ok(change) => change,
        Outcome::Failed(_, message) => return Err(message),
    };
    tell(s, std::iter::once(&change.issue));
    let t = &change.triage;
    Ok(format!(
        "{}\nIt's yours. When you have something worth recording, update_triage with triage `{}`: found, tried, fix, and an outcome when you're done.",
        render::triage(t, &change.issue, &s.config.public_url),
        t.id.0
    ))
}

#[derive(Deserialize)]
struct UpdateTriageArgs {
    triage: String,
    found: Option<String>,
    tried: Option<String>,
    fix: Option<String>,
    outcome: Option<String>,
    pr: Option<Value>,
    commit: Option<String>,
}

async fn update_triage(s: &AppState, v: &Viewer, args: Result<UpdateTriageArgs, String>) -> Reply {
    let a = args?;
    let id = ref_segment(&a.triage, "triages").to_owned();
    let outcome = choice(a.outcome.as_deref(), "triage outcome", TriageOutcome::parse)?;
    if (a.pr.is_some() || a.commit.is_some()) && outcome != Some(TriageOutcome::Fixed) {
        return Err("pr and commit go with outcome fixed. Nothing was changed.".to_owned());
    }
    let pr = match &a.pr {
        None => None,
        Some(given) => Some(pr_number(s, v, &id, given).await?),
    };
    let commit = a.commit.as_deref().map(str::trim).filter(|c| !c.is_empty()).map(str::to_owned);
    let input = TriageInput { found: a.found, tried: a.tried, fix: a.fix, outcome, pr, commit };
    if input == TriageInput::default() {
        return Err("Say what to record: found, tried, fix or outcome. Nothing was changed.".to_owned());
    }
    let change = match s.db.update_triage(v, &id, &input).await.map_err(db_error)? {
        Outcome::Ok(change) => change,
        Outcome::Failed(_, message) => return Err(message),
    };
    tell(s, std::iter::once(&change.issue));
    let next = match (&change.triage.outcome, &change.triage.watch) {
        (Some(TriageOutcome::Fixed), Some(w)) => {
            let next = render::watch_next(w, &change.issue);
            if next.is_empty() { next } else { format!("\n{next}") }
        }
        (Some(_), _) => String::new(),
        (None, _) => "\nIt's still yours. An outcome ends it.".to_owned(),
    };
    Ok(format!("{}{next}", render::triage(&change.triage, &change.issue, &s.config.public_url)))
}

/// A PR as given: a number, `#196`, or its URL on the triage's project's repo.
async fn pr_number(s: &AppState, v: &Viewer, triage_id: &str, given: &Value) -> Result<u32, String> {
    let text = match given {
        Value::Number(n) => n.to_string(),
        Value::String(t) => t.clone(),
        _ => return Err("Give pr as a number like 196, or the PR's URL. Nothing was changed.".to_owned()),
    };
    let repo = s.db.triage_repo(v, triage_id).await.map_err(db_error)?;
    let repo = repo.as_deref().and_then(github_repo);
    parse_pr(&text, repo.as_ref()).ok_or_else(|| match repo {
        Some(r) if text.contains("://") => {
            format!(
                "{} isn't a PR on {}. Give its number, or a URL on that repo. Nothing was changed.",
                text.trim(),
                r.path()
            )
        }
        _ => format!("\"{}\" isn't a PR. Give its number, like 196. Nothing was changed.", text.trim()),
    })
}

/// "Marked the fix shipped in v116 and resolved BEAU2-5."
async fn fix_shipped(s: &AppState, v: &Viewer, issue: &IssueSummary) -> Reply {
    let detail = s.db.issue_detail(v, &issue.id.0).await.map_err(db_error)?;
    let release = detail
        .as_ref()
        .and_then(|d| d.issue.triages.iter().find_map(|t| t.watch.as_ref()))
        .and_then(|w| w.release.clone());
    let release = release.map(|r| format!(" in {r}")).unwrap_or_default();
    Ok(format!(
        "Marked the fix shipped{release} and resolved {}. Events from older releases won't reopen it; events from this one or later will.",
        issue.short_id
    ))
}

#[derive(Deserialize)]
struct MergeArgs {
    into: String,
    issues: Vec<String>,
}

async fn merge_issues(s: &AppState, v: &Viewer, args: Result<MergeArgs, String>) -> Reply {
    let a = args?;
    let target = issue_id(s, v, &a.into).await?;
    let mut sources = Vec::with_capacity(a.issues.len());
    for reference in &a.issues {
        let id = issue_id(s, v, reference).await?;
        if id == target {
            return Err(format!("{reference} is the issue you're merging into. Nothing was merged."));
        }
        sources.push(id);
    }
    if sources.is_empty() {
        return Err("Name at least one issue to merge into it. Nothing was merged.".to_owned());
    }
    let issue = match s.db.merge_issues(v, &target, &sources).await.map_err(db_error)? {
        Outcome::Ok(issue) => issue,
        Outcome::Failed(_, message) => return Err(message),
    };
    // The sources are gone; open lists drop them when they reload.
    s.live.send(LiveEvent::IssuesChanged {
        project_id: issue.summary.project_id.clone(),
        issue_ids: sources.iter().cloned().map(IssueId).chain([issue.summary.id.clone()]).collect(),
    });
    let merged = a.issues.iter().map(|r| ref_segment(r, "issues")).collect::<Vec<_>>().join(", ");
    Ok(format!(
        "Merged {merged} into {}, which now has {} events. New events like theirs land on it.\n\n{}",
        issue.summary.short_id,
        issue.summary.event_count,
        render::issue_link(&s.config.public_url, &issue.summary)
    ))
}

fn snooze(a: &UpdateArgs, now: i64) -> Result<Snooze, String> {
    match (a.until.as_deref().map(str::trim), a.events) {
        (Some(until), None) => {
            let at = parse_millis(until)
                .ok_or_else(|| format!("{until} isn't an ISO 8601 time, like 2026-10-20T09:00:00Z."))?;
            if at <= now {
                return Err("That time has passed. Snooze until a time still to come.".to_owned());
            }
            Ok(Snooze::Until { until: IsoDate::from_millis(at) })
        }
        (None, Some(n)) if n >= 1 => Ok(Snooze::Events { total: n, remaining: n }),
        _ => Err("Snooze takes either until (a time) or events (a number), not both or neither.".to_owned()),
    }
}

/// Who `who` means among the people this issue can be assigned to.
async fn assignee(s: &AppState, v: &Viewer, issue_id: &str, who: &str) -> Result<MemberId, String> {
    if who.eq_ignore_ascii_case("me") {
        return Ok(v.member().id.clone());
    }
    let detail = s.db.issue_detail(v, issue_id).await.map_err(db_error)?.ok_or("That issue has no events yet.")?;
    let found =
        detail.assignable.iter().find(|p| p.email.eq_ignore_ascii_case(who) || p.name.eq_ignore_ascii_case(who));
    match found {
        Some(p) => Ok(p.id.clone()),
        None => {
            let people: Vec<String> = detail.assignable.iter().map(|p| format!("{} ({})", p.name, p.email)).collect();
            Err(format!("{who} can't be assigned this issue. Who can: {}.", people.join(", ")))
        }
    }
}
