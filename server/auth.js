import { DEFAULT_LOCAL_ORIGIN } from './security.js'
import {
  createHash,
  randomBytes,
  scrypt,
  timingSafeEqual,
} from 'node:crypto'
import { promisify } from 'node:util'

import {
  createSession,
  deleteSession,
  getSessionUser,
} from './database.js'

const scryptAsync = promisify(scrypt)

const COOKIE_NAME = 'ourcall_session'
const SESSION_DURATION = 30 * 24 * 60 * 60 * 1000

const PASSWORD_OPTIONS = {
  N: 131072,
  r: 8,
  p: 1,
  maxmem: 256 * 1024 * 1024,
}

const KEY_LENGTH = 64

export function validateAccountInput({
  username,
  displayName,
  password,
}) {
  const normalizedUsername =
    typeof username === 'string'
      ? username.trim().toLowerCase()
      : ''

  const normalizedDisplayName =
    typeof displayName === 'string'
      ? displayName.trim()
      : ''

  if (!/^[a-z0-9_]{3,30}$/.test(normalizedUsername)) {
    throw new Error(
      'Username must contain 3–30 characters: lowercase letters, numbers or underscores.',
    )
  }

  if (
    normalizedDisplayName.length < 1 ||
    normalizedDisplayName.length > 50
  ) {
    throw new Error('Display name must contain 1–50 characters.')
  }

  if (
    typeof password !== 'string' ||
    password.length < 12 ||
    password.length > 128
  ) {
    throw new Error('Password must contain 12–128 characters.')
  }

  return {
    username: normalizedUsername,
    displayName: normalizedDisplayName,
    password,
  }
}

export async function hashPassword(password) {
  if (
    typeof password !== 'string' ||
    password.length < 12 ||
    password.length > 128
  ) {
    throw new Error('Password must contain 12–128 characters.')
  }

  const salt = randomBytes(16)

  const key = await scryptAsync(
    password,
    salt,
    KEY_LENGTH,
    PASSWORD_OPTIONS,
  )

  return `scrypt$131072$8$1$${salt.toString('hex')}$${key.toString('hex')}`
}

export async function verifyPassword(password, passwordHash) {
  if (
    typeof password !== 'string' ||
    password.length > 128 ||
    typeof passwordHash !== 'string'
  ) {
    return false
  }

  const parts = passwordHash.split('$')
  const legacy = parts.length === 3
  if ((!legacy && (parts.length !== 6 || parts[1] !== '131072' || parts[2] !== '8' || parts[3] !== '1')) || parts[0] !== 'scrypt') return false
  const saltHex = parts[legacy ? 1 : 4], keyHex = parts[legacy ? 2 : 5]
  if (!/^[a-f0-9]{32}$/.test(saltHex) || !/^[a-f0-9]{128}$/.test(keyHex)) return false
  const salt = Buffer.from(saltHex, 'hex')
  const expectedKey = Buffer.from(keyHex, 'hex')
  const actualKey = await scryptAsync(password,salt,KEY_LENGTH,legacy ? { ...PASSWORD_OPTIONS, N:16384 } : PASSWORD_OPTIONS)

  return timingSafeEqual(actualKey, expectedKey)
}

function hashToken(token) {
  return createHash('sha256').update(token).digest('hex')
}

function readSessionToken(request) {
  const cookieHeader = request.headers?.cookie

  if (typeof cookieHeader !== 'string') return null

  for (const part of cookieHeader.split(';')) {
    const separator = part.indexOf('=')

    if (separator === -1) continue

    const name = part.slice(0, separator).trim()
    const value = part.slice(separator + 1).trim()

    if (name === COOKIE_NAME) {
      return /^[a-f0-9]{64}$/.test(value) ? value : null
    }
  }

  return null
}

function useSecureCookie(request) {
  if (process.env.NODE_ENV === 'production') return true
  if (request.secure) return true

  // Login requests from the HTTPS tunnel include their browser origin.
  // Local HTTP development keeps a cookie usable on localhost.
  try {
    return new URL(request.headers?.origin).protocol === 'https:'
  } catch {
    return false
  }
}

function cookieOptions(request) {
  return {
    httpOnly: true,
    secure: useSecureCookie(request),
    sameSite: 'strict',
    path: '/',
  }
}

export function getRequestAuth(request) {
  const token = readSessionToken(request)

  if (!token) return null

  const tokenHash = hashToken(token)
  const user = getSessionUser(tokenHash)

  if (!user) return null

  return {
    user,
    tokenHash,
  }
}

export function requireAuth(request, response, next) {
  const auth = getRequestAuth(request)

  if (!auth) {
    response.status(401).json({
      ok: false,
      error: 'Please sign in to continue.',
    })
    return
  }

  request.auth = auth
  next()
}

export function requireAppRequest(request, response, next) {
  const expectedOrigin = new URL(process.env.PUBLIC_APP_URL || DEFAULT_LOCAL_ORIGIN).origin
  if ((request.headers.origin !== undefined && request.headers.origin !== expectedOrigin) || request.headers['sec-fetch-site'] === 'cross-site') {
    response.status(403).json({ ok:false, error:'Invalid application origin.' })
    return
  }
  // Browser forms cannot add this custom header.
  // The frontend will send it on state-changing API requests.
  if (request.get('X-OurCall-Request') !== '1') {
    response.status(403).json({
      ok: false,
      error: 'Invalid application request.',
    })
    return
  }

  next()
}

export function startSession(request, response, userId) {
  const token = randomBytes(32).toString('hex')
  const tokenHash = hashToken(token)
  const expiresAt = Date.now() + SESSION_DURATION

  createSession({
    tokenHash,
    userId,
    expiresAt,
  })

  response.cookie(COOKIE_NAME, token, {
    ...cookieOptions(request),
    maxAge: SESSION_DURATION,
  })

  return {
    tokenHash,
    expiresAt,
  }
}

export function endSession(request, response) {
  const token = readSessionToken(request)

  if (token) {
    deleteSession(hashToken(token))
  }

  response.clearCookie(COOKIE_NAME, cookieOptions(request))
}
export function needsPasswordUpgrade(hash) { return typeof hash === 'string' && hash.split('$').length === 3 }
