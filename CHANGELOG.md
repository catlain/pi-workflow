# Changelog

## Unreleased

- README.en.md 补充「从内联 subagent 扩展迁移」警告节，与中文版对齐

## 0.5.0 - 2026-12-14

- 新增 `subagent` 工具与 `/subagent-model` 命令：subagent 启动器（工具 / 命令 / tool_call 拦截器 / Widget / 模型恢复）随包分发，安装并启用本包即拥有完整子代理工具面（manifest 双入口：`.` + `./subagent-launcher.ts`，可在 settings 中单独排除启动器而保留 workflow 工具）。
- 携带 0.4.0 之后唯一未发版提交：可见分屏锚点修复（`350998b`：锚点改进程内状态 + 同 window/tab 校验）。
- **⚠ 升级顺序（同名工具硬冲突）**：本机若仍有内联扩展 `~/.pi/agent/extensions/subagent/`（含 settings `extensions` 数组的 `+extensions/subagent/index.ts` 条目），必须**先退役内联再升级到 0.5.0**——两者并存时 pi 报 `Tool "subagent" conflicts with …`，所有新启动的 pi 进程失败。步骤见 README「从内联 subagent 扩展迁移」。

## 0.4.0 - 2026-12-14

- 依赖声明对齐：pi 宿主包收敛为 `peerDependencies`（范围 `"*"`），移除 optionalDependencies；包根 `.npmrc` 含 `legacy-peer-deps=true`（`97e4f2e`）。
