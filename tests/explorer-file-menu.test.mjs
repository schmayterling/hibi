import assert from 'node:assert/strict'
import {
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { electron, waitForDocumentEditor } from './electron.mjs'
import { clickMenu, pressShortcut } from './keyboard.mjs'

test('the file menu opens a note to the right and shows a file in the file manager', {
  timeout: 90000,
}, async (t) => {
  const temp = await mkdtemp(join(tmpdir(), 'hibi-file-menu-'))
  const root = join(temp, 'workspace')
  await mkdir(root, { recursive: true })
  await writeFile(join(root, 'a.md'), 'note a')
  await writeFile(join(root, 'b.md'), 'note b')
  await writeFile(join(root, 'c.md'), 'note c')
  await writeFile(join(temp, 'outside.md'), 'outside')
  const app = await electron.launch({
    args: [resolve('.'), `--user-data-dir=${join(temp, 'profile')}`],
  })
  t.after(async () => {
    await app.evaluate(({ dialog }) => {
      dialog.showMessageBox = async () => ({ response: 1 })
    })
    await app.close()
    await rm(temp, { recursive: true, force: true })
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(8000)
  await waitForDocumentEditor(app, page)
  await app.evaluate(({ dialog, shell }, root) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] })
    globalThis.revealedItems = []
    globalThis.firstReveal = new Promise((resolve) => {
      // The system file manager would open a window outside the test's control.
      shell.showItemInFolder = (path) => {
        globalThis.revealedItems.push(path)
        resolve()
      }
    })
  }, root)
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
  await pressShortcut(app, `${mod}+Shift+o`)
  const tree = page.getByRole('tree', { name: /workspace files/i })
  await page.locator('.app[aria-busy="false"]').waitFor()
  const choose = async (file, name) => {
    await tree.locator(`[id="sidebar-${file}"]`).click({ button: 'right' })
    await page.getByRole('menu').getByRole('menuitem', { name }).click()
  }

  await t.test(
    'Open to the right from an empty new tab opens the file without a split',
    async () => {
      await clickMenu(app, 'New')
      await page.getByRole('tab', { name: 'untitled.md' }).waitFor()
      await choose('b.md', 'Open to the right')
      await page.getByRole('tab', { name: 'b.md' }).waitFor()
      await page
        .locator('.app[aria-busy="false"] .editor-page')
        .getByText('note b')
        .waitFor()
      assert.equal(
        await page.locator('.editor-page[data-side="right"]').count(),
        0,
      )
    },
  )

  await t.test(
    'Open to the right shows the file beside the note on screen',
    async () => {
      await tree.locator('[id="sidebar-a.md"]').click()
      await page.getByRole('tab', { name: 'a.md' }).waitFor()
      await choose('b.md', 'Open to the right')
      await page
        .locator('.editor-page[data-side="left"]')
        .getByText('note a')
        .waitFor()
      await page
        .locator('.editor-page[data-side="right"][data-active="true"]')
        .getByText('note b')
        .waitFor()
    },
  )

  const left = page.locator('.editor-page[data-side="left"]')
  const right = page.locator('.editor-page[data-side="right"]')

  await t.test(
    'a file opened to the right of a split leaves the left pane in its view',
    async () => {
      await page
        .getByRole('button', { name: 'Source view', exact: true })
        .click()
      await right.locator('.source-pane .cm-content').waitFor()
      await choose('c.md', 'Open to the right')
      await right
        .and(page.locator('[data-active="true"]'))
        .locator('.source-pane .cm-content')
        .getByText('note c')
        .waitFor()
      await left.locator('.rich-pane').getByText('note a').waitFor()
      assert.equal(
        await left.locator('.source-pane .cm-content').isVisible(),
        false,
      )
    },
  )

  await t.test(
    'the reveal item hands the file manager the file inside the workspace',
    async () => {
      await choose('b.md', /^Show in (Finder|File Explorer|folder)$/)
      const expected = join(await realpath(root), 'b.md')
      await app.evaluate(() => globalThis.firstReveal)
      assert.deepEqual(await app.evaluate(() => globalThis.revealedItems), [
        expected,
      ])
    },
  )

  const reveal = (path, sessionsAgo = 0) =>
    page.evaluate(
      async ([path, sessionsAgo]) => {
        const { id, workspaceGeneration } = await window.hibi.getWorkspace()
        return window.hibi.revealWorkspaceEntry(path, {
          workspaceId: id,
          workspaceGeneration: workspaceGeneration - sessionsAgo,
        })
      },
      [path, sessionsAgo],
    )

  await t.test('a path outside the workspace is refused', async () => {
    await assert.rejects(reveal('../outside.md'), /without slashes or reserved/)
    await assert.rejects(
      reveal(join(temp, 'outside.md')),
      /inside this workspace/,
    )
    assert.equal((await app.evaluate(() => globalThis.revealedItems)).length, 1)
  })

  await t.test(
    'a link inside the workspace to a file outside it is refused',
    async (t) => {
      try {
        await symlink(join(temp, 'outside.md'), join(root, 'linked.md'))
      } catch (error) {
        if (process.platform === 'win32' && error.code === 'EPERM')
          return t.skip('Windows symbolic links require privileges')
        throw error
      }
      await assert.rejects(reveal('linked.md'), /symbolic link/)
      assert.equal(
        (await app.evaluate(() => globalThis.revealedItems)).length,
        1,
      )
    },
  )

  await t.test(
    'a request from a workspace session that was replaced is refused',
    async () => {
      await assert.rejects(reveal('b.md', 1), /workspace changed/)
      assert.equal(
        (await app.evaluate(() => globalThis.revealedItems)).length,
        1,
      )
    },
  )
})
