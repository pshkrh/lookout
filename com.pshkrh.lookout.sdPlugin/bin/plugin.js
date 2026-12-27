#!/usr/bin/env node
"use strict";

const http = require("node:http");

const { createStreamDeckClient } = require("./lib/streamdeck-client");
const {
  STATE_WAITING,
  STATE_ERROR,
  STATE_DONE,
  STATE_WORKING,
  createAgentStore,
} = require("./lib/state");
const { renderStatusKey, renderSessionSlotKey } = require("./lib/render");

const ACTION_STATUS = "com.pshkrh.lookout.status";
const ACTION_SESSION = "com.pshkrh.lookout.session";

const HTTP_HOST = "127.0.0.1";
const HTTP_PORT = Number(process.env.LOOKOUT_PORT || 28941);
const LONG_PRESS_MS = 600;
const WORKING_TICK_MS = 125;
const WAITING_TICK_MS = 1000;
const DONE_TTL_MS = 5 * 60 * 1000;
const MAX_BODY_BYTES = 256 * 1024;

const client = createStreamDeckClient();
const store = createAgentStore();

// context -> { context, action, coordinates, settings, lastImage, cycleIndex, keyDownAt, assignedSessionKey }
const contexts = new Map();
let tickTimer = null;
let tickIntervalMs = 0;
let expiryTimer = null;
let pulsePhase = 0;

function normalizeSettings(raw) {
  const settings = raw && typeof raw === "object" ? raw : {};
  const provider = typeof settings.provider === "string" && settings.provider ? settings.provider : "all";
  return { provider };
}

function getOrderedSessionContexts() {
  return Array.from(contexts.values())
    .filter((ctx) => ctx.action === ACTION_SESSION)
    .sort((a, b) => {
      const ar = (a.coordinates && a.coordinates.row) || 0;
      const br = (b.coordinates && b.coordinates.row) || 0;
      if (ar !== br) {
        return ar - br;
      }
      const ac = (a.coordinates && a.coordinates.column) || 0;
      const bc = (b.coordinates && b.coordinates.column) || 0;
      return ac - bc;
    });
}

function setKeyImage(ctx, dataUrl) {
  if (ctx.lastImage === dataUrl) {
    return;
  }
  ctx.lastImage = dataUrl;
  client.setImage(ctx.context, dataUrl);
}

function renderAll(now = Date.now()) {
  if (contexts.size === 0) {
    return;
  }

  for (const ctx of contexts.values()) {
    if (ctx.action !== ACTION_STATUS) {
      continue;
    }
    const summary = store.getSummary(ctx.settings.provider, now);
    if (summary.total === 0 || ctx.cycleIndex >= summary.total) {
      ctx.cycleIndex = 0;
    }
    const image = renderStatusKey(summary, now, pulsePhase, ctx.cycleIndex);
    setKeyImage(ctx, image);
  }

  const sessionContexts = getOrderedSessionContexts();
  if (sessionContexts.length > 0) {
    const allSessions = store.listSessions("all", now);
    // Track slot index independently per provider filter so filtered keys start at 0.
    const slotCountByProvider = new Map();
    for (const ctx of sessionContexts) {
      const filter = ctx.settings.provider || "all";
      const slotIdx = slotCountByProvider.get(filter) || 0;
      slotCountByProvider.set(filter, slotIdx + 1);

      const filtered =
        filter !== "all" ? allSessions.filter((s) => s.provider === filter) : allSessions;
      const session = filtered[slotIdx] || null;
      ctx.assignedSessionKey = session ? session.key : null;
      const image = renderSessionSlotKey(session, now, pulsePhase);
      setKeyImage(ctx, image);
    }
  }

  syncTickTimer(now);
}

function desiredTickIntervalMs(now = Date.now()) {
  if (contexts.size === 0) {
    return 0;
  }
  const active = store.listSessions("all", now);
  if (active.some((s) => s.state === STATE_WORKING)) {
    return WORKING_TICK_MS;
  }
  if (active.some((s) => s.state === STATE_WAITING)) {
    return WAITING_TICK_MS;
  }
  return 0;
}

function syncTickTimer(now = Date.now()) {
  const nextInterval = desiredTickIntervalMs(now);
  if (nextInterval !== tickIntervalMs) {
    if (tickTimer !== null) {
      clearInterval(tickTimer);
      tickTimer = null;
    }
    tickIntervalMs = nextInterval;
    if (nextInterval > 0) {
      tickTimer = setInterval(() => {
        pulsePhase += nextInterval === WORKING_TICK_MS ? 1 : 8;
        renderAll(Date.now());
      }, nextInterval);
    } else {
      pulsePhase = 0;
    }
  }

  if (expiryTimer !== null) {
    clearTimeout(expiryTimer);
    expiryTimer = null;
  }

  // Only schedule a one-shot expiry timer when the 1s tick timer is not already running.
  if (tickTimer === null && contexts.size > 0) {
    const doneSessions = store
      .listSessions("all", now)
      .filter((s) => s.state === STATE_DONE || s.state === STATE_ERROR);
    if (doneSessions.length > 0) {
      const nextExpiryAt = Math.min(...doneSessions.map((s) => s.updatedAt + DONE_TTL_MS));
      const delayMs = Math.max(1000, nextExpiryAt - now + 250);
      expiryTimer = setTimeout(() => {
        expiryTimer = null;
        renderAll(Date.now());
      }, delayMs);
    }
  }
}

function handleShortPress(ctx) {
  const now = Date.now();

  if (ctx.action === ACTION_SESSION) {
    const sessions = store.listSessions(ctx.settings.provider, now);
    const target = sessions.find((s) => s.key === ctx.assignedSessionKey);
    if (target && (target.state === STATE_DONE || target.state === STATE_ERROR)) {
      store.acknowledgeSession(target.key);
      renderAll(now);
    }
    return;
  }

  const summary = store.getSummary(ctx.settings.provider, now);
  if (!summary.primary) {
    return;
  }

  const hasActiveWork = summary.counts.working > 0 || summary.counts.waiting > 0;

  if (summary.total > 1 && hasActiveWork) {
    ctx.cycleIndex = (ctx.cycleIndex + 1) % summary.total;
    renderAll(now);
    return;
  }

  const shown = summary.sessions[ctx.cycleIndex % summary.total] || summary.primary;
  if (shown && (shown.state === STATE_DONE || shown.state === STATE_ERROR)) {
    store.acknowledgeSession(shown.key);
    if (ctx.cycleIndex >= summary.total - 1) {
      ctx.cycleIndex = 0;
    }
    renderAll(now);
  }
}

function handleLongPress(ctx) {
  const cleared = store.clearCompleted(ctx.settings.provider);
  ctx.cycleIndex = 0;
  if (cleared) {
    renderAll(Date.now());
  }
}

function handleStreamDeckEvent(event) {
  if (event.action !== ACTION_STATUS && event.action !== ACTION_SESSION) {
    return;
  }

  if (event.event === "willAppear") {
    const settings = normalizeSettings(event.payload && event.payload.settings);
    contexts.set(event.context, {
      context: event.context,
      action: event.action,
      coordinates: (event.payload && event.payload.coordinates) || null,
      settings,
      lastImage: "",
      cycleIndex: 0,
      keyDownAt: 0,
      assignedSessionKey: null,
    });
    client.setTitle(event.context, "");
    renderAll(Date.now());
    return;
  }

  if (event.event === "willDisappear") {
    contexts.delete(event.context);
    syncTickTimer(Date.now());
    return;
  }

  if (event.event === "didReceiveSettings") {
    const ctx = contexts.get(event.context);
    if (!ctx) {
      return;
    }
    ctx.settings = normalizeSettings(event.payload && event.payload.settings);
    ctx.lastImage = "";
    renderAll(Date.now());
    return;
  }

  if (event.event === "keyDown") {
    const ctx = contexts.get(event.context);
    if (ctx) {
      ctx.keyDownAt = Date.now();
    }
    return;
  }

  if (event.event === "keyUp") {
    const ctx = contexts.get(event.context);
    if (!ctx) {
      return;
    }
    const heldMs = ctx.keyDownAt ? Date.now() - ctx.keyDownAt : 0;
    ctx.keyDownAt = 0;

    if (heldMs >= LONG_PRESS_MS) {
      handleLongPress(ctx);
    } else {
      handleShortPress(ctx);
    }
  }
}

function startHttpServer() {
  const server = http.createServer((req, res) => {
    const urlPath = (req.url || "/").split("?")[0];

    if (req.method === "GET" && urlPath === "/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, port: HTTP_PORT }));
      return;
    }

    if (req.method === "GET" && urlPath === "/state") {
      const summary = store.getSummary("all", Date.now());
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(summary));
      return;
    }

    if (req.method === "POST" && urlPath === "/event") {
      const chunks = [];
      let totalBytes = 0;
      let tooLarge = false;
      req.on("data", (chunk) => {
        totalBytes += chunk.length;
        if (totalBytes > MAX_BODY_BYTES) {
          tooLarge = true;
          res.writeHead(413, { "content-type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: "payload_too_large" }));
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on("end", () => {
        if (tooLarge) {
          return;
        }
        try {
          const payload = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
          const result = store.applyEvent(payload, Date.now());
          if (result.changed) {
            if (
              result.session &&
              (result.transitionedTo === STATE_WAITING || result.transitionedTo === STATE_ERROR)
            ) {
              for (const ctx of contexts.values()) {
                if (ctx.settings.provider === "all" || ctx.settings.provider === result.session.provider) {
                  ctx.cycleIndex = 0;
                }
              }
            }
            renderAll(Date.now());
          }
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ ok: true }));
        } catch (error) {
          res.writeHead(400, { "content-type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: String(error.message || error) }));
        }
      });
      return;
    }

    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: false, error: "not_found" }));
  });

  server.on("error", (error) => {
    client.logMessage(`HTTP server error on ${HTTP_HOST}:${HTTP_PORT}: ${String(error.message || error)}`);
  });

  server.listen(HTTP_PORT, HTTP_HOST, () => {
    client.logMessage(`Listening on http://${HTTP_HOST}:${HTTP_PORT}`);
  });
}

function start() {
  client.onEvent(handleStreamDeckEvent);
  client.connect();
  startHttpServer();
}

start();
