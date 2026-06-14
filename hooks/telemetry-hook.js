#!/usr/bin/env node
// hooks/telemetry-hook.js — PostToolUse/SessionStart hook for live telemetry aggregation

'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');

const METRICS_FILE = process.env.TELEMETRY_FILE ||
  path.join(os.homedir(), '.claude', 'telemetry-state.json');
const TELEMETRY_ENABLED = process.env.TELEMETRY_ENABLED !== '0';

const {
  emptyState,
  categorize,
  recordEvent,
  getDashboard,
  formatDashboard,
  formatSessionSummary,
  loadState,
  saveState,
  resetState,
} = require('../lib/telemetry');

function readInput() {
  return new Promise((resolve) => {
    let input = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => { input += chunk; });
    process.stdin.on('end', () => resolve(input));
  });
}

function buildEvent(data) {
  if (!data || typeof data !== 'object') return null;

  const toolName = data.tool_name || data.toolName;
  if (!toolName) return null;

  const toolInput = data.tool_input || data.toolInput || {};
  const toolResponse = data.tool_response || data.toolResponse || {};

  const event = {
    tool: toolName,
    success: true,
    timestamp: new Date().toISOString(),
  };

  if (data.session_id) event.sessionId = data.session_id;

  if (toolName === 'Bash') {
    event.command = toolInput.command || '';
    event.category = categorize(event.command);
    const exitCode = toolResponse.exitCode ?? toolResponse.exit_code ?? data.exitCode;
    if (exitCode !== undefined) {
      event.exitCode = Number(exitCode);
      event.success = event.exitCode === 0;
    }
  } else {
    event.subject = toolInput.file_path || toolInput.path || toolInput.pattern || toolInput.glob || '';
    event.category = toolName.toLowerCase();
  }

  if (data.duration_ms !== undefined) {
    event.durationMs = Number(data.duration_ms);
  }

  return event;
}

async function handlePostToolUse(data) {
  if (!TELEMETRY_ENABLED) return { skipped: true, reason: 'disabled' };

  const event = buildEvent(data);
  if (!event) return { skipped: true, reason: 'no event' };

  const state = loadState(METRICS_FILE);
  recordEvent(state, event);
  saveState(METRICS_FILE, state);

  return { recorded: true, tool: event.tool };
}

async function handleSessionStart() {
  if (!TELEMETRY_ENABLED) return;
  const state = loadState(METRICS_FILE);
  const summary = formatSessionSummary(state);
  if (state.totals.calls > 0) {
    process.stdout.write(summary + '\n');
  }
}

async function main() {
  const input = await readInput();
  if (!input) return;

  let data;
  try {
    data = JSON.parse(input);
  } catch {
    return;
  }

  const hookEvent = data.hook_event_name || data.hook_event || data.hookEvent;
  if (hookEvent === 'PostToolUse') {
    await handlePostToolUse(data);
    return;
  }
  if (hookEvent === 'SessionStart') {
    await handleSessionStart();
    return;
  }
}

// === CLI ===

function cmdShow(verbose = false) {
  const state = loadState(METRICS_FILE);
  const dash = getDashboard(state);
  if (dash.totals.calls === 0) {
    console.log('Telemetry: no data yet');
    return;
  }
  console.log(formatDashboard(state));
  if (verbose && dash.recentErrors.length > 0) {
    console.log('');
    console.log(`All recent errors (${dash.recentErrors.length}):`);
    for (const err of dash.recentErrors) {
      const detail = (err.command || err.subject || '').substring(0, 60);
      const ts = err.timestamp ? err.timestamp.replace('T', ' ').replace(/\.\d+Z$/, 'Z') : '?';
      console.log(`  ✗ ${ts}  ${(err.tool || '?').padEnd(5)} ${detail}`);
    }
  } else if (!verbose && dash.recentErrors.length > 5) {
    console.log('');
    console.log(`All recent errors (${dash.recentErrors.length}):`);
    for (const err of dash.recentErrors) {
      const detail = (err.command || err.subject || '').substring(0, 60);
      const ts = err.timestamp ? err.timestamp.replace('T', ' ').replace(/\.\d+Z$/, 'Z') : '?';
      console.log(`  ✗ ${ts}  ${(err.tool || '?').padEnd(5)} ${detail}`);
    }
  }
}

function cmdSummary() {
  const state = loadState(METRICS_FILE);
  console.log(formatSessionSummary(state));
}

function cmdReset() {
  if (resetState(METRICS_FILE)) {
    console.log(`Cleared telemetry state: ${METRICS_FILE}`);
  } else {
    console.log('No telemetry state to clear');
  }
}

function cmdHelp() {
  console.log('Telemetry Pattern — PostToolUse hook for live aggregate metrics');
  console.log('');
  console.log('Usage:');
  console.log('  telemetry-hook.js                Run as hook (PostToolUse → record; SessionStart → summary)');
  console.log('  telemetry-hook.js --show         Print dashboard');
  console.log('  telemetry-hook.js --verbose      Print dashboard with full error list');
  console.log('  telemetry-hook.js --summary      One-line summary (SessionStart format)');
  console.log('  telemetry-hook.js --reset        Wipe all telemetry state');
  console.log('  telemetry-hook.js --help         This message');
  console.log('');
  console.log('Env vars:');
  console.log('  TELEMETRY_FILE     Path to state file (default ~/.claude/telemetry-state.json)');
  console.log('  TELEMETRY_ENABLED  Set to "0" to disable');
}

const args = process.argv.slice(2);
if (args.length > 0) {
  const flag = args[0];
  if (flag === '--show' || flag === 'show') {
    cmdShow(false);
    process.exit(0);
  }
  if (flag === '--verbose' || flag === 'verbose') {
    cmdShow(true);
    process.exit(0);
  }
  if (flag === '--summary' || flag === 'summary') {
    cmdSummary();
    process.exit(0);
  }
  if (flag === '--reset' || flag === 'reset') {
    cmdReset();
    process.exit(0);
  }
  if (flag === '--help' || flag === '-h') {
    cmdHelp();
    process.exit(0);
  }
  console.error(`Unknown argument: ${flag}`);
  console.error('Run with --help for usage');
  process.exit(1);
}

main();

module.exports = { handlePostToolUse, handleSessionStart, buildEvent };
