import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { constants, type Stats } from 'node:fs'
import {
  copyFile,
  type FileHandle,
  link,
  open,
  readdir,
  rename,
  stat,
  unlink,
} from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import type { SourceSnapshot } from '../shared/source-buffer'
import { fileHeldOpen, retryRename } from './atomic-rename.ts'

const execute = promisify(execFile)
const fileAccess = new Map<string, Promise<void>>()

async function lockFileAccess(path: string) {
  const key = resolve(path)
  const previous = fileAccess.get(key)
  let release!: () => void
  const pending = new Promise<void>((resolve) => {
    release = resolve
  })
  fileAccess.set(key, pending)
  await previous
  return () => {
    if (fileAccess.get(key) === pending) fileAccess.delete(key)
    release()
  }
}

export const markedReadOnly = (path: string) =>
  Object.assign(
    new Error(
      `Could not save ${basename(path)} because it is marked read-only. Your text is still here and the file is unchanged. Turn off Read-only in the file's properties, or use Save as.`,
    ),
    { code: 'EREADONLY' },
  )

/** Keeps the error's code: callers tell held notes and conflicts apart by it. */
function refusedNoteWrite(path: string, error: unknown): unknown {
  const code = (error as NodeJS.ErrnoException)?.code ?? ''
  const denied = ['EACCES', 'EPERM', 'EROFS'].includes(code)
  const full = ['ENOSPC', 'EDQUOT'].includes(code)
  // Windows reports a note another program holds with these codes, and its callers say so.
  if (fileHeldOpen(error) || (!denied && !full)) return error
  const name = basename(path)
  return Object.assign(
    new Error(
      denied
        ? `Could not save ${name} because Hibi does not have permission to change files in its folder, or the folder is read-only. Your text is still here and nothing was saved. Save it in a folder Hibi can write to.`
        : `Could not save ${name} because its disk is full. Your text is still here and nothing was saved. Free up space and save again.`,
      { cause: error },
    ),
    { code },
  )
}

export function validateMarkdown(value: unknown): asserts value is string {
  if (typeof value !== 'string')
    throw new Error('Choose a UTF-8 text document.')
}

function sameFileState(before: Stats | null, after: Stats | null) {
  if (!before || !after) return before === after
  return (
    before.dev === after.dev &&
    before.ino === after.ino &&
    before.size === after.size &&
    before.mtimeMs === after.mtimeMs &&
    before.ctimeMs === after.ctimeMs
  )
}

export async function* readMarkdownChunks(
  path: string,
  maximumBytes = Infinity,
): AsyncGenerator<string> {
  const release = await lockFileAccess(path)
  const file = await open(
    path,
    constants.O_RDONLY | (constants.O_NONBLOCK ?? 0),
  ).catch((error) => {
    release()
    throw error
  })
  try {
    const info = await file.stat()
    if (!info.isFile())
      throw new Error('Choose a text file, not a folder or device.')
    if (info.size > maximumBytes)
      throw new Error('This text is too large to read in one request.')
    const bytes = Buffer.allocUnsafe(65536),
      decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
    let offset = 0
    while (offset < info.size) {
      const chunk = await file.read(
        bytes,
        0,
        Math.min(bytes.length, info.size - offset),
        offset,
      )
      if (!chunk.bytesRead)
        throw new Error('The file changed while opening. Try again.')
      offset += chunk.bytesRead
      const text = decoder.decode(bytes.subarray(0, chunk.bytesRead), {
        stream: true,
      })
      for (let from = 0; from < text.length; from += 65536)
        yield text.slice(from, from + 65536)
    }
    const extra = await file.read(bytes, 0, 1, offset),
      after = await file.stat()
    if (extra.bytesRead || !sameFileState(info, after))
      throw new Error('The file changed while opening. Try again.')
    const tail = decoder.decode()
    if (tail) yield tail
  } finally {
    try {
      await file.close()
    } finally {
      release()
    }
  }
}

/** Compare an owned source directly with a stable UTF-8 read, without rebuilding a store. */
export async function matchesMarkdown(
  path: string,
  source: SourceSnapshot,
): Promise<boolean> {
  const reader = readMarkdownChunks(path)[Symbol.asyncIterator]()
  let text = '',
    offset = 0
  try {
    for (const expected of source.chunks()) {
      for (let from = 0; from < expected.length; ) {
        if (offset === text.length) {
          const next = await reader.next()
          if (next.done) return false
          text = next.value
          offset = 0
        }
        const size = Math.min(expected.length - from, text.length - offset)
        if (!text.startsWith(expected.slice(from, from + size), offset))
          return false
        from += size
        offset += size
      }
    }
    return offset === text.length && (await reader.next()).done === true
  } finally {
    await reader.return(undefined)
  }
}

export async function readMarkdown(
  path: string,
  maximumBytes: number,
): Promise<string> {
  const chunks: string[] = []
  for await (const chunk of readMarkdownChunks(path, maximumBytes))
    chunks.push(chunk)
  return chunks.join('')
}

export async function writeMarkdown(
  path: string,
  markdown: string | SourceSnapshot,
  exclusive = false,
  canCommit?: () => boolean,
  renameDelays?: readonly number[],
  onRefused?: () => void,
  expected?: Stats | null,
): Promise<void> {
  if (typeof markdown === 'string') validateMarkdown(markdown)
  await writeText(
    path,
    typeof markdown === 'string' ? markdown : markdown.encodedChunks(),
    exclusive,
    canCommit,
    renameDelays,
    onRefused,
    expected,
    true,
  ).catch((error: unknown) => {
    throw refusedNoteWrite(path, error)
  })
  // A recovery copy goes after a save: the rename has to last a power cut first.
  await syncFolder(dirname(path))
}

/** Makes new names in a folder last a power cut. Windows has no such call. */
export async function syncFolder(path: string) {
  if (process.platform === 'win32') return
  const folder = await open(path, 'r').catch(() => null)
  try {
    await folder?.sync()
  } catch {
    // A file system that can't sync a folder still holds the note.
  } finally {
    await folder?.close().catch(() => {})
  }
}

export async function* writeChunks(
  source: Iterable<Uint8Array> | AsyncIterable<Uint8Array>,
) {
  let buffer = Buffer.allocUnsafe(1024 * 1024),
    used = 0
  for await (const part of source) {
    for (let from = 0; from < part.byteLength; ) {
      const size = Math.min(part.byteLength - from, buffer.length - used)
      buffer.set(part.subarray(from, from + size), used)
      used += size
      from += size
      if (used === buffer.length) {
        yield buffer
        buffer = Buffer.allocUnsafe(1024 * 1024)
        used = 0
      }
    }
  }
  if (used) yield buffer.subarray(0, used)
}

function saveCopyPrefix(path: string): string {
  const name = basename(path)
  const prefix = `.${name}.`
  const suffixBytes = 36 + '.tmp'.length
  if (Buffer.byteLength(prefix) + suffixBytes <= 255) return prefix
  const hash = createHash('sha256').update(name).digest('hex')
  return `.hibi-${hash}-`
}

/**
 * Removes the copies that writes of this file filled and never renamed, as
 * when Hibi stopped mid-save. A running write's copy has the same form of name,
 * so call it only where no write of the file can start, as under the
 * file-operation lock.
 */
export async function removeUnfinishedCopies(path: string): Promise<void> {
  const folder = dirname(path)
  const prefix = saveCopyPrefix(path)
  const copies = (await readdir(folder)).filter(
    (name) =>
      name.startsWith(prefix) &&
      /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.tmp$/.test(
        name.slice(prefix.length),
      ),
  )
  await Promise.all(copies.map((name) => unlink(join(folder, name))))
}

/** Node can't read or set extended attributes, so the system's own tool does. */
async function copyAttributes(from: string, to: string) {
  const xattr = async (...args: string[]) =>
    (await execute('/usr/bin/xattr', args, { timeout: 2000 })).stdout
  const names = (await xattr(from)).split('\n')
  await Promise.all(
    names.map(async (name) => {
      // macOS sets the provenance of every new file itself.
      if (!name || name === 'com.apple.provenance') return
      try {
        await xattr('-wx', name, await xattr('-px', name, from), to)
      } catch (error) {
        // The error's message holds the attribute's whole value.
        console.error(
          `saved note lost its ${name} attribute:`,
          (error as NodeJS.ErrnoException).code,
        )
      }
    }),
  )
}

/**
 * On macOS the file a rename replaces takes a note's Finder tags, other
 * attributes and creation date with it. Gives them to the copy first. A save
 * goes on without what can't be kept.
 */
async function keepMetadata(
  path: string,
  existing: Stats,
  temp: string,
  file: FileHandle,
) {
  const readOnly = !(existing.mode & 0o200)
  try {
    if (existing.birthtimeMs > 0) {
      // A modified time before the creation date moves that date back to it.
      const now = new Date()
      await file.utimes(existing.birthtime, existing.birthtime)
      await file.utimes(now, now)
    }
    // Attributes can't be set on a read-only file, even one open for writing.
    if (readOnly) await file.chmod(0o600)
    await copyAttributes(path, temp)
  } catch (error) {
    console.error('saved note lost its metadata:', error)
  }
  if (readOnly)
    await file.chmod(existing.mode & 0o7777).catch((error: unknown) => {
      console.error('saved note lost its read-only mode:', error)
    })
}

export async function writeText(
  path: string,
  text: string | Uint8Array | Iterable<Uint8Array> | AsyncIterable<Uint8Array>,
  exclusive = false,
  canCommit?: () => boolean,
  renameDelays?: readonly number[],
  onRefused?: () => void,
  expected?: Stats | null,
  keepsMetadata = false,
): Promise<void> {
  const temp = join(dirname(path), `${saveCopyPrefix(path)}${randomUUID()}.tmp`)
  const existing =
    expected === undefined
      ? await stat(path).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== 'ENOENT') throw error
          return null
        })
      : expected
  let release: (() => void) | undefined
  try {
    const file = await open(temp, 'wx', existing?.mode ?? 0o600)
    try {
      await file.writeFile(
        typeof text === 'string' || text instanceof Uint8Array
          ? text
          : writeChunks(text),
        'utf8',
      )
      // Only the text has to last a power cut, so the rest is copied as it syncs.
      const keeping =
        keepsMetadata && existing && process.platform === 'darwin'
          ? keepMetadata(path, existing, temp, file)
          : null
      try {
        await file.sync()
      } finally {
        await keeping
      }
    } finally {
      await file.close()
    }
    // Fill the temporary file first; commit only after owned readers close.
    release = await lockFileAccess(path)
    const checkCommit = () => {
      if (canCommit && !canCommit())
        throw new Error('The save request is no longer current.')
    }
    if (exclusive) {
      checkCommit()
      try {
        await link(temp, path)
      } catch (error) {
        if (
          !['ENOTSUP', 'EOPNOTSUPP', 'EPERM'].includes(
            (error as NodeJS.ErrnoException).code ?? '',
          )
        )
          throw error
        await copyFile(temp, path, constants.COPYFILE_EXCL)
      }
    } else {
      // Filling the copy can outlast the program writing or removing the file,
      // and so can a wait for the rename.
      const unchangedOutside = async () => {
        const now = await stat(path).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== 'ENOENT') throw error
          return null
        })
        if (!sameFileState(existing, now))
          throw Object.assign(
            new Error(
              'Could not save because this file changed outside Hibi while Hibi was waiting to save it. Your text is still here. Save again to review the change.',
            ),
            { code: 'ECHANGED' },
          )
      }
      if (renameDelays || expected !== undefined) await unchangedOutside()
      await retryRename(
        () => {
          checkCommit()
          return rename(temp, path).catch((error) => {
            // Node reports the read-only attribute as a mode with no write bits.
            if (fileHeldOpen(error) && existing && !(existing.mode & 0o200))
              throw markedReadOnly(path)
            throw error
          })
        },
        renameDelays || expected !== undefined
          ? async () => {
              onRefused?.()
              await unchangedOutside()
            }
          : undefined,
        undefined,
        renameDelays,
      )
    }
  } finally {
    try {
      await unlink(temp).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error
      })
    } finally {
      release?.()
    }
  }
}
