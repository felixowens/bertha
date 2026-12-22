// Runs the page's timer, animation frame and event listener callbacks inside a try/catch
// that rethrows. A browser hides an error from another origin's script, or one an in-app
// browser injected, as a bare "Script error."; rethrown from here it keeps its message
// and stack. What a script throws outside a callback stays hidden.

import { parseStack } from "../core/stack.ts"
import type { IngestEvent } from "../core/types.ts"
import type { IngestException, IngestFrame } from "../generated/ingest.ts"

type Fn = (this: unknown, ...args: unknown[]) => unknown
type Owner = Record<string, unknown>
/** The globals this patches: `window`, or a stand-in in tests. */
export type Callbacks = { EventTarget?: { prototype: object } }

const wrappers = new WeakMap<Fn, Fn>()
/** Where this file's two calls sit in the app's bundle, as `file:line:column`. */
const own = new Set<string>()
/** What a callback last threw. The browser reports it right after, as thrown from here. */
let rethrown: { value: unknown } | undefined

/** One wrapper per function, so adding a listener twice still adds it once. */
function wrap(fn: Fn): Fn {
  let wrapper = wrappers.get(fn)
  if (!wrapper) {
    wrapper = function (this: unknown, ...args: unknown[]) {
      try {
        return Reflect.apply(fn, this, args)
      } catch (e) {
        rethrown = { value: e }
        throw e
      }
    }
    wrappers.set(fn, wrapper)
  }
  return wrapper
}

/** Wraps the callback that `owner[name]` takes as argument `at`. */
function patch(owner: Owner, name: string, at: number): void {
  const original = owner[name]
  if (typeof original !== "function") return
  owner[name] = function (this: unknown, ...args: unknown[]) {
    const callback = args[at]
    // A string to eval and an object with handleEvent go through as they are.
    if (typeof callback === "function") args[at] = wrap(callback as Fn)
    // Not Reflect.apply: Firefox then loses which function set the callback.
    return (original as Fn).apply(this, args)
  }
}

/** Finds this file's frames by calling through a patched function. False when the stack can't be read. */
function findOwnFrames(): boolean {
  let stack: string | undefined
  const probe = { run: (callback: () => void) => callback() }
  patch(probe, "run", 0)
  probe.run(() => {
    stack = new Error().stack
  })
  // The callback, its wrapper, `run`, then the patched function that called it.
  const [, wrapper, , patched] = parseStack(stack)
  if (!wrapper?.line || !patched?.line) return false
  own.add(position(wrapper)).add(position(patched))
  return true
}

const position = (f: IngestFrame) => `${f.file}:${f.line}:${f.column}`

/** Does nothing where its own frames can't be told apart: they would change how errors group. */
export function instrumentCallbacks(on: Callbacks): void {
  if (!findOwnFrames()) return
  for (const name of ["setTimeout", "setInterval", "requestAnimationFrame", "requestIdleCallback"]) patch(on as Owner, name, 0)
  const target = on.EventTarget?.prototype as Owner | undefined
  if (!target) return
  patch(target, "addEventListener", 1)
  const remove = target.removeEventListener as Fn
  target.removeEventListener = function (this: unknown, ...args: unknown[]) {
    const wrapper = wrappers.get(args[1] as Fn)
    if (wrapper) Reflect.apply(remove, this, [args[0], wrapper, ...args.slice(2)])
    // Also as it was given: it may have been added before the SDK started.
    return Reflect.apply(remove, this, args)
  }
}

/** The message a browser gives an error it hides. */
export const HIDDEN = /^script error\.?$/i

/**
 * What a callback threw, when this uncaught error is that. The browser's location for it is
 * then this file's: an error with a stack doesn't need one, a thrown string has nothing better.
 */
export function takeRethrown(e: Pick<ErrorEvent, "error" | "message" | "filename">): { value: unknown } | undefined {
  const last = rethrown
  rethrown = undefined
  if (!last || Object.is(last.value, e.error)) return last
  // Firefox still hides an error the engine made (a TypeError) in another origin's script,
  // but names the script. Matching it keeps out one that a caller of ours swallowed.
  const stack = (last.value as Error | null | undefined)?.stack
  if (HIDDEN.test(e.message) && e.filename && typeof stack === "string" && stack.includes(e.filename)) return last
}

/** Takes this file's frames out of an event's stacks, leaving them as the page's code made them. */
export function removeOwnFrames(event: IngestEvent): void {
  if (!own.size) return
  for (let x: IngestException | undefined = event.exception; x; x = x.cause) x.frames = withoutOwn(x.frames)
}

function withoutOwn(frames: IngestFrame[]): IngestFrame[] {
  const kept: IngestFrame[] = []
  let label = ""
  for (const f of frames) {
    if (own.has(position(f))) {
      // Firefox adds who set the callback, as `setTimeout handler*name`. That's the next frame.
      label ||= /^[^*]*\*/.exec(f.function ?? "")?.[0] ?? ""
      continue
    }
    kept.push(label ? { ...f, function: label + (f.function ?? "") } : f)
    label = ""
  }
  return kept
}
