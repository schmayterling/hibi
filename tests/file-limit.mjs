import { relative } from 'node:path'

// Node's own test timeout fails a test but can't end its file: a hook awaiting a
// page that never answers keeps the file open and takes a worker for good.
const limit = Number(process.env.CI_FILE_LIMIT_MS) || 20 * 60 * 1000
const apps = new Set()
let stopping

function finish() {
  stopping.abort()
  process.exit(1)
}

function finishIfEmpty() {
  if (!apps.size) finish()
}

export function stopAtFileLimit(child, stopTree) {
  if (
    !process.env.NODE_TEST_CONTEXT ||
    child.exitCode !== null ||
    child.signalCode !== null
  )
    return
  const stop = async () => {
    try {
      await stopTree(child, stopping.signal)
    } catch (error) {
      console.error('Failed to stop Electron', child.pid, error)
    }
  }
  apps.add(stop)
  child.once('exit', () => {
    apps.delete(stop)
    if (stopping) setImmediate(finishIfEmpty)
  })
  if (stopping) void stop()
}

// Only a file the test runner started: the runner itself outlives any one file.
if (process.env.NODE_TEST_CONTEXT)
  setTimeout(() => {
    console.error(
      `${relative(process.cwd(), process.argv[1])} did not finish within ${limit / 1000} s; stopping it`,
    )
    // Playwright signals apps on process exit, too late to wait for them here.
    process.exitCode = 1
    stopping = new AbortController()
    finishIfEmpty()
    setTimeout(finish, 1000)
    for (const stop of apps) void stop()
  }, limit).unref()
