//! Inbound filters: reasons bertha drops an event as it arrives, because it isn't the
//! app's fault. Each is built in, on for new projects, and switched per project.
//!
//! They look only at what a browser reports about itself, so a server error on a
//! crawler's request is still kept: a 500 is a 500 whoever asked.

use std::sync::LazyLock;

use regex::Regex;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::grouping::is_injected;
use crate::ingest::IngestEvent;
use crate::time::IsoDate;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "src/api/generated/api.ts")]
pub enum InboundFilter {
    /// A browser driven by a script (`navigator.webdriver`).
    AutomatedBrowser,
    /// A search, preview or SEO crawler, by its user agent.
    Crawler,
    /// An error thrown wholly inside code the page didn't load: an extension's, or a
    /// script an in-app browser injects.
    InjectedCode,
}

impl InboundFilter {
    /// The order they're checked, listed and shown in.
    pub const ALL: [InboundFilter; 3] =
        [InboundFilter::AutomatedBrowser, InboundFilter::Crawler, InboundFilter::InjectedCode];

    pub fn as_str(self) -> &'static str {
        match self {
            InboundFilter::AutomatedBrowser => "automated_browser",
            InboundFilter::Crawler => "crawler",
            InboundFilter::InjectedCode => "injected_code",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|f| f.as_str() == s)
    }

    /// What it drops, as a person would say it.
    pub fn label(self) -> &'static str {
        match self {
            InboundFilter::AutomatedBrowser => "automated browsers",
            InboundFilter::Crawler => "crawlers",
            InboundFilter::InjectedCode => "injected code",
        }
    }
}

/// Which filters a project has on.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "src/api/generated/api.ts")]
pub struct ProjectFilters {
    pub automated_browser: bool,
    pub crawler: bool,
    pub injected_code: bool,
}

impl Default for ProjectFilters {
    fn default() -> Self {
        ProjectFilters { automated_browser: true, crawler: true, injected_code: true }
    }
}

impl ProjectFilters {
    pub fn on(&self, f: InboundFilter) -> bool {
        match f {
            InboundFilter::AutomatedBrowser => self.automated_browser,
            InboundFilter::Crawler => self.crawler,
            InboundFilter::InjectedCode => self.injected_code,
        }
    }

    pub fn set(&mut self, f: InboundFilter, on: bool) {
        match f {
            InboundFilter::AutomatedBrowser => self.automated_browser = on,
            InboundFilter::Crawler => self.crawler = on,
            InboundFilter::InjectedCode => self.injected_code = on,
        }
    }
}

/// The latest event a filter dropped: enough to see what it's hiding.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "src/api/generated/api.ts")]
pub struct FilteredSample {
    pub at: IsoDate,
    pub message: String,
    pub user_agent: Option<String>,
}

/// What one filter dropped from a project.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "src/api/generated/api.ts")]
pub struct FilterUsage {
    pub filter: InboundFilter,
    pub dropped_today: u32,
    pub dropped_30d: u32,
    /// `None` if it dropped nothing in 30 days.
    pub last: Option<FilteredSample>,
}

/// Crawlers that say who they are. Most link to a page about themselves (`+https://…`),
/// which browsers don't; the rest are named one by one, since a loose `bot` would also
/// match real phones, like Cubot's.
static CRAWLER: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)\+https?://|Googlebot|GoogleOther|Google-InspectionTool|Storebot-Google|AdsBot-Google|Mediapartners-Google|bingbot|Applebot|YandexBot|DuckDuckBot|Baiduspider|facebookexternalhit|AhrefsBot|SemrushBot|Bytespider|PetalBot|GPTBot|ClaudeBot|PerplexityBot",
    )
    .expect("valid regex")
});

/// Every real browser's user agent starts with `Mozilla/`, so one that doesn't is a
/// crawler whatever it calls itself.
pub fn is_crawler(user_agent: &str) -> bool {
    let ua = user_agent.trim();
    !ua.is_empty() && (!ua.starts_with("Mozilla/") || CRAWLER.is_match(ua))
}

static HEADLESS: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)HeadlessChrome|Chrome-Lighthouse|PhantomJS").expect("valid regex"));

/// A browser with nobody at it, going by a user agent that says so. The SDK's own
/// `navigator.webdriver` is the other sign.
pub fn is_headless(user_agent: &str) -> bool {
    HEADLESS.is_match(user_agent)
}

/// The first filter, of those the project has on, that drops this event.
pub fn drops(e: &IngestEvent, on: &ProjectFilters) -> Option<InboundFilter> {
    InboundFilter::ALL.into_iter().find(|f| on.on(*f) && matches(*f, e))
}

fn matches(f: InboundFilter, e: &IngestEvent) -> bool {
    let context = e.context.as_ref();
    match f {
        InboundFilter::AutomatedBrowser => {
            context.and_then(|c| c.automated) == Some(true)
                || context.and_then(|c| c.user_agent.as_deref()).is_some_and(is_headless)
        }
        // Only the browser SDK sends a user agent of its own; a server's event carries its
        // caller's in the request headers, which this doesn't read.
        InboundFilter::Crawler => context.and_then(|c| c.user_agent.as_deref()).is_some_and(is_crawler),
        InboundFilter::InjectedCode => {
            e.exception.as_ref().is_some_and(|x| !x.frames.is_empty() && x.frames.iter().all(|f| is_injected(&f.file)))
        }
    }
}

/// One line saying what a dropped event was, for the sample the settings page shows.
pub fn describe(e: &IngestEvent) -> String {
    let line = |s: &str| s.lines().map(str::trim).find(|l| !l.is_empty()).unwrap_or("").to_owned();
    match (&e.exception, e.message.as_deref()) {
        (Some(x), _) if line(&x.message).is_empty() => x.r#type.trim().to_owned(),
        (Some(x), _) => format!("{}: {}", x.r#type.trim(), line(&x.message)),
        (None, Some(m)) => line(m),
        (None, None) => String::new(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ingest::IngestContext;

    fn event(context: IngestContext, files: &[&str]) -> IngestEvent {
        let frames: Vec<_> = files.iter().map(|f| serde_json::json!({ "file": f })).collect();
        let exception =
            serde_json::json!({ "type": "TypeError", "message": "x is undefined\n  at y", "frames": frames });
        IngestEvent {
            timestamp: "2026-12-14T10:00:00Z".into(),
            context: Some(context),
            exception: (!files.is_empty()).then(|| serde_json::from_value(exception).expect("an exception")),
            ..Default::default()
        }
    }

    const CHROME: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Safari/537.36";

    #[test]
    fn crawlers_by_user_agent() {
        for ua in [
            "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
            "Mozilla/5.0 (compatible; SomethingNew/1.0; +https://example.com/about)",
            "facebookexternalhit/1.1",
            "curl/8.4.0",
        ] {
            assert!(is_crawler(ua), "{ua}");
        }
        for ua in [
            CHROME,
            // A real phone whose maker's name has "bot" in it.
            "Mozilla/5.0 (Linux; Android 13; CUBOT KingKong 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36",
            "",
            "  ",
        ] {
            assert!(!is_crawler(ua), "{ua}");
        }
    }

    #[test]
    fn drops_what_isnt_the_apps_fault() {
        let all = ProjectFilters::default();
        let app = "https://kiln.example/assets/app.js";
        let honey = "file:///Applications/PayPal%20Honey.app/Contents/PlugIns/Extension.appex/Contents/Resources/Honey.safariextension/h0.js";
        let ua = |ua: &str| IngestContext { user_agent: Some(ua.into()), ..Default::default() };

        assert_eq!(drops(&event(ua(CHROME), &[app]), &all), None);
        let webdriver = IngestContext { automated: Some(true), ..ua(CHROME) };
        assert_eq!(drops(&event(webdriver.clone(), &[app]), &all), Some(InboundFilter::AutomatedBrowser));
        assert_eq!(drops(&event(ua("curl/8.4.0"), &[app]), &all), Some(InboundFilter::Crawler));
        // A headless browser is automated, not a crawler: one switch keeps its events.
        let headless = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/120.0.0.0 Safari/537.36";
        assert!(!is_crawler(headless));
        assert_eq!(drops(&event(ua(headless), &[app]), &all), Some(InboundFilter::AutomatedBrowser));
        let kept = ProjectFilters { automated_browser: false, ..all };
        assert_eq!(drops(&event(IngestContext { automated: Some(true), ..ua(headless) }, &[app]), &kept), None);
        assert_eq!(
            drops(&event(ua(CHROME), &["chrome-extension://abc/x.js", honey]), &all),
            Some(InboundFilter::InjectedCode)
        );
        // One frame of the app's own and it's the app's to look at; so is an event with no stack.
        assert_eq!(drops(&event(ua(CHROME), &["chrome-extension://abc/x.js", app]), &all), None);
        assert_eq!(drops(&event(ua(CHROME), &[]), &all), None);
        // A server's event has no user agent of its own.
        assert_eq!(drops(&event(IngestContext::default(), &[app]), &all), None);

        // Switched off, a filter drops nothing, and the next one that fits still does.
        let mut some = all;
        some.set(InboundFilter::AutomatedBrowser, false);
        assert_eq!(drops(&event(webdriver.clone(), &[app]), &some), None);
        let both = IngestContext { automated: Some(true), ..ua("curl/8.4.0") };
        assert_eq!(drops(&event(both, &[app]), &some), Some(InboundFilter::Crawler));
    }

    #[test]
    fn describes_an_event_in_one_line() {
        assert_eq!(describe(&event(IngestContext::default(), &["a.js"])), "TypeError: x is undefined");
        let message = IngestEvent { message: Some("\n  tide table is empty\nmore".into()), ..Default::default() };
        assert_eq!(describe(&message), "tide table is empty");
    }
}
