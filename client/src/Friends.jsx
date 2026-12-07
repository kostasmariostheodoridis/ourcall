import { translate as t } from './preferences.js'
import { useCallback, useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import Avatar from './Avatar.jsx'
import './Friends.css'

export default function Friends({ socket, canInvite, onRoom, onCallOpened, currentRoom, inviteOpen = false, onInviteClose }) {
  const [state, setState] = useState({ friends: [], incoming: [], outgoing: [], blocked: [], code: '' })
  const [confirm, setConfirm] = useState(null)
  const [value, setValue] = useState('')
  const [kind, setKind] = useState('username')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [incomingCall, setIncomingCall] = useState(null)
  const [pendingCall, setPendingCall] = useState(null)
  const [roomAccess, setRoomAccess] = useState(null)
  const savedId = currentRoom?.savedId
  useEffect(() => {
    if (!savedId) return
    let active = true
    void (async () => {
      try {
        const response = await fetch('/api/rooms', { credentials: 'same-origin', cache: 'no-store' })
        const data = await response.json()
        if (!response.ok) throw new Error('Could not check saved-room access.')
        const room = data.rooms?.find(item => item.id === savedId)
        if (active) setRoomAccess({ savedId, friendId: room?.friend?.id })
      } catch { if (active) setRoomAccess({ savedId, error: true }) }
    })()
    return () => { active = false }
  }, [savedId])
  const allowedFriendId = roomAccess?.savedId === savedId ? roomAccess?.friendId : null
  function canInviteFriend(friend) { return canInvite && !busy && !pendingCall && (!savedId || friend.id === allowedFriendId) }
  const [now, setNow] = useState(() => Date.now())
  const refresh = useCallback(async () => {
    try {
      const response = await fetch('/api/friends', { credentials: 'same-origin', cache: 'no-store' })
      const data = await response.json()
      if (!response.ok) throw new Error(data.error || 'Could not load friends.')
      setState(data)
    } catch (error) { setNotice(error.message) }
  }, [])
  useEffect(() => {
    let active = true
    const receive = data => { if (active) setIncomingCall(data) }
    const status = data => {
      setIncomingCall(previous => previous?.id === data.id ? null : previous)
      setPendingCall(previous => previous?.id === data.id ? null : previous)
      setNotice(`Call invitation ${data.status}.`)
    }
    const disconnected = () => { setIncomingCall(null); setPendingCall(null) }
    socket.on('friends:changed', refresh)
    socket.on('connect', refresh)
    socket.on('friend:call-incoming', receive)
    socket.on('friend:call-status', status)
    socket.on('disconnect', disconnected)
    const initialRefresh = setTimeout(() => void refresh(), 0)
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => {
      active = false
      clearTimeout(initialRefresh)
      clearInterval(timer)
      socket.off('friends:changed', refresh)
      socket.off('connect', refresh)
      socket.off('friend:call-incoming', receive)
      socket.off('friend:call-status', status)
      socket.off('disconnect', disconnected)
    }
  }, [socket, refresh])
  async function action(path, body) {
    if (busy) return
    setBusy(true); setNotice('')
    try {
      const response = await fetch(path, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-OurCall-Request': '1' }, body: JSON.stringify(body) })
      const data = await response.json()
      if (!response.ok) throw new Error(data.error || 'Please try again.')
      setState(data); setValue(''); setNotice('Friends updated.'); setConfirm(null)
    } catch (error) { setNotice(error.message) }
    finally { setBusy(false) }
  }
  function invite(friend) {
    if (!canInviteFriend(friend) || !socket.connected) return
    setBusy(true); setNotice('')
    socket.timeout(5000).emit('friend:call-invite', friend.id, (error, response) => {
      setBusy(false)
      if (error || !response?.ok) { setNotice(response?.error || 'Invitation could not be confirmed. Reconnect before retrying.'); return }
      setPendingCall({ id: response.id, name: friend.displayName })
      onRoom(response)
      onCallOpened?.()
      setNotice('Invitation sent. Your friend has 60 seconds to accept.')
    })
  }
  function answer(accept) {
    if (!incomingCall || busy) return
    setBusy(true)
    socket.timeout(5000).emit('friend:call-answer', { id: incomingCall.id, accept }, (error, response) => {
      setBusy(false)
      if (error || !response?.ok) { setNotice(response?.error || 'Could not confirm the invitation.'); return }
      setIncomingCall(null)
      if (accept) { onRoom(response); onCallOpened?.() }
    })
  }
  return <section className="friends-panel" aria-label={t("Friends")}>
    <div className="friends-title"><h2>{t("Friends")}</h2><span>Only accepted friends can see your chats.</span></div>
    <details className="friends-add"><summary>Add a friend · Requests ({state.incoming.length})</summary>
      <p>Your friend code: <code>{state.code || 'Loading…'}</code> <button type="button" onClick={async () => { try { await navigator.clipboard.writeText(state.code); setNotice('Friend code copied.') } catch { setNotice('Select and copy your friend code manually.') } }}>Copy</button></p>
      <form onSubmit={event => { event.preventDefault(); void action('/api/friends/request', { [kind]: value.trim() }) }}>
        <label>Add by <select value={kind} onChange={event => setKind(event.target.value)}><option value="username">Exact username</option><option value="code">Friend code</option></select></label>
        <input aria-label={kind === 'code' ? 'Friend code' : 'Exact username'} value={value} onChange={event => setValue(event.target.value)} placeholder={kind === 'code' ? 'Paste their friend code' : '@username'} required maxLength={40} autoComplete="off" />
        <button disabled={busy} type="submit">Send friend request</button>
      </form>
      {state.incoming.map(person => <div className="friend-row" key={person.id}><span>{person.displayName} · @{person.username}</span><button disabled={busy} onClick={() => action('/api/friends/respond', { otherUserId: person.id, action: 'accept' })}>Accept</button><button disabled={busy} onClick={() => action('/api/friends/respond', { otherUserId: person.id, action: 'decline' })}>Decline</button><button disabled={busy} onClick={() => setConfirm({ person, action: 'block' })}>Block</button></div>)}
      {state.outgoing.map(person => <div className="friend-row" key={person.id}><span>Pending · @{person.username}</span><button disabled={busy} onClick={() => action('/api/friends/respond', { otherUserId: person.id, action: 'cancel' })}>Cancel request</button></div>)}
    </details>
    <div className="friends-list">{state.friends.map(person => <div className="friend-row" key={person.id}><Avatar user={person} /><span><strong>{person.displayName}</strong> <small>@{person.username}</small></span><button disabled={!canInviteFriend(person)} onClick={() => invite(person)}>Invite your friend</button><button disabled={busy} onClick={() => setConfirm({ person, action: 'remove' })}>Remove</button><button disabled={busy} onClick={() => setConfirm({ person, action: 'block' })}>Block</button></div>)}
      {!state.friends.length && <p>Add someone by their username or friend code. They appear here after accepting.</p>}
    </div>
    {confirm && <div className="friend-confirm" role="alert"><p>{confirm.action === 'block' ? 'Block' : 'Remove'} {confirm.person.displayName}? Existing messages remain saved. Calls and chats between you will stop.</p><button disabled={busy} onClick={() => action('/api/friends/manage', { otherUserId: confirm.person.id, action: confirm.action })}>Confirm {confirm.action}</button><button disabled={busy} onClick={() => setConfirm(null)}>{t("Cancel")}</button></div>}
    {!!state.blocked?.length && <details className="friends-add"><summary>Blocked people ({state.blocked.length})</summary>{state.blocked.map(person => <div className="friend-row" key={person.id}><span>{person.displayName} · @{person.username}</span><button disabled={busy} onClick={() => action('/api/friends/manage', { otherUserId: person.id, action: 'unblock' })}>Unblock</button></div>)}<p>Unblocking does not restore friendship. Send a new request to reconnect.</p></details>}
    {pendingCall && <p>Waiting for {pendingCall.name}… <button onClick={() => socket.emit('friend:call-cancel', pendingCall.id)}>Cancel invitation</button></p>}
    {notice && <p role="status">{notice}</p>}
    {inviteOpen && canInvite && currentRoom && !incomingCall && createPortal(<div className="friend-call-overlay"><section className="friend-call-card friend-invite-card" role="dialog" aria-modal="true" aria-label="Invite a friend to this room" onKeyDown={event => {
      if (event.key === 'Escape') { event.preventDefault(); onInviteClose?.() }
      if (event.key === 'Tab') {
        const buttons = [...event.currentTarget.querySelectorAll('button:not(:disabled)')]
        const first = buttons[0], last = buttons.at(-1)
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus() }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus() }
      }
    }}><h2>{t("Invite friend")}</h2><p>{savedId ? 'Only the friend who shares this saved room can join.' : 'Choose an accepted friend. They can accept without entering a room code.'}</p>
      <button type="button" autoFocus onClick={() => onInviteClose?.()}>{t("Close")}</button>
      {savedId && !allowedFriendId && <p role="status">{roomAccess?.savedId === savedId && roomAccess.error ? 'Could not check this saved room. Close and re-enter the room to try again.' : roomAccess?.savedId === savedId ? 'This saved room is no longer available.' : 'Checking saved-room access…'}</p>}
      <div className="friends-list">{state.friends.filter(person => !savedId || person.id === allowedFriendId).map(person => <div className="friend-row" key={person.id}><Avatar user={person} /><span><strong>{person.displayName}</strong><small>@{person.username}</small></span><button type="button" disabled={!canInviteFriend(person)} onClick={() => invite(person)}>Invite {person.displayName}</button></div>)}</div>
      {!savedId && !state.friends.length && <p>Add a friend in the Friends tab, then return to invite them.</p>}
      {pendingCall && <p role="status">Waiting for {pendingCall.name}… <button type="button" disabled={busy} onClick={() => socket.emit('friend:call-cancel', pendingCall.id)}>Cancel invitation</button></p>}
      {notice && <p role="status">{notice}</p>}
    </section></div>, document.body)}
    {incomingCall && incomingCall.expiresAt > now && createPortal(<div className="friend-call-overlay"><section className="friend-call-card" role="dialog" aria-modal="true" aria-label="Incoming call invitation" onKeyDown={event => {
      if (event.key === 'Escape') { event.preventDefault(); answer(false) }
      if (event.key === 'Tab') {
        const buttons = [...event.currentTarget.querySelectorAll('button:not(:disabled)')]
        const first = buttons[0], last = buttons.at(-1)
        if (!first) { event.preventDefault(); return }
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus() }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus() }
      }
    }}><h2>{incomingCall.from.displayName} invites you to a call</h2><p>@{incomingCall.from.username} · {Math.ceil((incomingCall.expiresAt - now) / 1000)} seconds to accept</p><p>Accept to enter the room, then start your microphone.</p><button disabled={busy} autoFocus onClick={() => answer(true)}>Accept call</button><button disabled={busy} onClick={() => answer(false)}>Decline</button>{notice && <p role="alert">{notice}</p>}</section></div>, document.body)}
  </section>
}
