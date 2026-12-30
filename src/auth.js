import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

const COOKIE_NAME = 'tr_session'
const SESSION_TTL_SECONDS = 30 * 24 * 3600

export function resolveSecret(dataDir, envSecret) {
  if (envSecret && String(envSecret).trim()) return String(envSecret).trim()
  const secretPath = path.join(dataDir, '.secret')
  try {
    const existing = fs.readFileSync(secretPath, 'utf8').trim()
    if (existing.length >= 32) return existing
  } catch {
    // Generate below.
  }
  const generated = randomBytes(32).toString('hex')
  try {
    fs.mkdirSync(dataDir, { recursive: true })
    fs.writeFileSync(secretPath, generated, { encoding: 'utf8', mode: 0o600 })
  } catch {
    // In-memory fallback if read-only.
  }
  return generated
}

function hmacHex(secret, message) {
  return createHmac('sha256', secret).update(message).digest('hex')
}

function safeEqual(a, b) {
  const bufA = Buffer.from(String(a || ''), 'utf8')
  const bufB = Buffer.from(String(b || ''), 'utf8')
  if (bufA.length !== bufB.length) return false
  return timingSafeEqual(bufA, bufB)
}

export function parseCookies(header) {
  const out = {}
  if (!header || typeof header !== 'string') return out
  for (const part of header.split(';')) {
    const idx = part.indexOf('=')
    if (idx <= 0) continue
    const key = part.slice(0, idx).trim()
    const val = part.slice(idx + 1).trim()
    try {
      out[key] = decodeURIComponent(val)
    } catch {
      out[key] = val
    }
  }
  return out
}

export function createAuth(options = {}) {
  const password = String(options.password || '').trim()
  const enabled = Boolean(password)
  const secret = resolveSecret(options.dataDir || process.cwd(), options.secret)

  function verifyPassword(candidate) {
    if (!enabled) return true
    return safeEqual(String(candidate || ''), password)
  }

  function createSessionToken(now = Date.now()) {
    const exp = Math.floor(now / 1000) + SESSION_TTL_SECONDS
    const payload = `v1.${exp}`
    const sig = hmacHex(secret, `session:${payload}:${password}`)
    return `${payload}.${sig}`
  }

  function verifySessionToken(token, now = Date.now()) {
    if (!enabled) return true
    if (!token || typeof token !== 'string') return false
    const parts = token.split('.')
    if (parts.length !== 3 || parts[0] !== 'v1') return false
    const exp = Number(parts[1])
    if (!Number.isFinite(exp) || exp < Math.floor(now / 1000)) return false
    const expected = hmacHex(secret, `session:v1.${exp}:${password}`)
    return safeEqual(parts[2], expected)
  }

  function isAuthenticated(req, now = Date.now()) {
    if (!enabled) return true
    const cookies = parseCookies(req.headers?.cookie || '')
    return verifySessionToken(cookies[COOKIE_NAME], now)
  }

  function sessionCookieHeader(req, now = Date.now()) {
    const token = createSessionToken(now)
    const proto = String(req.headers?.['x-forwarded-proto'] || '').toLowerCase()
    const secure = proto === 'https' || Boolean(req.socket?.encrypted)
    return `${COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_TTL_SECONDS}${secure ? '; Secure' : ''}`
  }

  function clearCookieHeader() {
    return `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`
  }

  /**
   * 为指定日期生成免密分享签名（供微信推送中的图片预览与手机快捷页使用）。
   */
  function signShareDate(date) {
    return hmacHex(secret, `share:${String(date || '')}`).slice(0, 24)
  }

  function verifyShareDate(date, sig) {
    if (!date || !sig) return false
    return safeEqual(sig, signShareDate(date))
  }

  return {
    enabled,
    verifyPassword,
    isAuthenticated,
    sessionCookieHeader,
    clearCookieHeader,
    signShareDate,
    verifyShareDate,
  }
}
