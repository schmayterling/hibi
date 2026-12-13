import assert from 'node:assert/strict'
import test from 'node:test'
import {
  runEach,
  selectedRoots,
  workspaceGroupMenuItems,
  workspaceMenuItems,
} from '../src/renderer/src/workspace-menu.ts'

test('group actions skip selected descendants and stop at cancellation or errors', async () => {
  assert.deepEqual(
    selectedRoots(['docs', 'docs/a.md', 'docs-old/b.md', 'docs/sub/c.md']),
    ['docs', 'docs-old/b.md'],
  )
  const calls = []
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      hibi: {
        copyWorkspacePaths: async (paths, options) =>
          calls.push([paths, options]),
      },
    },
  })
  const target = { workspaceId: 'workspace', workspaceGeneration: 1 }
  const items = workspaceGroupMenuItems(
    target,
    [
      { path: 'docs', name: 'docs', kind: 'folder' },
      { path: 'docs/a.md', name: 'a.md', kind: 'file' },
    ],
    { dialogs: {}, onAction: async () => null },
  )
  await items.find((item) => item.id === 'copy-path').onSelect()
  assert.deepEqual(calls, [
    [['docs', 'docs/a.md'], { absolute: false, target }],
  ])
  calls.length = 0
  await items.find((item) => item.id === 'copy-absolute-path').onSelect()
  assert.deepEqual(calls, [[['docs', 'docs/a.md'], { absolute: true, target }]])

  const single = workspaceMenuItems(
    { path: 'a.md', name: 'a.md', kind: 'file' },
    {
      dialogs: {},
      onAction: async () => null,
      create: async () => {},
      rename: () => {},
    },
  )
  const copyIndex = single.findIndex((item) => item.id === 'copy-path')
  const absoluteIndex = single.findIndex(
    (item) => item.id === 'copy-absolute-path',
  )
  assert.equal(absoluteIndex, copyIndex + 1)

  const ran = []
  await runEach(['a', 'b', 'c'], 'moved', async (path) => {
    ran.push(path)
    return path !== 'b'
  })
  assert.deepEqual(ran, ['a', 'b'])

  const failure = new Error('A file or folder exists at that location.')
  await assert.rejects(
    runEach(['a'], 'moved', async () => {
      throw failure
    }),
    (error) => error === failure,
  )
  await assert.rejects(
    runEach(['a', 'b', 'c'], 'moved', async (path) => {
      if (path === 'b') throw failure
      return true
    }),
    {
      message:
        'Hibi moved 1 of 3 items, then stopped. A file or folder exists at that location.',
    },
  )
})

const menuOptions = {
  dialogs: {},
  onAction: async () => null,
  create: async () => {},
  rename: () => {},
}
const menuTarget = { workspaceId: 'workspace', workspaceGeneration: 3 }

test('a file offers to open to the right only while a note can sit beside it', async () => {
  const opened = []
  const openToRight = async (path) => opened.push(path)
  const file = { path: 'docs/a.md', name: 'a.md', kind: 'file' }
  const items = workspaceMenuItems(file, { ...menuOptions, openToRight })
  assert.equal(items[0].label, 'Open to the right')
  await items[0].onSelect()
  assert.deepEqual(opened, ['docs/a.md'])

  const ids = (entry, options) =>
    workspaceMenuItems(entry, options).map((item) => item.id)
  assert.equal(ids(file, menuOptions).includes('open-to-right'), false)
  assert.equal(
    ids(
      { path: 'docs', name: 'docs', kind: 'folder' },
      { ...menuOptions, openToRight },
    ).includes('open-to-right'),
    false,
  )
})

for (const [platform, label] of [
  ['darwin', 'Show in Finder'],
  ['win32', 'Show in File Explorer'],
  ['linux', 'Show in folder'],
])
  test(`${label} asks the main process for the entry on ${platform}`, async () => {
    const calls = []
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        hibi: {
          revealWorkspaceEntry: async (path, target) =>
            calls.push([path, target]),
        },
      },
    })
    const items = workspaceMenuItems(
      { path: 'docs/a.md', name: 'a.md', kind: 'file' },
      { ...menuOptions, reveal: { target: menuTarget, platform } },
    )
    const reveal = items.find((item) => item.id === 'reveal')
    assert.equal(reveal.label, label)
    await reveal.onSelect()
    assert.deepEqual(calls, [['docs/a.md', menuTarget]])
  })

test('a folder offers the reveal, and a file that is not saved yet does not', async () => {
  const calls = []
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      hibi: {
        revealWorkspaceEntry: async (path, target) =>
          calls.push([path, target]),
      },
    },
  })
  const options = {
    ...menuOptions,
    reveal: { target: menuTarget, platform: 'darwin' },
  }
  const folder = workspaceMenuItems(
    { path: 'docs/drafts', name: 'drafts', kind: 'folder' },
    options,
  )
  await folder.find((item) => item.id === 'reveal').onSelect()
  assert.deepEqual(calls, [['docs/drafts', menuTarget]])

  const unsaved = workspaceMenuItems(
    { path: 'docs/new.md', name: 'new.md', kind: 'file', pending: true },
    options,
  ).map((item) => item.id)
  assert.equal(unsaved.includes('reveal'), false)
  assert.equal(unsaved.includes('copy-absolute-path'), true)
})
