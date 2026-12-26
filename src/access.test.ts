import assert from 'node:assert/strict'
import type { IncomingMessage } from 'node:http'
import type { NetworkInterfaceInfo } from 'node:os'
import { test } from 'node:test'
import { browserUrls, checkAccess, isLoopbackAddress, isValidToken, loopbackUrl } from './access.js'

const TOKEN = 'secret-token-1234'

function req(headers: Record<string, string>, { url = '/', from = '127.0.0.1' } = {}): IncomingMessage {
  return { headers, url, socket: { remoteAddress: from } } as unknown as IncomingMessage
}

test('this machine needs no token', () => {
  for (const host of ['127.0.0.1:3456', 'localhost:3456', '[::1]:3456', '127.0.0.2:3456', 'localhost:9000']) {
    assert.equal(checkAccess(req({ host }), TOKEN), 'allow', host)
  }
  assert.equal(checkAccess(req({ host: 'localhost:3456', origin: 'http://localhost:3456', 'sec-fetch-site': 'same-origin' }), TOKEN), 'allow')
  assert.equal(checkAccess(req({ host: 'localhost:3456', 'sec-fetch-site': 'none' }), TOKEN), 'allow')
  assert.equal(checkAccess(req({ host: '127.0.0.1:3456' }, { from: '::ffff:127.0.0.1' }), TOKEN), 'allow')
})

test('other web pages are refused', () => {
  const host = '127.0.0.1:3456'
  assert.equal(checkAccess(req({ host, origin: 'https://evil.example' }), TOKEN), 'deny')
  assert.equal(checkAccess(req({ host, origin: 'http://127.0.0.1:3000' }), TOKEN), 'deny')
  assert.equal(checkAccess(req({ host, origin: 'null' }), TOKEN), 'deny')
  assert.equal(checkAccess(req({ host, 'sec-fetch-site': 'cross-site' }), TOKEN), 'deny')
  // Another port on this host is same-site, and an image request carries no Origin.
  assert.equal(checkAccess(req({ host, 'sec-fetch-site': 'same-site' }), TOKEN), 'deny')
  // DNS rebinding: the page is same-origin with its own hostname, which isn't loopback.
  assert.equal(checkAccess(req({ host: 'evil.example:3456', origin: 'http://evil.example:3456' }), TOKEN), 'deny')
  // A token doesn't excuse a foreign origin.
  assert.equal(checkAccess(req({ host, origin: 'https://evil.example' }, { url: `/?t=${TOKEN}` }), TOKEN), 'deny')
})

test('other machines need the token', () => {
  const remote = { from: '192.168.1.9' }
  const host = '192.168.1.5:3456'
  assert.equal(checkAccess(req({ host }, remote), TOKEN), 'deny')
  assert.equal(checkAccess(req({ host: 'localhost:3456' }, remote), TOKEN), 'deny')
  assert.equal(checkAccess(req({ host }, { ...remote, url: '/api/diff?t=wrong' }), TOKEN), 'deny')
  assert.equal(checkAccess(req({ host }, { ...remote, url: `/api/diff?t=${TOKEN}` }), TOKEN), 'allow')
  assert.equal(checkAccess(req({ host, authorization: `Bearer ${TOKEN}` }, remote), TOKEN), 'allow')
  assert.equal(checkAccess(req({ host, 'sec-websocket-protocol': `marginalia, marginalia.${TOKEN}` }, remote), TOKEN), 'allow')
  assert.equal(checkAccess(req({ host, 'sec-websocket-protocol': 'marginalia, marginalia.wrong' }, remote), TOKEN), 'deny')
  // A cookie isn't a credential: one would reach every service on the host.
  assert.equal(checkAccess(req({ host, cookie: `marginalia_3456=${TOKEN}` }, remote), TOKEN), 'deny')
})

test('tokens must need no encoding', () => {
  assert.equal(isValidToken('abcDEF0123456789_-'), true)
  for (const t of ['short', 'has+plus0123456789', 'has&amp0123456789', 'has#hash0123456789', 'has space 0123456789']) {
    assert.equal(isValidToken(t), false, t)
  }
})

test('loopback addresses', () => {
  for (const a of ['127.0.0.1', '127.1.2.3', '::1', '::ffff:127.0.0.1']) assert.equal(isLoopbackAddress(a), true, a)
  for (const a of ['192.168.1.5', '::ffff:10.0.0.1', '0.0.0.0', '127.evil.example', undefined]) assert.equal(isLoopbackAddress(a), false, String(a))
})

test('commands on this machine get an address only when it needs no token', () => {
  assert.equal(loopbackUrl('127.0.0.1', 3456), 'http://127.0.0.1:3456')
  assert.equal(loopbackUrl('0.0.0.0', 3456), 'http://127.0.0.1:3456')
  assert.equal(loopbackUrl('192.168.1.5', 3456), undefined)
})

test('reported URLs match the bound address', () => {
  const nic = (address: string, family: 'IPv4' | 'IPv6', internal = false) => ({ address, family, internal }) as NetworkInterfaceInfo
  const interfaces = {
    lo: [nic('127.0.0.1', 'IPv4', true), nic('::1', 'IPv6', true)],
    eth0: [nic('192.168.1.5', 'IPv4'), nic('2001:db8::5', 'IPv6'), nic('fe80::5', 'IPv6')],
    docker0: [nic('172.17.0.1', 'IPv4')]
  }
  assert.equal(browserUrls('127.0.0.1', 3456, TOKEN, interfaces), 'http://127.0.0.1:3456')
  assert.equal(browserUrls('127.0.0.2', 3456, TOKEN, interfaces), 'http://127.0.0.2:3456')
  assert.equal(browserUrls('::1', 3456, TOKEN, interfaces), 'http://[::1]:3456')
  assert.equal(browserUrls('192.168.1.5', 3456, TOKEN, interfaces), `http://192.168.1.5:3456/?t=${TOKEN} (other machines)`)
  assert.equal(browserUrls('2001:db8::5', 3456, TOKEN, interfaces), `http://[2001:db8::5]:3456/?t=${TOKEN} (other machines)`)
  assert.equal(browserUrls('0.0.0.0', 3456, TOKEN, interfaces), [
    'http://127.0.0.1:3456 (this machine)',
    `http://192.168.1.5:3456/?t=${TOKEN} (other machines)`
  ].join('\n'))
  assert.equal(browserUrls('::', 3456, TOKEN, interfaces), [
    'http://127.0.0.1:3456 (this machine)',
    `http://192.168.1.5:3456/?t=${TOKEN} (other machines)`,
    `http://[2001:db8::5]:3456/?t=${TOKEN} (other machines)`
  ].join('\n'))
})
