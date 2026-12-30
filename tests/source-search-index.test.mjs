import assert from 'node:assert/strict'
import test from 'node:test'
import { SourceStore } from '../src/shared/source-buffer.ts'
import { SourceSearchIndex } from '../src/shared/source-search-index.ts'

const finish = (work) => {
  let yields = 0
  for (;;) {
    const result = work.next()
    if (result.done) return { result: result.value, yields }
    yields++
  }
}
test('sparse find checkpoints bound retained matches and seek near the selected occurrence', () => {
  const store = new SourceStore('x '.repeat(100000), {
    tabId: 'find',
    revision: 0,
  })
  const index = new SourceSearchIndex(store.snapshot(), 'x')
  assert.throws(() => index.locate(0, 1).next(), /incomplete/)
  finish(index.build())
  assert.equal(index.state().checkpoints, 97)
  assert.equal(index.state().total, 100000)
  for (const rank of [1, 1024, 1025, 50001, 100000]) {
    const from = (rank - 1) * 2
    const found = finish(index.locate(from, from + 1))
    assert.equal(found.result.current, rank)
    assert.equal(found.result.previous.rank, rank === 1 ? 100000 : rank - 1)
    assert.equal(found.result.next.rank, rank === 100000 ? 1 : rank + 1)
    assert.ok(found.yields <= 9)
  }
  const caret = finish(index.locate(8191, 8191)).result
  assert.equal(caret.current, 0)
  assert.equal(caret.previous.rank, 4096)
  assert.equal(caret.next.rank, 4097)
  assert.equal(store.counters().materializations, 0)
})

for (const [label, query, from, to] of [
  ['when nothing matches', 'missing', 0, 12],
  ['before the first hit', 'tag', 0, 4],
  ['after the last hit', 'tag', 11, 12],
]) {
  test(`completed find answers navigation and highlights ${label} without rereading source`, () => {
    const store = new SourceStore('one tag tag!', {
      tabId: 'find',
      revision: 0,
    })
    const index = new SourceSearchIndex(store.snapshot(), query)
    const { first, last, total } = finish(index.build()).result
    store.counters(true)
    assert.deepEqual(finish(index.locate(from, to)).result, {
      current: 0,
      total,
      previous: last,
      next: first,
    })
    assert.deepEqual(finish(index.highlights({ from, to })).result, {
      matches: [],
      next: null,
    })
    assert.equal(store.counters().sourceUnitsRead, 0)
  })
}

test('checkpoint resume preserves expanded characters and normalized line endings', () => {
  const store = new SourceStore('é\r\n'.repeat(3000), {
    tabId: 'find',
    revision: 0,
  })
  const index = new SourceSearchIndex(store.snapshot(), 'e')
  finish(index.build())
  for (const rank of [1024, 1025, 2048, 3000]) {
    const found = finish(
      index.locate((rank - 1) * 2, (rank - 1) * 2 + 1),
    ).result
    assert.equal(found.current, rank)
    assert.equal(found.next.rank, rank === 3000 ? 1 : rank + 1)
    assert.equal(found.next.match.precise, false)
  }
})

test('canceled scans never publish complete coverage and empty queries have no locations', () => {
  const store = new SourceStore('x '.repeat(100000), {
    tabId: 'find',
    revision: 0,
  })
  const index = new SourceSearchIndex(store.snapshot(), 'x')
  const work = index.build()
  work.next()
  work.return()
  assert.equal(index.state().complete, false)
  assert.throws(() => index.locate(0, 0).next(), /incomplete/)
  finish(index.build())
  assert.equal(index.state().total, 100000)
  const empty = new SourceSearchIndex(store.snapshot(), '')
  finish(empty.build())
  assert.deepEqual(finish(empty.locate(0, 0)).result, {
    current: 0,
    total: 0,
    next: null,
    previous: null,
  })
})

test('trusted storage swaps preserve completed and in-progress search coverage', () => {
  for (const complete of [false, true]) {
    const store = new SourceStore('x '.repeat(10000), {
      tabId: 'find-storage',
      revision: 0,
    })
    const index = new SourceSearchIndex(store.snapshot(), 'x')
    const build = index.build()
    if (complete) finish(build)
    else build.next()
    const change = finish(store.prepareCompaction()).result
    assert.throws(() => index.adoptStorage(change), /untrusted/)
    store.commitCompaction(change)
    assert.throws(() => index.adoptStorage({ ...change }), /untrusted/)
    index.adoptStorage(change)
    if (!complete) finish(build)
    assert.equal(index.state().total, 10000)
    assert.equal(finish(index.locate(12000, 12001)).result.current, 6001)
    assert.throws(() => index.adoptStorage(change), /stale/)
  }
})
