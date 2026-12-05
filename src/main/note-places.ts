import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { app } from 'electron'
import { type NotePlace, parseNotePlace } from '../shared/note-place'
import type { SourceStore } from '../shared/source-buffer'
import { writeText } from './files'

const placesPath = () => join(app.getPath('userData'), 'note-places.json')
/** The notes left most recently keep their places; older ones go first. */
const LIMIT = 500
/** Places settle while a note is read; the file is written after a pause. */
const WRITE_DELAY_MS = 1000

let places: Promise<Map<string, NotePlace>> | undefined
const loaded = () =>
  (places ??= readFile(placesPath(), 'utf8').then(
    (text) => {
      const found = new Map<string, NotePlace>()
      try {
        const entries: unknown = JSON.parse(text)
        if (!Array.isArray(entries)) return found
        for (const entry of entries) {
          if (!Array.isArray(entry) || typeof entry[0] !== 'string') continue
          const place = parseNotePlace(entry[1])
          if (place) found.set(entry[0], place)
        }
      } catch {
        // An unreadable file starts over; places are only a convenience.
      }
      return found
    },
    () => new Map<string, NotePlace>(),
  ))

let timer: ReturnType<typeof setTimeout> | undefined
let writing: Promise<void> = Promise.resolve()
const write = () => {
  timer = undefined
  writing = writing
    .then(async () => {
      const entries = [...(await loaded())]
      await writeText(placesPath(), JSON.stringify(entries))
    })
    .catch((error: unknown) =>
      console.error('Could not keep where notes were left:', error),
    )
}

/**
 * Places offered to the editor of a file just opened, by the store its text
 * was loaded into, until its tab reports one of its own. A tab that gets other
 * text gets another store, and a tab that closes releases its store; either way
 * the offer is left behind.
 */
const offered = new WeakMap<SourceStore, NotePlace>()
export function offerNotePlace(
  store: SourceStore,
  place: NotePlace | undefined,
) {
  if (place) offered.set(store, place)
}
export const offeredNotePlace = (store: SourceStore) => offered.get(store)

/** Where the note at `path` was left, if its text has the length it had then. */
export async function notePlace(path: string, units: number) {
  const place = (await loaded()).get(path)
  return place?.units === units ? place : undefined
}

/** Keeps where the note at `path`, with its text in `store`, is now, as its newest place. */
export async function rememberNotePlace(
  store: SourceStore,
  path: string,
  value: unknown,
) {
  const place = parseNotePlace(value)
  // A place reported for other text, as by an empty tab a file then opened
  // into, is not this note's.
  if (!place || place.units !== store.snapshot().utf16Length) return
  offered.delete(store)
  const known = await loaded()
  known.delete(path)
  known.set(path, place)
  for (const oldest of known.keys()) {
    if (known.size <= LIMIT) break
    known.delete(oldest)
  }
  if (timer === undefined) timer = setTimeout(write, WRITE_DELAY_MS)
}

/** Writes places still waiting for their pause, as a quit must. */
export async function notePlacesWritten() {
  if (timer !== undefined) {
    clearTimeout(timer)
    write()
  }
  await writing
}
