// The page's connection to the server, made again whenever it is lost.

const TOKEN_KEY = 'marginalia-token'
const CONNECT_TIMEOUT_MS = 5000
const REPLY_TIMEOUT_MS = 5000
const PING_MS = 30000
// A review that stays away this long has most likely stopped for good.
const GONE_MS = 10000

/**
 * @param {object} options
 * @param {(msg: object) => void} options.onMessage
 * @param {() => void} options.onOpen
 * @param {() => void} options.onLost
 * @param {(status: string, advice: string) => void} options.onTrouble given why there's no connection, in short and for a reader who has nothing else to look at
 */
export function createConnection({ onMessage, onOpen, onLost, onTrouble }) {
  let ws
  // Set once this socket's init names the review a submission would reach.
  let ready = false
  let disconnectedAt = null
  // When the page last handled a message; a long render mustn't pass for a dead socket.
  let lastHeard = 0
  // Why the server stopped the review, when it said so before closing.
  let stoppedWhy = null
  // Whether the server wouldn't take this page's token.
  let refused = false

  // A token for browsers on other machines arrives once as ?t=. localStorage
  // scopes it to this origin; the address bar drops it.
  const params = new URLSearchParams(location.search)
  if (params.has('t')) {
    localStorage.setItem(TOKEN_KEY, params.get('t'))
    params.delete('t')
    history.replaceState(null, '', location.pathname + (params.size ? '?' + params : '') + location.hash)
  }
  // WebSocket throws if given other characters, as from a mangled link.
  if (!/^[\w-]+$/.test(localStorage.getItem(TOKEN_KEY))) localStorage.removeItem(TOKEN_KEY)

  function connect() {
    const token = localStorage.getItem(TOKEN_KEY)
    ws = new WebSocket('ws://' + location.host + '/', token ? ['marginalia', 'marginalia.' + token] : ['marginalia'])
    // A frozen server accepts the connection and never answers.
    const socket = ws
    setTimeout(() => {
      if (ws === socket && socket.readyState === WebSocket.CONNECTING) dropConnection()
    }, CONNECT_TIMEOUT_MS)
    ws.onopen = () => {
      disconnectedAt = null
      stoppedWhy = null
      refused = false
      document.body.classList.remove('mg-offline')
      onOpen()
    }
    ws.onclose = disconnected
    ws.onmessage = (e) => {
      lastHeard = Date.now()
      onMessage(JSON.parse(e.data))
      lastHeard = Date.now()
    }
  }

  function disconnected() {
    ready = false
    disconnectedAt ??= Date.now()
    document.body.classList.add('mg-offline')
    onLost()
    explain()
    // A refused handshake looks like any other close; ask the server which it was.
    fetchApi('/api/access').then((res) => {
      refused = res.status === 403
      if (!refused) return
      localStorage.removeItem(TOKEN_KEY)
      explain()
    }, () => { refused = false })
    setTimeout(connect, 2000)
  }

  function explain() {
    if (refused) {
      onTrouble('not authorised: open the URL the agent gives you', 'This link is out of date, or is missing its token. Ask the agent for the URL: it can change each time the review starts.')
    } else if (stoppedWhy) {
      onTrouble(`stopped ${stoppedWhy}: ask the agent to start it again`, `The review stopped ${stoppedWhy}. Ask the agent to start it again.`)
    } else if (Date.now() - disconnectedAt < GONE_MS) {
      onTrouble('disconnected, retrying', "Can't reach marginalia. Trying again...")
    } else {
      onTrouble('disconnected: ask the agent for a new URL', `Still can't reach marginalia at ${location.host}. Check your network, or ask the agent for a new URL. This page keeps trying.`)
    }
  }

  // A socket that went quiet, as after the computer sleeps, may never close by itself.
  function dropConnection() {
    ws.onopen = null
    ws.onclose = null
    ws.onmessage = null
    ws.close()
    disconnected()
  }

  function fetchApi(path) {
    const token = localStorage.getItem(TOKEN_KEY)
    return fetch(path, token ? { headers: { Authorization: 'Bearer ' + token } } : {})
  }

  function send(msg) {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(msg))
    }
  }

  // Before init, an open socket may belong to a different review.
  function request(msg, answered) {
    if (!ready || ws.readyState !== WebSocket.OPEN) return false
    ws.send(JSON.stringify(msg))
    awaitReply(answered)
    return true
  }

  // Drops the connection when answered() stays false and the socket stays
  // silent for REPLY_TIMEOUT_MS. A busy or throttled page runs this late; the
  // reply may be queued behind it, so it waits again rather than drop.
  function awaitReply(answered) {
    const socket = ws
    let due = Date.now() + REPLY_TIMEOUT_MS
    const check = () => {
      if (answered() || ws !== socket) return
      const late = Date.now() - due > 1000
      const quiet = Date.now() - lastHeard
      if (late || quiet < REPLY_TIMEOUT_MS) {
        due = Date.now() + REPLY_TIMEOUT_MS
        setTimeout(check, REPLY_TIMEOUT_MS)
      } else {
        dropConnection()
      }
    }
    setTimeout(check, REPLY_TIMEOUT_MS)
  }

  // A connection that dies while nothing is being sent shows within a ping.
  setInterval(() => {
    const sentAt = Date.now()
    request({ type: 'ping' }, () => lastHeard >= sentAt)
  }, PING_MS)

  return {
    connect,
    fetchApi,
    /** Sends what the reviewer can simply do again. Comments go through the outbox. */
    send,
    /**
     * Sends what the server has to answer. If it goes quiet instead, the
     * connection is dropped. Returns false if no review is there to take it.
     */
    request,
    isReady: () => ready,
    /** This connection's init has been handled. */
    setReady() { ready = true },
    /** The server is about to close the connection, and said why. */
    setStopped(why) { stoppedWhy = why }
  }
}
