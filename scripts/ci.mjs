import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { readdir, readFile, readlink } from 'node:fs/promises'
import { availableParallelism, totalmem } from 'node:os'
import { basename, join, posix, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const git = (root, ...args) =>
  execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trimEnd()
const paths = (text) => text.split('\0').filter(Boolean)
// GitHub Actions runs every test under tests/ except tests/dev/, which holds
// tests of developer tooling and which only check:dev selects.
const hostedTest = /^tests\/(?!dev\/).*\.test\.mjs$/
const devTest = /^tests\/dev\/.*\.test\.mjs$/
// These checks scan test files that they never import.
const scannedInputs = new Map([
  ['tests/formatted-engine-gaps.test.mjs', /^tests\/[^/]*\.test\.mjs$/],
  ['tests/harness-pages.test.mjs', /^tests\/.*\.(?:[cm]?js|tsx?|html?)$/i],
])
// Without --no-renames, a moved file lists only its new path.
const changedFiles = (root, ...revisions) =>
  paths(
    git(root, 'diff', '--name-only', '--no-renames', '-z', ...revisions, '--'),
  )
const appInput =
  /^(src\/|build\/|scripts\/|docs\/|package(?:-lock)?\.json$|tsconfig.*\.json$|electron[^/]*\.(?:ts|yml)$|\.nvmrc$|\.npmrc$)/
const globalInput =
  /^(\.github\/|package(?:-lock)?\.json$|tsconfig.*\.json$|electron[^/]*\.(?:ts|yml)$|biome\.json$|\.gitattributes$|\.nvmrc$|\.npmrc$|scripts\/ci\.mjs$)/
// Typechecked by the tsconfigs but never bundled into the app.
const typedInput = /^tests\/fixtures\/local-diagnostics-off\//
// Real use of what one machine has only one of: the system clipboard and global
// shortcuts. `// ci: alone (why)` marks any other test that a neighbour can break.
const alone =
  /^\/\/ ci: alone\b|\bclipboard\.(?:read|write|clear|has)|\bnavigator\.clipboard\b|\bglobalShortcut\b|\bwebContents\.(?:paste|copy|cut)\(|['"`](?:Control|ControlOrMeta|Meta)\+[cvx]['"`]/m
// Seconds a test file may run unless it asks for more. The slowest files took
// 261 s on a busy Mac and up to 176 s on hosted runners (11/11): 900 s leaves
// slower machines room and still names a hang well before a job times out.
const fileTimeout = 900

// Hosted runners with 4 cores have no room for a second app: at 2 workers tests ran
// 1.5 times slower at the median, and reds went up. Node test files share better.
export function testWorkers({
  cores = availableParallelism(),
  memory = totalmem(),
  override = process.env.CI_WORKERS,
} = {}) {
  const apps = override
    ? Number(override)
    : Math.max(1, Math.min(cores - 4, Math.floor(memory / 2 ** 30 / 3)))
  // Node reads 0 or a word as no limit, and would start an app per core.
  if (!Number.isInteger(apps) || apps < 1)
    throw new Error(`Invalid CI_WORKERS: ${override}`)
  return { apps, node: Math.max(1, Math.floor(cores / 2)) }
}

export function planChecks(
  root,
  {
    changed,
    previousTests,
    force = false,
    outputAvailable = true,
    dev = false,
  },
) {
  const untracked = paths(
    git(root, 'ls-files', '-z', '--others', '--exclude-standard'),
  )
  if (changed) changed = [...new Set([...changed, ...untracked])]
  const files = new Set(
    paths(
      git(root, 'ls-files', '-z', '--cached', '--others', '--exclude-standard'),
    ),
  )
  const tests = [...files]
    .filter((file) => hostedTest.test(file) || (dev && devTest.test(file)))
    .sort()
  const full =
    force ||
    !outputAvailable ||
    !previousTests ||
    !changed ||
    changed.some(
      (file) =>
        globalInput.test(file) ||
        !/^(src\/|build\/|scripts\/|tests\/|docs\/|README\.md$|LICENSE$|\.gitignore$|\.gitattributes$)/.test(
          file,
        ),
    )
  const changes = new Set(changed ?? [])
  const build =
    full || !outputAvailable || [...changes].some((file) => appInput.test(file))
  const typecheck = build || [...changes].some((file) => typedInput.test(file))
  const documentationOnly =
    changes.size > 0 &&
    [...changes].every(
      (file) =>
        /^docs\/.*\.(md|png|jpe?g|gif|webp|avif|svg)$/.test(file) &&
        !file.startsWith('docs/licenses/'),
    )
  // Hosted runs do not execute developer tests. A source scan can still read them.
  const reaching = [...changes].filter(
    (file) => dev || !file.startsWith('tests/dev/'),
  )
  const dataChanged = reaching.some(
    (file) =>
      !file.startsWith('tests/') ||
      file.startsWith('tests/fixtures/') ||
      !/\.[cm]?[jt]sx?$/.test(file),
  )
  // Tests do not import other tests. Filesystem scans are checked separately.
  const beyondTests = reaching.some(
    (file) => !hostedTest.test(file) && !devTest.test(file),
  )
  const modules = new Map()
  function dependencies(file, seen = new Set()) {
    if (seen.has(file))
      return { files: seen, dynamic: false, readsFiles: false }
    seen.add(file)
    if (!/\.[cm]?[jt]sx?$/.test(file))
      return { files: seen, dynamic: false, readsFiles: false }
    if (!modules.has(file)) {
      const source = readFileSync(join(root, file), 'utf8')
      const imports = [
        ...source.matchAll(
          /(?:\bfrom\s*|\bimport\s*(?:\(\s*)?|\brequire\s*\(\s*)['"]([^'"]+)['"]/g,
        ),
      ].map((match) => match[1])
      const serial =
        imports.some((name) =>
          /electron|playwright|worker_threads/.test(name),
        ) ||
        (file.startsWith('tests/') &&
          /\b(?:setTimeout|setInterval|setImmediate|Date\.now|performance\.now|timeoutMs|retryDelays)\b/.test(
            source,
          ))
      const readsFiles = /['"](?:node:)?fs(?:\/promises)?['"]/.test(source)
      // The harness starts the app, and `build` already covers what the app reads.
      let dynamic =
        (file !== 'tests/electron.mjs' &&
          /['"](?:node:)?child_process['"]/.test(source)) ||
        /\b(?:import|require)\s*\(\s*[^'"\s]/.test(source)
      const local = imports
        .filter((name) => name.startsWith('.'))
        .flatMap((name) => {
          const path = posix.normalize(
            posix.join(posix.dirname(file), name.replace(/\?.*$/, '')),
          )
          const resolved = [
            path,
            ...[
              '.ts',
              '.tsx',
              '.mjs',
              '.js',
              '.json',
              '/index.ts',
              '/index.tsx',
              '/index.mjs',
              '/index.js',
            ].map((suffix) => path + suffix),
          ].find((candidate) => files.has(candidate))
          if (!resolved) dynamic = true
          return resolved ? [resolved] : []
        })
      // A test script it hands another process by path is its code too: an app
      // that fixture starts makes this an app test.
      if (/['"](?:node:)?child_process['"]/.test(source))
        for (const [, path] of source.matchAll(
          /['"`](tests\/[^'"`\s]+\.[cm]?js)['"`]/g,
        ))
          if (files.has(path)) local.push(path)
      modules.set(file, {
        local,
        dynamic,
        readsFiles,
        serial,
        alone: file !== 'tests/electron.mjs' && alone.test(source),
        app: imports.some((name) => /electron|playwright/.test(name)),
      })
    }
    const module = modules.get(file)
    let { dynamic, readsFiles } = module
    for (const dependency of module.local) {
      const graph = dependencies(dependency, seen)
      dynamic ||= graph.dynamic
      readsFiles ||= graph.readsFiles
    }
    return { files: seen, dynamic, readsFiles }
  }
  const selected = full
    ? tests
    : tests.filter((test) => {
        if (!previousTests.includes(test)) return true
        if (documentationOnly)
          return [
            'tests/addon-readme.test.mjs',
            'tests/addon-reference.test.mjs',
            'tests/docs-export.test.mjs',
          ].includes(test)
        const graph = dependencies(test)
        const scanned = scannedInputs.get(test)
        return (
          [...graph.files].some((file) => changes.has(file)) ||
          ((build || dataChanged) && graph.files.has('tests/electron.mjs')) ||
          (dataChanged && graph.readsFiles) ||
          (beyondTests && graph.dynamic) ||
          (scanned && [...changes].some((file) => scanned.test(file)))
        )
      })
  const unitTests = selected.filter((test) =>
    [...dependencies(test).files].every((file) => {
      const module = modules.get(file)
      return module && !module.dynamic && !module.serial
    }),
  )
  const aloneTests = selected.filter(
    (test) =>
      !unitTests.includes(test) &&
      [...dependencies(test).files].some((file) => modules.get(file)?.alone),
  )
  const appTests = selected.filter(
    (test) =>
      !unitTests.includes(test) &&
      !aloneTests.includes(test) &&
      [...dependencies(test).files].some((file) => modules.get(file)?.app),
  )
  return {
    full,
    build,
    typecheck,
    tests: selected,
    unitTests,
    aloneTests,
    appTests,
    allTests: tests,
  }
}

// Serial files with median TAP duration >= 30 s, longest first, across all
// platforms in runs 48956919377, 48979983654 and 49112635542. Refresh when
// shard times diverge. Unlisted files still participate in the same rotation.
const longTests = [
  'formatted-tables',
  'addon-widget-draw-faults',
  'editor-input',
  'save-held-note',
  'ci-plan',
  'addon-editor-extension-faults',
  'document-tabs',
  'formatted-hidden-source',
  'live-preview',
  'quick-note',
  'recovery-journal',
  'word-count-corpus',
  'undo-history',
  'document-reopen',
  'autosave',
  'formatted-find',
  'formatted-boundary-worker',
  'page-error-gate',
  'document-scale',
  'formatted-actions-native',
  'custom-body-syntax',
  'formatted-open-caret',
  'history-view',
  'formatted-view',
  'active-editor-focus',
  'split-preview-deferral',
  'formatted-link-controls',
  'formatted-split',
  'formatted-outline',
  'autocomplete-addon',
  'raw-html-editor',
  'formatted-heading-navigation',
  'site-export',
  'local-diagnostics-app',
  'save-history-safety',
  'dictionary-formatted',
  'formatted-heading-accessibility',
  'dictionary-addon',
  'dialogs',
].map((name) => `tests/${name}.test.mjs`)

export function shardTests(selected, all, index, total) {
  const remaining = new Set(all)
  const ordered = longTests.filter((file) => remaining.delete(file))
  const assigned = new Set(
    [...ordered, ...remaining].filter(
      (_, position) => position % total === index,
    ),
  )
  return selected.filter((test) => assigned.has(test))
}

export function windowsProcesses(lineages, rows, now, tag, uncertain) {
  // A delayed scan can identify the parent of a child we already saw.
  // Keep each use of a pid in birth order for the lifetime of this file.
  const snapshot = new Map()
  for (const { pid, created } of rows) snapshot.set(pid, created)
  for (const { known, since } of lineages.values()) {
    for (const { pid, parent, created } of rows) {
      if (created < since - 2000) continue
      let history = known.get(pid)
      if (!history) {
        history = []
        known.set(pid, history)
      }
      let entry = history.findLast((item) => item.created === created)
      if (entry) {
        entry.seen = Math.max(entry.seen, now)
        entry.first = Math.min(entry.first, now)
        // Win32_Process reports the creator. Conflicting creators in the
        // same millisecond leave no safe way to identify this process.
        if (entry.parent !== parent) entry.parent = null
      } else {
        entry = { pid, parent, created, first: now, seen: now }
        history.push(entry)
        if (history.length > 1) history.sort((a, b) => a.created - b.created)
      }
      // The scan can start before a child is born and still see it beside
      // its parent. That evidence belongs only to this use of the parent's id.
      const parentCreated = snapshot.get(parent)
      if (parentCreated !== undefined && parentCreated <= created)
        entry.parentCreated = parentCreated
    }
  }
  if (tag === undefined) return
  const file = lineages.get(tag)
  if (!file) return []
  const { known, runner, since, exited = Infinity } = file
  const classify = (row) => {
    let entry = known.get(row.pid)?.at(-1)
    // Only the newest process with this id can still be running. A scan
    // itself is our direct child and can reuse a dead runner's id.
    if (!entry || entry.created !== row.created) return 'other'
    if (
      row.parent === process.pid &&
      (row.pid !== runner || file.exited !== undefined)
    )
      return 'other'
    const seen = new Set()
    let verified = true
    while (entry.parent !== process.pid) {
      if (entry.parent === null || seen.has(entry)) return
      seen.add(entry)
      const { created: born, parentCreated } = entry
      entry = known.get(entry.parent)?.findLast((item) => item.created <= born)
      if (!entry) return
      if (entry.ended !== undefined && born > entry.ended) return 'other'
      const together = parentCreated === entry.created
      if (born > entry.seen + 1000) {
        // A slow stop can lose the parent before it opens a handle.
        // Its completion bounds the gap but cannot prove ownership.
        if (entry.stopBefore === undefined || born >= entry.stopBefore) return
        if (!together) verified = false
      }
      if (entry.parent === process.pid) {
        // The runner's exit event has only millisecond precision.
        if (entry.ended === undefined && born > exited) {
          if (Math.floor(born) > exited) return 'other'
          if (!together) verified = false
        }
      } else if (born >= entry.seen && !together) {
        // A worker's id may have changed hands between scans. The grace
        // period can identify a possible leak, but cannot justify a signal.
        verified = false
      }
    }
    const runnerEnd = entry.ended ?? exited
    if (
      entry.pid !== runner ||
      (entry.seen < since && entry.created < since) ||
      entry.first >= runnerEnd ||
      entry.created > runnerEnd
    )
      return 'other'
    return verified ? 'owned' : 'possible'
  }
  // A missed row cannot settle an earlier sighting. A delayed scan can
  // rule it out, even if the child is missing from the current snapshot.
  if (uncertain)
    for (const [pid, row] of uncertain)
      if (classify(row) === 'other') uncertain.delete(pid)
  const found = []
  for (const row of rows) {
    const owner = classify(row)
    if (owner === 'owned') uncertain?.delete(row.pid)
    else if (owner === 'possible') uncertain?.set(row.pid, row)
    else continue
    found.push({ pid: row.pid, name: row.name })
  }
  return found
}

export async function runCI({ dev = false } = {}) {
  const root = process.cwd()
  const directory = join(root, '.cache/ci')
  // Each answers for different tests, so neither can stand in for the other.
  const stateFile = join(directory, dev ? 'success-dev.json' : 'success.json')
  const shard = process.env.CI_SHARD ?? '0/1'
  const [index, total] = shard.split('/').map(Number)
  if (
    !Number.isInteger(index) ||
    !Number.isInteger(total) ||
    total < 1 ||
    index < 0 ||
    index >= total
  )
    throw new Error(`Invalid CI shard: ${shard}`)
  const runtime = `${process.platform}/${process.arch}/${process.version}/${process.env.ImageVersion ?? 'local'}/${shard}`
  const clean = ['true', '1'].includes(process.env.CI_CLEAN ?? '')
  const force = clean || process.env.CI_FULL === 'true'
  let previous
  try {
    previous = JSON.parse(readFileSync(stateFile, 'utf8'))
    if (
      previous.version !== 1 ||
      previous.runtime !== runtime ||
      !Array.isArray(previous.tests)
    )
      previous = undefined
  } catch {
    /* A cold or invalid cache always runs the full suite. */
  }
  // A pull request answers for its own diff; main's full runs answer for its base.
  const pullRequestBase = /^[a-f0-9]{40}$/.test(process.env.CI_BASE ?? '')
    ? process.env.CI_BASE
    : undefined
  const baseline =
    pullRequestBase ??
    (/^[a-f0-9]{40}$/.test(previous?.sha ?? '') ? previous.sha : undefined)
  let changed
  let previousTests = previous?.tests
  if (baseline) {
    try {
      changed = [
        ...new Set([
          ...changedFiles(root, baseline, 'HEAD'),
          ...changedFiles(root, 'HEAD'),
        ]),
      ]
      if (pullRequestBase)
        previousTests = paths(
          git(root, 'ls-tree', '-r', '-z', '--name-only', baseline, 'tests/'),
        )
    } catch {
      /* Unavailable history after a force-push requires full checks. */
    }
  }
  const outputAvailable = [
    'out/main/index.js',
    'out/preload/index.cjs',
    'out/renderer/index.html',
    'out/site/template.html',
  ].every((file) => existsSync(join(root, file)))
  const plan = planChecks(root, {
    changed,
    previousTests,
    force,
    dev,
    // A pull request's diff picks its tests even when it has to build first.
    outputAvailable: outputAvailable || !!pullRequestBase,
  })
  const selected = shardTests(plan.tests, plan.allTests, index, total)
  const assigned = new Set(selected)
  const unitTests = plan.unitTests.filter((file) => assigned.has(file))
  const aloneTests = plan.aloneTests.filter((file) => assigned.has(file))
  const appTests = plan.appTests.filter((file) => assigned.has(file))
  // The cache can hold another revision's app, and a pull request's diff can't say.
  const outputStale = () => {
    if (!/^[a-f0-9]{40}$/.test(previous?.sha ?? '')) return true
    try {
      return changedFiles(root, previous.sha, 'HEAD').some((file) =>
        appInput.test(file),
      )
    } catch {
      return true
    }
  }
  // Only a shared base or a forced run gives all shards the same static checks.
  // Shard zero also owns the packaging check, even with no tests selected.
  const staticChecks = index === 0 || (!pullRequestBase && !force)
  const idle = !staticChecks && !selected.length && !force
  const build =
    !idle &&
    (plan.build || !outputAvailable || (!!pullRequestBase && outputStale()))
  const workers = testWorkers()
  if (clean) {
    rmSync(join(root, 'out'), { recursive: true, force: true })
    rmSync(directory, { recursive: true, force: true })
  }
  mkdirSync(directory, { recursive: true })
  console.log(
    `ci: ${plan.full ? 'full checks' : 'incremental checks'}; build=${build}; ${selected.length}/${plan.allTests.length} test files; shard=${shard}; base=${baseline ?? 'none'}`,
  )
  const run = (args) => {
    const result = spawnSync(process.execPath, args, {
      stdio: 'inherit',
      env: process.env,
    })
    if (result.error) throw result.error
    if (result.status !== 0)
      throw new Error(
        `check failed (${result.status ?? result.signal}): ${args.join(' ')}`,
      )
  }
  const npm = (...args) => run([process.env.npm_execpath, ...args])
  if (staticChecks) {
    npm('run', 'lint')
    npm('run', 'docs:check')
    npm('run', 'copy:check')
  } else if (!idle && !build) {
    // build:app prepares the local docs that tests also need on cache hits.
    npm('run', 'docs')
  }
  if (staticChecks && plan.typecheck)
    for (const target of ['node', 'web'])
      npm(
        'exec',
        '--',
        'tsc',
        '--noEmit',
        '-p',
        `tsconfig.${target}.json`,
        '--incremental',
        '--tsBuildInfoFile',
        `.cache/ci/${target}.tsbuildinfo`,
      )
  if (build) npm('run', 'build:app')
  // node:test can't stop a file stuck in a synchronous loop, so each test file
  // runs in a runner of its own: one still running past its time is stopped,
  // with every process it started, and named, while the files beside it run on.
  // A file can ask for longer in the comments it opens with:
  // `// ci: timeout <seconds> s (why)`.
  const limit = (test) => {
    const opening = /^(?:[ \t]*(?:\/\/[^\n]*)?\r?\n)*/.exec(
      readFileSync(join(root, test), 'utf8'),
    )[0]
    const asked = /^\/\/ ci: timeout (\S+) s\b/m.exec(opening)?.[1]
    if (asked === undefined) return fileTimeout
    const seconds = /^\d{1,5}$/.test(asked) ? Number(asked) : 0
    if (seconds < 1 || seconds > 86400)
      throw new Error(`ci: timeout ${asked} s is not 1 to 86400 seconds`)
    return seconds
  }
  // Every process a file starts inherits its runner's tag, through forks, new
  // sessions and parents that exit: what carries the tag is the file's. Looked
  // for only when a file ends or is stopped. A process that clears its own
  // environment and leaves the runner's process group escapes this.
  const pause = (ms) => new Promise((done) => setTimeout(done, ms))
  // PowerShell alone can take seconds to start.
  const lookLimit = process.platform === 'win32' ? 20 : 5
  const within = (promise, what, seconds = lookLimit, child) => {
    let timer
    return Promise.race([
      promise,
      new Promise((_, fail) => {
        timer = setTimeout(() => {
          fail(new Error(`${what} took over ${seconds} s`))
          child?.kill('SIGKILL')
        }, seconds * 1000)
      }),
    ]).finally(() => clearTimeout(timer))
  }
  const capture = async (command, args, seconds = lookLimit, input) => {
    const child = spawn(command, args, {
      stdio: [input ? 'pipe' : 'ignore', 'pipe', 'ignore'],
    })
    const output = new Promise((settle, fail) => {
      if (input) {
        child.stdin.once('error', fail)
        child.stdin.end(input)
      }
      let text = ''
      child.stdout.on('data', (chunk) => {
        text += chunk
      })
      child.once('error', fail)
      child.once('close', (status, signal) => {
        if (status === 0) settle(text)
        else fail(new Error(`${command} exited ${status ?? signal}`))
      })
    })
    return within(output, command, seconds, child)
  }
  // Windows can't show another process's environment. There a file owns the
  // processes its runner started and theirs, learned by parent id from a look
  // every 2 s while files run, so a child whose parent has since exited stays
  // its file's. ponytail: a process started and orphaned between two looks is
  // missed, and so is a real child started over 1 s after its parent was last
  // seen. A child born in that second without a later sighting of its parent
  // makes cleanup unverifiable. When a look fails, the file is
  // stopped by taskkill /T, which walks the tree once: a process started while
  // it walks, as a test file is if the limit runs out while the runner is still
  // starting it, is missed and runs on with no parent. That stop is already a
  // could-not-verify-cleanup red; with looks working, the next look learns it.
  // A native helper holding each runner in a job object would close all four.
  // PowerShell's first start on a fresh runner can take over 20 s while it
  // builds its module cache (actions/runner-images#8380): until a look comes
  // back, looks get longer, so that start isn't charged to the first files.
  // Keep the microseconds in CIM timestamps. A process can start and
  // its parent can exit within the same millisecond.
  const windowsTime = `
function Get-CiTime([DateTime] $Value) {
  $time = [DateTimeOffset]::new($Value)
  "$($time.ToUnixTimeMilliseconds()).$($time.ToString('ffffff').Substring(3))"
}
`
  const processTime = (value) =>
    /^\d+(?:\.\d{3})?$/.test(value) &&
    Number(value) <= Number.MAX_SAFE_INTEGER / 1000
      ? Number(value)
      : Number.NaN
  let warm = false
  const windowsLook = () =>
    capture(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        // A process with no start time, as the idle one can be, is left out.
        `${windowsTime}
Get-CimInstance Win32_Process |
  Where-Object { $_.CreationDate } |
  ForEach-Object {
    "$($_.ProcessId)\`t$($_.ParentProcessId)\`t$(Get-CiTime $_.CreationDate)\`t$($_.Name)"
  }`,
      ],
      warm ? lookLimit : 120,
    ).then((output) => {
      warm = true
      return output
        .split(/\r?\n/)
        .filter(Boolean)
        .map((line) => {
          const [pid, parent, created, ...name] = line.split('\t')
          const row = {
            pid: Number(pid),
            parent: Number(parent),
            created: processTime(created),
            name: name.join('\t'),
          }
          if (
            !Number.isSafeInteger(row.pid) ||
            !Number.isSafeInteger(row.parent) ||
            !Number.isFinite(row.created)
          )
            throw new Error(
              `powershell.exe gave an unreadable line: ${line.slice(0, 80)}`,
            )
          return row
        })
        .filter((row) => row.pid !== process.pid)
    })
  const lineages = new Map()
  const pendingLooks = new Set()
  const scanWindows = async (tag, uncertain) => {
    const now = Date.now()
    const scan = windowsLook()
    pendingLooks.add(scan)
    try {
      const found = windowsProcesses(lineages, await scan, now, tag, uncertain)
      if (!uncertain) return found
      // Keep the lifetime chosen by this scan across any later scans.
      const { known } = lineages.get(tag)
      return found.map((row) => ({
        ...row,
        lifetime: known.get(row.pid).at(-1),
      }))
    } finally {
      pendingLooks.delete(scan)
    }
  }
  // A child may be born after the last scan but before we stop its
  // parent. Pin the handles before stopping any of them, so a parent
  // exiting also can't take away our evidence of a worker's lifetime.
  const stopWindows = async (found) => {
    const targets = new Map(found.map(({ pid, lifetime }) => [pid, lifetime]))
    const input = found
      .map(({ pid, lifetime }) => `${pid}:${lifetime.created.toFixed(3)}`)
      .join(',')
    const output = await capture(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `${windowsTime}
$ErrorActionPreference = 'Stop'
$targets = @{}
foreach ($item in [Console]::In.ReadToEnd().Split(',')) {
  $id, $birth = $item.Split(':')
  try {
    $p = [Diagnostics.Process]::GetProcessById([int]$id)
    $null = $p.Handle
    if ((Get-CiTime $p.StartTime) -eq $birth) {
      $targets[$id] = $p
    } else {
      $p.Dispose()
    }
  } catch [ArgumentException], [InvalidOperationException] {
    continue
  } catch {
    "$id\`terror"
  }
}
$missed = @{}
foreach ($id in $targets.Keys) {
  try { $targets[$id].Kill() } catch { $missed[$id] = $true }
}
foreach ($id in $targets.Keys) {
  $p = $targets[$id]
  try {
    if ($missed[$id] -and -not $p.HasExited) {
      "$id\`terror"
      continue
    }
    $p.WaitForExit()
    "$id\`t$(Get-CiTime $p.ExitTime)"
  } catch {
    "$id\`terror"
  } finally {
    $p.Dispose()
  }
}`,
      ],
      lookLimit,
      input,
    )
    const failed = []
    for (const line of output.split(/\r?\n/).filter(Boolean)) {
      const [pid, time] = line.split('\t')
      const lifetime = targets.get(Number(pid))
      if (lifetime && time === 'error') {
        failed.push(pid)
        continue
      }
      const end = processTime(time)
      if (!lifetime || !Number.isFinite(end) || end < lifetime.created)
        throw new Error('powershell.exe gave an invalid process exit time')
      lifetime.ended = end
      lifetime.seen = Math.max(lifetime.seen, end)
    }
    const stopBefore = Date.now() + 1
    for (const lifetime of targets.values()) {
      if (lifetime.ended === undefined) lifetime.stopBefore = stopBefore
    }
    if (failed.length)
      throw new Error(
        `powershell.exe could not stop or verify ${failed.join(', ')}`,
      )
  }
  let windowsLooks
  const follow = (tag, child, since) => {
    const file = { runner: child.pid, since, known: new Map() }
    lineages.set(tag, file)
    child.once('exit', () => {
      file.exited = Date.now()
    })
    look()
    windowsLooks ??= setInterval(look, 2000)
  }
  let looking = false
  const look = async () => {
    if (looking) return
    looking = true
    try {
      await scanWindows()
    } catch {
      /* Looked at again in 2 s. */
    } finally {
      looking = false
    }
  }
  const unfollow = (tag) => {
    lineages.delete(tag)
    if (!lineages.size) {
      clearInterval(windowsLooks)
      windowsLooks = undefined
    }
  }
  // What a file owns: every process whose environment holds its tag, read as
  // a real entry (not a word in a command line or another variable), and every
  // member of its runner's process group, tagged or not. Tags chain, so a check
  // run inside a test file still finds what its runners start.
  const owned = (tag, runner, uncertain) => {
    if (process.platform === 'win32') return scanWindows(tag, uncertain)
    const ownedBy = (entry) =>
      entry.startsWith('HIBI_CI_FILE=') &&
      entry.slice('HIBI_CI_FILE='.length).split(':').includes(tag)
    if (process.platform === 'linux')
      return within(
        (async () => {
          const found = []
          for (const entry of await readdir('/proc'))
            if (/^\d+$/.test(entry) && Number(entry) !== process.pid)
              try {
                const [environment, stat] = await Promise.all([
                  readFile(`/proc/${entry}/environ`, 'utf8'),
                  readFile(`/proc/${entry}/stat`, 'utf8'),
                ])
                // The group follows the name, which can hold anything but ')'.
                const group = Number(
                  stat.slice(stat.lastIndexOf(')') + 2).split(' ')[2],
                )
                if (group === runner || environment.split('\0').some(ownedBy)) {
                  const thread = stat.slice(
                    stat.indexOf('(') + 1,
                    stat.lastIndexOf(')'),
                  )
                  // Named by its executable, as macOS and Windows name it:
                  // stat holds the main thread's name, which Node sets to
                  // MainThread. A zombie has no executable left to read.
                  const name = await readlink(`/proc/${entry}/exe`).then(
                    basename,
                    () => thread,
                  )
                  found.push({ pid: Number(entry), name })
                }
              } catch {
                /* Gone, or not ours to read. */
              }
          return found
        })(),
        '/proc',
      )
    // macOS shows another process's environment only as text after its command
    // line; the kernel's own copy keeps each entry apart.
    return capture('python3', [
      // Isolated: no PYTHONPATH or user site packages in the scan.
      '-I',
      fileURLToPath(new URL('./ci-owned.py', import.meta.url)),
      tag,
      String(runner),
    ]).then((output) =>
      output
        .split('\n')
        .filter(Boolean)
        .map((line) => {
          const [pid, ...name] = line.split('\t')
          if (!/^[1-9]\d*$/.test(pid))
            throw new Error(
              `python3 gave an unreadable line: ${line.slice(0, 80)}`,
            )
          return { pid: Number(pid), name: name.join('\t') }
        }),
    )
  }
  const signal = (pid, name) => {
    try {
      process.kill(pid, name)
    } catch {
      /* Already gone. */
    }
  }
  // macOS can hide the environment of system binaries such as /bin/sleep.
  // Freeze the timed-out file's processes before looking for their children:
  // once a parent dies, a detached child can lose its only link to the file.
  const stopMacTree = async (found) => {
    const stopped = new Set()
    let pending = found.map(({ pid }) => pid)
    try {
      while (pending.length) {
        for (const pid of pending) {
          try {
            process.kill(pid, 'SIGSTOP')
            stopped.add(pid)
          } catch (error) {
            if (error.code !== 'ESRCH') throw error
          }
        }
        const rows = await capture('/bin/ps', ['-axo', 'pid=,ppid='])
        pending = []
        for (const row of rows.trim().split('\n')) {
          const [pid, parent] = row.trim().split(/\s+/).map(Number)
          if (pid > 1 && stopped.has(parent) && !stopped.has(pid))
            pending.push(pid)
        }
      }
    } finally {
      for (const pid of stopped) signal(pid, 'SIGKILL')
    }
  }
  let cancelled
  const named = (found) =>
    found.map(({ pid, name }) => `${name} ${pid}`).join(', ')
  // Kills what the file owns until two looks in a row find nothing. A process born mid-kill carries the tag too, so the next
  // look finds it. Resolves to what was left after a clean exit, what outlived
  // the kill, and any reason it couldn't tell.
  const cleanUp = async (tag, child, exited) => {
    const runner = child.pid
    const left = new Map()
    const uncertain = new Map()
    let found = []
    let quiet = 0
    let waited = false
    try {
      // A process on its way out after a clean exit isn't left behind.
      for (let look = 0; exited && look < 20; look++) {
        found = await owned(tag, runner)
        if (!found.length) {
          quiet = 1
          break
        }
        if (cancelled) break
        await pause(100)
      }
      for (let round = 0; quiet < 2 && round < 50; round++) {
        found = await owned(tag, runner, uncertain)
        if (uncertain.size)
          found = found.filter(({ pid }) => !uncertain.has(pid))
        // A later snapshot can be the first to identify a child as ours.
        if (exited) for (const row of found) left.set(row.pid, row)
        quiet = found.length ? 0 : quiet + 1
        if (process.platform === 'win32' && found.length) {
          try {
            await stopWindows(found)
          } catch (error) {
            // A failed stop cannot authorize a second attempt by numeric id.
            if (!exited) child.kill('SIGKILL')
            return {
              left: [...left.values()],
              outlived: [],
              error: error.message,
            }
          }
        } else if (process.platform === 'darwin' && (!exited || cancelled))
          await stopMacTree(found)
        else for (const { pid } of found) signal(pid, 'SIGKILL')
        if (found.length) await pause(50)
        // Keep looking for children born mid-kill. Only when otherwise done
        // wait for any earlier reads that may still have seen the parent.
        if (quiet === 2 && uncertain.size && !waited && pendingLooks.size) {
          waited = true
          await Promise.allSettled(pendingLooks)
          quiet = 0
        }
      }
      return {
        left: [...left.values()],
        outlived: found,
        error: uncertain.size
          ? `unconfirmed ancestry for ${named([...uncertain.values()])}`
          : undefined,
      }
    } catch (error) {
      // Nothing to go by: the runner and what's below it go the blunt way.
      // taskkill /T walks the tree from a live root, so it goes first.
      if (process.platform === 'win32') {
        const file = lineages.get(tag)
        if (file && file.exited === undefined) {
          await capture('taskkill', ['/pid', String(runner), '/T', '/F']).catch(
            () => {},
          )
          if (file.exited === undefined) signal(runner, 'SIGKILL')
        }
      } else {
        signal(-runner, 'SIGKILL')
        signal(runner, 'SIGKILL')
      }
      return { left: [...left.values()], outlived: [], error: error.message }
    }
  }
  const running = new Set()
  // An interrupted check takes its tests with it: no file starts after this,
  // and the reds so far are named before it ends by the same signal.
  const interrupt = (signal) => {
    cancelled = signal
    for (const stop of running) stop()
  }
  const count = (value) => Number.isInteger(value) && value >= 0
  const keys = (record, allowed) =>
    Object.keys(record).every((key) => allowed.includes(key))
  const runFile = async (batch, test) => {
    const tag = randomUUID()
    const report = join(directory, `report-${tag}.jsonl`)
    const failed = []
    const problems = []
    let result
    let seconds
    let started = false
    let overdue = false
    // How many lines the report held when the file ran out of time.
    let inTime = Infinity
    let cleanup = { left: [], outlived: [] }
    const reportLines = () => {
      try {
        return readFileSync(report, 'utf8').split('\n').filter(Boolean)
      } catch {
        /* A missing report didn't finish, as below. */
        return []
      }
    }
    try {
      seconds = limit(test)
      const since = Date.now()
      result = await new Promise((settle) => {
        const child = spawn(
          process.execPath,
          [
            '--import',
            './tests/file-limit.mjs',
            '--test',
            '--test-reporter=tap',
            '--test-reporter-destination=stdout',
            `--test-reporter=${new URL('./ci-failures.mjs', import.meta.url).href}`,
            `--test-reporter-destination=${report}`,
            test,
          ],
          // A group of its own, so stopping it stops what it started. Its own
          // limit gives this check the first word.
          {
            stdio: ['ignore', 'pipe', 'pipe'],
            env: {
              ...process.env,
              CI_FILE_LIMIT_MS: String((seconds + 60) * 1000),
              HIBI_CI_FILE: [process.env.HIBI_CI_FILE, tag]
                .filter(Boolean)
                .join(':'),
            },
            detached: process.platform !== 'win32',
          },
        )
        child.once('spawn', () => {
          started = true
        })
        // Files run side by side, so each prints its output whole when it ends.
        let output = ''
        child.stdout?.on('data', (chunk) => {
          output += chunk
        })
        child.stderr?.on('data', (chunk) => {
          output += chunk
        })
        if (child.pid && process.platform === 'win32') follow(tag, child, since)
        let stopping
        const stop = (exited = false) => {
          stopping ??= child.pid
            ? cleanUp(tag, child, exited)
            : Promise.resolve(cleanup)
          return stopping
        }
        running.add(stop)
        // Timers keep the machine's monotonic time: clock changes don't move
        // them, and time asleep doesn't count.
        const timer = setTimeout(() => {
          overdue = true
          inTime = reportLines().length
          stop()
        }, seconds * 1000)
        let ended = false
        const end = async (outcome) => {
          if (ended) return
          ended = true
          clearTimeout(timer)
          try {
            // Whatever made the runner end, what it started goes too.
            cleanup = await stop(true)
          } finally {
            unfollow(tag)
            running.delete(stop)
            process.stdout.write(output)
            settle(outcome)
          }
        }
        child.once('error', (error) => end({ error }))
        child.once('close', (status, signal) => end({ status, signal }))
      })
    } catch (error) {
      result = { error }
    }
    if (overdue)
      failed.push({
        batch,
        name: `did not finish within ${seconds} s`,
        file: test,
        error: cleanup.error
          ? 'stopped, but what it started could not be checked'
          : 'stopped with everything it started',
      })
    const leftovers = [
      cleanup.left.length && `left ${named(cleanup.left)} running`,
      cleanup.outlived.length &&
        `${named(cleanup.outlived)} kept running after it was stopped`,
      cleanup.error && `could not verify cleanup: ${cleanup.error}`,
    ].filter(Boolean)
    if (!overdue)
      problems.push(
        result.error && String(result.error.message ?? result.error),
        result.signal && `killed by ${result.signal}`,
      )
    let ran = 0
    try {
      // Only a runner that started wrote it.
      const lines = started ? reportLines() : []
      const records = lines.map((line) => {
        try {
          return JSON.parse(line)
        } catch {
          return undefined
        }
      })
      const last = records.at(-1)
      const done =
        last?.done === true &&
        keys(last, ['done', 'failures', 'ran', 'files']) &&
        count(last.failures) &&
        count(last.ran) &&
        count(last.files)
          ? last
          : undefined
      const body = done ? records.slice(0, -1) : records
      const listed = []
      // Stopping the file can end it before its runner, which then reports the
      // file itself, by its path, as a failed test. The file is already named
      // for its time.
      const endedByStop = (record, index) =>
        index >= inTime && record?.file === resolve(String(record?.name))
      for (const [index, record] of body.entries())
        if (
          record &&
          typeof record === 'object' &&
          keys(record, ['name', 'file', 'line', 'error']) &&
          typeof record.name === 'string' &&
          typeof record.error === 'string' &&
          ['string', 'undefined'].includes(typeof record.file) &&
          (record.line === undefined || count(record.line)) &&
          !endedByStop(record, index)
        )
          listed.push({
            batch,
            ...record,
            file:
              record.file && relative(root, record.file).replaceAll('\\', '/'),
          })
      failed.unshift(...listed)
      ran = done?.ran ?? 0
      // A stopped file's report is cut short: its reds so far are all it has.
      if (started && !overdue)
        problems.push(
          !done && 'its report did not finish',
          body.length > listed.length &&
            `${body.length - listed.length} unreadable report lines`,
          done &&
            done.failures !== listed.length &&
            `its report counted ${done.failures} failures but held ${listed.length}`,
          done?.files === 0 && 'its runner heard nothing from it',
        )
    } catch (error) {
      problems.push(`its report could not be read: ${error?.message}`)
    }
    try {
      rmSync(report, { force: true })
    } catch (error) {
      console.warn(`Could not remove test report ${report}:`, error)
    }
    if (
      problems.some(Boolean) ||
      (!overdue && result.status !== 0 && !failed.length)
    )
      failed.push({
        batch,
        name:
          failed.length || result.status === 0
            ? 'did not finish'
            : result.status === undefined
              ? 'could not start'
              : `exited ${result.status ?? result.signal} with no failing test reported`,
        file: test,
        error: problems.filter(Boolean).join('; ') || 'no report',
      })
    if (leftovers.length)
      failed.push({
        batch,
        name: 'did not stop what it started',
        file: test,
        error: leftovers.join('; '),
      })
    return { failed, ran }
  }
  // A red in one file or group must not hide the reds of the others.
  const runTests = async (batch, tests, concurrency) => {
    const results = []
    let next = 0
    await Promise.all(
      Array.from({ length: Math.min(concurrency, tests.length) }, async () => {
        while (!cancelled && next < tests.length) {
          const index = next++
          results[index] = await runFile(batch, tests[index])
        }
      }),
    )
    const failed = results.flatMap((result) => result.failed)
    // A group where every file skipped or registered nothing proves nothing.
    if (
      !cancelled &&
      tests.length &&
      !failed.length &&
      results.every((result) => result.ran === 0)
    )
      failed.push({
        batch,
        name: 'did not finish',
        error: `ran no tests; ${tests.length} test files`,
      })
    return failed
  }
  const failures = []
  process.once('SIGINT', interrupt)
  process.once('SIGTERM', interrupt)
  for (const [batch, tests, concurrency] of [
    ['unit', unitTests, availableParallelism()],
    [
      'node',
      selected.filter(
        (test) =>
          !unitTests.includes(test) &&
          !aloneTests.includes(test) &&
          !appTests.includes(test),
      ),
      workers.node,
    ],
    ['app', appTests, workers.apps],
    ['alone', aloneTests, 1],
  ])
    failures.push(...(await runTests(batch, tests, concurrency)))
  process.off('SIGINT', interrupt)
  process.off('SIGTERM', interrupt)
  const where = ({ file, line }) =>
    file ? `${file}${line ? `:${line}` : ''}` : ''
  if (failures.length) {
    console.log(`\nci: ${failures.length} failing tests`)
    for (const failure of failures)
      console.log(
        `  ${failure.batch}  ${where(failure)}  ${failure.name}: ${failure.error}`,
      )
    // Annotations put each red on the run page; the log alone buries them.
    if (process.env.GITHUB_ACTIONS === 'true') {
      const encode = (text, property) => {
        const data = String(text)
          .replaceAll('%', '%25')
          .replaceAll('\r', '%0D')
          .replaceAll('\n', '%0A')
        return property
          ? data.replaceAll(':', '%3A').replaceAll(',', '%2C')
          : data
      }
      for (const { batch, file, line, name, error } of failures)
        console.log(
          `::error ${file ? `file=${encode(file, true)},${line ? `line=${line},` : ''}` : ''}title=${encode(`${batch}: ${name}`, true)}::${encode(error)}`,
        )
    }
  }
  if (cancelled) process.kill(process.pid, cancelled)
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `## checks\n\n- mode: ${plan.full ? 'full' : 'incremental'}\n- base: ${baseline ?? 'cold cache'}\n- rebuilt app: ${build}\n- test files: ${selected.length}/${plan.allTests.length}\n- shard: ${shard}\n${
        failures.length
          ? `\n### ${failures.length} failing tests\n\n${failures.map((failure) => `- ${failure.batch} \`${where(failure)}\` ${failure.name}: ${failure.error}\n`).join('')}`
          : ''
      }`,
    )
  if (failures.length)
    throw new Error(
      `check failed: ${failures.length} failing tests in ${[...new Set(failures.map(({ batch }) => batch))].join(', ')}`,
    )
  const sha = git(root, 'rev-parse', 'HEAD')
  // An idle shard may still have an older app. Never certify it or a dirty checkout.
  if (
    !idle &&
    !git(root, 'diff', '--name-only', 'HEAD', '--') &&
    !git(root, 'ls-files', '--others', '--exclude-standard')
  )
    writeFileSync(
      stateFile,
      JSON.stringify({ version: 1, runtime, sha, tests: plan.allTests }),
    )
  if (process.env.GITHUB_OUTPUT)
    appendFileSync(process.env.GITHUB_OUTPUT, `build=${build}\n`)
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
)
  await runCI()
