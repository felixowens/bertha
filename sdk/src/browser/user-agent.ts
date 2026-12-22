// Just enough user-agent reading to tag events by browser and OS.

/** Apps that open links in a browser of their own, which can inject scripts into the page. */
const APPS: [RegExp, string][] = [
  [/Snapchat\/(\d+)/, "Snapchat"],
  [/Instagram (\d+)/, "Instagram"],
  [/(?:MessengerForiOS|Orca-Android).*?FBAV\/(\d+)/, "Messenger"],
  [/FB(?:AN|_IAB)\/.*?FBAV\/(\d+)/, "Facebook"],
  [/musical_ly|trill_|BytedanceWebview/, "TikTok"],
  [/LinkedInApp/, "LinkedIn"],
  [/\[Pinterest\//, "Pinterest"],
  [/Twitter for iPhone|TwitterAndroid/, "X"],
  [/GSA\/(\d+)/, "Google app"],
]

const BROWSERS: [RegExp, string][] = [
  [/Edg(?:e|A|iOS)?\/(\d+)/, "Edge"],
  [/OPR\/(\d+)/, "Opera"],
  [/SamsungBrowser\/(\d+)/, "Samsung Internet"],
  [/Firefox\/(\d+)/, "Firefox"],
  [/FxiOS\/(\d+)/, "Firefox"],
  [/CriOS\/(\d+)/, "Chrome"],
  [/Chrome\/(\d+)/, "Chrome"],
  [/Version\/(\d+)(?:\.\d+)?.*Safari/, "Safari"],
]

export function userAgent(ua: string): { browser?: string; os?: string } {
  const out: { browser?: string; os?: string } = {}
  const app = first(APPS, ua)
  const browser = app ? `${app} (in-app)` : first(BROWSERS, ua)
  if (browser) out.browser = browser
  const ios = /(?:iPhone|iPad|iPod).*? OS (\d+)/.exec(ua)
  const android = /Android (\d+)/.exec(ua)
  const mac = /Mac OS X (\d+)[._](\d+)/.exec(ua)
  const win = /Windows NT (\d+\.\d+)/.exec(ua)
  if (ios) out.os = `iOS ${ios[1]}`
  else if (android) out.os = `Android ${android[1]}`
  else if (win) out.os = win[1] === "10.0" ? "Windows 10+" : `Windows NT ${win[1]}`
  else if (mac) out.os = `macOS ${mac[1] === "10" ? `10.${mac[2]}` : mac[1]}`
  else if (/CrOS/.test(ua)) out.os = "ChromeOS"
  else if (/Linux/.test(ua)) out.os = "Linux"
  return out
}

/** The first name that matches, with its major version when the pattern reads one. */
function first(names: [RegExp, string][], ua: string): string | undefined {
  for (const [re, name] of names) {
    const m = re.exec(ua)
    if (m) return m[1] ? `${name} ${m[1]}` : name
  }
  return undefined
}
