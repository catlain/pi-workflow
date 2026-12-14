/**
 * 子代理模型管理 — 命令 + 拦截器
 *
 * 模型恢复（session_start 钩子）已收敛至包根入口单点：
 * index.ts 默认导出加载时查 isSubagentModelRestored 守卫后调
 * restoreSubagentModel()（design D2 幂等等价），本文件不再注册恢复钩子。
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
	getSubagentModel,
	resolveSelectedByLabel,
	setSubagentModel,
} from "./subagent-model";

export function registerModelManagement(pi: ExtensionAPI): void {
	// /subagent-model 命令
	pi.registerCommand("subagent-model", {
		description: "设置子代理默认模型。不带参数弹出选择列表。",
		handler: async (args, ctx) => {
			const model = args.trim();

			if (model) {
				setSubagentModel(model);
				ctx.ui.notify(`子代理模型已设为: ${getSubagentModel()}`, "info");
				return;
			}

			try {
				const available = await ctx.modelRegistry.getAvailable();
				if (available.length === 0) {
					ctx.ui.notify("没有可用的模型（请先配置 API key）", "warning");
					return;
				}

				const items = available.map((m) => ({
					value: `${m.provider}/${m.id}`,
					label: m.name || m.id,
				}));

				const current = getSubagentModel();
				const currentIdx = items.findIndex((i) => i.value === current);
				const displayItems =
					currentIdx >= 0
						? [items[currentIdx], ...items.filter((_, i) => i !== currentIdx)]
						: items;

				const labels = displayItems.map((item) =>
					item.value === current
						? `● ${item.value} (${item.label})`
						: `  ${item.value} (${item.label})`,
				);

				const choice = await ctx.ui.select(
					`选择子代理模型（当前: ${current}）`,
					labels,
				);

				if (choice !== undefined) {
					// 索引精确回查（labels 与 displayItems 同序）。
					// 前缀子串陷阱：选 glm-5.3-flash 时 includes("glm-5.3") 恒真且字母序靠前，
					// find 子串匹配永远先命中短 ID（fix-subagent-model-select-persist D1）。
					const selected = resolveSelectedByLabel(labels, displayItems, choice);
					if (selected) {
						setSubagentModel(selected.value);
						ctx.ui.notify(`子代理模型已设为: ${getSubagentModel()}`, "info");
					} else {
						// 回查失败可见：防御分支不静默（与被修复 bug 的“选了没反应”症状同源，harden-subagent-model-observability D3）
						ctx.ui.notify("模型选择回查失败，设置未变更", "warning");
					}
				}
			} catch (e) {
				// 命令链异常（registry 故障/选择处理等）不静默伪装成成功查询（harden-subagent-model-observability 审计补修，smell 发现2）
				console.error("[subagent-model] 命令处理异常:", e);
				ctx.ui.notify(
					`获取模型列表/处理选择失败，当前子代理模型: ${getSubagentModel()}`,
					"warning",
				);
			}
		},
	});

	// tool_call 拦截器：注入默认模型
	pi.on("tool_call", (event, _ctx) => {
		if (event.toolName === "subagent") {
			const input = event.input as Record<string, unknown>;
			if (!input.model || input.model === "") {
				input.model = getSubagentModel();
			}
		}
	});
}
