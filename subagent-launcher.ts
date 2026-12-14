/**
 * Subagent launcher — 独立子代理工具（应用壳，随包分发入口）
 *
 * 让 AI 可以直接启动任意已注册的子代理（agents/*.md）执行任务。
 * spawn 核心能力（进程启动/输出收集/退出控制/桥接注入/超时读取/模型持久化）
 * 全部由包内库模块提供，本文件仅负责工具注册与结果呈现。
 *
 * 超时：不传字面量，由 pi-workflow 配置链解析
 * （subagent.agentTimeouts > subagent.timeoutMs > 30min fallback）。
 * 桥接：runSubagent 默认注入 PI_SUBAGENT_* 变量（pi-workflow 扩展入口注册 resolver）。
 *
 * 加载：package.json pi.extensions 独立入口（双入口设计 D1——
 * 与包根入口并存，消费方可单独排除本文件而保留 workflow 工具）。
 */

import type {
	ExtensionAPI,
	ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import {
	discoverAgents,
	formatAgentsList,
	getAgentDescription,
	loadAgentDef,
} from "@pi-atelier/shared-utils";
import { createSubagentWidget } from "./widget";
import { saveSubagentOutput } from "./output";
import { runSubagent, setSessionFileResolver } from "./subagent";
import { isSubagentSuccess } from "./utils";
import { registerModelManagement } from "./subagent-model-command";
import { Type } from "typebox";

export default function subagentLauncher(pi: ExtensionAPI) {
	const agents = discoverAgents();

	// /subagent-model 命令 + tool_call 拦截器 + 模型恢复（在本入口模块图内，
	// 不依赖包根入口——pi 每个扩展入口各一张模块图，见 subagent-model-command.ts 头注）
	registerModelManagement(pi);

	// subagent 工具注册
	pi.registerTool({
		name: "subagent",
		label: "Subagent",
		description:
			"启动子代理执行独立任务。子代理在独立上下文窗口中运行，有自己的工具集和 system prompt。" +
			"每次调用只执行一个任务，不会触发完整工作流。" +
			"适合单次的深度代码分析、代码审查、重复检测、方案审查、代码简化、信息搜索等需要独立视角的任务。" +
			"\n\n可用子代理（从 ~/.pi/agent/agents/ 和项目级 .pi/agents/ 发现，项目级优先；列表仅列全局，项目级按名调用即可）:\n" +
			agents.map((a) => `- **${a}**: ${getAgentDescription(a)}`).join("\n"),
		promptSnippet: "启动子代理执行独立任务",
		parameters: Type.Object({
			name: Type.String({
				description: "子代理名称（对应 ~/.pi/agent/agents/{name}.md）",
			}),
			task: Type.String({
				description: "任务描述：告诉子代理要做什么",
			}),
			model: Type.Optional(
				Type.String({
					description:
						"可选：指定本次调用的子代理模型，默认取 subagent.defaultModel 配置或主模型。如无必要无需修改",
				}),
			),
			timeoutMs: Type.Optional(
				Type.Number({
					minimum: 1,
					description:
						"可选：当次超时（毫秒，仅影响本次调用，不改配置）。" +
						"默认走配置链（subagent.agentTimeouts > subagent.timeoutMs > 30min）。" +
						"仅当任务明显可能超过配置超时时才传（如深度分析、大仓库扫描），" +
						"例：3600000 = 60 分钟",
				}),
			),
		}),

		async execute(
			_tcId: string,
			params: {
				name: string;
				task: string;
				model?: string;
				timeoutMs?: number;
			},
			signal: AbortSignal | undefined,
			onUpdate: any,
			ctx: ExtensionContext,
		) {
			const { name, task, model, timeoutMs } = params;
			setSessionFileResolver(() => ctx.sessionManager?.getSessionFile());

			// 校验 agent 存在（含项目级 .pi/agents/）
			const agentDef = loadAgentDef(name, ctx.cwd);
			if (!agentDef) {
				return {
					content: [
						{
							type: "text" as const,
							text: `❌ 子代理 "${name}" 未找到。\n\n可用子代理:\n${formatAgentsList(ctx.cwd)}`,
						},
					],
					details: { error: true },
				};
			}

			onUpdate?.({
				content: [{ type: "text", text: `🚀 启动子代理 ${name}...` }],
				details: {},
			});

			// 非法超时值拒绝（typebox minimum 之外的运行时兑底）
			if (
				timeoutMs !== undefined &&
				(!Number.isFinite(timeoutMs) || timeoutMs < 1)
			) {
				return {
					content: [
						{
							type: "text" as const,
							text: `❌ 参数错误：timeoutMs 必须为正整数毫秒值（收到 ${timeoutMs}）。不传则走配置链（agentTimeouts > timeoutMs > 30min）`,
						},
					],
					details: { error: true },
				};
			}

			const widget = createSubagentWidget(ctx, { title: `─ ${name} ─` });
			const result = await runSubagent(
				name,
				task,
				ctx.cwd,
				signal,
				model,
				timeoutMs, // 显式传参通道：优先级最高，仅当次生效（spec：subagent-timeout-config）
				widget.onEvent,
			);
			widget.cleanup();

			const saved = saveSubagentOutput(
				ctx.cwd,
				`subagent-${name}`,
				result.output,
				{},
			);

			if (result.timedOut) {
				return {
					content: [
						{
							type: "text" as const,
							text: `⚠️ 子代理 ${name} 超时\n\n${saved.summary}\n\n完整输出: \`${saved.filePath}\``,
						},
					],
					details: { timedOut: true, outputFile: saved.filePath },
				};
			}

			if (!isSubagentSuccess(result)) {
				return {
					content: [
						{
							type: "text" as const,
							text: `❌ 子代理 ${name} 失败: ${result.stderr || result.error || "unknown error"}\n\n${saved.summary}\n\n完整输出: \`${saved.filePath}\``,
						},
					],
					details: { error: true, outputFile: saved.filePath },
				};
			}

			return {
				content: [
					{
						type: "text" as const,
						text: `## 子代理 ${name} 完成\n\n${saved.summary}\n\n完整输出: \`${saved.filePath}\``,
					},
				],
				details: { outputFile: saved.filePath },
			};
		},
	} as any);
}
