export function turnTlsUrl(value) {
  if (!value) return null
  if (!/^turns:[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?:[0-9]{1,5}\?transport=tcp$/i.test(value)) throw new Error('TURN_TLS_URL must be turns:hostname:port?transport=tcp.')
  const port = Number(value.match(/:([0-9]+)\?/)[1])
  if (port < 1 || port > 65535) throw new Error('TURN_TLS_URL port is invalid.')
  return value
}
