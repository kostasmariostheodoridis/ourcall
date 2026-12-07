import Spaces from './Spaces.jsx'
import Groups from './Groups.jsx'
import { translate as t } from './preferences.js'
import Preferences from './Preferences.jsx'
import { activatePreferences, usePreferences, unlockNotificationSound, notificationSound } from './preferences.js'
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react'
import Avatar from './Avatar.jsx'
import ProfileSettings from './ProfileSettings.jsx'
import './Social.css'
import ServerStatus from './ServerStatus.jsx'
import PrivateChat from './PrivateChat.jsx'
import './PrivateChat.css'

async function requestAccount(path, body, signal) {
  const response = await fetch(path, {
    method: body === undefined ? 'GET' : 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    headers:
      body === undefined
        ? undefined
        : {
            'Content-Type': 'application/json',
            'X-OurCall-Request': '1',
          },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  })

  let data

  try {
    data = await response.json()
  } catch {
    throw new Error(
      'Could not reach the account server. Please try again.',
    )
  }

  if (!response.ok || !data?.ok) {
    throw new Error(data?.error || 'Something went wrong.')
  }

  return data
}

function isValidUser(user) {
  return (
    typeof user?.id === 'string' &&
    typeof user.username === 'string' &&
    typeof user.displayName === 'string'
  )
}

function readEmailLink() {
  const params = new URLSearchParams(
    window.location.hash.slice(1),
  )

  const kind = params.has('reset-password')
    ? 'reset-password'
    : params.has('verify-email')
      ? 'verify-email'
      : null

  if (!kind) return null

  const token = params.get(kind)

  return /^[a-f0-9]{64}$/.test(token || '')
    ? { kind, token }
    : { kind: 'invalid', token: '' }
}

function useAccountRequest() {
  const activeRef = useRef(false)
  const busyRef = useRef(false)
  const requestRef = useRef(null)

  const [isBusy, setIsBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    activeRef.current = true

    return () => {
      activeRef.current = false
      requestRef.current?.abort()
    }
  }, [])

  const execute = useCallback(
    async (path, body, timeoutMs = 15000) => {
      if (busyRef.current || !activeRef.current) return null

      busyRef.current = true
      setIsBusy(true)
      setError('')

      const controller = new AbortController()
      requestRef.current = controller

      const timeout = setTimeout(
        () => controller.abort(),
        timeoutMs,
      )

      try {
        const data = await requestAccount(
          path,
          body,
          controller.signal,
        )

        return activeRef.current ? data : null
      } catch (failure) {
        if (activeRef.current) {
          setError(
            failure.name === 'AbortError'
              ? 'The request timed out. Check your inbox or account before trying again.'
              : failure.message ||
                  'Could not connect. Please try again.',
          )
        }

        return null
      } finally {
        clearTimeout(timeout)

        if (requestRef.current === controller) {
          requestRef.current = null
        }

        busyRef.current = false

        if (activeRef.current) {
          setIsBusy(false)
        }
      }
    },
    [],
  )

  return { execute, isBusy, error, setError }
}

function PasswordField({
  label = 'Password',
  value,
  onChange,
  isNew = false,
}) {
  const id = useId()
  const [visible, setVisible] = useState(false)

  return (
    <div className="auth-field">
      <label htmlFor={id}>{label}</label>

      <div className="auth-password-row">
        <input
          id={id}
          type={visible ? 'text' : 'password'}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          autoComplete={
            isNew ? 'new-password' : 'current-password'
          }
          placeholder={
            isNew
              ? 'At least 12 characters'
              : 'Your current password'
          }
          minLength={isNew ? 12 : 1}
          maxLength={128}
          required
        />

        <button
          type="button"
          className="auth-password-toggle"
          onClick={() => setVisible((previous) => !previous)}
          aria-label={
            visible ? 'Hide password' : 'Show password'
          }
          aria-pressed={visible}
        >
          {visible ? 'Hide' : 'Show'}
        </button>
      </div>
    </div>
  )
}

function AuthForm({
  mode,
  onAuthenticated,
  onModeChange,
}) {
  const isRegister = mode === 'register'
  const isForgot = mode === 'forgot'

  const { execute, isBusy, error, setError } =
    useAccountRequest()

  const [username, setUsername] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [registrationCode, setRegistrationCode] = useState('')
  const [message, setMessage] = useState('')

  async function submit(event) {
    event.preventDefault()

    if (isBusy) return

    setMessage('')

    if (isRegister && password !== confirmation) {
      setError('The passwords do not match.')
      return
    }

    if (isForgot) {
      const data = await execute(
        '/api/auth/forgot-password',
        { email: email.trim().toLowerCase() },
      )

      if (data) {
        setMessage(data.message)
      }

      return
    }

    const body = {
      username: username.trim().toLowerCase(),
      password,
    }

    if (isRegister) {
      body.displayName = displayName.trim()
      body.email = email.trim().toLowerCase()
      body.registrationCode = registrationCode.trim()
    }

    const data = await execute(
      isRegister
        ? '/api/auth/register'
        : '/api/auth/login',
      body,
      isRegister ? 60000 : 15000,
    )

    if (!data) return

    if (!isValidUser(data.user)) {
      setError('Invalid account response. Please try again.')
      return
    }

    setPassword('')
    setConfirmation('')
    setRegistrationCode('')

    onAuthenticated(data.user, data.emailNotice || '')
  }

  return (
    <div className="auth-card">
      {!isForgot && (
        <div
          className="auth-tabs"
          aria-label="Account options"
        >
          <button
            type="button"
            className={!isRegister ? 'is-active' : ''}
            aria-pressed={!isRegister}
            disabled={isBusy}
            onClick={() => onModeChange('login')}
          >
            Sign in
          </button>

          <button
            type="button"
            className={isRegister ? 'is-active' : ''}
            aria-pressed={isRegister}
            disabled={isBusy}
            onClick={() => onModeChange('register')}
          >
            Create account
          </button>
        </div>
      )}

      <div className="auth-card-heading">
        <span className="auth-eyebrow">
          {isForgot
            ? 'ACCOUNT RECOVERY'
            : isRegister
              ? 'YOUR OWN SPACE'
              : 'WELCOME BACK'}
        </span>

        <h2>
          {isForgot
            ? 'Forgot your password?'
            : isRegister
              ? 'Make yourself at home.'
              : 'Good to see you.'}
        </h2>

        <p>
          {isForgot
            ? 'Enter the email you have already verified for your account.'
            : isRegister
              ? 'Create your account using the registration code shared with you.'
              : 'Sign in with your username or verified email.'}
        </p>
      </div>

      <form className="auth-form" onSubmit={submit}>
        <fieldset disabled={isBusy}>
          {isRegister && (
            <label className="auth-field">
              <span>Display name</span>

              <input
                type="text"
                value={displayName}
                onChange={(event) =>
                  setDisplayName(event.target.value)
                }
                autoComplete="nickname"
                maxLength={50}
                placeholder="How should we call you?"
                required
              />
            </label>
          )}

          {!isForgot && (
            <label className="auth-field">
              <span>
                {isRegister ? 'Username' : 'Username or email'}
              </span>

              <input
                type="text"
                value={username}
                onChange={(event) =>
                  setUsername(event.target.value)
                }
                autoComplete="username"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                minLength={isRegister ? 3 : 1}
                maxLength={isRegister ? 30 : 254}
                pattern={
                  isRegister
                    ? '[a-zA-Z0-9_]{3,30}'
                    : undefined
                }
                placeholder={
                  isRegister
                    ? 'Choose a username'
                    : 'Your username or email'
                }
                required
              />

              {isRegister && (
                <small>
                  3–30 characters: letters a–z, numbers or
                  underscores.
                </small>
              )}
            </label>
          )}

          {(isRegister || isForgot) && (
            <label className="auth-field">
              <span>Email</span>

              <input
                type="email"
                value={email}
                onChange={(event) =>
                  setEmail(event.target.value)
                }
                autoComplete="email"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                maxLength={254}
                placeholder="you@example.com"
                required
              />

              <small>
                {isRegister
                  ? 'We will send a verification link. Verify your email to enable password recovery.'
                  : 'Only a previously verified email can recover your account.'}
              </small>
            </label>
          )}

          {!isForgot && (
            <PasswordField
              value={password}
              onChange={setPassword}
              isNew={isRegister}
            />
          )}

          {isRegister && (
            <>
              <PasswordField
                label="Repeat password"
                value={confirmation}
                onChange={setConfirmation}
                isNew
              />

              <label className="auth-field">
                <span>Registration code</span>

                <input
                  type="password"
                  value={registrationCode}
                  onChange={(event) =>
                    setRegistrationCode(event.target.value)
                  }
                  autoComplete="off"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  maxLength={128}
                  placeholder="The code shared with you"
                  required
                />

                <small>
                  You only need this code when creating your
                  account.
                </small>
              </label>
            </>
          )}

          {error && (
            <p className="auth-error" role="alert">
              {error}
            </p>
          )}

          {message && (
            <p className="auth-success" role="status">
              {message}
            </p>
          )}

          <button className="auth-submit" type="submit">
            {isBusy
              ? 'Please wait…'
              : isForgot
                ? 'Send reset link'
                : isRegister
                  ? 'Create account'
                  : 'Sign in'}

            <span aria-hidden="true">→</span>
          </button>
        </fieldset>
      </form>

      {!isRegister && !isForgot && (
        <p className="auth-switch-note">
          <button
            type="button"
            disabled={isBusy}
            onClick={() => onModeChange('forgot')}
          >
            Forgot password?
          </button>
        </p>
      )}

      <p className="auth-switch-note">
        {isForgot
          ? 'Remember your password?'
          : isRegister
            ? 'Already have an account?'
            : 'New to OurCall?'}{' '}

        <button
          type="button"
          disabled={isBusy}
          onClick={() =>
            onModeChange(
              isRegister || isForgot ? 'login' : 'register',
            )
          }
        >
          {isRegister || isForgot
            ? 'Sign in'
            : 'Create an account'}
        </button>
      </p>
    </div>
  )
}

function EmailLinkCard({
  link,
  onFinish,
  onPasswordReset,
}) {
  const { execute, isBusy, error, setError } =
    useAccountRequest()

  const [password, setPassword] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [message, setMessage] = useState('')

  const isReset = link.kind === 'reset-password'
  const isInvalid = link.kind === 'invalid'

  async function submit(event) {
    event.preventDefault()

    if (isBusy || message || isInvalid) return

    if (isReset && password !== confirmation) {
      setError('The passwords do not match.')
      return
    }

    const data = await execute(
      isReset
        ? '/api/auth/reset-password'
        : '/api/auth/email/verify',
      isReset
        ? { token: link.token, password }
        : { token: link.token },
    )

    if (!data) return

    setPassword('')
    setConfirmation('')
    setMessage(data.message)

    if (isReset) {
      onPasswordReset()
    }
  }

  return (
    <div className="auth-card">
      <div className="auth-card-heading">
        <span className="auth-eyebrow">
          ACCOUNT SECURITY
        </span>

        <h2>
          {isInvalid
            ? 'Invalid email link'
            : isReset
              ? 'Choose a new password.'
              : 'Verify your email.'}
        </h2>

        <p>
          {isInvalid
            ? 'This link is incomplete. Open the full link from your email, or request a new one.'
            : isReset
              ? 'Choose a password with 12–128 characters. Your other sessions will be signed out.'
              : 'Press the button below to confirm the email address for your account.'}
        </p>
      </div>

      {!isInvalid && !message && (
        <form className="auth-form" onSubmit={submit}>
          <fieldset disabled={isBusy}>
            {isReset && (
              <>
                <PasswordField
                  label="New password"
                  value={password}
                  onChange={setPassword}
                  isNew
                />

                <PasswordField
                  label="Repeat new password"
                  value={confirmation}
                  onChange={setConfirmation}
                  isNew
                />
              </>
            )}

            {error && (
              <p className="auth-error" role="alert">
                {error}
              </p>
            )}

            <button className="auth-submit" type="submit">
              {isBusy
                ? 'Please wait…'
                : isReset
                  ? 'Update password'
                  : 'Verify email'}

              <span aria-hidden="true">→</span>
            </button>
          </fieldset>
        </form>
      )}

      {message && (
        <p className="auth-success" role="status">
          {message}
        </p>
      )}

      <p className="auth-switch-note">
        <button
          type="button"
          disabled={isBusy}
          onClick={onFinish}
        >
          {message ? 'Continue to OurCall' : 'Back to OurCall'}
        </button>
      </p>
    </div>
  )
}

function EmailSettings({
  user,
  onUpdated,
  onSignedOut,
}) {
  const { execute, isBusy, error } = useAccountRequest()

  const [email, setEmail] = useState(user.email || '')
  const [password, setPassword] = useState('')
  const [message, setMessage] = useState('')

  async function submit(event) {
    event.preventDefault()

    if (isBusy) return

    setMessage('')

    const data = await execute(
      '/api/auth/email/request',
      {
        email: email.trim().toLowerCase(),
        password,
      },
      60000,
    )

    if (data) {
      setPassword('')
      setMessage(data.message)
    }
  }

  async function refresh() {
    const data = await execute('/api/auth/me')

    if (!data) return

    if (data.user === null) {
      onSignedOut()
      return
    }

    if (isValidUser(data.user)) {
      onUpdated(data.user)

      setMessage(
        data.user.emailVerified
          ? 'Your email is verified.'
          : 'Not verified yet. Open the latest verification email and confirm it.',
      )
    }
  }

  return (
    <section
      className="account-settings"
      aria-label="Email settings"
    >
      <div className="auth-card-heading">
        <span className="auth-eyebrow">YOUR ACCOUNT</span>

        <h2>Email & recovery</h2>

        <p>
          {user.emailVerified
            ? `Verified email: ${user.email}`
            : 'Add and verify an email so you can recover your account if you forget your password.'}
        </p>
      </div>

      <form className="auth-form" onSubmit={submit}>
        <fieldset disabled={isBusy}>
          <label className="auth-field">
            <span>
              {user.emailVerified
                ? 'Email address to verify'
                : 'Your email address'}
            </span>

            <input
              type="email"
              value={email}
              onChange={(event) =>
                setEmail(event.target.value)
              }
              autoComplete="email"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              maxLength={254}
              placeholder="you@example.com"
              required
            />
          </label>

          <PasswordField
            label="Current OurCall password"
            value={password}
            onChange={setPassword}
          />

          <small className="account-settings-note">
            Use your OurCall account password here. We never
            need your email account password.
          </small>

          {error && (
            <p className="auth-error" role="alert">
              {error}
            </p>
          )}

          {message && (
            <p className="auth-success" role="status">
              {message}
            </p>
          )}

          <button className="auth-submit" type="submit">
            {isBusy
              ? 'Please wait…'
              : 'Send verification email'}

            <span aria-hidden="true">→</span>
          </button>
        </fieldset>
      </form>

      <p className="auth-switch-note">
        Open the email and press Verify email. Then{' '}

        <button
          type="button"
          disabled={isBusy}
          onClick={refresh}
        >
          refresh email status
        </button>
        .
      </p>
    </section>
  )
}

function AuthGate() {
  const preferences = usePreferences()
  const [preferencesOpen,setPreferencesOpen] = useState(false)
  const [user, setUser] = useState(null)
  const [isChecking, setIsChecking] = useState(true)
  const [checkError, setCheckError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [mode, setMode] = useState('login')
  const [emailLink, setEmailLink] = useState(readEmailLink)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [notice, setNotice] = useState('')
  const [notifications, setNotifications] = useState({ messages: 0, requests: 0, unread: {} })
  const [socialNotice, setSocialNotice] = useState('')
  const [profileOpen, setProfileOpen] = useState(false)
  const [spaceGroup, setSpaceGroup] = useState(null)
  const [workspaceView, setWorkspaceView] = useState(() => {const section=new URLSearchParams(window.location.search).get('section');return ['calls','messages','friends','groups','spaces'].includes(section)?section:'calls'})

  useEffect(()=>{void activatePreferences(user?.id);return()=>{}},[user?.id])
  useEffect(()=>{
    const unlock=()=>unlockNotificationSound()
    const open=event=>{if(event.data?.type==='OPEN_SECTION'&&['calls','messages','friends','groups'].includes(event.data.section))setWorkspaceView(event.data.section)}
    window.addEventListener('pointerdown',unlock);navigator.serviceWorker?.addEventListener('message',open)
    return()=>{window.removeEventListener('pointerdown',unlock);navigator.serviceWorker?.removeEventListener('message',open)}
  },[])
  const handleNotice=useCallback(message=>{setSocialNotice(message);notificationSound()},[])
  const authRevisionRef = useRef(0)
  const logoutRequest = useAccountRequest()

  useEffect(() => {
    function onHashChange() {
      setEmailLink(readEmailLink())
    }

    window.addEventListener('hashchange', onHashChange)

    return () => {
      window.removeEventListener('hashchange', onHashChange)
    }
  }, [])

  useEffect(() => {
    let active = true
    let sequence = 0
    let controller
    let timeout

    async function checkSession(silent = false) {
      const currentSequence = ++sequence
      const revision = authRevisionRef.current

      controller?.abort()
      clearTimeout(timeout)

      const requestController = new AbortController()
      controller = requestController

      timeout = setTimeout(
        () => requestController.abort(),
        15000,
      )

      try {
        const data = await requestAccount(
          '/api/auth/me',
          undefined,
          requestController.signal,
        )

        if (data.user !== null && !isValidUser(data.user)) {
          throw new Error('Invalid account response.')
        }

        if (
          !active ||
          sequence !== currentSequence ||
          authRevisionRef.current !== revision
        ) {
          return
        }

        setUser(data.user)
        setCheckError('')
      } catch (failure) {
        if (
          !active ||
          sequence !== currentSequence ||
          authRevisionRef.current !== revision
        ) {
          return
        }

        if (!silent) {
          setCheckError(
            failure.name === 'AbortError'
              ? 'The account server took too long to respond.'
              : 'Could not check your account. Check that SERVER is running.',
          )
        }
      } finally {
        if (sequence === currentSequence) {
          clearTimeout(timeout)

          if (
            active &&
            authRevisionRef.current === revision
          ) {
            setIsChecking(false)
          }
        }
      }
    }

    function onFocus() {
      void checkSession(true)
    }

    void checkSession()
    window.addEventListener('focus', onFocus)

    return () => {
      active = false
      controller?.abort()
      clearTimeout(timeout)
      window.removeEventListener('focus', onFocus)
    }
  }, [attempt])

  function signedOut() {
    authRevisionRef.current += 1
    setIsChecking(false)
    setWorkspaceView('calls')
    setUser(null)
    setMode('login')
    setNotifications({ messages: 0, requests: 0, unread: {} })
    setSocialNotice('')
    setProfileOpen(false)
    setSettingsOpen(false)
    setNotice('')
  }

  function retrySession() {
    setCheckError('')
    setIsChecking(true)
    setAttempt((previous) => previous + 1)
  }

  function finishEmailLink() {
    window.history.replaceState(
      null,
      '',
      window.location.pathname + window.location.search,
    )

    setEmailLink(null)
    setMode('login')
    retrySession()
  }

  function onAuthenticated(nextUser, nextNotice) {
    authRevisionRef.current += 1
    setIsChecking(false)
    setWorkspaceView('calls')
    setUser(nextUser)
    setCheckError('')
    setNotice(nextNotice)
    setSettingsOpen(false)
  }

  async function logout() {
    const data = await logoutRequest.execute(
      '/api/auth/logout',
      {},
    )

    if (data) {
      signedOut()
    }
  }

  if (isChecking && !emailLink) {
    return (
      <main className="auth-loading" aria-busy="true">
        <div className="auth-brand-mark" aria-hidden="true">
          O
        </div>

        <p role="status">Opening your space…</p>
      </main>
    )
  }

  if (user && !emailLink) {
    return (
      <div className="signed-in-shell">
        <header className="account-bar">
          <div className="account-identity">
<Avatar user={user} className="account-avatar" />

            <div>
              <strong>{user.displayName}</strong>
              <span>@{user.username}</span>
            </div>
          </div>

          <details className="account-menu"><summary>{t("Account")} <span aria-hidden="true">⌄</span></summary><div className="account-actions"><button type="button" aria-expanded={preferencesOpen} onClick={()=>setPreferencesOpen(value=>!value)}>{t("Preferences")}</button><button className="account-logout" aria-expanded={profileOpen} onClick={() => setProfileOpen(value => !value)}>{t("Profile")}</button>
            <button
              type="button"
              className="account-logout"
              aria-expanded={settingsOpen}
              aria-controls="account-email-settings"
              disabled={logoutRequest.isBusy}
              onClick={() =>
                setSettingsOpen((previous) => !previous)
              }
            >
              {settingsOpen
                ? 'Close settings'
                : 'Account settings'}
            </button>

            <button
              type="button"
              className="account-logout"
              disabled={logoutRequest.isBusy}
              onClick={logout}
            >
              {logoutRequest.isBusy
                ? 'Signing out…'
                : 'Sign out'}
            </button>
          </div></details>
        </header>

        {notice && (
          <p className="account-notice" role="status">
            {notice}
          </p>
        )}

        {logoutRequest.error && (
          <p className="account-error" role="alert">
            {logoutRequest.error}
          </p>
        )}

        {!user.emailVerified && !settingsOpen && (
          <div className="account-email-reminder compact-reminder">
            <span>
              Verify your email for password recovery.
            </span>

            <button
              type="button"
              className="account-logout"
              onClick={() => setSettingsOpen(true)}
            >
              Add email
            </button>
          </div>
        )}

        {preferencesOpen && <Preferences />}
        {preferences.dnd && <p className="dnd-status">Do not disturb is on</p>}
        {profileOpen && <ProfileSettings key={user.id} user={user} onUpdated={setUser} />}
        {socialNotice && <div className="social-notice" role="status">{socialNotice}<button onClick={() => setSocialNotice('')}>Dismiss</button></div>}
        {settingsOpen && (
          <div
            id="account-email-settings"
            className="account-settings-wrap"
          >
            <EmailSettings
              key={user.id}
              user={user}
              onUpdated={setUser}
              onSignedOut={signedOut}
            />
          </div>
        )}

        <nav
          className="workspace-navigation"
          aria-label="OurCall sections"
        >
          <button
            type="button"
            className={
              workspaceView === 'calls' ? 'is-active' : ''
            }
            aria-pressed={workspaceView === 'calls'}
            aria-controls="workspace-calls"
            onClick={() => setWorkspaceView('calls')}
          >{t("Calls")} </button>

          <button
            type="button"
            className={
              workspaceView === 'messages' ? 'is-active' : ''
            }
            aria-pressed={workspaceView === 'messages'}
            aria-controls="workspace-messages"
            onClick={() => setWorkspaceView('messages')}
          >{t("Messages")} {notifications.messages > 0 && <span className="social-badge">{notifications.messages}</span>}
          </button>

          <button
            type="button"
            className={workspaceView === 'friends' ? 'is-active' : ''}
            aria-pressed={workspaceView === 'friends'}
            aria-controls="workspace-friends"
            onClick={() => setWorkspaceView('friends')}
          >{t("Friends")} {notifications.requests > 0 && <span className="social-badge">{notifications.requests}</span>}
          </button>
          <button type="button" className={workspaceView==='groups'?'is-active':''} aria-pressed={workspaceView==='groups'} aria-controls="workspace-groups" onClick={()=>setWorkspaceView('groups')}>{t("Groups")}</button>
          <button type="button" className={workspaceView==='spaces'?'is-active':''} aria-pressed={workspaceView==='spaces'} onClick={()=>setWorkspaceView('spaces')}>Spaces</button>
        </nav>

        <div
          id="workspace-communication"
          className="workspace-panel"
          hidden={workspaceView === 'messages' || workspaceView === 'groups' || workspaceView === 'spaces'}
        >
          <ServerStatus key={user.id} userId={user.id} onNotifications={setNotifications} onNotice={handleNotice} onProfile={setUser} workspaceView={workspaceView} onCallOpened={() => setWorkspaceView('calls')} />
        </div>

        <div hidden={workspaceView!=='spaces'}><Spaces user={user} active={workspaceView==='spaces'} onHangout={id=>{setSpaceGroup(id);setWorkspaceView('groups')}}/></div>

        <div id="workspace-groups" className="workspace-panel" hidden={workspaceView!=='groups'}><Groups key={user.id} user={user} onNotice={handleNotice} focusedGroupId={spaceGroup} onClearFocus={()=>setSpaceGroup(null)}/></div>

        <div
          id="workspace-messages"
          className="workspace-panel"
          hidden={workspaceView !== 'messages'}
        >
          {workspaceView === 'messages' && (
            <PrivateChat
              key={user.id}
              user={user}
              unread={notifications.unread}
              onSignedOut={signedOut}
            />
          )}
        </div>
      </div>
    )
  }

  return (
    <main className="auth-shell">
      <section
        className="auth-story"
        aria-label="Welcome to OurCall"
      >
        <div className="auth-brand">
          <div className="auth-brand-mark" aria-hidden="true">
            O
          </div>

          <span>OurCall</span>
        </div>

        <div className="auth-story-copy">
          <span className="auth-eyebrow">
            A LITTLE CLOSER
          </span>

          <h1>
            Your people.
            <br />
            Your space.
          </h1>

          <p>
            A familiar voice. A shared screen. A little time
            together, wherever you are.
          </p>

          <div className="auth-feature-list">
            <span>Audio & video calls</span>
            <span>Screen sharing</span>
            <span>Private messages</span>
          </div>
        </div>

        <p className="auth-story-footer">
          Start with audio. Turn your camera on whenever you
          want.
        </p>
      </section>

      <section
        className="auth-form-area"
        aria-label="Your account"
      >
        {checkError && (
          <div className="auth-connection-error" role="alert">
            <p>{checkError}</p>

            <button type="button" onClick={retrySession}>
              Try again
            </button>
          </div>
        )}

        {emailLink ? (
          <EmailLinkCard
            key={`${emailLink.kind}:${emailLink.token}`}
            link={emailLink}
            onFinish={finishEmailLink}
            onPasswordReset={signedOut}
          />
        ) : (
          <AuthForm
            key={mode}
            mode={mode}
            onAuthenticated={onAuthenticated}
            onModeChange={setMode}
          />
        )}
      </section>
    </main>
  )
}

export default AuthGate