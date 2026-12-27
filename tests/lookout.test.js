"use strict";

const assert = require("node:assert/strict");
const {
  STATE_WAITING,
  STATE_ERROR,
  STATE_DONE,
  STATE_WORKING,
  STATE_IDLE,
  createAgentStore,
} = require("../com.pshkrh.lookout.sdPlugin/bin/lib/state");
const {
  STATE_LABEL_FONT_SIZE,
  renderStatusKey,
  renderSessionSlotKey,
} = require("../com.pshkrh.lookout.sdPlugin/bin/lib/render");

function decodeSvg(dataUrl) {
  assert.ok(dataUrl.startsWith("data:image/svg+xml;base64,"));
  return Buffer.from(dataUrl.split(",")[1], "base64").toString("utf8");
}

function run() {
  const store = createAgentStore();
  const t0 = 1_700_000_000_000;

  // Starts idle
  let summary = store.getSummary("all", t0);
  assert.equal(summary.state, STATE_IDLE);
  assert.equal(summary.total, 0);
  const idleSvg = decodeSvg(renderStatusKey(summary, t0, 0, 0));
  assert.ok(idleSvg.includes("Lookout"));
  assert.ok(idleSvg.includes("Idle"));

  // Antigravity starts working
  const r1 = store.applyEvent(
    { provider: "antigravity", sessionId: "conv-1", state: "working", cwd: "/Users/me/Projects/lookout" },
    t0
  );
  assert.equal(r1.changed, true);
  assert.equal(r1.transitionedTo, STATE_WORKING);

  // OpenCode asks a question -> Waiting overrides Working
  const r2 = store.applyEvent(
    { provider: "opencode", sessionId: "oc-1", state: "waiting", project: "site" },
    t0 + 5000
  );
  assert.equal(r2.transitionedTo, STATE_WAITING);

  summary = store.getSummary("all", t0 + 10000);
  assert.equal(summary.state, STATE_WAITING);
  assert.equal(summary.total, 2);
  assert.equal(summary.primary.provider, "opencode");

  // Multi-session pill shows 1/2 and 2/2 when cycling
  const multiSvg1 = decodeSvg(renderStatusKey(summary, t0 + 10000, 0, 0));
  const multiSvg2 = decodeSvg(renderStatusKey(summary, t0 + 10000, 0, 1));
  assert.ok(multiSvg1.includes("OC 1/2"));
  assert.ok(multiSvg1.includes("Waiting"));
  assert.ok(multiSvg2.includes("AGY 2/2"));
  assert.ok(multiSvg2.includes("Working"));
  assert.ok(multiSvg2.includes('y="64.5"'), "Working key should render bottom progress bar");

  // Filtering by provider works
  const agyOnly = store.getSummary("antigravity", t0 + 10000);
  assert.equal(agyOnly.state, STATE_WORKING);
  assert.equal(agyOnly.total, 1);

  // OpenCode finishes -> active Working Antigravity beats Done OpenCode
  store.applyEvent({ provider: "opencode", sessionId: "oc-1", state: "done" }, t0 + 20000);
  summary = store.getSummary("all", t0 + 20000);
  assert.equal(summary.state, STATE_WORKING);
  assert.equal(summary.primary.provider, "antigravity");

  // Once Antigravity also finishes, Done shows with frozen runtime duration
  store.applyEvent({ provider: "antigravity", sessionId: "conv-1", state: "done" }, t0 + 21000);
  summary = store.getSummary("all", t0 + 25000);
  assert.equal(summary.state, STATE_DONE);
  assert.equal(summary.primary.finalDurationMs, 21000);

  // Done auto-expires after 5 minutes
  assert.equal(store.getSummary("all", t0 + 21000 + 5 * 60 * 1000 + 1000).state, STATE_IDLE);

  // Uniform state label font size across all four active states
  for (const [st, label] of [
    ["working", "Working"],
    ["waiting", "Waiting"],
    ["done", "Done"],
    ["error", "Error"],
  ]) {
    const s = createAgentStore();
    s.applyEvent({ provider: "claude", sessionId: "s1", state: st }, t0);
    const xml = decodeSvg(renderStatusKey(s.getSummary("all", t0 + 5000), t0 + 5000, 0, 0));
    assert.ok(xml.includes(`font-size="${STATE_LABEL_FONT_SIZE}"`), `${label} should use uniform font size`);
    assert.ok(xml.includes(label));
  }

  // Error beats Done and long-press clearCompleted removes it
  const errStore = createAgentStore();
  errStore.applyEvent({ provider: "antigravity", sessionId: "conv-1", state: "error" }, t0 + 30000);
  assert.equal(errStore.getSummary("all", t0 + 30000).state, STATE_ERROR);
  assert.equal(errStore.clearCompleted("all"), true);
  assert.equal(errStore.getSummary("all", t0 + 31000).state, STATE_IDLE);

  // Stale working session expires after 30m
  errStore.applyEvent({ provider: "claude", sessionId: "c-1", state: "working", project: "api" }, t0);
  assert.equal(errStore.getSummary("all", t0 + 31 * 60 * 1000).state, STATE_IDLE);

  const emptySlot = renderSessionSlotKey(null);
  assert.ok(emptySlot.startsWith("data:image/svg+xml;base64,"));

  console.log("lookout tests passed");
}

run();
