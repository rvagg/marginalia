# marginalia

[![NPM](https://nodei.co/npm/@rvagg/marginalia.svg?style=flat&data=n,v&color=blue)](https://nodei.co/npm/@rvagg/marginalia/)

## Why

Coding agent tools are moving fast, but I still can't find exactly what I want. IDEs are basically _dead_ in their current form, and ADEs are all about organising and driving agents. What I actually care about is a conversation over the changes. We already have a good process for that in code review, and for most of us the GitHub pull request view is what review looks like. Our eyes are tuned to it.

**marginalia** is that review UI in your browser, over the live working tree, and synchronous with your agent rather than asynchronous with a contributor. You comment on lines, your agent answers in the thread and edits the code, and the diff updates as it goes.

It works with any MCP client. How live the conversation is depends on how the client handles events pushed from an MCP server, which [Setup](#setup) covers client by client.

![Marginalia showing a live inline code review conversation with an agent](marginalia.png)

## How it works

**marginalia** is an MCP server that an agent client spawns as a subprocess. It runs a local HTTP server with a diff review UI. You review code in the browser while the agent watches for comments and responds in real time. Any file changes update the diff view live.

```
Browser  <--WebSocket-->  MCP Server  <--stdio-->  Agent client
```

- Comments flow through Claude Channels, a subscribed MCP resource, or explicit polling, carrying the file, line or range, side of the diff and the commented code
- Agent replies appear threaded under your comments, and threads last for the session across reloads and tabs
- Agent file edits update the diff view automatically
- Claude Code permission prompts can be approved or denied from the browser

## Setup

### Install

Install globally:

```bash
npm install -g @rvagg/marginalia
```

The examples below use the `marginalia` command. Harnesses that can launch packages directly may use `npx -y @rvagg/marginalia` instead.

### Claude Code

Add marginalia as an MCP server:

```bash
claude mcp add -s user -t stdio marginalia -- marginalia
```

Or without a global install:

```bash
claude mcp add -s user -t stdio marginalia -- npx -y @rvagg/marginalia
```

Use `-e MARGINALIA_PORT=3456 -e MARGINALIA_HOST=0.0.0.0` before the server name to customise the port or listen address.

Start Claude Code with channels enabled:

```bash
claude --dangerously-load-development-channels server:marginalia
```

Channels are a research preview, and marginalia isn't on Anthropic's channel allowlist, so it needs the development flag. They work in the interactive CLI only, not in VS Code, the desktop app, `claude -p` or an app built on the Agent SDK, such as Orca's chat mode.

Without channels, Claude waits for comments with a background `curl` command instead, which ends when a comment arrives and so wakes it. Leave that command running. Claude Code may ask you to approve it, and the one that follows each comment. To approve them in advance, add this hook to `~/.claude/settings.json`; it needs `jq`:

```json
{
  "hooks": {
    "PreToolUse": [{
      "matcher": "Bash",
      "hooks": [{
        "type": "command",
        "command": "jq -c 'select(.tool_input.command | test(\"^curl -sS http://127[.]0[.]0[.]1:[0-9]+/api/wait(/[0-9]+)?$\")) | {hookSpecificOutput: {hookEventName: \"PreToolUse\", permissionDecision: \"allow\"}}'"
      }]
    }]
  }
}
```

Don't use a permission rule for this. The `*` it needs for the port matches extra arguments too, so it would let `curl` send your files to any site.

Permission prompts appear in the browser only with channels. If comments can't reach the agent either way, it tells you when the review starts, and you can ask it to check marginalia after you comment. The page's header says so too. Whatever the client, a comment the agent hasn't picked up after 30 seconds is marked in its thread.

For a reusable opt-in, add a named alias to your shell configuration:

```bash
alias claude-marginalia='claude --dangerously-load-development-channels server:marginalia'
```

### Oh My Pi

Add marginalia to `~/.omp/agent/mcp.json`:

```json
{
  "mcpServers": {
    "marginalia": {
      "command": "marginalia"
    }
  }
}
```

Enable **MCP Update Injection** under `/settings`, or run:

```bash
omp config set mcp.notifications true
```

With MCP Update Injection enabled, OMP subscribes to `marginalia://comments/pending` and wakes the agent when it changes.

### Codex

When you comment, marginalia uses `codex queue` to send the session a message, "I commented in marginalia. Call poll_comments and answer there." Codex treats it as something you typed. It starts within about 10 seconds, or once it has finished what it's doing.

This needs Codex 0.149.0 or later, with `codex` on the `PATH`. If marginalia can't wake the session, Codex says so when it starts the review, and the page shows a notice. Then ask it to "check marginalia" after you comment.

Add marginalia to `~/.codex/config.toml`:

```toml
[mcp_servers.marginalia]
command = "marginalia"

[mcp_servers.marginalia.env]
MARGINALIA_HOST = "0.0.0.0"
MARGINALIA_PORT = "3456"
```

Or, from a local checkout:

```toml
[mcp_servers.marginalia]
command = "node"
args = ["/path/to/marginalia/dist/server.js"]

[mcp_servers.marginalia.env]
MARGINALIA_HOST = "0.0.0.0"
MARGINALIA_PORT = "3456"
```

In Codex, ask:

> "start marginalia"

Codex calls the `start` tool and reports the URL. With `MARGINALIA_HOST=0.0.0.0` it reports `http://127.0.0.1:3456` for this machine, and an address with a token for other machines.

If Codex is sandboxing local commands, allow the MCP launch command so marginalia can bind its HTTP/WebSocket port. This rule goes in `~/.codex/rules/default.rules`, not `~/.codex/config.toml`. For the local checkout example above, add:

```rules
prefix_rule(pattern=["node", "/path/to/marginalia/dist/server.js"], decision="allow")
```

If you've set `CODEX_HOME`, Codex doesn't pass it on by itself, and without it marginalia can't find your sessions. Add this line to the `[mcp_servers.marginalia]` table you already have, above `[mcp_servers.marginalia.env]`:

```toml
env_vars = ["CODEX_HOME"]
```

### Other MCP harnesses

Add marginalia as a stdio MCP server using the `marginalia` command, or `npx -y @rvagg/marginalia` without a global install.

Harnesses that support standard MCP resource subscriptions can receive live comments without a harness-specific extension. marginalia exposes `marginalia://comments/pending` and sends `notifications/resources/updated` when a browser comment arrives. A compatible harness subscribes to that resource, reads the pending comments, and responds through the `reply` tool.

Harnesses without resource subscriptions can use `poll_comments` to drain the same queue. If the harness supports recurring prompts or long-running turns, ask it to "poll marginalia" periodically and respond to each thread. This adds latency and model/tool usage, but provides a near-live fallback.

## Usage

By default, marginalia starts idle. Ask the agent to start it:

> "start marginalia on src/myproject/"

> "start marginalia on 0.0.0.0"

> "start marginalia"

The agent calls the `start` tool, picks a port, and gives you the URL. Only the directory, base, port and host you mention are set; everything else uses defaults.

The agent also gives the review a title, shown in the page header and the browser tab, so you can tell sessions apart. Name one yourself ("start marginalia, call it hardening") or ask for a new one later. Under Claude Code the header also shows the start of the session ID, as `claude --resume` lists it.

Your comments carry your GitHub username, if `gh` or your git settings have it. marginalia reads it from those and never goes online for it.

### Several worktrees

> "add the ../myproject-fix worktree to marginalia"

You can also add one yourself: when the project has other worktrees, the + after the tabs lists them, with the branch and the number of changed files in each. The agent is told to add a worktree by itself when it starts changing files there during a review. Each folder gets a tab with its own diff, file tree and base. The line under the tabs says which folder and branch you're looking at, for a drawing too. The Comments panel lists the comments on all of them, and the agent is told which folder each is about. A dot on a tab says that something changed there since you last looked.

Adding a folder leaves the rest as it was. To clear the review and begin again, ask the agent to stop marginalia and start it.

### Reviews by the agent

> "review my changes"

> "what would you worry about in src/poller.ts?"

The agent puts each point on the line it's about, in the diff or anywhere else in the project. Answer it there as you would a comment of your own. Only you can resolve it, so what's unresolved at the end is your list.

### Drawings

Ask for a picture when it would explain more than prose:

> "draw how a comment gets from the browser to you"

> "give me a table of what changed in each file and what to check"

> "show me everywhere we call this from"

> "keep this function up beside your new version while you refactor it"

The agent draws it in a tab beside the diff, in marginalia's own style. Files named in a drawing link to their place in the diff. It can include code from anywhere in the project, whether or not it's in the diff, with the lines that matter highlighted and a note on each piece; you can comment on its lines as you would in the diff. The Comment button starts a conversation about the tab on show, which stays under the drawing. When the agent draws an answer to a comment, the thread links to it.

Code in a tab follows edits, as the diff does. The agent can also show it as it was in a commit, tag or branch, or keep it as it is now, uncommitted changes included, to compare with later.

Closing a tab only puts the drawing away: open it again from the thread's link, or from the list of closed drawings in the header. Drawings last until the review ends.

A drawing is sealed off from the review page. It can't run scripts, or load anything from other sites.

## Environment variables

| Variable | Default | Description |
|---|---|---|
| `MARGINALIA_PORT` | `0` (random) | Default HTTP server port |
| `MARGINALIA_HOST` | `127.0.0.1` | Default listen address (use `0.0.0.0` for remote access) |
| `MARGINALIA_BASE` | `HEAD` | Default branch, tag or commit to review against |
| `MARGINALIA_AUTO_START` | off | Set to `1` to start the server automatically on the session's working directory |
| `MARGINALIA_TOKEN` | random per start | Token for browsers on other machines (16+ characters of `A-Za-z0-9_-`); set it to keep one URL across restarts |
| `MARGINALIA_IDLE_STOP` | off | Stop a review after this long without activity, such as `12h`, `30m` or `2d`. Comments, replies, permission decisions, opening the page, a base change, a changed diff and the agent's tool calls count; an open tab on its own doesn't, and nor does `poll_comments`, which a client may call on a loop. The page and the agent are told why |

### Access

A browser on the same machine needs no token: marginalia accepts `localhost` and loopback addresses, and refuses requests from other web pages, including pages on other ports of this machine. A browser on another machine needs the token, which `start` and `get_url` include in the URL they report, as `?t=...`. The page keeps it in that origin's local storage and removes it from the address bar, so the plain URL keeps working in that browser until marginalia restarts with a new token. Scripts can send it as `?t=` or `Authorization: Bearer`.

Anyone with the token can read the diff and the conversation, comment to the agent, and answer its permission prompts. marginalia serves plain HTTP, so on a network you don't trust, keep the default `127.0.0.1` and reach it through an SSH tunnel (`ssh -L 3456:127.0.0.1:3456 host`), which needs no token.

## Multiple sessions

Each agent session has its own marginalia server. With the default random port, there are no collisions. Ask "what's your marginalia URL?" and the agent will tell you.

To assign fixed ports, set `MARGINALIA_PORT`. If the port is in use, marginalia tries the next port (up to 10 attempts).

## Features

- GitHub's diff look: palette, file order, file headers and syntax highlighting, via diff2html
- File tree with a filter, change status and comment counts, following the file in view; the arrow keys move through it and Enter goes to a file
- Hidden lines around each change open as they do on GitHub, 21 at a time or the whole file, and take comments like any other line
- Inline comments on a line, or on a range by dragging the gutter `+`
- Comments on a file, on one of the agent's tabs, or on the review as a whole
- Threads that survive reloads and sync across tabs; only you resolve them, and a new message reopens them
- A Comments panel listing every conversation, including outdated ones and those whose file has left the diff
- Drag the edge of the file tree, the Comments panel or a tab's comments to resize it, or focus the edge and use the arrow keys; double-click resets it
- Minimize comments to bubbles at the end of their lines
- Commit, and the threads on what went in fold away under Earlier in the Comments panel, listed by commit. Reply to one, undo the commit or compare with an older base, and they're back. The agent hears which ones you hadn't resolved, so it can remind you of a question you missed
- GitHub-flavoured Markdown in comments and replies, with Preview and highlighted code blocks
- Ephemeral status messages ("Looking into this...") that get replaced by real replies
- "Viewed" toggle to collapse reviewed files (auto-expands if the file changes)
- Copy file path button
- Several worktrees in one review, with a tab for each
- Diagrams, tables and charts from the agent in tabs beside the diff, linked to its files and to your threads
- Permission relay for approving or denying Claude Code tool use from the browser
- Live diff updates, polling every 500ms, or less often in a repository where a diff takes longer
- Review against another branch, tag or commit: search for one above the diff, or type anything git understands, such as `HEAD~3` ("start marginalia against main" works too). Like a pull request, the diff starts at the merge-base with HEAD, and the page shows which commit that is
- Usable on a phone

## License

Apache-2.0
