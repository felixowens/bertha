//! Content Security Policy reports, taken straight from browsers. A site points its
//! policy's `report-uri` (or a `report-to` endpoint) at bertha and needs no handler of
//! its own.
//!
//! Each violation becomes an event grouped by what was blocked and under which
//! directive, so each cause is its own issue: resolving one doesn't reopen on another.

use std::collections::BTreeMap;

use bertha_core::filters::{InboundFilter, ProjectFilters, is_crawler, is_headless};
use bertha_core::grouping::is_injected_source;
use bertha_core::ingest::{IngestContext, IngestEvent, IngestLevel, IngestUser, limits};
use serde_json::Value;

use crate::cut;

/// Reports read from one request. A browser batches a handful; more is something else.
pub const REPORTS_PER_REQUEST: usize = 20;
pub const BODY_BYTES: usize = 64 * 1024;

/// One violation, from either format browsers send.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct CspReport {
    /// The page it happened on.
    pub page: String,
    /// The directive that was broken, like `script-src-elem`.
    pub directive: String,
    /// What was blocked: a URL, a bare scheme, or a keyword like `eval` or `inline`.
    pub blocked: String,
    /// The script that did it, if the browser said.
    pub source: Option<String>,
    pub line: Option<u32>,
    /// False for a report-only policy, which blocked nothing.
    pub enforced: bool,
    pub referrer: Option<String>,
    pub sample: Option<String>,
}

/// Reads `application/csp-report` (`{"csp-report": {…}}`, what `report-uri` sends) and
/// `application/reports+json` (an array of reports, what `report-to` sends; only its
/// `csp-violation` entries count). `None` when the body is neither.
pub fn parse(body: &[u8]) -> Option<Vec<CspReport>> {
    let value: Value = serde_json::from_slice(body).ok()?;
    let reports = match &value {
        Value::Array(all) => all
            .iter()
            .filter(|r| r.get("type").and_then(Value::as_str) == Some("csp-violation"))
            .filter_map(|r| modern(r.get("body")?))
            .take(REPORTS_PER_REQUEST)
            .collect(),
        Value::Object(o) => match o.get("csp-report") {
            Some(r) => legacy(r).into_iter().collect(),
            // A single Reporting API report, not in an array.
            None if o.get("type").and_then(Value::as_str) == Some("csp-violation") => {
                o.get("body").and_then(modern).into_iter().collect()
            }
            None => return None,
        },
        _ => return None,
    };
    Some(reports)
}

fn text(v: &Value, key: &str) -> Option<String> {
    v.get(key).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).map(str::to_owned)
}

fn number(v: &Value, key: &str) -> Option<u32> {
    v.get(key).and_then(Value::as_u64).and_then(|n| u32::try_from(n).ok())
}

/// `script-src 'self' https://cdn.example` names the directive first.
fn directive_of(policy_part: &str) -> String {
    policy_part.split_whitespace().next().unwrap_or_default().to_ascii_lowercase()
}

fn legacy(r: &Value) -> Option<CspReport> {
    let directive = text(r, "effective-directive").or_else(|| text(r, "violated-directive"))?;
    Some(CspReport {
        page: text(r, "document-uri").unwrap_or_default(),
        directive: directive_of(&directive),
        blocked: text(r, "blocked-uri").unwrap_or_default(),
        source: text(r, "source-file"),
        line: number(r, "line-number"),
        enforced: text(r, "disposition").as_deref() == Some("enforce"),
        referrer: text(r, "referrer"),
        sample: text(r, "script-sample"),
    })
}

fn modern(r: &Value) -> Option<CspReport> {
    let directive = text(r, "effectiveDirective")?;
    Some(CspReport {
        page: text(r, "documentURL").unwrap_or_default(),
        directive: directive_of(&directive),
        blocked: text(r, "blockedURL").unwrap_or_default(),
        source: text(r, "sourceFile"),
        line: number(r, "lineNumber"),
        enforced: text(r, "disposition").as_deref() == Some("enforce"),
        referrer: text(r, "referrer"),
        sample: text(r, "sample"),
    })
}

impl CspReport {
    /// What was blocked, as grouping and the title use it: a URL without its query, or
    /// the keyword or scheme as the browser gave it. Empty reads as `inline`, which is
    /// what browsers mean by it.
    pub fn blocked_key(&self) -> String {
        let b = self.blocked.trim();
        if b.is_empty() {
            return "inline".to_owned();
        }
        if b.contains("://") {
            cut(b.split(['?', '#']).next().unwrap_or(b), limits::SHORT_CHARS)
        } else {
            b.trim_end_matches(':').to_ascii_lowercase()
        }
    }

    /// The filter that drops it, of those the project has on: a headless browser or a
    /// crawler sent it, or what it blocked or what ran it was injected into the page.
    pub fn dropped_by(&self, user_agent: Option<&str>, on: &ProjectFilters) -> Option<InboundFilter> {
        if on.automated_browser && user_agent.is_some_and(is_headless) {
            return Some(InboundFilter::AutomatedBrowser);
        }
        if on.crawler && user_agent.is_some_and(is_crawler) {
            return Some(InboundFilter::Crawler);
        }
        let injected = is_injected_source(&self.blocked) || self.source.as_deref().is_some_and(is_injected_source);
        (on.injected_code && injected).then_some(InboundFilter::InjectedCode)
    }

    pub fn title(&self) -> String {
        format!("CSP violation: {} under {}", self.blocked_key(), self.directive)
    }

    /// The event bertha stores for it. A report-only policy blocked nothing, so it's a
    /// warning; an enforced one broke something on the page.
    pub fn into_event(self, timestamp: String, user_agent: Option<&str>, from: &Origin) -> IngestEvent {
        let mut tags = BTreeMap::new();
        let mut tag = |k: &str, v: Option<&str>| {
            if let Some(v) = v.filter(|v| !v.is_empty()) {
                tags.insert(k.to_owned(), v.to_owned());
            }
        };
        tag("directive", Some(&self.directive));
        tag("blocked", Some(&self.blocked_key()));
        tag("source", self.source.as_deref());
        tag("policy", Some(if self.enforced { "enforced" } else { "report-only" }));
        tag("url", Some(&self.page));
        let line = self.line.map(|l| l.to_string());
        tag("line", line.as_deref());
        tag("sample", self.sample.as_deref());
        IngestEvent {
            timestamp,
            level: Some(if self.enforced { IngestLevel::Error } else { IngestLevel::Warning }),
            environment: from.environment.clone(),
            release: from.release.clone(),
            message: Some(self.title()),
            fingerprint: Some(vec!["csp".to_owned(), self.directive.clone(), self.blocked_key()]),
            user: Some(IngestUser { ip: Some("auto".to_owned()), ..Default::default() }),
            context: Some(IngestContext {
                user_agent: user_agent.map(str::to_owned),
                referrer: self.referrer.clone(),
                ..Default::default()
            }),
            tags: Some(tags),
            ..Default::default()
        }
    }
}

/// What the report URL's query says about the site that sent it. Browsers can't.
#[derive(Debug, Clone, Default)]
pub struct Origin {
    pub environment: Option<String>,
    pub release: Option<String>,
}

#[cfg(test)]
mod tests {
    use super::*;

    const LEGACY: &str = r#"{"csp-report":{"document-uri":"https://kiln.example/shop?x=1","referrer":"https://l.instagram.com/","violated-directive":"script-src-elem","effective-directive":"script-src-elem","original-policy":"default-src 'self'","disposition":"report","blocked-uri":"https://connect.facebook.net/en_US/pcm.js?v=3","line-number":12,"source-file":"https://kiln.example/shop","status-code":200,"script-sample":""}}"#;
    const MODERN: &str = r#"[{"type":"deprecation","body":{}},{"type":"csp-violation","url":"https://kiln.example/","user_agent":"x","body":{"documentURL":"https://kiln.example/","effectiveDirective":"script-src","blockedURL":"eval","disposition":"enforce","sample":"alert(1)","statusCode":200}}]"#;

    #[test]
    fn reads_both_formats() {
        let old = parse(LEGACY.as_bytes()).unwrap();
        assert_eq!(old.len(), 1);
        assert_eq!(old[0].directive, "script-src-elem");
        assert_eq!(old[0].blocked_key(), "https://connect.facebook.net/en_US/pcm.js");
        assert_eq!(old[0].source.as_deref(), Some("https://kiln.example/shop"));
        assert_eq!((old[0].line, old[0].enforced), (Some(12), false));

        let new = parse(MODERN.as_bytes()).unwrap();
        assert_eq!(new.len(), 1, "only the CSP report counts");
        assert_eq!((new[0].directive.as_str(), new[0].blocked_key().as_str()), ("script-src", "eval"));
        assert!(new[0].enforced);
        assert_eq!(new[0].title(), "CSP violation: eval under script-src");

        // Older browsers only send the violated directive, with its sources after it.
        let older = br#"{"csp-report":{"document-uri":"https://kiln.example/","violated-directive":"font-src 'self'","blocked-uri":"data"}}"#;
        let r = &parse(older).unwrap()[0];
        assert_eq!((r.directive.as_str(), r.blocked_key().as_str()), ("font-src", "data"));

        assert_eq!(parse(b"{}"), None);
        assert_eq!(parse(b"not json"), None);
        assert_eq!(parse(b"[]"), Some(vec![]));
        let inline = br#"{"csp-report":{"effective-directive":"style-src-attr","blocked-uri":""}}"#;
        assert_eq!(parse(inline).unwrap()[0].blocked_key(), "inline");
    }

    #[test]
    fn each_cause_is_its_own_issue() {
        let event =
            |body: &str| parse(body.as_bytes()).unwrap().remove(0).into_event("t".into(), None, &Origin::default());
        let pcm = event(LEGACY);
        let eval = event(MODERN);
        assert_ne!(pcm.fingerprint, eval.fingerprint);
        // The same script with another query is the same cause.
        let again = event(&LEGACY.replace("pcm.js?v=3", "pcm.js?v=4"));
        assert_eq!(pcm.fingerprint, again.fingerprint);
        assert_eq!(pcm.level, Some(IngestLevel::Warning));
        assert_eq!(eval.level, Some(IngestLevel::Error));
        let tags = pcm.tags.unwrap();
        assert_eq!(tags["url"], "https://kiln.example/shop?x=1");
        assert_eq!(tags["policy"], "report-only");
    }

    #[test]
    fn injected_code_and_crawlers_are_dropped() {
        let all = ProjectFilters::default();
        let report = |blocked: &str, source: Option<&str>| CspReport {
            directive: "script-src".into(),
            blocked: blocked.into(),
            source: source.map(str::to_owned),
            ..Default::default()
        };
        let injected = Some(InboundFilter::InjectedCode);
        assert_eq!(report("https://connect.facebook.net/en_US/pcm.js", None).dropped_by(None, &all), injected);
        assert_eq!(report("chrome-extension", None).dropped_by(None, &all), injected);
        assert_eq!(report("eval", Some("moz-extension://abc/content.js")).dropped_by(None, &all), injected);
        assert_eq!(report("eval", None).dropped_by(None, &all), None);
        assert_eq!(report("https://connect.facebook.net/en_US/sdk.js", None).dropped_by(None, &all), None);
        assert_eq!(report("eval", None).dropped_by(Some("curl/8"), &all), Some(InboundFilter::Crawler));
        let headless = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 HeadlessChrome/141.0.0.0 Safari/537.36";
        assert_eq!(report("eval", None).dropped_by(Some(headless), &all), Some(InboundFilter::AutomatedBrowser));
        let off = ProjectFilters { injected_code: false, crawler: false, ..all };
        assert_eq!(report("chrome-extension", None).dropped_by(Some("curl/8"), &off), None);
    }
}
