import {turnTlsUrl} from './turn-settings.js'
import { isIP } from 'node:net'
if (process.env.NODE_ENV === 'production') process.umask(0o077)

export const DEFAULT_LOCAL_ORIGIN = 'http://127.0.0.1:5173'

export function validateEnvironment(env = process.env) {
  const tlsUrl = turnTlsUrl(env.TURN_TLS_URL)
  const host = env.TURN_HOST?.trim()
  const secret = env.TURN_SECRET?.trim()
  if (Boolean(host) !== Boolean(secret) || (tlsUrl && !host)) {
    throw new Error('TURN_HOST and TURN_SECRET must be configured together before enabling TURN.')
  }
  if (host && (!/^[a-z0-9.-]{1,253}$/i.test(host) || /[\r\n\0]/.test(secret))) {
    throw new Error('TURN configuration is invalid.')
  }
  const production = env.NODE_ENV === 'production'
  let url
  try { url = new URL(env.PUBLIC_APP_URL || (production ? '' : DEFAULT_LOCAL_ORIGIN)) } catch { throw new Error('PUBLIC_APP_URL is invalid.') }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/' || (url.protocol !== 'https:' && !(local && !production && url.protocol === 'http:'))) throw new Error('PUBLIC_APP_URL must be a clean HTTPS origin in production.')
  if (production) {
    if (env.DEBUG || env.NODE_DEBUG || /--inspect|--watch/.test(env.NODE_OPTIONS || '')) throw new Error('Debug or inspector settings must be disabled in production.')
    for (const key of ['TURN_SECRET','TURN_HOST','SMTP_HOST','SMTP_PORT','SMTP_SECURE','SMTP_USER','SMTP_PASS','MAIL_FROM']) {
      if (!env[key]?.trim() || /[\r\n\0]/.test(env[key])) throw new Error(`Missing or invalid server setting: ${key}`)
    }
    if (!/^[a-f0-9]{64}$/.test(env.TURN_SECRET) || !/^[a-z0-9.-]{1,253}$/i.test(env.TURN_HOST) || !['true','false'].includes(env.SMTP_SECURE) || !/^\d{1,5}$/.test(env.SMTP_PORT) || Number(env.SMTP_PORT) < 1 || Number(env.SMTP_PORT) > 65535) throw new Error('TURN or SMTP settings are invalid.')
    for (const [key,value] of Object.entries(env)) if (key.startsWith('VITE_') && /secret|password|token|api.?key/i.test(key) && value) throw new Error(`A server secret must not use a client-exposed name: ${key}`)
  }
  const portSetting = env.PORT ?? '3000'
  const port = Number(portSetting)
  if (!/^\d{1,5}$/.test(portSetting) || port > 65535 || (production && port === 0)) {
    throw new Error('PORT must be a valid TCP port (0 is allowed outside production).')
  }
  return { origin: url.origin, production, port, turn: host ? { host, secret, tlsUrl } : null }
}

export function originAllowed(headers, origin) {
  if (headers.origin !== undefined && headers.origin !== origin) return false
  if (headers['sec-fetch-site'] === 'cross-site') return false
  return true
}

export class RateBucket {
  constructor(maxKeys = 10000) { this.entries = new Map(); this.maxKeys = maxKeys }
  take(key, maximum, windowMs, now = Date.now()) {
    let entry = this.entries.get(key)
    if (!entry || entry.until <= now) {
      if (!entry && this.entries.size >= this.maxKeys) {
        this.sweep(now)
        if (this.entries.size >= this.maxKeys) return { allowed:false, retry:60 }
      }
      entry = { count:0, until:now + windowMs }; this.entries.set(key,entry)
    }
    if (entry.count >= maximum) return { allowed:false, retry:Math.max(1, Math.ceil((entry.until-now)/1000)) }
    entry.count++
    return { allowed:true, retry:0 }
  }
  sweep(now = Date.now()) { for (const [key,entry] of this.entries) if (entry.until <= now) this.entries.delete(key) }
}
export const securityRates = new RateBucket()
const sweeping = setInterval(() => securityRates.sweep(),60000); sweeping.unref()
export function requestLimit(action, maximum, windowMs = 60000, identify = req => req.auth?.user.id || req.ip) {
  return (req,res,next) => {
    const result = securityRates.take(`${action}:${identify(req)}`,maximum,windowMs)
    if (!result.allowed) { res.setHeader('Retry-After',String(result.retry)); res.status(429).json({ok:false,error:'Too many requests. Please try again shortly.'}); return }
    next()
  }
}
export function securityHeaders(req,res,next) {
  res.set({
    'X-Content-Type-Options':'nosniff',
    'X-Frame-Options':'DENY',
    'Referrer-Policy':'no-referrer',
    'Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    'Cross-Origin-Resource-Policy':'same-origin',
  })
  next()
}
function safeJson(value, depth = 0) {
  if (depth > 8) return false
  if (value === null || typeof value !== 'object') return true
  const keys = Object.keys(value)
  if (keys.length > (Array.isArray(value) ? 500 : 100)) return false
  return keys.every(key => !['__proto__','prototype','constructor'].includes(key) && safeJson(value[key],depth+1))
}
export function validateJsonBody(req,res,next) {
  if (req.is('application/json') && (req.body === null || typeof req.body !== 'object' || Array.isArray(req.body) || !safeJson(req.body))) {
    res.status(400).json({ok:false,error:'Invalid request data.'}); return
  }
  next()
}
export function socketAddress(request) {
  const remote = request.socket?.remoteAddress || 'unknown'
  if (!['127.0.0.1','::1','::ffff:127.0.0.1'].includes(remote)) return remote
  const forwarded = request.headers['x-forwarded-for']
  if (typeof forwarded !== 'string') return remote
  const last = forwarded.split(',').at(-1).trim()
  return isIP(last) ? last : remote
}
