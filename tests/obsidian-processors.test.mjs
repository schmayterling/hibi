import assert from 'node:assert/strict'
import test from 'node:test'
import { Component } from '../src/addons/obsidian/api/core/component.ts'
import { Processors } from '../src/addons/obsidian/api/editor/render.ts'

test('code processors are callable, mutable post processors removed on unload', async (t) => {
  const processors = new Processors({}, () => '')
  const plugin = new Component()
  t.after(() => {
    plugin.unload()
    processors.dispose()
  })
  const calls = []
  const processor = processors.registerCode(
    plugin,
    'query',
    (...args) => calls.push(args),
    3,
  )
  assert.equal(processor.sortOrder, 3)
  processor.sortOrder = -10
  assert.deepEqual([...processors.post], [processor])
  let replacement
  const code = {
    className: 'language-query',
    textContent: 'LIST\n',
    parentElement: {
      replaceWith: (block) => {
        replacement = block
      },
    },
  }
  const root = {
    ownerDocument: { createElement: () => ({}) },
    querySelectorAll: () => [code, { className: 'language-other' }],
  }
  const context = { sourcePath: 'Note.md' }
  await processor(root, context)
  assert.equal(replacement.className, 'block-language-query')
  assert.deepEqual(calls, [['LIST', replacement, context]])
  plugin.unload()
  assert.equal(processors.post.size, 0)
})
