import {useEffect,useRef,useState} from 'react'
import {networkPreflight} from './networkPreflight.js'

export default function NetworkCheck() {
  const [results,setResults] = useState([])
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState('')
  const controller = useRef(null)
  useEffect(() => () => controller.current?.abort(),[])
  async function run() {
    if (controller.current) return
    const current = new AbortController()
    controller.current = current
    setBusy(true); setError(''); setResults([])
    try {
      const results = await networkPreflight(current.signal)
      if (!current.signal.aborted) setResults(results)
    } catch (error) {
      if (!current.signal.aborted) setError(error.message || 'Connection test unavailable.')
    } finally {
      if (!current.signal.aborted) setBusy(false)
      if (controller.current === current) controller.current = null
    }
  }
  return <div className="network-check">
    <h3>Connection check</h3>
    <p>Tests STUN and TURN access without using your microphone or camera. A successful test confirms candidate gathering, not video quality or a connection to the other person. “Not confirmed” can mean a timeout or an unsupported route.</p>
    <div className="preference-actions"><button type="button" disabled={busy || typeof RTCPeerConnection === 'undefined'} onClick={() => void run()}>{busy ? 'Checking connection…' : 'Test connection'}</button>{busy && <button type="button" onClick={() => { controller.current?.abort(); controller.current=null; setBusy(false) }}>Cancel test</button>}</div>
    <div role="status">{results.map((item,index) => <p key={index}>{item.label}: {item.result}</p>)}</div>
    {error && <p role="alert">{error}</p>}
  </div>
}
