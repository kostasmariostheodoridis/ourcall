import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import './AuthGate.css'
import InstallApp from './InstallApp.jsx'
import AuthGate from './AuthGate.jsx'

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <InstallApp /><AuthGate />
  </StrictMode>,
)
import './Design.css'

import { installMobileViewport } from './mobileViewport.js'
const stopViewport = installMobileViewport()
if (import.meta.hot) import.meta.hot.dispose(stopViewport)
