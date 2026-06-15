---
name: telemetry-pattern
description: PostToolUse + SessionStart hooks that maintain live aggregate metrics (call counts, error rates, latency p50/p95/p99) by tool and category, with a CLI dashboard. Use when you need to know "how is the agent doing right now" — error rate creeping up, which tool is slowest, which category degrading.
---

# Telemetry Pattern

PostToolUse hook records each tool event (tool, category, success,
durationMs) into a small aggregate state file. SessionStart hook prints a
one-line summary so the agent starts each session with context. CLI gives
the full dashboard.

## When to use

- Error rate creeping up across the session → p95 latency tells you where
- `github` category degrading → rate limit or auth drift
- Which tool is slowest? `--summary` shows it

## Installation

```json
{
  "hooks": {
    "SessionStart": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "node ~/.claude/skills/telemetry-pattern/hooks/telemetry-hook.js"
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
            "command": "node ~/.claude/skills/telemetry-pattern/hooks/telemetry-hook.js"
          }
        ]
      }
    ]
  }
}
```

Required files at install location:

```
~/.claude/skills/telemetry-pattern/SKILL.md
~/.claude/skills/telemetry-pattern/hooks/telemetry-hook.js
~/.claude/skills/telemetry-pattern/lib/telemetry.js
```

## CLI

```bash
node hooks/telemetry-hook.js --show      # live one-line summary
node hooks/telemetry-hook.js --summary   # full dashboard
node hooks/telemetry-hook.js --reset     # zero counters
```

See `README.md` for the metric schema, percentile calculation, and state file format.
