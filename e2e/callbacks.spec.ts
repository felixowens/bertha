// The browser SDK's callback wrapper in real engines, bundled and minified as an app ships
// it: an error another origin's script throws arrives readable, and the app's own errors
// keep the exact stacks they'd have without it, since those decide how they group.
//
// Runs in each engine Playwright has installed: `npx playwright install firefox webkit`.

import { existsSync } from "node:fs"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { createRequire } from "node:module"
import { resolve } from "node:path"
import { chromium, expect, firefox, test, webkit, type BrowserType } from "@playwright/test"

type Frame = { file: string; function?: string; line?: number; column?: number }
type Sent = { message: string; frames: Frame[]; scripts?: string }

/** The SDK's own copy. Typed here because the type check runs without the SDK's packages. */
type Esbuild = { build(options: object): Promise<{ outputFiles: { text: string }[] }> }

const SDK = resolve(import.meta.dirname, "../sdk")

const app = `
  import { init, captureException } from "@sdk/browser"
  const sent = (window.sent = [])
  init({ key: "k", url: "https://bertha.invalid", spans: false, callbacks: location.search !== "?off",
    beforeSend: (e) => {
      const x = e.exception
      sent.push({ message: x.message, frames: x.frames, scripts: x.data?.scriptsWithoutCrossorigin })
      return null
    } })
  function price(line) { return line.item.price }
  setTimeout(function total() { price({}) }, 1)
  document.addEventListener("app", function onApp() { throw new Error("app listener") })
  document.addEventListener("caught", function onCaught() { try { price({}) } catch (e) { captureException(new Error("app caught", { cause: e })) } })
  requestAnimationFrame(function frame() { throw new Error("app frame") })
  setTimeout(() => { throw "app string" }, 1)
  setTimeout(() => { document.dispatchEvent(new Event("app")); document.dispatchEvent(new Event("caught")) }, 20)
`
const other = `
  setTimeout(function theirTimer() { throw new Error("their timer") }, 5)
  setTimeout(function theirTypeError() { null.price }, 5)
  document.addEventListener("app", function theirListener() { throw new Error("their listener") })
  throw new Error("their top level")
`

let bundle = ""
let close = () => {}
let url = ""

test.beforeAll(async () => {
  const { build } = createRequire(resolve(SDK, "package.json"))("esbuild") as Esbuild
  const out = await build({
    stdin: { contents: app, resolveDir: SDK },
    alias: { "@sdk/browser": resolve(SDK, "src/browser/index.ts") },
    bundle: true,
    minify: true,
    format: "iife",
    write: false,
  })
  bundle = out.outputFiles[0].text
  const serve = (body: (path: string) => string) =>
    new Promise<{ port: number; stop: () => void }>((done) => {
      const s = createServer((q, r) => {
        const path = q.url ?? "/"
        r.writeHead(200, { "content-type": path.includes(".js") ? "application/javascript" : "text/html" })
        r.end(body(path))
      })
      s.listen(0, "127.0.0.1", () => done({ port: (s.address() as AddressInfo).port, stop: () => s.close() }))
    })
  const theirs = await serve(() => other)
  const page = await serve((path) =>
    path.includes(".js") ? bundle : `<body><script src="/app.js"></script><script src="http://127.0.0.1:${theirs.port}/other.js"></script>`,
  )
  url = `http://127.0.0.1:${page.port}/`
  close = () => (theirs.stop(), page.stop())
})
test.afterAll(() => close())

async function errors(engine: BrowserType, query: string): Promise<Map<string, Sent>> {
  const browser = await engine.launch()
  try {
    const page = await browser.newPage()
    await page.goto(url + query)
    await page.waitForFunction(() => (window as unknown as { sent: Sent[] }).sent.some((e) => e.message === "app caught"))
    const sent = await page.evaluate(() => (window as unknown as { sent: Sent[] }).sent)
    return new Map(sent.map((e) => [e.message, e]))
  } finally {
    await browser.close()
  }
}

for (const engine of [chromium, firefox, webkit]) {
  test(`reads hidden errors and leaves the app's alone in ${engine.name()}`, async () => {
    test.skip(!existsSync(engine.executablePath()), "not installed")
    const [on, off] = await Promise.all([errors(engine, ""), errors(engine, "?off")])

    for (const [message, name] of [["their timer", "theirTimer"], ["their listener", "theirListener"]]) {
      const top = on.get(message)?.frames[0]
      // Chrome names the receiver too: `HTMLDocument.theirListener`.
      expect(top?.function, message).toContain(name)
      expect(top?.file, message).toContain("/other.js")
    }
    // The engine's own errors too, which Firefox hides even when they're rethrown.
    const typeError = [...on.values()].find((e) => e.frames[0]?.function?.includes("theirTypeError"))
    expect(typeError?.message, [...on.keys()].join()).toContain("null")
    // Thrown outside a callback, so it stays hidden, with the script to blame. Firefox shows it.
    const topLevel = on.get("Script error.")?.scripts ?? on.get("their top level")?.frames[0]?.file
    expect(topLevel).toContain("/other.js")

    const apps = [...off.keys()].filter((m) => !m.startsWith("their") && !/script error|app string/i.test(m))
    expect(apps.length, [...off.keys()].join()).toBe(4)
    for (const m of apps) expect(on.get(m)?.frames, m).toEqual(off.get(m)!.frames)
    // A string has no stack, and the browser would say it was thrown in the SDK.
    expect(on.get("app string")?.frames).toEqual([])
  })
}
