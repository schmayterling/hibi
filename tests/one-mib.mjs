import assert from 'node:assert/strict'

const cpuMs = (start) => {
  const { user, system } = process.cpuUsage(start)
  return (user + system) / 1000
}

/**
 * Reads a one MiB note and fails when the work outgrows the note. An eighth of
 * it on the same machine is the yardstick, once warm: a slow machine is slow at
 * both, and eight times the source takes 8 times as long when the work is
 * linear and 64 when it is quadratic.
 */
export function readOneMiB(t, read, sourceFor) {
  const eighth = sourceFor(2 ** 17)
  read(eighth)
  // Windows counts processor time in ticks of about 16 ms, too coarse for one
  // quick read.
  const started = process.cpuUsage()
  let reads = 0
  let spent = 0
  while (spent < 250) {
    read(eighth)
    reads++
    spent = cpuMs(started)
  }
  const yardstick = spent / reads
  const source = sourceFor(2 ** 20)
  const start = process.cpuUsage()
  const result = read(source)
  const elapsed = cpuMs(start)
  const times = `one MiB ${elapsed.toFixed(0)} ms, an eighth ${yardstick.toFixed(1)} ms`
  t.diagnostic(times)
  assert.ok(elapsed < 32 * yardstick, times)
  return { source, result }
}
