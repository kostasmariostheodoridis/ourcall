import { installSpaces } from './spaces.js'
import { installGroups } from './groups.js'
import { initializePush, pushPublicKey, validatePush, notifyPush } from './push.js'
import express from 'express'
import { validateEnvironment, originAllowed, securityRates, requestLimit, securityHeaders, validateJsonBody, socketAddress } from './security.js'
import { compatibleAudio } from './audio-compat.js'
import { parseWatchURL, updateWatch, emptyWatch, updateQueue } from './watch.js'
import multer from 'multer'
import { createServer } from 'node:http'
import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto'
import {
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { rename, unlink } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Server } from 'socket.io'

import {
  changeMessage, userPreferences, savePreferences, savePush, removePush, pushTargets, callHistory, recordCall, updateCall,
  upgradePasswordHash,
  savedRoomByCode, savedRoomForUser, listSavedRooms, createSavedRoom, deleteSavedRoom, revokeSavedRooms, saveRoomWatch,
  createMeeting, listMeetings, respondMeeting, dueMeetingReminders, markMeetingReminder,
  isBlocked, manageFriend, notificationState, updateProfile, profilePhoto,
  areFriends, friendState, requestFriend, respondFriend, acknowledgeMessages,
  createUser,
  createMessage,
  findMessageByClientId,
  getConversation,
  getConversationSummary,
  getMediaForUser,
  getOrCreateConversation,
  getUser,
  listConversations,
  listMessages,
  searchOtherUsers,
  createAccountToken,
  deleteAccountToken,
  deleteExpiredAccountTokens,
  deleteExpiredSessions,
  getAccountEmail,
  getUserForLogin,
  getUserForRecovery,
  isEmailInUse,
  resetAccountPassword,
  verifyAccountEmail,
} from './database.js'

import {
  needsPasswordUpgrade,
  endSession,
  getRequestAuth,
  hashPassword,
  requireAppRequest,
  requireAuth,
  startSession,
  validateAccountInput,
  verifyPassword,
} from './auth.js'

import {
  EMAIL_VERIFICATION_TTL,
  PASSWORD_RESET_TTL,
  sendPasswordResetEmail,
  sendVerificationEmail,
} from './mailer.js'

const app = express()
app.set('trust proxy', 'loopback')
const { origin: APP_ORIGIN, port, turn } = validateEnvironment()
initializePush(APP_ORIGIN)
const httpServer = createServer(app)
httpServer.requestTimeout = 120000
httpServer.headersTimeout = 20000
httpServer.keepAliveTimeout = 5000

const io = new Server(httpServer, {
  maxHttpBufferSize: 256 * 1024,
  allowRequest: (request, callback) => {
    callback(null, originAllowed(request.headers,APP_ORIGIN) && securityRates.take('socket-handshake:'+socketAddress(request),120,60000).allowed)
  },
  cors: {
    origin: APP_ORIGIN,
    methods: ['GET', 'POST'],
  },
})

const rooms = new Map()
const callInvites = new Map()
function finishInvite(id, status) {
  const invite = callInvites.get(id)
  if (!invite) return
  clearTimeout(invite.timer)
  updateCall(id, status === 'accepted' ? 'answered' : status === 'expired' ? 'missed' : status)
  if (status === 'accepted') { const room=rooms.get(invite.code); if(room) room.historyId=id }
  callInvites.delete(id)
  io.to(`user:${invite.fromId}`).to(`user:${invite.toId}`).emit('calls:changed')
  io.to(`user:${invite.fromId}`).to(`user:${invite.toId}`).emit('friend:call-status', { id, status })
}


const CHAT_MAX_LENGTH = 1000
const CHAT_RATE_WINDOW = 5000
const CHAT_RATE_LIMIT = 8
const CHAT_DEDUP_LIMIT = 200

const ICE_SERVERS = [
  { urls: 'stun:stun.cloudflare.com:3478' },
]

function getCallIceServers(callId, ttl = 12 * 60 * 60) {
  // Loopback development can signal direct calls without a relay.
  if (!turn) return ICE_SERVERS
  const { host, secret, tlsUrl } = turn

  const expires = Math.floor(Date.now() / 1000) + ttl
  const username = String(expires) + ':' + callId
  const credential = createHmac('sha1', secret)
    .update(username)
    .digest('base64')

  return [
    ...ICE_SERVERS,
    {
      urls: [
        'turn:' + host + ':3478?transport=udp',
        'turn:' + host + ':3478?transport=tcp',
        ...(tlsUrl ? [tlsUrl] : []),
      ],
      username,
      credential,
    },
  ]
}

const registrationCodePath = fileURLToPath(
  new URL('./data/registration-code.txt', import.meta.url),
)

function loadRegistrationCode() {
  try {
    const code = readFileSync(
      registrationCodePath,
      'utf8',
    ).trim()

    if (!/^[a-f0-9]{32}$/.test(code)) {
      throw new Error('Invalid registration-code.txt file.')
    }

    return code
  } catch (error) {
    if (error.code !== 'ENOENT') throw error

    const code = randomBytes(16).toString('hex')

    writeFileSync(registrationCodePath, `${code}\n`, {
      encoding: 'utf8',
      mode: 0o600,
      flag: 'wx',
    })

    return code
  }
}

const registrationCode = loadRegistrationCode()

function matchesRegistrationCode(value) {
  if (typeof value !== 'string' || value.length > 128) {
    return false
  }

  const expected = createHash('sha256')
    .update(registrationCode)
    .digest()

  const actual = createHash('sha256')
    .update(value.trim())
    .digest()

  return timingSafeEqual(actual, expected)
}

const authAttempts = new Map()
const AUTH_WINDOW = 10 * 60 * 1000
const AUTH_MAX_KEYS = 10000
let passwordOperations = 0

const dummyPasswordHash = await hashPassword(
  randomBytes(32).toString('hex'),
)

app.disable('x-powered-by')
app.use(securityHeaders)
app.use('/api', requestLimit('api-ip',1200,60000,req=>req.ip))

app.use('/api', (req, res, next) => {
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  next()
})

app.use(express.json({ limit: '32kb' }))
app.use(validateJsonBody)

function limitAuthAttempts(action, maximum) {
  return (req, res, next) => {
    const now = Date.now()
    const key = `${action}:${req.ip}`
    const previous = authAttempts.get(key)

    if (!previous || previous.expiresAt <= now) {
      if (authAttempts.size >= AUTH_MAX_KEYS) {
        res.status(429).json({
          ok: false,
          error: 'Please wait before trying again.',
        })
        return
      }

      authAttempts.set(key, {
        count: 1,
        expiresAt: now + AUTH_WINDOW,
      })

      next()
      return
    }

    if (previous.count >= maximum) {
      res.setHeader(
        'Retry-After',
        String(
          Math.ceil((previous.expiresAt - now) / 1000),
        ),
      )

      res.status(429).json({
        ok: false,
        error: 'Too many attempts. Please try again later.',
      })
      return
    }

    previous.count += 1
    next()
  }
}

function availablePasswordSlot(res) {
  if (passwordOperations >= 2) {
    res.status(429).json({
      ok: false,
      error: 'The server is busy. Please try again shortly.',
    })
    return false
  }

  passwordOperations += 1
  return true
}

function normalizeEmail(value) {
  const email =
    typeof value === 'string'
      ? value.trim().toLowerCase()
      : ''

  if (
    email.length > 254 ||
    !/^[^\s<>@,;]+@[^\s<>@,;]+\.[^\s<>@,;]+$/.test(email)
  ) {
    throw new Error('Enter a valid email address.')
  }

  return email
}

function validToken(token) {
  return (
    typeof token === 'string' &&
    /^[a-f0-9]{64}$/.test(token)
  )
}

const mailCooldowns = new Map()
let mailOperations = 0

function reserveMail(userId) {
  const now = Date.now()

  if (
    mailOperations >= 2 ||
    (mailCooldowns.get(userId) ?? 0) > now ||
    (
      !mailCooldowns.has(userId) &&
      mailCooldowns.size >= AUTH_MAX_KEYS
    )
  ) {
    return false
  }

  mailCooldowns.set(userId, now + 60000)
  mailOperations += 1
  return true
}

async function sendAccountEmail(userId, email, purpose) {
  const token = randomBytes(32).toString('hex')
  const tokenHash = createHash('sha256')
    .update(token)
    .digest('hex')

  try {
    createAccountToken({
      tokenHash,
      userId,
      purpose,
      email,
      expiresAt:
        Date.now() +
        (
          purpose === 'verify-email'
            ? EMAIL_VERIFICATION_TTL
            : PASSWORD_RESET_TTL
        ),
    })

    if (purpose === 'verify-email') {
      await sendVerificationEmail({ to: email, token })
    } else {
      await sendPasswordResetEmail({ to: email, token })
    }
  } catch (error) {
    deleteAccountToken(tokenHash)
    throw error
  } finally {
    mailOperations -= 1
  }
}

function browserUser(user) {
  const accountEmail = getAccountEmail(user.id)

  return {
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    avatarURL: user.avatarURL,
    createdAt: user.createdAt,
    email: accountEmail?.email ?? null,
    emailVerified: accountEmail?.verified ?? false,
  }
}

function replaceSession(req, res, userId) {
  const previousAuth = getRequestAuth(req)

  if (previousAuth) {
    endSession(req, res)
    io.in(`session:${previousAuth.tokenHash}`)
      .disconnectSockets(true)
  }

  startSession(req, res, userId)
}

app.get('/', (req, res) => {
  res.json({
    app: 'OurCall',
    status: 'Server is running',
  })
})

app.get('/api/auth/me', (req, res) => {
  const auth = getRequestAuth(req)

  res.json({
    ok: true,
    user: auth ? browserUser(auth.user) : null,
  })
})

app.post(
  '/api/auth/register',
  requireAppRequest,
  limitAuthAttempts('register', 10),
  async (req, res) => {
    if (!matchesRegistrationCode(req.body?.registrationCode)) {
      res.status(403).json({
        ok: false,
        error: 'The registration code is incorrect.',
      })
      return
    }

    let account
    let email = null

    try {
      account = validateAccountInput({
        username: req.body?.username,
        displayName: req.body?.displayName,
        password: req.body?.password,
      })

      if (
        req.body?.email !== undefined &&
        req.body.email !== ''
      ) {
        email = normalizeEmail(req.body.email)
      }
    } catch (error) {
      res.status(400).json({
        ok: false,
        error: error.message,
      })
      return
    }

    if (getUserForLogin(account.username)) {
      res.status(409).json({
        ok: false,
        error: 'This username is already taken.',
      })
      return
    }

    if (!availablePasswordSlot(res)) return

    let user

    try {
      const passwordHash = await hashPassword(
        account.password,
      )

      if (getUserForLogin(account.username)) {
        res.status(409).json({
          ok: false,
          error: 'This username is already taken.',
        })
        return
      }

      user = createUser({
        username: account.username,
        displayName: account.displayName,
        passwordHash,
      })

      replaceSession(req, res, user.id)
    } catch (error) {
      console.error(
        'Account creation failed:',
        error.code || error.name,
      )

      res.status(500).json({
        ok: false,
        error: 'Could not create the account. Please try again.',
      })
      return
    } finally {
      passwordOperations -= 1
    }

    let emailNotice = null

    if (email) {
      if (reserveMail(user.id)) {
        try {
          await sendAccountEmail(
            user.id,
            email,
            'verify-email',
          )

          emailNotice =
            'Verification email sent. Check your inbox and spam folder.'
        } catch (error) {
          console.error(
            'Verification email failed:',
            error.code || error.name,
          )

          emailNotice =
            'Your account was created. Please link your email from account settings.'
        }
      } else {
        emailNotice =
          'Your account was created. Please link your email from account settings.'
      }
    }

    res.status(201).json({
      ok: true,
      user: browserUser(user),
      emailNotice,
    })
  },
)

app.post(
  '/api/auth/login',
  requireAppRequest,
  limitAuthAttempts('login', 20),
  requestLimit('login-account',20,10*60*1000,req=>typeof req.body?.username === 'string' ? createHash('sha256').update(req.body.username.trim().toLowerCase()).digest('hex') : req.ip),
  async (req, res) => {
    const identifier =
      typeof req.body?.username === 'string'
        ? req.body.username.trim().toLowerCase()
        : ''

    const password = req.body?.password
    let validIdentifier = /^[a-z0-9_]{3,30}$/.test(identifier)

    if (!validIdentifier) {
      try {
        normalizeEmail(identifier)
        validIdentifier = true
      } catch {
        validIdentifier = false
      }
    }

    if (
      !validIdentifier ||
      typeof password !== 'string' ||
      password.length < 1 ||
      password.length > 128
    ) {
      res.status(400).json({
        ok: false,
        error: 'Enter your username or email and password.',
      })
      return
    }

    if (!availablePasswordSlot(res)) return

    try {
      const user = getUserForLogin(identifier)

      const correctPassword = await verifyPassword(
        password,
        user?.passwordHash ?? dummyPasswordHash,
      )

      const current = user
        ? getUserForLogin(user.username)
        : null

      if (
        !user ||
        !correctPassword ||
        current?.passwordHash !== user.passwordHash
      ) {
        res.status(401).json({
          ok: false,
          error: 'Incorrect username, email or password.',
        })
        return
      }

      if (needsPasswordUpgrade(user.passwordHash)) {
        const upgraded = await hashPassword(password)
        if (!upgradePasswordHash(user.id,user.passwordHash,upgraded)) {
          res.status(401).json({ok:false,error:'Please sign in again.'}); return
        }
      }
      replaceSession(req, res, user.id)

      res.json({
        ok: true,
        user: browserUser(user),
      })
    } catch (error) {
      console.error(
        'Login failed:',
        error.code || error.name,
      )

      res.status(500).json({
        ok: false,
        error: 'Could not sign in. Please try again.',
      })
    } finally {
      passwordOperations -= 1
    }
  },
)

app.post(
  '/api/auth/logout',
  requireAppRequest,
  (req, res) => {
    const auth = getRequestAuth(req)
    endSession(req, res)

    if (auth) {
      io.in(`session:${auth.tokenHash}`)
        .disconnectSockets(true)
    }

    res.json({ ok: true })
  },
)

app.get('/api/auth/email', requireAuth, (req, res) => {
  res.json({
    ok: true,
    ...getAccountEmail(req.auth.user.id),
  })
})

app.post(
  '/api/auth/email/request',
  requireAppRequest,
  requireAuth,
  limitAuthAttempts('email-request', 10),
  async (req, res) => {
    let email

    try {
      email = normalizeEmail(req.body?.email)
    } catch (error) {
      res.status(400).json({
        ok: false,
        error: error.message,
      })
      return
    }

    const password = req.body?.password

    if (
      typeof password !== 'string' ||
      !password ||
      password.length > 128
    ) {
      res.status(400).json({
        ok: false,
        error: 'Enter your current password.',
      })
      return
    }

    if (!availablePasswordSlot(res)) return

    let correctPassword
    let user

    try {
      user = getUserForLogin(req.auth.user.username)

      correctPassword = await verifyPassword(
        password,
        user?.passwordHash ?? dummyPasswordHash,
      )
    } finally {
      passwordOperations -= 1
    }

    const current = user
      ? getUserForLogin(user.username)
      : null

    if (
      !getRequestAuth(req) ||
      current?.passwordHash !== user?.passwordHash
    ) {
      res.status(401).json({
        ok: false,
        error: 'Please sign in again.',
      })
      return
    }

    if (!user || !correctPassword) {
      res.status(401).json({
        ok: false,
        error: 'The current password is incorrect.',
      })
      return
    }

    if (isEmailInUse(email, user.id)) {
      res.status(409).json({
        ok: false,
        error: 'This email cannot be linked to this account.',
      })
      return
    }

    const linked = getAccountEmail(user.id)

    if (linked?.verified && linked.email === email) {
      res.json({
        ok: true,
        message: 'This email is already verified.',
      })
      return
    }

    if (!reserveMail(user.id)) {
      res.status(429).json({
        ok: false,
        error: 'Wait a minute before requesting another email.',
      })
      return
    }

    try {
      await sendAccountEmail(user.id, email, 'verify-email')

      res.json({
        ok: true,
        message:
          'Verification email sent. Check your inbox and spam folder.',
      })
    } catch (error) {
      console.error(
        'Verification email failed:',
        error.code || error.name,
      )

      res.status(503).json({
        ok: false,
        error:
          'Could not send the email. Wait a minute and try again.',
      })
    }
  },
)

app.post(
  '/api/auth/email/verify',
  requireAppRequest,
  limitAuthAttempts('email-verify', 20),
  (req, res) => {
    const token = req.body?.token

    if (!validToken(token)) {
      res.status(400).json({
        ok: false,
        error: 'This verification link is invalid or has expired.',
      })
      return
    }

    let result

    try {
      result = verifyAccountEmail(
        createHash('sha256').update(token).digest('hex'),
      )
    } catch (error) {
      console.error(
        'Email verification failed:',
        error.code || error.name,
      )

      res.status(400).json({
        ok: false,
        error:
          'This verification link can no longer be used. Request a new one.',
      })
      return
    }

    if (!result) {
      res.status(400).json({
        ok: false,
        error:
          'This verification link is invalid, expired or already used.',
      })
      return
    }

    res.json({
      ok: true,
      message:
        'Email verified. You can now sign in and recover your account using this email.',
    })
  },
)

app.post(
  '/api/auth/forgot-password',
  requireAppRequest,
  limitAuthAttempts('forgot-password', 10),
  (req, res) => {
    let email

    try {
      email = normalizeEmail(req.body?.email)
    } catch (error) {
      res.status(400).json({
        ok: false,
        error: error.message,
      })
      return
    }

    res.status(202).json({
      ok: true,
      message:
        'If this email belongs to a verified account, a reset link will be sent. Check your inbox and spam folder.',
    })

    const user = getUserForRecovery(email)

    if (!user || !reserveMail(user.id)) return

    void sendAccountEmail(
      user.id,
      email,
      'reset-password',
    ).catch((error) => {
      console.error(
        'Password recovery email failed:',
        error.code || error.name,
      )
    })
  },
)

app.post(
  '/api/auth/reset-password',
  requireAppRequest,
  limitAuthAttempts('reset-password', 10),
  async (req, res) => {
    const token = req.body?.token
    const password = req.body?.password

    if (!validToken(token)) {
      res.status(400).json({
        ok: false,
        error: 'This reset link is invalid or has expired.',
      })
      return
    }

    if (
      typeof password !== 'string' ||
      password.length < 12 ||
      password.length > 128
    ) {
      res.status(400).json({
        ok: false,
        error: 'Use a password with 12–128 characters.',
      })
      return
    }

    if (!availablePasswordSlot(res)) return

    try {
      const passwordHash = await hashPassword(password)

      const result = resetAccountPassword({
        tokenHash: createHash('sha256')
          .update(token)
          .digest('hex'),
        passwordHash,
      })

      if (!result) {
        res.status(400).json({
          ok: false,
          error:
            'This reset link is invalid, expired or already used.',
        })
        return
      }

      io.in(`user:${result.userId}`).disconnectSockets(true)
      endSession(req, res)

      res.json({
        ok: true,
        message:
          'Password updated. Sign in with your new password.',
      })
    } catch (error) {
      console.error(
        'Password reset failed:',
        error.code || error.name,
      )

      res.status(500).json({
        ok: false,
        error: 'Could not reset the password. Please try again.',
      })
    } finally {
      passwordOperations -= 1
    }
  },
)

const uploadsDirectory = fileURLToPath(
  new URL('./uploads/private/', import.meta.url),
)

const temporaryDirectory = fileURLToPath(
  new URL('./uploads/temporary/', import.meta.url),
)

mkdirSync(uploadsDirectory, { recursive: true })
mkdirSync(temporaryDirectory, { recursive: true })

const MAX_UPLOAD_BYTES = 50 * 1024 * 1024
const PRIVATE_STORAGE_LIMIT = 1024 * 1024 * 1024

let storedBytes = readdirSync(uploadsDirectory).reduce(
  (total, name) => {
    const info = statSync(join(uploadsDirectory, name))
    return total + (info.isFile() ? info.size : 0)
  },
  0,
)

const activeUploads = new Set()

function privateError(status, message) {
  return Object.assign(new Error(message), {
    status,
    privateChat: true,
  })
}

function limitPrivateRequests(action, maximum) {
  return requestLimit('private-' + action, maximum)
}

function requireConversation(req, res, next) {
  const conversation = getConversation(
    req.params.conversationId,
    req.auth.user.id,
  )

  if (!conversation) {
    next(privateError(404, 'Conversation not found.'))
    return
  }

  req.conversation = conversation
  next()
}

function messageFields(body) {
  const clientId = body?.clientId
  const text = body?.text ?? ''

  if (
    typeof clientId !== 'string' ||
    !/^[a-zA-Z0-9_-]{1,80}$/.test(clientId)
  ) {
    throw privateError(
      400,
      'Invalid message identifier. Please try again.',
    )
  }

  if (typeof text !== 'string' || text.length > 4000) {
    throw privateError(
      400,
      'Messages can contain up to 4,000 characters.',
    )
  }

  const replyTo = body?.replyTo ?? null
  if (replyTo !== null && (typeof replyTo !== 'string' || replyTo.length > 80)) throw privateError(400, 'Invalid reply.')
  return { clientId, text: text.trim(), replyTo }
}

function publishPrivateMessage(message) {
  const conversation = getConversation(
    message.conversationId,
    message.senderId,
  )

  if (!conversation) return

  notifyPush(conversation.userA === message.senderId ? conversation.userB : conversation.userA,'message','message:'+conversation.id)
  for (const userId of [
    conversation.userA,
    conversation.userB,
  ]) {
    publishNotifications(userId)
    io.to(`user:${userId}`).emit('private:message', {
      message,
      conversation: getConversationSummary(
        conversation.id,
        userId,
      ),
    })
  }
}

const privateUpload = multer({
  storage: multer.diskStorage({
    destination: temporaryDirectory,
    filename: (req, file, done) => {
      done(null, randomBytes(16).toString('hex'))
    },
  }),
  limits: {
    fileSize: MAX_UPLOAD_BYTES,
    files: 1,
    fields: 4,
    fieldSize: 16000,
    parts: 5,
  },
}).single('file')

async function detectMedia(path) {
  try {
    const { fileTypeFromFile } = await import('file-type')
    return await fileTypeFromFile(path)
  } catch (error) {
    console.error(
      'Media detection failed:',
      error.code || error.name,
    )

    throw privateError(
      400,
      'Could not read this media file.',
    )
  }
}

function mediaDetails(type, declaredMime) {
  if (!type || !/^[a-z0-9]{1,10}$/.test(type.ext)) {
    throw privateError(
      415,
      'Choose a supported photo, video or audio file.',
    )
  }

  const images = [
    'image/jpeg',
    'image/png',
    'image/gif',
    'image/webp',
    'image/avif',
  ]

  const videos = [
    'video/mp4',
    'video/webm',
    'video/quicktime',
  ]

  const audio = [
    'audio/mpeg',
    'audio/mp4',
    'audio/ogg',
    'audio/opus',
    'audio/wav',
    'audio/x-wav',
    'audio/flac',
    'audio/x-flac',
    'audio/aac',
    'audio/webm',
  ]

  let mimeType = type.mime

  if (mimeType === 'audio/x-m4a') {
    mimeType = 'audio/mp4'
  }

  const declared = String(declaredMime || '')
    .split(';')[0]
    .toLowerCase()

  if (
    mimeType === 'video/webm' &&
    declared === 'audio/webm'
  ) {
    mimeType = 'audio/webm'
  }

  if (
    mimeType === 'video/mp4' &&
    declared === 'audio/mp4'
  ) {
    mimeType = 'audio/mp4'
  }

  if (images.includes(mimeType)) {
    return {
      kind: 'image',
      mimeType,
      maximum: 10 * 1024 * 1024,
    }
  }

  if (videos.includes(mimeType)) {
    return {
      kind: 'video',
      mimeType,
      maximum: MAX_UPLOAD_BYTES,
    }
  }

  if (audio.includes(mimeType)) {
    return {
      kind: 'audio',
      mimeType,
      maximum: 20 * 1024 * 1024,
    }
  }

  throw privateError(
    415,
    'Unsupported format. Use JPG, PNG, GIF, WebP, AVIF, MP4, WebM, MOV or a supported audio file.',
  )
}

function publishNotifications(id) {
  io.to(`user:${id}`).emit('notifications:state', notificationState(id))
}
function publishFriends(ids) {
  for (const id of new Set(ids)) {
    io.to(`user:${id}`).emit('friends:changed')
    publishNotifications(id)
  }
}
function endPairContact(a, b) {
  for (const [id, invite] of callInvites) {
    if ([invite.fromId, invite.toId].includes(a) && [invite.fromId, invite.toId].includes(b)) {
      const room = rooms.get(invite.code)
      if (room) room.invitedUserId = null
      finishInvite(id, 'cancelled')
    }
  }
  for (const room of [...rooms.values()]) {
    const members = [...room.members].map(id => io.sockets.sockets.get(id)).filter(Boolean)
    if (members.some(s => s.data.auth.user.id === a) && members.some(s => s.data.auth.user.id === b)) {
      for (const member of members) { leaveRoom(member); member.emit('room:closed') }
    }
  }
}
function publishSavedRooms(row) {
  for (const id of [row.owner_id,row.friend_id]) io.to(`user:${id}`).emit('rooms:changed')
}
function closeSavedRoom(row) {
  const room = rooms.get(row.code)
  if (room) for (const id of [...room.members]) {
    const member = io.sockets.sockets.get(id)
    if (member) { leaveRoom(member); member.emit('room:closed', { reason: 'Room closed or access removed.' }) }
  }
  publishSavedRooms(row)
}
app.get('/api/rooms', requireAuth, limitPrivateRequests('saved-rooms', 180), (req,res) => {
  res.json({ok:true, rooms:listSavedRooms(req.auth.user.id), meetings:listMeetings(req.auth.user.id)})
})
app.post('/api/rooms', requireAppRequest, requireAuth, limitPrivateRequests('room-create', 30), (req,res) => {
  try {
    const room = createSavedRoom(req.auth.user.id,req.body)
    publishSavedRooms(savedRoomForUser(room.id,req.auth.user.id))
    res.status(201).json({ok:true,room})
  } catch(error) { throw privateError(400,error.message) }
})
app.post('/api/rooms/delete', requireAppRequest, requireAuth, limitPrivateRequests('room-delete', 30), (req,res) => {
  try { const row = deleteSavedRoom(req.auth.user.id,req.body?.id); closeSavedRoom(row); res.json({ok:true}) }
  catch(error) { throw privateError(400,error.message) }
})
app.post('/api/meetings', requireAppRequest, requireAuth, limitPrivateRequests('meeting-create', 30), (req,res) => {
  try {
    const id = createMeeting(req.auth.user.id,req.body)
    publishSavedRooms(savedRoomForUser(req.body.roomId,req.auth.user.id))
    res.status(201).json({ok:true,id})
  } catch(error) { throw privateError(400,error.message) }
})
app.post('/api/meetings/respond', requireAppRequest, requireAuth, limitPrivateRequests('meeting-answer', 60), (req,res) => {
  try { const row = respondMeeting(req.auth.user.id,req.body?.id,req.body?.action); publishSavedRooms(row); res.json({ok:true}) }
  catch(error) { throw privateError(400,error.message) }
})
function checkMeetingReminders() {
  const users = new Set([...io.sockets.sockets.values()].filter(socket => getRequestAuth(socket.request)).map(socket => socket.data.auth.user.id))
  for (const id of users) for (const meeting of dueMeetingReminders(id)) {
    io.to(`user:${id}`).emit('meeting:reminder', meeting)
    markMeetingReminder(id,meeting.id)
  }
}
setInterval(checkMeetingReminders,30000).unref()
app.get('/api/preferences', requireAuth, (req,res)=>res.json({ok:true,settings:userPreferences(req.auth.user.id)}))
app.post('/api/preferences',requireAppRequest,requireAuth,limitPrivateRequests('preferences',30),(req,res)=>{
  try {const settings=savePreferences(req.auth.user.id,req.body);io.to(`user:${req.auth.user.id}`).emit('preferences:changed',settings);res.json({ok:true,settings})}
  catch(error){throw privateError(400,error.message)}
})
app.get('/api/push/key',requireAuth,(req,res)=>res.json({ok:true,publicKey:pushPublicKey()}))
app.post('/api/push/subscribe',requireAppRequest,requireAuth,limitPrivateRequests('push-register',20),(req,res)=>{
  try {savePush(req.auth.user.id,req.auth.tokenHash,validatePush(req.body));res.json({ok:true})}catch(error){throw privateError(400,error.message)}
})
app.post('/api/push/unsubscribe',requireAppRequest,requireAuth,limitPrivateRequests('push-register',20),(req,res)=>{
  if(typeof req.body?.endpoint!=='string'||req.body.endpoint.length>2048)throw privateError(400,'Invalid subscription.')
  removePush(req.auth.user.id,req.body.endpoint);res.json({ok:true})
})
app.post('/api/push/test',requireAppRequest,requireAuth,limitPrivateRequests('push-test',3),(req,res)=>{
  if(!pushTargets(req.auth.user.id).length)throw privateError(400,'Enable notifications on this device first.')
  if(userPreferences(req.auth.user.id).dnd)throw privateError(400,'Turn off Do not disturb before testing.')
  notifyPush(req.auth.user.id,'test','test',60);res.json({ok:true})
})
app.post('/api/calls/preflight',requireAppRequest,requireAuth,limitPrivateRequests('call-preflight',3),(req,res)=>res.json({ok:true,iceServers:getCallIceServers('preflight-'+req.auth.user.id,600)}))
app.get('/api/calls/history',requireAuth,limitPrivateRequests('call-history',120),(req,res)=>res.json({ok:true,calls:callHistory(req.auth.user.id)}))
app.get('/api/calls/incoming',requireAuth,limitPrivateRequests('call-incoming',120),(req,res)=>res.json({ok:true,invites:[...callInvites.values()].filter(i=>i.toId===req.auth.user.id&&i.expiresAt>Date.now()&&areFriends(i.fromId,i.toId)).map(i=>({id:i.id,from:getUser(i.fromId),expiresAt:i.expiresAt}))}))
app.post('/api/private/conversations/:conversationId/messages/:messageId/change',requireAppRequest,requireAuth,limitPrivateRequests('message-change',60),requireConversation,async(req,res)=>{
  try {
    const result=changeMessage(req.auth.user.id,req.conversation.id,req.params.messageId,req.body||{})
    for(const id of [req.conversation.userA,req.conversation.userB]){
      publishNotifications(id)
      io.to(`user:${id}`).emit('private:changed',{conversationId:req.conversation.id,messages:[result.message,...result.replies],conversation:getConversationSummary(req.conversation.id,id)})
    }
    if(result.storageName&&/^[a-f0-9]{32}\.[a-z0-9]{1,10}$/.test(result.storageName)) {
      const originalPath = join(uploadsDirectory,result.storageName)
      try { const size = statSync(originalPath).size; await unlink(originalPath); storedBytes = Math.max(0, storedBytes - size) } catch { /* A missing file is already removed. */ }
      await unlink(join(uploadsDirectory,'.audio-compat',result.storageName+'.mp3')).catch(()=>{})
    }
    res.json({ok:true,message:result.message,messages:[result.message,...result.replies]})
  }catch(error){throw privateError(400,error.message)}
})
app.get('/api/notifications', requireAuth, limitPrivateRequests('notifications', 240), (req, res) => {
  res.json({ ok: true, ...notificationState(req.auth.user.id) })
})
app.post('/api/friends/manage', requireAppRequest, requireAuth, limitPrivateRequests('friend-manage', 30), (req, res) => {
  const { otherUserId, action } = req.body || {}
  if (typeof otherUserId !== 'string' || otherUserId.length > 80 || !['remove', 'block', 'unblock'].includes(action)) throw privateError(400, 'Invalid friend action.')
  try { manageFriend(req.auth.user.id, otherUserId, action) } catch (error) { throw privateError(400, error.message) }
  if (action !== 'unblock') {
    endPairContact(req.auth.user.id, otherUserId)
    for (const row of revokeSavedRooms(req.auth.user.id,otherUserId)) closeSavedRoom(row)
  }
  groupCalls.revalidate()
  publishFriends([req.auth.user.id, otherUserId])
  res.json({ ok: true, ...friendState(req.auth.user.id) })
})

const profileDirectory = fileURLToPath(new URL('./uploads/profiles/', import.meta.url))
mkdirSync(profileDirectory, { recursive: true })
const profileUpload = multer({ storage: multer.diskStorage({ destination: temporaryDirectory,
  filename: (req, file, done) => done(null, randomBytes(16).toString('hex')) }),
  limits: { fileSize: 2 * 1024 * 1024, files: 1, fields: 0, parts: 1 } }).single('photo')
const profileBusy = new Set()
function publishProfile(id) {
  publishFriends([id, ...friendState(id).friends.map(user => user.id)])
  io.to(`user:${id}`).emit('profile:changed', browserUser(getUser(id)))
}
app.post('/api/profile', requireAppRequest, requireAuth, limitPrivateRequests('profile', 20), (req, res) => {
  let user
  try { user = updateProfile(req.auth.user.id, { displayName: req.body?.displayName }) } catch (error) { throw privateError(400, error.message) }
  publishProfile(user.id)
  res.json({ ok: true, user: browserUser(user) })
})
app.post('/api/profile/photo', requireAppRequest, requireAuth, limitPrivateRequests('profile-photo', 10), (req, res, next) => {
  const id = req.auth.user.id
  if (profileBusy.has(id)) throw privateError(409, 'Another profile update is in progress.')
  if (profileBusy.size >= 3) throw privateError(429, 'The server is busy. Please try again shortly.')
  profileBusy.add(id)
  profileUpload(req, res, error => { void (async () => {
    let cleanup = req.file?.path
    try {
      if (error) throw privateError(error.code === 'LIMIT_FILE_SIZE' ? 413 : 400, 'Choose one JPG, PNG or WebP photo, up to 2 MB.')
      if (!req.file || !getRequestAuth(req) || req.aborted) throw privateError(400, 'Photo upload was interrupted.')
      const type = await detectMedia(req.file.path)
      if (!['image/jpeg', 'image/png', 'image/webp'].includes(type?.mime)) throw privateError(415, 'Use a JPG, PNG or WebP photo.')
      if (!getRequestAuth(req) || req.aborted) throw privateError(401, 'Please sign in again.')
      const old = profilePhoto(id, id)
      const name = randomBytes(16).toString('hex') + '.' + type.ext
      const destination = join(profileDirectory, name)
      await rename(req.file.path, destination)
      cleanup = destination
      if (!getRequestAuth(req)) throw privateError(401, 'Please sign in again.')
      const user = updateProfile(id, { avatar: { name, mime: type.mime } })
      cleanup = null
      if (old?.name) await unlink(join(profileDirectory, old.name)).catch(() => {})
      publishProfile(id)
      res.json({ ok: true, user: browserUser(user) })
    } catch (failure) { next(failure) }
    finally { if (cleanup) await unlink(cleanup).catch(() => {}); profileBusy.delete(id) }
  })() })
})
app.post('/api/profile/photo/remove', requireAppRequest, requireAuth, limitPrivateRequests('profile-photo', 10), async (req, res) => {
  const id = req.auth.user.id
  if (profileBusy.has(id)) throw privateError(409, 'Another profile update is in progress.')
  const old = profilePhoto(id, id)
  const user = updateProfile(id, { avatar: null })
  if (old?.name) await unlink(join(profileDirectory, old.name)).catch(() => {})
  publishProfile(id)
  res.json({ ok: true, user: browserUser(user) })
})
app.get('/api/profile/photo/:userId', requireAuth, requestLimit('profile-read',240), (req, res) => {
  const photo = profilePhoto(req.params.userId, req.auth.user.id)
  if (!photo?.name || !/^[a-f0-9]{32}\.(jpg|png|webp)$/.test(photo.name)) throw privateError(404, 'Photo not found.')
  res.set({ 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Type': photo.mime })
  res.sendFile(photo.name, { root: profileDirectory })
})

app.get('/api/friends', requireAuth, limitPrivateRequests('friends', 120), (req, res) => {
  res.json({ ok: true, ...friendState(req.auth.user.id) })
})
app.post('/api/friends/request', requireAppRequest, requireAuth, limitPrivateRequests('friend-request', 10), (req, res) => {
  let otherId
  try { otherId = requestFriend(req.auth.user.id, req.body || {}) }
  catch (error) { throw privateError(400, error.message) }
  publishFriends([req.auth.user.id, otherId])
  notifyPush(otherId,'friend','friend:'+req.auth.user.id)
  res.json({ ok: true, ...friendState(req.auth.user.id) })
})
app.post('/api/friends/respond', requireAppRequest, requireAuth, limitPrivateRequests('friend-response', 30), (req, res) => {
  const { otherUserId, action } = req.body || {}
  if (typeof otherUserId !== 'string' || otherUserId.length > 80 || !['accept', 'decline', 'cancel'].includes(action)) {
    throw privateError(400, 'Invalid friend request action.')
  }
  try { respondFriend(req.auth.user.id, otherUserId, action) }
  catch (error) { throw privateError(400, error.message) }
  groupCalls.revalidate()
  publishFriends([req.auth.user.id, otherUserId])
  res.json({ ok: true, ...friendState(req.auth.user.id) })
})
app.post('/api/private/conversations/:conversationId/receipts', requireAppRequest, requireAuth,
  limitPrivateRequests('receipts', 240), requireConversation, (req, res) => {
    const { ids, read = false } = req.body || {}
    if (!Array.isArray(ids) || ids.length > 100 || ids.some(id => typeof id !== 'string' || id.length > 80) || typeof read !== 'boolean') {
      throw privateError(400, 'Invalid message receipt.')
    }
    const messages = acknowledgeMessages(req.conversation.id, req.auth.user.id, ids, read)
    if (messages.length) {
      for (const userId of [req.conversation.userA, req.conversation.userB]) {
        io.to(`user:${userId}`).emit('private:receipts', { conversationId: req.conversation.id, messages })
      }
    }
    publishNotifications(req.auth.user.id)
    res.json({ ok: true, messages })
  })

app.get(
  '/api/private/users',
  requireAuth,
  limitPrivateRequests('users', 120),
  (req, res) => {
    res.json({
      ok: true,
      users: searchOtherUsers({
        userId: req.auth.user.id,
        query: req.query.q,
      }),
    })
  },
)

app.get(
  '/api/private/conversations',
  requireAuth,
  limitPrivateRequests('list', 120),
  (req, res) => {
    res.json({
      ok: true,
      conversations: listConversations({
        userId: req.auth.user.id,
      }),
    })
  },
)

app.post(
  '/api/private/conversations',
  requireAppRequest,
  requireAuth,
  limitPrivateRequests('create', 30),
  (req, res) => {
    const otherUserId = req.body?.otherUserId

    if (
      typeof otherUserId !== 'string' ||
      !getUser(otherUserId) ||
      otherUserId === req.auth.user.id
    ) {
      throw privateError(
        400,
        'Choose another person to chat with.',
      )
    }

    if (!areFriends(req.auth.user.id, otherUserId)) throw privateError(403, 'Accept a friend request before chatting.')

    const conversation = getOrCreateConversation(
      req.auth.user.id,
      otherUserId,
    )

    res.json({
      ok: true,
      conversation: getConversationSummary(
        conversation.id,
        req.auth.user.id,
      ),
    })
  },
)

app.get(
  '/api/private/conversations/:conversationId/messages',
  requireAuth,
  limitPrivateRequests('history', 120),
  requireConversation,
  (req, res) => {
    const beforeId = req.query.beforeId

    if (
      beforeId !== undefined &&
      (
        typeof beforeId !== 'string' ||
        beforeId.length > 80
      )
    ) {
      throw privateError(400, 'Invalid message cursor.')
    }

    let messages

    try {
      messages = listMessages({
        conversationId: req.conversation.id,
        userId: req.auth.user.id,
        beforeId: beforeId || null,
        limit: 51,
      })
    } catch (error) {
      if (error.message === 'Message cursor not found.') {
        throw privateError(400, 'Invalid message cursor.')
      }

      throw error
    }

    const hasMore = messages.length > 50

    if (hasMore) messages.shift()

    res.json({
      ok: true,
      messages,
      hasMore,
      nextBeforeId: hasMore ? messages[0].id : null,
    })
  },
)

app.post(
  '/api/private/conversations/:conversationId/messages',
  requireAppRequest,
  requireAuth,
  limitPrivateRequests('message', 60),
  requireConversation,
  (req, res) => {
    const { clientId, text, replyTo } = messageFields(req.body)

    if (!text) {
      throw privateError(400, 'Write a message first.')
    }

    const existing = findMessageByClientId(
      req.auth.user.id,
      clientId,
    )

    if (
      existing &&
      existing.conversationId !== req.conversation.id
    ) {
      throw privateError(
        409,
        'This message identifier has already been used.',
      )
    }

    const result = createMessage({
      conversationId: req.conversation.id,
      senderId: req.auth.user.id,
      clientId,
      text,
      replyTo,
    })

    if (result.created) {
      publishPrivateMessage(result.message)
    }

    res.status(result.created ? 201 : 200).json({
      ok: true,
      message: result.message,
    })
  },
)

app.post(
  '/api/private/conversations/:conversationId/attachments',
  requireAppRequest,
  requireAuth,
  limitPrivateRequests('upload', 10),
  requireConversation,
  (req, res, next) => {
    const userId = req.auth.user.id

    if (
      activeUploads.has(userId) ||
      activeUploads.size >= 3
    ) {
      next(
        privateError(
          429,
          'Another upload is in progress. Please wait.',
        ),
      )
      return
    }

    if (
      storedBytes +
        (activeUploads.size + 1) * MAX_UPLOAD_BYTES >
      PRIVATE_STORAGE_LIMIT
    ) {
      next(
        privateError(
          507,
          'The media storage is full. Contact the app owner.',
        ),
      )
      return
    }

    activeUploads.add(userId)

    privateUpload(req, res, (uploadError) => {
      void (async () => {
        let cleanupPath = req.file?.path

        try {
          if (uploadError) {
            if (uploadError.code === 'LIMIT_FILE_SIZE') {
              throw privateError(
                413,
                'Files can be up to 50 MB.',
              )
            }

            throw privateError(
              400,
              'Upload failed. Send one file at a time.',
            )
          }

          if (req.aborted || !getRequestAuth(req)) {
            throw privateError(401, 'Please sign in again.')
          }

          if (!req.file || req.file.size < 1) {
            throw privateError(400, 'Choose a file first.')
          }

          const { clientId, text, replyTo } = messageFields(req.body)

          const existing = findMessageByClientId(
            userId,
            clientId,
          )

          if (existing) {
            if (
              existing.conversationId !== req.conversation.id
            ) {
              throw privateError(
                409,
                'This message identifier has already been used.',
              )
            }

            res.json({
              ok: true,
              message: existing,
            })
            return
          }

          const type = await detectMedia(req.file.path)

          const media = mediaDetails(
            type,
            req.file.mimetype,
          )

          if (req.file.size > media.maximum) {
            throw privateError(
              413,
              media.kind === 'image'
                ? 'Photos can be up to 10 MB.'
                : 'Audio files can be up to 20 MB.',
            )
          }

          if (!getRequestAuth(req)) {
            throw privateError(401, 'Please sign in again.')
          }

          const storageName =
            `${randomBytes(16).toString('hex')}.${type.ext}`

          const destination = join(
            uploadsDirectory,
            storageName,
          )

          await rename(req.file.path, destination)
          cleanupPath = destination

          if (!getRequestAuth(req)) {
            throw privateError(401, 'Please sign in again.')
          }

          const originalName =
            req.file.originalname
              .replace(/[\\/\u0000-\u001f\u007f]/g, '_')
              .slice(0, 180) ||
            `attachment.${type.ext}`

          const result = createMessage({
            conversationId: req.conversation.id,
            senderId: userId,
            clientId,
            kind: media.kind,
            text,
            replyTo,
            attachment: {
              storageName,
              originalName,
              mimeType: media.mimeType,
              size: req.file.size,
            },
          })

          if (result.created) {
            storedBytes += req.file.size
            cleanupPath = null
            publishPrivateMessage(result.message)
          }

          res.status(result.created ? 201 : 200).json({
            ok: true,
            message: result.message,
          })
        } catch (error) {
          next(error)
        } finally {
          if (cleanupPath) {
            try {
              await unlink(cleanupPath)
            } catch (error) {
              if (error.code !== 'ENOENT') {
                console.error(
                  'Upload cleanup failed:',
                  error.code || error.name,
                )
              }
            }
          }

          activeUploads.delete(userId)
        }
      })()
    })
  },
)

app.get(
  '/api/private/media/:messageId',
  requireAuth,
  requestLimit('media-read',240),
  async (req, res, next) => {
    const media = getMediaForUser(
      req.params.messageId,
      req.auth.user.id,
    )

    if (
      !media ||
      !/^[a-f0-9]{32}\.[a-z0-9]{1,10}$/.test(media.storageName)
    ) {
      next(privateError(404, 'Media not found.'))
      return
    }

    let servedPath = join(uploadsDirectory, media.storageName)
    let servedType = media.mimeType
    if (req.query.format !== undefined) {
      if (req.query.format !== 'mp3' || !media.mimeType.startsWith('audio/')) {
        next(privateError(400, 'Invalid audio format request.'))
        return
      }
      if (media.mimeType !== 'audio/mpeg') {
        servedPath = await compatibleAudio(uploadsDirectory, media.storageName)
      }
      // Recheck the session and friendship after asynchronous conversion.
      if (!getRequestAuth(req)) { next(privateError(401, 'Please sign in to continue.')); return }
      if (!getMediaForUser(req.params.messageId, req.auth.user.id)) {
        next(privateError(404, 'Media not found.'))
        return
      }
      servedType = 'audio/mpeg'
    }
    res.setHeader('Content-Type', servedType)
    res.setHeader('Content-Disposition', 'inline')
    res.setHeader(
      'Cross-Origin-Resource-Policy',
      'same-origin',
    )

    res.sendFile(
      relative(uploadsDirectory, servedPath),
      {
        root: uploadsDirectory,
        dotfiles: req.query.format === 'mp3' ? 'allow' : 'deny',
        cacheControl: false,
        acceptRanges: true,
      },
      (error) => {
        if (!error) return

        if (res.headersSent) {
          next(error)
          return
        }

        if (
          error.status === 404 ||
          error.code === 'ENOENT'
        ) {
          next(privateError(404, 'Media not found.'))
        } else if (error.status === 416) {
          res.status(416).end()
        } else {
          next(error)
        }
      },
    )
  },
)

io.use((socket, next) => {
  const auth = getRequestAuth(socket.request)

  if (!auth) {
    next(new Error('Sign in before joining a room.'))
    return
  }

  if ([...io.sockets.sockets.values()].filter(peer => peer.data.auth?.user.id === auth.user.id).length >= 8) {
    next(new Error('Too many open connections. Close an unused tab.'))
    return
  }
  socket.data.auth = auth
  next()
})

const groupCalls = installGroups({app,io,requireAuth,requireAppRequest,limitPrivateRequests,getCallIceServers})
installSpaces({app,requireAuth,requireAppRequest,limitPrivateRequests})

function publishRoom(code) {
  const room = rooms.get(code)

  if (!room) return

  io.to(`call:${code}`).emit('room:update', {
    code,
    participants: room.members.size,
    name: room.name || null, savedId: room.savedId || null,
  })
}

function publishCallHistory(room) {
  for (const id of room.members) {
    const userId = io.sockets.sockets.get(id)?.data.auth?.user.id
    if (userId) io.to(`user:${userId}`).emit('calls:changed')
  }
}

function endCall(code) {
  const room = rooms.get(code)

  if (!room) return
  if (!room.callId) {
    if (room.historyId) { updateCall(room.historyId, 'failed'); room.historyId = null; publishCallHistory(room) }
    return
  }

  const callId = room.callId
  room.callId = null
  if(room.historyId) { updateCall(room.historyId,room.connected?.size === 2 ? 'ended' : 'failed'); room.historyId=null; publishCallHistory(room) }
  room.connected=new Set()

  io.to(`call:${code}`).emit('call:ended', { callId })
}

function beginCall(code) {
  const room = rooms.get(code)

  if (
    !room ||
    room.callId ||
    room.members.size !== 2 ||
    room.ready.size !== 2
  ) {
    return
  }

  const callId = randomBytes(12).toString('hex')
  const iceServers = getCallIceServers(callId)
  const ids = [...room.members].map(id => io.sockets.sockets.get(id)?.data.auth?.user.id)
  if (ids.every(Boolean) && ids[0] !== ids[1]) {
    const historyId = room.historyId || callId
    recordCall(historyId, ids[0], ids[1])
    room.historyId = historyId
  }

  room.callId = callId
  room.connected = new Set()
  if (room.historyId) publishCallHistory(room)
  io.to(`call:${code}`).emit('call:begin', {
    callId,
    initiator: [...room.members][0],
    iceServers,
  })
}

function resetChatState(socket) {
  socket.data.chatIds = new Map()
  socket.data.chatTimes = []
}

function leaveRoom(socket) {
  for (const [id, invite] of callInvites) {
    if (invite.socketId === socket.id) finishInvite(id, 'cancelled')
  }
  const code = socket.data.roomCode

  if (!code) return

  const room = rooms.get(code)

  endCall(code)

  socket.leave(`call:${code}`)
  socket.data.roomCode = null
  resetChatState(socket)

  if (!room) return

  room.ready.delete(socket.id)
  room.members.delete(socket.id)

  if (room.members.size === 0) {
    rooms.delete(code)
  } else {
    publishRoom(code)
  }
}

io.on('connection', (socket) => {
  // No per-connection identifiers are logged in production.
  if (process.env.NODE_ENV !== 'production') console.log(`Browser connected: ${socket.id}`)

  resetChatState(socket)

  const auth = socket.data.auth

  if (auth) {
    socket.join(`user:${auth.user.id}`)
    socket.join(`session:${auth.tokenHash}`)
    publishNotifications(auth.user.id)
    setTimeout(checkMeetingReminders,0).unref()
  }

  socket.use((packet, next) => {
    if (!getRequestAuth(socket.request)) {
      socket.disconnect(true)
      return
    }

    const event = packet[0]
    if (['room:create','room:join','friend:call-invite','friend:call-answer','call:ready'].includes(event) && [...io.sockets.sockets.values()].some(peer=>peer.data.auth?.user.id===auth.user.id&&peer.data.groupCallId)) {
      const reply=packet.at(-1); if(typeof reply==='function')reply({ok:false,error:'Leave your group call first.'}); return
    }
    let result = securityRates.take('socket-packets:'+auth.user.id,240,10000)
    if (result.allowed && ['room:create','room:join','friend:call-invite'].includes(event)) result = securityRates.take('room-actions:'+auth.user.id,30,60000)
    if (!result.allowed) {
      const reply = packet.at(-1)
      if (typeof reply === 'function') reply({ok:false,error:'Too many actions. Please wait a moment.'})
      return
    }
    next()
  })

  function watchRoom(reply, mutate = false) {
    const room = rooms.get(socket.data.roomCode)
    if (room?.savedId && !savedRoomForUser(room.savedId,auth.user.id)) { reply({ok:false,error:'Room access was removed.'}); return null }
    if (!room?.members.has(socket.id)) { reply({ ok: false, error: 'Join a room before using Watch together.' }); return null }
    if (mutate) {
      const now = Date.now()
      const rate = socket.data.watchRate
      if (!rate || now - rate.start > 10000) socket.data.watchRate = { start: now, count: 0 }
      if (++socket.data.watchRate.count > 30) { reply({ ok: false, error: 'Please slow down the player controls.' }); return null }
    }
    return room
  }
  function watchSnapshot(room) {
    return { state: room.watch || emptyWatch(), serverNow: Date.now() }
  }
  socket.on('watch:get', reply => {
    if (typeof reply !== 'function') return
    const room = watchRoom(reply)
    if (room) reply({ ok: true, ...watchSnapshot(room) })
  })
  socket.on('watch:load', (url, reply) => {
    if (typeof reply !== 'function') return
    const room = watchRoom(reply, true)
    if (!room) return
    try {
      room.watch = { ...(room.watch || emptyWatch()), currentId: null, source: parseWatchURL(url), position: 0, playing: false, updatedAt: Date.now(), version: (room.watch?.version || 0) + 1 }
      if (room.savedId) saveRoomWatch(room.savedId,room.watch)
      const snapshot = watchSnapshot(room)
      io.to(`call:${socket.data.roomCode}`).emit('watch:state', snapshot)
      reply({ ok: true, ...snapshot })
    } catch (error) { reply({ ok: false, error: error.message }) }
  })
  socket.on('watch:command', (input, reply) => {
    if (typeof reply !== 'function') return
    const room = watchRoom(reply, true)
    if (!room) return
    if (input?.version !== room.watch?.version) { reply({ ok: false, error: 'The player changed. Try your action again.', ...watchSnapshot(room) }); return }
    try {
      room.watch = updateWatch(room.watch, input.action, input.position)
      if (room.savedId) saveRoomWatch(room.savedId,room.watch)
      const snapshot = watchSnapshot(room)
      io.to(`call:${socket.data.roomCode}`).emit('watch:state', snapshot)
      reply({ ok: true, ...snapshot })
    } catch (error) { reply({ ok: false, error: error.message }) }
  })

  socket.on('watch:queue', (input, reply) => {
    if (typeof reply !== 'function') return
    const room = watchRoom(reply, true)
    if (!room) return
    if (input?.version !== (room.watch?.version || 0)) { reply({ ok: false, error: 'The queue changed. Try your action again.', ...watchSnapshot(room) }); return }
    try {
      room.watch = updateQueue(room.watch, input)
      if (room.savedId) saveRoomWatch(room.savedId,room.watch)
      const snapshot = watchSnapshot(room)
      io.to(`call:${socket.data.roomCode}`).emit('watch:state', snapshot)
      reply({ ok: true, ...snapshot })
    } catch (error) { reply({ ok: false, error: error.message, ...watchSnapshot(room) }) }
  })

  socket.on('private:typing', data=>{
    if(typeof data?.conversationId!=='string'||typeof data.active!=='boolean'||!securityRates.take('typing:'+socket.data.auth.user.id,30,60000).allowed)return
    const conversation=getConversation(data.conversationId,socket.data.auth.user.id)
    if(!conversation)return
    const other=conversation.userA===socket.data.auth.user.id?conversation.userB:conversation.userA
    io.to(`user:${other}`).emit('private:typing',{conversationId:conversation.id,userId:socket.data.auth.user.id,active:data.active})
  })
  socket.on('call:connected',data=>{
    const room=rooms.get(socket.data.roomCode)
    if(data?.callId!==room?.callId||!room?.callId||!room.members.has(socket.id))return
    const previousSize=room.connected.size
    room.connected.add(socket.id)
    if(previousSize<2&&room.connected.size===2&&room.historyId) { updateCall(room.historyId,'connected'); publishCallHistory(room) }
  })
  for(const invite of callInvites.values())if(invite.toId===socket.data.auth.user.id&&invite.expiresAt>Date.now()&&areFriends(invite.fromId,invite.toId))socket.emit('friend:call-incoming',{id:invite.id,from:getUser(invite.fromId),expiresAt:invite.expiresAt})
  socket.on('friend:call-invite', (otherId, reply) => {
    if (typeof reply !== 'function') return
    const fromId = socket.data.auth.user.id
    if (typeof otherId !== 'string' || !areFriends(fromId, otherId)) {
      reply({ ok: false, error: 'You can only invite an accepted friend.' }); return
    }
    const now = Date.now()
    if (now - (socket.data.lastInviteAt || 0) < 5000) {
      reply({ ok: false, error: 'Wait a few seconds before inviting again.' }); return
    }
    socket.data.lastInviteAt = now
    if (!io.sockets.adapter.rooms.get(`user:${otherId}`)?.size && !pushTargets(otherId).length) {
      reply({ ok: false, error: 'Your friend is offline. Ask them to open OurCall.' }); return
    }
    if ([...callInvites.values()].some(i => [i.fromId, i.toId].includes(fromId) || [i.fromId, i.toId].includes(otherId))) {
      reply({ ok: false, error: 'A call invitation is already pending.' }); return
    }
    let code = socket.data.roomCode
    let room = rooms.get(code)
    if (room?.savedId && !savedRoomForUser(room.savedId,otherId)) { reply({ok:false,error:'This friend is not invited to the saved room.'}); return }
    if (room && room.members.size !== 1) {
      reply({ ok: false, error: 'Leave your current call before inviting a friend.' }); return
    }
    if (!room) {
      do { code = randomBytes(6).toString('hex').toUpperCase() } while (rooms.has(code) || savedRoomByCode(code))
      room = { members: new Set([socket.id]), ready: new Set(), callId: null }
      rooms.set(code, room)
      socket.data.roomCode = code
      resetChatState(socket)
      socket.join(`call:${code}`)
    }
    // Reserve the second place for the invited account.
    room.invitedUserId = otherId
    const id = randomBytes(16).toString('hex')
    const invite = { id, fromId, toId: otherId, socketId: socket.id, code, expiresAt: now + 60000 }
    invite.timer = setTimeout(() => {
      if (rooms.get(code) === room) delete room.invitedUserId
      finishInvite(id, 'expired')
    }, 60000)
    invite.timer.unref()
    callInvites.set(id, invite)
    recordCall(id,fromId,otherId)
    notifyPush(otherId,'call','call:'+id,60)
    io.to(`user:${otherId}`).emit('friend:call-incoming', { id, from: getUser(fromId), expiresAt: invite.expiresAt })
    reply({ ok: true, id, code, participants: 1 })
    publishRoom(code)
  })
  socket.on('friend:call-answer', (input, reply) => {
    if (typeof reply !== 'function') return
    const invite = callInvites.get(input?.id)
    const userId = socket.data.auth.user.id
    if (!invite || invite.toId !== userId || invite.expiresAt <= Date.now()) {
      reply({ ok: false, error: 'This invitation has expired or was cancelled.' }); return
    }
    const room = rooms.get(invite.code)
    if (input.accept === false) {
      if (room) delete room.invitedUserId
      finishInvite(invite.id, 'declined')
      reply({ ok: true }); return
    }
    if (input.accept !== true || socket.data.roomCode || socket.data.groupCallId || !room || room.members.size !== 1 || !room.members.has(invite.socketId) || !areFriends(invite.fromId, userId)) {
      reply({ ok: false, error: 'Leave your current room first, or ask for a new invitation.' }); return
    }
    room.members.add(socket.id)
    delete room.invitedUserId
    socket.data.roomCode = invite.code
    resetChatState(socket)
    socket.join(`call:${invite.code}`)
    finishInvite(invite.id, 'accepted')
    reply({ ok: true, code: invite.code, participants: 2 })
    publishRoom(invite.code)
  })
  socket.on('friend:call-cancel', (id, reply) => {
    const invite = callInvites.get(id)
    if (invite?.fromId === socket.data.auth.user.id) {
      const room = rooms.get(invite.code)
      if (room) delete room.invitedUserId
      finishInvite(id, 'cancelled')
    }
    if (typeof reply === 'function') reply({ ok: true })
  })

  socket.on('room:create', (reply) => {
    if (typeof reply !== 'function') return

    if (socket.data.roomCode || socket.data.groupCallId) {
      reply({
        ok: false,
        error: 'Leave your current room first.',
      })
      return
    }

    let code

    do {
      code = randomBytes(6).toString('hex').toUpperCase()
    } while (rooms.has(code) || savedRoomByCode(code))

    rooms.set(code, {
      members: new Set([socket.id]),
      ready: new Set(),
      callId: null,
    })

    socket.data.roomCode = code
    resetChatState(socket)
    socket.join(`call:${code}`)

    reply({
      ok: true,
      code,
      participants: 1,
    })

    publishRoom(code)
  })

  socket.on('room:join', (input, reply) => {
    if (typeof reply !== 'function') return

    if (socket.data.roomCode || socket.data.groupCallId) {
      reply({
        ok: false,
        error: 'Leave your current room first.',
      })
      return
    }

    const code =
      typeof input === 'string'
        ? input.trim().toUpperCase()
        : ''

    if (!/^[A-F0-9]{12}$/.test(code)) {
      reply({
        ok: false,
        error: 'Enter the full 12-character room code.',
      })
      return
    }

    const saved = savedRoomByCode(code)
    if (saved && !savedRoomForUser(saved.id,auth.user.id)) { reply({ok:false,error:'This private room is unavailable.'}); return }
    if (saved && !rooms.has(code)) {
      let watch = emptyWatch()
      try { if (saved.watch_json) watch = { ...JSON.parse(saved.watch_json), playing:false, position:0, updatedAt:Date.now(),version:0 } } catch { /* Recover room without damaged saved playback. */ }
      rooms.set(code,{members:new Set(),ready:new Set(),callId:null,savedId:saved.id,name:saved.name,watch})
    }
    const room = rooms.get(code)

    if (!room) {
      reply({
        ok: false,
        error: 'Room not found. Check the code or create a new room.',
      })
      return
    }

    if (room.invitedUserId) {
      reply({ ok: false, error: 'This room is reserved. Accept your friend’s invitation.' }); return
    }

    if (saved && [...room.members].some(id => io.sockets.sockets.get(id)?.data.auth.user.id === auth.user.id)) { reply({ok:false,error:'You already joined this room on another device.'}); return }
    if (room.members.size >= 2) {
      reply({
        ok: false,
        error: 'This room is full. Only two people can join.',
      })
      return
    }

    if ([...room.members].some(id => isBlocked(auth.user.id, io.sockets.sockets.get(id)?.data.auth.user.id))) {
      reply({ ok: false, error: 'This room is unavailable.' }); return
    }
    room.members.add(socket.id)
    socket.data.roomCode = code
    resetChatState(socket)
    socket.join(`call:${code}`)

    reply({
      ok: true,
      code,
      participants: room.members.size, name: room.name || null, savedId: room.savedId || null,
    })

    publishRoom(code)
  })

  socket.on('room:leave', (reply) => {
    leaveRoom(socket)

    if (typeof reply === 'function') {
      reply({ ok: true })
    }
  })

  socket.on('room:chat', (data, reply) => {
    if (typeof reply !== 'function') return

    const code = socket.data.roomCode
    const room = rooms.get(code)

    if (
      !room ||
      data?.code !== code ||
      !room.members.has(socket.id)
    ) {
      reply({
        ok: false,
        error: 'Join a room before sending a message.',
      })
      return
    }

    if (
      typeof data.text !== 'string' ||
      data.text.length > CHAT_MAX_LENGTH
    ) {
      reply({
        ok: false,
        error: 'Messages can contain up to 1,000 characters.',
      })
      return
    }

    const text = data.text.trim()

    if (!text) {
      reply({
        ok: false,
        error: 'Write a message first.',
      })
      return
    }

    if (
      typeof data.clientId !== 'string' ||
      !/^[a-zA-Z0-9_-]{1,80}$/.test(data.clientId)
    ) {
      reply({
        ok: false,
        error: 'Invalid message. Please try again.',
      })
      return
    }

    const previousId = socket.data.chatIds.get(data.clientId)

    if (previousId) {
      reply({
        ok: true,
        messageId: previousId,
      })
      return
    }

    const now = Date.now()

    socket.data.chatTimes = socket.data.chatTimes.filter(
      (sentAt) => now - sentAt < CHAT_RATE_WINDOW,
    )

    if (socket.data.chatTimes.length >= CHAT_RATE_LIMIT) {
      reply({
        ok: false,
        error: 'You’re sending messages quickly. Wait a moment.',
      })
      return
    }

    const message = {
      id: randomBytes(16).toString('hex'),
      code,
      senderId: socket.id,
      text,
      sentAt: now,
    }

    socket.data.chatTimes.push(now)
    socket.data.chatIds.set(data.clientId, message.id)

    if (socket.data.chatIds.size > CHAT_DEDUP_LIMIT) {
      const oldestKey = socket.data.chatIds.keys().next().value
      socket.data.chatIds.delete(oldestKey)
    }

    io.to(`call:${code}`).emit('room:message', message)

    reply({
      ok: true,
      messageId: message.id,
    })
  })

  socket.on('call:ready', (data, reply) => {
    if (typeof reply !== 'function') return

    const code = socket.data.roomCode
    const room = rooms.get(code)

    if (
      !room ||
      data?.code !== code ||
      !room.members.has(socket.id)
    ) {
      reply({
        ok: false,
        error: 'Join a room before starting a call.',
      })
      return
    }

    room.ready.add(socket.id)

    try {
      beginCall(code)
    } catch (error) {
      room.ready.delete(socket.id)
      console.error('Call start failed:', error.code || error.name)
      reply({ ok: false, error: 'Could not start the call. Please try again.' })
      return
    }
    reply({ ok: true })
  })

  socket.on('call:stop', (data) => {
    const code = socket.data.roomCode
    const room = rooms.get(code)

    if (
      !room ||
      data?.code !== code ||
      !room.members.has(socket.id)
    ) {
      return
    }

    room.ready.delete(socket.id)
    endCall(code)
  })

  socket.on('call:ice', (data, reply) => {
    if (typeof reply !== 'function') return
    const room = rooms.get(socket.data.roomCode)
    if (!room?.callId || data?.callId !== room.callId ||
        !room.members.has(socket.id) || !room.ready.has(socket.id)) {
      reply({ok:false,error:'Call unavailable.'}); return
    }
    if (!securityRates.take('call-ice:' + socket.id, 6, 60000).allowed) {
      reply({ok:false,error:'Please wait before retrying.'}); return
    }
    reply({ok:true,iceServers:getCallIceServers(room.callId)})
  })

  socket.on('call:recover', (data) => {
    const code = socket.data.roomCode
    const room = rooms.get(code)
    if (!room?.callId || data?.callId !== room.callId ||
        !room.members.has(socket.id) || !room.ready.has(socket.id)) return
    if (!securityRates.take('call-recovery:' + socket.id, 6, 60000).allowed) return
    socket.to(`call:${code}`).emit('call:recover', { callId: room.callId })
  })

  socket.on('call:signal', (data) => {
    const code = socket.data.roomCode
    const room = rooms.get(code)

    if (
      !room ||
      !room.callId ||
      data?.callId !== room.callId ||
      !room.members.has(socket.id) ||
      !room.ready.has(socket.id)
    ) {
      return
    }

    const description = data.description
    const candidate = data.candidate

    if (description) {
      if (
        !['offer', 'answer'].includes(description.type) ||
        typeof description.sdp !== 'string' ||
        description.sdp.length > 100000
      ) {
        return
      }

      socket.to(`call:${code}`).emit('call:signal', {
        callId: room.callId,
        description: {
          type: description.type,
          sdp: description.sdp,
        },
      })
    } else if (
      candidate &&
      typeof candidate.candidate === 'string' &&
      candidate.candidate.length < 10000 &&
      (candidate.sdpMid === null || candidate.sdpMid === undefined || (typeof candidate.sdpMid === 'string' && candidate.sdpMid.length <= 256)) &&
      (candidate.sdpMLineIndex === null || candidate.sdpMLineIndex === undefined || (Number.isInteger(candidate.sdpMLineIndex) && candidate.sdpMLineIndex >= 0 && candidate.sdpMLineIndex <= 65535)) &&
      (candidate.usernameFragment === undefined || candidate.usernameFragment === null || (typeof candidate.usernameFragment === 'string' && candidate.usernameFragment.length <= 256))
    ) {
      socket.to(`call:${code}`).emit('call:signal', {
        callId: room.callId,
        candidate: { candidate: candidate.candidate, sdpMid: candidate.sdpMid ?? null, sdpMLineIndex: candidate.sdpMLineIndex ?? null, usernameFragment: candidate.usernameFragment ?? undefined },
      })
    }
  })

  socket.on('disconnecting', () => {
    leaveRoom(socket)
  })

  socket.on('disconnect', () => {
    if (process.env.NODE_ENV !== 'production') console.log(`Browser disconnected: ${socket.id}`)
  })
})

const cleanupTimer = setInterval(() => {
  const now = Date.now()

  for (const [key, value] of authAttempts) {
    if (value.expiresAt <= now) {
      authAttempts.delete(key)
    }
  }


  deleteExpiredSessions()
  deleteExpiredAccountTokens()

  for (const [userId, expiresAt] of mailCooldowns) {
    if (expiresAt <= now) {
      mailCooldowns.delete(userId)
    }
  }

  for (const socket of io.sockets.sockets.values()) {
    if (
      socket.data.auth &&
      !getRequestAuth(socket.request)
    ) {
      socket.disconnect(true)
    }
  }
}, 60000)

cleanupTimer.unref()

app.use('/api', (req, res) => {
  res.status(404).json({
    ok: false,
    error: 'API endpoint not found.',
  })
})

app.use((error, req, res, next) => {
  if (res.headersSent) {
    next(error)
    return
  }

  if (error.privateChat) {
    res.status(error.status).json({
      ok: false,
      error: error.message,
    })
    return
  }

  if (error.type === 'entity.too.large') {
    res.status(413).json({
      ok: false,
      error: 'The request is too large.',
    })
    return
  }

  if (error.type === 'entity.parse.failed') {
    res.status(400).json({
      ok: false,
      error: 'Invalid request data.',
    })
    return
  }

  console.error(
    'Request failed:',
    error.code || error.name,
  )

  res.status(500).json({
    ok: false,
    error: 'Something went wrong. Please try again.',
  })
})

httpServer.listen(port, '127.0.0.1', () => {
  console.log(
    `OurCall server is running at http://127.0.0.1:${httpServer.address().port}`,
  )
  console.log(
    turn ? 'Call connection: STUN and TURN enabled.' : 'Call connection: STUN only.',
  )
  console.log(
    'Room chat enabled; no saved message history.',
  )
  console.log(
    'Accounts, email verification and password recovery enabled.',
  )
  console.log(
    'Private chat enabled: saved messages, photos, videos and audio.',
  )
  console.log(
    'Registration code saved in server/data/registration-code.txt',
  )
})