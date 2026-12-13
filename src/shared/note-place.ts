export const NOTE_PLACE_CHANNELS = {
  remember: 'note-place:remember',
} as const

/**
 * Where a note was left, in raw source positions: its caret, the line at the
 * top of its view and how far above that line the view was scrolled. `units`
 * is the source's length then, so a file changed since is not restored.
 */
export type NotePlace = Readonly<{
  anchor: number
  head: number
  top: number
  margin: number
  units: number
}>

const position = (value: unknown, units: number): value is number =>
  Number.isSafeInteger(value) &&
  (value as number) >= 0 &&
  (value as number) <= units

/** A place from the renderer or from disk, or null when it is not one. */
export function parseNotePlace(value: unknown): NotePlace | null {
  if (!value || typeof value !== 'object') return null
  const { anchor, head, top, margin, units } = value as Record<string, unknown>
  if (!Number.isSafeInteger(units) || (units as number) < 0) return null
  const length = units as number
  if (
    !position(anchor, length) ||
    !position(head, length) ||
    !position(top, length) ||
    typeof margin !== 'number' ||
    !Number.isFinite(margin)
  )
    return null
  return { anchor, head, top, margin, units: length }
}
