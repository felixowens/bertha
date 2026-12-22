import { expect, it } from "vitest"

import { userAgent } from "../src/browser/user-agent.ts"

it("names the browser and OS", () => {
  const cases: [string, { browser?: string; os?: string }][] = [
    [
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36",
      { browser: "Chrome 141", os: "macOS 10.15" },
    ],
    [
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1",
      { browser: "Safari 18", os: "iOS 18" },
    ],
    [
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:144.0) Gecko/20100101 Firefox/144.0",
      { browser: "Firefox 144", os: "Windows 10+" },
    ],
    [
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36 Edg/141.0.0.0",
      { browser: "Edge 141", os: "Windows 10+" },
    ],
    [
      "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36",
      { browser: "Chrome 141", os: "Android 15" },
    ],
  ]
  for (const [ua, expected] of cases) expect(userAgent(ua)).toEqual(expected)
})

it("names the app when its in-app browser opened the page", () => {
  const ios = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)"
  const android = "Mozilla/5.0 (Linux; Android 15; Pixel 9; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/141.0.0.0 Mobile Safari/537.36"
  const cases: [string, string][] = [
    [`${ios} Version/27.2 Mobile/15E148 Snapchat/14.37.0.55 (like Safari/8625.2.8.10.7, panda)`, "Snapchat 14 (in-app)"],
    [`${ios} Mobile/15E148 Instagram 370.0.0.28.98 (iPhone16,1; iOS 18_7; en_GB)`, "Instagram 370 (in-app)"],
    [`${ios} Mobile/15E148 [FBAN/FBIOS;FBAV/450.0.0.38.108;FBBV/564431005]`, "Facebook 450 (in-app)"],
    [`${android} [FB_IAB/FB4A;FBAV/450.0.0.38.108;]`, "Facebook 450 (in-app)"],
    [`${ios} Mobile/15E148 [FBAN/MessengerForiOS;FBAV/450.0.0.38.108]`, "Messenger 450 (in-app)"],
    [`${android} [FB_IAB/Orca-Android;FBAV/450.0.0.38.108;]`, "Messenger 450 (in-app)"],
    [`${ios} Mobile/15E148 musical_ly_34.1.0 JsSdk/2.0 BytedanceWebview/d8a21c6`, "TikTok (in-app)"],
    [`${ios} GSA/300.0.598994205 Mobile/15E148 Safari/604.1`, "Google app 300 (in-app)"],
  ]
  for (const [ua, browser] of cases) expect(userAgent(ua).browser).toBe(browser)
})
