#!/usr/bin/env bash
# Fast fire-and-forget hook forwarder for Lookout.
# Usage: notify.sh <provider> <state>
# Reads hook JSON from stdin (if any), forwards it asynchronously to localhost,
# and immediately prints {} so the calling agent never blocks.

PROVIDER="${1:-}"
STATE="${2:-}"
PORT="${LOOKOUT_PORT:-28941}"

if [[ -z "$PROVIDER" || -z "$STATE" ]]; then
  printf '{}\n'
  exit 0
fi

STDIN_DATA=""
if [[ ! -t 0 ]]; then
  STDIN_DATA="$(cat 2>/dev/null || true)"
fi

# Pipe JSON via stdin (avoids ARG_MAX limits and keeps payloads out of ps)
(
  printf '%s' "$STDIN_DATA" | node -e '
    const fs = require("node:fs");
    const http = require("node:http");
    const path = require("node:path");
    const provider = process.argv[1];
    let state = process.argv[2];
    const port = Number(process.argv[3] || 28941);

    let data = {};
    try {
      const raw = fs.readFileSync(0, "utf8");
      if (raw) data = JSON.parse(raw);
    } catch {}

    // Antigravity Stop hook carries terminationReason
    if (provider === "antigravity" && state === "stop") {
      const reason = String(data.terminationReason || "").toUpperCase();
      if (reason === "ERROR") state = "error";
      else if (reason === "USER_CANCELED") state = "idle";
      else state = "done";
    }

    const sessionId =
      data.conversationId ||
      data.session_id ||
      data.sessionId ||
      data.thread_id ||
      data.id ||
      "default";

    const cwd =
      data.cwd ||
      (Array.isArray(data.workspacePaths) && data.workspacePaths[0]) ||
      process.cwd() ||
      "";

    const rawProject = cwd ? path.basename(cwd.replace(/\/+$/, "")) : "";
    const project =
      rawProject === "scratch" && cwd.includes("/.gemini/antigravity/brain/") ? "" : rawProject;

    const body = JSON.stringify({ provider, state, sessionId: String(sessionId), cwd, project });
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        path: "/event",
        method: "POST",
        headers: {
          "content-type": "application/json",
          "content-length": Buffer.byteLength(body),
        },
        timeout: 400,
      },
      (res) => { res.resume(); }
    );
    req.on("error", () => {});
    req.on("timeout", () => req.destroy());
    req.end(body);
  ' "$PROVIDER" "$STATE" "$PORT" >/dev/null 2>&1
) &

printf '{}\n'
exit 0
