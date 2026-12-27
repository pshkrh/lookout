// Lookout plugin for OpenCode (supports both V2 setup(ctx) and V1 server hooks).
// Reports live session status (working / waiting / done / error) to the local
// Lookout Stream Deck plugin on http://127.0.0.1:28941/event.

import path from "node:path";

const PORT = Number(process.env.LOOKOUT_PORT || 28941);
const ENDPOINT = `http://127.0.0.1:${PORT}/event`;
const MAX_CHILD_SESSIONS = 256;
const MAX_PARENT_DEPTH = 16;

const activeSessions = new Set();
const childSessions = new Map();

const WORKING_STATUSES = new Set([
  "active",
  "busy",
  "pending",
  "retry",
  "running",
  "streaming",
  "working",
]);

const SUBSCRIBED_TYPES = [
  "session.execution.started",
  "session.execution.succeeded",
  "session.execution.failed",
  "session.execution.interrupted",
  "permission.asked",
  "permission.replied",
  "question.asked",
  "question.replied",
  "question.rejected",
  "form.created",
  "form.replied",
  "form.cancelled",
  "session.status",
  "session.idle",
  "session.error",
];

function postState(state, sessionId, cwd) {
  const cleanCwd = cwd || process.cwd() || "";
  const project = cleanCwd ? path.basename(cleanCwd.replace(/\/+$/, "")) : "";
  const body = JSON.stringify({
    provider: "opencode",
    state,
    sessionId: String(sessionId || "default"),
    cwd: cleanCwd,
    project,
  });

  fetch(ENDPOINT, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
    signal: AbortSignal.timeout(400),
  }).catch(() => {
    // Stream Deck may not be running; ignore silently.
  });
}

function trackChildSession(childId, parentId) {
  if (!childId || !parentId || childId === parentId) {
    return;
  }
  if (!childSessions.has(childId) && childSessions.size >= MAX_CHILD_SESSIONS) {
    const oldest = childSessions.keys().next().value;
    if (oldest !== undefined) {
      childSessions.delete(oldest);
    }
  }
  childSessions.set(childId, parentId);
}

function resolveRootSessionId(sessionId) {
  let current = sessionId;
  const visited = new Set();
  let depth = 0;
  while (current && childSessions.has(current) && !visited.has(current) && depth < MAX_PARENT_DEPTH) {
    visited.add(current);
    current = childSessions.get(current);
    depth += 1;
  }
  return current || "default";
}

function handleEvent(event, defaultCwd) {
  const type = event?.type;
  if (!type) {
    return;
  }

  const data = event?.data ?? event?.properties ?? {};
  const cwd = event?.location?.directory || defaultCwd || process.cwd();

  const sessionID =
    (type === "form.created" ? data.form?.sessionID : undefined) ||
    (typeof data.sessionID === "string" && data.sessionID ? data.sessionID : undefined) ||
    data.info?.id;

  if (data.info?.id && data.info?.parentID) {
    trackChildSession(data.info.id, data.info.parentID);
  }

  const rootId = resolveRootSessionId(sessionID);

  switch (type) {
    case "session.execution.started":
    case "tool.execute.before":
    case "tool.execute.after":
    case "permission.replied":
    case "question.replied":
    case "question.rejected":
    case "form.replied":
    case "form.cancelled":
    case "session.compacted":
      activeSessions.add(rootId);
      postState("working", rootId, cwd);
      break;

    case "permission.asked":
    case "question.asked":
    case "form.created":
      activeSessions.add(rootId);
      postState("waiting", rootId, cwd);
      break;

    case "session.execution.failed":
    case "session.error":
      activeSessions.delete(rootId);
      postState("error", rootId, cwd);
      break;

    case "session.execution.interrupted":
      activeSessions.delete(rootId);
      postState("idle", rootId, cwd);
      break;

    case "session.execution.succeeded":
      activeSessions.delete(rootId);
      postState("done", rootId, cwd);
      break;

    case "session.idle":
      if (activeSessions.has(rootId)) {
        activeSessions.delete(rootId);
        postState("done", rootId, cwd);
      }
      break;

    case "session.status": {
      const rawStatus =
        typeof data.status === "string" ? data.status : data.status?.type || "";
      const normalized = rawStatus.trim().toLowerCase();
      if (WORKING_STATUSES.has(normalized)) {
        activeSessions.add(rootId);
        postState("working", rootId, cwd);
      } else if (normalized === "idle" && activeSessions.has(rootId)) {
        activeSessions.delete(rootId);
        postState("done", rootId, cwd);
      }
      break;
    }

    default:
      break;
  }
}

// V1 server plugin entry
export const LookoutPlugin = async ({ directory } = {}) => {
  const defaultCwd = directory || process.cwd();
  return {
    "chat.message": async ({ sessionID } = {}) => {
      const rootId = resolveRootSessionId(sessionID);
      activeSessions.add(rootId);
      postState("working", rootId, defaultCwd);
    },
    event: async ({ event } = {}) => {
      handleEvent(event, defaultCwd);
    },
  };
};

// V2 plugin entry (OpenCode 2.x calls setup(ctx))
async function setup(ctx) {
  const defaultCwd = ctx?.directory || ctx?.workspace?.directory || process.cwd();
  const ac = new AbortController();

  if (ctx?.event && typeof ctx.event.subscribe === "function") {
    void (async () => {
      try {
        const stream = ctx.event.subscribe({
          signal: ac.signal,
          types: SUBSCRIBED_TYPES,
        });
        if (stream && typeof stream[Symbol.asyncIterator] === "function") {
          for await (const event of stream) {
            handleEvent(event, defaultCwd);
          }
        }
      } catch {
        // Ignore abort / reload errors
      }
    })();
  } else if (ctx?.data && typeof ctx.data.listen === "function") {
    const unsub = ctx.data.listen((event) => {
      handleEvent(event, defaultCwd);
    });
    return () => {
      ac.abort();
      if (typeof unsub === "function") unsub();
    };
  }

  if (ctx?.session && typeof ctx.session.hook === "function") {
    try {
      await ctx.session.hook("prompt", async (input) => {
        const rootId = resolveRootSessionId(input?.sessionID || input?.sessionId);
        activeSessions.add(rootId);
        postState("working", rootId, defaultCwd);
      });
    } catch {
      // Optional hook
    }
  }

  return () => ac.abort();
}

export default {
  id: "pshkrh.lookout",
  server: LookoutPlugin,
  setup,
};
