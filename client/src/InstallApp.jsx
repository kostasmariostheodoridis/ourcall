import { translate as t } from './preferences.js'
import { useEffect, useState } from 'react'
import { APP_VERSION } from './appVersion.js'
import './InstallApp.css'

let pendingPrompt = null
window.addEventListener('beforeinstallprompt', event => {
  event.preventDefault()
  pendingPrompt = event
  window.dispatchEvent(new Event('ourcall-install-ready'))
})
const standalone = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true
const appleDevice = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)

export default function InstallApp() {
  const [installed, setInstalled] = useState(standalone)
  const [instructions, setInstructions] = useState(false)
  const [newVersion, setNewVersion] = useState('')
  const [dismissedVersion, setDismissedVersion] = useState('')
  const [updating, setUpdating] = useState(false)
  const [installing, setInstalling] = useState(false)
  useEffect(() => {
    let disposed = false
    let checking = false
    let request = null
    const onInstalled = () => { pendingPrompt = null; setInstalled(true); setInstructions(false) }
    const displayMode = window.matchMedia('(display-mode: standalone)')
    const onMode = () => setInstalled(standalone())
    const checkVersion = async () => {
      if (checking || document.visibilityState === 'hidden' || !navigator.onLine) return
      checking = true
      request = new AbortController()
      const timeout = setTimeout(() => request?.abort(), 10000)
      try {
        const response = await fetch('/app-version.json', { cache: 'no-store', credentials: 'omit', signal: request.signal })
        if (response.ok) {
          const data = await response.json()
          if (!disposed && data.app === 'OurCall' && /^[a-f0-9]{20}$/.test(data.version)) setNewVersion(data.version !== APP_VERSION ? data.version : '')
        }
      } catch { /* Offline and deployment errors must not interrupt calls. */ }
      finally { clearTimeout(timeout); checking = false }
    }
    window.addEventListener('appinstalled', onInstalled)
    window.addEventListener('focus', checkVersion)
    window.addEventListener('online', checkVersion)
    document.addEventListener('visibilitychange', checkVersion)
    displayMode.addEventListener?.('change', onMode)
    if ('serviceWorker' in navigator && window.isSecureContext) navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' }).catch(() => {})
    checkVersion()
    const timer = setInterval(checkVersion, 60000)
    return () => {
      disposed = true; request?.abort(); clearInterval(timer)
      window.removeEventListener('appinstalled', onInstalled)
      window.removeEventListener('focus', checkVersion)
      window.removeEventListener('online', checkVersion)
      document.removeEventListener('visibilitychange', checkVersion)
      displayMode.removeEventListener?.('change', onMode)
    }
  }, [])
  async function install() {
    if (!pendingPrompt) { setInstructions(true); return }
    const prompt = pendingPrompt
    pendingPrompt = null
    setInstalling(true)
    try {
      await prompt.prompt()
      const choice = await prompt.userChoice
      if (choice.outcome === 'accepted') setInstructions(false)
    } catch { setInstructions(true) }
    finally { setInstalling(false) }
  }
  async function refreshApp() {
    if (!window.confirm('Reload OurCall to update? Leave your current call first.')) return
    setUpdating(true)
    // Only an explicit action reloads this tab. Other tabs remain open.
    try {
      const registration = await navigator.serviceWorker?.getRegistration('/')
      if (registration) {
        await Promise.race([registration.update().catch(() => {}), new Promise(resolve => setTimeout(resolve, 3000))])
        const waiting = registration.waiting
        if (waiting) await new Promise(resolve => {
          const timer = setTimeout(done, 3000)
          function done() { clearTimeout(timer); waiting.removeEventListener('statechange', changed); resolve() }
          function changed() { if (waiting.state === 'activated' || waiting.state === 'redundant') done() }
          waiting.addEventListener('statechange', changed)
          waiting.postMessage({ type: 'ACTIVATE_UPDATE' })
        })
      }
    } catch { /* Network reload still retrieves the current application. */ }
    window.location.reload()
  }
  const showUpdate = newVersion && newVersion !== dismissedVersion
  if (installed && !showUpdate) return null
  return <aside className="install-app" aria-label="OurCall app">
    {!installed && <div className="install-app-row"><img src="/icons/icon-192.png" alt="" width="32" height="32" /><span><strong>OurCall app</strong><small>Open your calls and messages with one tap.</small></span><button type="button" onClick={install} disabled={installing}>{installing ? 'Opening…' : 'Install app'}</button></div>}
    {instructions && !installed && <div className="install-app-help"><button type="button" className="install-app-close" aria-label="Close installation instructions" onClick={() => setInstructions(false)}>×</button>
      {appleDevice() ? <><strong>Install on iPhone or iPad</strong><ol><li>Open <b>ourcall.eu</b> in Safari.</li><li>Tap <b>Share</b> (the square with an upward arrow), then <b>Add to Home Screen</b>. You may need to scroll through the actions.</li><li>If shown, keep <b>Open as Web App</b> enabled. Tap <b>Add</b>.</li></ol></> : <><strong>Add OurCall to your device</strong><p>Open <b>ourcall.eu</b> in Chrome on Android. In the browser menu (⋮), choose <b>{t("Install app")}</b> or <b>Add to Home screen</b>. On a computer, use your browser’s install icon or app menu if available.</p></>}
      <p>No app store download is needed. Calls and messages need an internet connection.</p>
    </div>}
    {showUpdate && <div className="install-app-update" role="status"><span><strong>A new OurCall version is available.</strong><small>Finish your call before reloading.</small></span><button type="button" onClick={refreshApp} disabled={updating}>{updating ? 'Updating…' : 'Update now'}</button><button type="button" onClick={() => setDismissedVersion(newVersion)} disabled={updating}>Later</button></div>}
  </aside>
}
