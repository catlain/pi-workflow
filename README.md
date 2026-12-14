> 📖 **[pi-atelier 实战指南](https://catlain.github.io/pi-atelier/)** — 从零教会你使用 pi-atelier 扩展生态，包含完整示例和最佳实践。

[English](README.en.md) | 程序中文文档

# pi-workflow

[源码仓库](https://github.com/catlain/pi-workflow) | [npm](https://www.npmjs.com/package/pi-ate-workflow)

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

包内附带示例 agent `examples/agents/example-researcher.md`（只读研究员：read/grep/find/ls 四件白名单），兼作 agent 定义 `.md` 格式范例。

`discoverAgents` 只扫描 `agents/` 目录（全局 `~/.pi/agent/agents/` + 项目 `<project>/.pi/agents/`），包内 `examples/` **不在扫描面**——示例不会自动生效，需手动复制：

```bash
cp node_modules/pi-ate-workflow/examples/agents/example-researcher.md ~/.pi/agent/agents/
```

复制后重启 pi 即生效；不需要时删除该文件即可。

## ⚠ 从内联 subagent 扩展迁移（升级到 0.5.0 前必读）

0.5.0 起 `subagent` 工具随本包分发。若本机仍有内联扩展 `~/.pi/agent/extensions/subagent/`（以及 settings.json `extensions` 数组中的 `+extensions/subagent/index.ts` 条目），**必须先退役内联，再升级本包**：两者并存时 pi 对同名 `subagent` 工具报硬冲突（`Tool "subagent" conflicts with …`），**所有新启动的 pi 进程都会失败**。

顺序：

1. 从 `~/.pi/agent/settings.json` 的 `extensions` 数组移除 `+extensions/subagent/index.ts`（pi 会自动发现 `~/.pi/agent/extensions/*/index.ts`，只摘条目并不退役，必须紧接着删文件）
2. 删除目录 `~/.pi/agent/extensions/subagent/`
3. 升级本包（git 源或 npm），用 `pi -p '只回复 ok'` 确认能启动

内联版与新启动器的工具参数、命令、持久化路径不变，无需改 agent 定义或工作流。只想暂时保留内联版？那就在 settings 里对本包排除启动器入口（见下节），不要两者同时启用。

## 排除启动器

安装本包会同时获得 `workflow` 工具与 `subagent` 工具 / `/subagent-model` 命令（启动器）。若只要 workflow 工具、不要启动器，可在 settings 的 packages 条目用对象形式排除：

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

git source 消费方把 `source` 写为 `"git:github.com/catlain/pi-workflow"` 即可。过滤只收窄包 manifest 已声明的资源：`-./subagent-launcher.ts` 排除启动器入口（等价 glob 写法 `!./subagent-launcher.ts`），`.`（包根入口，含 workflow 工具）保留。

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
