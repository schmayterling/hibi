import { relative } from 'node:path'

// Node's own test timeout fails a test but can't end its file: a hook awaiting a
// page that never answers keeps the file open and takes a worker for good.
const limit = Number(process.env.CI_FILE_LIMIT_MS) || 20 * 60 * 1000
const apps = new Set()
let stopping

function finishIfEmpty() {
  if (!apps.size) process.exit(1)
}

export function stopAtFileLimit(child, stopTree) {
  if (
    !process.env.NODE_TEST_CONTEXT ||
    child.exitCode !== null ||
    child.signalCode !== null
  )
    return
  const stop = async () => {
    // The app can exit while its tree command is still stopping descendants.
    const exited = new Promise((resolve) => child.once('exit', resolve))
    try {
      await stopTree(child, stopping.signal)
    } catch (error) {
      console.error('Failed to stop Electron', child.pid, error)
    }
    await exited
    apps.delete(stop)
    setImmediate(finishIfEmpty)
  }
  apps.add(stop)
  child.once('exit', () => {
    if (!stopping) apps.delete(stop)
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
    setTimeout(() => {
      stopping.abort()
      process.exit(1)
    }, 1000)
    for (const stop of [...apps]) void stop()
  }, limit).unref()
