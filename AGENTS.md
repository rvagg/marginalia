# Marginalia agent guide

Marginalia is a local, session-scoped code review sidecar for coding agents. It serves the current Git diff in a browser, accepts inline and general comments, sends those comments to the connected agent client, and returns agent replies to browser threads.

## Runtime shape

```text
Browser <--WebSocket--> HTTP/MCP process <--stdio--> Agent client
```

- `src/server.ts` wires lifecycle, shared state, the HTTP server, diff polling, and MCP stdio transport.
- `src/mcp.ts` defines MCP tools, the pending-comments resource, subscriptions, Claude channel compatibility, and permission relay.
- `src/http.ts` serves `ui/`, exposes HTTP endpoints, and translates WebSocket review events.
- `src/comments.ts` owns the mailbox, safe channel serialization, draining, and thread acknowledgement.
- `src/delivery.ts` works out whether comments will wake the agent, and tells it what to do when they won't.
- `src/diff.ts` builds a complete working-tree diff through a temporary Git index.
- `src/poller.ts` polls only while browser clients exist and prevents overlapping Git work.
- `src/refs.ts` searches branches, tags and recent commits for the base picker.
- `ui/app.js` is the uncompiled browser application.
- `ui/base-picker.js` is the popover that picks what to review against.
- `ui/anchor.js` places comments on their line across re-renders, using patch-style context matching; `src/anchor.test.ts` tests it.
- `ui/panels.js` sizes the file tree and Comments panel, and handles dragging their edges; `src/panels.test.ts` tests the layout.
- `ui/file-paths.js` reads a file's old and new path from its part of the diff.
- `ui/expand.js` reveals the lines a diff hides, by rewriting the diff before it is drawn; `src/expand.test.ts` tests it against git.
- `ui/style.css` owns Marginalia layout and component styles.
- `ui/diff2html-theme.css` contains all overrides of diff2html, including the necessary `!important` rules.

## Contracts that must remain true

### Comment delivery

Every browser comment enters `CommentMailbox` once. Live delivery then uses one signal:

- A subscribed MCP client receives `notifications/resources/updated` for `marginalia://comments/pending`.
- Without a subscription, Claude Code-compatible clients receive `notifications/claude/channel`.
- Claude Code without channels runs `curl` on `GET /api/wait` in the background. The request is held until a comment arrives, and the command's ending wakes the agent, which answers and waits again.
- Clients without either mechanism call `poll_comments`.

Resource reads and waits are non-destructive. A wait returns only comments no earlier wait was given, so one that's killed loses nothing and an unanswered comment doesn't end the next one at once. `poll_comments` and `GET /api/pending-comments` drain the mailbox. Every `reply`, ephemeral or final, acknowledges the thread's comments up to its `message_id` and removes them from the mailbox. Only a final reply joins the thread's record; the page shows an ephemeral one until the agent's next message.

Do not send more than one live signal for a comment. Clients may support several and would receive duplicates; once a command has waited in a review, its comments go to no channel.

Claude Code drops a channel message without an error when the session hasn't loaded marginalia as a channel, and its handshake is the same either way. `start` and `get_url` therefore judge by how the session was launched, and give the agent the command to wait with when channels look to be off: `CLAUDE_CODE_ENTRYPOINT` is `cli` only in a terminal, the one place channels work, and there the development flag has to be on the command line of the Claude Code process above this one. The flag isn't proof: an organisation's policy can still block channels. Any other client counts as live only once it subscribes; until then the agent tells the user to ask for each check, as Codex isn't woken by a background command. The command goes in the process list, so it never carries the token: a review bound to a single LAN address, which would need it, gets no command.

A browser comment, reply or general comment carries a `client_id`. The server handles each `client_id` once and acknowledges it with `ack`, including an `error` when refused, such as a reply to a thread outside the current review. The page keeps the text in its box until the ack. After a lost connection the outcome is unknown, so the box stays locked and any resend reuses its `client_id`; only a refusal or a restarted review frees the text. The page resends after a reconnect to the same review, named by `instance` in `init`, and otherwise offers the unsent text to copy; a new review receives it only when the reviewer submits it again.

### Review replies

When operating through Marginalia:

- Reply to `<channel source="marginalia" ...>` only through the `reply` MCP tool, using the matching `thread_id`.
- Send an ephemeral acknowledgement before investigating or editing.
- Replace it with a concise final reply describing the result.
- Do not duplicate Marginalia replies in the terminal.
- Terminal prompts without a Marginalia channel tag receive normal terminal responses.

### Diff safety

`getCurrentDiff()` stages tracked and untracked files into a per-call temporary index and diffs it against `HEAD`, or the empty tree in a repository without commits. With a base ref it diffs against the merge-base of that ref and `HEAD`, matching a GitHub pull request. The user's real index must never change. Keep each call isolated so concurrent or slow polls cannot contend.

The diff's format doesn't depend on the user's git config. It always has three lines of context, because `ui/expand.js` reads a shorter end as the end of the file, and it shows renames and git's `a/` and `b/` prefixes for `ui/file-paths.js`.

The page knows a file by its new path, never by the label diff2html draws, which merges a rename's two paths. A comment on an old line is sent with the old path, where the agent can read that line. A thread keeps the path it was sent with, and the page finds it after a rename.

### Hidden lines

The page opens hidden lines as GitHub does: 21 at a time from a hunk's header row, or a whole file up to 5,000 lines, past which it shows 40 lines around each hunk. It fetches the file's new version from `GET /api/blob/<id>`, which serves only the blob IDs named in the current diff, so the lines always belong to the diff on screen. An opened line becomes a context line in the diff text itself. Comments, anchors and ranges then need no special case, and nor should new code add one: read lines from the drawn diff. A file whose content isn't what the diff shows, as with a `textconv` filter, can't be opened.

Opened lines are page state: they follow edits to the file, and a reload closes them. The lines of a comment or an unsent draft stay open regardless, with three lines around them as on GitHub, so a thread is marked outdated only when its line has changed. When a thread's line isn't in the diff, or only nearly matches a line there, the page fetches the file once to search it; until then the thread keeps its original anchor.

### Base picker

The page searches with `GET /api/bases?q=`, one request at a time, and holds only the results: up to 50 each of branches, tags and commits from the last 1,000, newest first. A query that names a commit in any way git understands comes first, so Enter takes what was typed. The picker closes when the diff against the chosen base arrives, and shows the error if it can't be used. `init` and `diff` messages carry `from`, the commit the diff starts at; the header shows it beside the base.

### UI boundaries

The browser code is vanilla JavaScript and is served directly. UI changes do not require a TypeScript build, and static assets use `Cache-Control: no-cache`.

The page loads only from its own server. diff2html, marked and highlight.js are exact-pinned dependencies, served under `/vendor/` from the list in `src/vendor.ts`. highlight.js's code arrives inside diff2html's UI bundle, which exposes it only as a `Diff2HtmlUI` instance's `hljs`; comment code blocks use that copy, and highlight.js's own package supplies just the stylesheets. A Content-Security-Policy limits scripts, connections and images to the server, so comment Markdown can't make outbound requests; images in comments render as links. A comment's text is capped at 64 KB, on the page and the server.

Keep normal UI rules in `ui/style.css`. Keep diff2html-specific overrides in `ui/diff2html-theme.css`; do not spread library-fighting selectors into the component stylesheet.

`ui/panels.js` decides the panels' widths and whether each sits beside the diff or slides over it, from the window and the widths the reviewer chose; `ui/style.css` has no breakpoints for them. The Comments panel sits beside the diff while the diff keeps 512px, and the tree at 1012px and wider, as on GitHub. The chosen widths are kept in `localStorage` and a smaller window doesn't overwrite them. While a panel is dragged, files out of view aren't laid out, because rewrapping a large diff can't keep up.

The light theme intentionally tracks GitHub's review palette and proportional UI typography to reduce visual friction. Code remains monospace.

### Lifecycle

The MCP process starts idle unless `MARGINALIA_AUTO_START=1`. The `start` tool accepts optional `dir`, `base`, `port`, `host` and `title` values. Pass `dir`, `base`, `port` and `host` only when the user explicitly requests them; environment variables and defaults handle the rest. Always pass a `title`, a few words naming the session's work: the user's if they give one, otherwise your own. The title belongs to the MCP process, so it outlasts a stop or restart, and the page shows it in its header and tab. With it the header shows the first 8 characters of `CLAUDE_CODE_SESSION_ID`, which Claude Code passes to the servers it starts; a user with several sessions can match it to `claude --resume`.

- `MARGINALIA_PORT`: preferred port, default `0` for an available port.
- `MARGINALIA_HOST`: listen address, default `127.0.0.1`.
- `MARGINALIA_BASE`: default diff base, default `HEAD`.
- `MARGINALIA_AUTO_START`: set to `1` to start against the session working directory.

- `MARGINALIA_TOKEN`: token for browsers on other machines, default random per start; at least 16 base64url characters.
- `MARGINALIA_IDLE_STOP`: stop the review after this long without activity, such as `12h`; unset means never. An invalid value fails `start`.

`src/idle-stop.ts` waits out the idle stop. Activity is whatever shows the user or agent is still working: a submission, resolve, permission decision, base change or opening of hidden lines from the page, a page connecting, a changed diff, or any tool call but `poll_comments`, which a client may run on a loop. The heartbeat ping and a waiting command aren't activity, so an open tab alone doesn't keep a review alive. When it fires, the page gets a `stopped` message with the reason before its socket closes, and `src/idle.ts` records the reason for the agent's next tool call; `poll_comments` gives it once the mailbox is empty. marginalia doesn't push a channel message, which would wake the agent for a turn nobody asked for.

`start` and `get_url` report browser addresses, built from the bound address: a loopback bind as itself, a specific address with `?t=<token>`, and a wildcard as `127.0.0.1` plus each LAN address with the token. The process must exit when its parent closes stdin. Every exit it can observe writes its reason to stderr synchronously, which lands in the client's MCP log; SIGKILL and an out-of-memory kill can't be logged. Signals are logged then re-raised, so the process still dies by the signal. Tools called without a running review return why (`src/idle.ts`: a failed start, a stopped review, or a fresh process), so an agent can explain a vanished server; marginalia never restarts a review on its own. A restart keeps the running review until the new diff succeeds.

`src/poller.ts` polls every 500ms, or at the first step (1, 2, 5, 10, 30s) of at least three times the last diff's duration, so a large repository isn't diffed nonstop. With no browser connected it checks every 500ms. A base change polls at once. The browser status shows a slower pace, and a failing diff as an alert.

### Access

`src/access.ts` decides every API request and WebSocket upgrade; static UI files are public. A browser request must be same-origin: any other `Sec-Fetch-Site` or a foreign `Origin` is refused, whatever else it carries. A loopback peer using a loopback hostname needs no token. Anything else needs the token, as `?t=`, `Authorization: Bearer`, or the WebSocket subprotocol `marginalia.<token>`. The page keeps the token in `localStorage`, never a cookie, which would reach every service on the host. Refuse the WebSocket at the upgrade, before `init` sends any thread. Keep the token out of stderr, which lands in client logs.

## MCP surface

The server exposes:

- `start`: start review for a directory.
- `set_title`: rename the session's review in the browser; an empty title clears it.
- `stop`: stop HTTP and diff polling.
- `reply`: reply to a browser thread; `ephemeral: true` is transient.
- `get_url`: return the active browser URL.
- `show_context`: display a project-relative source range in the browser.
- `poll_comments`: drain queued comments for clients without live delivery.

Protocol changes must preserve standard MCP behavior first, with Claude-specific behavior kept as a compatibility adapter.

Stay on `@modelcontextprotocol/sdk` 1.x until channels are handled on MCP revision 2026-07-28. Claude Code doesn't register a channel for a server that negotiates that revision, so live delivery to Claude Code would stop without an error. SDK 1.x negotiates 2025-11-25 at most.

## Development

Requirements: Node.js 24 or newer. TypeScript uses strict ESM with `NodeNext` resolution.

```bash
npm install
npm run build
npm test
```

- Source and tests live together under `src/`; generated `dist/` output is gitignored.
- `npm test` builds, then runs all compiled `node:test` files.
- Add tests for observable protocol or mailbox behavior. Cover subscribed and unsubscribed delivery separately when changing comment flow.
- Verify UI changes in a browser against the live server. A passing TypeScript build does not verify rendering or interaction.
- Do not edit generated `dist/` files.
