import { useState } from 'react'
import Avatar from './Avatar.jsx'
export default function ProfileSettings({ user, onUpdated }) {
  const [name, setName] = useState(user.displayName)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  async function save(path, body) {
    if (busy) return
    setBusy(true); setNotice('')
    try {
      const file = body instanceof FormData
      const response = await fetch(path, { method: 'POST', credentials: 'same-origin', headers: { 'X-OurCall-Request': '1', ...(file ? {} : { 'Content-Type': 'application/json' }) }, body: file ? body : JSON.stringify(body) })
      const data = await response.json()
      if (!response.ok) throw new Error(data.error || 'Could not update profile.')
      onUpdated(data.user); setNotice('Profile updated.')
    } catch (error) { setNotice(error.message) }
    finally { setBusy(false) }
  }
  return <section className="account-settings profile-settings" aria-label="Profile settings">
    <h2>Your profile</h2><Avatar user={user} className="account-avatar" />
    <form onSubmit={event => { event.preventDefault(); void save('/api/profile', { displayName: name }) }}>
      <label>Display name <input value={name} onChange={event => setName(event.target.value)} maxLength={50} required disabled={busy} /></label>
      <button disabled={busy}>Save name</button>
    </form>
    <label>Profile photo <input type="file" accept="image/jpeg,image/png,image/webp" disabled={busy} onChange={event => {
      const file = event.target.files?.[0]; event.target.value = ''
      if (!file) return
      if (file.size > 2 * 1024 * 1024) { setNotice('Choose a photo up to 2 MB.'); return }
      const body = new FormData(); body.append('photo', file); void save('/api/profile/photo', body)
    }} /></label>
    <p>JPG, PNG or WebP · up to 2 MB · visible to your friends.</p>
    {user.avatarURL && <button disabled={busy} onClick={() => save('/api/profile/photo/remove', {})}>Remove photo</button>}
    {notice && <p role="status">{notice}</p>}
  </section>
}
