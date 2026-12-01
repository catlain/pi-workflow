/**
 * workflow: 子代理执行器公开 API
 *
 * spawn 实现在 subagent-spawn-once.ts 和 subagent-spawn-visible.ts。
 * 超时在 timeout-config.ts 单点解析（fallback < timeoutMs < agentTimeouts < 显式传参）。
 * 桥接在 intercom-bridge.ts 默认注入（PI_SUBAGENT_* 5 变量）。
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { randomBytes } from "node:crypto";
import type { SubagentResult, SubagentEvent } from "./types";
import {
	createVisibleTaskDir,
	makeFallbackOnceSessionPath,
	writeTempPrompt,
} from "./subagent-utils";
import { loadAgentDef } from "@pi-atelier/shared-utils";
import { spawnOnce } from "./subagent-spawn-once";
import { spawnVisible } from "./subagent-spawn-visible";
import { resolveSubagentTimeout, resolveSubagentStallMs } from "./timeout-config";
import {
	buildIntercomBridge,
	resolveOrchestratorName,
} from "./intercom-bridge";
import { isSystemicSubagentFailure, buildSystemicFailureResult } from "./utils";
import { readParentSessionId, resolveSubagentSessionConfig } from "./subagent-session-config";
import { sweepSubsessions } from "./subsession-sweep";

/** 模块级 session 文件解析器，由各扩展在 session_start 时注册 */
let _sessionFileResolver: (() => string | undefined) | undefined;

/** 各扩展在 session_start hook 中调用，注册当前会话文件路径的获取方式 */
export function setSessionFileResolver(resolver: (() => string | undefined) | undefined) {
	_sessionFileResolver = resolver;
}

/** 本地时间戳 YYYYMMDD-HHmmss（仅作标识与排序，时间事实以记录行为准） */
function formatTimestamp(d: Date): string {
	const p = (n: number) => String(n).padStart(2, "0");
	return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/**
 * 解析子会话记录最终路径 <sessionRoot>/<父会话id>/<YYYYMMDD-HHmmss>-<agent名>-<4位随机>.jsonl
 * 并递归创建目录。回退的唯一触发条件 = parentSessionPath 为空（resolver 未注册，D1：
 * visible 用任务目录内 session.jsonl、once 用 Temp 临时文件——spawn 不阻塞、不落 sessions 根）；
 * 否则读父记录首行 header.id 作目录名（D1 修订：不从文件名尾段提取——文件名与真实会话 id
 * 会分叉），父记录读取失败直接上抛、不兑底。
 */
function resolveSubsessionFilePath(
	parentSessionPath: string | undefined,
	agentName: string,
	cwd: string,
): string | undefined {
	if (!parentSessionPath) return undefined;
	const parentId = readParentSessionId(parentSessionPath);
	const { sessionRoot } = resolveSubagentSessionConfig(cwd);
	const dir = path.join(sessionRoot, parentId);
	fs.mkdirSync(dir, { recursive: true });
	return path.join(dir, `${formatTimestamp(new Date())}-${agentName}-${randomBytes(2).toString("hex")}.jsonl`);
}

/** 格式约束，拼入 task 让子代理自检，执行后验证 */
export interface OutputConstraint {
	/** 约束描述（自然语言，拼入 task） */
	rule: string;
	/** 验证函数：返回 null 表示通过，否则返回错误描述 */
	validate: (output: string) => string | null;
}

/** 构建格式约束追加提示词 */
function buildConstraintAppendix(constraints: OutputConstraint[]): string {
	const rules = constraints.map((c, i) => `${i + 1}. ${c.rule}`).join("\n");
	return `\n\n---\n\n## 输出格式约束（严格遵守）\n\n你的输出会被自动化系统解析，必须严格遵守以下格式规则：\n\n${rules}\n\n**在输出审查结果之前，先检查你的输出是否符合上述所有规则。如果不符合，修正后再输出。**`;
}

/** 验证输出是否满足所有约束，返回不通过的列表 */
export function validateOutputConstraints(output: string, constraints: OutputConstraint[]): string[] {
	const violations: string[] = [];
	for (const c of constraints) {
		const err = c.validate(output);
		if (err) violations.push(err);
	}
	return violations;
}

/**
 * 运行子代理（唯一 spawn 路径）。
 *
 * 超时：timeoutMs 参数为显式传参（最高优先级）；未传时由配置链解析
 * （代码 fallback 30min < subagent.timeoutMs < subagent.agentTimeouts[agentName]）。
 * 桥接：默认注入 PI_SUBAGENT_* 桥接环境变量（extraEnv 传入的变量优先保留）。
 *
 * @param agentName 对应 ~/.pi/agent/agents/{name}.md
 * @param visible   true=在 tmux/WezTerm 窗格中可见运行（默认），false=后台运行
 */
export async function runSubagent(
	agentName: string,
	task: string,
	cwd: string,
	signal?: AbortSignal,
	modelOverride?: string,
	timeoutMs?: number,
	onEvent?: (event: SubagentEvent) => void,
	outputConstraints?: OutputConstraint[],
	visible: boolean = true,
	extraEnv?: Record<string, string>,
): Promise<SubagentResult> {
	// 保留期清扫（subagent-session-retention D5/D6）：visible 与 once 共同路径、
	// 重试循环之前，每次工具调用执行一次；SHALL NOT 只挂 visible 专用的
	// createVisibleTaskDir（once-only 环境将永不触发清扫）。失败留痕不阻塞
	// spawn（try/catch 静默风格同 sweepStaleVisibleTaskDirs）
	try {
		const { sessionRoot, sessionRetentionDays } = resolveSubagentSessionConfig(cwd);
		sweepSubsessions(sessionRoot, sessionRetentionDays * 86_400_000);
	} catch (e) {
		console.error("[subsession-sweep] runSubagent 入口清扫失败:", e);
	}

	const agentDef = loadAgentDef(agentName, cwd);
	if (!agentDef) {
		throw new Error(`子代理定义 "${agentName}" 未找到。请确保 ${agentName}.md 在 ~/.pi/agent/agents/、~/.agents/agents/ 或项目级 .pi/agents/ 中存在。`);
	}

	// 超时单点解析：显式传参 > agentTimeouts > timeoutMs > fallback
	const effectiveTimeout = resolveSubagentTimeout(agentName, cwd, timeoutMs);

	// 停滞判定阈值单点解析（D3，与墙钟同点）：subagent.stallMs 三层合并，缺省 5min
	const effectiveStall = resolveSubagentStallMs(cwd);

	// 自动解析当前会话文件路径，用于建立 parentSession 关联
	const parentSessionPath = _sessionFileResolver?.();

	// 桥接环境变量：默认注入，调用方 extraEnv 优先
	const orchestratorName = await resolveOrchestratorName();
	const bridgeEnv = buildIntercomBridge(orchestratorName, agentName);
	const env = { ...bridgeEnv, ...extraEnv };

	const useVisible = visible && !!(process.env.TMUX || process.env.WEZTERM_PANE);

	const tmpPromptPath = await writeTempPrompt(agentDef.systemPrompt);

	try {
		const constraintAppendix = outputConstraints?.length ? buildConstraintAppendix(outputConstraints) : "";
		const fullTask = task + constraintAppendix;

		const MAX_RETRIES = 2;
		let lastResult: SubagentResult | undefined;

		for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
			const taskForAttempt = attempt === 0 ? fullTask
				: `${fullTask}\n\n---\n\n⚠️ 你上一轮的输出不符合格式约束：\n${validateOutputConstraints(lastResult!.output, outputConstraints!).join("\n")}\n\n请修正格式后重新输出完整的审查结果。不要重复工具调用，直接输出修正后的文本。`;

			// 子会话记录路径（每次 spawn 新文件名防同秒碰撞）：主路径 = subsessions 最终位置；
			// 回退 → visible undefined（spawnVisible 用任务目录内 session.jsonl）、once Temp 临时文件
			const subsessionFile = resolveSubsessionFilePath(parentSessionPath, agentName, cwd);
			const sessionFilePath = useVisible
				? subsessionFile
				: subsessionFile ?? makeFallbackOnceSessionPath();
			const result = useVisible
				? await spawnVisible(taskForAttempt, cwd, tmpPromptPath, agentDef, signal, modelOverride, effectiveTimeout, onEvent, parentSessionPath, env, sessionFilePath, effectiveStall)
				: await spawnOnce(taskForAttempt, cwd, tmpPromptPath, agentDef, signal, modelOverride, effectiveTimeout, onEvent, parentSessionPath, env, sessionFilePath, effectiveStall);
			lastResult = result;

			// 系统性失败（error 字段 / timedOut / 空占位输出兼 stderr 非空，含 visible jsonl 终结形态信号）：
			// spawn 层阵亡，重试无效——组装失败档（error 必填 + stderr 尾部透出）直接返回，不消耗重试次数
			if (isSystemicSubagentFailure(result)) {
				lastResult = buildSystemicFailureResult(result);
				break;
			}

			if (!outputConstraints?.length) break;
			if (result.exitCode !== 0 && result.output.length <= 100) break;

			const violations = validateOutputConstraints(result.output, outputConstraints);
			if (violations.length === 0) break;
		}

		return lastResult!;
	} finally {
		try { const dir = path.dirname(tmpPromptPath); fs.unlinkSync(tmpPromptPath); fs.rmdirSync(dir); } catch { /* ignore */ }
	}
}
