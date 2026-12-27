"use strict";

const { STATE_WAITING, STATE_ERROR, STATE_DONE, STATE_WORKING, STATE_IDLE } = require("./state");

const KEY_SIZE = 72;
const STATE_LABEL_FONT_SIZE = 14.5;

const PROVIDER_FULL = {
  antigravity: "Antigravity",
  opencode: "OpenCode",
  claude: "Claude",
  codex: "Codex",
  all: "AI",
};

const PROVIDER_SHORT = {
  antigravity: "AGY",
  opencode: "OC",
  claude: "Claude",
  codex: "Codex",
  all: "AI",
};

const PALETTES = {
  [STATE_WAITING]: {
    bgTop: "#F59E0B",
    bgBottom: "#B45309",
    border: "#FDE68A",
    label: "Waiting",
    text: "#FFFFFF",
    subtext: "#FEF3C7",
  },
  [STATE_ERROR]: {
    bgTop: "#EF4444",
    bgBottom: "#991B1B",
    border: "#FCA5A5",
    label: "Error",
    text: "#FFFFFF",
    subtext: "#FEE2E2",
  },
  [STATE_DONE]: {
    bgTop: "#22C55E",
    bgBottom: "#15803D",
    border: "#86EFAC",
    label: "Done",
    text: "#FFFFFF",
    subtext: "#DCFCE7",
  },
  [STATE_WORKING]: {
    bgTop: "#2563EB",
    bgBottom: "#1E40AF",
    border: "#93C5FD",
    label: "Working",
    text: "#FFFFFF",
    subtext: "#DBEAFE",
  },
};

function escapeXml(text) {
  return String(text || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function formatDuration(ms) {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  if (totalSeconds < 60) {
    return `${totalSeconds}s`;
  }
  const minutes = Math.floor(totalSeconds / 60);
  if (minutes < 60) {
    return `${minutes}m`;
  }
  const hours = Math.floor(minutes / 60);
  return `${hours}h`;
}

function svgToDataUrl(svg) {
  return `data:image/svg+xml;base64,${Buffer.from(svg, "utf8").toString("base64")}`;
}

function renderIdleKey(providerFilter) {
  const filterLabel =
    providerFilter && providerFilter !== "all" ? PROVIDER_SHORT[providerFilter] || "" : "";
  const bottomLabel = filterLabel ? `${filterLabel} · Idle` : "Idle";

  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${KEY_SIZE}" height="${KEY_SIZE}" viewBox="0 0 ${KEY_SIZE} ${KEY_SIZE}">` +
    `<defs>` +
    `<linearGradient id="idleBg" x1="0" y1="0" x2="0" y2="1">` +
    `<stop offset="0%" stop-color="#131B2E"/>` +
    `<stop offset="100%" stop-color="#0B0F1A"/>` +
    `</linearGradient>` +
    `</defs>` +
    `<rect x="1.5" y="1.5" width="${KEY_SIZE - 3}" height="${KEY_SIZE - 3}" rx="11" ry="11" ` +
    `fill="url(#idleBg)" stroke="#243044" stroke-width="2"/>` +
    `<text x="${KEY_SIZE / 2}" y="16" text-anchor="middle" font-family="Helvetica, Arial, sans-serif" ` +
    `font-size="9" font-weight="700" fill="#94A3B8">Lookout</text>` +
    `<rect x="9" y="28" width="54" height="18" rx="9" ry="9" fill="#0F172A" stroke="#1E293B" stroke-width="1.5"/>` +
    `<circle cx="19.5" cy="37" r="3.8" fill="#3B82F6"/>` +
    `<circle cx="30.5" cy="37" r="3.8" fill="#F59E0B"/>` +
    `<circle cx="41.5" cy="37" r="3.8" fill="#22C55E"/>` +
    `<circle cx="52.5" cy="37" r="3.8" fill="#EF4444"/>` +
    `<text x="${KEY_SIZE / 2}" y="62" text-anchor="middle" font-family="Helvetica, Arial, sans-serif" ` +
    `font-size="10" font-weight="600" fill="#64748B">${escapeXml(bottomLabel)}</text>` +
    `</svg>`;

  return svgToDataUrl(svg);
}

function renderStatusKey(summary, now = Date.now(), pulsePhase = 0, viewIndex = 0) {
  const safeIndex =
    summary.sessions && summary.sessions.length > 0
      ? ((viewIndex % summary.sessions.length) + summary.sessions.length) % summary.sessions.length
      : 0;
  const shown = (summary.sessions && summary.sessions[safeIndex]) || summary.primary;
  const state = shown ? shown.state : summary.state || STATE_IDLE;

  if (state === STATE_IDLE || !shown) {
    return renderIdleKey(summary.providerFilter);
  }

  const palette = PALETTES[state] || PALETTES[STATE_WORKING];
  const fullLabel = PROVIDER_FULL[shown.provider] || "AI";
  const shortLabel = PROVIDER_SHORT[shown.provider] || fullLabel;
  const topText =
    summary.total > 1
      ? `${fullLabel.length > 6 ? shortLabel : fullLabel} ${safeIndex + 1}/${summary.total}`
      : fullLabel;
  const topFontSize = topText.length >= 10 ? 8.2 : topText.length >= 8 ? 8.8 : 9.5;

  const isTerminal = state === STATE_DONE || state === STATE_ERROR;
  const durationText = isTerminal
    ? shown.finalDurationMs != null
      ? formatDuration(shown.finalDurationMs)
      : "ready"
    : formatDuration(now - shown.stateSince);

  const isPulseOn = Math.floor(pulsePhase / 8) % 2 === 1;
  const strokeWidth = state === STATE_WAITING && isPulseOn ? 4 : 2.2;

  // Classic left-to-right indeterminate progress bar along the bottom edge for Working state.
  let progressClipDef = "";
  let progressBar = "";
  if (state === STATE_WORKING) {
    const trackX = 12;
    const trackW = KEY_SIZE - 24;
    const barW = 20;
    const t = (pulsePhase % 16) / 16;
    const activeX = (trackX - barW + t * (trackW + barW)).toFixed(1);
    progressClipDef =
      `<clipPath id="trackClip">` +
      `<rect x="${trackX}" y="64.5" width="${trackW}" height="3" rx="1.5" ry="1.5"/>` +
      `</clipPath>`;
    progressBar =
      `<rect x="${trackX}" y="64.5" width="${trackW}" height="3" rx="1.5" ry="1.5" fill="#FFFFFF" fill-opacity="0.22"/>` +
      `<g clip-path="url(#trackClip)">` +
      `<rect x="${activeX}" y="64.5" width="${barW}" height="3" rx="1.5" ry="1.5" fill="#FFFFFF" fill-opacity="0.92"/>` +
      `</g>`;
  }

  const durationY = state === STATE_WORKING ? 59 : 61;

  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${KEY_SIZE}" height="${KEY_SIZE}" viewBox="0 0 ${KEY_SIZE} ${KEY_SIZE}">` +
    `<defs>` +
    `<linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">` +
    `<stop offset="0%" stop-color="${palette.bgTop}"/>` +
    `<stop offset="100%" stop-color="${palette.bgBottom}"/>` +
    `</linearGradient>` +
    progressClipDef +
    `</defs>` +
    `<rect x="1.5" y="1.5" width="${KEY_SIZE - 3}" height="${KEY_SIZE - 3}" rx="11" ry="11" ` +
    `fill="url(#bg)" stroke="${palette.border}" stroke-width="${strokeWidth}"/>` +
    `<rect x="6" y="6" width="${KEY_SIZE - 12}" height="15" rx="4.5" ry="4.5" fill="#000000" fill-opacity="0.32"/>` +
    `<text x="${KEY_SIZE / 2}" y="16.8" text-anchor="middle" font-family="Helvetica, Arial, sans-serif" ` +
    `font-size="${topFontSize}" font-weight="700" fill="${palette.text}">${escapeXml(topText)}</text>` +
    `<text x="${KEY_SIZE / 2}" y="43" text-anchor="middle" font-family="Helvetica, Arial, sans-serif" ` +
    `font-size="${STATE_LABEL_FONT_SIZE}" font-weight="700" fill="${palette.text}">${escapeXml(palette.label)}</text>` +
    `<text x="${KEY_SIZE / 2}" y="${durationY}" text-anchor="middle" font-family="Helvetica, Arial, sans-serif" ` +
    `font-size="11" font-weight="700" fill="${palette.subtext}">${escapeXml(durationText)}</text>` +
    progressBar +
    `</svg>`;

  return svgToDataUrl(svg);
}

function renderSessionSlotKey(session, now = Date.now(), pulsePhase = 0) {
  if (!session) {
    const svg =
      `<svg xmlns="http://www.w3.org/2000/svg" width="${KEY_SIZE}" height="${KEY_SIZE}" viewBox="0 0 ${KEY_SIZE} ${KEY_SIZE}">` +
      `<rect x="1.5" y="1.5" width="${KEY_SIZE - 3}" height="${KEY_SIZE - 3}" rx="11" ry="11" ` +
      `fill="#0B0F1A" stroke="#1E293B" stroke-width="1.5"/>` +
      `</svg>`;
    return svgToDataUrl(svg);
  }

  return renderStatusKey(
    {
      providerFilter: session.provider,
      state: session.state,
      primary: session,
      sessions: [session],
      total: 1,
      counts: {},
    },
    now,
    pulsePhase,
    0
  );
}

module.exports = {
  PROVIDER_SHORT,
  STATE_LABEL_FONT_SIZE,
  formatDuration,
  renderStatusKey,
  renderSessionSlotKey,
};
