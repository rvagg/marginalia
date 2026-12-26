import { timingSafeEqual } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import type { NetworkInterfaceInfo } from 'node:os'

// Who may use the review API and WebSocket. Any web page can reach a local
// port, so the browser's own headers decide: a browser request must come from
// this page's origin, and a request on this machine needs a loopback hostname
// (defeating DNS rebinding). Anything else must carry the session token.
//
// The page keeps the token in localStorage, which is scoped to its origin, and
// sends it as a WebSocket subprotocol or a bearer header; a cookie would reach
// every service on the host.

export type Verdict = 'allow' | 'deny'

export const WS_PROTOCOL = 'marginalia'
const WS_TOKEN_PREFIX = 'marginalia.'

const TOKEN_FORMAT = /^[A-Za-z0-9_-]{16,}$/

// Tokens travel in URLs and WebSocket subprotocols, so they must need no encoding.
export function isValidToken(token: string): boolean {
  return TOKEN_FORMAT.test(token)
}

export function isLoopbackAddress(address: string | undefined): boolean {
  if (!address) return false
  const v4 = address.startsWith('::ffff:') ? address.slice(7) : address
  return /^127\.\d+\.\d+\.\d+$/.test(v4) || address === '::1'
}

function isLoopbackHostname(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '[::1]' || isLoopbackAddress(hostname)
}

function hostname(host: string | undefined): string | undefined {
  if (!host) return undefined
  try {
    return new URL(`http://${host}`).hostname
  } catch {
    return undefined
  }
}

function presentedTokens(req: IncomingMessage): string[] {
  const tokens: string[] = []
  const query = new URL(req.url ?? '/', 'http://x').searchParams.get('t')
  if (query) tokens.push(query)
  const auth = req.headers.authorization
  if (auth?.startsWith('Bearer ')) tokens.push(auth.slice(7).trim())
  for (const p of String(req.headers['sec-websocket-protocol'] ?? '').split(',')) {
    const v = p.trim()
    if (v.startsWith(WS_TOKEN_PREFIX)) tokens.push(v.slice(WS_TOKEN_PREFIX.length))
  }
  return tokens
}

function tokenMatches(candidate: string, token: string): boolean {
  const a = Buffer.from(candidate)
  const b = Buffer.from(token)
  return a.length === b.length && timingSafeEqual(a, b)
}

export function checkAccess(req: IncomingMessage, token: string): Verdict {
  const { host, origin } = req.headers
  // Browsers mark their requests; a page on another port of this host is
  // same-site, and its image or form requests may carry no Origin. Tools send
  // neither header.
  const site = req.headers['sec-fetch-site']
  if (site !== undefined && site !== 'same-origin' && site !== 'none') return 'deny'
  if (origin !== undefined && origin !== `http://${host}`) return 'deny'

  const name = hostname(host)
  if (name && isLoopbackHostname(name) && isLoopbackAddress(req.socket.remoteAddress)) return 'allow'

  return presentedTokens(req).some(t => tokenMatches(t, token)) ? 'allow' : 'deny'
}

// Container and VM bridges: reachable only from this machine, which needs no token.
const VIRTUAL_INTERFACE = /^(docker|br-|veth|virbr|cni|flannel|podman)/

function urlHost(address: string): string {
  return address.includes(':') ? `[${address}]` : address
}

/** The address that reaches the server from this machine without a token, if it listens on one. */
export function loopbackUrl(boundHost: string, port: number): string | undefined {
  if (isLoopbackAddress(boundHost)) return `http://${urlHost(boundHost)}:${port}`
  return boundHost === '0.0.0.0' || boundHost === '::' ? `http://127.0.0.1:${port}` : undefined
}

/**
 * The addresses a browser can open, one per line: loopback without the token,
 * any other address with it. A wildcard bind lists this machine's LAN
 * addresses: IPv4, plus global IPv6 when bound to `::`.
 */
export function browserUrls(
  boundHost: string,
  port: number,
  token: string,
  interfaces: NodeJS.Dict<NetworkInterfaceInfo[]>
): string {
  const local = loopbackUrl(boundHost, port)
  const withToken = (address: string) => `http://${urlHost(address)}:${port}/?t=${token} (other machines)`
  if (local === undefined) return withToken(boundHost)
  if (isLoopbackAddress(boundHost)) return local
  const lan = Object.entries(interfaces)
    .filter(([name]) => !VIRTUAL_INTERFACE.test(name))
    .flatMap(([, infos]) => infos ?? [])
    .filter(i => !i.internal && (i.family === 'IPv4' || (boundHost === '::' && !i.address.startsWith('fe80:'))))
    .map(i => withToken(i.address))
  return [`${local} (this machine)`, ...lan].join('\n')
}
