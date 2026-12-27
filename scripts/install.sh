#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

STREAM_DECK_PLUGINS="$HOME/Library/Application Support/com.elgato.StreamDeck/Plugins"
PLUGIN_SRC="$REPO_ROOT/com.pshkrh.lookout.sdPlugin"
PLUGIN_DST="$STREAM_DECK_PLUGINS/com.pshkrh.lookout.sdPlugin"

NOTIFY_BIN_DIR="$HOME/.local/bin"
NOTIFY_BIN="$NOTIFY_BIN_DIR/lookout-notify"

# Clean up any legacy Agent Pulse install files
rm -rf "$STREAM_DECK_PLUGINS/com.pshkrh.agent-pulse.sdPlugin"
rm -f "$NOTIFY_BIN_DIR/agent-pulse-notify"
rm -f "$HOME/.config/opencode/plugins/agent-pulse.js"

# 1. Install notify helper
mkdir -p "$NOTIFY_BIN_DIR"
cp "$REPO_ROOT/scripts/notify.sh" "$NOTIFY_BIN"
chmod +x "$NOTIFY_BIN"
echo "Installed hook helper: $NOTIFY_BIN"

# 2. Install Stream Deck plugin bundle
mkdir -p "$STREAM_DECK_PLUGINS"
rm -rf "$PLUGIN_DST"
cp -R "$PLUGIN_SRC" "$PLUGIN_DST"
chmod +x "$PLUGIN_DST/bin/plugin.js"
echo "Installed Stream Deck plugin: $PLUGIN_DST"

# 3. Install OpenCode plugin (only if OpenCode config exists)
OPENCODE_DIR="$HOME/.config/opencode"
if [[ -d "$OPENCODE_DIR" ]]; then
  OPENCODE_PLUGINS="$OPENCODE_DIR/plugins"
  mkdir -p "$OPENCODE_PLUGINS"
  cp "$REPO_ROOT/scripts/opencode-lookout.js" "$OPENCODE_PLUGINS/lookout.js"
  echo "Installed OpenCode plugin: $OPENCODE_PLUGINS/lookout.js"
else
  echo "Skipped OpenCode (~/.config/opencode not found)"
fi

# 4. Merge hooks into Antigravity (~/.gemini/config/hooks.json),
#    Claude Code (~/.claude/settings.json), and Codex (~/.codex/hooks.json)
node -e '
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const home = os.homedir();
const notify = path.join(home, ".local", "bin", "lookout-notify");
const quotedNotify = JSON.stringify(notify);

function readJson(filePath) {
  try {
    if (fs.existsSync(filePath)) {
      const raw = fs.readFileSync(filePath, "utf8").trim();
      if (raw) return JSON.parse(raw);
    }
  } catch (err) {
    console.error(`Warning: could not parse ${filePath}, skipping:`, err.message);
    return null;
  }
  return {};
}

function writeJson(filePath, obj) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(obj, null, 2) + "\n", "utf8");
}

function isManagedEntry(entry) {
  if (!entry) return false;
  const matches = (cmd) =>
    typeof cmd === "string" && (cmd.includes("lookout-notify") || cmd.includes("agent-pulse-notify"));
  if (matches(entry.command)) return true;
  if (Array.isArray(entry.hooks) && entry.hooks.some((h) => matches(h.command))) return true;
  return false;
}

function upsertHookList(hooksObj, eventName, newEntries) {
  const existing = Array.isArray(hooksObj[eventName]) ? hooksObj[eventName] : [];
  const filtered = existing.filter((e) => !isManagedEntry(e));
  hooksObj[eventName] = [...filtered, ...newEntries];
}

// --- Antigravity (~/.gemini/config/hooks.json) ---
if (fs.existsSync(path.join(home, ".gemini", "antigravity")) || fs.existsSync(path.join(home, ".gemini", "config"))) {
  const agyPath = path.join(home, ".gemini", "config", "hooks.json");
  const agyHooks = readJson(agyPath);
  if (agyHooks !== null) {
    delete agyHooks["agent-pulse"];
    agyHooks["lookout"] = {
      enabled: true,
      PreInvocation: [
        { type: "command", command: `${quotedNotify} antigravity working`, timeout: 5 },
      ],
      PreToolUse: [
        {
          matcher: "ask_question",
          hooks: [{ type: "command", command: `${quotedNotify} antigravity waiting`, timeout: 5 }],
        },
      ],
      PostToolUse: [
        {
          matcher: "ask_question",
          hooks: [{ type: "command", command: `${quotedNotify} antigravity working`, timeout: 5 }],
        },
      ],
      Stop: [
        { type: "command", command: `${quotedNotify} antigravity stop`, timeout: 5 },
      ],
    };
    writeJson(agyPath, agyHooks);
    console.log("Updated Antigravity hooks:", agyPath);
  }
} else {
  console.log("Skipped Antigravity (~/.gemini not found)");
}

// --- Claude Code (~/.claude/settings.json) ---
if (fs.existsSync(path.join(home, ".claude"))) {
  const claudePath = path.join(home, ".claude", "settings.json");
  const claudeSettings = readJson(claudePath);
  if (claudeSettings !== null) {
    claudeSettings.hooks = claudeSettings.hooks && typeof claudeSettings.hooks === "object" ? claudeSettings.hooks : {};
    upsertHookList(claudeSettings.hooks, "UserPromptSubmit", [
      { hooks: [{ type: "command", command: `${quotedNotify} claude working`, timeout: 5 }] },
    ]);
    upsertHookList(claudeSettings.hooks, "PreToolUse", [
      { matcher: "AskUserQuestion", hooks: [{ type: "command", command: `${quotedNotify} claude waiting`, timeout: 5 }] },
    ]);
    upsertHookList(claudeSettings.hooks, "PostToolUse", [
      { matcher: "AskUserQuestion", hooks: [{ type: "command", command: `${quotedNotify} claude working`, timeout: 5 }] },
    ]);
    upsertHookList(claudeSettings.hooks, "Notification", [
      { hooks: [{ type: "command", command: `${quotedNotify} claude waiting`, timeout: 5 }] },
    ]);
    upsertHookList(claudeSettings.hooks, "Stop", [
      { hooks: [{ type: "command", command: `${quotedNotify} claude done`, timeout: 5 }] },
    ]);
    writeJson(claudePath, claudeSettings);
    console.log("Updated Claude Code hooks:", claudePath);
  }
} else {
  console.log("Skipped Claude Code (~/.claude not found)");
}

// --- OpenAI Codex (~/.codex/hooks.json) ---
if (fs.existsSync(path.join(home, ".codex"))) {
  const codexPath = path.join(home, ".codex", "hooks.json");
  const codexHooks = readJson(codexPath);
  if (codexHooks !== null) {
    codexHooks.hooks = codexHooks.hooks && typeof codexHooks.hooks === "object" ? codexHooks.hooks : {};
    upsertHookList(codexHooks.hooks, "UserPromptSubmit", [
      { hooks: [{ type: "command", command: `${quotedNotify} codex working`, timeout: 5 }] },
    ]);
    upsertHookList(codexHooks.hooks, "Notification", [
      { hooks: [{ type: "command", command: `${quotedNotify} codex waiting`, timeout: 5 }] },
    ]);
    upsertHookList(codexHooks.hooks, "Stop", [
      { hooks: [{ type: "command", command: `${quotedNotify} codex done`, timeout: 5 }] },
    ]);
    writeJson(codexPath, codexHooks);
    console.log("Updated Codex hooks:", codexPath);
  }
} else {
  console.log("Skipped Codex (~/.codex not found)");
}
'

echo "Done. Restart Stream Deck (or relaunch plugins) to load Lookout."
