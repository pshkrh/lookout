# Lookout

![Lookout on a 15-key Stream Deck showing Idle, Working, Waiting, Done, and Error states](./assets/lookout-banner.png)

A small, zero-dependency Stream Deck plugin for macOS that shows live status for background coding agent sessions (Antigravity, OpenCode, Claude Code, and OpenAI Codex) on a single key or one key per session.

Built for the case where you kick off a longer run, switch windows or switch your monitor over to a console, and want to know at a glance whether an agent is still working, waiting on input, or finished.

## States

Priority order when multiple sessions are active at the same time:

| State | Color | Meaning |
| :--- | :--- | :--- |
| `Waiting` | Amber | An agent asked a question or needs input |
| `Error` | Red | A turn ended with an error |
| `Working` | Blue | At least one agent is actively running (with a live timer and progress bar) |
| `Done` | Green | All active tasks finished (shows frozen runtime for 5 minutes or until dismissed) |
| `Idle` | Dark | Nothing running or unread |

## Key Controls

- **Short press:** when anything is `Working` or `Waiting`, cycles through all open sessions right on the key (`1/2`, `2/2`, ...). Once everything is finished, dismisses the currently shown `Done` / `Error` alert.
- **Long press (~0.6s):** clears all `Done` / `Error` alerts at once back to `Idle`.

In the Stream Deck Property Inspector, each key defaults to **All Providers**, with a dropdown to filter to a single provider if you want dedicated keys.

## How It Works

No background polling. The plugin runs a local HTTP server on `127.0.0.1:28941` (`POST /event`, `GET /state`, `GET /health`), and hooks from each harness post state changes directly:

- **Antigravity:** `~/.gemini/config/hooks.json` (`PreInvocation`, `PreToolUse`/`PostToolUse` on `ask_question`, `Stop`) (tested live)
- **OpenCode:** `~/.config/opencode/plugins/lookout.js` (V2 `setup(ctx)` event stream + V1 fallback) (tested live)
- **Claude Code:** `~/.claude/settings.json` (`UserPromptSubmit`, `AskUserQuestion`, `Notification`, `Stop`) (wired from hook spec, untested live)
- **OpenAI Codex:** `~/.codex/hooks.json` (`UserPromptSubmit`, `Notification`, `Stop`) (wired from hook spec, untested live)

`scripts/install.sh` only touches hook files for tools whose config directories already exist on your machine.

All keys render as inline 72x72 SVGs in Stream Deck's bundled Node runtime with zero external `node_modules` and no external image tools.

## Install

```bash
npm test
./scripts/install.sh
```

Then restart the Elgato Stream Deck app and drop **Lookout -> Status** onto any key (or **Session** keys if you want one key per active session).
