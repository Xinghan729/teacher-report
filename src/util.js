import { createHash, randomUUID } from 'node:crypto'

export function newId(prefix = '') {
  return (prefix ? `${prefix}_` : '') + randomUUID().replaceAll('-', '').slice(0, 12)
}

export function asString(value, max = 10000) {
  if (typeof value !== 'string') return ''
  return value.replaceAll('\r\n', '\n').replaceAll('\r', '\n').trim().slice(0, max)
}

export function asLine(value, max = 300) {
  return asString(value, max).replace(/\s+/g, ' ').trim()
}

export function asInt(value, fallback, min, max) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(n)))
}

export function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']'
  return '{' + Object.keys(value).sort().map((k) => JSON.stringify(k) + ':' + stableStringify(value[k])).join(',') + '}'
}

export function hashObject(value) {
  return createHash('sha256').update(stableStringify(value)).digest('hex')
}

export function clone(value) {
  return structuredClone(value)
}

export function nowIso(now = new Date()) {
  return new Date(now).toISOString()
}

export function normalizeBaseUrl(url) {
  const raw = asLine(url, 300)
  if (!raw) return ''
  if (!/^https?:\/\//i.test(raw)) return ''
  return raw.replace(/\/+$/, '')
}
