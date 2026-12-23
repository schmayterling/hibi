import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'
import { readAutosavePreferences } from '../src/shared/autosave-preferences.ts'

const require = createRequire(import.meta.url)
const { outputFiles } = await build({
  stdin: {
    contents: `
      export { editorPreferences } from './editor-preferences'
      export { tabIndent } from './indentation'
      export { autosave } from './autosave'
    `,
    resolveDir: resolve('src/renderer/src'),
  },
  bundle: true,
  format: 'cjs',
  packages: 'external',
  external: ['./EditorCursor', './document-runtime'],
  write: false,
})

function stores(storage, persist = () => {}) {
  const module = { exports: {} }
  const listeners = []
  runInNewContext(outputFiles[0].text, {
    module,
    localStorage: storage,
    window: {
      hibi: {
        getAutosavePreferences: readAutosavePreferences,
        setAutosavePreferences: persist,
      },
    },
    addEventListener(type, listener) {
      assert.equal(type, 'storage')
      listeners.push(listener)
    },
    require(id) {
      if (id === './EditorCursor') return { loadCursor: () => ({}) }
      if (id === './document-runtime') return {}
      return require(id)
    },
  })
  return {
    ...module.exports,
    storageEvent: (key) => {
      for (const listener of listeners) listener({ key })
    },
  }
}

test('autosave is on unless turned off, and a damaged value stays off', () => {
  const read = (stored) => {
    const values = new Map(stored === null ? [] : [['hibi:autosave', stored]])
    const preferences = stores({
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => values.set(key, value),
    })
    return { ...preferences.autosave.snapshot() }
  }
  assert.deepEqual(read(null), { enabled: true, delay: 2000 })
  assert.deepEqual(read('{}'), { enabled: true, delay: 2000 })
  assert.deepEqual(read('{"delay":5000}'), { enabled: true, delay: 5000 })
  assert.deepEqual(read('{"enabled":true,"delay":1000}'), {
    enabled: true,
    delay: 1000,
  })
  assert.deepEqual(read('{"enabled":false,"delay":5000}'), {
    enabled: false,
    delay: 5000,
  })
  for (const damaged of [
    'not json',
    'null',
    '3',
    '[]',
    '{"enabled":"yes"}',
    '{"enabled":1}',
  ])
    assert.equal(read(damaged).enabled, false, damaged)
})

test('spacing keeps saved slider values and falls back from damaged ones', () => {
  const read = (key, saved) =>
    stores({ getItem: (name) => (name === key ? saved : null), setItem() {} })
      .editorPreferences
  for (const [saved, expected] of [
    ['1.25', 1.25],
    ['2.25', 2.25],
    ['1.125', 1.75],
    ['2.375', 1.75],
    ['1.3', 1.75],
    ['', 1.75],
    ['tall', 1.75],
    [null, 1.75],
  ])
    assert.equal(read('line-height', saved).lineHeight.get(), expected, saved)
  for (const [saved, expected] of [
    ['0', 0],
    ['32', 32],
    ['-4', 8],
    ['36', 8],
    ['6', 8],
    ['', 8],
    ['wide', 8],
    [null, 8],
  ])
    assert.equal(
      read('paragraph-spacing', saved).paragraphSpacing.get(),
      expected,
      saved,
    )
})

for (const [name, key, changed, defaults, damaged = defaults] of [
  [
    'tabIndent',
    'hibi:tab-indent',
    { enabled: false, unit: '  ' },
    { enabled: true, unit: '\t' },
  ],
  [
    'autosave',
    'hibi:autosave',
    { enabled: false, delay: 5000 },
    { enabled: true, delay: 2000 },
    { enabled: false, delay: 2000 },
  ],
]) {
  test(`${name} refreshes another window on storage changes and clear`, () => {
    const values = new Map()
    const storage = {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => values.set(key, value),
    }
    const first = stores(storage)
    const second = stores(storage)
    const notifications = []
    const unsubscribe = second[name].subscribe(() =>
      notifications.push({ ...second[name].snapshot() }),
    )
    first[name].set(changed)
    assert.deepEqual({ ...first[name].snapshot() }, changed)
    assert.deepEqual({ ...second[name].snapshot() }, defaults)
    second.storageEvent('unrelated')
    assert.equal(notifications.length, 0)
    second.storageEvent(key)
    assert.deepEqual({ ...second[name].snapshot() }, changed)
    assert.deepEqual(notifications, [changed])
    second[name].set({ enabled: defaults.enabled })
    assert.deepEqual(
      { ...second[name].snapshot() },
      {
        ...changed,
        enabled: defaults.enabled,
      },
    )
    values.set(key, 'invalid json')
    second.storageEvent(key)
    assert.deepEqual({ ...second[name].snapshot() }, damaged)
    first[name].set(changed)
    first.editorPreferences.lineNumbers.set(true)
    second.storageEvent(key)
    second.storageEvent('line-numbers')
    assert.equal(second.editorPreferences.lineNumbers.get(), true)
    values.clear()
    second.storageEvent(null)
    assert.deepEqual({ ...second[name].snapshot() }, defaults)
    assert.equal(second.editorPreferences.lineNumbers.get(), false)
    assert.deepEqual(notifications.at(-1), defaults)
    unsubscribe()
    const count = notifications.length
    second.storageEvent(null)
    assert.equal(notifications.length, count)
  })
}

test('durable autosave off publishes even when the DOMStorage mirror is full', () => {
  const first = stores({
    getItem: () => null,
    setItem: () => {
      throw new Error('quota full')
    },
  })
  let changes = 0
  first.autosave.subscribe(() => {
    changes++
  })
  first.autosave.set({ enabled: false })
  assert.equal(first.autosave.snapshot().enabled, false)
  assert.equal(changes, 1)
  assert.throws(() => first.tabIndent.set({ enabled: false }), /quota full/)
})

test('stored memory changes only after the durable write succeeds', () => {
  let first
  first = stores({ getItem: () => null, setItem() {} }, () => {
    assert.equal(first.autosave.snapshot().enabled, true)
    throw new Error('disk refused')
  })
  assert.throws(() => first.autosave.set({ enabled: false }), /disk refused/)
  assert.equal(first.autosave.snapshot().enabled, true)
})
