// Tests candidate gathering only. This is not a speed test or an end-to-end call.
export async function probeIce(server, relay, signal, createPeer = options => new RTCPeerConnection(options), timeout = 10000) {
  if (signal?.aborted) return 'cancelled'
  let pc, timer, abort
  try {
    pc = createPeer({iceServers:[server],iceTransportPolicy:relay ? 'relay' : 'all'})
    return await new Promise(resolve => {
      let finished = false
      const finish = result => { if (!finished) { finished = true; resolve(result) } }
      abort = () => finish('cancelled')
      signal?.addEventListener('abort',abort,{once:true})
      if (signal?.aborted) { finish('cancelled'); return }
      timer = globalThis.setTimeout(() => finish('not confirmed'),timeout)
      pc.onicecandidate = event => {
        if (event.candidate?.type === (relay ? 'relay' : 'srflx')) finish('available')
        else if (!event.candidate) finish('not confirmed')
      }
      pc.createDataChannel('preflight')
      void pc.createOffer().then(offer => {
        if (!finished) return pc.setLocalDescription(offer)
      }).catch(() => finish('not confirmed'))
    })
  } catch { return 'unavailable' }
  finally {
    globalThis.clearTimeout(timer)
    signal?.removeEventListener('abort',abort)
    if (pc) { pc.onicecandidate = null; pc.close() }
  }
}

export async function networkPreflight(signal) {
  const response = await fetch('/api/calls/preflight',{method:'POST',credentials:'same-origin',cache:'no-store',signal,
    headers:{'Content-Type':'application/json','X-OurCall-Request':'1'},body:'{}'})
  if (!response.ok) throw new Error(response.status === 429 ? 'Please wait a minute before testing again.' : 'Sign in and try the connection test again.')
  const data = await response.json()
  const tests = []
  for (const server of data.iceServers || []) {
    for (const url of Array.isArray(server.urls) ? server.urls : [server.urls]) {
      if (typeof url !== 'string') continue
      const relay = /^turns?:/i.test(url)
      const label = /^turns:/i.test(url) ? 'TURN TLS' : relay ? /transport=tcp/.test(url) ? 'TURN TCP' : 'TURN UDP' : 'STUN'
      tests.push({label,server:{...server,urls:url},relay})
    }
  }
  return Promise.all(tests.slice(0,6).map(async test => ({label:test.label,result:await probeIce(test.server,test.relay,signal)})))
}
