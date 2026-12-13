import { parse, stringify } from 'yaml'

export function normalizePath(path: string): string {
  return (
    path
      .replace(/\\/g, '/')
      .replace(/[\u00a0\u2007\u202f]/g, ' ')
      .normalize('NFC')
      .replace(/\/{2,}/g, '/')
      .replace(/^\/|\/$/g, '') || '/'
  )
}

export function debounce<T extends unknown[], V>(
  callback: (...args: T) => V,
  timeout = 0,
  resetTimer = false,
) {
  let timer: ReturnType<typeof setTimeout> | undefined
  let pending: { args: T; receiver: unknown } | undefined
  function debounced(this: unknown, ...args: T) {
    pending = { args, receiver: this }
    if (timer !== undefined && !resetTimer) return debounced
    clearTimeout(timer)
    timer = setTimeout(() => debounced.run(), timeout)
    return debounced
  }
  debounced.cancel = () => {
    clearTimeout(timer)
    timer = undefined
    pending = undefined
    return debounced
  }
  debounced.run = (): V | undefined => {
    const call = pending
    debounced.cancel()
    return call ? callback.apply(call.receiver, call.args) : undefined
  }
  return debounced
}

export const parseYaml = (source: string): unknown =>
  parse(source, { maxAliasCount: 100 })
export const stringifyYaml = (value: unknown): string => stringify(value)

export function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer)
  const chunkSize = 32768
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const chunk = bytes.subarray(offset, offset + chunkSize)
    binary += String.fromCharCode(...chunk)
  }
  return btoa(binary)
}

export function base64ToArrayBuffer(base64: string): ArrayBuffer {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes.buffer
}

export function arrayBufferToHex(data: ArrayBuffer): string {
  let hex = ''
  for (const byte of new Uint8Array(data))
    hex += byte.toString(16).padStart(2, '0')
  return hex
}

export function hexToArrayBuffer(hex: string): ArrayBuffer {
  if (hex.length % 2 || /[^0-9a-f]/i.test(hex))
    throw new SyntaxError('Invalid hexadecimal data.')
  const bytes = new Uint8Array(hex.length / 2)
  for (let i = 0; i < bytes.length; i++) {
    const offset = i * 2
    bytes[i] = Number.parseInt(hex.slice(offset, offset + 2), 16)
  }
  return bytes.buffer
}
