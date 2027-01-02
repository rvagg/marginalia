# Marginalia agent guide

Marginalia is a local, session-scoped code review sidecar for coding agents. It serves the current Git diff in a browser, accepts inline and general comments, sends those comments to the connected agent client, and returns agent replies to browser threads. The agent can also start threads itself, and show drawings beside the diff.

## Runtime shape

```text
Browser <--WebSocket--> HTTP/MCP process <--stdio--> Agent client
```

- `src/server.ts` wires lifecycle, the HTTP server and MCP stdio transport to the session's review.
- `src/review.ts` holds a review: a diff for each of its folders, its threads, drawings and waiting comments, and the pages showing it. `src/mcp.ts` and `src/http.ts` are given the review, and it knows nothing of them. A process can hold several, so nothing about a review goes in a module's own variables.
- `src/live-diff.ts` holds the diff of one worktree against a base, and keeps it up to date. What follows from a new diff, which is the code in drawings and where threads belong, is brought up to date there too, so that a page gets it all from the same moment.
- `src/session.ts` describes the agent's session: its folder and base and, from Claude Code, its ID and how it was launched. Other code takes these from there, as `src/source.test.ts` checks. If it looked at `process` for itself, it would be wrong in a process that serves several sessions.
- `src/mcp.ts` defines MCP tools, the pending-comments resource, subscriptions, Claude channel compatibility, and permission relay.
- `src/http.ts` serves `ui/`, exposes HTTP endpoints, and translates WebSocket review events.
- `src/comments.ts` owns the mailbox, safe channel serialization, draining, and thread acknowledgement.
- `src/delivery.ts` works out whether comments will wake the agent, and tells it what to do when they won't.
- `src/codex.ts` wakes a Codex session, and tells whether that's possible.
- `src/pickup.ts` tells the page which comments the agent shows no sign of having, and whether the reviewer has to ask it to look.
- `src/code.ts` reads the lines of the project that a drawing asks for, and follows them through edits. It also finds the lines for a thread the agent starts.
- `src/threads.ts` keeps the review's threads and numbers them.
- `src/earlier.ts` decides which threads a commit puts away, and which come back.
- `src/step.ts` tells it, from one diff to the next, which changes are still in the diff and which were committed.
- `src/drawings.ts` holds the review's drawings and matches each page's report to the version it drew.
- `src/diff.ts` builds a complete working-tree diff through a temporary Git index.
- `src/commands.ts` runs git and every other command within a time limit, and cleans up after them.
- `src/lifecycle.ts` notices when the agent has gone, and closes the HTTP server within a time limit.
- `src/poller.ts` polls only while browser clients exist and prevents overlapping Git work.
- `src/worktrees.ts` finds the worktrees of the folders' repositories, which the page can add.
- `src/refs.ts` searches branches, tags and recent commits for the base picker.
- `src/reviewer.ts` finds the name that heads the reviewer's comments.
- `ui/app.js` is the browser application, uncompiled: it makes each part of the page, joins them up, and passes on what the server sends. A part is given the others it uses, or callbacks where two need each other.
- `ui/connection.js` keeps the page connected to the server, and `ui/outbox.js` keeps each comment until the server has it.
- `ui/views.js` is the tab bar over the diffs and drawings, and knows which is on show. `ui/worktrees.js` keeps what the page has for each folder: its diff, the boxes for comments on it and its base.
- `ui/worktree-picker.js` is the popover that adds another worktree.
- `ui/where.js` is the line under the tabs, which says where what's on show is from.
- `ui/diff-view.js` shows the diff of one worktree, as `src/live-diff.ts` holds it, and keeps the reviewer's place in it. `ui/draw-diff.js` turns any diff into rows, for drawings too, `ui/file-header.js` adds to each file's header, and `ui/hidden-lines.js` keeps the lines that were opened.
- `ui/threads.js` holds the threads and where each one goes; `ui/thread-card.js` draws them.
- `ui/comment-box.js` makes the boxes for new comments on a folder, and carries those in its diff over to the next one.
- `ui/tab-comments.js` holds the comments on a drawing and on the code in it.
- `ui/comments-panel.js` is the Comments panel, and `ui/earlier.js` the threads that commits put away, at its foot.
- `ui/general-comment.js` and `ui/permission-bar.js` are the bars at the foot of the page.
- `ui/file-tree.js` builds the file tree and shows it; `src/file-tree.test.ts` tests what it builds.
- `ui/targets.js` names the lines a comment is on.
- `ui/markdown.js`, `ui/dom.js` and `ui/icons.js` are what several parts share, and `ui/theme.js` switches between light and dark.
- `ui/base-picker.js` is the popover that picks what to review against.
- `ui/anchor.js` places comments on their line across re-renders, using patch-style context matching; `src/anchor.test.ts` tests it.
- `ui/panels.js` sizes the file tree and Comments panel, and handles dragging their edges and that of a tab's comments; `src/panels.test.ts` tests the layout.
- `ui/popover.js` hangs a popover from its button.
- `ui/drawings.js` keeps a tab and a frame for each drawing, and is the only code that talks to a frame.
- `ui/drawing.html`, `ui/drawing.js` and `ui/drawing.css` are the page inside the frame.
- `ui/drawing-guide.md` is what `drawing_guide` returns: how the agent writes a drawing.
- `ui/file-paths.js` reads a file's old and new path from its part of the diff.
- `ui/expand.js` reveals the lines a diff hides, by rewriting the diff before it is drawn, and finds a comment's lines in a whole file; `src/expand.test.ts` tests it against git.
- `ui/pick-lines.js` follows a press or a drag over line numbers, in the diff and in a drawing's frame.
- `ui/shared.css` holds what the review page and drawings have in common: colours, fonts, buttons and Markdown.
- `ui/comments.css` holds threads and the boxes that start them, for the review page and drawings.
- `ui/style.css` owns Marginalia layout and component styles.
- `ui/diff2html-theme.css` contains all overrides of diff2html, including the necessary `!important` rules.

## Contracts that must remain true

### Folders

A review can have several folders open, such as the worktrees an agent works in, each with a tab for its diff. The top of its repository, as git gives it, is a folder's name everywhere: threads, drawings, comments, the messages about a diff and the requests for its blobs and bases carry it as `dir`. Paths and line numbers mean something only along with that, as two worktrees have the same files.

`start` opens the first folder, and after that adds others. It refuses one that's already open, and `port` or `host` once the review is running, so only `stop` ever clears threads and drawings. The title, threads, Comments panel and address belong to the whole review. The diff, base, polling, which threads a commit puts away, and the file tree's filter and closed directories belong to a folder.

The reviewer can add a worktree too, with the + after the tabs, which is there only while one of the folders' repositories has another to add. `watchWorktrees` in `src/worktrees.ts` asks git every two seconds while a page is open, so one that the agent makes during the review is offered as well. It asks through the git directory that a repository's worktrees share, never again from a folder's path, as the folder may be deleted and another project put there. The page can open only what it was offered, or it could look anywhere on the machine. `openWorktree` checks that when its turn comes, and that the folder is still a worktree of the same repository. The agent isn't told, and learns of the folder from a comment there, or when a call has to say which folder it means. It may never have worked there, so each of those comments has a `dir_note`, which `get_url` gives too: that the user opened the folder, and its branch. Opening one with the + is what sets it, as marginalia can't tell who made a worktree. Keep it to the facts: told that another agent might be at work there, an agent refused an edit it was asked for. The reviewer who picked a worktree is shown it as soon as it opens, unless they've closed the picker since.

With one folder open, the agent and the reviewer see nothing else of this. With several, a comment tells the agent its `dir`, which for a general one is the folder that what was on show is from, and its card in the Comments panel names it. `comment`, `show_context` and `draw` then need to know the folder too. `findDiff` in `src/mcp.ts` takes it from `dir`, an absolute `file`, or the thread being answered and the drawing that's drawn again, and asks for it if those differ or there's none. A relative path names an earlier drawing only if it leads to the same file from every open folder. A file drawn for two folders is two drawings. A waiting comment always keeps its folder, and says it if there are several by the time it's delivered. Don't guess: the same line in the wrong worktree looks right.

On the page the current folder is the one that what's on show is from, a diff or a drawing. The line under the tabs, the file tree and a general comment are about it. That line gives the folder, the branch checked out there, and the base of a diff or the file of a drawing; it's there with a single folder too, and the header has only what belongs to the whole review. Only a new drawing changes the folder by itself, as it comes to the front, and it doesn't while there's text in the box for general comments, which would then go to its folder. When the one on show goes, closed on another page or by a restart, its folder's diff takes its place; when the reviewer closes it, the diff they came from does. A new folder waits in its tab with a dot. A diff that isn't on show gets one when it changes or the agent starts a thread on it, or if either happened while the page was disconnected.

If a review stops and another starts without one of the folders, what was being written there moves to the Comments panel, and is sent as a general comment that quotes the lines. That holds even if the folder is opened again, as the lines may have moved by then.

### Comment delivery

Every browser comment enters `CommentMailbox` once. Live delivery then uses one signal:

- A subscribed MCP client receives `notifications/resources/updated` for `marginalia://comments/pending`.
- Without a subscription, Claude Code-compatible clients receive `notifications/claude/channel`.
- Claude Code without channels runs `curl` on `GET /api/wait` in the background. The request is held until a comment arrives, and the command's ending wakes the agent, which answers and runs the next command the response gave it.
- Codex is sent a fixed message with `codex queue`, and then calls `poll_comments`.
- Clients without any of these call `poll_comments`.

Resource reads and waits are non-destructive. A wait's response names the command for the next, `/api/wait/<n>`, where n is the last comment it held, and that one returns only later comments. The agent's own request is thus the only proof of what it received: a response can be lost with a command that dies, and running the same command again returns it again. `/api/wait` alone returns whatever is unanswered. `poll_comments` and `GET /api/pending-comments` drain the mailbox. Every `reply`, ephemeral or final, acknowledges the thread's comments up to its `message_id` and removes them from the mailbox. Only a final reply joins the thread's record; the page shows an ephemeral one until the agent's next message.

The server can't always tell that delivery is broken, so the page shows it. After 30 seconds without a sign that the agent has a comment, its thread says so. A reply, a poll, a read of the resource or the next wait is a sign. An answer to a wait isn't, as it may be lost. Comments go out in order, so a sign of one covers those before it, and a reply also covers the rest of the answer its comment came in: an agent working through several isn't reported for the ones it hasn't got to. When marginalia is sure that the agent only sees comments if asked, the header says so from the start. It says nothing when it's unsure, or while the agent could wait with a command. The review keeps all this in `pickup`, so a reload shows the same.

A comment can come before marginalia knows which signal to use: before the handshake, or before Codex's first call has named its session. It then waits in the mailbox, and is signalled once that's known or the client subscribes. `signalComments` in `src/mcp.ts` is the only place that sends a signal.

Do not send more than one live signal for a comment. Clients may support several and would receive duplicates; once a command has waited in a review, its comments go to no channel. A comment made before that went to a channel that may not work, so the wait returns it too and says it may be a repeat.

Claude Code drops a channel message without an error when the session hasn't loaded marginalia as a channel, and its handshake is the same either way. `start` and `get_url` therefore judge by how the session was launched, and give the agent the command to wait with when channels look to be off: `CLAUDE_CODE_ENTRYPOINT` is `cli` only in a terminal, the one place channels work, and there the development flag has to be on the command line of the Claude Code process above this one. The flag isn't proof: an organisation's policy can still block channels. Any other client but Codex counts as live only once it subscribes; until then the agent tells the user to ask for each check. The command goes in the process list, so it never carries the token: a review bound to a single LAN address, which would need it, gets no command.

Codex takes what `codex queue` sends as typed by its user, so the message only says that they commented. It must never carry an agent's words, nor the reviewer's, which would show in the process list. Codex fetches every waiting comment at once, so another message is sent only once the comment that the last one was for has been fetched, or if that one failed. A failure turns on the notice in the header until one gets through. `_meta.threadId` of a tool call names the session: Codex starts a marginalia for each of its threads, subagents' included. An older Codex takes `queue --help` for a request for its general help and exits with 0, so look at what it prints.

Codex asks its user before each call of a tool that doesn't say it's harmless, which would leave a session it has just woken at a prompt. So every tool that only reads or adds to the review says so in its `annotations`. `start` and `stop` don't. The others do even where they can show a file from outside the project, as `draw` can, and `show_context` and `comment` through a symbolic link. That gives nobody more than they had: Codex's own sandbox lets an agent read any file unless the user restricts it, and whoever has the page can ask the agent for one.

A browser comment, reply or general comment carries a `client_id`. The server handles each `client_id` once and acknowledges it with `ack`, including an `error` when refused, such as a reply to a thread outside the current review. The page keeps the text in its box until the ack. After a lost connection the outcome is unknown, so the box stays locked and any resend reuses its `client_id`; only a refusal or a restarted review frees the text. The page resends after a reconnect to the same review, named by `instance` in `init`, and otherwise offers the unsent text to copy; a new review receives it only when the reviewer submits it again.

### Review replies

When operating through Marginalia:

- Reply to `<channel source="marginalia" ...>` only through the `reply` MCP tool, using the matching `thread_id`.
- Send an ephemeral acknowledgement before investigating or editing.
- Replace it with a concise final reply describing the result.
- Do not duplicate Marginalia replies in the terminal.
- Terminal prompts without a Marginalia channel tag receive normal terminal responses.

### Threads the agent starts

`comment` opens a thread on a line or range of any file in the project. It takes the names that a reviewer's comment arrives with, `line`, `side`, `start_line` and `start_side`, where `left` is only for a line the diff deletes. `anchorLines` in `src/code.ts` anchors it as the page would, so the page places, keeps and marks it outdated like any other thread. The diff is refreshed first, so the page has the lines before the thread. The tool returns the text of the lines, because an agent may miscount them.

Such a thread doesn't enter the mailbox; the reviewer's answers to it do. Only the reviewer resolves it. On the page it opens hidden lines as any comment does, but it never scrolls, opens the panel or changes what's on show, as the agent may start several while the reviewer reads. If that folder's diff isn't on show, its tab gets the dot that marks something unseen.

### Threads and commits

A thread lasts as long as its code is in the diff. A commit puts it away, under Earlier at the foot of the Comments panel, in a list by commit. It's then out of the diff, the counts and the list.

The diff decides which threads are on show, and git's history only which commit each is listed under. A thread is never put away while the diff has any of the changes it's about, and is back once the diff has one again. Don't work out from the history whether something was committed: there's always another way to amend, split, merge, stash or rename, and a mistake there would hide a comment. A mistake about the commit only puts it under another heading.

`Shelf` in `src/earlier.ts` applies this whenever the diff changes:

- A thread on changed lines is about those lines. Any other is about every change in its file, or in the whole diff if it has no file, as they were when it began and when last seen. That includes a thread whose line was edited away, which follows its file.
- A rename is an old name going and a new one coming, so a commit of only one of them leaves its threads on show. When a file moves, its threads follow it to the name git gives when it compares the working tree with the one before, whatever was committed, and even if another file has its old name. For that, `getCurrentDiff()` writes its temporary index as a tree, which nothing refers to, so git deletes it in time.
- `git diff` between two versions of a file finds where each line went, so edits around a line, or others just like it, don't matter. A line is still in the diff if it's marked as changed there.
- A thread goes only with a new commit, once that has its changes. It also goes if its file has left the diff, or nothing is left there, and some file was committed just as it was; otherwise the commits may be someone else's, as in a pull. Changes that were undone or stashed go this way, and threads on a stash come back with it.
- One waiting for the agent stays. So does one the agent answered since the last diff, which the reviewer may not have read. Whether it was resolved matters only in that a resolved thread isn't waiting.
- When git can't say, the thread stays or comes back, as the next commit will take it. If a command fails, threads stay where they are and are placed at the next look, even if the diff is the same.

So a thread is back after `git reset HEAD~`, or with an older base for as long as that's the base. A new message brings it back for good. A thread is listed under the newest commit to change its file since the last diff. After an amend or a rebase it moves to the commit that took the place of its own.

The agent hears which threads a commit put away unresolved, in case the reviewer missed something. It had the last word in each, as one waiting for it stays on show. The note is a second part of the result of its next tool call, so it wakes nobody, and a comment has only what the reviewer wrote. Each thread is in it once, unless there's a new message by the next commit. A thread left unresolved isn't in itself a reason to act, and the note says so. It's there because the agent may know why one mattered, such as a question it needed answered.

The page gets put-away threads only as IDs by commit, in `init` and in the `threads` message that comes before a `diff`. It fetches a commit's threads from `GET /api/earlier/<hash>` when the reviewer opens it, so a long history costs nothing to load. A thread being replied to stays in the list until the reply is sent or cancelled.

### Diff safety

`getCurrentDiff()` stages tracked and untracked files into a per-call temporary index and diffs it against `HEAD`, or the empty tree in a repository without commits. With a base ref it diffs against the merge-base of that ref and `HEAD`, matching a GitHub pull request. The diff covers the whole repository and its paths start from the root, so a review started in a subfolder is a review of the root: comments, links and the code in drawings then name a file the same way. The user's real index must never change. Keep each call isolated so concurrent or slow polls cannot contend.

The diff's format doesn't depend on the user's git config. It always has three lines of context, because `ui/expand.js` reads a shorter end as the end of the file, and it shows renames and git's `a/` and `b/` prefixes for `ui/file-paths.js`.

The page knows a file by its new path, never by the label diff2html draws, which merges a rename's two paths. A comment on an old line is sent with the old path, where the agent can read that line. A thread keeps the path it was sent with, and the page finds it after a rename. Once the rename is committed, the diff has only the new path, so the thread takes that.

### Hidden lines

The page opens hidden lines as GitHub does: 21 at a time from a hunk's header row, or a whole file up to 5,000 lines, past which it shows 40 lines around each hunk. It fetches the file's new version from `GET /api/blob/<id>?dir=`, which serves only the blob IDs named in that folder's current diff, so the lines always belong to the diff on screen. An opened line becomes a context line in the diff text itself. Comments, anchors and ranges then need no special case, and nor should new code add one: read lines from the drawn diff. A file whose content isn't what the diff shows, as with a `textconv` filter, can't be opened.

Opened lines are page state: they follow edits to the file, and a reload closes them. The lines of a comment or an unsent draft stay open regardless, with three lines around them as on GitHub, so a thread is marked outdated only when its line has changed. When a thread's line isn't in the diff, or only nearly matches a line there, the page fetches the file once to search it; until then the thread keeps its original anchor.

### Drawings

A drawing is an HTML fragment the agent writes to a file and passes to `draw`. The page shows it in a tab over the diff, which keeps its layout and its place underneath. Drawing the same file again updates its drawing. A drawing lasts as long as the review: closing its tab sets `closed`, and the header's list of closed drawings, a thread's link or drawing it again opens the tab again. A new drawing comes to the front unless it answers a comment on a file or a tab, where the thread links to it, or the reviewer is writing on the diff or a tab, or a general comment that it would send to another folder. An update never changes what's on show; a dot marks a tab with something unseen.

A tab has comment threads of its own, as a file does. Its Comment button opens a box under the drawing, and the threads stay there, taking up to half the height unless the reviewer drags their edge. Such a thread has a `drawing` and no `file`, and its comment reaches the agent as a general one that names the drawing's file. A drawing made to answer it waits in its tab, as for a comment on a file. The bottom box is always for general comments. If the review restarts, a box still open on a tab moves to the Comments panel as a general comment.

The review page can approve permission prompts and holds the access token, so nothing the agent wrote may run in it. `/drawing` has its own Content-Security-Policy and the frame is sandboxed with only `allow-scripts`, which gives it an origin of its own, with no storage and no reach into the page or its API. Never add `allow-same-origin`. The policy runs only scripts that marginalia serves, for `ui/drawing.js`, so neither a script the agent wrote nor markup it quoted without escaping can run. The frame's origin is why files in `ui/` are served with `Access-Control-Allow-Origin: *`: without it the frame couldn't load a module. The page hands the HTML in with `postMessage`, and the messages back say what the reviewer clicked.

The frame checks each version once it's drawn, for blocked scripts and requests, and text that's cut off, overlapping or crossed by a line. `draw` waits up to five seconds for the first page's report and returns it, so the agent can fix what it can't see. Until a frame has reported, it's laid out behind the diff, because Chromium may not give a hidden frame a size; in a background tab the report waits until the reviewer looks at the page. Don't make a frame `inert`: Chromium swallows the first click after that's lifted. The report is capped, because it quotes the drawing.

A drawing shows code by naming it: `data-code="src/a.ts:12-30"`. `src/code.ts` reads those files, from the project only. The review page turns the lines into rows with the code that draws the diff, changes included when the file matches the diff, and passes them to the frame; a drawing therefore looks like the diff without a second renderer. `show_context` is a drawing with one such element, and each range of a file has its own tab. The + beside a line takes a line or a dragged range, deleted lines included, as in the diff. It starts an ordinary thread, so it's in the diff too when the file is, and otherwise only in the Comments panel, whose link to the line goes back to the drawing.

Those threads, and the boxes for new ones, sit under their lines as in the diff. The page keeps the real ones in `#tab-cards`, out of sight, so there's one way to draw, send and retry a comment. The frame shows copies of their HTML, and passes back what the reviewer types and presses. It names a button by its `data-action`, so a button without one does nothing in a tab. It acts only on the copies it made, whatever the agent's HTML looks like. The page and the frame name a row by its side and number, such as `L45` for a deleted line and `R45` for any other, as `fileRows` in `ui/expand.js` does. The text of a box being typed in is newer in the frame than on the page, so an update leaves it alone. Code and comments reach the frame in one message, once the page has drawn the diff that goes with the code, so a comment is never beside the wrong line.

When a box's line changes, the box goes above its code, marked outdated. When the tab stops showing the line, the box waits under the drawing and quotes it. If the review restarts, it moves to the Comments panel.

The code follows the working tree. When the diff changes, the server reads the files again and sends what changed in the `diff` message itself, because the page matches one to the other. An excerpt keeps to its code: `git diff` between the text as drawn and as it is gives the lines' new numbers. Compare with the text as drawn, not the last one read, so that undoing an edit undoes its effect. Code that has left the project stays on show as it was drawn, labelled Deleted. A file git ignores is only read again when the diff changes for some other reason.

`data-ref`, or `ref` for `show_context`, fixes the version. A commit, tag or branch is resolved to its commit once, when drawn. `now` keeps the working tree's code as it is, and drawing the same file again keeps that copy, so the agent can correct a note beside it. A commit's code has none of the diff's colours. A kept copy has those it had when it was kept, in `changes`: plain, it would look like old code. `.mg-fixed` hatches the header of all code that doesn't follow edits, and makes a copy's colours faint, so it isn't taken for the current diff. A comment on a commit's code goes out as `side="left"` with that commit as `base`, and has no place in the diff; its thread keeps the `commit`. One on code kept with `now`, or since deleted, has `kept="true"`, because no commit has its new version's line numbers. For a line the copy shows as deleted, `base` is the commit the diff started from when the copy was kept. A kept copy's thread also stays out of the diff, and keeps `keptAt`, the time that tells one copy from another.

A frame loads once for each version. Theme changes and switching tabs leave it alone, changed code replaces the old in place, with the line being read kept where it is, and a new version replaces the old only when it's ready, at the same scroll position. Moving a frame within the document reloads it, so don't.

`ui/drawing.css` and `ui/drawing-guide.md` describe the same classes; change them together.

### Base picker

The page searches with `GET /api/bases?dir=&q=`, one request at a time, and holds only the results: up to 50 each of branches, tags and commits from the last 1,000, newest first. A query that names a commit in any way git understands comes first, so Enter takes what was typed. A search of commit messages, such as `:/text`, becomes the hash of the commit it finds, there and in `start`: the base is looked up again for every diff, and the next commit could match too. The picker closes when the diff against the chosen base arrives, and shows the error if it can't be used. Each folder in `init`, and each `diff` message, carries `from`, the commit the diff starts at, which the page shows beside the base, and `branch`. A new branch on the same commit gives a `diff` message too, with the same diff.

### UI boundaries

The browser code is vanilla JavaScript and is served directly. UI changes do not require a TypeScript build, and static assets use `Cache-Control: no-cache`.

Until the page has a review to show, it says in the middle what is stopping it and what to do: an old link, a server it can't reach, or an `init` it can't use, as when an update changed `ui/` under a running server. After that the header says it.

The page loads only from its own server. diff2html, marked and highlight.js are exact-pinned dependencies, served under `/vendor/` from the list in `src/vendor.ts`. highlight.js's code arrives inside diff2html's UI bundle, which exposes it only as a `Diff2HtmlUI` instance's `hljs`; comment code blocks use that copy, and highlight.js's own package supplies just the stylesheets. A Content-Security-Policy limits scripts, connections and images to the server, so comment Markdown can't make outbound requests; images in comments render as links. A comment's text is capped at 64 KB, on the page and the server.

Keep normal UI rules in `ui/style.css`, those of threads and their boxes in `ui/comments.css`, and any other rule drawings need too in `ui/shared.css`. Keep diff2html-specific overrides in `ui/diff2html-theme.css`; do not spread library-fighting selectors into the component stylesheet.

`ui/panels.js` decides the panels' widths and whether each sits beside the diff or slides over it, from the window and the widths the reviewer chose; `ui/style.css` has no breakpoints for them. The Comments panel sits beside the diff while the diff keeps 512px, and the tree at 1012px and wider, as on GitHub. The chosen widths are kept in `localStorage` and a smaller window doesn't overwrite them. The height of a tab's comments is kept the same way, and `ui/style.css` always leaves the drawing 160px. While a panel is dragged, files out of view aren't laid out, because rewrapping a large diff can't keep up.

The light theme intentionally tracks GitHub's review palette and proportional UI typography to reduce visual friction. Code remains monospace.

### Lifecycle

The MCP process starts idle unless `MARGINALIA_AUTO_START=1`. The `start` tool accepts optional `dir`, `base`, `port`, `host` and `title` values. Pass `base`, `port` and `host` only when the user explicitly requests them; environment variables and defaults handle the rest. Pass `dir` for a folder the user names, or a worktree you're changing files in: `start` otherwise opens the folder the session started in, even if the agent has since moved. Always pass a `title`, a few words naming the session's work: the user's if they give one, otherwise your own. The title belongs to the MCP process, so it outlasts a stop or restart, and the page shows it in its header and tab. With it the header shows the first 8 characters of `CLAUDE_CODE_SESSION_ID`, which Claude Code passes to the servers it starts; a user with several sessions can match it to `claude --resume`.

The reviewer's comments are headed with their GitHub username, as `gh` has it in its config or git in `github.user`, then with git's `user.name`, and with "you" when there is none. The lookup reads local settings only, never the network, and runs beside a start's first diff. A command that takes over 2 seconds is given up on. The log says why one failed, unless the name just isn't set or `gh` isn't installed.

- `MARGINALIA_PORT`: preferred port, default `0` for an available port.
- `MARGINALIA_HOST`: listen address, default `127.0.0.1`.
- `MARGINALIA_BASE`: default diff base, default `HEAD`.
- `MARGINALIA_AUTO_START`: set to `1` to start against the session working directory.

- `MARGINALIA_TOKEN`: token for browsers on other machines, default random per start; at least 16 base64url characters.
- `MARGINALIA_IDLE_STOP`: stop the review after this long without activity, such as `12h`; unset means never. An invalid value fails `start`.

`src/idle-stop.ts` waits out the idle stop. Activity is whatever shows the user or agent is still working: a submission, resolve, permission decision, base change, opening of hidden lines, or closing or reopening of a drawing from the page, a page connecting, a changed diff, or any tool call but `poll_comments`, which a client may run on a loop. The heartbeat ping and a waiting command aren't activity, so an open tab alone doesn't keep a review alive. When it fires, the page gets a `stopped` message with the reason before its socket closes, and `src/idle.ts` records the reason for the agent's next tool call; `poll_comments` gives it once the mailbox is empty. marginalia doesn't push a channel message, which would wake the agent for a turn nobody asked for.

`start` and `get_url` report browser addresses, built from the bound address: a loopback bind as itself, a specific address with `?t=<token>`, and a wildcard as `127.0.0.1` plus each LAN address with the token. The process must exit when its parent closes stdin. Every exit it can observe writes its reason to stderr synchronously, which lands in the client's MCP log; SIGKILL and an out-of-memory kill can't be logged. Signals are logged then re-raised, so the process still dies by the signal. Tools called without a running review return why (`src/idle.ts`: a failed start, a stopped review, or a fresh process), so an agent can explain a vanished server; marginalia never restarts a review on its own. A folder that can't be added leaves the review as it was. Starts and stops take turns, in the order they were asked for, so that none overlaps another and loses track of its server. One that the client cancels before its turn is skipped; a start already under way carries on. Only the process's exit doesn't wait, as a start can take minutes.

Every wait has a limit, except a command waiting for comments. Run commands only through `run` in `src/commands.ts`, which `src/source.test.ts` checks too. It gives a command no input, and kills it and whatever it started after 10 seconds, or 2 minutes for each git command in a diff. On Windows it kills only the command itself. The failure is then a `CommandTimeout`. Code that takes a failure as an answer, such as no commits yet, must pass that one on. When there may be a command for each of many files, put them through a `newQueue`, which runs a few at a time. The server pings each page every 30 seconds and drops it after three without an answer: a computer that sleeps never closes its connection, which would keep the diff polling. A review that stops gives its connections a second to finish, then cuts them off, and the process exits within 5 seconds of its agent. An exit or a signal first kills running commands and removes temporary folders.

`src/poller.ts` polls every 500ms, or at the first step (1, 2, 5, 10, 30s) of at least three times the duration of the last two diffs, whichever was faster, so a large repository isn't diffed nonstop, and one slow diff on a busy computer doesn't leave the page behind. With no browser connected it checks every 500ms. A base change polls at once. The browser status shows a slower pace, and a failing diff as an alert.

### Access

`src/access.ts` decides every API request and WebSocket upgrade; static UI files are public. A browser request must be same-origin: any other `Sec-Fetch-Site` or a foreign `Origin` is refused, whatever else it carries. A loopback peer using a loopback hostname needs no token. Anything else needs the token, as `?t=`, `Authorization: Bearer`, or the WebSocket subprotocol `marginalia.<token>`. The page keeps the token in `localStorage`, never a cookie, which would reach every service on the host. Refuse the WebSocket at the upgrade, before `init` sends any thread. Keep the token out of stderr, which lands in client logs.

## MCP surface

The server exposes:

- `start`: start a review of a directory, or add one to the review.
- `set_title`: rename the session's review in the browser; an empty title clears it.
- `stop`: stop HTTP and diff polling.
- `reply`: reply to a browser thread; `ephemeral: true` is transient.
- `comment`: start a thread on a line or range, in the diff or not.
- `get_url`: return the browser URLs, and what each diff compares, which the reviewer can change.
- `show_context`: show a project file, or part of it, in a tab beside the diff, as it is or at a ref.
- `drawing_guide`: return how to write a drawing; it works without a review.
- `draw`: show an HTML file as a drawing, linked from a thread if one is given, and return what looks wrong with it.
- `poll_comments`: drain queued comments for clients without live delivery.

Protocol changes must preserve standard MCP behavior first, with Claude-specific behavior kept as a compatibility adapter.

Stay on `@modelcontextprotocol/sdk` 1.x until channels are handled on MCP revision 2026-07-28. Claude Code doesn't register a channel for a server that negotiates that revision, so live delivery to Claude Code would stop without an error. SDK 1.x negotiates 2025-11-25 at most.

## Development

Requirements: Node.js 24 or newer. TypeScript uses strict ESM with `NodeNext` resolution.

```bash
npm install
npx playwright-core install --only-shell chromium
npm run build
npm test
```

- Source and tests live together under `src/`; generated `dist/` output is gitignored.
- `npm test` builds, then runs all compiled `node:test` files. A test fails after a minute. One that could hang cleans up in `t.after()`, which runs even then; otherwise what it left open keeps the run going. `src/test-util/` holds helpers that only tests use, such as a git that hangs.
- `src/scenarios.test.ts` runs marginalia as an agent does, as a process of its own, with WebSockets for the pages. Anything new that an agent or a page would notice gets a scenario there. `openSession` in `src/test-util/session.ts` does the setup without your own settings or git config, and fails a test that leaves marginalia running or a temporary file behind.
- `src/page.test.ts` runs the real page in a headless browser, which the second command above installs once. Without the browser these tests are skipped, except in CI. `browse` in `src/test-util/browser.ts` opens a session's page, and fails a test whose page throws. Anything new that a reviewer would notice gets a test there.
- Add tests for observable protocol or mailbox behavior. Cover subscribed and unsubscribed delivery separately when changing comment flow.
- Verify UI changes in a browser against the live server. A passing TypeScript build does not verify rendering or interaction.
- Do not edit generated `dist/` files.
