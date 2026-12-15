import { relative } from 'node:path'

// Node's own test timeout fails a test but can't end its file: a hook awaiting a
// page that never answers keeps the file open and takes a worker for good.
const limit = Number(process.env.CI_FILE_LIMIT_MS) || 20 * 60 * 1000
const apps = new Set()

export function stopAtFileLimit(child, stopTree) {
  if (
    !process.env.NODE_TEST_CONTEXT ||
    child.exitCode !== null ||
    child.signalCode !== null
  )
    return
  const stop = () =>
    new Promise((resolve) => {
      child.once('exit', resolve)
      stopTree(child)
    })
  apps.add(stop)
  child.once('exit', () => apps.delete(stop))
}

// Only a file the test runner started: the runner itself outlives any one file.
if (process.env.NODE_TEST_CONTEXT)
  setTimeout(async () => {
    console.error(
      `${relative(process.cwd(), process.argv[1])} did not finish within ${limit / 1000} s; stopping it`,
    )
    // Playwright signals apps on process exit, too late to wait for them here.
    if (apps.size) {
      process.exitCode = 1
      setTimeout(() => process.exit(1), 1000)
      await Promise.allSettled(Array.from(apps, (stop) => stop()))
    }
    process.exit(1)
  }, limit).unref()
