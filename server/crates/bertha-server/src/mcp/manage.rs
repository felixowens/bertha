//! The tools an agent sets bertha up with: projects, uptime monitors and alert rules,
//! and the reads that go with them. Each write is checked like the app's, and all of
//! them are the owner's alone, so a collaborator's token gets the refusal the app gives.
//! What stays in the app: rotating a key, deleting anything, where alerts are sent, the
//! team and tokens.

use bertha_core::api::{AlertRuleInput, CreateProjectInput, MonitorInput, Outcome, ProjectInput};
use bertha_core::domain::{
    AlertDestination, AlertRule, AlertTrigger, Environment, LogLevel, LogMatch, Monitor, MonitorState, ProjectIds,
    ProjectLogSettings, Runtime, Spike, TimeRange,
};
use bertha_core::filters::ProjectFilters;
use bertha_core::ids::DestinationId;
use bertha_core::pages::AlertsData;
use bertha_db::Viewer;
use serde::Deserialize;
use serde_json::{Value, json};

use super::render;
use super::tools::{Reply, choice, db_error, monitor_ref, parse, project_ref, read_only, writes};
use crate::app::AppState;
use crate::routes::mutations::{check_monitor_now, save_monitor_checked};

const RELEASES_DEFAULT: usize = 25;
const RELEASES_MAX: usize = 100;
/// What the app's forms start a new monitor and a new rule with.
const INTERVAL_DEFAULT: u32 = 60;
const SPIKE_DEFAULT: Spike = Spike { events: 100, within_minutes: 10 };
const LOG_MATCH_LINES: u32 = 5;
const LOG_MATCH_MINUTES: u32 = 30;

const PROJECT_REF: &str = "The project: its key (like KILN), name, id or bertha link.";
const MONITOR_REF: &str = "The monitor: a bertha link to it, its id, its name or the URL it checks.";
const RUNTIMES: &str = "Where the app's code runs: any of browser, server and edge. It picks the setup snippets.";
const ENVIRONMENTS: [&str; 3] = ["production", "staging", "development"];

pub fn list() -> Vec<Value> {
    let triggers: Vec<&str> = AlertTrigger::ALL.iter().map(|t| t.as_str()).collect();
    vec![
        json!({
            "name": "get_overview",
            "description": "How the apps are doing, in one answer: events, new issues, regressions and uptime against the range before, monitors that are down or degraded, the issues that need attention (new, regressed or spiking), recent deploys, and every project's health. Start here when asked how things are, or what needs looking at.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "project": { "type": "string", "description": "Only this project: its key, name, id or link. Default every project you can see." },
                    "range": { "type": "string", "enum": ["24h", "7d", "30d"], "description": "Default 24h." },
                },
            },
            "annotations": read_only("Get the overview"),
        }),
        json!({
            "name": "get_project",
            "description": "One project in full: its details, brief, whether bertha has heard from the app yet (and by what: an event, a heartbeat, logs), the release running now, source maps, whether fixes are watched, what it keeps of its logs, its monitors, and its ingest key with the snippets that install the SDK. Use it to connect an app, and to check afterwards that it connected.",
            "inputSchema": {
                "type": "object",
                "properties": { "project": { "type": "string", "description": PROJECT_REF } },
                "required": ["project"],
            },
            "annotations": read_only("Get a project"),
        }),
        json!({
            "name": "create_project",
            "description": "Creates a project for an app bertha doesn't track yet, and answers with its ingest key and the snippets that install the SDK. Check list_projects first: one app is one project, across its environments. Owner only. Afterwards: install the SDK in the app, get_project to see that it connected, update_project to write its brief, and save_monitor to watch its site.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "name": { "type": "string", "description": "What people call the app, like \"Kiln & Clay\"." },
                    "runtimes": { "type": "array", "items": { "type": "string", "enum": ["browser", "server", "edge"] }, "minItems": 1, "description": RUNTIMES },
                    "key": { "type": "string", "description": "The prefix of its issue ids, like KILN: 2 to 6 capital letters or digits, starting with a letter. It can't change later. Default: made from the name." },
                    "client": { "type": "string", "description": "Who the app is for, if it's client work." },
                    "url": { "type": "string", "description": "The app's site, like https://kilnandclay.example." },
                    "repo_url": { "type": "string", "description": "Where its code lives, like https://github.com/owner/name. Commits link into it, and bertha watches fixes there." },
                    "environments": { "type": "array", "items": { "type": "string", "enum": ENVIRONMENTS }, "description": "Default production only." },
                },
                "required": ["name", "runtimes"],
            },
            "annotations": writes("Create a project", false),
        }),
        json!({
            "name": "update_project",
            "description": "Changes a project's details. Only what you give changes; an empty string clears client, url, repo_url or brief. The brief is what anyone triaging the project should know before they start (the stack, how to run it, known noise): get_issue shows it with every issue, so write it once you know the app. The key can't change. Owner only.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "project": { "type": "string", "description": PROJECT_REF },
                    "name": { "type": "string" },
                    "client": { "type": "string" },
                    "url": { "type": "string", "description": "The app's site." },
                    "repo_url": { "type": "string", "description": "Where its code lives, starting with https://." },
                    "runtimes": { "type": "array", "items": { "type": "string", "enum": ["browser", "server", "edge"] }, "minItems": 1, "description": RUNTIMES },
                    "environments": { "type": "array", "items": { "type": "string", "enum": ENVIRONMENTS } },
                    "brief": { "type": "string", "description": "Markdown, up to 4000 characters. It replaces the brief that was there." },
                    "watch_fixes": { "type": "boolean", "description": "Whether bertha follows fixes on GitHub and resolves issues when they ship." },
                    "log_level": { "type": "string", "enum": ["debug", "info", "warning", "error", "fatal"], "description": "Keep log lines at this level and up." },
                    "log_retention_days": { "type": "integer", "minimum": 1, "maximum": 90, "description": "Keep log lines this many days." },
                    "filter_automated_browsers": { "type": "boolean", "description": "Drop events from browsers driven by a script (navigator.webdriver) or headless by their user agent, as they arrive. On unless turned off." },
                    "filter_crawlers": { "type": "boolean", "description": "Drop browser events whose user agent is a search, preview or SEO crawler's. On unless turned off." },
                    "filter_injected_code": { "type": "boolean", "description": "Drop errors thrown wholly inside code the page didn't load: a browser extension's, or a script an in-app browser injects. On unless turned off." },
                },
                "required": ["project"],
            },
            "annotations": writes("Change a project", true),
        }),
        json!({
            "name": "list_releases",
            "description": "Deploys, newest first, one line each: version, environment, when, commit, and the issues each brought or brought back. Use it to see what went out around the time something broke, then get_release for one.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "project": { "type": "string", "description": "Only this project: its key, name, id or link. Default every project you can see." },
                    "limit": { "type": "integer", "minimum": 1, "maximum": RELEASES_MAX, "description": "Default 25." },
                },
            },
            "annotations": read_only("List releases"),
        }),
        json!({
            "name": "list_monitors",
            "description": "Every uptime monitor you can see, by project: what it checks, how often, its state and since when, and its uptime over 30 days. get_monitor reads one with its incidents and checks.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "project": { "type": "string", "description": "Only this project: its key, name, id or link." },
                },
            },
            "annotations": read_only("List monitors"),
        }),
        json!({
            "name": "save_monitor",
            "description": "Adds an uptime monitor, or changes one. Without monitor it adds one: give project, name and url. With monitor it changes that one, and only what you give. bertha checks the URL first when it's new, moved or unpaused, and saves nothing if that check fails. Pause a monitor to stop its checks and alerts; deleting one is done in the app. Owner only.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "monitor": { "type": "string", "description": "The monitor to change: a bertha link to it, its id, its name or the URL it checks. Leave out to add one." },
                    "project": { "type": "string", "description": PROJECT_REF },
                    "name": { "type": "string", "description": "What it watches, like \"Checkout\"." },
                    "url": { "type": "string", "description": "The full URL to request, like https://kilnandclay.example/health. A 2xx answer is up." },
                    "interval_seconds": { "type": "integer", "enum": [60, 300, 900], "description": "Default 60." },
                    "paused": { "type": "boolean" },
                },
            },
            "annotations": json!({ "title": "Save a monitor", "readOnlyHint": false, "destructiveHint": false, "idempotentHint": false, "openWorldHint": true }),
        }),
        json!({
            "name": "check_monitor",
            "description": "Runs one check of a monitor now and answers with the result. Use it after a fix or a deploy, instead of waiting for the next scheduled check. It counts like any other check: it can open or close an incident.",
            "inputSchema": {
                "type": "object",
                "properties": { "monitor": { "type": "string", "description": MONITOR_REF } },
                "required": ["monitor"],
            },
            "annotations": json!({ "title": "Check a monitor now", "readOnlyHint": false, "destructiveHint": false, "idempotentHint": false, "openWorldHint": true }),
        }),
        json!({
            "name": "get_alerts",
            "description": "The alert rules (what triggers each, for which projects and environments, where it's sent, when it last fired), the destinations alerts can go to, and the last alerts bertha tried to send with any that failed. Use it to see whether a project is covered, or why an alert didn't arrive. Owner only.",
            "inputSchema": { "type": "object", "properties": {} },
            "annotations": read_only("Get the alerts"),
        }),
        json!({
            "name": "save_alert_rule",
            "description": "Adds an alert rule, or changes one. Without rule it adds one: give name, triggers and destinations. With rule it changes that one, and only what you give. A rule for every project already covers a new project, so read get_alerts first. Destinations are the ones get_alerts lists; adding a new address or webhook is done in the app. Turn a rule off with enabled false; deleting one is done in the app. Owner only.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "rule": { "type": "string", "description": "The rule to change: its id or name, from get_alerts. Leave out to add one." },
                    "name": { "type": "string" },
                    "triggers": { "type": "array", "items": { "type": "string", "enum": triggers }, "minItems": 1, "description": "spike needs spike_events and spike_minutes; log_match takes the log_ arguments." },
                    "projects": { "type": "array", "items": { "type": "string" }, "description": "Project keys, names or ids, or [\"all\"] for every project, including ones added later. Default all." },
                    "environments": { "type": "array", "items": { "type": "string", "enum": ENVIRONMENTS }, "description": "Empty for every environment. Default production." },
                    "destinations": { "type": "array", "items": { "type": "string" }, "minItems": 1, "description": "Each a destination's id, email address or webhook label." },
                    "spike_events": { "type": "integer", "minimum": 2, "description": "spike: this many events of one issue. Default 100." },
                    "spike_minutes": { "type": "integer", "minimum": 1, "maximum": 1440, "description": "spike: within this many minutes. Default 10." },
                    "log_query": { "type": "string", "description": "log_match: the search lines must match, as in search_logs. Empty for any line at the level." },
                    "log_level": { "type": "string", "enum": ["debug", "info", "warning", "error", "fatal"], "description": "log_match: lines at this level and up. Default warning." },
                    "log_count": { "type": "integer", "minimum": 1, "description": "log_match: this many lines. Default 5." },
                    "log_minutes": { "type": "integer", "minimum": 1, "maximum": 1440, "description": "log_match: within this many minutes. Default 30." },
                    "enabled": { "type": "boolean", "description": "Default true." },
                },
            },
            "annotations": writes("Save an alert rule", false),
        }),
    ]
}

/// Runs one of these tools. `None` when there's no tool by that name.
pub async fn call(s: &AppState, v: &Viewer, name: &str, args: &Value) -> Option<Reply> {
    let reply = match name {
        "get_overview" => get_overview(s, v, parse(args)).await,
        "get_project" => get_project(s, v, parse(args)).await,
        "create_project" => create_project(s, v, parse(args)).await,
        "update_project" => update_project(s, v, parse(args)).await,
        "list_releases" => list_releases(s, v, parse(args)).await,
        "list_monitors" => list_monitors(s, v, parse(args)).await,
        "save_monitor" => save_monitor(s, v, parse(args)).await,
        "check_monitor" => check_monitor(s, v, parse(args)).await,
        "get_alerts" => get_alerts(s, v).await,
        "save_alert_rule" => save_alert_rule(s, v, parse(args)).await,
        _ => return None,
    };
    Some(reply)
}

/// Each of `values` as a `T`, or which one bertha doesn't know.
fn choices<T>(values: &[String], field: &str, parse: impl Fn(&str) -> Option<T>) -> Result<Vec<T>, String> {
    let mut all = Vec::with_capacity(values.len());
    for value in values {
        all.extend(choice(Some(value), field, &parse)?);
    }
    Ok(all)
}

#[derive(Deserialize)]
struct OverviewArgs {
    project: Option<String>,
    range: Option<String>,
}

async fn get_overview(s: &AppState, v: &Viewer, args: Result<OverviewArgs, String>) -> Reply {
    let a = args?;
    let range = choice(a.range.as_deref(), "range", TimeRange::parse)?.unwrap_or(TimeRange::Day);
    let project = match a.project.as_deref().map(str::trim).filter(|p| !p.is_empty()) {
        Some(p) => Some(project_ref(s, v, p).await?),
        None => None,
    };
    let id = project.as_ref().map(|p| p.id.0.as_str());
    let data = s.db.overview(v, range, id).await.map_err(db_error)?.ok_or("That project is gone.")?;
    Ok(render::overview(&data, &s.config.public_url))
}

#[derive(Deserialize)]
struct ProjectArgs {
    project: String,
}

async fn get_project(s: &AppState, v: &Viewer, args: Result<ProjectArgs, String>) -> Reply {
    let project = project_ref(s, v, &args?.project).await?;
    let settings = s.db.project_settings(v, &project.id.0).await.map_err(db_error)?.ok_or("That project is gone.")?;
    Ok(render::project(&settings, &s.config.public_url, true))
}

#[derive(Deserialize)]
struct CreateArgs {
    name: String,
    #[serde(default)]
    runtimes: Vec<String>,
    key: Option<String>,
    client: Option<String>,
    url: Option<String>,
    repo_url: Option<String>,
    #[serde(default)]
    environments: Vec<String>,
}

async fn create_project(s: &AppState, v: &Viewer, args: Result<CreateArgs, String>) -> Reply {
    let a = args?;
    let input = CreateProjectInput {
        name: a.name,
        client: a.client,
        url: a.url,
        repo_url: a.repo_url,
        runtimes: choices(&a.runtimes, "runtime", Runtime::parse)?,
        environments: choices(&a.environments, "environment", Environment::parse)?,
        key: a.key,
    };
    let created = match s.db.create_project(v, &input).await.map_err(db_error)? {
        Outcome::Ok(created) => created,
        Outcome::Failed(_, message) => return Err(format!("{message} Nothing was created.")),
    };
    // Read back as the owner now sees it: the token's scope was resolved before it existed.
    Ok(render::created_project(&created, &s.config.public_url))
}

#[derive(Deserialize)]
struct UpdateProjectArgs {
    project: String,
    name: Option<String>,
    client: Option<String>,
    url: Option<String>,
    repo_url: Option<String>,
    runtimes: Option<Vec<String>>,
    environments: Option<Vec<String>>,
    brief: Option<String>,
    watch_fixes: Option<bool>,
    log_level: Option<String>,
    log_retention_days: Option<u32>,
    filter_automated_browsers: Option<bool>,
    filter_crawlers: Option<bool>,
    filter_injected_code: Option<bool>,
}

async fn update_project(s: &AppState, v: &Viewer, args: Result<UpdateProjectArgs, String>) -> Reply {
    let a = args?;
    let project = project_ref(s, v, &a.project).await?;
    let id = project.id.0.clone();
    let now = s.db.project_settings(v, &id).await.map_err(db_error)?.ok_or("That project is gone.")?;

    let mut changed = Vec::new();
    let mut note = |given: bool, what: &'static str| {
        if given {
            changed.push(what);
        }
    };
    note(a.name.is_some(), "name");
    note(a.client.is_some(), "client");
    note(a.url.is_some(), "site");
    note(a.repo_url.is_some(), "repo");
    note(a.runtimes.is_some(), "runtimes");
    note(a.environments.is_some(), "environments");
    note(a.brief.is_some(), "brief");
    note(a.watch_fixes.is_some(), "fix watching");
    note(a.log_level.is_some() || a.log_retention_days.is_some(), "logs");
    let filters = [a.filter_automated_browsers, a.filter_crawlers, a.filter_injected_code];
    note(filters.iter().any(Option::is_some), "filters");
    if changed.is_empty() {
        return Err("Say what to change: name, client, url, repo_url, runtimes, environments, brief, watch_fixes, log_level, log_retention_days or a filter. Nothing was changed.".to_owned());
    }

    let logs = match (choice(a.log_level.as_deref(), "log level", LogLevel::parse)?, a.log_retention_days) {
        (None, None) => None,
        (level, days) => Some(ProjectLogSettings {
            min_level: level.unwrap_or(now.logs.min_level),
            retention_days: days.unwrap_or(now.logs.retention_days),
        }),
    };
    let input = ProjectInput {
        name: a.name.unwrap_or(now.project.name),
        client: a.client.or(now.project.client),
        url: a.url.or(now.project.url),
        repo_url: a.repo_url.or(now.project.repo_url),
        runtimes: match &a.runtimes {
            Some(r) => choices(r, "runtime", Runtime::parse)?,
            None => now.project.runtimes,
        },
        environments: match &a.environments {
            Some(e) => choices(e, "environment", Environment::parse)?,
            None => now.project.environments,
        },
        brief: a.brief.or(now.brief),
        watch_fixes: a.watch_fixes,
        logs,
        filters: filters.iter().any(Option::is_some).then(|| ProjectFilters {
            automated_browser: a.filter_automated_browsers.unwrap_or(now.filters.automated_browser),
            crawler: a.filter_crawlers.unwrap_or(now.filters.crawler),
            injected_code: a.filter_injected_code.unwrap_or(now.filters.injected_code),
        }),
    };
    match s.db.update_project(v, &id, &input).await.map_err(db_error)? {
        Some(Outcome::Ok(_)) => {}
        Some(Outcome::Failed(_, message)) => return Err(message),
        None => return Err("That project is gone. Nothing was changed.".to_owned()),
    }
    let saved = s.db.project_settings(v, &id).await.map_err(db_error)?.ok_or("That project is gone.")?;
    Ok(format!(
        "Saved {}: changed its {}.\n\n{}",
        saved.project.name,
        changed.join(", "),
        render::project(&saved, &s.config.public_url, false)
    ))
}

#[derive(Deserialize)]
struct ReleasesArgs {
    project: Option<String>,
    limit: Option<usize>,
}

async fn list_releases(s: &AppState, v: &Viewer, args: Result<ReleasesArgs, String>) -> Reply {
    let a = args?;
    let project = match a.project.as_deref().map(str::trim).filter(|p| !p.is_empty()) {
        Some(p) => Some(project_ref(s, v, p).await?),
        None => None,
    };
    let list = s.db.list_releases(v, project.as_ref().map(|p| p.id.0.as_str())).await.map_err(db_error)?;
    let limit = a.limit.unwrap_or(RELEASES_DEFAULT).clamp(1, RELEASES_MAX);
    Ok(render::releases(&list, project.as_ref(), limit))
}

#[derive(Deserialize)]
struct MonitorsArgs {
    project: Option<String>,
}

async fn list_monitors(s: &AppState, v: &Viewer, args: Result<MonitorsArgs, String>) -> Reply {
    let a = args?;
    let mut data = s.db.list_monitors(v).await.map_err(db_error)?;
    if let Some(p) = a.project.as_deref().map(str::trim).filter(|p| !p.is_empty()) {
        let project = project_ref(s, v, p).await?;
        data.monitors.retain(|m| m.project_id == project.id);
        data.projects.retain(|p| p.id == project.id);
    }
    Ok(render::monitors(&data, &s.config.public_url))
}

#[derive(Deserialize)]
struct SaveMonitorArgs {
    monitor: Option<String>,
    project: Option<String>,
    name: Option<String>,
    url: Option<String>,
    interval_seconds: Option<u32>,
    paused: Option<bool>,
}

async fn save_monitor(s: &AppState, v: &Viewer, args: Result<SaveMonitorArgs, String>) -> Reply {
    let a = args?;
    if !v.is_owner() {
        return Err("Only the owner can change monitors. Nothing was saved.".to_owned());
    }
    let existing: Option<Monitor> = match a.monitor.as_deref().map(str::trim).filter(|m| !m.is_empty()) {
        Some(m) => Some(monitor_ref(s, v, m).await?),
        None => None,
    };
    let project_id = match (a.project.as_deref().map(str::trim).filter(|p| !p.is_empty()), &existing) {
        (Some(p), _) => project_ref(s, v, p).await?.id,
        (None, Some(m)) => m.project_id.clone(),
        (None, None) => return Err("A new monitor needs project, name and url. Nothing was saved.".to_owned()),
    };
    let (Some(name), Some(url)) = (
        a.name.or_else(|| existing.as_ref().map(|m| m.name.clone())),
        a.url.or_else(|| existing.as_ref().map(|m| m.url.clone())),
    ) else {
        return Err("A new monitor needs project, name and url. Nothing was saved.".to_owned());
    };
    let input = MonitorInput {
        id: existing.as_ref().map(|m| m.id.clone()),
        project_id,
        name,
        url,
        interval_seconds: a
            .interval_seconds
            .or_else(|| existing.as_ref().map(|m| m.interval_seconds))
            .unwrap_or(INTERVAL_DEFAULT),
        paused: a.paused.unwrap_or_else(|| existing.as_ref().is_some_and(|m| m.state == MonitorState::Paused)),
    };
    let saved = match save_monitor_checked(s, v, &input).await.map_err(db_error)? {
        Outcome::Ok(m) => m,
        Outcome::Failed(_, message) => return Err(format!("{message} Nothing was saved.")),
    };
    let did = if existing.is_some() { "Saved" } else { "Added" };
    Ok(format!(
        "{did} the monitor.\n\n- {}\n- Checked every {}\n- {}/uptime/{}",
        render::monitor_line(&saved),
        render::every(saved.interval_seconds),
        s.config.public_url,
        saved.id.0
    ))
}

#[derive(Deserialize)]
struct MonitorArgs {
    monitor: String,
}

async fn check_monitor(s: &AppState, v: &Viewer, args: Result<MonitorArgs, String>) -> Reply {
    let m = monitor_ref(s, v, &args?.monitor).await?;
    let check = check_monitor_now(s, v, &m.id.0).await.map_err(db_error)?.ok_or("That monitor is gone.")?;
    // Its state after the check: one failure doesn't make it down.
    let after = s.db.monitor_detail(v, &m.id.0).await.map_err(db_error)?.map_or(m, |d| d.monitor);
    Ok(format!(
        "Checked {} now: {}\n\n- {}\n- {}/uptime/{}",
        after.name,
        render::check_line(&check),
        render::monitor_line(&after),
        s.config.public_url,
        after.id.0
    ))
}

async fn get_alerts(s: &AppState, v: &Viewer) -> Reply {
    if !v.is_owner() {
        return Err("Only the owner can see alerts.".to_owned());
    }
    let data = s.db.alerts(v).await.map_err(db_error)?;
    Ok(render::alerts(&data, &s.config.public_url))
}

#[derive(Deserialize)]
struct RuleArgs {
    rule: Option<String>,
    name: Option<String>,
    triggers: Option<Vec<String>>,
    projects: Option<Vec<String>>,
    environments: Option<Vec<String>>,
    destinations: Option<Vec<String>>,
    spike_events: Option<u32>,
    spike_minutes: Option<u32>,
    log_query: Option<String>,
    log_level: Option<String>,
    log_count: Option<u32>,
    log_minutes: Option<u32>,
    enabled: Option<bool>,
}

async fn save_alert_rule(s: &AppState, v: &Viewer, args: Result<RuleArgs, String>) -> Reply {
    let a = args?;
    if !v.is_owner() {
        return Err("Only the owner can change alerts. Nothing was saved.".to_owned());
    }
    let data = s.db.alerts(v).await.map_err(db_error)?;
    let existing = match a.rule.as_deref().map(str::trim).filter(|r| !r.is_empty()) {
        Some(r) => Some(rule_ref(&data, r)?),
        None => None,
    };
    let needs = "A new rule needs name, triggers and destinations. Nothing was saved.";

    let triggers = match (&a.triggers, existing) {
        (Some(t), _) => choices(t, "trigger", AlertTrigger::parse)?,
        (None, Some(r)) => r.triggers.clone(),
        (None, None) => return Err(needs.to_owned()),
    };
    let project_ids = match (&a.projects, existing) {
        (Some(p), _) if p.iter().any(|p| p.trim().eq_ignore_ascii_case("all")) => ProjectIds::All,
        (Some(p), _) => {
            let mut ids = Vec::with_capacity(p.len());
            for reference in p {
                ids.push(project_ref(s, v, reference).await?.id);
            }
            ProjectIds::Some(ids)
        }
        (None, Some(r)) => r.project_ids.clone(),
        (None, None) => ProjectIds::All,
    };
    let environments = match (&a.environments, existing) {
        (Some(e), _) => choices(e, "environment", Environment::parse)?,
        (None, Some(r)) => r.environments.clone(),
        (None, None) => vec![Environment::Production],
    };
    let destination_ids = match (&a.destinations, existing) {
        (Some(d), _) => d.iter().map(|d| destination_ref(&data, d)).collect::<Result<Vec<_>, _>>()?,
        (None, Some(r)) => r.destination_ids.clone(),
        (None, None) => return Err(needs.to_owned()),
    };
    let was = existing.and_then(|r| r.spike.as_ref());
    let spike = triggers.contains(&AlertTrigger::Spike).then(|| Spike {
        events: a.spike_events.or(was.map(|s| s.events)).unwrap_or(SPIKE_DEFAULT.events),
        within_minutes: a.spike_minutes.or(was.map(|s| s.within_minutes)).unwrap_or(SPIKE_DEFAULT.within_minutes),
    });
    let was = existing.and_then(|r| r.log_match.as_ref());
    let log_match = if triggers.contains(&AlertTrigger::LogMatch) {
        Some(LogMatch {
            query: a.log_query.clone().or(was.map(|m| m.query.clone())).unwrap_or_default(),
            min_level: choice(a.log_level.as_deref(), "log level", LogLevel::parse)?
                .or(was.map(|m| m.min_level))
                .unwrap_or(LogLevel::Warning),
            count: a.log_count.or(was.map(|m| m.count)).unwrap_or(LOG_MATCH_LINES),
            within_minutes: a.log_minutes.or(was.map(|m| m.within_minutes)).unwrap_or(LOG_MATCH_MINUTES),
        })
    } else {
        None
    };
    let Some(name) = a.name.or_else(|| existing.map(|r| r.name.clone())) else { return Err(needs.to_owned()) };
    let input = AlertRuleInput {
        id: existing.map(|r| r.id.clone()),
        name,
        project_ids,
        environments,
        triggers,
        spike,
        log_match,
        destination_ids,
        enabled: a.enabled.or(existing.map(|r| r.enabled)).unwrap_or(true),
    };
    let saved = match s.db.save_alert_rule(v, &input).await.map_err(db_error)? {
        Outcome::Ok(rule) => rule,
        Outcome::Failed(_, message) => return Err(format!("{message} Nothing was saved.")),
    };
    let did = if existing.is_some() { "Saved" } else { "Added" };
    Ok(format!("{did} the rule.\n\n{}\n\n{}/alerts", render::rule_line(&saved, &data), s.config.public_url))
}

fn rule_ref<'a>(data: &'a AlertsData, reference: &str) -> Result<&'a AlertRule, String> {
    data.rules.iter().find(|r| r.id.0 == reference || r.name.eq_ignore_ascii_case(reference)).ok_or_else(|| {
        let names: Vec<&str> = data.rules.iter().map(|r| r.name.as_str()).collect();
        if names.is_empty() {
            format!("No rule {reference}: there are no rules yet. Leave rule out to add one.")
        } else {
            format!("No rule {reference}. The rules are: {}.", names.join(", "))
        }
    })
}

/// A destination by its id, its email address or its webhook's label.
fn destination_ref(data: &AlertsData, reference: &str) -> Result<DestinationId, String> {
    let r = reference.trim();
    let found = data.destinations.iter().find(|d| match d {
        AlertDestination::Email { id, address } => id.0 == r || address.eq_ignore_ascii_case(r),
        AlertDestination::Webhook { id, label, .. } => id.0 == r || label.eq_ignore_ascii_case(r),
    });
    found.map(|d| d.id().clone()).ok_or_else(|| {
        let known: Vec<String> = data.destinations.iter().map(render::destination_name).collect();
        if known.is_empty() {
            "There are no destinations yet. Add one in bertha under Alerts, then save the rule. Nothing was saved."
                .to_owned()
        } else {
            format!(
                "No destination {r}. The destinations are: {}. Add another in bertha under Alerts. Nothing was saved.",
                known.join(", ")
            )
        }
    })
}
