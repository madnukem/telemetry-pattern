// lib/telemetry.js — Telemetry Pattern logic (live aggregate metrics)

'use strict';

const fs = require('fs');
const path = require('path');

const MAX_LATENCY_SAMPLES = 1000;
const MAX_RECENT_ERRORS = 20;
const SESSION_WINDOW_MS = 60 * 60 * 1000; // last hour is "active session"

function categorize(command) {
  if (!command || typeof command !== 'string') return 'default';
  const cmd = command.trim();
  if (/^gh\s/i.test(cmd) || /^git\s+(push|pull|fetch|clone)/i.test(cmd) || /^git\s+api/i.test(cmd)) {
    return 'github';
  }
  if (/\banthropic\b/i.test(cmd) || /\bopenai\b/i.test(cmd) || /ANTHROPIC_API/i.test(cmd) ||
      /^curl.*api\.(openai|anthropic)/i.test(cmd)) {
    return 'llm';
  }
  if (/^mcp\s/i.test(cmd) || /mcp-server/i.test(cmd)) {
    return 'mcp';
  }
  return 'default';
}

function emptyState() {
  return {
    totals: { calls: 0, errors: 0, totalDurationMs: 0 },
    byTool: {},
    byCategory: {},
    recentErrors: [],
    firstUpdated: null,
    lastUpdated: null,
  };
}

function ensureBucket(state, key, map) {
  if (!state[map][key]) {
    state[map][key] = {
      calls: 0,
      errors: 0,
      totalDurationMs: 0,
      durations: [],
    };
  }
  return state[map][key];
}

function percentile(sortedValues, p) {
  if (!sortedValues.length) return 0;
  if (sortedValues.length === 1) return sortedValues[0];
  const rank = (p / 100) * (sortedValues.length - 1);
  const lo = Math.floor(rank);
  const hi = Math.ceil(rank);
  if (lo === hi) return sortedValues[lo];
  const weight = rank - lo;
  return sortedValues[lo] * (1 - weight) + sortedValues[hi] * weight;
}

/**
 * Push duration, capping the sample buffer to MAX_LATENCY_SAMPLES.
 * Mutates the bucket.
 */
function pushDuration(bucket, ms) {
  if (typeof ms !== 'number' || !isFinite(ms) || ms < 0) return;
  bucket.durations.push(ms);
  if (bucket.durations.length > MAX_LATENCY_SAMPLES) {
    bucket.durations.shift();
  }
}

/**
 * Record a tool-execution event into the state.
 * Returns the updated state (mutated in place for performance).
 */
function recordEvent(state, event) {
  if (!event || typeof event !== 'object') return state;
  if (!state || typeof state !== 'object') state = emptyState();

  const tool = event.tool || 'unknown';
  const category = event.category || (tool === 'Bash' ? categorize(event.command) : tool.toLowerCase());
  const success = event.success !== false;
  const durationMs = typeof event.durationMs === 'number' ? event.durationMs : undefined;

  state.totals.calls++;
  if (!success) state.totals.errors++;
  if (durationMs !== undefined) state.totals.totalDurationMs += durationMs;

  const toolBucket = ensureBucket(state, tool, 'byTool');
  toolBucket.calls++;
  if (!success) toolBucket.errors++;
  if (durationMs !== undefined) {
    toolBucket.totalDurationMs += durationMs;
    pushDuration(toolBucket, durationMs);
  }

  const catBucket = ensureBucket(state, category, 'byCategory');
  catBucket.calls++;
  if (!success) catBucket.errors++;
  if (durationMs !== undefined) {
    catBucket.totalDurationMs += durationMs;
    pushDuration(catBucket, durationMs);
  }

  if (!success) {
    state.recentErrors.unshift({
      timestamp: event.timestamp || new Date().toISOString(),
      tool,
      category,
      command: event.command,
      subject: event.subject,
      exitCode: event.exitCode,
    });
    if (state.recentErrors.length > MAX_RECENT_ERRORS) {
      state.recentErrors.length = MAX_RECENT_ERRORS;
    }
  }

  const nowIso = new Date().toISOString();
  if (!state.firstUpdated) state.firstUpdated = nowIso;
  state.lastUpdated = nowIso;

  return state;
}

function getStats(bucket) {
  if (!bucket) {
    return { calls: 0, errors: 0, errorRate: 0, avgMs: 0, p50Ms: 0, p95Ms: 0, p99Ms: 0 };
  }
  const calls = bucket.calls || 0;
  const errors = bucket.errors || 0;
  const durations = (bucket.durations || []).slice().sort((a, b) => a - b);
  const totalMs = bucket.totalDurationMs || 0;
  return {
    calls,
    errors,
    errorRate: calls > 0 ? errors / calls : 0,
    avgMs: calls > 0 ? totalMs / calls : 0,
    p50Ms: percentile(durations, 50),
    p95Ms: percentile(durations, 95),
    p99Ms: percentile(durations, 99),
  };
}

/**
 * Build aggregated dashboard object.
 */
function getDashboard(state) {
  if (!state) return emptyDashboard();
  const totals = state.totals || { calls: 0, errors: 0, totalDurationMs: 0 };
  const byTool = {};
  for (const [k, v] of Object.entries(state.byTool || {})) {
    byTool[k] = getStats(v);
  }
  const byCategory = {};
  for (const [k, v] of Object.entries(state.byCategory || {})) {
    byCategory[k] = getStats(v);
  }
  return {
    totals: {
      calls: totals.calls || 0,
      errors: totals.errors || 0,
      errorRate: totals.calls > 0 ? totals.errors / totals.calls : 0,
      avgMs: totals.calls > 0 ? totals.totalDurationMs / totals.calls : 0,
    },
    byTool,
    byCategory,
    recentErrors: state.recentErrors || [],
    firstUpdated: state.firstUpdated,
    lastUpdated: state.lastUpdated,
  };
}

function emptyDashboard() {
  return {
    totals: { calls: 0, errors: 0, errorRate: 0, avgMs: 0 },
    byTool: {},
    byCategory: {},
    recentErrors: [],
    firstUpdated: null,
    lastUpdated: null,
  };
}

function formatMs(ms) {
  if (!ms || ms === 0) return '0ms';
  if (ms < 1) return `${ms.toFixed(2)}ms`;
  if (ms < 1000) return `${ms.toFixed(0)}ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`;
  return `${(ms / 60000).toFixed(1)}min`;
}

function formatPercent(rate) {
  return `${(rate * 100).toFixed(1)}%`;
}

function formatRow(name, stats, longestName) {
  const n = (name || '').padEnd(longestName);
  const calls = String(stats.calls).padStart(5);
  const errs = `${stats.errors} err`.padStart(8);
  const rate = `(${formatPercent(stats.errorRate)})`.padStart(7);
  const avg = `avg ${formatMs(stats.avgMs)}`.padStart(10);
  const p95 = `p95 ${formatMs(stats.p95Ms)}`.padStart(11);
  return `  ${n}  ${calls}  ${errs} ${rate}  ${avg}  ${p95}`;
}

function formatDashboard(state) {
  const dash = getDashboard(state);
  const lines = [];

  lines.push('Telemetry Dashboard');
  lines.push('═'.repeat(78));
  lines.push(`Total: ${dash.totals.calls} calls | Errors: ${dash.totals.errors} (${formatPercent(dash.totals.errorRate)}) | Avg: ${formatMs(dash.totals.avgMs)}`);
  if (dash.firstUpdated) {
    lines.push(`Window: ${dash.firstUpdated} → ${dash.lastUpdated}`);
  }

  if (Object.keys(dash.byTool).length > 0) {
    lines.push('');
    lines.push('By tool:');
    const longest = Math.max(...Object.keys(dash.byTool).map(k => k.length), 5);
    for (const [tool, stats] of Object.entries(dash.byTool).sort((a, b) => b[1].calls - a[1].calls)) {
      lines.push(formatRow(tool, stats, longest));
    }
  }

  if (Object.keys(dash.byCategory).length > 0) {
    lines.push('');
    lines.push('By category:');
    const longest = Math.max(...Object.keys(dash.byCategory).map(k => k.length), 8);
    for (const [cat, stats] of Object.entries(dash.byCategory).sort((a, b) => b[1].calls - a[1].calls)) {
      const flag = stats.errorRate > 0.1 ? '  ⚠' : '';
      lines.push(formatRow(cat, stats, longest) + flag);
    }
  }

  if (dash.recentErrors.length > 0) {
    lines.push('');
    lines.push(`Last ${dash.recentErrors.length} errors:`);
    for (const err of dash.recentErrors.slice(0, 5)) {
      const detail = (err.command || err.subject || '').substring(0, 50);
      const ts = err.timestamp ? err.timestamp.replace('T', ' ').replace(/\.\d+Z$/, 'Z') : '?';
      lines.push(`  ✗ ${ts}  ${(err.tool || '?').padEnd(5)} ${detail}`);
    }
    if (dash.recentErrors.length > 5) {
      lines.push(`  ... and ${dash.recentErrors.length - 5} more (use --verbose)`);
    }
  }

  lines.push('═'.repeat(78));
  return lines.join('\n');
}

/**
 * Compact SessionStart summary — one-line health.
 */
function formatSessionSummary(state) {
  const dash = getDashboard(state);
  if (dash.totals.calls === 0) {
    return 'Telemetry: no data yet';
  }
  const errRate = (dash.totals.errorRate * 100).toFixed(1);
  const avg = formatMs(dash.totals.avgMs);
  let topTool = '—';
  let topCount = 0;
  for (const [tool, stats] of Object.entries(dash.byTool)) {
    if (stats.calls > topCount) {
      topCount = stats.calls;
      topTool = tool;
    }
  }
  return `Telemetry: ${dash.totals.calls} calls | ${errRate}% err | avg ${avg} | top: ${topTool} (${topCount})`;
}

function loadState(metricsFile) {
  try {
    const raw = fs.readFileSync(metricsFile, 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed.totals) return emptyState();
    return parsed;
  } catch {
    return emptyState();
  }
}

function saveState(metricsFile, state) {
  fs.mkdirSync(path.dirname(metricsFile), { recursive: true });
  fs.writeFileSync(metricsFile, JSON.stringify(state, null, 2), 'utf8');
}

function resetState(metricsFile) {
  try {
    fs.unlinkSync(metricsFile);
    return true;
  } catch {
    return false;
  }
}

module.exports = {
  MAX_LATENCY_SAMPLES,
  MAX_RECENT_ERRORS,
  SESSION_WINDOW_MS,
  emptyState,
  categorize,
  recordEvent,
  getStats,
  getDashboard,
  formatDashboard,
  formatSessionSummary,
  formatMs,
  formatPercent,
  percentile,
  loadState,
  saveState,
  resetState,
};
