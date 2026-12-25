---
name: usage-status
description: >-
  Inspect current Antigravity account quota (5h and weekly limits, reset
  countdowns) and the current conversation's exact token usage and estimated
  context breakdown (Claude Code /context & Codex /status style). Use for
  /usage-status, 查看额度, 剩余额度, 上下文占用, token统计, quota, or context usage.
---

# Usage & Context Status

Run the bundled zero-dependency snapshot script to read live account quota (from the local Antigravity Language Server `RetrieveUserQuotaSummary` RPC) and the current conversation's exact token telemetry (from `transcript.jsonl`):

```powershell
node "$env:USERPROFILE\.gemini\config\plugins\usage-monitor\skills\usage-status\scripts\snapshot.mjs" --lang zh
```

Flags:
- `--lang zh|en` — Output language (`zh` default; match the user's language).
- `--json` — Emit structured JSON (for deeper analysis of top tool outputs, per-turn cache drops, or compaction history).
- `--conv <id>` — Inspect a specific conversation ID instead of `$ANTIGRAVITY_CONVERSATION_ID`.
- `--limit <tokens>` — Override the assumed context window limit (e.g. `200000`, `500000`, `1000000`).
- `--no-quota` — Skip the quota RPC and inspect context only.

## Presenting the Result

1. Run the command above and present the rendered Claude Code / Codex style ASCII box inside a fenced code block (keep the real numbers unmodified).
2. If the user asked *why* context grew or what bloated it, run with `--json` and summarize `context.topContributors`, `context.compactions`, and `context.turns` with the largest positive `delta`.
3. Keep exact vs. estimated clearly distinguished:
   - **Exact**: quota fractions, reset times, `input_tokens`, `cache_read_tokens`, `output_tokens`, `contextUsed`, and compaction events (`CHECKPOINT`).
   - **~Est.**: category split (`System & tools`, `User`, `Assistant & think`, `Tool results`) and default context window limit when not overridden.
4. If the `usage-monitor` plugin is enabled and running, optionally include a one-click pill to open the live side pane: `[Usage & Context](sidecar://usage-monitor/usage_monitor/)`.
