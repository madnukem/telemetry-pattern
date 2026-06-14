# Telemetry Pattern for Claude Code

> PostToolUse hook that aggregates live metrics (call counts, error rates, latency p50/p95/p99) by tool and category, with a CLI dashboard.

By Vassa

## The Problem

Audit logs tell you **what happened**, but not **how the system is doing right now**:

- Is the agent's error rate creeping up?
- Which tool is slowest?
- Is the `github` category degrading (rate limits, auth drift)?
- What's the p95 latency on Bash calls this session?

Without aggregate metrics, you can only answer these by reading the audit log line-by-line.

## Solution

Telemetry hook maintains a small aggregate state (one JSON file) that is updated on every tool execution:

1. **PostToolUse hook** — records each tool event (tool, category, success, durationMs) into aggregate counters
2. **SessionStart hook** — prints a one-line summary so the agent starts each session with context
3. **CLI** — `--show` / `--summary` / `--verbose` to inspect current state

Distinct from **audit-pattern** which keeps a full JSONL history. Telemetry trades detail for compactness: ~1 KB state vs. multi-MB logs, sub-millisecond updates.

### What's Tracked

Per **tool** and per **category**:
- Call count
- Error count and rate
- Total / average duration
- p50, p95, p99 latency (from rolling sample buffer, max 1000 entries)
- Last 20 errors (timestamp, tool, command, exit code)

## Architecture

```
┌──────────────────────────┐
│   Claude Code             │
│   finished running a tool │
└────────────┬─────────────┘
             │
   ┌─────────▼──────────────┐
   │  PostToolUse hook       │
   │  telemetry-hook.js      │
   └─────────┬──────────────┘
             │
   ┌─────────▼──────────────┐
   │  buildEvent(data)       │
   │  - tool, command/subject│
   │  - category             │
   │  - success, durationMs  │
   └─────────┬──────────────┘
             │
   ┌─────────▼──────────────┐
   │  loadState()            │
   │  recordEvent(state, e)  │
   │  saveState()            │
   └─────────┬──────────────┘
             │
   ┌─────────▼──────────────┐
   │  ~/.claude/             │
   │  telemetry-state.json   │
   └─────────────────────────┘
```

### Categories

| Category | When |
|----------|------|
| `github` | `gh <cmd>`, `git push/pull/fetch/clone`, `git api` |
| `llm` | `anthropic`, `openai`, `ANTHROPIC_API`, `curl api.openai/anthropic` |
| `mcp` | `mcp <cmd>`, `mcp-server` |
| `default` | Other Bash commands |
| `read` / `write` / `edit` / `glob` / `grep` | Non-Bash tools |

## Installation

Add to `~/.claude/settings.json`:

```json
{
  "hooks": {
    "SessionStart": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "node <path-to>/telemetry-pattern/hooks/telemetry-hook.js"
          }
        ]
      }
    ],
    "PostToolUse": [
      {
        "matcher": "Bash|Read|Write|Edit|Glob|Grep",
        "hooks": [
          {
            "type": "command",
            "command": "node <path-to>/telemetry-pattern/hooks/telemetry-hook.js"
          }
        ]
      }
    ]
  }
}
```

Use absolute paths. The same script handles both `SessionStart` (prints summary) and `PostToolUse` (records event).

## Configuration

| Env Var | Default | Description |
|---------|---------|-------------|
| `TELEMETRY_FILE` | `~/.claude/telemetry-state.json` | Path to state file |
| `TELEMETRY_ENABLED` | 1 | Set to `0` to disable |

Constants in `lib/telemetry.js`:
- `MAX_LATENCY_SAMPLES` = 1000 (per bucket)
- `MAX_RECENT_ERRORS` = 20

## CLI Usage

```bash
# Full dashboard
node hooks/telemetry-hook.js --show

# Dashboard + full error list
node hooks/telemetry-hook.js --verbose

# Compact one-liner (SessionStart format)
node hooks/telemetry-hook.js --summary

# Reset all telemetry
node hooks/telemetry-hook.js --reset
```

### Sample `--show` output

```
Telemetry Dashboard
═══════════════════════════════════════════════════════════════════════════
Total: 247 calls | Errors: 18 (7.3%) | Avg: 1.2s
Window: 2026-06-14T08:12:33.002Z → 2026-06-15T14:42:09.118Z

By tool:
  Bash    198  18 err (9.1%)   avg 1.5s  p95 6.2s
  Read     34   0 err (0.0%)   avg 0.1s  p95 0.3s
  Edit     12   0 err (0.0%)   avg 0.2s  p95 0.5s

By category:
  github    38   5 err (13.2%)  avg 2.1s  p95 8.4s  ⚠
  default  143   8 err (5.6%)   avg 1.1s  p95 5.0s
  llm       12   0 err (0.0%)   avg 0.8s  p95 1.5s
  read      34   0 err (0.0%)   avg 0.1s  p95 0.3s

Last 5 errors:
  ✗ 2026-06-15 14:42:09Z  Bash  gh pr list
  ✗ 2026-06-15 14:38:17Z  Bash  docker build .
  ✗ 2026-06-15 14:31:02Z  Bash  npm install
  ✗ 2026-06-15 14:22:55Z  Bash  git push origin main
  ✗ 2026-06-15 14:18:42Z  Bash  pytest tests/
═══════════════════════════════════════════════════════════════════════════
```

Categories with error rate > 10% get a ⚠ flag.

### Sample SessionStart summary

```
Telemetry: 247 calls | 7.3% err | avg 1.2s | top: Bash (198)
```

## State File

`~/.claude/telemetry-state.json`:

```json
{
  "totals": { "calls": 247, "errors": 18, "totalDurationMs": 296400 },
  "byTool": {
    "Bash": {
      "calls": 198,
      "errors": 18,
      "totalDurationMs": 297000,
      "durations": [120, 450, 1500, 6200, ...]
    }
  },
  "byCategory": { ... },
  "recentErrors": [
    {
      "timestamp": "2026-06-15T14:42:09Z",
      "tool": "Bash",
      "category": "github",
      "command": "gh pr list",
      "exitCode": 1
    }
  ],
  "firstUpdated": "2026-06-14T08:12:33Z",
  "lastUpdated": "2026-06-15T14:42:09Z"
}
```

`durations` is a capped rolling buffer (max 1000) per bucket — used for percentile computation. Older durations drop off as new ones arrive.

## Tests

```bash
npm test                      # all 65 tests
npm run test:unit             # 46 unit tests
npm run test:integration      # 19 integration tests
```

**Unit tests (46):**
- Constants
- `emptyState` structure
- `categorize` (github/llm/mcp/default + edge cases)
- `percentile` (empty, single, median, interpolation, p=0/p=100)
- `recordEvent` basics (calls, errors, byTool, byCategory)
- `recordEvent` latency storage and cap enforcement
- `recordEvent` recentErrors (cap, ordering)
- `recordEvent` first/lastUpdated lifecycle
- `recordEvent` null/undefined handling
- `getStats` (errorRate, avg, percentiles)
- `getDashboard` aggregation
- Formatters (`formatMs`, `formatPercent`, `formatDashboard`, `formatSessionSummary`)
- Persistence (`loadState`, `saveState`, `resetState`, malformed JSON)
- End-to-end many events

**Integration tests (19):**
- PostToolUse Bash records state
- Failed Bash increments errors
- Read/Edit tracked as their own categories
- Multiple calls accumulate
- `TELEMETRY_ENABLED=0` disables hook
- Empty/malformed input handled
- Missing `tool_name` handled
- SessionStart prints summary when state exists
- SessionStart silent when empty
- CLI `--show`, `--show` on empty, `--verbose`, `--summary`, `--reset`, `--help`
- CLI unknown arg exits 1
- End-to-end: hook writes, CLI reads same data
- Dashboard reflects high error rate with proper formatting

## Limitations

1. **Aggregated only** — no per-event detail (use `audit-pattern` for that)
2. **Last 1000 latency samples per bucket** — fine for steady-state; long-tail analysis needs the audit log
3. **No retention policy** — state grows only as new tools/categories appear, but `recentErrors` and `durations` are capped
4. **No time-window scoping** — totals are all-time; "last hour" view is a roadmap item

## Roadmap

- [ ] Time-windowed views (last hour / last day / last week)
- [ ] Trend detection (error rate increasing/decreasing)
- [ ] Export to Prometheus / OpenTelemetry
- [ ] Configurable alerting thresholds via env
- [ ] Cross-session aggregation key (per project)

## Complementary Patterns

- **audit-pattern** — full JSONL history. Telemetry summarizes; audit records.
- **circuit-breaker** — uses failure patterns telemetry surfaces
- **rate-limiting-pattern** — prevents the spikes telemetry would otherwise show
- **health-check** — SessionStart system health (auth, disk, docker); telemetry is agent-behavior health

## License

MIT
