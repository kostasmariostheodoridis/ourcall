import { DEFAULT_LOCAL_ORIGIN } from './security.js'
import nodemailer from 'nodemailer'
import { loadEnvFile } from 'node:process'
import { fileURLToPath } from 'node:url'

try {
  loadEnvFile(fileURLToPath(new URL('./.env', import.meta.url)))
} catch (error) {
  if (error.code !== 'ENOENT') throw error
}

export const EMAIL_VERIFICATION_TTL = 24 * 60 * 60 * 1000
export const PASSWORD_RESET_TTL = 30 * 60 * 1000

function requiredSetting(name) {
  const value = process.env[name]?.trim()

  if (!value) {
    throw new Error(`Missing server setting: ${name}`)
  }

  return value
}

function emailAddress(value) {
  if (
    typeof value !== 'string' ||
    value.length > 254 ||
    !/^[^\s<>@,;]+@[^\s<>@,;]+\.[^\s<>@,;]+$/.test(value)
  ) {
    throw new Error('Invalid email address.')
  }

  return value.trim().toLowerCase()
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[character])
}

let transport

function getTransport() {
  if (transport) return transport

  const port = Number(requiredSetting('SMTP_PORT'))
  const secureSetting = requiredSetting('SMTP_SECURE')

  if (
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535 ||
    !['true', 'false'].includes(secureSetting)
  ) {
    throw new Error('Invalid SMTP_PORT or SMTP_SECURE setting.')
  }

  transport = nodemailer.createTransport({
    host: requiredSetting('SMTP_HOST'),
    port,
    secure: secureSetting === 'true',
    requireTLS: secureSetting === 'false',
    auth: {
      user: emailAddress(requiredSetting('SMTP_USER')),
      pass: requiredSetting('SMTP_PASS'),
    },
    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 30000,
    disableFileAccess: true,
    disableUrlAccess: true,
    logger: false,
    debug: false,
  })

  return transport
}

function accountLink(action, token) {
  if (!/^[a-f0-9]{64}$/.test(token)) {
    throw new Error('Invalid email link token.')
  }

  const url = new URL(process.env.PUBLIC_APP_URL || DEFAULT_LOCAL_ORIGIN)
  const local = [
    'localhost',
    '127.0.0.1',
    '[::1]',
  ].includes(url.hostname)

  if (
    (
      url.protocol !== 'https:' &&
      !(local && url.protocol === 'http:')
    ) ||
    url.username ||
    url.password
  ) {
    throw new Error(
      'PUBLIC_APP_URL must use HTTPS, or HTTP on localhost.',
    )
  }

  url.search = ''
  url.hash = `${action}=${token}`

  return url.toString()
}

async function deliver({ to, subject, text, html }) {
  const recipient = emailAddress(to)

  const result = await getTransport().sendMail({
    from: requiredSetting('MAIL_FROM'),
    to: recipient,
    subject,
    text,
    html,
    disableFileAccess: true,
    disableUrlAccess: true,
  })

  if (!result.accepted?.length || result.rejected?.length) {
    throw new Error(
      'The email provider did not accept the recipient.',
    )
  }
}

function emailTemplate({
  title,
  description,
  button,
  link,
  note,
}) {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
</head>
<body style="margin:0;padding:32px 16px;background:#0b0d14;font-family:Arial,sans-serif;color:#f4f3ff">
  <table role="presentation" style="width:100%;max-width:520px;margin:auto;border:1px solid #303548;border-radius:20px;background:#131620">
    <tr>
      <td style="padding:32px">
        <p style="margin:0 0 24px;color:#b8a7ff;font-size:22px;font-weight:bold">
          OurCall
        </p>

        <h1 style="margin:0 0 16px;font-size:26px;color:#f4f3ff">
          ${escapeHtml(title)}
        </h1>

        <p style="color:#b5bad0;line-height:1.7">
          ${escapeHtml(description)}
        </p>

        <p style="margin:28px 0">
          <a href="${escapeHtml(link)}" style="display:inline-block;padding:14px 20px;border-radius:10px;background:#9479ee;color:#ffffff;text-decoration:none;font-weight:bold">
            ${escapeHtml(button)}
          </a>
        </p>

        <p style="color:#b5bad0;font-size:13px;line-height:1.7">
          ${escapeHtml(note)}
        </p>

        <p style="color:#8f96ad;font-size:12px;line-height:1.7">
          If the button does not work, copy this link into your browser:
        </p>

        <p style="font-size:12px;line-height:1.7;overflow-wrap:anywhere;word-break:break-all">
          <a href="${escapeHtml(link)}" style="color:#c3b4ff">
            ${escapeHtml(link)}
          </a>
        </p>
      </td>
    </tr>
  </table>
</body>
</html>`
}

export async function verifyMailConnection() {
  await getTransport().verify()
}

export async function sendTestEmail() {
  await deliver({
    to: emailAddress(requiredSetting('SMTP_USER')),
    subject: 'OurCall — email connection test',
    text:
      'Your OurCall server can send emails successfully. ' +
      'This is a test message; no account changes were made.',
    html:
      '<h2>OurCall</h2>' +
      '<p>Your server can send emails successfully.</p>' +
      '<p>This is a test message; no account changes were made.</p>',
  })
}

export async function sendVerificationEmail({ to, token }) {
  const link = accountLink('verify-email', token)
  const title = 'Verify your email'

  const description =
    'Confirm this email address to connect it to your OurCall account.'

  const note =
    'This link expires in 24 hours and can be used once. ' +
    'If you did not request this, ignore this email.'

  await deliver({
    to,
    subject: 'OurCall — verify your email',
    text: `${title}\n\n${description}\n\n${link}\n\n${note}`,
    html: emailTemplate({
      title,
      description,
      button: 'Verify email',
      link,
      note,
    }),
  })
}

export async function sendPasswordResetEmail({ to, token }) {
  const link = accountLink('reset-password', token)
  const title = 'Reset your password'

  const description =
    'Use the link below to choose a new password for your OurCall account.'

  const note =
    'This link expires in 30 minutes and can be used once. ' +
    'If you did not request a password reset, ignore this email. ' +
    'Your password has not changed.'

  await deliver({
    to,
    subject: 'OurCall — reset your password',
    text: `${title}\n\n${description}\n\n${link}\n\n${note}`,
    html: emailTemplate({
      title,
      description,
      button: 'Reset password',
      link,
      note,
    }),
  })
}