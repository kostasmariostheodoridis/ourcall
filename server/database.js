import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, chmodSync } from 'node:fs'
import { randomUUID, randomBytes } from 'node:crypto'
import { fileURLToPath } from 'node:url'

const dataDirectory = fileURLToPath(
  new URL('./data/', import.meta.url),
)

mkdirSync(dataDirectory, { recursive: true, mode: 0o700 })
chmodSync(dataDirectory, 0o700)

const databasePath = fileURLToPath(
  new URL('./data/ourcall.sqlite', import.meta.url),
)

const db = new DatabaseSync(databasePath)
chmodSync(databasePath, 0o600)

db.exec(`
  PRAGMA foreign_keys = ON;
  PRAGMA journal_mode = WAL;
  PRAGMA busy_timeout = 5000;

  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    display_name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    created_at INTEGER NOT NULL
  ) STRICT;

  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  ) STRICT;

  CREATE INDEX IF NOT EXISTS sessions_by_user
    ON sessions(user_id);

  CREATE INDEX IF NOT EXISTS sessions_by_expiry
    ON sessions(expires_at);

  CREATE TABLE IF NOT EXISTS conversations (
    id TEXT PRIMARY KEY,
    user_a TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    user_b TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    UNIQUE(user_a, user_b),
    CHECK(user_a < user_b)
  ) STRICT;

  CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL
      REFERENCES conversations(id) ON DELETE CASCADE,
    sender_id TEXT NOT NULL
      REFERENCES users(id) ON DELETE CASCADE,
    client_id TEXT NOT NULL,
    kind TEXT NOT NULL
      CHECK(kind IN ('text', 'image', 'video', 'audio')),
    text TEXT NOT NULL DEFAULT '',
    storage_name TEXT UNIQUE,
    original_name TEXT,
    mime_type TEXT,
    byte_size INTEGER,
    created_at INTEGER NOT NULL,

    UNIQUE(sender_id, client_id),

    CHECK(length(text) <= 4000),

    CHECK(
      (
        kind = 'text'
        AND length(trim(text)) > 0
        AND storage_name IS NULL
        AND original_name IS NULL
        AND mime_type IS NULL
        AND byte_size IS NULL
      )
      OR
      (
        kind IN ('image', 'video', 'audio')
        AND storage_name IS NOT NULL
        AND original_name IS NOT NULL
        AND mime_type IS NOT NULL
        AND byte_size > 0
      )
    )
  ) STRICT;

  CREATE INDEX IF NOT EXISTS messages_by_conversation
    ON messages(conversation_id, created_at, id);

  CREATE TRIGGER IF NOT EXISTS validate_message_sender
  BEFORE INSERT ON messages
  WHEN NOT EXISTS (
    SELECT 1
    FROM conversations
    WHERE id = NEW.conversation_id
      AND (
        user_a = NEW.sender_id
        OR user_b = NEW.sender_id
      )
  )
  BEGIN
    SELECT RAISE(ABORT, 'Sender is not in this conversation');
  END;
`)

// Upgrade existing databases without recreating accounts.
transaction(() => {
  const columns = new Set(
    db.prepare('PRAGMA table_info(users)')
      .all()
      .map((column) => column.name),
  )

  if (!columns.has('email')) {
    db.exec('ALTER TABLE users ADD COLUMN email TEXT COLLATE NOCASE')
  }

  if (!columns.has('email_verified_at')) {
    db.exec('ALTER TABLE users ADD COLUMN email_verified_at INTEGER')
  }

  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS users_by_email
      ON users(email COLLATE NOCASE)
      WHERE email IS NOT NULL;

    CREATE TABLE IF NOT EXISTS account_tokens (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      purpose TEXT NOT NULL
        CHECK(purpose IN ('verify-email', 'reset-password')),
      email TEXT NOT NULL COLLATE NOCASE,
      password_hash_at_issue TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      UNIQUE(user_id, purpose)
    ) STRICT;

    CREATE INDEX IF NOT EXISTS account_tokens_by_expiry
      ON account_tokens(expires_at);
  `)
})

function publicUser(row) {
  if (!row) return null

  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    createdAt: row.created_at,
    avatarURL: row.avatar_name ? `/api/profile/photo/${row.id}?v=${row.avatar_name}` : null,
  }
}

function publicConversation(row) {
  if (!row) return null

  return {
    id: row.id,
    userA: row.user_a,
    userB: row.user_b,
    createdAt: row.created_at,
  }
}

// Additive migration: existing accounts, messages and attachments stay intact.
transaction(() => {
  db.exec(`
    CREATE TABLE IF NOT EXISTS friendships (
      user_a TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      user_b TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      requester TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      status TEXT NOT NULL CHECK(status IN ('pending', 'accepted')),
      created_at INTEGER NOT NULL,
      PRIMARY KEY(user_a, user_b), CHECK(user_a < user_b),
      CHECK(requester = user_a OR requester = user_b)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS friend_codes (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      code TEXT NOT NULL UNIQUE
    ) STRICT;
  `)
  const columns = new Set(db.prepare('PRAGMA table_info(messages)').all().map(c => c.name))
  for (const column of ['delivered_at', 'read_at']) {
    if (!columns.has(column)) db.exec(`ALTER TABLE messages ADD COLUMN ${column} INTEGER`)
  }
})

transaction(() => {
  db.exec(`CREATE TABLE IF NOT EXISTS blocks (
    owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    other_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY(owner_id, other_id), CHECK(owner_id != other_id)
  ) STRICT;`)
  const users = new Set(db.prepare('PRAGMA table_info(users)').all().map(c => c.name))
  for (const column of ['avatar_name', 'avatar_mime']) {
    if (!users.has(column)) db.exec(`ALTER TABLE users ADD COLUMN ${column} TEXT`)
  }
  const messages = new Set(db.prepare('PRAGMA table_info(messages)').all().map(c => c.name))
  if (!messages.has('reply_to')) db.exec('ALTER TABLE messages ADD COLUMN reply_to TEXT REFERENCES messages(id) ON DELETE SET NULL')
})

export function isBlocked(a, b) {
  return !!db.prepare('SELECT 1 FROM blocks WHERE (owner_id = ? AND other_id = ?) OR (owner_id = ? AND other_id = ?)').get(a, b, b, a)
}

export function manageFriend(userId, otherId, action) {
  if (userId === otherId || !getUser(otherId)) throw new Error('Person not found.')
  const [a, b] = [userId, otherId].sort()
  transaction(() => {
    if (action === 'unblock') {
      db.prepare('DELETE FROM blocks WHERE owner_id = ? AND other_id = ?').run(userId, otherId)
      return
    }
    if (action === 'block') db.prepare('INSERT OR IGNORE INTO blocks VALUES (?, ?)').run(userId, otherId)
    else if (action !== 'remove') throw new Error('Invalid action.')
    db.prepare('DELETE FROM friendships WHERE user_a = ? AND user_b = ?').run(a, b)
  })
}

export function notificationState(userId) {
  const conversations = db.prepare(`SELECT c.id FROM conversations c JOIN friendships f ON f.user_a = c.user_a AND f.user_b = c.user_b
    WHERE (c.user_a = ? OR c.user_b = ?) AND f.status = 'accepted'
    AND NOT EXISTS (SELECT 1 FROM blocks b WHERE (b.owner_id = c.user_a AND b.other_id = c.user_b) OR (b.owner_id = c.user_b AND b.other_id = c.user_a))`).all(userId, userId)
  const unread = {}
  for (const conversation of conversations) {
    const count = db.prepare('SELECT count(*) AS n FROM messages WHERE conversation_id = ? AND sender_id != ? AND read_at IS NULL AND deleted_at IS NULL').get(conversation.id, userId).n
    if (count) unread[conversation.id] = count
  }
  return { unread, messages: Object.values(unread).reduce((a, b) => a + b, 0), requests: friendState(userId).incoming.length }
}

export function updateProfile(userId, { displayName, avatar } = {}) {
  if (displayName !== undefined) {
    if (typeof displayName !== 'string' || !displayName.trim() || displayName.trim().length > 50) throw new Error('Display name must contain 1–50 characters.')
    db.prepare('UPDATE users SET display_name = ? WHERE id = ?').run(displayName.trim(), userId)
  }
  if (avatar !== undefined) db.prepare('UPDATE users SET avatar_name = ?, avatar_mime = ? WHERE id = ?').run(avatar?.name ?? null, avatar?.mime ?? null, userId)
  return getUser(userId)
}

export function profilePhoto(userId, viewerId) {
  if (viewerId !== userId && !areFriends(userId, viewerId)) return null
  return db.prepare('SELECT avatar_name AS name, avatar_mime AS mime FROM users WHERE id = ?').get(userId) ?? null
}

export function areFriends(a, b) {
  if (isBlocked(a, b)) return false
  const [first, second] = [a, b].sort()
  return !!db.prepare("SELECT 1 FROM friendships WHERE user_a = ? AND user_b = ? AND status = 'accepted'").get(first, second)
}

export function friendState(userId) {
  db.prepare('INSERT OR IGNORE INTO friend_codes(user_id, code) VALUES (?, ?)')
    .run(userId, randomBytes(12).toString('hex').toUpperCase())
  const rows = db.prepare(`SELECT f.*, u.* FROM friendships f JOIN users u
    ON u.id = CASE WHEN f.user_a = ? THEN f.user_b ELSE f.user_a END
    WHERE f.user_a = ? OR f.user_b = ? ORDER BY f.created_at DESC`).all(userId, userId, userId)
  return {
    code: db.prepare('SELECT code FROM friend_codes WHERE user_id = ?').get(userId).code,
    friends: rows.filter(r => r.status === 'accepted').map(publicUser),
    incoming: rows.filter(r => r.status === 'pending' && r.requester !== userId).map(publicUser),
    blocked: db.prepare('SELECT u.* FROM blocks b JOIN users u ON u.id = b.other_id WHERE b.owner_id = ? ORDER BY u.display_name').all(userId).map(publicUser),
    outgoing: rows.filter(r => r.status === 'pending' && r.requester === userId).map(publicUser),
  }
}

export function requestFriend(userId, { username, code }) {
  const row = typeof code === 'string' && /^[A-F0-9]{24}$/.test(code.toUpperCase())
    ? db.prepare('SELECT users.* FROM friend_codes JOIN users ON users.id = friend_codes.user_id WHERE code = ?').get(code.toUpperCase())
    : typeof username === 'string' && username.trim().length <= 40
      ? db.prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE').get(username.trim().replace(/^@/, '')) : null
  if (!row || row.id === userId || isBlocked(userId, row.id)) throw new Error('No matching person. Check the full username or friend code.')
  const [a, b] = [userId, row.id].sort()
  return transaction(() => {
    const existing = db.prepare('SELECT * FROM friendships WHERE user_a = ? AND user_b = ?').get(a, b)
    if (!existing) {
      const count = db.prepare("SELECT count(*) AS n FROM friendships WHERE requester = ? AND status = 'pending'").get(userId).n
      if (count >= 50) throw new Error('You have too many pending requests. Cancel one first.')
      db.prepare("INSERT INTO friendships VALUES (?, ?, ?, 'pending', ?)").run(a, b, userId, Date.now())
    }
    return row.id
  })
}

export function respondFriend(userId, otherId, action) {
  const [a, b] = [userId, otherId].sort()
  const row = db.prepare('SELECT * FROM friendships WHERE user_a = ? AND user_b = ?').get(a, b)
  if (!row || row.status !== 'pending' || isBlocked(userId, otherId)) throw new Error('Friend request not found.')
  if (action === 'accept' && row.requester !== userId) {
    db.prepare("UPDATE friendships SET status = 'accepted' WHERE user_a = ? AND user_b = ?").run(a, b)
  } else if ((action === 'decline' && row.requester !== userId) || (action === 'cancel' && row.requester === userId)) {
    db.prepare('DELETE FROM friendships WHERE user_a = ? AND user_b = ?').run(a, b)
  } else throw new Error('You cannot perform this action on this request.')
}

export function acknowledgeMessages(conversationId, userId, ids, read) {
  if (!getConversation(conversationId, userId)) throw new Error('Conversation not found.')
  return transaction(() => {
    const now = Date.now()
    const changed = []
    for (const id of new Set(ids)) {
      const row = db.prepare('SELECT * FROM messages WHERE id = ? AND conversation_id = ? AND sender_id != ?').get(id, conversationId, userId)
      if (!row) continue
      if (read ? row.read_at : row.delivered_at) { changed.push(publicMessage(row)); continue }
      db.prepare(`UPDATE messages SET delivered_at = COALESCE(delivered_at, ?),
        read_at = CASE WHEN ? THEN COALESCE(read_at, ?) ELSE read_at END WHERE id = ?`).run(now, read ? 1 : 0, now, id)
      changed.push(publicMessage(db.prepare('SELECT * FROM messages WHERE id = ?').get(id)))
    }
    return changed
  })
}

function publicMessage(row) {
  if (!row) return null

  return {
    id: row.id,
    conversationId: row.conversation_id,
    senderId: row.sender_id,
    clientId: row.client_id,
    kind: row.kind,
    text: row.deleted_at ? '' : row.text,
    editedAt: row.edited_at ?? null, deletedAt: row.deleted_at ?? null, revision: row.revision ?? 0,
    reactions: row.deleted_at ? [] : db.prepare('SELECT emoji, user_id AS userId FROM message_reactions WHERE message_id = ? ORDER BY emoji,user_id').all(row.id),
    sentAt: row.created_at,
    deliveredAt: row.delivered_at ?? null,
    readAt: row.read_at ?? null,
    reply: row.reply_to ? (() => {
      const original = db.prepare('SELECT id, sender_id, kind, text, original_name, deleted_at FROM messages WHERE id = ? AND conversation_id = ?').get(row.reply_to, row.conversation_id)
      return original ? { id: original.id, senderId: original.sender_id, kind: original.kind, text: original.deleted_at ? 'Message deleted' : original.text.slice(0, 300), name: original.deleted_at ? null : original.original_name, deletedAt: original.deleted_at } : null
    })() : null,
    attachment:
      row.deleted_at || row.kind === 'text'
        ? null
        : {
            name: row.original_name,
            mimeType: row.mime_type,
            size: row.byte_size,
            url: `/api/private/media/${row.id}`,
          },
  }
}

function transaction(operation) {
  db.exec('BEGIN IMMEDIATE')

  try {
    const result = operation()
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

export function countUsers() {
  return db.prepare(`
    SELECT COUNT(*) AS total FROM users
  `).get().total
}

export function createUser({
  username,
  displayName,
  passwordHash,
}) {
  const id = randomUUID()
  const createdAt = Date.now()

  db.prepare(`
    INSERT INTO users (
      id, username, display_name, password_hash, created_at
    )
    VALUES (?, ?, ?, ?, ?)
  `).run(id, username, displayName, passwordHash, createdAt)

  return getUser(id)
}

export function getUser(id) {
  const row = db.prepare(`
    SELECT id, username, display_name, created_at, avatar_name
    FROM users
    WHERE id = ?
  `).get(id)

  return publicUser(row)
}

export function getUserForLogin(identifier) {
  const row = db.prepare(`
    SELECT *
    FROM users
    WHERE username = ? COLLATE NOCASE
      OR (
        email = ? COLLATE NOCASE
        AND email_verified_at IS NOT NULL
      )
  `).get(identifier, identifier)

  if (!row) return null

  return {
    ...publicUser(row),
    passwordHash: row.password_hash,
  }
}

export function searchOtherUsers({ userId, query = '' }) {
  const search = typeof query === 'string' ? query.trim().toLowerCase().slice(0, 100) : ''
  return friendState(userId).friends.filter(u => !search || u.username.toLowerCase().includes(search) || u.displayName.toLowerCase().includes(search))
}

const conversationSummaryQuery = `
  SELECT
    conversations.*,
    peer.id AS peer_id,
    peer.username AS peer_username,
    peer.display_name AS peer_display_name,
    peer.created_at AS peer_created_at,
    peer.avatar_name AS peer_avatar_name,
    latest.id AS last_message_id,
    latest.sender_id AS last_sender_id,
    latest.client_id AS last_client_id,
    latest.kind AS last_kind,
    latest.text AS last_text,
    latest.storage_name AS last_storage_name,
    latest.original_name AS last_original_name,
    latest.mime_type AS last_mime_type,
    latest.byte_size AS last_byte_size,
    latest.delivered_at AS last_delivered_at,
    latest.read_at AS last_read_at, latest.edited_at AS last_edited_at, latest.deleted_at AS last_deleted_at, latest.revision AS last_revision,
    latest.created_at AS last_message_at
  FROM conversations
  JOIN users AS peer ON peer.id = CASE
    WHEN conversations.user_a = ? THEN conversations.user_b
    ELSE conversations.user_a
  END
  LEFT JOIN messages AS latest ON latest.id = (
    SELECT id
    FROM messages
    WHERE conversation_id = conversations.id
    ORDER BY created_at DESC, id DESC
    LIMIT 1
  )
  WHERE (conversations.user_a = ? OR conversations.user_b = ?)
    AND EXISTS (SELECT 1 FROM friendships f WHERE f.user_a = conversations.user_a
      AND f.user_b = conversations.user_b AND f.status = 'accepted')
    AND NOT EXISTS (SELECT 1 FROM blocks b WHERE
      (b.owner_id = conversations.user_a AND b.other_id = conversations.user_b) OR
      (b.owner_id = conversations.user_b AND b.other_id = conversations.user_a))
`

function publicConversationSummary(row) {
  if (!row) return null

  return {
    ...publicConversation(row),
    otherUser: publicUser({
      id: row.peer_id,
      username: row.peer_username,
      display_name: row.peer_display_name,
      created_at: row.peer_created_at,
      avatar_name: row.peer_avatar_name,
    }),
    updatedAt: row.last_message_at ?? row.created_at,
    lastMessage: row.last_message_id
      ? publicMessage({
          id: row.last_message_id,
          conversation_id: row.id,
          sender_id: row.last_sender_id,
          client_id: row.last_client_id,
          kind: row.last_kind,
          text: row.last_text,
          storage_name: row.last_storage_name,
          original_name: row.last_original_name,
          mime_type: row.last_mime_type,
          byte_size: row.last_byte_size,
          created_at: row.last_message_at,
          delivered_at: row.last_delivered_at,
          read_at: row.last_read_at, edited_at: row.last_edited_at, deleted_at: row.last_deleted_at, revision: row.last_revision,
        })
      : null,
  }
}

export function listConversations({ userId, limit = 100 }) {
  const pageSize = Number.isInteger(limit)
    ? Math.max(1, Math.min(limit, 100))
    : 100

  return db.prepare(`
    ${conversationSummaryQuery}
    ORDER BY
      COALESCE(latest.created_at, conversations.created_at) DESC,
      conversations.id DESC
    LIMIT ?
  `).all(userId, userId, userId, pageSize).map(publicConversationSummary)
}

export function getConversationSummary(conversationId, userId) {
  const row = db.prepare(`
    ${conversationSummaryQuery}
      AND conversations.id = ?
  `).get(userId, userId, userId, conversationId)

  return publicConversationSummary(row)
}

export function createSession({
  tokenHash,
  userId,
  expiresAt,
}) {
  db.prepare(`
    INSERT INTO sessions (
      token_hash, user_id, created_at, expires_at
    )
    VALUES (?, ?, ?, ?)
  `).run(tokenHash, userId, Date.now(), expiresAt)
}

export function getSessionUser(tokenHash) {
  const row = db.prepare(`
    SELECT
      users.id,
      users.username,
      users.display_name,
      users.created_at,
      users.avatar_name
    FROM sessions
    JOIN users ON users.id = sessions.user_id
    WHERE sessions.token_hash = ?
      AND sessions.expires_at > ?
  `).get(tokenHash, Date.now())

  return publicUser(row)
}

export function deleteSession(tokenHash) {
  db.prepare(`
    DELETE FROM sessions WHERE token_hash = ?
  `).run(tokenHash)
}

export function deleteExpiredSessions() {
  db.prepare(`
    DELETE FROM sessions WHERE expires_at <= ?
  `).run(Date.now())
}

export function getConversation(id, userId) {
  const row = db.prepare(`
    SELECT *
    FROM conversations
    WHERE id = ?
      AND (user_a = ? OR user_b = ?)
  `).get(id, userId, userId)

  return row && areFriends(row.user_a, row.user_b) ? publicConversation(row) : null
}

export function getOrCreateConversation(userId, otherUserId) {
  if (!areFriends(userId, otherUserId)) throw new Error('Accept a friend request before chatting.')
  if (userId === otherUserId) {
    throw new Error('Choose another person to chat with.')
  }

  const [userA, userB] = [userId, otherUserId].sort()

  return transaction(() => {
    if (!getUser(userId) || !getUser(otherUserId)) {
      throw new Error('User not found.')
    }

    db.prepare(`
      INSERT INTO conversations (
        id, user_a, user_b, created_at
      )
      VALUES (?, ?, ?, ?)
      ON CONFLICT(user_a, user_b) DO NOTHING
    `).run(randomUUID(), userA, userB, Date.now())

    const row = db.prepare(`
      SELECT *
      FROM conversations
      WHERE user_a = ? AND user_b = ?
    `).get(userA, userB)

    return publicConversation(row)
  })
}

export function listMessages({
  conversationId,
  userId,
  beforeId = null,
  limit = 50,
}) {
  if (!getConversation(conversationId, userId)) {
    throw new Error('Conversation not found.')
  }

  const pageSize = Number.isInteger(limit)
    ? Math.max(1, Math.min(limit, 100))
    : 50

  let rows

  if (beforeId) {
    const cursor = db.prepare(`
      SELECT id, created_at
      FROM messages
      WHERE id = ? AND conversation_id = ?
    `).get(beforeId, conversationId)

    if (!cursor) {
      throw new Error('Message cursor not found.')
    }

    rows = db.prepare(`
      SELECT *
      FROM messages
      WHERE conversation_id = ?
        AND (
          created_at < ?
          OR (created_at = ? AND id < ?)
        )
      ORDER BY created_at DESC, id DESC
      LIMIT ?
    `).all(
      conversationId,
      cursor.created_at,
      cursor.created_at,
      cursor.id,
      pageSize,
    )
  } else {
    rows = db.prepare(`
      SELECT *
      FROM messages
      WHERE conversation_id = ?
      ORDER BY created_at DESC, id DESC
      LIMIT ?
    `).all(conversationId, pageSize)
  }

  return rows.reverse().map(publicMessage)
}

export function findMessageByClientId(senderId, clientId) {
  const row = db.prepare(`
    SELECT *
    FROM messages
    WHERE sender_id = ? AND client_id = ?
  `).get(senderId, clientId)

  return publicMessage(row)
}

export function createMessage({
  conversationId,
  senderId,
  clientId,
  kind = 'text',
  text = '',
  attachment = null,
  replyTo = null,
}) {
  return transaction(() => {
    if (!getConversation(conversationId, senderId)) {
      throw new Error('Conversation not found.')
    }

    const existing = findMessageByClientId(senderId, clientId)

    if (existing) {
      if (existing.conversationId !== conversationId) {
        throw new Error('Message identifier already used.')
      }

      return { message: existing, created: false }
    }

    if (replyTo !== null && (typeof replyTo !== 'string' || !db.prepare('SELECT 1 FROM messages WHERE id = ? AND conversation_id = ?').get(replyTo, conversationId))) {
      throw Object.assign(new Error('Reply message not found in this conversation.'), { privateChat: true, status: 400 })
    }
    const id = randomUUID()
    const createdAt = Date.now()

    db.prepare(`
      INSERT INTO messages (
        id,
        conversation_id,
        sender_id,
        client_id,
        kind,
        text,
        storage_name,
        original_name,
        mime_type,
        byte_size,
        created_at, reply_to
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      conversationId,
      senderId,
      clientId,
      kind,
      text,
      attachment?.storageName ?? null,
      attachment?.originalName ?? null,
      attachment?.mimeType ?? null,
      attachment?.size ?? null,
      createdAt,
      replyTo,
    )

    const row = db.prepare(`
      SELECT * FROM messages WHERE id = ?
    `).get(id)

    return { message: publicMessage(row), created: true }
  })
}

export function getMediaForUser(messageId, userId) {
  const row = db.prepare(`
    SELECT
      messages.storage_name,
      messages.original_name,
      messages.mime_type,
      messages.byte_size
    FROM messages
    JOIN conversations
      ON conversations.id = messages.conversation_id
    WHERE messages.id = ?
      AND messages.kind != 'text' AND messages.deleted_at IS NULL
      AND EXISTS (SELECT 1 FROM friendships f WHERE f.user_a = conversations.user_a
        AND f.user_b = conversations.user_b AND f.status = 'accepted')
    AND NOT EXISTS (SELECT 1 FROM blocks b WHERE
      (b.owner_id = conversations.user_a AND b.other_id = conversations.user_b) OR
      (b.owner_id = conversations.user_b AND b.other_id = conversations.user_a))
      AND (
        conversations.user_a = ?
        OR conversations.user_b = ?
      )
  `).get(messageId, userId, userId)

  if (!row) return null

  return {
    storageName: row.storage_name,
    originalName: row.original_name,
    mimeType: row.mime_type,
    size: row.byte_size,
  }
}

// Email details are separate from public chat profiles.
export function getAccountEmail(userId) {
  const row = db.prepare(`
    SELECT email, email_verified_at
    FROM users
    WHERE id = ?
  `).get(userId)

  if (!row) return null

  return {
    email: row.email ?? null,
    verified: row.email_verified_at !== null,
  }
}

export function isEmailInUse(email, exceptUserId = '') {
  return Boolean(db.prepare(`
    SELECT 1
    FROM users
    WHERE email = ? COLLATE NOCASE
      AND id != ?
  `).get(email, exceptUserId))
}

export function getUserForRecovery(email) {
  const row = db.prepare(`
    SELECT *
    FROM users
    WHERE email = ? COLLATE NOCASE
      AND email_verified_at IS NOT NULL
  `).get(email)

  if (!row) return null

  return { ...publicUser(row), email: row.email }
}

export function createAccountToken({
  tokenHash,
  userId,
  purpose,
  email,
  expiresAt,
}) {
  const normalizedEmail = typeof email === 'string'
    ? email.trim().toLowerCase()
    : ''

  if (
    !/^[a-f0-9]{64}$/.test(tokenHash) ||
    !['verify-email', 'reset-password'].includes(purpose) ||
    !normalizedEmail ||
    normalizedEmail.length > 254 ||
    !Number.isSafeInteger(expiresAt) ||
    expiresAt <= Date.now()
  ) {
    throw new Error('Invalid account token.')
  }

  return transaction(() => {
    const user = db.prepare(`
      SELECT * FROM users WHERE id = ?
    `).get(userId)

    if (!user) throw new Error('User not found.')

    if (purpose === 'reset-password') {
      if (
        user.email_verified_at === null ||
        user.email?.toLowerCase() !== normalizedEmail
      ) {
        throw new Error('A verified email is required.')
      }
    } else if (isEmailInUse(normalizedEmail, userId)) {
      throw new Error('This email is already linked to another account.')
    }

    db.prepare(`
      DELETE FROM account_tokens
      WHERE user_id = ? AND purpose = ?
    `).run(userId, purpose)

    db.prepare(`
      INSERT INTO account_tokens (
        token_hash,
        user_id,
        purpose,
        email,
        password_hash_at_issue,
        created_at,
        expires_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      tokenHash,
      userId,
      purpose,
      normalizedEmail,
      user.password_hash,
      Date.now(),
      expiresAt,
    )
  })
}

export function deleteAccountToken(tokenHash) {
  db.prepare(`
    DELETE FROM account_tokens WHERE token_hash = ?
  `).run(tokenHash)
}

export function verifyAccountEmail(tokenHash) {
  return transaction(() => {
    const token = db.prepare(`
      SELECT account_tokens.*, users.password_hash
      FROM account_tokens
      JOIN users ON users.id = account_tokens.user_id
      WHERE token_hash = ?
        AND purpose = 'verify-email'
        AND expires_at > ?
    `).get(tokenHash, Date.now())

    if (!token || token.password_hash_at_issue !== token.password_hash) {
      return null
    }

    if (isEmailInUse(token.email, token.user_id)) {
      throw new Error('This email is already linked to another account.')
    }

    db.prepare(`
      UPDATE users
      SET email = ?, email_verified_at = ?
      WHERE id = ?
    `).run(token.email, Date.now(), token.user_id)

    // An email change invalidates previous recovery links.
    db.prepare(`
      DELETE FROM account_tokens WHERE user_id = ?
    `).run(token.user_id)

    return { userId: token.user_id, email: token.email }
  })
}

export function resetAccountPassword({ tokenHash, passwordHash }) {
  if (
    typeof passwordHash !== 'string' ||
    !passwordHash.startsWith('scrypt$')
  ) {
    throw new Error('Invalid password hash.')
  }

  return transaction(() => {
    const token = db.prepare(`
      SELECT
        account_tokens.*,
        users.password_hash,
        users.email AS current_email,
        users.email_verified_at
      FROM account_tokens
      JOIN users ON users.id = account_tokens.user_id
      WHERE token_hash = ?
        AND purpose = 'reset-password'
        AND expires_at > ?
    `).get(tokenHash, Date.now())

    if (
      !token ||
      token.password_hash_at_issue !== token.password_hash ||
      token.email_verified_at === null ||
      token.current_email?.toLowerCase() !== token.email.toLowerCase()
    ) {
      return null
    }

    db.prepare(`
      UPDATE users SET password_hash = ? WHERE id = ?
    `).run(passwordHash, token.user_id)

    db.prepare(`
      DELETE FROM sessions WHERE user_id = ?
    `).run(token.user_id)

    db.prepare(`
      DELETE FROM account_tokens WHERE user_id = ?
    `).run(token.user_id)

    return { userId: token.user_id }
  })
}

export function deleteExpiredAccountTokens() {
  db.prepare(`
    DELETE FROM account_tokens WHERE expires_at <= ?
  `).run(Date.now())
}

deleteExpiredSessions()
deleteExpiredAccountTokens()
// Named two-person rooms and meetings survive process restarts.
db.exec(`
  CREATE TABLE IF NOT EXISTS saved_rooms (
    id TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE, owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    friend_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, name TEXT NOT NULL,
    watch_json TEXT, created_at INTEGER NOT NULL, CHECK(owner_id != friend_id)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS room_meetings (
    id TEXT PRIMARY KEY, room_id TEXT NOT NULL REFERENCES saved_rooms(id) ON DELETE CASCADE,
    creator_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title TEXT NOT NULL, starts_at INTEGER NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('pending','accepted','declined','cancelled')), created_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS meetings_by_time ON room_meetings(starts_at);
  CREATE TABLE IF NOT EXISTS meeting_reminders (
    meeting_id TEXT NOT NULL REFERENCES room_meetings(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY(meeting_id,user_id)
  ) STRICT;
`)
export function savedRoomByCode(code) {
  return db.prepare('SELECT * FROM saved_rooms WHERE code = ?').get(code) || null
}
export function savedRoomForUser(id, userId) {
  const row = db.prepare('SELECT * FROM saved_rooms WHERE id = ?').get(id)
  if (!row || ![row.owner_id, row.friend_id].includes(userId) || !areFriends(row.owner_id, row.friend_id)) return null
  return row
}
function publicSavedRoom(row, userId) {
  return { id: row.id, code: row.code, name: row.name, owned: row.owner_id === userId,
    friend: getUser(row.owner_id === userId ? row.friend_id : row.owner_id) }
}
export function listSavedRooms(userId) {
  return db.prepare('SELECT * FROM saved_rooms WHERE owner_id = ? OR friend_id = ? ORDER BY created_at DESC').all(userId,userId)
    .filter(row => areFriends(row.owner_id,row.friend_id)).map(row => publicSavedRoom(row,userId))
}
export function createSavedRoom(userId, { friendId, name } = {}) {
  if (typeof friendId !== 'string' || !areFriends(userId,friendId)) throw new Error('Choose an accepted friend.')
  if (typeof name !== 'string' || !name.trim() || name.trim().length > 60) throw new Error('Room names contain 1–60 characters.')
  if (db.prepare('SELECT count(*) AS n FROM saved_rooms WHERE owner_id = ?').get(userId).n >= 20) throw new Error('You can own up to 20 rooms.')
  const id = randomUUID(), code = randomBytes(6).toString('hex').toUpperCase()
  db.prepare('INSERT INTO saved_rooms VALUES (?,?,?,?,?,?,?)').run(id,code,userId,friendId,name.trim(),null,Date.now())
  return publicSavedRoom(savedRoomForUser(id,userId),userId)
}
export function deleteSavedRoom(userId, id) {
  const row = savedRoomForUser(id,userId)
  if (!row || row.owner_id !== userId) throw new Error('Only the room owner can delete it.')
  db.prepare('DELETE FROM saved_rooms WHERE id = ?').run(id)
  return row
}
export function revokeSavedRooms(a,b) {
  const rows = db.prepare('SELECT * FROM saved_rooms WHERE (owner_id = ? AND friend_id = ?) OR (owner_id = ? AND friend_id = ?)').all(a,b,b,a)
  db.prepare('DELETE FROM saved_rooms WHERE (owner_id = ? AND friend_id = ?) OR (owner_id = ? AND friend_id = ?)').run(a,b,b,a)
  return rows
}
export function saveRoomWatch(id, state) {
  const paused = { ...state, playing: false, position: 0, updatedAt: Date.now(), version: 0 }
  db.prepare('UPDATE saved_rooms SET watch_json = ? WHERE id = ?').run(JSON.stringify(paused),id)
}
export function createMeeting(userId, { roomId, title, startsAt } = {}, now = Date.now()) {
  if (!savedRoomForUser(roomId,userId)) throw new Error('Room unavailable.')
  if (typeof title !== 'string' || !title.trim() || title.trim().length > 100) throw new Error('Use a meeting title up to 100 characters.')
  if (!Number.isSafeInteger(startsAt) || startsAt < now + 60000 || startsAt > now + 90*86400000) throw new Error('Choose a time between one minute and 90 days from now.')
  if (db.prepare("SELECT count(*) AS n FROM room_meetings WHERE creator_id = ? AND starts_at > ? AND status IN ('pending','accepted')").get(userId,now).n >= 50) throw new Error('You can schedule up to 50 upcoming invitations.')
  const id = randomUUID()
  db.prepare('INSERT INTO room_meetings VALUES (?,?,?,?,?,?,?)').run(id,roomId,userId,title.trim(),startsAt,'pending',now)
  return id
}
export function listMeetings(userId, now = Date.now()) {
  return db.prepare(`SELECT m.*, r.code, r.name, r.owner_id, r.friend_id FROM room_meetings m JOIN saved_rooms r ON r.id = m.room_id
    WHERE (r.owner_id = ? OR r.friend_id = ?) AND m.starts_at > ? ORDER BY m.starts_at LIMIT 100`).all(userId,userId,now-86400000)
    .filter(row => areFriends(row.owner_id,row.friend_id)).map(row => ({ id:row.id, roomId:row.room_id, code:row.code, roomName:row.name,
      title:row.title, startsAt:row.starts_at, status:row.status, createdByMe:row.creator_id === userId, from:getUser(row.creator_id) }))
}
export function respondMeeting(userId, id, action) {
  const row = db.prepare('SELECT * FROM room_meetings WHERE id = ?').get(id)
  if (!row || !savedRoomForUser(row.room_id,userId)) throw new Error('Invitation unavailable.')
  if (action === 'cancel') {
    if (row.creator_id !== userId || !['pending','accepted'].includes(row.status)) throw new Error('Only the organizer can cancel an active invitation.')
  } else if (!['accept','decline'].includes(action) || row.creator_id === userId || row.status !== 'pending' || row.starts_at < Date.now()-3600000) throw new Error('This invitation cannot be answered.')
  db.prepare('UPDATE room_meetings SET status = ? WHERE id = ?').run({accept:'accepted',decline:'declined',cancel:'cancelled'}[action],id)
  return savedRoomForUser(row.room_id,userId)
}
export function dueMeetingReminders(userId, now = Date.now()) {
  return listMeetings(userId,now).filter(row => row.status === 'accepted' && row.startsAt <= now + 300000 && row.startsAt >= now - 3600000
    && !db.prepare('SELECT 1 FROM meeting_reminders WHERE meeting_id = ? AND user_id = ?').get(row.id,userId))
}
export function markMeetingReminder(userId,id) {
  if (listMeetings(userId).some(row => row.id === id)) db.prepare('INSERT OR IGNORE INTO meeting_reminders VALUES (?,?)').run(id,userId)
}

// Upgrade after a successful legacy login without changing the password or
// invalidating other devices. Compare the old hash to prevent reset races.
export function upgradePasswordHash(userId, previousHash, nextHash) {
  return transaction(() => {
    if (db.prepare('UPDATE users SET password_hash = ? WHERE id = ? AND password_hash = ?').run(nextHash,userId,previousHash).changes !== 1) return false
    // A hash-cost upgrade does not change the password; preserve valid email links.
    db.prepare('UPDATE account_tokens SET password_hash_at_issue = ? WHERE user_id = ? AND password_hash_at_issue = ?').run(nextHash,userId,previousHash)
    return true
  })
}

// Additive migrations; existing messages/accounts remain intact.
transaction(() => {
  const columns = new Set(db.prepare('PRAGMA table_info(messages)').all().map(row => row.name))
  for (const [name, definition] of [['edited_at','INTEGER'],['deleted_at','INTEGER'],['revision','INTEGER NOT NULL DEFAULT 0']])
    if (!columns.has(name)) db.exec(`ALTER TABLE messages ADD COLUMN ${name} ${definition}`)
  db.exec(`
    CREATE TABLE IF NOT EXISTS message_reactions (message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, emoji TEXT NOT NULL, PRIMARY KEY(message_id,user_id,emoji)) STRICT;
    CREATE TABLE IF NOT EXISTS user_preferences (user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, settings TEXT NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS push_subscriptions (endpoint TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      session_hash TEXT NOT NULL REFERENCES sessions(token_hash) ON DELETE CASCADE, subscription TEXT NOT NULL, created_at INTEGER NOT NULL) STRICT;
    CREATE INDEX IF NOT EXISTS push_by_user ON push_subscriptions(user_id);
    CREATE TABLE IF NOT EXISTS call_history (id TEXT PRIMARY KEY, caller_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      recipient_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, status TEXT NOT NULL, created_at INTEGER NOT NULL,
      connected_at INTEGER, ended_at INTEGER) STRICT;
    CREATE INDEX IF NOT EXISTS calls_by_caller ON call_history(caller_id,created_at);
    CREATE INDEX IF NOT EXISTS calls_by_recipient ON call_history(recipient_id,created_at);
  `)
  // A previous server process may have stopped mid-call.
  db.prepare("UPDATE call_history SET status = CASE WHEN connected_at IS NULL THEN 'interrupted' ELSE 'ended' END, ended_at = ? WHERE ended_at IS NULL").run(Date.now())
})
export const REACTION_EMOJI = ['👍','❤️','😂','😮','😢','🎉']
export function changeMessage(userId, conversationId, id, input) {
  return transaction(() => {
    if (!getConversation(conversationId,userId)) throw new Error('Conversation not found.')
    const row = db.prepare('SELECT * FROM messages WHERE id = ? AND conversation_id = ?').get(id,conversationId)
    if (!row) throw new Error('Message not found.')
    let storageName = null
    if (input.action === 'react') {
      if (row.deleted_at || !REACTION_EMOJI.includes(input.emoji) || typeof input.active !== 'boolean') throw new Error('Invalid reaction.')
      if (input.active) db.prepare('INSERT OR IGNORE INTO message_reactions VALUES (?,?,?)').run(id,userId,input.emoji)
      else db.prepare('DELETE FROM message_reactions WHERE message_id = ? AND user_id = ? AND emoji = ?').run(id,userId,input.emoji)
      db.prepare('UPDATE messages SET revision = revision + 1 WHERE id = ?').run(id)
    } else {
      if (row.sender_id !== userId) throw new Error('Only the sender can change this message.')
      if (input.action === 'delete') {
        if (!row.deleted_at) {
          storageName = row.storage_name
          db.prepare("UPDATE messages SET text = '[deleted]', deleted_at = ?, revision = revision + 1 WHERE id = ?").run(Date.now(),id)
          db.prepare('DELETE FROM message_reactions WHERE message_id = ?').run(id)
        }
      } else if (input.action === 'edit') {
        if (row.deleted_at || typeof input.text !== 'string' || !input.text.trim() || input.text.length > 4000 || !Number.isInteger(input.revision) || input.revision !== row.revision) throw new Error('Message changed. Refresh before editing again.')
        db.prepare('UPDATE messages SET text = ?, edited_at = ?, revision = revision + 1 WHERE id = ?').run(input.text.trim(),Date.now(),id)
      } else throw new Error('Invalid message action.')
    }
    const message = publicMessage(db.prepare('SELECT * FROM messages WHERE id = ?').get(id))
    const replies = db.prepare('SELECT * FROM messages WHERE conversation_id = ? AND reply_to = ?').all(conversationId,id).map(publicMessage)
    return { message, replies, storageName }
  })
}
export const DEFAULT_PREFERENCES = { language:'en', textSize:'normal', sounds:true, dnd:false }
export function userPreferences(userId) {
  const row = db.prepare('SELECT settings FROM user_preferences WHERE user_id = ?').get(userId)
  return row ? { ...DEFAULT_PREFERENCES, ...JSON.parse(row.settings) } : { ...DEFAULT_PREFERENCES }
}
export function savePreferences(userId, input) {
  if (!input || !['en','el'].includes(input.language) || !['normal','large'].includes(input.textSize) || typeof input.sounds !== 'boolean' || typeof input.dnd !== 'boolean') throw new Error('Invalid preferences.')
  const settings = {language:input.language,textSize:input.textSize,sounds:input.sounds,dnd:input.dnd}
  db.prepare('INSERT INTO user_preferences VALUES (?,?) ON CONFLICT(user_id) DO UPDATE SET settings=excluded.settings').run(userId,JSON.stringify(settings))
  return settings
}
export function savePush(userId,sessionHash,subscription) {
  const old=db.prepare('SELECT user_id FROM push_subscriptions WHERE endpoint=?').get(subscription.endpoint)
  if (old && old.user_id !== userId) throw new Error('This device has notifications for another account. Disable them there first.')
  if (!old && db.prepare('SELECT count(*) AS n FROM push_subscriptions WHERE user_id = ?').get(userId).n >= 8) throw new Error('Eight notification devices are already registered.')
  db.prepare('INSERT INTO push_subscriptions VALUES (?,?,?,?,?) ON CONFLICT(endpoint) DO UPDATE SET session_hash=excluded.session_hash,subscription=excluded.subscription').run(subscription.endpoint,userId,sessionHash,JSON.stringify(subscription),Date.now())
}
export function removePush(userId,endpoint) { db.prepare('DELETE FROM push_subscriptions WHERE user_id=? AND endpoint=?').run(userId,endpoint) }
export function pushTargets(userId) { return db.prepare('SELECT endpoint,subscription FROM push_subscriptions p JOIN sessions s ON s.token_hash=p.session_hash WHERE p.user_id=? AND s.expires_at>?').all(userId,Date.now()).map(row=>({...row,subscription:JSON.parse(row.subscription)})) }
export function recordCall(id,caller,recipient) {
  if (caller===recipient) return
  db.prepare("INSERT OR IGNORE INTO call_history VALUES (?,?,?,'ringing',?,NULL,NULL)").run(id,caller,recipient,Date.now())
}
export function updateCall(id,status) {
  if (!['answered','connected','ended','missed','declined','cancelled','failed','interrupted'].includes(status)) throw new Error('Invalid call status.')
  const now=Date.now()
  if (status==='connected') db.prepare("UPDATE call_history SET status='connected',connected_at=COALESCE(connected_at,?) WHERE id=? AND ended_at IS NULL").run(now,id)
  else if (status==='answered') db.prepare("UPDATE call_history SET status='answered' WHERE id=? AND ended_at IS NULL").run(id)
  else db.prepare('UPDATE call_history SET status=?,ended_at=COALESCE(ended_at,?) WHERE id=? AND ended_at IS NULL').run(status,now,id)
}
export function callHistory(userId) {
  return db.prepare('SELECT * FROM call_history WHERE caller_id=? OR recipient_id=? ORDER BY created_at DESC,id DESC LIMIT 100').all(userId,userId).map(row => {
    const otherId=row.caller_id===userId?row.recipient_id:row.caller_id
    return {id:row.id,direction:row.caller_id===userId?'outgoing':'incoming',otherUser:getUser(otherId),canCall:areFriends(userId,otherId),status:row.status,createdAt:row.created_at,connectedAt:row.connected_at,endedAt:row.ended_at,duration:row.connected_at&&row.ended_at?Math.max(0,Math.floor((row.ended_at-row.connected_at)/1000)):0}
  })
}

// Private groups: membership is persistent; live media sessions are ephemeral.
db.exec(`
 CREATE TABLE IF NOT EXISTS call_groups (id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, name TEXT NOT NULL, created_at INTEGER NOT NULL) STRICT;
 CREATE TABLE IF NOT EXISTS call_group_members (group_id TEXT NOT NULL REFERENCES call_groups(id) ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, status TEXT NOT NULL CHECK(status IN ('pending','accepted')), PRIMARY KEY(group_id,user_id)) STRICT;
 CREATE INDEX IF NOT EXISTS group_members_by_user ON call_group_members(user_id,status);
`)
export function groupMemberIds(id) { return db.prepare('SELECT user_id FROM call_group_members WHERE group_id=?').all(id).map(r=>r.user_id) }
export function groupForUser(id,userId) {
 const group=db.prepare('SELECT g.*,m.status FROM call_groups g JOIN call_group_members m ON m.group_id=g.id WHERE g.id=? AND m.user_id=?').get(id,userId)
 if(!group)return null
 return {id:group.id,name:group.name,ownerId:group.owner_id,status:group.status,createdAt:group.created_at,members:db.prepare('SELECT user_id,status FROM call_group_members WHERE group_id=?').all(id).map(r=>({user:getUser(r.user_id),status:r.status}))}
}
export function listCallGroups(userId) { return db.prepare('SELECT group_id FROM call_group_members WHERE user_id=? ORDER BY rowid DESC').all(userId).map(r=>groupForUser(r.group_id,userId)) }
export function createCallGroup(userId,name) {
 return transaction(()=>{
  if(typeof name!=='string'||!name.trim()||name.trim().length>60)throw new Error('Choose a group name with 1–60 characters.')
  if(db.prepare('SELECT count(*) AS n FROM call_groups WHERE owner_id=?').get(userId).n>=20)throw new Error('You can own up to 20 groups.')
  const id=randomBytes(16).toString('hex')
  db.prepare('INSERT INTO call_groups VALUES (?,?,?,?)').run(id,userId,name.trim(),Date.now())
  db.prepare("INSERT INTO call_group_members VALUES (?,?,'accepted')").run(id,userId)
  return groupForUser(id,userId)
 })
}
export function manageCallGroup(userId,id,input) {
 return transaction(()=>{
  const group=groupForUser(id,userId)
  if(!group)throw new Error('This group is unavailable.')
  const action=input?.action,target=input?.userId
  if(action==='accept'||action==='decline'){
   if(group.status!=='pending')throw new Error('No pending invitation.')
   if(action==='accept'){
    if(isBlocked(userId,group.ownerId))throw new Error('This invitation is unavailable.')
    db.prepare("UPDATE call_group_members SET status='accepted' WHERE group_id=? AND user_id=?").run(id,userId)
   }else db.prepare('DELETE FROM call_group_members WHERE group_id=? AND user_id=?').run(id,userId)
  }else if(action==='leave'){
   if(group.ownerId===userId)throw new Error('The administrator must delete the group instead of leaving.')
   db.prepare('DELETE FROM call_group_members WHERE group_id=? AND user_id=?').run(id,userId)
  }else{
   if(group.ownerId!==userId)throw new Error('Only the group administrator can do this.')
   if(action==='delete')db.prepare('DELETE FROM call_groups WHERE id=?').run(id)
   else if(action==='invite'){
    if(typeof target!=='string'||target===userId||!areFriends(userId,target))throw new Error('Invite an accepted friend.')
    if(group.members.some(m=>m.user.id===target))throw new Error('This person already belongs to the group or has an invitation.')
    if(group.members.length>=4)throw new Error('This group supports four people, including pending invitations.')
    if(db.prepare('SELECT count(*) AS n FROM call_group_members WHERE user_id=?').get(target).n>=100)throw new Error('This person has reached the group limit.')
    if(group.members.some(m=>isBlocked(m.user.id,target)))throw new Error('This invitation is unavailable.')
    db.prepare("INSERT INTO call_group_members VALUES (?,?,'pending')").run(id,target)
   }else if(action==='remove'){
    if(typeof target!=='string'||target===userId||!group.members.some(m=>m.user.id===target))throw new Error('Choose another group member.')
    db.prepare('DELETE FROM call_group_members WHERE group_id=? AND user_id=?').run(id,target)
   }else throw new Error('Invalid group action.')
  }
  return groupForUser(id,userId)
 })
}
