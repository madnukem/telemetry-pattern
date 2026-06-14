// tests/telemetry.test.js — Telemetry Pattern unit tests

'use strict';

const fs = require('fs');
const path = require('path');

function createTestSuite() {
  let passed = 0;
  let failed = 0;

  return {
    test(description, fn) {
      try {
        fn();
        console.log(`  PASS: ${description}`);
        passed++;
      } catch (err) {
        console.log(`  FAIL: ${description}`);
        console.log(`    ${err.message}`);
        failed++;
      }
    },
    summary() {
      console.log(`\nResults: ${passed} passed, ${failed} failed, ${passed + failed} total`);
      process.exit(failed > 0 ? 1 : 0);
    }
  };
}

const {
  MAX_LATENCY_SAMPLES,
  MAX_RECENT_ERRORS,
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
} = require('../lib/telemetry');

const suite = createTestSuite();

function uniqueMetricsFile(label) {
  return path.join(__dirname, `.temp-tel-${label}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.json`);
}

// === Constants ===
suite.test('MAX_LATENCY_SAMPLES is 1000', () => {
  if (MAX_LATENCY_SAMPLES !== 1000) throw new Error(`got ${MAX_LATENCY_SAMPLES}`);
});

suite.test('MAX_RECENT_ERRORS is 20', () => {
  if (MAX_RECENT_ERRORS !== 20) throw new Error(`got ${MAX_RECENT_ERRORS}`);
});

// === emptyState ===
suite.test('emptyState returns zeroed structure', () => {
  const s = emptyState();
  if (s.totals.calls !== 0) throw new Error('calls not 0');
  if (s.totals.errors !== 0) throw new Error('errors not 0');
  if (s.totals.totalDurationMs !== 0) throw new Error('duration not 0');
  if (!Array.isArray(s.recentErrors)) throw new Error('recentErrors not array');
  if (Object.keys(s.byTool).length !== 0) throw new Error('byTool not empty');
});

// === categorize (shared logic) ===
suite.test('categorize gh → github', () => {
  if (categorize('gh pr list') !== 'github') throw new Error('gh should be github');
});

suite.test('categorize ls → default', () => {
  if (categorize('ls') !== 'default') throw new Error('ls should be default');
});

suite.test('categorize null → default', () => {
  if (categorize(null) !== 'default') throw new Error('null should default');
});

// === percentile ===
suite.test('percentile of empty array is 0', () => {
  if (percentile([], 50) !== 0) throw new Error('empty should be 0');
});

suite.test('percentile of single value returns that value', () => {
  if (percentile([42], 50) !== 42) throw new Error('single value wrong');
  if (percentile([42], 99) !== 42) throw new Error('single value wrong');
});

suite.test('percentile p50 is median of sorted array', () => {
  // [10, 20, 30, 40, 50] — p50 = 30
  const arr = [10, 20, 30, 40, 50];
  if (percentile(arr, 50) !== 30) throw new Error(`p50 wrong: ${percentile(arr, 50)}`);
});

suite.test('percentile p95 picks high end', () => {
  const arr = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  const p95 = percentile(arr, 95);
  if (p95 < 9) throw new Error(`p95 too low: ${p95}`);
  if (p95 > 10) throw new Error(`p95 too high: ${p95}`);
});

suite.test('percentile interpolates between values', () => {
  // p50 of [0, 100] = 50
  if (percentile([0, 100], 50) !== 50) throw new Error(`expected 50, got ${percentile([0, 100], 50)}`);
  // p25 of [0, 100] = 25
  if (percentile([0, 100], 25) !== 25) throw new Error(`expected 25, got ${percentile([0, 100], 25)}`);
});

suite.test('percentile handles p=0 and p=100', () => {
  const arr = [10, 20, 30];
  if (percentile(arr, 0) !== 10) throw new Error('p=0 should be min');
  if (percentile(arr, 100) !== 30) throw new Error('p=100 should be max');
});

// === recordEvent basics ===
suite.test('recordEvent increments calls on success', () => {
  const s = emptyState();
  recordEvent(s, { tool: 'Bash', command: 'ls', success: true });
  if (s.totals.calls !== 1) throw new Error(`expected 1 call, got ${s.totals.calls}`);
  if (s.totals.errors !== 0) throw new Error('should have 0 errors');
});

suite.test('recordEvent increments errors on failure', () => {
  const s = emptyState();
  recordEvent(s, { tool: 'Bash', command: 'false', success: false });
  if (s.totals.calls !== 1) throw new Error('calls should be 1');
  if (s.totals.errors !== 1) throw new Error('errors should be 1');
});

suite.test('recordEvent tracks byTool buckets', () => {
  const s = emptyState();
  recordEvent(s, { tool: 'Bash', command: 'ls', success: true });
  recordEvent(s, { tool: 'Bash', command: 'pwd', success: true });
  recordEvent(s, { tool: 'Read', subject: '/x', success: true });
  if (s.byTool.Bash.calls !== 2) throw new Error(`Bash calls wrong: ${s.byTool.Bash.calls}`);
  if (s.byTool.Read.calls !== 1) throw new Error('Read calls wrong');
});

suite.test('recordEvent tracks byCategory buckets', () => {
  const s = emptyState();
  recordEvent(s, { tool: 'Bash', command: 'gh pr list', success: true });
  recordEvent(s, { tool: 'Bash', command: 'ls', success: true });
  if (s.byCategory.github.calls !== 1) throw new Error('github wrong');
  if (s.byCategory.default.calls !== 1) throw new Error('default wrong');
});

suite.test('recordEvent uses provided category when present', () => {
  const s = emptyState();
  recordEvent(s, { tool: 'Custom', category: 'special', success: true });
  if (!s.byCategory.special) throw new Error('provided category not used');
  if (s.byCategory.special.calls !== 1) throw new Error('special calls wrong');
});

suite.test('recordEvent adds durationMs to totals', () => {
  const s = emptyState();
  recordEvent(s, { tool: 'Bash', command: 'a', success: true, durationMs: 100 });
  recordEvent(s, { tool: 'Bash', command: 'b', success: true, durationMs: 200 });
  if (s.totals.totalDurationMs !== 300) throw new Error(`got ${s.totals.totalDurationMs}`);
});

suite.test('recordEvent stores latency samples per bucket', () => {
  const s = emptyState();
  recordEvent(s, { tool: 'Bash', command: 'a', success: true, durationMs: 50 });
  recordEvent(s, { tool: 'Bash', command: 'b', success: true, durationMs: 150 });
  if (s.byTool.Bash.durations.length !== 2) throw new Error('durations not stored');
  if (s.byTool.Bash.durations[0] !== 50) throw new Error('first duration wrong');
});

suite.test('recordEvent pushes to recentErrors on failure', () => {
  const s = emptyState();
  recordEvent(s, { tool: 'Bash', command: 'false', success: false, exitCode: 1 });
  if (s.recentErrors.length !== 1) throw new Error('recentErrors empty');
  if (s.recentErrors[0].command !== 'false') throw new Error('command not stored');
  if (s.recentErrors[0].exitCode !== 1) throw new Error('exitCode not stored');
});

suite.test('recentErrors capped at MAX_RECENT_ERRORS', () => {
  const s = emptyState();
  for (let i = 0; i < MAX_RECENT_ERRORS + 5; i++) {
    recordEvent(s, { tool: 'Bash', command: `false${i}`, success: false });
  }
  if (s.recentErrors.length !== MAX_RECENT_ERRORS) {
    throw new Error(`expected cap at ${MAX_RECENT_ERRORS}, got ${s.recentErrors.length}`);
  }
});

suite.test('recentErrors newest first', () => {
  const s = emptyState();
  recordEvent(s, { tool: 'Bash', command: 'first', success: false });
  recordEvent(s, { tool: 'Bash', command: 'second', success: false });
  if (s.recentErrors[0].command !== 'second') throw new Error('second should be first');
});

suite.test('latency samples capped at MAX_LATENCY_SAMPLES', () => {
  const s = emptyState();
  for (let i = 0; i < MAX_LATENCY_SAMPLES + 50; i++) {
    recordEvent(s, { tool: 'Bash', command: 'x', success: true, durationMs: i });
  }
  if (s.byTool.Bash.durations.length !== MAX_LATENCY_SAMPLES) {
    throw new Error(`cap failed: ${s.byTool.Bash.durations.length}`);
  }
});

suite.test('recordEvent updates firstUpdated and lastUpdated', () => {
  const s = emptyState();
  recordEvent(s, { tool: 'Bash', command: 'a', success: true });
  if (!s.firstUpdated) throw new Error('firstUpdated should be set');
  if (!s.lastUpdated) throw new Error('lastUpdated should be set');
  const first = s.firstUpdated;
  // tiny delay
  recordEvent(s, { tool: 'Bash', command: 'b', success: true });
  if (s.firstUpdated !== first) throw new Error('firstUpdated should not change');
});

suite.test('recordEvent handles null event gracefully', () => {
  const s = emptyState();
  recordEvent(s, null);
  if (s.totals.calls !== 0) throw new Error('null event should be no-op');
});

suite.test('recordEvent coerces undefined state to empty', () => {
  const s = recordEvent(null, { tool: 'Bash', command: 'a', success: true });
  if (s.totals.calls !== 1) throw new Error('should have created state');
});

// === getStats ===
suite.test('getStats on missing bucket returns zeros', () => {
  const stats = getStats(null);
  if (stats.calls !== 0 || stats.errors !== 0 || stats.errorRate !== 0) {
    throw new Error('missing bucket should be zeros');
  }
});

suite.test('getStats computes errorRate', () => {
  const s = emptyState();
  recordEvent(s, { tool: 'Bash', command: 'a', success: true });
  recordEvent(s, { tool: 'Bash', command: 'b', success: true });
  recordEvent(s, { tool: 'Bash', command: 'c', success: false });
  const stats = getStats(s.byTool.Bash);
  if (stats.calls !== 3) throw new Error('calls wrong');
  if (stats.errors !== 1) throw new Error('errors wrong');
  if (Math.abs(stats.errorRate - 1/3) > 0.001) throw new Error(`errorRate wrong: ${stats.errorRate}`);
});

suite.test('getStats computes avg from totalDurationMs', () => {
  const s = emptyState();
  recordEvent(s, { tool: 'Bash', command: 'a', success: true, durationMs: 100 });
  recordEvent(s, { tool: 'Bash', command: 'b', success: true, durationMs: 200 });
  recordEvent(s, { tool: 'Bash', command: 'c', success: true, durationMs: 300 });
  const stats = getStats(s.byTool.Bash);
  if (stats.avgMs !== 200) throw new Error(`avg wrong: ${stats.avgMs}`);
});

suite.test('getStats computes percentiles from samples', () => {
  const s = emptyState();
  for (let i = 1; i <= 10; i++) {
    recordEvent(s, { tool: 'Bash', command: `c${i}`, success: true, durationMs: i * 100 });
  }
  const stats = getStats(s.byTool.Bash);
  if (stats.p50Ms < 400 || stats.p50Ms > 600) {
    throw new Error(`p50 wrong: ${stats.p50Ms}`);
  }
  if (stats.p95Ms < 800) throw new Error(`p95 too low: ${stats.p95Ms}`);
  if (stats.p99Ms < stats.p95Ms) throw new Error('p99 < p95');
});

// === getDashboard ===
suite.test('getDashboard aggregates everything', () => {
  const s = emptyState();
  recordEvent(s, { tool: 'Bash', command: 'gh pr', success: true, durationMs: 100 });
  recordEvent(s, { tool: 'Bash', command: 'false', success: false, durationMs: 50 });
  recordEvent(s, { tool: 'Read', subject: '/x', success: true, durationMs: 10 });

  const d = getDashboard(s);
  if (d.totals.calls !== 3) throw new Error('totals wrong');
  if (d.totals.errors !== 1) throw new Error('errors wrong');
  if (!d.byTool.Bash || !d.byTool.Read) throw new Error('tools missing');
  if (!d.byCategory.github || !d.byCategory.default) throw new Error('categories missing');
});

suite.test('getDashboard on null returns empty', () => {
  const d = getDashboard(null);
  if (d.totals.calls !== 0) throw new Error('null should be empty');
});

// === Formatters ===
suite.test('formatMs handles various ranges', () => {
  if (formatMs(0) !== '0ms') throw new Error('zero wrong');
  if (formatMs(0.5) !== '0.50ms') throw new Error('sub-ms wrong');
  if (formatMs(100) !== '100ms') throw new Error('ms wrong');
  if (formatMs(1500) !== '1.5s') throw new Error('seconds wrong');
  if (formatMs(90000) !== '1.5min') throw new Error('minutes wrong');
});

suite.test('formatPercent converts rate', () => {
  if (formatPercent(0.5) !== '50.0%') throw new Error('0.5 wrong');
  if (formatPercent(0.073) !== '7.3%') throw new Error('0.073 wrong');
  if (formatPercent(0) !== '0.0%') throw new Error('0 wrong');
});

suite.test('formatDashboard produces readable text', () => {
  const s = emptyState();
  recordEvent(s, { tool: 'Bash', command: 'gh pr', success: true, durationMs: 100 });
  recordEvent(s, { tool: 'Bash', command: 'false', success: false, durationMs: 50 });
  const out = formatDashboard(s);
  if (!out.includes('Telemetry Dashboard')) throw new Error('header missing');
  if (!out.includes('Total:')) throw new Error('totals missing');
  if (!out.includes('By tool:')) throw new Error('byTool missing');
  if (!out.includes('Bash')) throw new Error('Bash missing');
  if (!out.includes('Last') && !out.includes('errors')) throw new Error('errors section missing');
});

suite.test('formatDashboard on empty state still works', () => {
  const out = formatDashboard(emptyState());
  if (!out.includes('Total: 0')) throw new Error('should show 0 totals');
});

suite.test('formatSessionSummary produces compact line', () => {
  const s = emptyState();
  recordEvent(s, { tool: 'Bash', command: 'x', success: true, durationMs: 100 });
  const line = formatSessionSummary(s);
  if (!line.includes('Telemetry:')) throw new Error('prefix missing');
  if (!line.includes('1 calls')) throw new Error('count missing');
});

suite.test('formatSessionSummary on empty returns placeholder', () => {
  const line = formatSessionSummary(emptyState());
  if (!line.includes('no data')) throw new Error('empty should say no data');
});

// === Persistence ===
suite.test('loadState returns empty when file missing', () => {
  const s = loadState('/nonexistent/file.json');
  if (s.totals.calls !== 0) throw new Error('missing file should yield empty state');
});

suite.test('saveState writes file', () => {
  const f = uniqueMetricsFile('save');
  try {
    const s = emptyState();
    recordEvent(s, { tool: 'Bash', command: 'x', success: true });
    saveState(f, s);
    if (!fs.existsSync(f)) throw new Error('file not written');
  } finally {
    if (fs.existsSync(f)) fs.unlinkSync(f);
  }
});

suite.test('saveState creates nested directories', () => {
  const nested = path.join(__dirname, `.tmpdir-${Date.now()}`, 'deep', 'metrics.json');
  try {
    saveState(nested, emptyState());
    if (!fs.existsSync(nested)) throw new Error('nested file not created');
  } finally {
    const base = path.dirname(path.dirname(nested));
    if (fs.existsSync(base)) fs.rmSync(base, { recursive: true, force: true });
  }
});

suite.test('saveState then loadState round-trip preserves counts', () => {
  const f = uniqueMetricsFile('roundtrip');
  try {
    const original = emptyState();
    recordEvent(original, { tool: 'Bash', command: 'a', success: true, durationMs: 100 });
    recordEvent(original, { tool: 'Bash', command: 'b', success: false, durationMs: 50 });
    saveState(f, original);
    const loaded = loadState(f);
    if (loaded.totals.calls !== 2) throw new Error('calls not preserved');
    if (loaded.totals.errors !== 1) throw new Error('errors not preserved');
    if (!loaded.byTool.Bash) throw new Error('byTool not preserved');
  } finally {
    if (fs.existsSync(f)) fs.unlinkSync(f);
  }
});

suite.test('loadState on malformed JSON returns empty', () => {
  const f = uniqueMetricsFile('malformed');
  try {
    fs.writeFileSync(f, 'not valid json');
    const s = loadState(f);
    if (s.totals.calls !== 0) throw new Error('malformed should yield empty');
  } finally {
    if (fs.existsSync(f)) fs.unlinkSync(f);
  }
});

suite.test('resetState removes file', () => {
  const f = uniqueMetricsFile('reset');
  try {
    saveState(f, emptyState());
    if (!resetState(f)) throw new Error('resetState should return true');
    if (fs.existsSync(f)) throw new Error('file should be gone');
  } finally {
    if (fs.existsSync(f)) fs.unlinkSync(f);
  }
});

suite.test('resetState returns false for missing file', () => {
  if (resetState('/nonexistent')) throw new Error('missing file should return false');
});

// === End-to-end ===
suite.test('end-to-end: many events produce meaningful dashboard', () => {
  const s = emptyState();
  // 10 successful github calls, fast
  for (let i = 0; i < 10; i++) {
    recordEvent(s, { tool: 'Bash', command: 'gh pr list', success: true, durationMs: 100 + i * 10 });
  }
  // 5 failed github calls
  for (let i = 0; i < 5; i++) {
    recordEvent(s, { tool: 'Bash', command: 'gh pr list', success: false, durationMs: 50, exitCode: 1 });
  }
  // 3 successful Read calls
  for (let i = 0; i < 3; i++) {
    recordEvent(s, { tool: 'Read', subject: '/x', success: true, durationMs: 5 });
  }

  const dash = getDashboard(s);
  if (dash.totals.calls !== 18) throw new Error(`expected 18 total, got ${dash.totals.calls}`);
  if (dash.totals.errors !== 5) throw new Error('errors wrong');
  if (Math.abs(dash.totals.errorRate - 5/18) > 0.001) throw new Error('errorRate wrong');

  const gh = dash.byCategory.github;
  if (gh.calls !== 15) throw new Error('github calls wrong');
  if (gh.errors !== 5) throw new Error('github errors wrong');
  if (Math.abs(gh.errorRate - 1/3) > 0.001) throw new Error(`github errorRate wrong: ${gh.errorRate}`);

  if (dash.byTool.Read.calls !== 3) throw new Error('Read calls wrong');
});

suite.summary();
