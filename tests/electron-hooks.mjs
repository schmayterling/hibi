import { AsyncLocalStorage } from 'node:async_hooks'
import test from 'node:test'

// Apps a file's before hooks launch belong to its after hooks.
export const hookLaunch = new AsyncLocalStorage()

// When --test-name-pattern skips every top-level test of a file, node:test runs
// its `after` hooks without waiting for its `before` hooks. Teardown then finds
// no app, and the app launched later keeps the run open forever. (A pattern has
// to match a top-level test: node never runs a skipped test's subtests.)
const setups = []
export function before(fn, options) {
  test.before((context) => {
    const setupLifetime = new AbortController()
    const setup = Promise.resolve().then(() =>
      hookLaunch.run(setupLifetime.signal, () => fn(context)),
    )
    const settled = setup.catch(() => {})
    // A setup that node timed out must not hold teardown back.
    if (Number.isFinite(options?.timeout)) {
      const expired = new Promise((resolve) => {
        const timer = setTimeout(() => {
          setupLifetime.abort()
          resolve()
        }, options.timeout).unref()
        settled.then(() => clearTimeout(timer))
      })
      setups.push(Promise.race([settled, expired]))
    } else setups.push(settled)
    return setup
  }, options)
}
export function after(fn, options) {
  // Waiting for setup must not consume the teardown hook's own timeout.
  test.after(() => Promise.all(setups))
  test.after(fn, options)
}
