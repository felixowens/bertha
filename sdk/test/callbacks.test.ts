import { afterEach, describe, expect, it, vi } from "vitest"

import { hiddenScripts } from "../src/browser/index.ts"
import { instrumentCallbacks, removeOwnFrames, takeRethrown } from "../src/browser/callbacks.ts"
import { parseStack } from "../src/core/stack.ts"
import type { IngestEvent } from "../src/core/types.ts"

type Listener = ((this: unknown, e: Event) => unknown) | { handleEvent(e: Event): void } | null
type Page = {
  EventTarget: { prototype: { addEventListener: Function; removeEventListener: Function } }
  setTimeout: (callback: unknown, ms?: number, ...args: unknown[]) => unknown
  requestIdleCallback?: unknown
}

const reported = (error: unknown) => ({ error, message: String(error), filename: "" })

/** An event target that keeps its listeners as a browser does, and hands errors back. */
class Target {
  list: { type: string; fn: Listener; capture: boolean }[] = []
  addEventListener(type: string, fn: Listener, o?: boolean | { capture?: boolean }) {
    const capture = typeof o === "object" ? !!o.capture : !!o
    if (!this.list.some((l) => l.type === type && l.fn === fn && l.capture === capture)) this.list.push({ type, fn, capture })
  }
  removeEventListener(type: string, fn: Listener, o?: boolean | { capture?: boolean }) {
    const capture = typeof o === "object" ? !!o.capture : !!o
    this.list = this.list.filter((l) => !(l.type === type && l.fn === fn && l.capture === capture))
  }
  fire(type: string) {
    const e = { type } as Event
    for (const l of [...this.list]) if (l.type === type) typeof l.fn === "function" ? l.fn.call(this, e) : l.fn?.handleEvent(e)
  }
}

function page() {
  class Own extends Target {}
  // Each page gets its own prototype methods to patch.
  Object.assign(Own.prototype, { addEventListener: Target.prototype.addEventListener, removeEventListener: Target.prototype.removeEventListener })
  let run: () => unknown = () => undefined
  const on: Page = {
    EventTarget: Own as unknown as Page["EventTarget"],
    setTimeout(this: unknown, callback: unknown, _ms?: number, ...args: unknown[]) {
      run = () => (typeof callback === "function" ? callback.apply(on, args) : callback)
      return 7
    },
  }
  const before = new Own()
  const early = vi.fn()
  before.addEventListener("early", early)
  instrumentCallbacks(on as never)
  return { on, target: new Own(), before, early, tick: () => run() }
}

afterEach(() => vi.unstubAllGlobals())

describe("instrumentCallbacks", () => {
  it("passes this, arguments, ids and return values through", () => {
    const { on, target, tick } = page()
    const timer = vi.fn(function (this: unknown, ..._args: unknown[]) {
      return this
    })
    expect(on.setTimeout(timer, 5, "a", 2)).toBe(7)
    expect(tick()).toBe(on)
    expect(timer).toHaveBeenCalledWith("a", 2)

    const seen: unknown[] = []
    target.addEventListener("go", function (this: unknown, e: Event) {
      seen.push(this, e.type)
    })
    target.fire("go")
    expect(seen).toEqual([target, "go"])
  })

  it("leaves strings, null and handleEvent objects as they are", () => {
    const { on, target, tick } = page()
    on.setTimeout("go()")
    expect(tick()).toBe("go()")
    const object = { handleEvent: vi.fn() }
    target.addEventListener("go", object)
    target.addEventListener("go", null)
    expect(target.list.map((l) => l.fn)).toEqual([object, null])
    target.removeEventListener("go", object)
    expect(target.list).toHaveLength(1)
  })

  it("adds a listener once and removes it, however it was added", () => {
    const { target, before, early } = page()
    const fn = vi.fn()
    target.addEventListener("go", fn)
    target.addEventListener("go", fn)
    target.addEventListener("go", fn, { capture: true })
    expect(target.list).toHaveLength(2)
    target.removeEventListener("go", fn)
    target.fire("go")
    expect(fn).toHaveBeenCalledTimes(1)
    target.removeEventListener("go", fn, true)
    expect(target.list).toHaveLength(0)
    // Added before the SDK started, so the page's prototype holds the function itself.
    before.removeEventListener("early", early)
    expect(before.list).toHaveLength(0)
  })

  it("rethrows the same error, with its stack as the page made it", () => {
    const { on, target, tick } = page()
    const error = new TypeError("no price")
    on.setTimeout(() => {
      throw error
    })
    expect(tick).toThrow(error)
    expect(takeRethrown(reported(error))?.value).toBe(error)
    expect(takeRethrown(reported(error)), "only once").toBeUndefined()

    let stack: string | undefined
    target.addEventListener("go", function thrower() {
      stack = new Error("x").stack
    })
    target.fire("go")
    const raw = parseStack(stack)
    const event: IngestEvent = {
      id: "e1",
      timestamp: "2026-12-22T00:00:00Z",
      level: "error",
      exception: { type: "Error", message: "x", frames: raw, cause: { type: "Error", message: "y", frames: raw } },
    }
    removeOwnFrames(event)
    const ours = (f: { file: string }) => f.file.includes("callbacks.ts")
    expect(raw.filter(ours)).toHaveLength(1)
    expect(event.exception!.frames).toEqual(raw.filter((f) => !ours(f)))
    expect(event.exception!.cause!.frames).toEqual(event.exception!.frames)
  })

  it("tells a thrown string from one that never came through a callback", () => {
    const { on, tick } = page()
    on.setTimeout(() => {
      throw "boom"
    })
    expect(tick).toThrow("boom")
    expect(takeRethrown(reported("other"))).toBeUndefined()
    expect(takeRethrown(reported("boom"))).toBeUndefined()
  })

  it("reads an error Firefox still hides, when it came from the script Firefox names", () => {
    const { on, tick } = page()
    const error = Object.assign(new TypeError("null has no price"), { stack: "theirs@https://pay.test/v3.js:1:9" })
    const hidden = (filename: string) => {
      on.setTimeout(() => {
        throw error
      })
      expect(tick).toThrow(error)
      return takeRethrown({ error: undefined, message: "Script error.", filename })
    }
    expect(hidden("https://pay.test/v3.js")?.value).toBe(error)
    expect(hidden("https://other.test/a.js"), "another script").toBeUndefined()
    expect(hidden(""), "no script named").toBeUndefined()
  })

  it("does nothing when it can't read a stack", () => {
    const limit = Error.stackTraceLimit
    Error.stackTraceLimit = 0
    const timer = () => 1
    const on = { setTimeout: timer }
    instrumentCallbacks(on as never)
    Error.stackTraceLimit = limit
    expect(on.setTimeout).toBe(timer)
  })
})

it("lists the page's scripts whose errors the browser hides", () => {
  vi.stubGlobal("location", new URL("https://shop.test/book"))
  vi.stubGlobal("document", {
    scripts: [
      { src: "https://shop.test/app.js", crossOrigin: null },
      { src: "https://js.pay.test/v3/?token=t1", crossOrigin: null },
      { src: "https://stats.test/s.js", crossOrigin: "anonymous" },
      { src: "", crossOrigin: null },
    ],
  })
  expect(hiddenScripts()).toEqual(["https://js.pay.test/v3/?token=[redacted]"])
})
