import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { createServer } from 'vite'
import { codeHtml, codeLanguages } from '../src/renderer/src/code-languages.ts'
import {
  electron,
  waitForDocumentEditor,
  waitForFormattedEditor,
} from './electron.mjs'
import { clickMenu, pressShortcut } from './keyboard.mjs'

test('language loading deduplicates aliases and respects disabled preferences during import', async (t) => {
  const changes = []
  t.after(
    codeLanguages.subscribe((names) => {
      if (names.size) changes.push([...names].sort())
    }),
  )
  assert.equal(codeLanguages.resolve('rust'), null)
  const [rust, alias] = await Promise.all([
    codeLanguages.ensure('rust'),
    codeLanguages.ensure('rs'),
  ])
  assert.ok(rust)
  assert.equal(rust, alias)
  assert.equal(codeLanguages.resolve('python'), null)
  codeLanguages.setEnabled('python', false)
  await codeLanguages.settle()
  assert.equal(codeLanguages.resolve('py'), null)
  // Arrivals name only the changed language; a parser loaded while disabled publishes nothing.
  assert.deepEqual(changes, [
    ['rs', 'rust'],
    ['py', 'python'],
  ])
  codeLanguages.setEnabled('python', true)
  assert.ok(codeLanguages.resolve('py'))
  assert.deepEqual(changes.at(-1), ['py', 'python'])
  assert.match(codeHtml('def sample(): return 1', 'py'), /hibi-token-keyword/)
})

test('production entry keeps editor implementations behind demand imports', async () => {
  const chunks = JSON.parse(
    await readFile('out/renderer/startup-bundle.json', 'utf8'),
  )
  const byFile = new Map(chunks.map((chunk) => [chunk.file, chunk]))
  const reached = new Set()
  const visit = (file) => {
    if (reached.has(file)) return
    reached.add(file)
    for (const dependency of byFile.get(file)?.imports ?? []) visit(dependency)
  }
  for (const chunk of chunks) if (chunk.entry) visit(chunk.file)
  const initial = chunks
    .filter((chunk) => reached.has(chunk.file))
    .flatMap((chunk) => chunk.modules)
    .join('\n')
  assert.doesNotMatch(
    initial,
    /src\/renderer\/src\/(?:Editor|SourceEditor|FormatEditor|CommandPalette)\.tsx|src\/renderer\/src\/document-media\.ts/,
  )
  assert.doesNotMatch(initial, /node_modules\/@tiptap\//)
  assert.doesNotMatch(
    initial,
    /src\/addons\/(?:math|text-extras)\/grammar\.ts|src\/shared\/marked-inline-start\.ts/,
  )
  assert.doesNotMatch(
    initial,
    /src\/shared\/marked-(?:blocks|leaf-blocks|footnotes)\.ts/,
  )
  assert.doesNotMatch(
    initial,
    /src\/renderer\/src\/OutlineFormula\.tsx|node_modules\/katex\//,
  )
  assert.doesNotMatch(
    initial,
    /src\/renderer\/src\/FormattedEditor\.tsx|node_modules\/@codemirror\//,
  )
  assert.ok(
    chunks.some((chunk) =>
      chunk.modules.includes('src/renderer/src/FormattedEditor.tsx'),
    ),
  )
  assert.ok(
    chunks.some((chunk) =>
      chunk.modules.includes('src/renderer/src/SourceEditor.tsx'),
    ),
  )
  assert.ok(
    chunks.some((chunk) =>
      chunk.modules.includes('src/renderer/src/FormatEditor.tsx'),
    ),
  )
  assert.ok(
    chunks.some((chunk) =>
      chunk.modules.includes('src/renderer/src/CommandPalette.tsx'),
    ),
  )
})

test('startup catalog stays within the main byte budget and leaves notices and authors lazy', async () => {
  const chunks = JSON.parse(
    await readFile('out/renderer/startup-bundle.json', 'utf8'),
  )
  const byFile = new Map(chunks.map((chunk) => [chunk.file, chunk]))
  const reached = new Set()
  const visit = (file) => {
    if (reached.has(file)) return
    reached.add(file)
    for (const dependency of byFile.get(file)?.imports ?? []) visit(dependency)
  }
  for (const chunk of chunks) if (chunk.entry) visit(chunk.file)
  const initial = chunks.filter((chunk) => reached.has(chunk.file))
  // Catalog baseline: 677,008 bytes once the Tiptap editor was removed. Each
  // addition to the startup closure adds its bytes here, with the reason.
  // Keeping Settings open while a file, tab or new note opens adds 88 bytes (#742),
  // scrolling undo and redo to the selection they restore adds 65 (#737),
  // keeping an addon's failure notice when a note opens adds 27 (#750),
  // running an addon's undo and redo in the view the user works in adds 491 (#745),
  // keeping a pane's undo steps, caret and kept place when a split opens or closes adds 539 (#759),
  // and sharing the menu store with the remote image menu, which moves it into
  // a chunk of its own, adds 36 (#735).
  // The dictionary's declared commands, which work before it starts, and
  // commands that wait for their addon's editor features add 1,504 (#746).
  // Following the view's current editor while a command waits for its
  // addon's features adds 93 (#766).
  // Marking the app when Linux window controls are hidden, so the title bar
  // gives back their space, adds 109 (#733).
  // Keeping the redo steps an edit replaces as a branch, and the step each
  // save wrote, so a note's undo history outlives closing it, adds 2,933
  // (#782); storing and restoring that history loads later.
  // Going to a step of that tree, knowing which of its states saves kept as
  // versions, and restoring a saved version as an edit undo takes back, adds
  // 877 (#786); the History view loads later.
  // Autosave waiting until an input method commits what it composes adds
  // 332 (#790).
  // Registering the undo history flush at app boot, so pages without the
  // preload can load the document runtime, adds 17 (#793).
  // Leaving Enter and Escape to an input method while it composes, in the
  // explorer, the palette, find and dialogs, adds 150 (#804).
  // Counting a step's carets in the undo history's size adds 92 (#795).
  // Running a menu or shortcut command that arrives during a file operation
  // once it finishes, instead of dropping it, a save among them first, adds
  // 499 (#794).
  // Past the step limit, making old steps typed without a pause into one, so
  // undo still reaches the oldest text, adds 940 (#803).
  // Keeping the newest 32 undo steps as they were typed adds 20 (#807).
  // Letting tab clicks, tab closes, links, file opens, media and addon
  // commands wait for a file operation like keys do, and dropping what
  // arrives behind a file dialog, adds 785 (#808).
  // Finding History by "version" in the palette adds 61 (#814).
  // Image documents and their demand-loaded viewer add 1,801 (#815).
  // Sending repeated Save commands to their coalescing handler adds 27 (#818).
  // Loading the stream resolver inside the image viewer's effect, without a
  // nested Suspense delay, adds 132 (#817).
  // Keeping the undo steps a save took as it took them, through redo, a save
  // landing late or writing a later version and steps going, adds 149 (#810).
  // Remembering which states saves kept as versions when a note reopens adds
  // 70 (#820).
  // Flagging only the texts a save kept as versions adds 55 (#830).
  // Letting tab keys, addon tab clicks and tab moves wait for a file operation,
  // telling screen readers so, and dropping what arrives while editing is paused, adds 461 (#822).
  // Letting each media drop and each new note or open an addon asks for wait
  // for a file operation on its own adds 22 (#825).
  // Letting close split wait for a file operation adds 62 (#826).
  // Restoring a saved version that History returns once a file operation is
  // done, and showing its change in the editor, adds 24 (#828).
  // Letting an addon send an edit again after a busy answer adds 41 (#836).
  // Saving through a program holding a note, and saying why it can't, adds 225 (#858).
  // Letting dropped files wait, each going in before the next starts, adds 139 (#862).
  // Showing any error an addon can throw, however long or unreadable, adds 92 (#854).
  // Saying when a program holds a note, and a held autosave's turns and notice,
  // adds 958 (#866).
  // Keeping one likely-addon list across different errors adds 924 (#872).
  // Asking after launch whether a crash left unsaved text, and opening what it
  // left, adds 528 (#878).
  // Reading display blocks as Obsidian reads fenced math, including their
  // closed state, preferences and shared list bounds, adds 894 (#731).
  // The Editor width addon's catalog entry and icon, and status bar sliders and
  // switches for addons, add 1,929 (#868).
  // Not taking a write's late storage notice for someone else's change, which
  // made autocomplete forget words typed after a save, adds 97 (#936).
  // Not taking an older storage notice over a newer commit, or over a newer
  // schema learned from a refused write, adds 40 (#937).
  // Applying an edit at every line of a large selection, such as Tab over a
  // megabyte of code, in one pass over the source tree adds 1,207 (#964).
  // Default-on autosave and resting from each attempt's end, for at most five
  // minutes, adds 227 (#883).
  // Listing the built-in Obsidian themes addon (off by default) in the addon
  // catalog adds 291 bytes (paired builds with only its catalog registration
  // omitted: 695,932 -> 696,223); its code loads only when enabled.
  // Registering the minimal, off-by-default Obsidian plugins catalog entry adds
  // 1,332 bytes (paired catalog omission: 694,891 -> 696,223; identical initial module sets).
  // Plugin code stays lazy, including the services registered by other lanes.
  const obsidianPluginCatalogBytes = 1332
  // Reopening a saved note where it was left, from the place its tab last
  // reported and sent before the tab closes or Hibi quits, adds 752 (#699).
  const bytes = initial.reduce((sum, chunk) => sum + chunk.bytes, 0)
  assert.ok(
    bytes <=
      677008 +
        88 +
        65 +
        27 +
        491 +
        539 +
        36 +
        1504 +
        93 +
        109 +
        2933 +
        877 +
        332 +
        17 +
        150 +
        92 +
        499 +
        940 +
        20 +
        785 +
        61 +
        1801 +
        27 +
        132 +
        149 +
        70 +
        55 +
        461 +
        22 +
        62 +
        24 +
        41 +
        225 +
        139 +
        92 +
        958 +
        924 +
        528 +
        894 +
        1929 +
        97 +
        40 +
        1207 +
        227 +
        752 +
        291 +
        obsidianPluginCatalogBytes,
    `startup catalog grew to ${bytes} bytes`,
  )
  const modules = initial.flatMap((chunk) => chunk.modules).join('\n')
  assert.doesNotMatch(modules, /src\/addons\/obsidian(?:\/|-themes\/)/)
  assert.doesNotMatch(modules, /node_modules\/moment\//)
  assert.doesNotMatch(
    modules,
    /src\/(?:renderer\/src\/local-diagnostics-report|shared\/local-diagnostics(?:-budget)?)\.ts/,
  )
  assert.doesNotMatch(modules, /markdown-flavor-guard\.ts|flavor-syntax\.ts/)
  assert.doesNotMatch(
    modules,
    /addons\/authors\.ts|addons\/[^/]+\/(?:manifest\.ts|hibi-addon\.json)|docs\/licenses\//,
  )
  assert.doesNotMatch(
    modules,
    /addons\/[^/]+\/(?:index\.(?:tsx?|m?js)|Settings\.tsx|[^/]+\.md)|addons\/sdk(?:\.ts|-ui\.ts)|hibi-addon-catalog\/details|@codemirror\//,
  )
  assert.doesNotMatch(
    chunks.flatMap((chunk) => chunk.modules).join('\n'),
    /src\/(?:user)?addons\/[^/]+\/native\.tsx?/,
  )
  assert.doesNotMatch(
    modules,
    /addons\/sdk-(?:loader|formatted|legacy-rich)\.ts|renderer\/src\/formatted-(?:flavor|addon-compatibility|compatibility)\.ts/,
  )
  assert.doesNotMatch(modules, /src\/renderer\/src\/window-desktop\.ts/)
  assert.doesNotMatch(modules, /src\/shared\/marked-blocks\.ts/)
  assert.ok(
    chunks.some(
      (chunk) =>
        !reached.has(chunk.file) &&
        chunk.modules.includes('src/renderer/src/window-desktop.ts'),
    ),
  )
  const code = (
    await Promise.all(
      // Vite discards the report's empty javascript facades for css-only chunks.
      initial
        .filter((chunk) => chunk.bytes > 1)
        .map((chunk) => readFile(join('out/renderer', chunk.file), 'utf8')),
    )
  ).join('\n')
  const server = await createServer({
    configFile: false,
    optimizeDeps: { noDiscovery: true },
    root: resolve('.'),
    server: { middlewareMode: true },
    appType: 'custom',
  })
  try {
    const { readAddonPackages } = await server.ssrLoadModule(
      '/scripts/addon-packages.ts',
    )
    const packages = await readAddonPackages()
    let notices = 0
    for (const { manifest } of packages) {
      for (const author of manifest.authors ?? [])
        for (const identity of [author.discordId, author.github].filter(
          Boolean,
        ))
          assert.equal(
            code.includes(identity),
            false,
            `startup contains author details: ${manifest.id}`,
          )
      for (const license of manifest.licenses ?? []) {
        const lines = license.text
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter((line) => line.length >= 40)
        assert.ok(
          lines.length,
          `missing notice probe: ${manifest.id}/${license.id}`,
        )
        assert.equal(
          lines.every(
            (line) =>
              code.includes(line) ||
              code.includes(JSON.stringify(line).slice(1, -1)),
          ),
          false,
          `startup contains bundled license text: ${manifest.id}/${license.id}`,
        )
        notices++
      }
    }
    assert.ok(notices > 0)
  } finally {
    await server.close()
  }
  assert.ok(
    chunks.some((chunk) =>
      chunk.modules.some((module) =>
        module.includes('hibi-addon-catalog/details'),
      ),
    ),
  )
})

test('shared format registration does not statically load source parsers', async () => {
  const chunks = JSON.parse(
    await readFile('out/renderer/startup-bundle.json', 'utf8'),
  )
  const byFile = new Map(chunks.map((chunk) => [chunk.file, chunk]))
  const reached = new Set()
  const visit = (file) => {
    if (reached.has(file)) return
    reached.add(file)
    for (const dependency of byFile.get(file)?.imports ?? []) visit(dependency)
  }
  const entry = chunks.find((chunk) =>
    chunk.modules.includes('src/addons/_shared/format-renderer.tsx'),
  )
  assert.ok(entry)
  visit(entry.file)
  const modules = chunks
    .filter((chunk) => reached.has(chunk.file))
    .flatMap((chunk) => chunk.modules)
    .join('\n')
  assert.doesNotMatch(modules, /node_modules\/@codemirror\//)
  assert.doesNotMatch(modules, /src\/addons\/_shared\/format-language\.ts/)
})

test('blank startup leaves disabled runtimes and closed settings unloaded and source unmounted', {
  timeout: 30000,
}, async (t) => {
  const profile = await mkdtemp(join(tmpdir(), 'hibi-startup-performance-'))
  const app = await electron.launch({
    args: [resolve('.'), `--user-data-dir=${profile}`],
  })
  t.after(async () => {
    await app.evaluate(({ dialog }) => {
      dialog.showMessageBox = async () => ({ response: 1 })
    })
    await app.close()
    await rm(profile, { recursive: true, force: true })
  })
  const page = await app.firstWindow()
  await waitForFormattedEditor(app, page)
  await page
    .getByRole('textbox', { name: 'Document editor', exact: true })
    .waitFor()
  await page.evaluate(
    () => new Promise((resolve) => requestIdleCallback(resolve)),
  )
  assert.equal(
    await page
      .getByRole('textbox', { name: 'Document editor', exact: true })
      .evaluate((element) => element === document.activeElement),
    true,
  )
  assert.equal(await page.locator('.rich-pane .cm-editor').count(), 1)
  assert.equal(await page.locator('.source-pane .cm-editor').count(), 0)
  const chunks = JSON.parse(
    await readFile('out/renderer/startup-bundle.json', 'utf8'),
  )
  const session = await page.context().newCDPSession(page)
  const files = new Set()
  session.on('Debugger.scriptParsed', ({ url }) => {
    if (url.startsWith('app://hibi/')) files.add(new URL(url).pathname.slice(1))
  })
  await session.send('Debugger.enable')
  const loadedModules = async () => {
    return chunks
      .filter((chunk) => files.has(chunk.file))
      .flatMap((chunk) => chunk.modules)
      .join('\n')
  }
  const initial = await loadedModules()
  assert.match(initial, /src\/renderer\/src\/main\.tsx/)
  assert.doesNotMatch(initial, /hibi-addon-catalog\/details/)
  assert.doesNotMatch(
    initial,
    /src\/addons\/(?:math|typst|mdx|graph|git|word-count|block-drag|diagnostics)\/index\./,
  )
  assert.doesNotMatch(
    initial,
    /src\/renderer\/src\/(?:SettingsScreen|History)\.tsx/,
  )
  // The formatted view uses SourceEditor; its separate source pane stays unmounted.
  assert.match(initial, /src\/renderer\/src\/SourceEditor\.tsx/)
  assert.doesNotMatch(initial, /node_modules\/(?:@tiptap\/|prosemirror-)/)
  assert.doesNotMatch(initial, /src\/renderer\/src\/FormatEditor\.tsx/)
  await page.evaluate(() => {
    const editor = document.querySelector('.editor-surface')
    const height = editor.getBoundingClientRect().height
    window.paletteLayout = { resized: false, loading: false }
    window.paletteResize = new ResizeObserver(() => {
      if (editor.getBoundingClientRect().height !== height)
        window.paletteLayout.resized = true
    })
    window.paletteResize.observe(editor)
    window.paletteMutations = new MutationObserver((records) => {
      if (
        records.some((record) =>
          [...record.addedNodes].some(
            (node) => node.nodeType === 1 && node.matches('.loading-screen'),
          ),
        )
      )
        window.paletteLayout.loading = true
    })
    window.paletteMutations.observe(document.querySelector('.app'), {
      childList: true,
    })
  })
  // The palette stays off the startup path but loads once the window is idle,
  // so keys typed right after its shortcut reach its search field.
  const paletteChunk = chunks.find((chunk) =>
    chunk.modules.includes('src/renderer/src/CommandPalette.tsx'),
  ).file
  if (!files.has(paletteChunk))
    await new Promise((resolve) => {
      const parsed = ({ url }) => {
        if (url !== `app://hibi/${paletteChunk}`) return
        session.off('Debugger.scriptParsed', parsed)
        resolve()
      }
      session.on('Debugger.scriptParsed', parsed)
    })
  await pressShortcut(
    app,
    process.platform === 'darwin' ? 'Meta+k' : 'Control+k',
  )
  const search = page.getByRole('combobox', { name: 'Search commands' })
  await search.waitFor()
  await page
    .locator('.command-palette')
    .evaluate((element) =>
      Promise.all(
        element.getAnimations().map((animation) => animation.finished),
      ),
    )
  assert.deepEqual(
    await page.evaluate(() => {
      window.paletteResize.disconnect()
      window.paletteMutations.disconnect()
      return window.paletteLayout
    }),
    { resized: false, loading: false },
  )
  await search.fill('properties by default')
  await page
    .getByRole('option', { name: /expand properties by default/i })
    .waitFor()
  await search.press('Escape')
  await page.locator('.command-palette').waitFor({ state: 'hidden' })
  await clickMenu(app, 'Settings')
  assert.match(await loadedModules(), /src\/renderer\/src\/SettingsScreen\.tsx/)
  await page.getByRole('tab', { name: 'Addon Manager', exact: true }).click()
  await page
    .locator('.addon-list [data-discord-id="297656178358616064"]')
    .waitFor()
  assert.match(await loadedModules(), /hibi-addon-catalog\/details/)
  await page
    .getByRole('searchbox', { name: 'Filter addons', exact: true })
    .fill('angelo')
  await page.getByRole('checkbox', { name: 'Vim', exact: true }).waitFor()
  assert.doesNotMatch(await loadedModules(), /src\/addons\/vim\/index\./)
  assert.doesNotMatch(
    await loadedModules(),
    /src\/addons\/(?:math|typst|mdx)\/index\./,
  )
})

test('default diagrams start with markdown documents and load pele only for a diagram', {
  timeout: 30000,
}, async (t) => {
  const profile = await mkdtemp(join(tmpdir(), 'hibi-startup-mermaid-'))
  const app = await electron.launch({
    args: [resolve('.'), `--user-data-dir=${profile}`],
  })
  t.after(async () => {
    await app.close()
    await rm(profile, { recursive: true, force: true })
  })
  const page = await app.firstWindow()
  await waitForFormattedEditor(app, page)
  await page
    .getByRole('textbox', { name: 'Document editor', exact: true })
    .waitFor()
  await page.evaluate(
    () => new Promise((resolve) => requestIdleCallback(resolve)),
  )
  const chunks = JSON.parse(
    await readFile('out/renderer/startup-bundle.json', 'utf8'),
  )
  const session = await page.context().newCDPSession(page)
  const files = new Set()
  session.on('Debugger.scriptParsed', ({ url }) => {
    if (url.startsWith('app://hibi/')) files.add(new URL(url).pathname.slice(1))
  })
  await session.send('Debugger.enable')
  const loaded = () =>
    chunks
      .filter((chunk) => files.has(chunk.file))
      .flatMap((chunk) => chunk.modules)
  assert.match(loaded().join('\n'), /src\/addons\/mermaid\/index\.tsx/)
  assert.doesNotMatch(
    loaded().join('\n'),
    /node_modules\/(?:pele|mermaid|@mermaid-js|@tiptap|prosemirror-[a-z-]+)\//,
  )
  const note = join(profile, 'diagram.md')
  await writeFile(note, '```mermaid\nflowchart LR\n  A --> B\n```\n')
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
  }, note)
  await pressShortcut(
    app,
    process.platform === 'darwin' ? 'Meta+o' : 'Control+o',
  )
  await page.locator('.mermaid-block .mermaid-diagram > svg').waitFor()
  // Pele's core loads with the first diagram; other diagram types stay unloaded.
  const pele = chunks
    .flatMap((chunk) => chunk.modules)
    .filter((module) => module.includes('node_modules/pele/'))
  const loadedPele = loaded().filter((module) =>
    module.includes('node_modules/pele/'),
  )
  assert.ok(loadedPele.some((module) => module.endsWith('/esm/lazy.js')))
  assert.ok(
    loadedPele.length < pele.length / 2,
    `${loadedPele.length} of ${pele.length} pele modules loaded`,
  )
})

test('unrelated enabled formats defer source parsers until first source use', {}, async (t) => {
  const profile = await mkdtemp(join(tmpdir(), 'hibi-startup-formats-'))
  await writeFile(
    join(profile, 'addons.json'),
    JSON.stringify({ rst: true, html: true }),
  )
  const app = await electron.launch({
    args: [resolve('.'), `--user-data-dir=${profile}`],
  })
  t.after(async () => {
    await app.close()
    await rm(profile, { recursive: true, force: true })
  })
  const page = await app.firstWindow()
  await waitForFormattedEditor(app, page)
  await page.waitForFunction(
    () => performance.getEntriesByName('hibi:addon:rst').length,
  )
  const order = await page.evaluate(() => ({
    ready: performance.getEntriesByName('hibi:editing-capabilities')[0]
      ?.startTime,
    format: performance.getEntriesByName('hibi:addon:rst')[0]?.startTime,
  }))
  assert.ok(order.format >= order.ready, JSON.stringify(order))
  // Formats start from an idle callback that can run before the editor
  // commits its editable state, so wait for that state instead of sampling it.
  await waitForDocumentEditor(app, page)
  await page.waitForFunction(
    () => performance.getEntriesByName('hibi:addon:html').length,
  )
  const chunks = JSON.parse(
    await readFile('out/renderer/startup-bundle.json', 'utf8'),
  )
  const session = await page.context().newCDPSession(page)
  const files = new Set()
  session.on('Debugger.scriptParsed', ({ url }) => {
    if (url.startsWith('app://hibi/')) files.add(new URL(url).pathname.slice(1))
  })
  await session.send('Debugger.enable')
  const modules = () =>
    chunks
      .filter((chunk) => files.has(chunk.file))
      .flatMap((chunk) => chunk.modules)
      .join('\n')
  assert.doesNotMatch(
    modules(),
    /src\/addons\/_shared\/format-language\.ts|node_modules\/@codemirror\/lang-html\//,
  )
  const file = join(profile, 'note.html')
  await writeFile(file, '<h1>hello</h1>\r\n')
  await app.evaluate(({ dialog }, file) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] })
  }, file)
  await pressShortcut(
    app,
    process.platform === 'darwin' ? 'Meta+o' : 'Control+o',
  )
  await page
    .getByRole('textbox', { name: 'HTML editor', exact: true })
    .waitFor()
  await page.locator('.source-pane .hibi-token-type').first().waitFor()
  assert.match(modules(), /src\/addons\/_shared\/format-language\.ts/)
  assert.match(modules(), /node_modules\/@codemirror\/lang-html\//)
  assert.doesNotMatch(modules(), /node_modules\/@codemirror\/lang-markdown\//)
  // The formatted host loads the shared chunked language.
  assert.match(modules(), /src\/shared\/chunked-markdown\.ts/)
  assert.doesNotMatch(
    modules(),
    /node_modules\/@codemirror\/legacy-modes\/mode\/(?:stex|textile|r)\./,
  )
  assert.equal(
    (await page.evaluate(() => window.hibi.getDocument())).markdown,
    '<h1>hello</h1>\r\n',
  )
})

test('every built-in editor addon starts without tiptap or prosemirror', {
  timeout: 60000,
}, async (t) => {
  const profile = await mkdtemp(join(tmpdir(), 'hibi-startup-codemirror-'))
  // Optional addons that had Tiptap features; markdown, mermaid, tags, text
  // extras and slash commands start by default.
  const optional = ['math', 'typst', 'block-drag', 'dictionary', 'word-count']
  await writeFile(
    join(profile, 'addons.json'),
    JSON.stringify(Object.fromEntries(optional.map((id) => [id, true]))),
  )
  const note = join(profile, 'note.md')
  await writeFile(
    note,
    '# Note #tag\n\n**bold** ~~gone~~ ==marked== [[other]] H~2~O $x^2$\n\n-# small text\n\n> [!note]\n> callout\n\n- [ ] task\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\n```mermaid\nflowchart LR\n  A --> B\n```\n\n$$\nE = mc^2\n$$\n',
  )
  const app = await electron.launch({
    args: [resolve('.'), `--user-data-dir=${profile}`, note],
  })
  t.after(async () => {
    await app.close()
    await rm(profile, { recursive: true, force: true })
  })
  const page = await app.firstWindow()
  await waitForDocumentEditor(app, page)
  assert.equal(
    await page.evaluate(() => localStorage.getItem('hibi:formatted-engine')),
    null,
  )
  await page.locator('.rich-pane .hibi-formatted .cm-content').first().waitFor()
  await page.locator('.mermaid-block .mermaid-diagram > svg').waitFor()
  const started = [
    'markdown',
    'mermaid',
    'tags',
    'text-extras',
    'slash-commands',
    ...optional,
  ]
  for (const id of started)
    await page.waitForFunction(
      (id) => performance.getEntriesByName(`hibi:addon:${id}`).length,
      id,
    )
  await page.evaluate(
    () => new Promise((resolve) => requestIdleCallback(resolve)),
  )
  const chunks = JSON.parse(
    await readFile('out/renderer/startup-bundle.json', 'utf8'),
  )
  const session = await page.context().newCDPSession(page)
  const files = new Set()
  session.on('Debugger.scriptParsed', ({ url }) => {
    if (url.startsWith('app://hibi/')) files.add(new URL(url).pathname.slice(1))
  })
  await session.send('Debugger.enable')
  const modules = chunks
    .filter((chunk) => files.has(chunk.file))
    .flatMap((chunk) => chunk.modules)
    .join('\n')
  for (const id of started)
    assert.match(modules, new RegExp(`src/addons/${id}/index\\.`), id)
  assert.doesNotMatch(modules, /node_modules\/(?:@tiptap\/|prosemirror-)/)
  assert.doesNotMatch(modules, /src\/renderer\/src\/Editor\.tsx/)
})
