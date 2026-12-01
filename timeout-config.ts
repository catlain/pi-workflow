/**
 * 子代理超时配置 — 优先级链单点解析
 *
 * 优先级（低 → 高）：
 *   代码 fallback (30min) < subagent.timeoutMs < subagent.agentTimeouts[name] < 调用方显式传参
 *
 * 停滞判定阈值（stallMs）：无显式传参层与按代理层（design D3），只有代码 fallback
 *   → 全局 → 项目三层合并，同一 getEffectiveConfig() 调用位置。
 *
 * 配置经 shared-utils getEffectiveConfig() 三层合并：
 *   代码默认 → 全局 ~/.pi/agent/settings.json → 项目 {cwd}/.pi/settings.json
 */

import { getEffectiveConfig } from "@pi-atelier/shared-utils";

/** 超时配置 schema */
export interface SubagentTimeoutConfig {
	/** 全局默认超时（毫秒） */
	timeoutMs: number;
	/** per-agent 超时覆盖（agent 名 → 毫秒） */
	agentTimeouts: Record<string, number>;
	/** 看门狗停滞判定阈值（毫秒）：静默超限且无在途硬死线豁免时判死 */
	stallMs: number;
}

/** 代码级 fallback：30 分钟 */
export const DEFAULT_SUBAGENT_TIMEOUT_MS = 30 * 60 * 1000;

/** 代码级 fallback：停滞判定阈值 5 分钟 */
export const DEFAULT_SUBAGENT_STALL_MS = 5 * 60 * 1000;

/** subagent section 超时字段的 schema 默认值（用于三层合并与类型校验） */
export const SUBAGENT_TIMEOUT_DEFAULTS: SubagentTimeoutConfig = {
	timeoutMs: DEFAULT_SUBAGENT_TIMEOUT_MS,
	agentTimeouts: {},
	stallMs: DEFAULT_SUBAGENT_STALL_MS,
};

/**
 * 解析某个 agent 的有效超时。
 *
 * @param agentName agent 名（对应 agents/{name}.md）
 * @param cwd       当前项目目录（用于项目级 .pi/settings.json 覆盖）
 * @param explicit  调用方显式传参（最高优先级，undefined 表示未传）
 */
export function resolveSubagentTimeout(
	agentName: string,
	cwd: string,
	explicit?: number,
): number {
	const { config } = getEffectiveConfig(
		"subagent",
		SUBAGENT_TIMEOUT_DEFAULTS,
		cwd,
	);

	if (explicit !== undefined && explicit > 0) return explicit;
	const perAgent = config.agentTimeouts?.[agentName];
	if (typeof perAgent === "number" && perAgent > 0) return perAgent;
	if (typeof config.timeoutMs === "number" && config.timeoutMs > 0) {
		return config.timeoutMs;
	}
	return DEFAULT_SUBAGENT_TIMEOUT_MS;
}

/**
 * 解析看门狗停滞判定阈值（无显式传参层与按代理层，见 design D3）。
 * 无效值（非数 / ≤0）回退代码默认。
 *
 * @param cwd 当前项目目录（用于项目级 .pi/settings.json 覆盖）
 */
export function resolveSubagentStallMs(cwd: string): number {
	const { config } = getEffectiveConfig(
		"subagent",
		SUBAGENT_TIMEOUT_DEFAULTS,
		cwd,
	);
	if (typeof config.stallMs === "number" && config.stallMs > 0) {
		return config.stallMs;
	}
	return DEFAULT_SUBAGENT_STALL_MS;
}
