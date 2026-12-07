import { translate as t } from './preferences.js'
import CallHistory from './CallHistory.jsx'
import { replacePreferences, notificationSound } from './preferences.js'
import { useEffect, useRef, useState } from 'react'
import { io } from 'socket.io-client'
import App from './App.jsx'
import Friends from './Friends.jsx'
import SavedRooms from './SavedRooms.jsx'
import './ServerStatus.css'

function RoomIcon({ type }) {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {type === 'plus' && (
        <>
          <rect x="3" y="3" width="18" height="18" rx="5" />
          <path d="M12 8v8M8 12h8" />
        </>
      )}

      {type === 'join' && (
        <>
          <path d="M14 4h5a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-5" />
          <path d="M3 12h12M10 7l5 5-5 5" />
        </>
      )}

      {type === 'people' && (
        <>
          <circle cx="9" cy="8" r="3" />
          <path d="M3 20v-2a6 6 0 0 1 12 0v2" />
          <path d="M16 5a3 3 0 0 1 0 6M21 20v-2a6 6 0 0 0-4-5.65" />
        </>
      )}

      {type === 'leave' && (
        <>
          <path d="M10 4H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h5" />
          <path d="M10 12h11M16 7l5 5-5 5" />
        </>
      )}
    </svg>
  )
}

function ServerStatus({ onCallOpened, userId, workspaceView = 'calls', onNotifications, onNotice, onProfile }) {
  const [socket] = useState(() => io({ autoConnect: false }))

  const busyRef = useRef(false)
  const lifecycleRef = useRef(0)

  const [status, setStatus] = useState('connecting')
  const [room, setRoom] = useState(null)
  const [codeInput, setCodeInput] = useState('')
  const [isBusy, setIsBusy] = useState(false)
  const [error, setError] = useState('')
  const [historyOpen,setHistoryOpen]=useState(false)
  const [roomsOpen, setRoomsOpen] = useState(false)
  const [inviteOpen, setInviteOpen] = useState(false)
  const inviteTriggerRef = useRef(null)
  function closeInvite() { setInviteOpen(false); inviteTriggerRef.current?.focus() }

  useEffect(() => {
    lifecycleRef.current += 1

    function onConnect() {
      setStatus('connected')
      setError('')
      void refreshNotifications()
    }

    function onDisconnect() {
      setStatus('disconnected')
      setRoom(null)
      setInviteOpen(false)
      busyRef.current = false
      setIsBusy(false)
    }

    function onConnectError() {
      setStatus('disconnected')
    }

    function onRoomUpdate(nextRoom) {
      if (
        typeof nextRoom?.code !== 'string' ||
        !Number.isInteger(nextRoom.participants) ||
        nextRoom.participants < 1 ||
        nextRoom.participants > 2
      ) {
        return
      }

      if (nextRoom.participants === 2) setInviteOpen(false)
      setRoom({
        code: nextRoom.code,
        participants: nextRoom.participants, name: nextRoom.name, savedId: nextRoom.savedId,
      })
    }

    async function refreshNotifications() {
      try {
        const response = await fetch('/api/notifications', { credentials: 'same-origin', cache: 'no-store' })
        if (response.ok) onNotifications?.(await response.json())
      } catch { /* Retry on reconnection or focus. */ }
    }
    const notification = data => onNotifications?.(data)
    const profile = data => onProfile?.(data)
    const closed = data => { setInviteOpen(false); setRoom(null); setError(data?.reason || 'This call ended because your friendship changed.') }
    const friendsChanged = () => {
      void refreshNotifications()
      onNotice?.('Your friends list or requests have changed.')
    }
    window.addEventListener('focus', refreshNotifications)
    socket.on('preferences:changed',replacePreferences)
    socket.on('friend:call-incoming',notificationSound)
    socket.on('notifications:state', notification)
    socket.on('profile:changed', profile)
    socket.on('friends:changed', friendsChanged)
    socket.on('room:closed', closed)
    async function receiveDelivery(data) {
      const message = data?.message
      if (!message || message.senderId === userId || message.deliveredAt || !data.conversation) return
      onNotice?.('New message from ' + data.conversation.otherUser.displayName)
      // The sender's socket is also notified; let the recipient server-side filter the acknowledgment.
      try {
        await fetch(`/api/private/conversations/${encodeURIComponent(message.conversationId)}/receipts`, {
          method: 'POST', credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json', 'X-OurCall-Request': '1' },
          body: JSON.stringify({ ids: [message.id], read: false }),
        })
      } catch { /* History loading will retry receipts after reconnection. */ }
    }
    socket.on('private:message', receiveDelivery)
    socket.on('connect', onConnect)
    socket.on('disconnect', onDisconnect)
    socket.on('connect_error', onConnectError)
    socket.on('room:update', onRoomUpdate)

    socket.connect()

    return () => {
      lifecycleRef.current += 1

      window.removeEventListener('focus', refreshNotifications)
      socket.off('preferences:changed',replacePreferences)
      socket.off('friend:call-incoming',notificationSound)
      socket.off('notifications:state', notification)
      socket.off('profile:changed', profile)
      socket.off('friends:changed', friendsChanged)
      socket.off('room:closed', closed)
      socket.off('private:message', receiveDelivery)
      socket.off('connect', onConnect)
      socket.off('disconnect', onDisconnect)
      socket.off('connect_error', onConnectError)
      socket.off('room:update', onRoomUpdate)

      socket.disconnect()
      busyRef.current = false
    }
  }, [socket, userId, onNotifications, onNotice, onProfile])

  function requestRoom(event, value) {
    if (!socket.connected || busyRef.current) return

    const connectionId = socket.id
    const lifecycle = lifecycleRef.current

    busyRef.current = true
    setIsBusy(true)
    setError('')

    function handleReply(err, response) {
      if (
        lifecycleRef.current !== lifecycle ||
        !socket.connected ||
        socket.id !== connectionId
      ) {
        return
      }

      busyRef.current = false
      setIsBusy(false)

      if (err) {
        socket.disconnect()
        socket.connect()
        setError('The server did not reply. Please try again.')
        return
      }

      if (!response?.ok) {
        setError(response?.error || 'Something went wrong.')
        return
      }

      if (event === 'room:leave') {
        setInviteOpen(false)
        setRoom(null)
        return
      }

      setRoom({
        code: response.code,
        participants: response.participants, name: response.name, savedId: response.savedId,
      })

      setCodeInput('')
    }

    if (event === 'room:join') {
      socket.timeout(5000).emit(event, value, handleReply)
    } else {
      socket.timeout(5000).emit(event, handleReply)
    }
  }

  function joinRoom(event) {
    event.preventDefault()
    requestRoom('room:join', codeInput.trim().toUpperCase())
  }

  function leaveRoom() {
    requestRoom('room:leave')
  }

  const labels = {
    connecting: 'Connecting…',
    connected: 'Connected',
    disconnected: 'Reconnecting…',
  }

  const canUseRooms = status === 'connected' && !isBusy
  const isRoomFull = room?.participants === 2

  return (
    <div className="ourcall-shell">
      <div id="workspace-friends" className="workspace-panel" hidden={workspaceView !== 'friends'}>
      <Friends socket={socket} canInvite={canUseRooms && !isRoomFull}
        currentRoom={room} inviteOpen={inviteOpen} onInviteClose={closeInvite}
        onRoom={next => { if (next.participants === 2) setInviteOpen(false); setRoom(previous => ({ code: next.code, participants: next.participants, name: next.name ?? (previous?.code === next.code ? previous.name : undefined), savedId: next.savedId ?? (previous?.code === next.code ? previous.savedId : undefined) })) }}
        onCallOpened={onCallOpened} />
      </div>
      <div id="workspace-calls" className="workspace-panel" hidden={workspaceView !== 'calls'}>
      <section
        className={`connection-panel room-toolbar ${
          room ? 'has-room' : 'is-lobby'
        }`}
        aria-label="Room connection"
      >
        <div className="room-toolbar-main">
          <div
            className={`server-status ${status}`}
            role="status"
          >
            <span
              className="server-status-dot"
              aria-hidden="true"
            />
            <span>{labels[status]}</span>
          </div>

          {!room ? (
            <div className="room-lobby-controls">
              <div className="room-lobby-intro">
                <span className="room-toolbar-title">
                  A room for the two of you
                </span>
                <span className="room-toolbar-description">
                  Create a room or join with a code.
                </span>
              </div>

              <button
                className="room-create-button"
                type="button"
                onClick={() => requestRoom('room:create')}
                disabled={!canUseRooms}
              >
                <RoomIcon type="plus" />
                <span>{t("Create room")}</span>
              </button>

              <span
                className="room-toolbar-divider"
                aria-hidden="true"
              >
                or
              </span>

              <form
                className="room-form"
                onSubmit={joinRoom}
              >
                <label
                  className="sr-only"
                  htmlFor="room-code"
                >
                  12-character room code
                </label>

                <div className="room-form-row">
                  <input
                    id="room-code"
                    type="text"
                    value={codeInput}
                    onChange={(event) =>
                      setCodeInput(
                        event.target.value.toUpperCase(),
                      )
                    }
                    placeholder={t("Enter room code")}
                    maxLength={12}
                    autoComplete="off"
                    autoCapitalize="characters"
                    autoCorrect="off"
                    spellCheck={false}
                    disabled={!canUseRooms}
                    required
                  />

                  <button
                    className="room-join-button"
                    type="submit"
                    disabled={
                      !canUseRooms ||
                      codeInput.trim().length !== 12
                    }
                  >
                    <RoomIcon type="join" />
                    <span>{t("Join")}</span>
                  </button>
                </div>
              </form>
            </div>
          ) : (
            <div className="room-session-controls">
              <div
                className={`room-presence ${
                  isRoomFull ? 'is-full' : 'is-waiting'
                }`}
                role="status"
              >
                <span className="room-presence-icon">
                  <RoomIcon type="people" />
                </span>

                <div className="room-presence-text">
                  <span className="room-toolbar-title">
                    {isRoomFull
                      ? 'You’re both here'
                      : 'Your room is ready'}
                  </span>

                  <span className="room-toolbar-description">
                    {isRoomFull
                      ? 'Start audio on both devices to connect.'
                      : room.savedId ? 'Invite the friend who shares this saved room.' : 'Invite a friend directly or share your room code.'}
                  </span>
                </div>

                <span className="room-participant-count">
                  {room.participants}/2
                </span>
              </div>

              {!isRoomFull && <button ref={inviteTriggerRef} className="room-create-button" type="button" onClick={() => setInviteOpen(true)} disabled={!canUseRooms}>
                <RoomIcon type="people" /><span>{t("Invite friend")}</span>
              </button>}

              <button
                className="room-leave-button"
                type="button"
                onClick={leaveRoom}
                disabled={!canUseRooms}
              >
                <RoomIcon type="leave" />
                <span>{t("Leave room")}</span>
              </button>
            </div>
          )}
        </div>

        {isBusy && (
          <p className="room-busy-message" role="status">
            Updating your room…
          </p>
        )}

        {error && (
          <div className="room-error" role="alert">
            <span>{error}</span>

            <button
              className="room-error-dismiss"
              type="button"
              onClick={() => setError('')}
              aria-label="Dismiss room error"
            >
              ×
            </button>
          </div>
        )}
      </section>

      <button type="button" className="history-toggle" aria-expanded={historyOpen} aria-controls="call-history" onClick={()=>setHistoryOpen(v=>!v)}>{t("Call history")}</button>
      <div id="call-history" hidden={!historyOpen}><CallHistory socket={socket} canCall={canUseRooms&&!isRoomFull} onRoom={next=>{setRoom(previous=>({...previous,code:next.code,participants:next.participants}));onCallOpened?.()}}/></div>
      <button className="saved-rooms-toggle" type="button" aria-expanded={roomsOpen} aria-controls="saved-spaces" onClick={() => setRoomsOpen(value => !value)}><RoomIcon type="people" /><span>{t("Saved rooms & invitations")}</span><span aria-hidden="true">{roomsOpen ? '−' : '+'}</span></button>
      <div id="saved-spaces" hidden={!roomsOpen}><SavedRooms socket={socket} canJoin={canUseRooms && !room} currentCode={room?.code} onNotice={onNotice} onJoin={code => { requestRoom('room:join',code); onCallOpened?.(); setRoomsOpen(false) }} /></div>
      {room?.name && <p className="connection-health">Saved room: {room.name}</p>}
      <App
        key={room?.code || 'local-preview'}
        socket={socket}
        roomCode={room?.code || null}
        onLeaveRoom={leaveRoom}
      />
      </div>
    </div>
  )
}

export default ServerStatus