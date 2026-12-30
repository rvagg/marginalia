# Persistent server

Draft for discussion. None of this is built.

One marginalia runs on each machine and holds the review of every agent session, at one address. Agents come and go. A review with something in it stays listed until you archive it, and archived ones are kept.

```text
claude --stdio--> connector --+
codex  --stdio--> connector --+--> marginalia serve <--> browser, menu bar
omp    --stdio--> connector --+            |
                                 ~/.marginalia/reviews/
```

## What changes for you

- Open an agent in a project and its review is already listed. You don't ask for it.
- If nothing but the diff was ever in it, it goes when the agent does. A comment from you, or a thread or drawing from the agent, makes it one to keep.
- You pair each browser once, with a short code. After that, links just work.
- `/` has every review, with a column to switch between them. Each also has its own address, `/r/<id>`, which survives restarts of the agent, the server and the machine.
- When the agent has gone from a review that's kept, the diff is still live and you can still comment. The comments wait, and the list says when the agent was last seen.
- Archiving a review takes it off the list. It's still there to find, and it comes back if its agent needs you.
- If the server isn't running, marginalia works as it does today, but saves its reviews.

## The connector

The MCP command in each agent's config stays the same. When it starts, it looks for the server's socket. If the server answers, the command sends one line describing the session, then only copies messages between the two.

It has to remain a local process, because Claude Code only accepts channel messages from a server that it started itself. It's also the only part that can see:

- the session's folder and `MARGINALIA_*` settings
- `CLAUDE_CODE_SESSION_ID`, and how Claude Code was launched, which decides how comments are delivered
- when the agent exits

The tools and instructions come from the server, so the connector rarely needs to change. When the server restarts after an update, each connector answers any waiting request with an error, reconnects, repeats its agent's handshake, and tells the agent that the tools may have changed. Claude Code then fetches them again. An open session keeps the instructions it started with.

That first line carries a version number from the first release, because a session may stay open for weeks while the server is updated under it.

With no server, the connector is joined to the same code inside its own process, and a review starts when you ask for one.

## Keeping both forms working

marginalia has two forms: persistent, as `marginalia serve`, and local, inside a session's own process. You'll mostly use one, so you wouldn't notice the other breaking. That's prevented by sharing nearly all the code, running the same tests on both, and a few rules for changes.

### One program

The local form is the persistent server with one session in it. Both are made of the same three parts:

```text
agent <--stdio--> connector <--stream--> host <--HTTP--> browser
                                          |
                                       reviews
```

- **Connector:** describes the session, then copies messages.
- **Host:** holds the reviews, serves their pages and saves them.
- **Review:** one review's diff, threads, drawings and waiting comments.

The stream is a Unix socket to the server, or a pair of streams in memory. A trial with marginalia's current MCP code ran the same scenario over both. Two agents each got only their own comments, an agent's subscription survived a restart of the host, and a session that began locally moved to the socket.

These are all the differences:

| | Local | Persistent |
|---|---|---|
| Stream from the connector | In memory | Unix socket |
| A review opens | When you ask | When a session connects |
| It stops | With its session | When you stop it |
| Port | Any free one | Always the same |
| Browser access | A token for each start | A key for each paired browser |
| `/` shows | The review | The column of sessions |
| After an unexpected error | Logs it and carries on, as nothing would restart it | Logs it and exits, to be restarted |

Each is a value or an object given to the host as it starts. Only the code that starts a host knows which form it is.

A review's page is the same in both, at `/r/<id>`. It shows its own light and dark switch when it isn't inside the frame, which also happens with the persistent server.

### Describing the session

Today marginalia reads the session's folder, its ID and how Claude Code was launched from its own process. In the persistent server, the same code would read the server's folder and environment, and the bug would only show there. So the connector reads them once and sends them as the session's description, and everything else uses that.

`MARGINALIA_BASE` belongs to the session. The port, host, token and idle stop belong to the process that serves the page, so a `start` that asks the persistent server for a port or host is told that it already has an address.

### Sharing the saved reviews

Both forms save to the same folder, so a review begun in one can continue in the other. Only one process may write to a review at a time. It claims the review while it's open, and the claim ends with the process, as [Limits](#limits) describes. The other form links to the review where it's open.

### Tests

- **Shared scenarios** run marginalia as an agent does, as a real process over stdio, with a WebSocket as the page. They cover starting, commenting, each way of delivering a comment, replies, threads from the agent, drawings, permission prompts, reloading and restoring. Each scenario runs once for each form, and only the setup differs.
- **Tests for each form** cover the table above. Local: it exits with its agent and frees its port. Persistent: pairing, two agents at once, and an agent that leaves and returns.
- **Tests between the forms** cover a session that opens before the server, a server that restarts under an open session, a request that was waiting when it did, and a review saved by one form and opened by the other. A sample of the connector's first line is kept from every version that changes it, and the server has to accept them all.
- **A check on the source** fails if anything but the connector and the code that starts a host reads `process.env`, `process.cwd()`, `process.ppid` or stdin. Passing the environment on to git is the exception.

CI runs all of them on every PR.

`MARGINALIA_HOME` says where the socket and saved reviews are, `~/.marginalia` by default. Each test has its own, so tests never touch your server or your reviews. With an empty one, marginalia runs locally, so a branch can be tried beside your server. It's described in `AGENTS.md`, for developing marginalia, and not in the README.

### Rules for changes

These go in `AGENTS.md`, where agents that write or review a change will read them:

- A feature goes in the review or the host, with a shared scenario.
- Code never asks which form it's running in. A new difference needs a reason, a row in the table and a test for each form.
- A branch is demonstrated locally, unless it changes the persistent server. The local form then gets used with most PRs.

The persistent server is for macOS and Linux at first. Windows keeps the local form, which CI already tests there.

## Networking and background work

A server that runs for weeks turns small faults into large ones. I tested marginalia 0.23.0 against five, and each does harm already:

| Fault | What happens today |
|---|---|
| git hangs during a diff | The page's diff never updates again, even once git works |
| A page stops answering, as when a laptop sleeps | The working tree is diffed twice a second for as long as the page is gone |
| The agent closes while a page isn't answering | marginalia takes 30 seconds to exit |
| The agent closes while git hangs on a search from the page | marginalia was still running 40 seconds later, when I ended the test |
| A signal stops marginalia during a diff | A hung git keeps running, and a temporary folder is left behind |

These get fixed first, in marginalia as it is.

### Rules

- **Every wait has a limit**, and something definite happens when it's reached.
- **Every retry slows down.** There's one attempt at a time. The delay doubles up to a maximum, with some randomness so that many sessions don't all return at once. It resets only when the other end has answered properly. If connecting were enough, a server that accepts and then fails would be retried in a tight loop.
- **An action isn't repeated automatically.** A tool call may have worked before its connection was lost, so the agent gets an error that says so, and decides. The page can resend a comment, because the server handles each `client_id` once.
- **Every queue has a limit.** A page that falls behind skips to the newest diff.
- **An error can't cause another.** A failed write to the log isn't logged, and an error is never answered with an error.
- **Idle means idle.** Only a review that someone is looking at is diffed. The others catch up when they're shown.

### Limits

| Wait | Limit | Then |
|---|---|---|
| Connector looking for the server | 1 second to connect, 2 more for an answer | It runs locally. `start` says if a server is there but not answering |
| Connector reconnecting | 0.25 seconds between attempts, rising to 30 | It keeps trying every 30 seconds while its agent is open |
| Connector checking the server | A ping every 15 seconds, two missed | The connection is closed, and waiting requests get an error |
| Server waiting for a connector's first line | 2 seconds, 64 KB | The connection is closed |
| Server checking a page | A ping every 30 seconds, three missed, as a large diff on a slow link holds up the answers | The page is dropped, and reconnects when it wakes |
| Data waiting to go to one page | 32 MB | The page is dropped |
| A git command | 10 seconds for a lookup, 2 minutes for a diff | It's killed, the page shows the error, and the next poll tries again |
| git commands running at once | 4 across all reviews | The rest wait their turn |
| A process asking who has a saved review open | 1 second | If the connection is refused, the review is free. If there's no answer it's left alone, because a frozen process may wake and write to it |
| Stopping | 5 seconds | The process exits anyway |

The numbers are first guesses. They're kept in one file, and tests pass in shorter ones.

A command that waits for comments is the exception. It has no limit, and ends when a comment arrives, its review stops or its connection closes.

Every git command goes through one function. It sets the limit, gives git no input, turns off password prompts, and kills whatever git started along with git. The check on the source fails if other code runs a command.

### Behaving as a service

`marginalia serve` does what launchd and systemd expect of a service:

- It stays in the foreground and logs to stderr. launchd's documentation says a job must not put itself in the background.
- On SIGTERM, SIGINT or SIGHUP it takes no more connections, tells pages and connectors, kills any git, finishes the write in progress and removes its socket and temporary folder. A second signal ends it at once.
- If a server is already running, it says so and exits with 0. A service manager that restarts failures then leaves it alone.
- After an unexpected error it exits with 1 and is restarted. launchd waits 10 seconds between starts by default, and our systemd unit sets a delay too. A saved review that can't be read is listed as damaged and skipped, so one bad file can't cause a loop of restarts.
- It takes its port before touching the socket. Only one process can hold the port, so only that one replaces a socket left by a crash.
- Its files are readable only by you. Temporary folders go in `MARGINALIA_HOME`, and any left by a crash are removed at the next start.
- It logs a repeated error once, because launchd doesn't trim a job's log file.

The connector exits when its agent does, within 2 seconds whatever the server is doing. It never starts a server.

### Tests for faults

Each rule and limit has a test that causes the fault: a git that hangs, a server that accepts and says nothing, one that accepts and hangs up, a frozen page, a killed server that leaves its socket, a closed stderr, a second server, a signal during a diff. For retries, the test counts the attempts.

Every end-to-end test finishes by checking that marginalia has exited and left no process, socket or temporary folder. The test command and the CI jobs get time limits, so a hang fails quickly.

## Starting

| When | What happens | What the agent says |
|---|---|---|
| A session opens and the server is running | The connector joins it, and the review is listed | Nothing |
| A session opens and there's no server | Nothing yet, unless `MARGINALIA_AUTO_START` is set | Nothing |
| You ask for marginalia, and the session is on the server | Nothing new to start | "It's in your persistent server", with the address |
| You ask for marginalia, and there's no server | A review starts in the session's own process | "No persistent server found, so I started one for this session", with the address |

With a server, `start` therefore mostly answers "where is it?". It still sets the title, and opens another review if you name a different folder.

`start` looks for the server again each time, so a session that opened before the server did joins it when you ask. A review already running in the session's own process stays there until the session restarts.

If a server has run on the machine before but doesn't answer, the agent says that it isn't running. Otherwise you'd look for the session in your usual tab and not find it.

When there's no server, the message also suggests `marginalia serve`, at most once a day.

The README will show how to start the server at login with launchd and systemd. An install command can come later. On a Mac, a background service may have to be granted access to `~/Documents` and similar folders separately from your terminal.

## Sessions and their reviews

The agent's own session ID is how you find a review from a session, or a session from a review. Every review shows the ID of each session that has worked on it, with the command that resumes it, such as `claude --resume <id>`. You can search the list for an ID, and `/s/<id>` opens the review that session last worked on.

So marginalia has to know the right ID however the session was matched. I tested what each client tells it:

| Session | At launch | In the agent's shell |
|---|---|---|
| Claude Code, new or resumed with `-r` | Right | Right |
| Claude Code, continued with `-c` | Wrong: it matches no saved session (tested with `claude -p -c`) | Right |
| Claude Code after `/clear` | The ID from before (from its docs) | Right (from its docs) |
| Codex, new or resumed | Nothing, but right with each tool call | Right |
| omp | Nothing. If Claude Code started it, it passes on Claude's ID | Not confirmed |

The agent's shell fills the gaps. `start` takes a `session`, and marginalia asks the agent for it when the client gives none, or when Claude Code's command line has `-c`. It can't see a `/clear`, but a `SessionStart` hook can report the ID after both, without the agent. An ID that hasn't been confirmed is never shown as a resume command, because it might not work. `CLAUDE_CODE_SESSION_ID` only counts if the client is Claude Code.

A session finds its review in one of three ways, in this order:

1. **By ID**, when marginalia knows it.
2. **By the agent.** A resumed conversation still contains its review's address, so `start` takes a review ID.
3. **By you.** When a session opens in a folder whose earlier review has no agent, its page offers to continue that one.

marginalia never picks a review by folder alone, since two sessions often share one. The second and third ways also let a fresh agent take over an old review, which then lists both sessions.

## What is saved

A review is saved from the moment one of you adds something to it: a comment of yours, or a thread or drawing from the agent. Until then it's only a view of the working tree, with nothing to lose. It's listed while its agent is connected or a page has it open, then it's gone. Looking at the diff, or giving the review a title or base, doesn't save it.

This also keeps the history to reviews worth finding. Every `claude -p` or `codex exec` run starts a connector, and omp started two or three in each test run.

If an agent comes back to a review that wasn't saved, it gets a new one with a new address. `/s/<id>` works either way, as it goes by the session.

Each review has a folder in `~/.marginalia/reviews/`, with a log that is only ever added to: messages, resolves, every version of each drawing, titles, bases, and the sessions that joined and left. A small summary beside it keeps the list quick to load.

Comments the agent hasn't answered are restored with their numbers, so a restart neither loses nor repeats one.

The log also keeps the diff, whenever it has changed since the last comment or reply. There would be no view of these at first. But a diff that isn't saved can't be recovered, and together they show what the agent did between your comment and its answer. If a worktree is deleted, its review still opens on the last one.

Nothing is cleaned up. The whole diff for marginalia's last 40 commits is 492 KB, or 137 KB compressed. For comparison, `~/.claude/projects` on this machine is 4.3 GB.

The files hold your comments and code as plain text that only your user can read.

## Access

Every browser needs its own key, on this machine too. You pair each one once:

1. On its first visit, the page shows a short code.
2. You run `marginalia pair <code>`, or approve the code from a browser that's already paired.
3. The browser gets a key and keeps it. The server stores only the key's hash, with a name for the browser, so you can remove one without affecting the others.

The page makes the request and you approve the code you can see, so there's no code for anyone to guess.

A key on localhost doesn't stop a program running as you, which could pair itself. It stops the other accounts on the machine, and an agent's sandboxed command that can reach localhost. Without one, that command could approve its agent's permission prompts, and later start an agent with no sandbox.

The page keeps its key in `localStorage`, as it keeps the token today. A cookie would go to every port on the host, so to anything else served from the machine.

Links carry no key. Today's links hold the token, and agents save them in their conversations. That does little harm while each start makes a new token, but a lasting one would be exposed.

Agents connect through a socket that only your user can open, and need no key. It carries what an agent does, such as replying and drawing, and can't approve a permission prompt. An agent that waits for comments with `curl` uses the socket too, with `--unix-socket`. `marginalia pair` uses a second one, so a sandbox that lets an agent's commands reach the first doesn't let them pair themselves.

Keys still cross the LAN over plain HTTP, so encryption has to come before marginalia can start agents. From then on, access to the page means running commands as you.

When marginalia runs without the server, access works as it does today.

## Moving between sessions

`/` shows a column of sessions down the left, which you can resize or fold to a narrow strip. The review on show has to look contained in something larger, so the column isn't another panel beside the file tree. It's part of an outer frame, with a background of its own, and the review sits in that frame as a sheet with a border and rounded corners. Whatever is inside the sheet belongs to one session: its header, tabs, file tree, diff and comments.

The frame is dark in light mode as well as dark mode. A painted border from the Hours of Mary of Burgundy (Vienna, Cod. 1857) fills the foot of the column, in its own colours at 10% strength, or 18% in dark mode, where the frame is nearly black. It fades out towards the sessions, and in a wide column it's cropped so that it never climbs behind them. There are six: acanthus leaves, an archer, a dragon, a goldfinch, a lute player and a peacock. Each review gets one at random when it's created and keeps it, and none repeats among the listed reviews until all six are in use. The scans are marked public domain on Wikimedia Commons. Only the paint is kept, without the vellum, at up to 110 KB for each border. The borders, their strength and the logos aren't settings.

What applies to every session belongs to the frame, so the light and dark switch moves there from the review's header.

Each row has the session's title, its folder and its agent's logo in colour. The agent is known by the name in its MCP handshake, which Claude Code, Codex and omp each fill in, and any other gets a plain robot with the name it gave, or "Unknown agent", when you point at it. The logos only say which agent a session is, but Anthropic's and OpenAI's published rules ask for permission first, so they should be easy to swap out. A dot means there's something new, as it does on a tab. A row says when the agent needs your approval, and when it was last seen if it has gone. Sessions keep their order, so a row stays where you last clicked it.

Point at a row to archive it, with a few seconds to undo, or archive every session whose agent has gone. Archiving only hides: the agent keeps running and the review is kept as before. "Archived" under the list opens the rest, which you can search by title, folder or session ID, open to read, or put back. An archived review's address still works, and an agent asked for its review still gives it.

An archived review returns to the list when its agent asks for your approval, replies to you or starts a thread, or when you resume its session. Edits to files don't bring it back, or a working agent's review would never stay away. Nothing is archived automatically.

Many sessions only review a pull request, so agents are asked to put its number in the title, such as "Review fastify #7498". A search for the number then finds it months later.

The sheet is an iframe of the review's own page, `/r/<id>`, and stays loaded when you switch. Your place in the diff and a half-written comment are still there when you come back, and the review page itself hardly changes. That page also works alone, as for a tab in Orca's browser.

## The list and the menu bar

`GET /api/reviews` gives each review's title, folder, agent, session IDs, when it was last seen, what needs you (new replies, permission prompts), whether it's archived, and its address. The column and the menu bar both read it.

The first menu bar version can be a script for SwiftBar, a Mac app that turns a script's output into a menu with links. If that proves useful, a native app can replace it and use the same endpoint. Either can list more than one server, and is paired with each like a browser.

## Order of work

Each step is its own PR.

1. Fix the five faults in marginalia as it is, with a test for each.
2. Write the shared scenarios against marginalia as it then is. Only tests change.
3. Move a review's state out of `src/server.ts` into a `Review` object, and what's read from the session's process into its description. The scenarios stay the same, which shows that marginalia does too. Add the check on the source.
4. Save reviews and restore them. A resumed session gets its threads and drawings back.
5. Give each review its own address, and allow several in one session. Closes #81.
6. Separate the connector from the host, joined in memory. The local form is then complete, and in daily use before the server exists.
7. Add `marginalia serve`, the socket and pairing. From here the scenarios run on both forms.
8. Add the outer frame with its column of sessions and archive, and the menu bar script.

Encryption comes next, then agents running in a terminal tab.
