// tests/integration.test.js — Telemetry Pattern integration tests

'use strict';

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const HOOK_PATH = path.join(__dirname, '..', 'hooks', 'telemetry-hook.js');
const LIB_PATH = path.join(__dirname, '..', 'lib', 'telemetry.js');

function createTestSuite() {
  let passed = 0;
  let failed = 0;
  const tempFiles = [];

  return {
    tempFiles,
    addTempFile(p) { tempFiles.push(p); },
    test(description, fn) {
      return Promise.resolve().then(() => fn()).then(() => {
        console.log(`  PASS: ${description}`);
        passed++;
      }).catch((err) => {
        console.log(`  FAIL: ${description}`);
        console.log(`    ${err.message}`);
        failed++;
      });
    },
    async summary() {
      for (const f of tempFiles) {
        try { fs.unlinkSync(f); } catch {}
      }
      console.log(`\nResults: ${passed} passed, ${failed} failed, ${passed + failed} total`);
      process.exit(failed > 0 ? 1 : 0);
    }
  };
}

function runHook(input, env = {}) {
  return new Promise((resolve, reject) => {
    const proc = spawn('node', [HOOK_PATH], {
      env: { ...process.env, ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    proc.stdout.on('data', (c) => { stdout += c; });
    proc.stderr.on('data', (c) => { stderr += c; });
    proc.on('close', (code) => resolve({ code, stdout, stderr }));
    proc.on('error', reject);
    proc.stdin.write(typeof input === 'string' ? input : JSON.stringify(input));
    proc.stdin.end();
  });
}

function runCli(args, env = {}) {
  return new Promise((resolve, reject) => {
    const proc = spawn('node', [HOOK_PATH, ...args], {
      env: { ...process.env, ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    proc.stdout.on('data', (c) => { stdout += c; });
    proc.stderr.on('data', (c) => { stderr += c; });
    proc.on('close', (code) => resolve({ code, stdout, stderr }));
    proc.on('error', reject);
    proc.stdin.end();
  });
}

function uniqueMetrics(label) {
  return path.join(__dirname, `.temp-int-${label}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.json`);
}

const suite = createTestSuite();

(async () => {
  // === PostToolUse recording ===
  await suite.test('PostToolUse Bash increments telemetry', async () => {
    const f = uniqueMetrics('bash-record');
    suite.addTempFile(f);
    const result = await runHook({
      hook_event_name: 'PostToolUse',
      tool_name: 'Bash',
      tool_input: { command: 'gh pr list' },
      tool_response: { exitCode: 0 },
    }, { TELEMETRY_FILE: f });

    if (result.code !== 0) throw new Error(`expected 0, got ${result.code}: ${result.stderr}`);
    const state = JSON.parse(fs.readFileSync(f, 'utf8'));
    if (state.totals.calls !== 1) throw new Error('call not recorded');
    if (!state.byTool.Bash || state.byTool.Bash.calls !== 1) throw new Error('Bash bucket missing');
    if (!state.byCategory.github) throw new Error('github bucket missing');
  });

  await suite.test('PostToolUse failed Bash records error', async () => {
    const f = uniqueMetrics('bash-fail');
    suite.addTempFile(f);
    await runHook({
      hook_event_name: 'PostToolUse',
      tool_name: 'Bash',
      tool_input: { command: 'false' },
      tool_response: { exitCode: 1 },
    }, { TELEMETRY_FILE: f });

    const state = JSON.parse(fs.readFileSync(f, 'utf8'));
    if (state.totals.errors !== 1) throw new Error('error not recorded');
    if (state.recentErrors.length !== 1) throw new Error('recentErrors empty');
  });

  await suite.test('PostToolUse Read tracks read category', async () => {
    const f = uniqueMetrics('read');
    suite.addTempFile(f);
    await runHook({
      hook_event_name: 'PostToolUse',
      tool_name: 'Read',
      tool_input: { file_path: '/tmp/x' },
    }, { TELEMETRY_FILE: f });

    const state = JSON.parse(fs.readFileSync(f, 'utf8'));
    if (!state.byTool.Read) throw new Error('Read bucket missing');
    if (!state.byCategory.read) throw new Error('read category missing');
  });

  await suite.test('PostToolUse accumulates across calls', async () => {
    const f = uniqueMetrics('accumulate');
    suite.addTempFile(f);
    for (let i = 0; i < 5; i++) {
      await runHook({
        hook_event_name: 'PostToolUse',
        tool_name: 'Bash',
        tool_input: { command: `echo ${i}` },
        tool_response: { exitCode: 0 },
      }, { TELEMETRY_FILE: f });
    }
    const state = JSON.parse(fs.readFileSync(f, 'utf8'));
    if (state.totals.calls !== 5) throw new Error(`expected 5 calls, got ${state.totals.calls}`);
  });

  await suite.test('TELEMETRY_ENABLED=0 disables hook', async () => {
    const f = uniqueMetrics('disabled');
    suite.addTempFile(f);
    const result = await runHook({
      hook_event_name: 'PostToolUse',
      tool_name: 'Bash',
      tool_input: { command: 'echo hi' },
    }, { TELEMETRY_FILE: f, TELEMETRY_ENABLED: '0' });

    if (result.code !== 0) throw new Error(`expected 0, got ${result.code}`);
    if (fs.existsSync(f)) throw new Error('file should not be created when disabled');
  });

  await suite.test('empty stdin exits 0', async () => {
    const result = await runHook('');
    if (result.code !== 0) throw new Error(`expected 0, got ${result.code}`);
  });

  await suite.test('malformed JSON exits 0', async () => {
    const result = await runHook('garbage');
    if (result.code !== 0) throw new Error(`expected 0, got ${result.code}`);
  });

  await suite.test('hook without tool_name exits 0 silently', async () => {
    const f = uniqueMetrics('notool');
    suite.addTempFile(f);
    const result = await runHook({ hook_event_name: 'PostToolUse' }, { TELEMETRY_FILE: f });
    if (result.code !== 0) throw new Error(`expected 0, got ${result.code}`);
    if (fs.existsSync(f)) throw new Error('file should not be created');
  });

  // === SessionStart ===
  await suite.test('SessionStart prints summary when state exists', async () => {
    const f = uniqueMetrics('session');
    suite.addTempFile(f);
    const { saveState, emptyState, recordEvent } = require(LIB_PATH);
    const s = emptyState();
    recordEvent(s, { tool: 'Bash', command: 'echo hi', success: true, durationMs: 100 });
    saveState(f, s);

    const result = await runHook({
      hook_event_name: 'SessionStart',
    }, { TELEMETRY_FILE: f });

    if (result.code !== 0) throw new Error(`expected 0, got ${result.code}`);
    if (!result.stdout.includes('Telemetry:')) throw new Error('summary missing');
    if (!result.stdout.includes('1 calls')) throw new Error('count missing');
  });

  await suite.test('SessionStart silent when state empty', async () => {
    const f = uniqueMetrics('session-empty');
    suite.addTempFile(f);
    const result = await runHook({
      hook_event_name: 'SessionStart',
    }, { TELEMETRY_FILE: f });

    if (result.code !== 0) throw new Error(`expected 0, got ${result.code}`);
    if (result.stdout.includes('Telemetry:')) throw new Error('should be silent when empty');
  });

  // === CLI ===
  await suite.test('CLI --show prints dashboard', async () => {
    const f = uniqueMetrics('cli-show');
    suite.addTempFile(f);
    const { saveState, emptyState, recordEvent } = require(LIB_PATH);
    const s = emptyState();
    recordEvent(s, { tool: 'Bash', command: 'gh pr list', success: true, durationMs: 100 });
    recordEvent(s, { tool: 'Bash', command: 'false', success: false, durationMs: 50 });
    saveState(f, s);

    const result = await runCli(['--show'], { TELEMETRY_FILE: f });
    if (result.code !== 0) throw new Error(`exit ${result.code}`);
    if (!result.stdout.includes('Telemetry Dashboard')) throw new Error('header missing');
    if (!result.stdout.includes('Total:')) throw new Error('totals missing');
    if (!result.stdout.includes('Bash')) throw new Error('Bash missing');
  });

  await suite.test('CLI --show on empty state prints placeholder', async () => {
    const f = uniqueMetrics('cli-show-empty');
    suite.addTempFile(f);
    const result = await runCli(['--show'], { TELEMETRY_FILE: f });
    if (result.code !== 0) throw new Error(`exit ${result.code}`);
    if (!result.stdout.includes('no data')) throw new Error('placeholder missing');
  });

  await suite.test('CLI --verbose shows full error list', async () => {
    const f = uniqueMetrics('cli-verbose');
    suite.addTempFile(f);
    const { saveState, emptyState, recordEvent, MAX_RECENT_ERRORS } = require(LIB_PATH);
    const s = emptyState();
    for (let i = 0; i < 10; i++) {
      recordEvent(s, { tool: 'Bash', command: `false${i}`, success: false, durationMs: 50 });
    }
    saveState(f, s);

    const result = await runCli(['--verbose'], { TELEMETRY_FILE: f });
    if (result.code !== 0) throw new Error(`exit ${result.code}`);
    // All 10 errors should be listed
    const matches = result.stdout.match(/✗/g) || [];
    if (matches.length < 10) throw new Error(`expected >=10 error markers, got ${matches.length}`);
  });

  await suite.test('CLI --summary prints one-line summary', async () => {
    const f = uniqueMetrics('cli-summary');
    suite.addTempFile(f);
    const { saveState, emptyState, recordEvent } = require(LIB_PATH);
    const s = emptyState();
    recordEvent(s, { tool: 'Bash', command: 'x', success: true, durationMs: 100 });
    saveState(f, s);

    const result = await runCli(['--summary'], { TELEMETRY_FILE: f });
    if (result.code !== 0) throw new Error(`exit ${result.code}`);
    if (!result.stdout.includes('Telemetry:')) throw new Error('prefix missing');
  });

  await suite.test('CLI --reset clears state', async () => {
    const f = uniqueMetrics('cli-reset');
    suite.addTempFile(f);
    const { saveState, emptyState } = require(LIB_PATH);
    saveState(f, emptyState());

    const result = await runCli(['--reset'], { TELEMETRY_FILE: f });
    if (result.code !== 0) throw new Error(`exit ${result.code}`);
    if (fs.existsSync(f)) throw new Error('file should be gone');
  });

  await suite.test('CLI --help shows usage', async () => {
    const result = await runCli(['--help']);
    if (result.code !== 0) throw new Error(`exit ${result.code}`);
    if (!result.stdout.includes('TELEMETRY_FILE')) throw new Error('env docs missing');
    if (!result.stdout.includes('--show')) throw new Error('--show missing');
  });

  await suite.test('CLI unknown arg exits 1', async () => {
    const result = await runCli(['--nonsense']);
    if (result.code === 0) throw new Error('unknown arg should fail');
  });

  // === End-to-end: hook + CLI ===
  await suite.test('e2e: hook writes, CLI reads same data', async () => {
    const f = uniqueMetrics('e2e');
    suite.addTempFile(f);

    await runHook({
      hook_event_name: 'PostToolUse',
      tool_name: 'Bash',
      tool_input: { command: 'gh pr list' },
      tool_response: { exitCode: 0 },
    }, { TELEMETRY_FILE: f });

    await runHook({
      hook_event_name: 'PostToolUse',
      tool_name: 'Bash',
      tool_input: { command: 'false' },
      tool_response: { exitCode: 1 },
    }, { TELEMETRY_FILE: f });

    const result = await runCli(['--summary'], { TELEMETRY_FILE: f });
    if (!result.stdout.includes('2 calls')) throw new Error(`expected 2 calls, got: ${result.stdout}`);
    if (!result.stdout.includes('50.0%')) throw new Error(`expected 50% err rate, got: ${result.stdout}`);
  });

  await suite.test('e2e: dashboard shows top category with high error rate', async () => {
    const f = uniqueMetrics('e2e-worry');
    suite.addTempFile(f);
    const { saveState, emptyState, recordEvent } = require(LIB_PATH);
    const s = emptyState();
    for (let i = 0; i < 5; i++) {
      recordEvent(s, { tool: 'Bash', command: 'gh pr list', success: false, durationMs: 100, exitCode: 1 });
    }
    saveState(f, s);

    const result = await runCli(['--show'], { TELEMETRY_FILE: f });
    if (!result.stdout.includes('github')) throw new Error('github should be in dashboard');
    // 100% error rate
    if (!result.stdout.includes('100.0%')) throw new Error('100% error rate missing');
  });

  await suite.summary();
})();
