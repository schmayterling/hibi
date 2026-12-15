/** A quit is pending while windows confirm unsaved edits. The user can still cancel it. */
export let quitting = false

export function beginQuit() {
  quitting = true
}

export function cancelQuit() {
  quitting = false
}
