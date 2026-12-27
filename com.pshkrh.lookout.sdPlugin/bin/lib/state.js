"use strict";

const path = require("node:path");

const STATE_WAITING = "waiting";
const STATE_ERROR = "error";
const STATE_DONE = "done";
const STATE_WORKING = "working";
const STATE_IDLE = "idle";

const PRIORITY = {
  [STATE_WAITING]: 4,
  [STATE_ERROR]: 3,
  [STATE_WORKING]: 2,
  [STATE_DONE]: 1,
  [STATE_IDLE]: 0,
};

const VALID_PROVIDERS = new Set(["antigravity", "opencode", "claude", "codex"]);
const VALID_STATES = new Set([STATE_WAITING, STATE_ERROR, STATE_DONE, STATE_WORKING, STATE_IDLE]);

const WORKING_STALE_MS = 30 * 60 * 1000; // 30m without event -> stale
const WAITING_STALE_MS = 2 * 60 * 60 * 1000; // 2h waiting -> expire
const DONE_STALE_MS = 5 * 60 * 1000; // 5m unread done/error -> auto-return to idle
const MAX_SESSIONS = 64;

function normalizeProvider(raw) {
  const value = String(raw || "").trim().toLowerCase();
  if (value === "agy" || value === "antigravity") {
    return "antigravity";
  }
  if (value === "oc" || value === "opencode") {
    return "opencode";
  }
  if (value === "cc" || value === "claude" || value === "claude-code") {
    return "claude";
  }
  if (value === "cdx" || value === "codex" || value === "openai-codex") {
    return "codex";
  }
  return VALID_PROVIDERS.has(value) ? value : "";
}

function normalizeState(raw) {
  const value = String(raw || "").trim().toLowerCase();
  if (value === "wait" || value === "waiting" || value === "blocked" || value === "permission" || value === "question") {
    return STATE_WAITING;
  }
  if (value === "err" || value === "error" || value === "failed") {
    return STATE_ERROR;
  }
  if (value === "done" || value === "finished" || value === "completed") {
    return STATE_DONE;
  }
  if (value === "work" || value === "working" || value === "think" || value === "thinking" || value === "running" || value === "busy") {
    return STATE_WORKING;
  }
  if (value === "idle" || value === "clear" || value === "cleared" || value === "canceled" || value === "cancelled") {
    return STATE_IDLE;
  }
  return VALID_STATES.has(value) ? value : "";
}

function extractProjectName(project, cwd) {
  const cleanProject = String(project || "").trim();
  if (cleanProject) {
    return cleanProject;
  }
  const cleanCwd = String(cwd || "").trim();
  if (cleanCwd) {
    if (cleanCwd.includes("/.gemini/antigravity/brain/") && cleanCwd.replace(/\/+$/, "").endsWith("/scratch")) {
      return "";
    }
    const base = path.basename(cleanCwd.replace(/\/+$/, ""));
    if (base && base !== "/" && base !== ".") {
      return base;
    }
  }
  return "";
}

function createAgentStore() {
  const sessions = new Map();

  function pruneExpired(now = Date.now()) {
    let changed = false;
    for (const [key, session] of sessions.entries()) {
      const age = now - session.updatedAt;
      if (
        (session.state === STATE_WORKING && age > WORKING_STALE_MS) ||
        (session.state === STATE_WAITING && age > WAITING_STALE_MS) ||
        ((session.state === STATE_DONE || session.state === STATE_ERROR) && age > DONE_STALE_MS) ||
        session.state === STATE_IDLE
      ) {
        sessions.delete(key);
        changed = true;
      }
    }
    return changed;
  }

  function applyEvent(event, now = Date.now()) {
    const provider = normalizeProvider(event && event.provider);
    const nextState = normalizeState(event && event.state);
    if (!provider || !nextState) {
      return { changed: false, transitionedTo: null, session: null };
    }

    const rawId = String((event && event.sessionId) || "default").trim() || "default";
    const key = `${provider}:${rawId}`;
    const existing = sessions.get(key);
    const project = extractProjectName(event.project, event.cwd) || (existing && existing.project) || "";
    const detail = String((event && event.detail) || "").trim() || (existing && existing.detail) || "";
    const cwd = String((event && event.cwd) || "").trim() || (existing && existing.cwd) || "";

    if (nextState === STATE_IDLE) {
      if (!existing) {
        return { changed: false, transitionedTo: null, session: null };
      }
      sessions.delete(key);
      return { changed: true, transitionedTo: STATE_IDLE, session: null };
    }

    const prevState = existing ? existing.state : STATE_IDLE;
    const stateChanged = prevState !== nextState;

    const isTerminal = nextState === STATE_DONE || nextState === STATE_ERROR;
    const wasActive = prevState === STATE_WORKING || prevState === STATE_WAITING;
    let finalDurationMs = null;
    if (isTerminal) {
      if (stateChanged && wasActive && existing) {
        finalDurationMs = Math.max(0, now - existing.stateSince);
      } else if (!stateChanged && existing && existing.finalDurationMs != null) {
        finalDurationMs = existing.finalDurationMs;
      }
    }

    const record = {
      key,
      provider,
      sessionId: rawId,
      state: nextState,
      project,
      cwd,
      detail,
      stateSince: stateChanged ? now : existing.stateSince,
      finalDurationMs,
      updatedAt: now,
    };

    if (!existing && sessions.size >= MAX_SESSIONS) {
      pruneExpired(now);
      if (sessions.size >= MAX_SESSIONS) {
        const oldestKey = sessions.keys().next().value;
        if (oldestKey !== undefined) {
          sessions.delete(oldestKey);
        }
      }
    }

    sessions.set(key, record);
    return {
      changed: true,
      transitionedTo: stateChanged ? nextState : null,
      session: record,
    };
  }

  function listSessions(providerFilter = "all", now = Date.now()) {
    pruneExpired(now);
    const filter = providerFilter && providerFilter !== "all" ? normalizeProvider(providerFilter) : "";

    const list = [];
    for (const session of sessions.values()) {
      if (filter && session.provider !== filter) {
        continue;
      }
      list.push(session);
    }

    list.sort((a, b) => {
      const pDiff = (PRIORITY[b.state] || 0) - (PRIORITY[a.state] || 0);
      if (pDiff !== 0) {
        return pDiff;
      }
      return b.updatedAt - a.updatedAt;
    });

    return list;
  }

  function getSummary(providerFilter = "all", now = Date.now()) {
    const active = listSessions(providerFilter, now);
    const counts = { waiting: 0, error: 0, done: 0, working: 0 };
    for (const session of active) {
      if (counts[session.state] !== undefined) {
        counts[session.state] += 1;
      }
    }

    const primary = active[0] || null;
    return {
      providerFilter: providerFilter || "all",
      state: primary ? primary.state : STATE_IDLE,
      primary,
      sessions: active,
      total: active.length,
      counts,
    };
  }

  function acknowledgeSession(key) {
    const session = sessions.get(key);
    if (!session) {
      return false;
    }
    if (session.state === STATE_DONE || session.state === STATE_ERROR) {
      sessions.delete(key);
      return true;
    }
    return false;
  }

  function clearCompleted(providerFilter = "all") {
    const filter = providerFilter && providerFilter !== "all" ? normalizeProvider(providerFilter) : "";
    let removed = 0;
    for (const [key, session] of sessions.entries()) {
      if (filter && session.provider !== filter) {
        continue;
      }
      if (session.state === STATE_DONE || session.state === STATE_ERROR) {
        sessions.delete(key);
        removed += 1;
      }
    }
    return removed > 0;
  }

  return {
    applyEvent,
    listSessions,
    getSummary,
    acknowledgeSession,
    clearCompleted,
    pruneExpired,
  };
}

module.exports = {
  STATE_WAITING,
  STATE_ERROR,
  STATE_DONE,
  STATE_WORKING,
  STATE_IDLE,
  normalizeProvider,
  normalizeState,
  createAgentStore,
};
