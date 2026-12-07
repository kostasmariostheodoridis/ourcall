export default function Avatar({ user, className = 'private-avatar' }) {
  const expected = `/api/profile/photo/${user.id}?v=`
  const photo = user.avatarURL?.startsWith(expected) && /^[a-f0-9]{32}\.(jpg|png|webp)$/.test(user.avatarURL.slice(expected.length)) ? user.avatarURL : null
  return <span className={className} aria-hidden="true">{photo ? <img src={photo} alt="" onError={event => { event.currentTarget.hidden = true }} /> : user.displayName.slice(0, 1).toUpperCase()}</span>
}
