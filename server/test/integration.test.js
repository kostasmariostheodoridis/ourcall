import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHmac, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { cp, mkdir, mkdtemp, readdir, readFile, rm, symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { io } from 'socket.io-client'
import { compatibleAudio } from '../audio-compat.js'
import { DEFAULT_LOCAL_ORIGIN, validateEnvironment } from '../security.js'

const serverDirectory = fileURLToPath(new URL('../', import.meta.url))

async function fixture() {
  const localDirectory = join(serverDirectory, '..', '.local-test')
  await mkdir(localDirectory, { recursive: true, mode: 0o700 })
  return mkdtemp(join(localDirectory, 'integration-'))
}

async function startServer(t, settings = {}) {
  const directory = await fixture()
  for (const entry of await readdir(serverDirectory, { withFileTypes: true })) {
    if (entry.isFile() && /\.(?:mjs|js)$/.test(entry.name)) {
      await cp(join(serverDirectory, entry.name), join(directory, entry.name))
    }
  }
  await cp(join(serverDirectory, 'package.json'), join(directory, 'package.json'))
  await symlink(join(serverDirectory, 'node_modules'), join(directory, 'node_modules'), 'dir')
  const child = spawn(process.execPath, ['index.js'], {
    cwd: directory,
    env: { NODE_ENV: 'test', PORT: '0', ...settings },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const finished = once(child, 'close')
  const clients = []
  t.after(async () => {
    for (const client of clients) client.disconnect()
    if (child.exitCode === null && child.signalCode === null) child.kill()
    try { await finished } finally { await rm(directory, { recursive: true, force: true }) }
  })

  let output = ''
  let errors = ''
  child.stderr.setEncoding('utf8').on('data', chunk => { errors += chunk })
  const address = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Backend startup timed out: ' + errors)), 6000)
    child.stdout.setEncoding('utf8').on('data', chunk => {
      output += chunk
      const result = output.match(/OurCall server is running at (http:\/\/127\.0\.0\.1:\d+)/)
      if (result) {
        clearTimeout(timer)
        resolve(result[1])
      }
    })
    finished.then(([code]) => {
      clearTimeout(timer)
      reject(new Error(`Backend exited with ${code}: ${errors}`))
    }, error => {
      clearTimeout(timer)
      reject(error)
    })
  })
  const registrationCode = (await readFile(join(directory, 'data', 'registration-code.txt'), 'utf8')).trim()
  const password = randomBytes(24).toString('hex')

  async function request(path, { status = 200, cookie, body, origin = DEFAULT_LOCAL_ORIGIN, appRequest = '1' } = {}) {
    const form = body instanceof FormData
    const response = await fetch(address + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        Origin: origin,
        'X-OurCall-Request': appRequest,
        ...(cookie ? { Cookie: cookie } : {}),
        ...(body !== undefined && !form ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body === undefined || form ? body : JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
    })
    assert.equal(response.status, status, path)
    return response
  }
  async function json(path, options) {
    return (await request(path, options)).json()
  }
  async function account(username) {
    const { user } = await json('/api/auth/register', {
      status: 201, body: { username, displayName: username, password, registrationCode },
    })
    const response = await request('/api/auth/login', { body: { username, password } })
    const cookie = response.headers.get('set-cookie')
    assert.match(cookie, /HttpOnly/i)
    assert.match(cookie, /SameSite=Strict/i)
    return { ...user, cookie: cookie.split(';')[0] }
  }
  async function socket(cookie, expected = 'connect', origin = DEFAULT_LOCAL_ORIGIN) {
    const client = io(address, {
      autoConnect: false, reconnection: false, transports: ['websocket'],
      extraHeaders: { Cookie: cookie || '', Origin: origin },
    })
    clients.push(client)
    const received = event(client, expected)
    client.connect()
    await received
    return client
  }
  return { request, json, account, socket }
}

function event(socket, name) {
  return new Promise((resolve, reject) => {
    const receive = payload => { clearTimeout(timer); resolve(payload) }
    const timer = setTimeout(() => {
      socket.off(name, receive)
      reject(new Error(`Timed out waiting for ${name}`))
    }, 4000)
    socket.once(name, receive)
  })
}

function emit(socket, name, ...args) {
  return socket.timeout(4000).emitWithAck(name, ...args)
}

test('loopback API and Socket.IO with an isolated database and no TURN', { timeout: 25000 }, async t => {
  const { request, json, account, socket } = await startServer(t)

  await json('/api/friends', { status: 401 })
  await json('/api/auth/register', { body: { registrationCode: 'invalid' }, status: 403 })
  await json('/api/auth/login', { body: {}, appRequest: '0', status: 403 })
  await json('/api/auth/login', { body: {}, origin: 'http://localhost:5173', status: 403 })

  const a = await account('alice')
  const b = await account('bob')
  const c = await account('charlie')
  const sa = await socket(a.cookie)
  const sb = await socket(b.cookie)
  const sc = await socket(c.cookie)
  await socket('', 'connect_error')
  await socket(a.cookie, 'connect_error', 'http://localhost:5173')

  await t.test('authentication and session', async () => {
    assert.equal((await json('/api/auth/me', { cookie: a.cookie })).user.id, a.id)
    await json('/api/auth/login', { body: { username: 'alice', password: 'invalid' }, status: 401 })
  })

  const conversations = '/api/private/conversations'
  await t.test('friendship and saved room authorization', async () => {
    await json(conversations, { cookie: a.cookie, body: { otherUserId: b.id }, status: 403 })
    await json('/api/friends/request', { cookie: a.cookie, body: { username: 'bob' } })
    await json('/api/friends/respond', { cookie: b.cookie, body: { otherUserId: a.id, action: 'accept' } })
    const { room } = await json('/api/rooms', { cookie: a.cookie, body: { name: 'Test', friendId: b.id }, status: 201 })
    assert.ok((await json('/api/rooms', { cookie: b.cookie })).rooms.some(({ id }) => id === room.id))
    assert.ok(!(await json('/api/rooms', { cookie: c.cookie })).rooms.some(({ id }) => id === room.id))
    await json('/api/rooms/delete', { cookie: b.cookie, body: { id: room.id }, status: 400 })
    await json('/api/rooms/delete', { cookie: a.cookie, body: { id: room.id } })
    assert.ok(!(await json('/api/rooms', { cookie: b.cookie })).rooms.some(({ id }) => id === room.id))
  })

  await t.test('private messages and PNG attachments are restricted to participants', async () => {
    const { conversation } = await json(conversations, { cookie: a.cookie, body: { otherUserId: b.id } })
    const path = `${conversations}/${conversation.id}`
    const delivery = event(sb, 'private:message')
    const body = { clientId: 'message-1', text: 'Isolated test message' }
    const { message } = await json(path + '/messages', { cookie: a.cookie, body, status: 201 })
    assert.equal((await delivery).message.id, message.id)
    assert.equal((await json(path + '/messages', { cookie: a.cookie, body })).message.id, message.id)
    assert.ok((await json(path + '/messages', { cookie: b.cookie })).messages.some(({ id }) => id === message.id))
    await json(path + '/messages', { cookie: c.cookie, status: 404 })

    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0uUAAAAASUVORK5CYII=', 'base64')
    const form = new FormData()
    form.set('clientId', 'image-1')
    form.set('file', new Blob([png], { type: 'image/png' }), 'pixel.png')
    const uploaded = await json(path + '/attachments', { cookie: a.cookie, body: form, status: 201 })
    const download = '/api/private/media/' + uploaded.message.id
    const response = await request(download, { cookie: b.cookie })
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), png)
    await request(download, { cookie: c.cookie, status: 404 })
  })

  await t.test('call starts without TURN, relays signaling, and leaves a third user connected', async () => {
    const preflight = await json('/api/calls/preflight', { cookie: a.cookie, body: {} })
    assert.ok(preflight.iceServers.every(server => server.urls.startsWith('stun:')))
    assert.equal((await emit(sb, 'room:join', 'invalid')).ok, false)
    const room = await emit(sa, 'room:create')
    assert.equal(room.ok, true)
    assert.equal((await emit(sb, 'room:join', room.code)).participants, 2)
    assert.equal((await emit(sc, 'call:ready', { code: room.code })).ok, false)
    const begin = event(sb, 'call:begin')
    for (const client of [sa, sb]) assert.equal((await emit(client, 'call:ready', { code: room.code })).ok, true)
    const { callId, iceServers } = await begin
    assert.ok(callId)
    assert.deepEqual(iceServers, preflight.iceServers)
    const signals = [
      [sa, sb, { description: { type: 'offer', sdp: 'v=0' } }],
      [sb, sa, { description: { type: 'answer', sdp: 'v=0' } }],
      [sa, sb, { candidate: { candidate: 'candidate:synthetic', sdpMid: '0', sdpMLineIndex: 0 } }],
    ]
    for (const [from, to, payload] of signals) {
      const received = event(to, 'call:signal')
      from.emit('call:signal', { callId, ...payload })
      assert.deepEqual(await received, { callId, ...payload })
    }
    assert.equal((await emit(sc, 'room:create')).ok, true)
    assert.equal((await json('/api/auth/me', { cookie: c.cookie })).user.id, c.id)
  })

  await t.test('logout revokes the cookie and disconnects the session socket', async () => {
    const disconnected = event(sa, 'disconnect')
    await json('/api/auth/logout', { cookie: a.cookie, body: {} })
    await disconnected
    assert.equal((await json('/api/auth/me', { cookie: a.cookie })).user, null)
    await json('/api/friends', { cookie: a.cookie, status: 401 })
    await json('/api/missing', { status: 404 })
  })
})

test('configured TURN still issues valid short-lived credentials', { timeout: 12000 }, async t => {
  const secret = randomBytes(32).toString('hex')
  const { account, json } = await startServer(t, {
    TURN_HOST: 'turn.example.invalid',
    TURN_SECRET: secret,
    TURN_TLS_URL: 'turns:turn.example.invalid:443?transport=tcp',
  })
  const user = await account('alice')
  const { iceServers } = await json('/api/calls/preflight', { cookie: user.cookie, body: {} })
  const relay = iceServers[1]
  assert.deepEqual(relay.urls, [
    'turn:turn.example.invalid:3478?transport=udp',
    'turn:turn.example.invalid:3478?transport=tcp',
    'turns:turn.example.invalid:443?transport=tcp',
  ])
  assert.equal(relay.credential, createHmac('sha1', secret).update(relay.username).digest('base64'))
  const seconds = Number(relay.username.split(':')[0]) - Math.floor(Date.now() / 1000)
  assert.ok(seconds > 590 && seconds <= 600)
})

test('configuration rejects partial TURN and invalid port while requiring TURN in production', () => {
  assert.throws(() => validateEnvironment({ TURN_HOST: 'turn.example.invalid' }), /TURN_HOST and TURN_SECRET/)
  assert.throws(() => validateEnvironment({ TURN_TLS_URL: 'turns:turn.example.invalid:443?transport=tcp' }), /TURN_HOST and TURN_SECRET/)
  assert.throws(() => validateEnvironment({ PORT: '70000' }), /PORT/)
  assert.throws(() => validateEnvironment({ NODE_ENV: 'production', PUBLIC_APP_URL: 'https://example.invalid' }), /TURN_SECRET/)
})

test('missing ffmpeg returns a controlled 503 and leaves no partial conversion', async t => {
  const directory = await fixture()
  t.after(() => rm(directory, { recursive: true, force: true }))
  const previous = process.env.FFMPEG_PATH
  process.env.FFMPEG_PATH = join(directory, 'missing-ffmpeg')
  try {
    await assert.rejects(compatibleAudio(directory, '0'.repeat(32) + '.webm'), {
      status: 503, privateChat: true,
    })
    assert.deepEqual(await readdir(join(directory, '.audio-compat')), [])
  } finally {
    if (previous === undefined) delete process.env.FFMPEG_PATH
    else process.env.FFMPEG_PATH = previous
  }
})
