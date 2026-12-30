import assert from 'node:assert/strict'
import { execFile, execFileSync, spawnSync } from 'node:child_process'
import { relative } from 'node:path'
import { createInterface } from 'node:readline'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { _electron } from 'playwright'
import { hookLaunch } from './electron-hooks.mjs'
import { stopAtFileLimit } from './file-limit.mjs'
import { windowsNative } from './windows-native.mjs'

export { after, before } from './electron-hooks.mjs'

const execute = promisify(execFile)

const pageErrors = []
const expectedPageErrors = new Set()
/** Lets this test's renderer throw errors matching `pattern`, and fails it if none is thrown. */
export function expectPageError(t, pattern) {
  const entry = { pattern, seen: false }
  expectedPageErrors.add(entry)
  // Reported later: a throw here would skip the hooks that close the test's app.
  t.after(() => {
    expectedPageErrors.delete(entry)
    // A test that failed first has already said what went wrong.
    if (!entry.seen && t.passed)
      pageErrors.push(`no renderer error matched ${pattern} in ${t.name}`)
  })
}
const pageError = (message, text) => {
  const expected = [...expectedPageErrors].filter(({ pattern }) =>
    pattern.test(message),
  )
  for (const entry of expected) entry.seen = true
  if (!expected.length) pageErrors.push(text)
}
const failOnPageErrors = () => {
  const errors = pageErrors.splice(0)
  if (errors.length)
    throw new Error(`unexpected renderer errors:\n${errors.join('\n')}`)
}
// Benchmarks and probes import this file too, and a hook would start a test run in them.
if (/\.test\.m?js$/.test(process.argv[1] ?? '')) {
  test.afterEach(failOnPageErrors)
  // A throw in a root hook would skip the later ones, which close a file's app.
  const reportLeftover = () => {
    if (!pageErrors.length) return
    console.error(
      `unexpected renderer errors:\n${pageErrors.splice(0).join('\n')}`,
    )
    process.exitCode = 1
  }
  test.after(reportLeftover)
  // A file's own after hooks run later still, and can bring a throw of their own.
  process.on('exit', reportLeftover)
  test.beforeEach(enterTest)
  test.afterEach(orphanPendingLaunches)
  test.after(closeOrphanedLaunches)
}

// A test that times out keeps running after node:test has moved on. An app it
// was still launching then would keep the file from ever exiting. Each launch
// uses the caller's signal when setup can outlive the test, otherwise the
// current test's signal. A launch still pending when its test ends is
// closed when it settles; a subtest ending leaves its parent's launch alone.
// (A parent that times out ends its unfinished subtests first.)
const orphanable = new Set()
const running = []
let hooksRan = false
function enterTest(t) {
  running.push(t.signal)
}
function orphanPendingLaunches(t) {
  const index = running.lastIndexOf(t.signal)
  if (index >= 0) running.splice(index, 1)
  for (const launch of orphanable)
    if (launch.owner === t.signal) launch.orphaned = true
}
async function closeOrphanedLaunches() {
  hooksRan = true
  await Promise.all(
    [...orphanable].map(async (launch) => {
      let timer
      const settled = await Promise.race([
        launch.closed.then(() => true),
        new Promise((resolve) => {
          timer = setTimeout(resolve, 30000, false)
        }),
      ])
      clearTimeout(timer)
      if (!settled && launch.child) launch.host.stopElectronTree(launch.child)
    }),
  )
}

// Windows has no ps or lsof: the tree comes from Win32_Process, and which of
// its processes hold a profile file from the Restart Manager.
async function snapshotWindowsProcesses(pid, profile) {
  const look = windowsNative(
    'Get-CimInstance Win32_Process | ForEach-Object { "process`t$($_.ProcessId)`t$($_.ParentProcessId)`t$($_.Name)`t$($_.CommandLine)" }; if ($env:HIBI_PROFILE) { [HibiTestWindows]::Holders($env:HIBI_PROFILE) }',
    { HIBI_PROFILE: profile ?? '' },
  )
  let timer
  const text = await Promise.race([
    look.output,
    new Promise((_, reject) => {
      timer = setTimeout(() => {
        look.child.kill()
        reject(new Error('powershell.exe took over 30 s'))
      }, 30000)
    }),
  ]).finally(() => clearTimeout(timer))
  const processes = new Map()
  const holders = []
  for (const line of text.split(/\r?\n/)) {
    const [kind, ...fields] = line.split('\t')
    if (kind === 'process') {
      const [id, parent, name, ...command] = fields
      processes.set(Number(id), {
        parent: Number(parent),
        name,
        command: command.join('\t'),
      })
    } else if (fields.length === 1)
      holders.push({ pid: Number(kind), path: fields[0] })
  }
  const ids = new Set([pid])
  for (let size = 0; size !== ids.size; ) {
    size = ids.size
    for (const [id, row] of processes) if (ids.has(row.parent)) ids.add(id)
  }
  const tree = [...ids].filter((id) => processes.has(id)).slice(0, 20)
  console.error(
    `electron-shutdown-processes (pid ppid name command):\n${
      tree
        .map((id) => {
          const { parent, name, command } = processes.get(id)
          return `${id} ${parent} ${name} ${command}`.slice(0, 200)
        })
        .join('\n') || 'process tree already exited'
    }`,
  )
  if (profile)
    console.error(
      `electron-shutdown-profile-files:\n${
        [
          ...new Set(
            holders
              .filter((holder) => ids.has(holder.pid))
              .map(
                ({ pid, path }) =>
                  `${processes.get(pid)?.name} ${pid} ${relative(profile, path).replaceAll('\\', '/')}`,
              ),
          ),
        ]
          .slice(0, 25)
          .join('\n') || 'none open'
      }`,
    )
}

export async function snapshotElectronProcesses(pid, profile) {
  if (process.platform === 'win32')
    return snapshotWindowsProcesses(pid, profile).catch((error) => {
      console.error(
        `electron-shutdown-snapshot unavailable: ${String(error.message).slice(0, 240)}`,
      )
    })
  const options = {
    encoding: 'utf8',
    timeout: 2000,
    killSignal: 'SIGKILL',
    maxBuffer: 256 * 1024,
  }
  try {
    const { stdout } = await execute(
      'ps',
      ['-axo', 'pid=,ppid=,pgid='],
      options,
    )
    const rows = stdout.split('\n').flatMap((line) => {
      const match = line.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s*$/)
      return match
        ? [{ pid: +match[1], parent: +match[2], group: +match[3] }]
        : []
    })
    const ids = new Set([pid])
    for (let size = 0; size !== ids.size; ) {
      size = ids.size
      for (const row of rows)
        if (ids.has(row.parent) || row.group === pid) ids.add(row.pid)
    }
    const tree = rows.filter((row) => ids.has(row.pid)).slice(0, 20)
    if (!tree.length) {
      console.error('electron-shutdown-processes: process group already exited')
      return
    }
    const processIds = tree.map((row) => row.pid).join(',')
    const processes = await execute(
      'ps',
      ['-p', processIds, '-o', 'pid=,ppid=,pgid=,etime=,command='],
      options,
    ).catch((error) => {
      if (error.code !== 1 && !error.stdout) throw error
      return { stdout: error.stdout ?? '' }
    })
    console.error(
      `electron-shutdown-processes (pid ppid pgid elapsed command):\n${
        processes.stdout
          .trim()
          .split('\n')
          .map((line) => line.trim().slice(0, 200))
          .join('\n') || 'process group already exited'
      }`,
    )
    if (!processes.stdout.trim()) return
    const files = await execute(
      'lsof',
      ['-nP', '-a', '-p', processIds],
      options,
    ).catch((error) => {
      if (!error.stdout) throw error
      console.error(
        `electron-shutdown-lsof incomplete: ${error.code ?? error.signal}`,
      )
      return { stdout: error.stdout }
    })
    console.error(
      `electron-shutdown-pipes/sockets:\n${files.stdout
        .split('\n')
        .filter(
          (line, index) =>
            index === 0 || /\b(PIPE|FIFO|IPv4|IPv6|unix)\b/.test(line),
        )
        .slice(0, 25)
        .join('\n')
        .slice(0, 2000)}`,
    )
    // A store still being written names what shutdown waits for. Two of
    // Electron's own can still do it, and neither can be turned off: `Extension
    // State/` (opened even with no extension loaded) and
    // `Code Cache/electron-preload/` (written once per profile and preload, so on
    // every launch of a fresh test profile). The app turns off the web-only ones.
    if (profile)
      console.error(
        `electron-shutdown-profile-files:\n${
          [
            ...new Set(
              files.stdout
                .split('\n')
                .filter(
                  (line) => /\bREG\b/.test(line) && line.includes(profile),
                )
                .map((line) => {
                  const [command, id] = line.trim().split(/\s+/)
                  return `${command} ${id} ${line.slice(line.indexOf(profile) + profile.length + 1)}`
                }),
            ),
          ]
            .slice(0, 25)
            .join('\n') || 'none open'
        }`,
      )
  } catch (error) {
    console.error(
      `electron-shutdown-snapshot unavailable: ${String(error.message).slice(0, 240)}`,
    )
  }
}

export function forwardElectronDiagnostics(stderr) {
  const lines = createInterface({ input: stderr })
  lines.on('line', (line) => {
    if (/^electron-(native-modal|main-uncaught) /.test(line))
      console.error(line.slice(0, 32768))
  })
  return lines
}

export function installElectronDiagnostics({ dialog }) {
  process.on('uncaughtExceptionMonitor', (error) => {
    try {
      console.error(
        'electron-main-uncaught',
        JSON.stringify({ stack: error.stack ?? String(error) }),
      )
    } catch {}
  })
  for (const method of [
    'showErrorBox',
    'showMessageBoxSync',
    'showOpenDialogSync',
    'showSaveDialogSync',
  ]) {
    const original = dialog[method].bind(dialog)
    dialog[method] = (...args) => {
      try {
        const options = args.at(-1)
        console.error(
          'electron-native-modal',
          JSON.stringify({
            method,
            title: String(
              method === 'showErrorBox' ? args[0] : (options?.title ?? ''),
            ).slice(0, 200),
            content: String(
              method === 'showErrorBox' ? args[1] : (options?.message ?? ''),
            ).slice(0, 800),
            detail: String(options?.detail ?? '').slice(0, 800),
          }),
        )
      } catch {}
      return original(...args)
    }
  }
}

// A replacement that beats the app's own registration makes that registration
// throw, and with it startup ("Hibi could not start"). The app registers every
// handler before its first window, so tests replace them after firstWindow().
export function refuseEarlyIpcReplacements({ ipcMain }) {
  const remove = ipcMain.removeHandler.bind(ipcMain)
  ipcMain.removeHandler = (channel) => {
    if (!ipcMain._invokeHandlers.has(channel))
      throw new Error(
        `${channel} has no handler to replace yet; replace IPC handlers after app.firstWindow()`,
      )
    remove(channel)
  }
}

export function showElectronTestWindows({ app, BrowserWindow }) {
  const closing = new WeakSet()
  const revealed = new WeakSet()
  const show = (window) => {
    if (closing.has(window) || window.isDestroyed() || revealed.has(window))
      return
    try {
      if (window.webContents.getURL().startsWith('hibi-analysis:')) return
      window.setFocusable(true)
      window.show()
      window.focus()
      revealed.add(window)
    } catch (error) {
      // A test's destroy() arrives as an inspector interrupt, so it can land
      // between any two of these calls. Uncaught, Electron's error box would
      // block the main process.
      if (!window.isDestroyed()) throw error
    }
  }
  const watch = (window) => {
    window.on('close', () => closing.add(window))
    window.once('ready-to-show', () => show(window))
  }
  app.on('before-quit', () => {
    for (const window of BrowserWindow.getAllWindows()) closing.add(window)
  })
  app.on('browser-window-created', (_event, window) => watch(window))
  for (const window of BrowserWindow.getAllWindows()) {
    watch(window)
    show(window)
  }
}

function drainElectronStdio(child) {
  for (const stream of child.stdio ?? [child.stdout, child.stderr])
    stream?.destroy()
}

// Playwright can wait for inherited stdio to close after Electron itself exits.
export function waitForElectronExit(child, closePromise, drainStdio = true) {
  return new Promise((resolve, reject) => {
    let settled = false
    let closeSettled = false
    let exited = false
    const finish = (error) => {
      if (settled) return
      settled = true
      child.off('exit', onExit)
      if (error) reject(error)
      else resolve()
    }
    const onExit = (code, signal) => {
      exited = true
      if (drainStdio) drainElectronStdio(child)
      if (code !== 0 || signal !== null) {
        finish(new Error(`Electron exited with code ${code}, signal ${signal}`))
        return
      }
      if (closeSettled) finish()
    }
    child.once('exit', onExit)
    closePromise.then(
      () => {
        closeSettled = true
        if (exited) finish()
      },
      (error) => finish(error),
    )
    if (child.exitCode !== null || child.signalCode !== null) {
      onExit(child.exitCode, child.signalCode)
    }
  })
}

export function waitForElectronShutdown(
  child,
  closePromise,
  platform = process.platform,
  waitForTransport = false,
) {
  // Windows keeps profile databases locked until Chromium descendants close.
  return waitForElectronExit(
    child,
    closePromise,
    !waitForTransport && platform !== 'win32',
  )
}

/**
 * Every process's command line, with what stops it: its process group, or on
 * Windows, which has no groups, its process id.
 */
export function processCommandLines() {
  if (process.platform !== 'win32')
    return execFileSync('ps', ['-axo', 'pgid=,command='], { encoding: 'utf8' })
      .split('\n')
      .flatMap((line) => {
        const match = line.match(/^\s*(\d+)\s+(.*)$/)
        return match ? [{ id: Number(match[1]), command: match[2] }] : []
      })
  const rows = execFileSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId)`t$($_.CommandLine)" }',
    ],
    { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 },
  )
  return rows.split(/\r?\n/).flatMap((line) => {
    const tab = line.indexOf('\t')
    if (tab < 1) return []
    return [{ id: Number(line.slice(0, tab)), command: line.slice(tab + 1) }]
  })
}

const taskkillArgs = (child) => ['/PID', String(child.pid), '/T', '/F']

export function stopElectronTree(child) {
  if (process.platform === 'win32') {
    if (child.exitCode !== null || child.signalCode !== null) return
    const result = spawnSync('taskkill', taskkillArgs(child), {
      windowsHide: true,
      timeout: 5000,
    })
    if (result.status === 0) return
  } else {
    // Playwright's Unix process group can outlive its Electron leader.
    try {
      process.kill(-child.pid, 'SIGKILL')
      return
    } catch {
      // Fall back to the main process if the group has already exited.
    }
  }
  killElectron(child)
}

function killElectron(child) {
  if (child.exitCode === null && child.signalCode === null)
    child.kill('SIGKILL')
}

// Local tests never take desktop focus. Hosted runners use their isolated desktop
// so Linux compositors keep painting frames and delivering native keyboard input.
export const showTestWindows =
  (process.env.GITHUB_ACTIONS === 'true' && !!process.env.GITHUB_RUN_ID) ||
  process.env.HIBI_TEST_SHOW_WINDOWS === '1'
// Cold native GPU startup on Xvfb can outlive main and hold its stdio open.
export const electronGpuArgs =
  showTestWindows && process.platform === 'linux'
    ? ['--use-gl=angle', '--use-angle=swiftshader']
    : []
const electronHost = {
  launch: (options) => _electron.launch(options),
  showTestWindows,
  snapshotElectronProcesses,
  stopElectronTree,
}

export const electron = {
  /**
   * Autosave starts off, so an edited note stays unsaved however slow the run.
   * A test about autosave, or about what it saves, launches with `autosave: true`.
   * After asynchronous setup, pass `signal: t.signal` to keep the original owner.
   */
  launch({ host = electronHost, signal, ...options }) {
    const hook = hookLaunch.getStore()
    const lifetime = hook ?? signal
    if (lifetime?.aborted) return Promise.reject(lifetime.reason)
    const launch = { owner: signal ?? running.at(-1), host }
    let launching = electron.launchApp(options, launch).catch((error) => {
      // A failure after spawn leaves the caller without an app to close.
      if (launch.child) {
        host.stopElectronTree(launch.child)
        drainElectronStdio(launch.child)
      }
      throw error
    })
    if (lifetime)
      launching = launching.then(async (application) => {
        // A timed-out setup can finish launching after teardown found no app.
        if (!lifetime.aborted) return application
        await application.close()
        throw lifetime.reason
      })
    if (hook) return launching
    orphanable.add(launch)
    launch.closed = launching
      .then(
        async (application) => {
          if (launch.orphaned || hooksRan)
            await application.close().catch(() => {})
        },
        () => {},
      )
      .finally(() => orphanable.delete(launch))
    return launching
  },
  async launchApp(
    { diagnostics = true, autosave = false, positionalArgs = [], ...options },
    launch,
  ) {
    const { host } = launch
    const application = await host.launch({
      ...options,
      env: {
        HIBI_TEST_ADDON_REVOCATIONS_URL: new URL(
          './fixtures/no-addon-revocations.json',
          import.meta.url,
        ).href,
        ...(options.env ?? process.env),
      },
      args: [
        ...(autosave
          ? []
          : [
              '-r',
              fileURLToPath(
                new URL('./fixtures/autosave-off.cjs', import.meta.url),
              ),
            ]),
        ...options.args,
        '--hibi-test',
        ...electronGpuArgs,
        ...(positionalArgs.length ? ['--', ...positionalArgs] : []),
      ],
    })
    // Playwright disposes the process handle once the app has exited.
    const launched = application.process()
    launch.child = launched
    stopAtFileLimit(launched, async (child, signal) => {
      if (process.platform !== 'win32' || host !== electronHost)
        return host.stopElectronTree(child)
      // At the cutoff the worker exits before an async rejection can run.
      signal.addEventListener('abort', () => killElectron(child), {
        once: true,
      })
      try {
        await execute('taskkill', taskkillArgs(child), {
          windowsHide: true,
          signal,
        })
      } catch (error) {
        killElectron(child)
        throw error
      }
    })
    const observeStartup = (page) => {
      if (page.hibiStartupTrace) return
      const requests = new Map()
      const history = []
      const navigation = []
      const append = (rows, value) => {
        if (rows.length === 32) rows.shift()
        rows.push(value)
      }
      page.hibiStartupTrace = { requests, history, navigation }
      page.on('framenavigated', (frame) =>
        append(navigation, {
          url: frame.url().slice(0, 1024),
          mainFrame: frame === page.mainFrame(),
          at: Date.now(),
        }),
      )
      page.on('request', (request) => {
        if (requests.size >= 32) return
        requests.set(request, {
          url: request.url().slice(0, 1024),
          type: request.resourceType(),
          at: Date.now(),
          status: null,
        })
      })
      page.on('response', (response) => {
        const request = requests.get(response.request())
        if (request) request.status = response.status()
      })
      const finished = (request) => {
        const record = requests.get(request)
        if (!record) return
        requests.delete(request)
        append(history, {
          ...record,
          elapsedMs: Date.now() - record.at,
          error: request.failure()?.errorText?.slice(0, 200),
        })
      }
      page.on('requestfinished', finished)
      page.on('requestfailed', finished)
    }
    application.on?.('window', observeStartup)
    for (const page of application.windows?.() ?? []) observeStartup(page)
    let quit = false
    let onQuit
    forwardElectronDiagnostics(launched.stderr).on('line', (line) => {
      if (quit || line !== 'electron-main-quit') return
      quit = true
      onQuit?.()
    })
    // A page that stopped answering never answers a detach either.
    const context = application.context?.()
    if (context?.newCDPSession) {
      const open = context.newCDPSession.bind(context)
      context.newCDPSession = async (...args) => {
        const session = await open(...args)
        const detach = session.detach.bind(session)
        session.detach = () =>
          Promise.race([
            detach(),
            new Promise((resolve) => setTimeout(resolve, 5000).unref()),
          ])
        return session
      }
    }
    const close = application.close.bind(application)
    const quitTrace = {
      notInstalled: true,
      seen: 0,
      dropped: 0,
      clipped: 0,
      errors: 0,
      producerErrors: 0,
      windowLimit: false,
      writerLimit: false,
      beforeQuitSeen: false,
      willQuitSeen: false,
      quitSeen: false,
      windowAllClosedSeen: false,
      detached: false,
      lastReceivedAt: null,
      rows: [],
    }
    let slowStartTimer
    let slowStart
    let closing = false
    application.close = async ({ waitForTransport = false } = {}) => {
      closing = true
      clearTimeout(slowStartTimer)
      // A failed startup wait closes the app; let its report finish first.
      await slowStart
      const child = launched
      let timer, diagnosticTimer, stopTimer
      try {
        diagnosticTimer = setTimeout(() => {
          try {
            console.error(
              'electron-shutdown-pending',
              JSON.stringify({
                pid: child.pid,
                exitCode: child.exitCode,
                signalCode: child.signalCode,
                profile: child.spawnargs
                  ?.find((arg) => arg.startsWith('--user-data-dir='))
                  ?.slice(0, 256),
                pipes: child.stdio?.slice(0, 8).map(
                  (stream) =>
                    stream && {
                      destroyed: stream.destroyed,
                      closed: stream.closed,
                    },
                ),
                quit: {
                  ...quitTrace,
                  ageMs:
                    quitTrace.lastReceivedAt === null
                      ? null
                      : Math.round(
                          performance.now() - quitTrace.lastReceivedAt,
                        ),
                  scope: 'first-before-quit',
                  eventTimeOnly: true,
                  unavailable: !quitTrace.beforeQuitSeen,
                  unknown: true,
                },
              }),
            )
          } catch {}
          // Start while the processes still exist; the 20s kill never waits for it.
          void host.snapshotElectronProcesses(child.pid).catch(() => {})
        }, 3000)
        diagnosticTimer.unref()
        const pendingClose = close()
        let stopped = false
        await Promise.race([
          waitForElectronShutdown(
            child,
            pendingClose,
            process.platform,
            waitForTransport,
          ).catch((error) => {
            if (!stopped) throw error
          }),
          new Promise((_, reject) => {
            timer = setTimeout(() => {
              reject(new Error('Electron test cleanup exceeded 20 seconds'))
            }, 20000)
            // Hibi's quit work is done once `quit` is emitted. Chromium's own
            // teardown after it can take more than 20 s on a loaded machine; it
            // waits up to 10 s for the network service alone.
            onQuit = () => {
              clearTimeout(timer)
              // A clean exit can still leave Playwright's close pending.
              timer = setTimeout(() => {
                reject(
                  new Error(
                    'Electron post-quit cleanup did not finish within 20 seconds',
                  ),
                )
              }, 20000)
              stopTimer = setTimeout(async () => {
                if (child.exitCode !== null || child.signalCode !== null) return
                console.error(
                  'electron-shutdown-after-quit: still running 15 s after quit; stopping it',
                )
                // Say what is still running, and in which store, before it goes.
                await host
                  .snapshotElectronProcesses(
                    child.pid,
                    child.spawnargs
                      ?.find((arg) => arg.startsWith('--user-data-dir='))
                      ?.slice('--user-data-dir='.length)
                      .replace(/^\/private(?=\/)/, ''),
                  )
                  .catch(() => {})
                if (
                  !onQuit ||
                  child.exitCode !== null ||
                  child.signalCode !== null
                )
                  return
                stopped = true
                host.stopElectronTree(child)
              }, 15000)
            }
            if (quit) onQuit()
          }),
        ])
      } catch (error) {
        host.stopElectronTree(child)
        drainElectronStdio(child)
        throw error
      } finally {
        onQuit = undefined
        clearTimeout(stopTimer)
        clearTimeout(timer)
        clearTimeout(diagnosticTimer)
      }
    }
    const report = (page) => {
      page.on('pageerror', (error) => {
        // Playwright leaves the stack empty when the error has no frames.
        const text = error.stack || String(error)
        console.error('electron-renderer-uncaught', text)
        pageError(error.message, text)
      })
      // CodeMirror carries on after a throw in a widget, a plugin or a
      // listener, and logging it under these names is all it does.
      page.on('console', (message) => {
        const text = message.text()
        if (
          message.type() === 'error' &&
          /^(widget|editor exception|CodeMirror plugin crashed|update listener|doc view update listener|scroll handler|hover tooltip|completion info):/.test(
            text,
          )
        )
          pageError(text, text)
      })
    }
    application.context?.().on('page', report)
    for (const page of application.windows?.() ?? []) report(page)
    if (diagnostics) {
      await application.evaluate(installElectronDiagnostics)
      await application.evaluate(refuseEarlyIpcReplacements)
      await application.evaluate(({ app }) =>
        app.once('quit', () => console.error('electron-main-quit')),
      )
    }
    // Names the quit phase a slow shutdown stopped in.
    if (diagnostics || host.showTestWindows) {
      // The inspector may already be closed; keep only validated stdout events.
      let detachQuitTrace
      try {
        const child = launched
        const prefix = 'hibi-test-quit '
        const events = [
          'armed',
          'before-quit',
          'will-quit',
          'quit',
          'window-all-closed',
          'browser-window-created',
          'window-state',
          'close',
          'closed',
          'window-limit',
          'writer-limit',
          'observer-error',
        ]
        const windowEvents = [
          'browser-window-created',
          'window-state',
          'close',
          'closed',
        ]
        let partial = '',
          skipping = false,
          active = true
        const bump = (key) => {
          quitTrace[key] = Math.min(999999, quitTrace[key] + 1)
        }
        const onData = (chunk) => {
          if (!active) return
          try {
            if (chunk.length > 4096) {
              bump('clipped')
              partial = ''
              skipping = true
              return
            }
            let text = String(chunk)
            if (skipping) {
              const end = text.indexOf('\n')
              if (end < 0) return
              text = text.slice(end + 1)
              skipping = false
            }
            const lines = (partial + text).split(/\r?\n/)
            partial = lines.pop()
            if (Buffer.byteLength(partial) > 160) {
              partial = ''
              skipping = true
              bump('clipped')
            }
            for (const line of lines) {
              if (!line.startsWith(prefix)) continue
              if (line.length > 160 || !/^[\x20-\x7e]*$/.test(line)) {
                bump('clipped')
                continue
              }
              let row
              try {
                row = JSON.parse(line.slice(prefix.length))
              } catch {
                bump('errors')
                continue
              }
              if (
                !Array.isArray(row) ||
                row.length !== 7 ||
                !events.includes(row[0]) ||
                !Number.isSafeInteger(row[1]) ||
                row[1] < 0 ||
                !Number.isSafeInteger(row[2]) ||
                row[2] < 0 ||
                !['app', 'addon', 'analysis', 'other'].includes(row[3]) ||
                ![true, false, null].includes(row[4]) ||
                ![true, false, null].includes(row[5]) ||
                !Number.isInteger(row[6]) ||
                row[6] < 0 ||
                row[6] > 999999 ||
                (windowEvents.includes(row[0])
                  ? row[2] === 0
                  : row[2] !== 0 ||
                    row[3] !== 'other' ||
                    row[4] !== null ||
                    row[5] !== null)
              ) {
                bump('errors')
                continue
              }
              bump('seen')
              quitTrace.lastReceivedAt = performance.now()
              quitTrace.producerErrors = Math.max(
                quitTrace.producerErrors,
                row[6],
              )
              if (row[0] === 'armed') quitTrace.notInstalled = false
              if (row[0] === 'before-quit') quitTrace.beforeQuitSeen = true
              if (row[0] === 'will-quit') quitTrace.willQuitSeen = true
              if (row[0] === 'quit') quitTrace.quitSeen = true
              if (row[0] === 'window-all-closed')
                quitTrace.windowAllClosedSeen = true
              if (row[0] === 'window-limit') quitTrace.windowLimit = true
              if (row[0] === 'writer-limit') quitTrace.writerLimit = true
              if (quitTrace.rows.length === 24) {
                quitTrace.rows.splice(6, 1)
                bump('dropped')
              }
              quitTrace.rows.push(row)
            }
          } catch {
            bump('errors')
          }
        }
        detachQuitTrace = () => {
          if (!active) return
          active = false
          quitTrace.detached = true
          partial = ''
          try {
            child.stdout?.off('data', onData)
            child.stdout?.off('close', detachQuitTrace)
            child.off('exit', detachQuitTrace)
            child.off('close', detachQuitTrace)
          } catch {
            bump('errors')
          }
        }
        child.stdout?.on('data', onData)
        child.stdout?.once('close', detachQuitTrace)
        child.once('exit', detachQuitTrace)
        child.once('close', detachQuitTrace)
      } catch {
        detachQuitTrace?.()
        quitTrace.errors = Math.min(999999, quitTrace.errors + 1)
      }
      await application.evaluate(({ app, BrowserWindow }) => {
        // Event-time evidence only: no earlier window history or private quit state.
        try {
          const prefix = 'hibi-test-quit '
          const states = new Map()
          let rows = 0,
            bytes = 0,
            errors = 0,
            halted = false
          let inQuitScope = false,
            windowLimit = false
          const write = (event, state) => {
            if (halted) return
            try {
              const at = Math.round(process.uptime() * 1000)
              const data = state ?? {
                id: 0,
                kind: 'other',
                visible: null,
                destroyed: null,
              }
              let line =
                prefix +
                JSON.stringify([
                  event,
                  at,
                  data.id,
                  data.kind,
                  data.visible,
                  data.destroyed,
                  errors,
                ])
              let size = Buffer.byteLength(line) + 1
              if (rows === 31 || size > 160 || bytes + size > 3936) {
                line =
                  prefix +
                  JSON.stringify([
                    'writer-limit',
                    at,
                    0,
                    'other',
                    null,
                    null,
                    errors,
                  ])
                size = Buffer.byteLength(line) + 1
                halted = true
              }
              rows++
              bytes += size
              console.log(line)
            } catch {
              errors = Math.min(999999, errors + 1)
            }
          }
          const limitWindows = () => {
            if (windowLimit) return
            windowLimit = true
            write('window-limit')
          }
          const watch = (window, event) => {
            try {
              const id = window.id
              let state = states.get(id)
              if (!state) {
                if (states.size === 8) {
                  limitWindows()
                  return
                }
                state = { id, kind: 'other', visible: null, destroyed: null }
                states.set(id, state)
                window.on('close', () => watch(window, 'close'))
                window.once('closed', () => {
                  state.visible = false
                  state.destroyed = true
                  write('closed', state)
                })
              }
              try {
                state.destroyed = window.isDestroyed()
                state.visible = state.destroyed ? false : window.isVisible()
                if (!state.destroyed) {
                  const url = window.webContents.getURL()
                  state.kind =
                    url === 'app://hibi/'
                      ? 'app'
                      : url.startsWith('app://hibi/addon-window.html')
                        ? 'addon'
                        : url.startsWith('hibi-analysis:')
                          ? 'analysis'
                          : 'other'
                }
              } catch {
                state.visible = null
                state.destroyed = null
                errors = Math.min(999999, errors + 1)
              }
              write(event, state)
            } catch {
              errors = Math.min(999999, errors + 1)
              write('observer-error')
            }
          }
          app.on('before-quit', () => {
            inQuitScope = true
            write('before-quit')
            try {
              const windows = BrowserWindow.getAllWindows()
              for (const window of windows.slice(0, 8))
                watch(window, 'window-state')
              if (windows.length > 8) limitWindows()
            } catch {
              errors = Math.min(999999, errors + 1)
              write('observer-error')
            }
          })
          app.on('browser-window-created', (_event, window) => {
            if (inQuitScope) watch(window, 'browser-window-created')
          })
          for (const event of ['will-quit', 'quit', 'window-all-closed'])
            app.on(event, () => write(event))
          write('armed')
        } catch {}
      })
    }
    if (host.showTestWindows) {
      await application.evaluate(showElectronTestWindows)
      const reportSlowStart = async () => {
        try {
          const page = application.windows()[0]
          if (!page || page.isClosed()) return
          let readinessTimer
          const ready = await Promise.race([
            page
              .evaluate(() => {
                const editor = document.querySelector('.editor-page')
                const input = editor?.querySelector(
                  '.cm-content[contenteditable="true"]',
                )
                return !!(
                  input &&
                  !editor.closest('[inert], [hidden], [aria-hidden="true"]') &&
                  editor.getAttribute('aria-busy') !== 'true' &&
                  input.getClientRects().length &&
                  getComputedStyle(input).visibility !== 'hidden'
                )
              })
              .catch(() => false),
            new Promise((resolve) => {
              readinessTimer = setTimeout(() => resolve(false), 1000)
              readinessTimer.unref()
            }),
          ])
          clearTimeout(readinessTimer)
          if (ready) return
          const snapshot = await startupDiagnostics(application, page)
          const dom = snapshot.renderer.dom
          if (
            dom?.settingsOpen ||
            dom?.sourceMode ||
            dom?.recoveryOpen ||
            dom?.editorHidden
          )
            return
          if (dom?.visibleEditable) return
          console.error('slow editor startup:', JSON.stringify(snapshot))
        } catch {
          // Diagnostics must not change test results.
        }
      }
      slowStartTimer = setTimeout(() => {
        if (closing) return
        slowStart = reportSlowStart()
      }, 4000)
      slowStartTimer.unref()
    }
    return application
  },
}

function startupEntries({ BrowserWindow } = {}) {
  const doc = globalThis.document
  const editor = doc?.querySelector('.editor-page')
  const panel = doc?.querySelector('#document-editor-panel')
  const formatted = panel?.querySelector('.rich-pane .cm-content')
  const input = editor?.querySelector('.cm-content[contenteditable="true"]')
  const recovery = doc?.querySelector('.recovery-screen')
  const entries = performance
    .getEntries()
    .filter((entry) => entry.name.startsWith('hibi:'))
  const recent = entries.slice(-20)
  const active = doc?.activeElement
  const menus = [
    ...(doc?.querySelectorAll('[role="menu"][aria-label="Editor actions" i]') ??
      []),
  ]
  const histories = [
    ...(doc?.querySelectorAll('dialog.app-dialog[aria-label="History" i]') ??
      []),
  ]
  const palettes = [...(doc?.querySelectorAll('dialog.command-palette') ?? [])]
  const text = (value, limit = 80) => String(value ?? '').slice(0, limit)
  return {
    dom: doc && {
      readyState: doc.readyState,
      appBusy: doc.querySelector('.app')?.getAttribute('aria-busy'),
      editorPanelBusy: panel?.getAttribute('aria-busy'),
      formattedReadOnly: formatted?.getAttribute('aria-readonly'),
      formattedContentEditable: formatted?.getAttribute('contenteditable'),
      editorBusy: editor?.getAttribute('aria-busy'),
      editorInert: editor?.inert,
      editorHidden: editor?.hidden,
      visibleEditable: !!(
        input &&
        !editor.closest('[inert], [hidden], [aria-hidden="true"]') &&
        editor.getAttribute('aria-busy') !== 'true' &&
        input.getClientRects().length &&
        getComputedStyle(input).visibility !== 'hidden'
      ),
      settingsOpen: !!doc.querySelector('.settings-screen:not([hidden])'),
      sourceMode: !!doc.querySelector(
        '.editor-panes.mode-markdown, .editor-panes.mode-side-by-side',
      ),
      recoveryOpen: !!recovery,
      recovery: recovery && {
        heading: recovery.querySelector('h1')?.textContent?.slice(0, 120),
        body: recovery
          .querySelector('.recovery-content > p')
          ?.textContent?.slice(0, 160),
        draftStatus: recovery
          .querySelector('.recovery-draft span:last-child')
          ?.textContent?.slice(0, 80),
      },
      loading: doc.querySelectorAll('.loading-screen').length,
      editable: doc.querySelectorAll(
        '.rich-pane .cm-content[contenteditable="true"]',
      ).length,
      sourceEditable: doc.querySelectorAll(
        '.source-pane .cm-content[contenteditable="true"]',
      ).length,
      nativeFocus: Document.prototype.hasFocus.call(doc),
      activeElement: active && {
        tag: text(active.tagName),
        role: text(active.getAttribute('role')),
        ariaLabel: text(active.getAttribute('aria-label')),
        class: text(active.getAttribute('class'), 120),
      },
      startup: {
        screens: doc.querySelectorAll('.startup-placeholder').length,
        dismissButtons: [
          ...doc.querySelectorAll(
            '.startup-placeholder .startup-actions button',
          ),
        ].filter((button) =>
          /dismiss this screen/i.test(text(button.textContent)),
        ).length,
        documentTabs: doc.querySelectorAll('.document-tabs [role="tab"]')
          .length,
      },
      editorMenus: {
        count: menus.length,
        samples: menus.slice(0, 2).map((menu) => {
          const items = [...menu.querySelectorAll('[role="menuitem"]')]
          return {
            open: menu.matches(':popover-open'),
            itemCount: items.length,
            itemLabels: items
              .slice(0, 4)
              .map((item) =>
                text(
                  item.getAttribute('aria-label') ??
                    item.querySelector('.command-label')?.textContent ??
                    item.textContent,
                ),
              ),
          }
        }),
      },
      historyDialogs: {
        count: histories.length,
        samples: histories.slice(0, 2).map((dialog) => {
          const lists = dialog.querySelectorAll(
            '[role="listbox"][aria-label="Points to return to" i]',
          )
          const options = [
            ...dialog.querySelectorAll(
              '[role="listbox"][aria-label="Points to return to" i] [role="option"]',
            ),
          ]
          const last = options.at(-1)
          return {
            open: dialog.open,
            closing: dialog.classList.contains('closing'),
            listCount: lists.length,
            optionCount: options.length,
            lastOption: last && {
              selected: last.getAttribute('aria-selected') === 'true',
              label: text(last.textContent),
            },
          }
        }),
      },
      palette: {
        openCount: palettes.filter((dialog) => dialog.open).length,
        closingCount: palettes.filter((dialog) =>
          dialog.classList.contains('closing'),
        ).length,
      },
    },
    stages: [
      ...new Set([
        ...entries.filter((entry) => entry.entryType === 'mark').slice(0, 24),
        ...recent,
      ]),
    ].map((entry) => ({
      name: entry.name.slice(5, 85),
      at: Math.round(entry.startTime),
      ms: Math.round(entry.duration),
      status: entry.detail?.status,
    })),
    windows:
      !doc &&
      BrowserWindow?.getAllWindows()
        .slice(0, 4)
        .map((window) => ({
          visible: window.isVisible(),
          focused: window.isFocused(),
          loading: window.webContents.isLoading(),
          mainFrameLoading: window.webContents.isLoadingMainFrame(),
          url: window.webContents.getURL().slice(0, 1024),
          frameUrl: window.webContents.mainFrame.url.slice(0, 1024),
        })),
  }
}

// Use only after a readiness failure. Keep the original assertion error intact.
export async function startupDiagnostics(application, page) {
  const bounded = async (request) => {
    let timer
    try {
      return await Promise.race([
        request.catch(() => ({ unavailable: true })),
        new Promise((resolve) => {
          timer = setTimeout(() => resolve({ unavailable: true }), 1000)
          timer.unref()
        }),
      ])
    } finally {
      clearTimeout(timer)
    }
  }
  const [renderer, main, consoleErrors, pageErrors] = await Promise.all([
    bounded(page.evaluate(startupEntries)),
    bounded(
      application
        ? application.evaluate(startupEntries)
        : Promise.resolve({ unavailable: true }),
    ),
    bounded(
      page.consoleMessages().then((messages) =>
        messages
          .filter((message) => message.type() === 'error')
          .slice(-3)
          .map((message) => message.text().slice(0, 800)),
      ),
    ),
    bounded(
      page.pageErrors({ filter: 'all' }).then((errors) =>
        errors.slice(-3).map((error) => ({
          message: error.message.slice(0, 800),
          stack: error.stack?.slice(0, 800),
        })),
      ),
    ),
  ])
  const trace = page.hibiStartupTrace
  return {
    renderer,
    main,
    consoleErrors,
    pageErrors,
    navigation: {
      url: page.url().slice(0, 1024),
      frames: page
        .frames()
        .slice(0, 8)
        .map((frame) => frame.url().slice(0, 1024)),
      events: trace?.navigation ?? [],
    },
    resources: {
      pending: [...(trace?.requests.values() ?? [])].map((record) => ({
        ...record,
        elapsedMs: Date.now() - record.at,
      })),
      recent: trace?.history ?? [],
    },
  }
}

export async function waitForDocumentEditor(
  application,
  page,
  { name = 'Document editor', timeout } = {},
) {
  try {
    // A visible textbox can still belong to an inert addon or a pending tab.
    await page
      .locator(
        '.app[aria-busy="false"] #document-editor-panel[aria-busy="false"]',
      )
      .getByRole('textbox', { name, exact: true })
      .and(
        page.locator(
          '[contenteditable="true"]:not([aria-readonly="true"]):not([inert] *)',
        ),
      )
      .and(
        page.locator(
          ':not(.cm-content), [data-source-ready="true"] .cm-content',
        ),
      )
      .waitFor({ timeout })
  } catch (error) {
    try {
      console.error(
        'document editor startup:',
        JSON.stringify(await startupDiagnostics(application, page)),
      )
    } catch {
      // Preserve the original Playwright failure if diagnostics cannot run.
    }
    throw error
  }
}

/**
 * The formatted view's editor once the document editor is ready. `reload`
 * reloads the window first, so init scripts and stored settings apply.
 */
export async function waitForFormattedEditor(
  application,
  page,
  { reload = false } = {},
) {
  await waitForDocumentEditor(application, page, { timeout: 30000 })
  // A note can open in a table cell, whose cell editor has its own .cm-content.
  const editor = page.locator(
    '.rich-pane .hibi-formatted .cm-content:not(.hibi-lp-cell-editor *)',
  )
  if (reload) {
    await page.waitForURL('app://hibi/', { waitUntil: 'commit' })
    await page.reload({ waitUntil: 'commit' })
    await page.waitForLoadState('load')
    await waitForDocumentEditor(application, page, { timeout: 30000 })
  }
  await editor.waitFor({ timeout: 30000 })
  assert.equal(await editor.getAttribute('aria-label'), 'Document editor')
  return editor
}

/**
 * Run `open`, which shows another document, and wait for that document's
 * editor. The window mounts a new editor for each document, and the one shown
 * before stays ready until it is replaced, also while a screen such as
 * settings hides it.
 */
export async function openInDocumentEditor(application, page, open, options) {
  const shown = await page
    .locator('#document-editor-panel')
    .getByRole('textbox', {
      name: options?.name ?? 'Document editor',
      exact: true,
      includeHidden: true,
    })
    .elementHandles()
  try {
    await open()
    for (const editor of shown)
      await waitForAsync(page, (editor) => !editor.isConnected, editor, {
        label: 'the editor shown before the open is replaced',
        ...(options?.timeout === undefined ? {} : { timeout: options.timeout }),
      })
  } finally {
    await Promise.all(shown.map((editor) => editor.dispose()))
  }
  await waitForDocumentEditor(application, page, options)
}

export const APP_STATE_TIMEOUT = 7000
// This Playwright build treats Promise-valued waitForFunction predicates as
// truthy before they resolve. Evaluate and await async checks in the host.
export async function waitForAsync(
  page,
  predicate,
  arg,
  { timeout = APP_STATE_TIMEOUT, polling = 30, label = predicate } = {},
) {
  const started = performance.now()
  const deadline = started + timeout
  let attempts = 0
  let deadlineTimer
  let pollTimer
  let unsynced = ''
  const timedOut = () =>
    new Error(
      `async condition did not settle after ${Math.round(performance.now() - started)} ms (${attempts} checks): ${label}${unsynced}`,
    )
  const expired = new Promise((_, reject) => {
    deadlineTimer = setTimeout(() => reject(timedOut()), timeout)
  })
  try {
    for (;;) {
      if (performance.now() >= deadline) throw timedOut()
      attempts++
      const ready = await Promise.race([
        page.evaluate(predicate, arg).catch((error) => {
          // A read raced the renderer's newer edits to main; the next check sees them.
          if (!/local edits waiting to synchronize/.test(error?.message))
            throw error
          unsynced = ` (last check: ${error.message})`
          return false
        }),
        expired,
      ])
      if (performance.now() >= deadline) throw timedOut()
      if (ready) return
      await Promise.race([
        new Promise((resolve) => {
          pollTimer = setTimeout(resolve, polling)
        }),
        expired,
      ])
    }
  } catch (error) {
    // Most conditions read the document; its state says why one did not settle.
    if (
      error?.message?.startsWith('async condition did not settle') &&
      typeof page.isClosed === 'function' &&
      !page.isClosed()
    ) {
      const { message } = error
      error.message += ` (page: ${JSON.stringify(
        await Promise.race([
          page
            .evaluate(async () => {
              const current = await window.hibi?.getDocument?.()
              const focus = document.activeElement
              return {
                document: current && [
                  current.name,
                  current.markdown?.slice(0, 300),
                ],
                viewport: [innerWidth, innerHeight, devicePixelRatio],
                focus: focus && {
                  tag: focus.tagName,
                  label: focus.getAttribute('aria-label'),
                  editable: focus.isContentEditable,
                },
                editors: [...document.querySelectorAll('.cm-content')]
                  .slice(0, 4)
                  .map((editor) => ({
                    label: editor.getAttribute('aria-label'),
                    editable: editor.isContentEditable,
                    readOnly: editor.getAttribute('aria-readonly'),
                  })),
              }
            })
            .catch(() => null),
          new Promise((resolve) => setTimeout(resolve, 1000, null)),
        ]),
      )})`
      // V8 formats a stack read only after this with the new message already.
      if (!error.stack?.includes(error.message))
        error.stack = error.stack?.replace(message, () => error.message)
    }
    throw error
  } finally {
    clearTimeout(deadlineTimer)
    clearTimeout(pollTimer)
  }
}

export function waitForAppState(page, check, timeout = 10000) {
  return waitForAsync(page, check, undefined, { timeout, polling: 100 })
}

// A background addon starts after the editor is ready; its commands bind
// their shortcuts and join the menus only then.
export function waitForAddonShortcut(page, id) {
  return waitForAsync(
    page,
    async (id) =>
      (await window.hibi.getAddonHotkeys()).some(
        (binding) => binding.id === id && binding.effectiveShortcut,
      ),
    id,
    { label: `the ${id} shortcut is bound` },
  )
}

export async function crashAndReload(application) {
  // Drain pending locator disposal before replacing Playwright's debug target.
  await (await application.firstWindow()).evaluate(() => undefined)
  await application.evaluate(async ({ dialog, BrowserWindow }) => {
    dialog.showMessageBox = async () => ({
      response: 0,
      checkboxChecked: false,
    })
    const contents = BrowserWindow.getAllWindows()[0].webContents
    const loaded = new Promise((resolve) =>
      contents.once('did-finish-load', resolve),
    )
    // forcefullyCrashRenderer can hang under Linux's debugger/crash handler.
    if (process.platform === 'linux')
      process.kill(contents.getOSProcessId(), 'SIGKILL')
    else contents.forcefullyCrashRenderer()
    await loaded
  })
}
