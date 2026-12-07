// Runs inside the existing media queue. Read the latest selection after the
// asynchronous detach so turning a camera off can never turn it back on.
export async function refreshVideoSenders(senders, getTrack, isCurrent) {
  for (const [kind,sender] of senders) {
    if (!isCurrent()) return
    if (!sender?.track) continue
    try { await sender.replaceTrack(null) }
    finally {
      if (isCurrent()) {
        const latest = getTrack(kind)
        await sender.replaceTrack(latest?.readyState === 'live' ? latest : null)
      }
    }
  }
}
