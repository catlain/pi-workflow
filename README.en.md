[中文文档](README.md) | English

# pi-workflow

[Source Code](https://github.com/catlain/pi-workflow) | [npm](https://www.npmjs.com/package/pi-ate-workflow)

Workflow orchestration extension for [pi](https://github.com/earendil-works/pi-coding-agent) — subagent spawning, research workflow, and output capture.

## Why You Need It

Complex AI tasks often need structured multi-step workflows — search → evaluate → synthesize → conclude. A single agent context can't handle this well: it loses track, mixes concerns, or runs out of tokens.

pi-workflow solves this by providing **subagent spawning** and **structured research pipelines** where each step runs in a focused, isolated context.

**Use it when**: Your task is too complex for a single agent pass — research, multi-perspective analysis, or parallel investigation.

- **Subagent spawning** — Launch child pi processes with isolated context for independent tasks
- **Research pipeline** — Structured multi-round research with search, evaluation, synthesis, and conclusion phases
- **Output capture** — Save and retrieve subagent outputs for downstream processing
- **State management** — Track workflow state across steps with automatic persistence

## Installation

```bash
pi install git:github.com/catlain/pi-workflow
```

## Tool: `workflow`

The extension registers a `workflow` tool with multiple actions for the research pipeline:

| Action | Description |
|--------|-------------|
| `start` | Start a new research workflow with a topic |
| `search` | Execute a search round |
| `evaluate` | Evaluate search results for relevance |
| `synthesize` | Synthesize findings from multiple rounds |
| `conclude` | Generate final conclusions |

## How Subagents Work

```
Main Agent
  └── workflow tool → runSubagent()
        └── Child pi process (isolated context)
              ├── Own tools and system prompt
              ├── Own context window
              └── Result → saved to file
```

Key features:
- **Isolation** — Each subagent runs in its own context window, doesn't pollute the main conversation
- **Model selection** — Subagents can use different (cheaper) models
- **Output persistence** — Results saved to disk for later retrieval
- **Status tracking** — Main agent can check subagent success/failure

## Use Cases

| Scenario | How It Works |
|----------|-------------|
| **Literature research** | Search → Evaluate → Synthesize → Conclude pipeline |
| **Multi-perspective analysis** | Spawn subagents with different viewpoints |
| **Parallel investigation** | Run independent research threads simultaneously |
| **Factor research** | Search indicators → Evaluate quality → Combine signals |

## Best Practices

### ✅ Recommended
- Use subagents for tasks > 30 minutes — they keep context fresh
- Choose cheaper models for subagents when possible (e.g., Haiku for search rounds)
- Always check subagent output before synthesizing — catch failures early
- Save workflow state between steps for resumability

### ❌ Not Recommended
- Don't use subagents for simple tasks (< 5 minutes) — overhead isn't worth it
- Don't spawn too many subagents simultaneously — resource contention
- Don't pass huge contexts to subagents — that defeats the isolation purpose

## Example Agent

The package ships a sample agent at `examples/agents/example-researcher.md` (read-only researcher with a read/grep/find/ls whitelist), which doubles as a format reference for `.md` agent definitions.

`discoverAgents` only scans `agents/` directories (global `~/.pi/agent/agents/` + project `<project>/.pi/agents/`); the package's `examples/` directory is **not scanned** — the example never activates automatically. Copy it manually to enable:

```bash
cp node_modules/pi-ate-workflow/examples/agents/example-researcher.md ~/.pi/agent/agents/
```

Restart pi to take effect; delete the file to disable.

## ⚠ Migrating from the inline subagent extension (read before upgrading to 0.5.0)

Starting with 0.5.0 the `subagent` tool ships with this package. If your machine still has the inline extension `~/.pi/agent/extensions/subagent/` (and the `+extensions/subagent/index.ts` entry in the `extensions` array of settings.json), **you must retire the inline extension before upgrading this package**: when both coexist, pi reports a hard conflict on the duplicate `subagent` tool (`Tool "subagent" conflicts with …`) and **every newly started pi process fails**.

Order:

1. Remove `+extensions/subagent/index.ts` from the `extensions` array in `~/.pi/agent/settings.json` (pi auto-discovers `~/.pi/agent/extensions/*/index.ts`, so removing the entry alone does not retire it — delete the files right after)
2. Delete the directory `~/.pi/agent/extensions/subagent/`
3. Upgrade this package (git source or npm) and confirm pi still starts with `pi -p 'reply with only ok'`

Tool parameters, commands, and the persistence path are unchanged between the inline version and the new launcher — no agent definitions or workflows need editing. Want to keep the inline version for now? Exclude this package's launcher entry in settings instead (see the next section); never enable both at once.

## Excluding the Launcher

Installing this package gives you both the `workflow` tool and the `subagent` tool / `/subagent-model` command (the launcher). To keep only the workflow tool, exclude the launcher via an object-form packages entry in settings:

```json
{
  "packages": [
    {
      "source": "npm:pi-ate-workflow",
      "extensions": ["+", "-./subagent-launcher.ts"]
    }
  ]
}
```

For git-source consumers, set `source` to `"git:github.com/catlain/pi-workflow"` instead. Filters narrow resources declared in the package manifest: `-./subagent-launcher.ts` excludes the launcher entry (equivalent glob form: `!./subagent-launcher.ts`) while `.` (the package root entry, containing the workflow tool) stays enabled.

## Limitations

| Limitation | Detail |
|------------|--------|
| Subagent overhead | Each spawn takes time to initialize |
| No streaming | Subagent output is available only after completion |
| File-based output | Results are saved to disk, not streamed back |
| Sequential pipeline | Research pipeline steps run one at a time |

## Architecture

```
pi-workflow/
├── index.ts         # Entry: register workflow tool
├── subagent.ts      # Subagent spawning + output capture
├── pipeline.ts      # Research pipeline (search → evaluate → synthesize → conclude)
├── state.ts         # Workflow state management + persistence
└── package.json
```

**Dependencies**:
- `@earendil-works/pi-coding-agent` — ExtensionAPI (peer)

## License

MIT
