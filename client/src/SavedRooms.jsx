import { translate as t } from './preferences.js'
import { useCallback, useEffect, useRef, useState } from 'react'
import './RoomFeatures.css'

export default function SavedRooms({ socket, canJoin, onJoin, onNotice, currentCode }) {
  const [rooms, setRooms] = useState([])
  const [meetings, setMeetings] = useState([])
  const [friends, setFriends] = useState([])
  const [name, setName] = useState('')
  const [friendId, setFriendId] = useState('')
  const [roomId, setRoomId] = useState('')
  const [title, setTitle] = useState('')
  const [time, setTime] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [confirm, setConfirm] = useState(null)
  const [reminder, setReminder] = useState(null)
  const seenRef = useRef(null)
  const refresh = useCallback(async () => {
    try {
      const responses = await Promise.all([fetch('/api/rooms', {cache:'no-store'}), fetch('/api/friends', {cache:'no-store'})])
      const [data, contacts] = await Promise.all(responses.map(response => response.json()))
      if (!responses.every(response => response.ok)) throw new Error(data.error || 'Could not load saved rooms.')
      setRooms(data.rooms); setMeetings(data.meetings); setFriends(contacts.friends)
      const pending = data.meetings.filter(item => !item.createdByMe && item.status === 'pending')
      if (seenRef.current && pending.some(item => !seenRef.current.has(item.id))) onNotice?.('You have a new scheduled invitation. Open Calls → Saved rooms.')
      seenRef.current = new Set(pending.map(item => item.id))
    } catch(error) { setError(error.message) }
  }, [onNotice])
  useEffect(() => {
    const initial = setTimeout(() => void refresh(),0)
    const receiveReminder = data => { setReminder(data); onNotice?.(`Coming up: ${data.title} · ${new Date(data.startsAt).toLocaleString()}`) }
    socket.on('rooms:changed',refresh); socket.on('friends:changed',refresh); socket.on('connect',refresh); socket.on('meeting:reminder',receiveReminder)
    const timer = setInterval(() => void refresh(),60000)
    return () => { clearTimeout(initial); clearInterval(timer); socket.off('rooms:changed',refresh); socket.off('friends:changed',refresh); socket.off('connect',refresh); socket.off('meeting:reminder',receiveReminder) }
  }, [socket,refresh,onNotice])
  async function action(path, body) {
    if (busy) return false
    setBusy(true); setError('')
    try {
      const response = await fetch(path,{method:'POST',headers:{'Content-Type':'application/json','X-OurCall-Request':'1'},body:JSON.stringify(body)})
      const data = await response.json()
      if (!response.ok) throw new Error(data.error || 'Please try again.')
      await refresh(); return true
    } catch(error) { setError(error.message); return false }
    finally { setBusy(false) }
  }
  const pending = meetings.filter(item => !item.createdByMe && item.status === 'pending').length
  return <section className="saved-rooms" aria-label="Saved rooms and invitations"><h2>{t("Saved rooms & invitations")} {pending > 0 && <span className="room-count">{pending} pending</span>}</h2>
    <p>Private spaces for you and one accepted friend. Names and playback lists are saved. Removing or blocking the friend deletes your shared rooms and meetings.</p>
    {reminder && <div className="meeting-reminder" role="status"><strong>Coming up: {reminder.title}</strong><span>{new Date(reminder.startsAt).toLocaleString()}</span><button disabled={!canJoin} onClick={() => onJoin(reminder.code)}>Open room</button><button onClick={() => setReminder(null)} aria-label="Dismiss meeting reminder">×</button></div>}
    <form onSubmit={async event => { event.preventDefault(); if (await action('/api/rooms',{name,friendId})) {setName('');setFriendId('')} }}>
      <label>Room name<input required maxLength={60} value={name} onChange={event => setName(event.target.value)} placeholder="Our movie nights" /></label>
      <label>Invited friend<select required value={friendId} onChange={event => setFriendId(event.target.value)}><option value="">Choose a friend</option>{friends.map(friend => <option key={friend.id} value={friend.id}>{friend.displayName} (@{friend.username})</option>)}</select></label>
      <button disabled={busy || !friends.length}>Create saved room</button>
    </form>
    <div className="saved-room-grid">{rooms.map(room => <article key={room.id}><h3>{room.name}</h3><p>With {room.friend.displayName}</p><div className="room-actions"><button disabled={!canJoin} onClick={() => onJoin(room.code)}>{currentCode === room.code ? 'Already here' : 'Enter room'}</button>{room.owned && <button disabled={busy} onClick={() => setConfirm(room.id)}>{t("Delete")}</button>}</div>{confirm === room.id && <div className="room-delete-confirm"><p>Delete this room, its saved list and scheduled invitations?</p><button disabled={busy} onClick={async () => {if (await action('/api/rooms/delete',{id:room.id})) setConfirm(null)}}>Confirm deletion</button><button onClick={() => setConfirm(null)}>Keep room</button></div>}</article>)}</div>
    {!rooms.length && <p>No saved rooms yet. Create one above.</p>}
    <details className="meeting-create"><summary>Schedule a call or movie night</summary><form onSubmit={async event => { event.preventDefault(); const startsAt = new Date(time).getTime(); if (await action('/api/meetings',{roomId,title,startsAt})) {setTitle('');setTime('')} }}>
      <label>Room<select required value={roomId} onChange={event => setRoomId(event.target.value)}><option value="">Choose a saved room</option>{rooms.map(room => <option key={room.id} value={room.id}>{room.name}</option>)}</select></label>
      <label>Title<input required maxLength={100} value={title} onChange={event => setTitle(event.target.value)} placeholder="Movie night" /></label>
      <label>Your local date & time<input type="datetime-local" required value={time} onChange={event => setTime(event.target.value)} /></label>
      <button disabled={busy || !rooms.length}>Send invitation</button>
    </form><p>Times use {Intl.DateTimeFormat().resolvedOptions().timeZone}. Your friend sees their local time. Accepted invitations have an in-app reminder five minutes before the start; open OurCall to receive it. No camera or microphone starts automatically.</p></details>
    <ul className="meeting-list">{meetings.map(meeting => <li key={meeting.id}><div><strong>{meeting.title}</strong><p>{meeting.roomName} · {new Date(meeting.startsAt).toLocaleString()}</p><span>{meeting.createdByMe ? 'You invited your friend' : `${meeting.from.displayName} invited you`} · {meeting.status}</span></div><div className="room-actions">{!meeting.createdByMe && meeting.status === 'pending' && <><button disabled={busy} onClick={() => action('/api/meetings/respond',{id:meeting.id,action:'accept'})}>Accept</button><button disabled={busy} onClick={() => action('/api/meetings/respond',{id:meeting.id,action:'decline'})}>Decline</button></>}{meeting.createdByMe && ['pending','accepted'].includes(meeting.status) && <button disabled={busy} onClick={() => action('/api/meetings/respond',{id:meeting.id,action:'cancel'})}>Cancel invitation</button>}{meeting.status === 'accepted' && <button disabled={!canJoin} onClick={() => onJoin(meeting.code)}>Enter room</button>}</div></li>)}</ul>
    {error && <p className="watch-error" role="alert">{error}</p>}
  </section>
}
