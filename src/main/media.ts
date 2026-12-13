import { lstat, mkdir, open, realpath, unlink } from 'node:fs/promises'
import {
  basename,
  dirname,
  extname,
  isAbsolute,
  join,
  relative,
  sep,
} from 'node:path'
import { pipeline } from 'node:stream/promises'
import { type BrowserWindow, dialog } from 'electron'
import type { AttachmentResult, DocumentMedia } from '../shared/media'
import {
  getDocument,
  getDocumentPath,
  loadDocument,
  saveDocument,
} from './document'
import { DocumentMediaServer, openMedia } from './document-media'
import { isDocumentName } from './document-types'
import { runFileDialog } from './file-operation-dialog'
import { imageMime, isLocalMediaPath, resolveDocumentMediaPath } from './images'
import { loadWorkspace, workspaceRoot } from './workspace'
import { obsidianAttachmentDirectory } from './workspace-obsidian'

const extensions = [
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'avif',
  'svg',
  'mp4',
  'm4v',
  'mov',
  'webm',
  'ogv',
]
export const documentMedia = new DocumentMediaServer(() => ({
  note: getDocumentPath(),
  revision: getDocument().revision,
  workspace: workspaceRoot(),
}))

function filePath(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !isAbsolute(value) ||
    value.length > 8192 ||
    /[\0\r\n]/.test(value) ||
    !isLocalMediaPath(value)
  )
    throw new Error('Drag a file here from your file manager.')
  return value
}

// Images stream without a byte cap; video copies retain their existing limit.
async function openAttachmentMedia(path: string) {
  const media = await openMedia(path)
  try {
    if (media.mime.startsWith('video/') && media.stat.size > 512 * 1024 * 1024)
      throw new Error('Choose a video file no larger than 512 MiB.')
    return media
  } catch (error) {
    await media.file.close()
    throw error
  }
}

/** A pasted image has no file behind it, so its bytes come over IPC whole. */
const PASTED_IMAGE_LIMIT = 64 * 1024 * 1024

/** An image pasted without a file on disk, as a screenshot, with its type read from its bytes. */
function pastedImage(value: unknown) {
  if (!value || typeof value !== 'object' || !('bytes' in value))
    throw new Error('Drag a file here from your file manager.')
  const { bytes } = value
  if (!(bytes instanceof Uint8Array) || !bytes.length)
    throw new Error('Paste a PNG, JPEG, GIF, WebP, AVIF, or SVG image.')
  if (bytes.length > PASTED_IMAGE_LIMIT)
    throw new Error('Paste an image no larger than 64 MiB.')
  let stem = 'pasted-image'
  if ('name' in value) {
    const { name } = value
    if (
      typeof name !== 'string' ||
      !name ||
      name.length > 255 ||
      /[\\/\0\r\n]/.test(name) ||
      name === '.' ||
      name === '..' ||
      bytes.length > 16 * 1024 * 1024
    )
      throw new Error('Paste an image smaller than 16 MiB.')
    stem = assetStem(name)
  }
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length)
  const mime = imageMime(data.subarray(0, 4096))
  if (!mime)
    throw new Error('Paste a PNG, JPEG, GIF, WebP, AVIF, or SVG image.')
  return { data, mime, stem }
}

const attachmentSource = (value: unknown) =>
  typeof value === 'string' ? filePath(value) : pastedImage(value)

function assetStem(path: string) {
  return (
    basename(path, extname(path))
      .replace(/[<>:"/\\|?*\p{Cc}]/gu, '-')
      .slice(0, 80) || 'attachment'
  )
}

function assetSuffix(mime: string) {
  if (mime === 'image/svg+xml') return '.svg'
  if (mime === 'video/ogg') return '.ogv'
  return `.${mime.split('/')[1]}`
}

/** Creates a new file in `directory`, numbering the name past any taken one. */
async function createAsset(directory: string, stem: string, suffix: string) {
  let name = stem + suffix
  for (let index = 2; ; index++) {
    try {
      return { name, target: await open(join(directory, name), 'wx') }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      name = `${stem}-${index}${suffix}`
    }
  }
}

export async function openDroppedFile(
  window: BrowserWindow,
  value: unknown,
  includeEntries = false,
) {
  const path = await realpath(filePath(value))
  if ((await lstat(path)).isDirectory())
    return {
      workspace: await loadWorkspace(path, false, includeEntries),
      document: getDocument(),
    }
  if (!isDocumentName(path))
    throw new Error(
      'Drop a supported document or folder to open it. Drop an image or video onto the editor to attach it.',
    )
  // Dropping the open note reopens it too, which checks for outside changes.
  return { document: await loadDocument(window, path) }
}

export async function attachMedia(
  window: BrowserWindow,
  values: unknown,
  revision: unknown,
): Promise<AttachmentResult | null> {
  if (revision !== getDocument().revision)
    throw new Error('The document changed. Try attaching the file again.')
  if (values === null) {
    const result = await runFileDialog(() =>
      dialog.showOpenDialog(window, {
        title: 'Attach image or video',
        properties: ['openFile', 'multiSelections'],
        filters: [{ name: 'Images and videos', extensions }],
      }),
    )
    if (result.canceled) return null
    values = result.filePaths
  }
  if (!Array.isArray(values) || !values.length || values.length > 32)
    throw new Error('Choose up to 32 images or videos at a time.')
  const sources = values.map(attachmentSource)
  // Validate the whole selection before prompting to save or creating attachments.
  for (const source of sources)
    if (typeof source === 'string')
      await (await openAttachmentMedia(source)).file.close()
  if (!getDocumentPath() || getDocument().ephemeral) {
    if (!(await saveDocument(window))) return null
  }
  if (revision !== getDocument().revision)
    throw new Error('The document changed. Try attaching the file again.')
  const note = getDocumentPath()!
  const root = workspaceRoot()
  const directory =
    (root && (await obsidianAttachmentDirectory(root, note))) ||
    join(dirname(note), 'assets')
  await mkdir(directory, { recursive: true })
  if (
    (await lstat(directory)).isSymbolicLink() ||
    (await realpath(directory)) !== directory
  )
    throw new Error(
      'The assets folder must be beside this document and cannot be a symbolic link.',
    )
  const attachment = async (name: string, alt: string) => {
    const link =
      root &&
      (await (
        await import('./workspace-obsidian-links')
      ).createdObsidianLink(root, note, join(directory, name), alt, true))
    return {
      url: relative(dirname(note), join(directory, name))
        .split(sep)
        .map(encodeURIComponent)
        .join('/'),
      alt,
      ...(link ? { markdown: link.markdown } : {}),
    }
  }
  const created: string[] = []
  try {
    const attachments = []
    for (const source of sources) {
      if (typeof source !== 'string') {
        const { name, target } = await createAsset(
          directory,
          source.stem,
          assetSuffix(source.mime),
        )
        created.push(join(directory, name))
        try {
          await target.writeFile(source.data)
        } finally {
          await target.close()
        }
        attachments.push(await attachment(name, source.stem))
        continue
      }
      const path = source
      const { file, stat, mime } = await openAttachmentMedia(path)
      try {
        const stem = assetStem(path)
        const { name, target } = await createAsset(
          directory,
          stem,
          assetSuffix(mime),
        )
        created.push(join(directory, name))
        try {
          const output = target.createWriteStream()
          await pipeline(
            file.createReadStream({ start: 0, end: stat.size - 1 }),
            output,
          )
          if (output.bytesWritten !== stat.size)
            throw new Error('The attachment changed while copying. Try again.')
        } finally {
          await target.close()
        }
        const alt = basename(path, extname(path))
        attachments.push(await attachment(name, alt))
      } finally {
        await file.close()
      }
    }
    if (getDocumentPath() !== note || getDocument().revision !== revision)
      throw new Error('The document changed. Try attaching the file again.')
    return { document: getDocument(), attachments }
  } catch (error) {
    await Promise.all(created.map((path) => unlink(path)))
    throw error
  }
}

export async function readDocumentMedia(
  source: string,
  revision: number,
): Promise<DocumentMedia | null> {
  return (
    (await documentMedia.resolve(source, revision, `legacy:${source}`))
      ?.media ?? null
  )
}

export function serveDocumentMedia(request: Request): Promise<Response> {
  return documentMedia.serve(request)
}

export async function exportDocumentMedia(
  source: string,
  note: string,
  workspacePath: string | null = null,
): Promise<string | null> {
  const path = await resolveDocumentMediaPath(source, note, workspacePath)
  if (!path) return null
  try {
    const { file, stat, mime } = await openMedia(path)
    try {
      if (stat.size > 14 * 1024 * 1024)
        throw new Error(
          'Embedded media exceeds the 20 MiB export limit. Use smaller attachments.',
        )
      const bytes = Buffer.alloc(stat.size + 1)
      const { bytesRead } = await file.read(bytes, 0, bytes.length, 0)
      if (bytesRead !== stat.size) return null
      return `data:${mime};base64,${bytes.subarray(0, bytesRead).toString('base64')}`
    } finally {
      await file.close()
    }
  } catch (error) {
    if (error instanceof Error && error.message.includes('export limit'))
      throw error
    return null
  }
}
