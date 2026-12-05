import assert from 'node:assert/strict'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import {
  electron,
  waitForDocumentEditor,
  waitForFormattedEditor,
} from './electron.mjs'
import {
  clickMenu,
  replaceRichText,
  replaceSourceText,
  splitTab,
} from './keyboard.mjs'
import { waitForAsync } from './poll.mjs'

test('split panes keep both editors mounted, edit both files, and share one document session', {
  timeout: 90000,
}, async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hibi-split-tabs-'))
  const a = join(root, 'a.md')
  const b = join(root, 'b.md')
  await writeFile(a, 'original a')
  await writeFile(b, 'original b')
  const bPath = await realpath(b)
  const app = await electron.launch({
    args: [resolve('.'), `--user-data-dir=${join(root, 'profile')}`],
  })
  t.after(async () => {
    await app.evaluate(({ dialog }) => {
      globalThis.releaseSplitAppend?.()
      globalThis.releaseSplitAutosave?.()
      globalThis.restoreSplitAutosaveRename?.()
      dialog.showMessageBox = async () => ({ response: 1 })
    })
    await app.close()
    await rm(root, { recursive: true, force: true })
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(7500)
  await waitForFormattedEditor(app, page)
  await page.locator('[data-status-id="autosave"]').click()
  await page.getByRole('checkbox', { name: /^autosave$/i }).check()
  await page.getByLabel(/^save after$/i).selectOption('1000')
  await page.getByRole('button', { name: /^back to app$/i }).click()
  await page.locator('.app[data-screen="editor"]').waitFor()
  const open = async (file) => {
    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({
        canceled: false,
        filePaths: [path],
      })
    }, file)
    await clickMenu(app, 'Open…')
    await waitForAsync(
      page,
      async (name) => (await window.hibi.getDocument()).name === name,
      basename(file),
    )
    await waitForDocumentEditor(app, page)
  }
  await open(a)
  const aId = (await page.evaluate(() => window.hibi.getDocument())).tabId
  await open(b)
  const bDocument = await page.evaluate(() => window.hibi.getDocument())
  const bId = bDocument.tabId
  await page.getByRole('tab', { name: 'a.md' }).click()
  await waitForAsync(
    page,
    async (id) => (await window.hibi.getDocument()).tabId === id,
    aId,
  )
  await page.waitForFunction(
    (id) =>
      document.querySelector('.app')?.getAttribute('aria-busy') === 'false' &&
      document
        .getElementById(`document-tab-${id}`)
        ?.getAttribute('aria-selected') === 'true',
    aId,
  )
  await app.evaluate(
    ({ ipcMain }, ids) => {
      const focus = ipcMain._invokeHandlers.get('document:focus-tab')
      const get = ipcMain._invokeHandlers.get('document:get')
      const transfer = ipcMain._invokeHandlers.get('document:transfer-open')
      if (!transfer) throw new Error('Document transfer is unavailable.')
      if (!focus) throw new Error('Document focus handler is unavailable.')
      if (!get) throw new Error('Document get handler is unavailable.')
      let phase = 0
      globalThis.splitRecoveryTransfers = 0
      ipcMain.removeHandler('document:focus-tab')
      ipcMain.handle('document:focus-tab', async (...args) => {
        if (phase === 1 && args[1] === ids.left) {
          phase = 2
          throw new Error('Simulated focus rollback failure.')
        }
        const metadata = await focus(...args)
        if (phase === 0 && args[1] === ids.right) {
          phase = 1
          return { ...metadata, contentVersion: metadata.contentVersion + 1 }
        }
        if (phase === 2 && args[1] === ids.left) {
          phase = 3
          return { ...metadata, contentVersion: metadata.contentVersion + 1 }
        }
        return metadata
      })
      ipcMain.removeHandler('document:get')
      ipcMain.handle('document:get', async (...args) => {
        const document = await get(...args)
        if (phase === 3) {
          phase = 4
          // Replacing the retained session at the same version must fail.
          globalThis.splitRecoveryTransfers++
          return transfer(args[0], document.tabId)
        }
        return document
      })
    },
    { left: aId, right: bId },
  )
  await splitTab(app, page, bId)
  await page.getByRole('button', { name: 'Retry document focus' }).waitFor()
  assert.equal(await page.locator('.app').getAttribute('aria-busy'), 'true')
  assert.equal(await page.locator('.editor-page[data-side]').count(), 0)
  assert.equal(
    (await page.evaluate(() => window.hibi.getDocument())).tabId,
    bId,
  )
  await page.getByRole('button', { name: 'Retry document focus' }).click()
  await page
    .getByText('This tab has local edits waiting to synchronize. Try again.')
    .waitFor()
  assert.equal(await app.evaluate(() => globalThis.splitRecoveryTransfers), 1)
  assert.equal(await page.locator('.app').getAttribute('aria-busy'), 'true')
  await page.getByRole('button', { name: 'Retry document focus' }).waitFor()
  assert.equal(
    (await page.evaluate(() => window.hibi.getDocument())).tabId,
    aId,
  )
  await page.getByRole('button', { name: 'Retry document focus' }).click()
  await page.waitForFunction(
    () => document.querySelector('.app')?.getAttribute('aria-busy') === 'false',
  )
  await page.getByRole('button', { name: 'Retry document focus' }).waitFor({
    state: 'hidden',
  })
  assert.equal(
    (await page.evaluate(() => window.hibi.getDocument())).tabId,
    aId,
  )
  await splitTab(app, page, bId)
  const left = page.locator(
    '.editor-page[data-side="left"] [aria-label="Document editor"]',
  )
  const right = page.locator(
    '.editor-page[data-side="right"] [aria-label="Document editor"]',
  )
  await left.waitFor()
  await right.waitFor()
  assert.equal(await page.locator('.editor-page[data-side]').count(), 2)
  await waitForAsync(
    page,
    async (id) => (await window.hibi.getDocument()).tabId === id,
    bId,
  )
  await waitForDocumentEditor(app, page)
  const splitState = await page.evaluate(async () => ({
    native: (await window.hibi.getDocument()).tabId,
    panes: Array.from(document.querySelectorAll('.editor-page[data-side]')).map(
      (pane) => ({
        side: pane.getAttribute('data-side'),
        active: pane.getAttribute('data-active'),
        title: pane.querySelector('.split-tab-heading')?.textContent,
      }),
    ),
  }))
  assert.equal(splitState.native, bId, JSON.stringify(splitState))
  await page.waitForFunction(
    () =>
      document
        .querySelector('.editor-page[data-side="right"]')
        ?.getAttribute('data-active') === 'true',
  )
  await page.setViewportSize({ width: 600, height: 700 })
  assert.equal(
    await left.isVisible(),
    false,
    JSON.stringify(
      await page.evaluate(() => ({
        width: innerWidth,
        split: document
          .querySelector('.split-tab-pages')
          ?.getAttribute('data-split'),
        panes: Array.from(
          document.querySelectorAll('.editor-page[data-side]'),
        ).map((pane) => ({
          side: pane.getAttribute('data-side'),
          active: pane.getAttribute('data-active'),
          display: getComputedStyle(pane).display,
        })),
      })),
    ),
  )
  assert.equal(await right.isVisible(), true)
  await page.setViewportSize({ width: 1200, height: 700 })
  assert.equal(await left.isVisible(), true)
  await app.evaluate(({ ipcMain }) => {
    const attach = ipcMain._invokeHandlers.get('media:attach')
    if (!attach) throw new Error('Media attachment handler is unavailable.')
    globalThis.splitAttachCalls = 0
    ipcMain.removeHandler('media:attach')
    ipcMain.handle('media:attach', (...args) => {
      globalThis.splitAttachCalls++
      return attach(...args)
    })
  })
  await left.evaluate((element) => {
    const transfer = new DataTransfer()
    transfer.items.add(new File(['image'], 'photo.png', { type: 'image/png' }))
    element.dispatchEvent(
      new DragEvent('drop', {
        bubbles: true,
        cancelable: true,
        dataTransfer: transfer,
      }),
    )
  })
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  )
  assert.equal(await app.evaluate(() => globalThis.splitAttachCalls), 0)
  await page.evaluate(() => {
    window.splitNodes = {
      left: document.querySelector(
        '.editor-page[data-side="left"] [aria-label="Document editor"]',
      ),
      right: document.querySelector(
        '.editor-page[data-side="right"] [aria-label="Document editor"]',
      ),
    }
  })
  await left.click()
  await right.click()
  await left.click()
  await right.click()
  await waitForAsync(
    page,
    async (id) => (await window.hibi.getDocument()).tabId === id,
    bId,
  )
  await page.waitForFunction(
    () =>
      document
        .querySelector('.editor-page[data-side="right"]')
        ?.getAttribute('data-active') === 'true',
  )

  await left.click()
  await waitForAsync(
    page,
    async (id) => (await window.hibi.getDocument()).tabId === id,
    aId,
  )
  await app.evaluate(({ ipcMain }) => {
    const append = ipcMain._invokeHandlers.get('document:append')
    if (!append) throw new Error('Document journal handler is unavailable.')
    let started
    globalThis.splitAppendStarted = new Promise((resolve) => {
      started = resolve
    })
    globalThis.pauseSplitAppend = true
    ipcMain.removeHandler('document:append')
    ipcMain.handle('document:append', async (...args) => {
      if (!globalThis.pauseSplitAppend) return append(...args)
      globalThis.pauseSplitAppend = false
      started()
      await new Promise((resolve) => {
        globalThis.releaseSplitAppend = resolve
      })
      return append(...args)
    })
  })
  await waitForDocumentEditor(app, page)
  await replaceRichText(page, left, 'edited a')
  await app.evaluate(() => globalThis.splitAppendStarted)
  await right.click()
  await page.waitForFunction(
    () => document.querySelector('.app')?.getAttribute('aria-busy') === 'true',
  )
  assert.match(await left.innerText(), /edited a/)
  await app.evaluate(() => globalThis.releaseSplitAppend())
  await waitForAsync(
    page,
    async (id) => (await window.hibi.getDocument()).tabId === id,
    bId,
  )
  await left.click()
  await waitForAsync(
    page,
    async (id) => (await window.hibi.getDocument()).tabId === id,
    aId,
  )
  assert.equal(
    (await page.evaluate(() => window.hibi.getDocument())).markdown,
    'edited a',
  )
  await assert.rejects(
    page.evaluate(
      (target) => window.hibi.focusDocumentTab(target.id, target.expected),
      {
        id: bId,
        expected: {
          contentVersion: bDocument.contentVersion + 1,
          revision: bDocument.revision,
        },
      },
    ),
  )
  assert.equal(
    (await page.evaluate(() => window.hibi.getDocument())).tabId,
    aId,
  )
  const aRevision = (await page.evaluate(() => window.hibi.getDocument()))
    .revision
  await page.waitForFunction(
    () => document.querySelector('.app')?.getAttribute('aria-busy') === 'false',
  )
  await page.evaluate(() => {
    window.splitKeyBusy = null
    document.addEventListener(
      'keydown',
      (event) => {
        if (event.key === 'Z') {
          window.splitKeyBusy = document
            .querySelector('.app')
            ?.getAttribute('aria-busy')
          window.splitKeyState = {
            target: event.target.tagName,
            active: document.activeElement?.tagName,
            editable: event.target.isContentEditable,
            focused: document.hasFocus(),
            editorEditable: document.querySelector(
              '.editor-page[data-active="true"] .rich-pane [aria-label="Document editor"]',
            )?.isContentEditable,
          }
        }
      },
      true,
    )
  })
  await right.click()
  await page.keyboard.type('Z')
  await waitForAsync(
    page,
    async (id) => (await window.hibi.getDocument()).tabId === id,
    bId,
  )
  await page.waitForFunction(
    () => document.querySelector('.app')?.getAttribute('aria-busy') === 'false',
  )
  const typed = (await right.innerText()).split('Z').length - 1
  const busy = await page.evaluate(() => window.splitKeyBusy)
  const keyState = await page.evaluate(() => window.splitKeyState)
  assert.ok(
    typed === 1 || (typed === 0 && busy === 'true'),
    `An immediate keypress must be inserted once or visibly blocked during focus (typed ${typed}, busy ${busy}, key ${JSON.stringify(keyState)}).`,
  )
  assert.doesNotMatch(await left.innerText(), /Z/)
  await app.evaluate(
    ({ ipcMain }, { path, tabId }) => {
      const autosave = ipcMain._invokeHandlers.get('document:autosave')
      if (!autosave) throw new Error('Autosave handler is unavailable.')
      globalThis.splitAutosaveCalls = 0
      globalThis.splitAutosaveStatuses = []
      globalThis.splitAutosaveRenames = []
      globalThis.splitAutosaveRenamed = false
      ipcMain.removeHandler('document:autosave')
      ipcMain.handle('document:autosave', (...args) => {
        if (args[1] !== tabId) return autosave(...args)
        globalThis.splitAutosaveCalls++
        return Promise.resolve(autosave(...args)).then((result) => {
          globalThis.splitAutosaveStatuses.push(result.status)
          return result
        })
      })
      const { syncBuiltinESMExports } = process.getBuiltinModule('node:module')
      const promises = process.getBuiltinModule('node:fs/promises')
      const rename = promises.rename
      globalThis.restoreSplitAutosaveRename = () => {
        promises.rename = rename
        syncBuiltinESMExports()
      }
      promises.rename = async (from, to) => {
        if (globalThis.splitAutosaveRenames.length < 12)
          globalThis.splitAutosaveRenames.push(to)
        await rename(from, to)
        if (to !== path) return
        globalThis.restoreSplitAutosaveRename()
        globalThis.splitAutosaveRenamed = true
        await new Promise((resolve) => {
          globalThis.releaseSplitAutosave = resolve
        })
      }
      syncBuiltinESMExports()
    },
    { path: bPath, tabId: bId },
  )
  await waitForDocumentEditor(app, page)
  await replaceRichText(page, right, 'edited b')
  const autosaveDeadline = performance.now() + 7000
  let autosaveState
  do {
    autosaveState = await app.evaluate(() => ({
      renamed: globalThis.splitAutosaveRenamed,
      calls: globalThis.splitAutosaveCalls,
      statuses: globalThis.splitAutosaveStatuses,
      renames: globalThis.splitAutosaveRenames,
    }))
    if (autosaveState.renamed) break
    await delay(30)
  } while (performance.now() < autosaveDeadline)
  assert.ok(
    autosaveState.renamed,
    JSON.stringify({ expected: bPath, autosaveState }),
  )
  assert.ok((await app.evaluate(() => globalThis.splitAutosaveCalls)) > 0)
  assert.equal(await readFile(b, 'utf8'), 'edited b')
  await left.click()
  await page.waitForFunction(
    () => document.querySelector('.app')?.getAttribute('aria-busy') === 'true',
  )
  assert.equal(
    (await page.evaluate(() => window.hibi.getDocument())).tabId,
    bId,
  )
  await app.evaluate(() => globalThis.releaseSplitAutosave())
  await waitForAsync(
    page,
    async (id) => (await window.hibi.getDocument()).tabId === id,
    aId,
  )
  await right.click()
  await waitForAsync(
    page,
    async (id) => (await window.hibi.getDocument()).tabId === id,
    bId,
  )
  const aAutosaveDeadline = performance.now() + 7000
  while (
    (await readFile(a, 'utf8')) !== 'edited a' &&
    performance.now() < aAutosaveDeadline
  )
    await delay(30)
  assert.equal(await readFile(a, 'utf8'), 'edited a')
  const bRevision = (await page.evaluate(() => window.hibi.getDocument()))
    .revision
  await left.click()
  await waitForAsync(
    page,
    async (id) => (await window.hibi.getDocument()).tabId === id,
    aId,
  )
  assert.equal(
    (await page.evaluate(() => window.hibi.getDocument())).revision,
    aRevision,
  )
  await right.click()
  await waitForAsync(
    page,
    async (id) => (await window.hibi.getDocument()).tabId === id,
    bId,
  )
  assert.equal(
    (await page.evaluate(() => window.hibi.getDocument())).revision,
    bRevision,
  )
  assert.equal(
    await page.evaluate(
      () =>
        window.splitNodes.left ===
          document.querySelector(
            '.editor-page[data-side="left"] [aria-label="Document editor"]',
          ) &&
        window.splitNodes.right ===
          document.querySelector(
            '.editor-page[data-side="right"] [aria-label="Document editor"]',
          ),
    ),
    true,
  )
  assert.match(await left.innerText(), /edited a/)
  assert.match(await right.innerText(), /edited b/)

  await left.click()
  await page.getByRole('button', { name: 'Source view', exact: true }).click()
  await page
    .locator('.editor-page[data-side="left"] .source-pane .cm-content')
    .waitFor()
  assert.equal(await right.isVisible(), true)
  await right.click()
  assert.equal(
    await page
      .locator('.editor-page[data-side="left"] .source-pane .cm-content')
      .isVisible(),
    true,
  )
  await page.evaluate(() => window.hibi.saveDocument(false))
  assert.equal(await readFile(b, 'utf8'), 'edited b')
  await page
    .locator('.editor-page[data-side="left"] .source-pane .cm-content')
    .click()
  await waitForAsync(
    page,
    async (id) => (await window.hibi.getDocument()).tabId === id,
    aId,
  )
  await page.evaluate(() => window.hibi.saveDocument(false))
  assert.equal(await readFile(a, 'utf8'), 'edited a')

  await page.getByRole('button', { name: 'Close split' }).click()
  await page.waitForFunction(
    () => !document.querySelector('.editor-page[data-side]'),
  )
  await page.locator('[data-status-id="autosave"]').click()
  await page.getByLabel(/^save after$/i).selectOption('30000')
  await page.getByRole('button', { name: /^back to app$/i }).click()
  await page.locator('.app[data-screen="editor"]').waitFor()
  await splitTab(app, page, aId)
  await page.locator('.split-tab-pages[data-split="true"]').waitFor()
  const leftSource = page.locator(
    '.editor-page[data-side="left"] .source-pane .cm-content',
  )
  const rightSource = page.locator(
    '.editor-page[data-side="right"] .source-pane .cm-content',
  )
  await leftSource.waitFor()
  await rightSource.waitFor()
  await rightSource.click()
  await waitForDocumentEditor(app, page, { name: 'Markdown editor' })
  await rightSource.press('End')
  await page.keyboard.type('!')
  await page.waitForFunction(() =>
    document
      .querySelector('.editor-page[data-side="left"] .source-pane .cm-content')
      ?.textContent?.includes('edited a!'),
  )
  const long = `edited a!\n${Array.from({ length: 100 }, (_, index) => `line ${index}`).join('\n')}`
  await replaceSourceText(page, rightSource, long)
  await page.waitForFunction(() =>
    document
      .querySelector('.editor-page[data-side="left"] .source-pane .cm-content')
      ?.textContent?.includes('line 99'),
  )
  const leftScroll = page.locator(
    '.editor-page[data-side="left"] .source-pane .cm-scroller',
  )
  const rightScroll = page.locator(
    '.editor-page[data-side="right"] .source-pane .cm-scroller',
  )
  const leftBefore = await leftScroll.evaluate((element) => element.scrollTop)
  await rightScroll.evaluate((element) => {
    element.scrollTop = 400
  })
  assert.ok((await rightScroll.evaluate((element) => element.scrollTop)) > 0)
  assert.equal(
    await leftScroll.evaluate((element) => element.scrollTop),
    leftBefore,
  )
  await leftSource.click()
  await waitForAsync(
    page,
    async (id) => (await window.hibi.getDocument()).tabId === id,
    aId,
  )
  assert.ok((await rightScroll.evaluate((element) => element.scrollTop)) > 0)
  await app.evaluate(({ dialog }) => {
    dialog.showMessageBox = async () => ({ response: 2 })
  })
  await page.locator(`[data-tab-key="${aId}"] .tab-close`).click()
  await page.waitForFunction(
    () => document.querySelector('.app')?.getAttribute('aria-busy') === 'false',
  )
  assert.equal(await page.locator('.editor-page[data-side]').count(), 2)
  // Both panes show one document: its outer heading switches without going busy.
  for (const side of ['right', 'left']) {
    await page
      .locator(`.editor-page[data-side="${side}"] > .split-tab-heading > span`)
      .click()
    await page.waitForFunction(
      (side) =>
        document.activeElement ===
        document.querySelector(
          `.editor-page[data-side="${side}"] .source-pane .cm-content`,
        ),
      side,
    )
  }
  await page.getByRole('button', { name: 'Close split' }).click()
  await page.waitForFunction(
    () => !document.querySelector('.editor-page[data-side]'),
  )
  await splitTab(app, page, bId)
  await rightSource.waitFor()
  await leftSource.click()
  await waitForAsync(
    page,
    async (id) => (await window.hibi.getDocument()).tabId === id,
    aId,
  )
  await page.waitForFunction(
    () => document.querySelector('.app')?.getAttribute('aria-busy') === 'false',
  )
  await app.evaluate(
    ({ ipcMain }, ids) => {
      const focus = ipcMain._invokeHandlers.get('document:focus-tab')
      if (!focus) throw new Error('Document focus handler is unavailable.')
      let phase = 0
      ipcMain.removeHandler('document:focus-tab')
      ipcMain.handle('document:focus-tab', async (...args) => {
        const id = args[1]
        if (phase === 0 && id === ids.right) {
          phase = 1
          const metadata = await focus(...args)
          return { ...metadata, contentVersion: metadata.contentVersion + 1 }
        }
        if (phase === 1 && id === ids.left) {
          phase = 2
          throw new Error('Simulated focus rollback failure.')
        }
        return focus(...args)
      })
    },
    { left: aId, right: bId },
  )
  await rightSource.click()
  await page.waitForFunction(
    () => document.querySelector('.app')?.getAttribute('aria-busy') === 'true',
  )
  assert.equal(await page.locator('.editor-page[data-side]').count(), 2)
  await page.getByRole('button', { name: 'Close split' }).click()
  await page.waitForFunction(
    () => !document.querySelector('.editor-page[data-side]'),
  )
  assert.match(
    (await page.evaluate(() => window.hibi.getDocument())).markdown,
    /line 99/,
  )
})

test('a tab dragged onto the right half of the editor opens beside the note shown, and the left half takes no drop', {
  timeout: 60000,
}, async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hibi-split-drag-'))
  const a = join(root, 'a.md')
  const b = join(root, 'b.md')
  await writeFile(a, 'original a')
  await writeFile(b, 'original b')
  const app = await electron.launch({
    args: [resolve('.'), `--user-data-dir=${join(root, 'profile')}`],
  })
  t.after(async () => {
    await app.close()
    await rm(root, { recursive: true, force: true })
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(7500)
  await waitForFormattedEditor(app, page)
  const open = async (file) => {
    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({
        canceled: false,
        filePaths: [path],
      })
    }, file)
    await clickMenu(app, 'Open…')
    await waitForAsync(
      page,
      async (name) => (await window.hibi.getDocument()).name === name,
      basename(file),
    )
  }
  await open(a)
  await open(b)
  await page.getByRole('tab', { name: /^a\.md/ }).click()
  await page.getByRole('tab', { name: /^a\.md/, selected: true }).waitFor()
  await waitForAsync(
    page,
    async () => (await window.hibi.getDocument()).name === 'a.md',
  )
  const surface = await page.locator('.editor-surface').boundingBox()
  // Holds tab b over the editor at a share of its width and height.
  const hold = async (across, down) => {
    const tab = await page.getByRole('tab', { name: /^b\.md/ }).boundingBox()
    await page.mouse.move(tab.x + tab.width / 2, tab.y + tab.height / 2)
    await page.mouse.down()
    await page.mouse.move(
      surface.x + surface.width * across,
      surface.y + surface.height * down,
      { steps: 8 },
    )
  }
  const zone = page.locator('.tab-split-drop')
  const lit = page.locator('.tab-split-drop[data-over="true"]')
  const editing = (name) =>
    page.getByRole('region', { name: `Editing ${name}`, exact: true })
  await hold(0.25, 0.5)
  await zone.waitFor()
  assert.equal(await lit.count(), 0)
  await page.mouse.up()
  assert.equal(await editing('b.md').count(), 0)
  const shown = await page.evaluate(() => window.hibi.getDocument())
  assert.deepEqual([shown.name, shown.markdown], ['a.md', 'original a'])
  // The zone stays lit as the drag crosses its label, in the middle.
  await hold(0.75, 0.25)
  await lit.waitFor()
  await page.mouse.move(
    surface.x + surface.width * 0.75,
    surface.y + surface.height * 0.5,
    { steps: 4 },
  )
  assert.equal(await lit.count(), 1)
  await page.mouse.up()
  await editing('b.md').waitFor()
  await editing('a.md').waitFor()
  const [left, right] = await Promise.all(
    ['a.md', 'b.md'].map((name) => editing(name).boundingBox()),
  )
  assert.ok(left.x < right.x)
  assert.equal(await zone.count(), 0)
  // A tab closed mid-drag has left the page; its end still takes the zone
  // away. In a narrow window the zone stays on the editor's right half.
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setContentSize(680, 600),
  )
  await page.waitForFunction(() => innerWidth <= 700)
  const narrow = await page.locator('.editor-surface').boundingBox()
  await page.evaluate(() => {
    const tab = document.createElement('div')
    document.body.append(tab)
    const data = new DataTransfer()
    data.setData('application/x-hibi-tab', 'closed')
    tab.dispatchEvent(
      new DragEvent('dragstart', { dataTransfer: data, bubbles: true }),
    )
    tab.remove()
    window.closedTab = tab
  })
  await zone.waitFor()
  const placed = await zone.boundingBox()
  assert.deepEqual(
    [placed.x, placed.y, placed.width, placed.height].map(Math.round),
    [
      narrow.x + narrow.width / 2,
      narrow.y,
      narrow.width / 2,
      narrow.height,
    ].map(Math.round),
  )
  await page.evaluate(() =>
    window.closedTab.dispatchEvent(new DragEvent('dragend')),
  )
  await zone.waitFor({ state: 'detached' })
  // macOS can refuse a drag with no dragend at all; the next pointer move,
  // or a click without one, ends the zone.
  const refusedDrag = () =>
    page.evaluate(() => {
      const data = new DataTransfer()
      data.setData('application/x-hibi-tab', 'refused')
      document.body.dispatchEvent(
        new DragEvent('dragstart', { dataTransfer: data, bubbles: true }),
      )
    })
  await refusedDrag()
  await zone.waitFor()
  await page.mouse.move(narrow.x + 20, narrow.y + 20)
  await zone.waitFor({ state: 'detached' })
  // A press without a move, over the zone, ends it before the release.
  await page.mouse.move(narrow.x + narrow.width * 0.75, narrow.y + 20)
  await refusedDrag()
  await zone.waitFor()
  await page.mouse.down()
  await zone.waitFor({ state: 'detached' })
  await page.mouse.up()
})
