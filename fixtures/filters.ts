// What each project's inbound filters dropped. Kiln & Clay has all three at work;
// Moss & Vine turned the crawler filter off after it hid a real preview bug.

import type { FilteredSample, InboundFilter, ProjectFilters } from "../src/contract/domain"

export const INBOUND_FILTERS: InboundFilter[] = ["automated_browser", "crawler", "injected_code"]

export const DEFAULT_FILTERS: ProjectFilters = { automatedBrowser: true, crawler: true, injectedCode: true }

/** Projects missing here have every filter on. */
export const filterSettings: Record<string, ProjectFilters> = {
  "p-moss": { automatedBrowser: true, crawler: false, injectedCode: true },
}

/** A day's count for one filter of one project, with the last event it dropped that day. */
export type FilteredDay = { projectId: string; filter: InboundFilter; dropped: number; last: FilteredSample }

const GOOGLEBOT = "Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.7390.54 Mobile Safari/537.36 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)"
const INSTAGRAM = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 401.0.0.27.80"
const SAFARI = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Safari/605.1.15"

/** Oldest first. The fixture clock is 2026-10-13T09:12Z. */
export const filteredDays: FilteredDay[] = [
  { projectId: "p-kiln", filter: "crawler", dropped: 212, last: { at: "2026-10-06T22:41:09.000Z", message: "ChunkLoadError: Loading chunk 418 failed", userAgent: "Mozilla/5.0 (compatible; AhrefsBot/7.0; +http://ahrefs.com/robot/)" } },
  { projectId: "p-kiln", filter: "injected_code", dropped: 9, last: { at: "2026-10-09T15:02:44.000Z", message: "CSP violation: chrome-extension under script-src-elem", userAgent: null } },
  { projectId: "p-kiln", filter: "automated_browser", dropped: 31, last: { at: "2026-10-11T03:00:12.000Z", message: "TypeError: Cannot read properties of null (reading 'getBoundingClientRect')", userAgent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/141.0.0.0 Safari/537.36" } },
  { projectId: "p-kiln", filter: "crawler", dropped: 148, last: { at: "2026-10-12T19:27:51.000Z", message: "TypeError: undefined is not an object (evaluating 'window.dataLayer.push')", userAgent: GOOGLEBOT } },
  { projectId: "p-kiln", filter: "crawler", dropped: 37, last: { at: "2026-10-13T08:54:30.000Z", message: "SyntaxError: Unexpected token '<'", userAgent: GOOGLEBOT } },
  { projectId: "p-kiln", filter: "injected_code", dropped: 4, last: { at: "2026-10-13T07:18:02.000Z", message: "CSP violation: https://connect.facebook.net/en_US/pcm.js under script-src-elem", userAgent: INSTAGRAM } },
  { projectId: "p-moss", filter: "crawler", dropped: 55, last: { at: "2026-09-30T11:05:00.000Z", message: "Error: Minified React error #418", userAgent: "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)" } },
  { projectId: "p-moss", filter: "injected_code", dropped: 2, last: { at: "2026-10-12T16:40:21.000Z", message: "ReferenceError: Can't find variable: honey", userAgent: SAFARI } },
]
