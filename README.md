# claude-constellation

A star map of everything Claude Code knows about you: your instructions, memories, skills, plugins, tool servers, hooks and saved notes, drawn from your own `~/.claude` folder and refreshed every time you open the page.

![The map: every memory, skill and tool as a dot on an orb](docs/map.png)

*Screenshots use made-up demo data.*

## What you get

- **Map:** every item as a dot, grouped on an orb, a 2D map or a timeline. Click one to read it.
- **Skills deck:** every skill ranked by size, with whether it is active or parked.
- **Health check:** broken hooks, memories Claude never loads, links to nothing.
- **Plain English:** short descriptions, so "MCP server" and "hook" make sense at a glance.

| Skills deck | Health check |
|---|---|
| ![Skills ranked by size](docs/skills.png) | ![What to tidy](docs/health.png) |

## Quick start

You need Node 22 and Python 3 (the automatic tests use Node 22 and Python 3.12).

```
git clone https://github.com/domeist/claude-constellation
cd claude-constellation
python3 serve.py        # on Windows: python serve.py
```

Then open http://localhost:4747/constellation/. That's it. Reloading the page rescans `~/.claude` first.

## How it works

1. `serve.py` is a tiny web server that only answers requests from your own computer.
2. When the page asks for its data, the server runs the scanner (`node constellation/scripts/build.mjs`).
3. The scanner reads `~/.claude`, links related items together and writes `constellation/data.js`.
4. The page draws it. Nothing is sent anywhere to do this.

## Privacy and cost

- Everything stays on your computer. Emails, your home folder path and your user name are scrubbed before they reach `data.js`, and a final check stops the build if anything slipped through. Still, **never publish your own `data.js`**; it is ignored by git on purpose.
- One exception: for new or changed skills, plugins, tool servers, agents and hooks, the build asks the `claude` command for a one-line plain description (cheapest model, no tools). That sends the item's own text to Claude and uses a little of your usage. Results are cached in `constellation/auto-notes.json`, and if Claude can't be reached the build carries on without them.
- Descriptions you write yourself always win. Shared ones live in `constellation/plain-notes.json`; put your own in `constellation/plain-notes.local.json`, which git ignores and which beats the shared file.

## Status

A personal project, tested by hand on WSL (Windows with Linux inside) and on Windows. Tests run automatically on Linux and Windows with every change, and on macOS weekly. They check the scanner and that the server starts. Nobody has clicked through it on a Mac or a regular Linux install yet, so expect small rough edges there.

The **Closed chats** button (reopen Claude chats that closed, for example after a restart) opens Windows Terminal tabs, so it works on Windows and in WSL. On macOS and Linux its list is simply empty.

It reads Claude Code's folder layout, which can change between versions.

## Tests

```
node --test constellation/test/*.test.mjs
python3 test_restore.py
```

## Credit and licence

Based on [Second Brain](https://github.com/AbdulDevHub/Claude-Code-Second-Brain) by Abdul Hadi Khan. The map drawing and scanner come from there; see their repo for the original features and docs. Added here: the local server and live refresh, plain-English descriptions, the closed-chats feature and cross-system support.

[MIT](LICENSE), with both copyright notices kept.
