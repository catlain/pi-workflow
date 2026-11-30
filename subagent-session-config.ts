/**
 * 子会话记录配置 — 单点读取
 *
 * 配置键（subagent section，与 defaultModel / timeoutMs / agentTimeouts 同节同风格）：
 *   sessionRoot           子会话记录根目录，默认 ~/.pi/agent/subsessions/
 *   sessionRetentionDays  保留天数，默认 14
 *
 * 配置经 shared-utils getEffectiveConfig() 三层合并：
 *   代码默认 → 全局 ~/.pi/agent/settings.json → 项目 {cwd}/.pi/settings.json
 */

import { homedir } from "node:os";
import { join } from "node:path";
import { getEffectiveConfig } from "@pi-atelier/shared-utils";

/** 子会话记录配置 schema */
export interface SubagentSessionConfig {
	/** 子会话记录根目录（记录落 <sessionRoot>/<父会话id>/<文件>.jsonl） */
	sessionRoot: string;
	/** 保留天数（到期删除整个 <父会话id>/ 目录） */
	sessionRetentionDays: number;
}

/** 代码级 fallback：~/.pi/agent/subsessions/（~ 展开为实际 home） */
export const DEFAULT_SUBSESSION_ROOT = join(homedir(), ".pi", "agent", "subsessions");

/** 代码级 fallback：保留 14 天 */
export const DEFAULT_SESSION_RETENTION_DAYS = 14;

/** subagent section 子会话字段的 schema 默认值（用于三层合并与类型校验） */
export const SUBAGENT_SESSION_DEFAULTS: SubagentSessionConfig = {
	sessionRoot: DEFAULT_SUBSESSION_ROOT,
	sessionRetentionDays: DEFAULT_SESSION_RETENTION_DAYS,
};

/**
 * 读取子会话记录有效配置（三层合并）。
 *
 * 两键均可独立省略（省略即默认值，向后兼容）；无效值（sessionRoot 非
 * 字符串/空串、sessionRetentionDays 非正数）同样回退默认。
 *
 * @param cwd 当前项目目录（用于项目级 .pi/settings.json 覆盖）
 */
export function resolveSubagentSessionConfig(cwd: string): SubagentSessionConfig {
	const { config } = getEffectiveConfig("subagent", SUBAGENT_SESSION_DEFAULTS, cwd);

	const sessionRoot =
		typeof config.sessionRoot === "string" && config.sessionRoot.trim().length > 0
			? config.sessionRoot
			: DEFAULT_SUBSESSION_ROOT;
	const sessionRetentionDays =
		typeof config.sessionRetentionDays === "number" &&
		Number.isFinite(config.sessionRetentionDays) &&
		config.sessionRetentionDays > 0
			? config.sessionRetentionDays
			: DEFAULT_SESSION_RETENTION_DAYS;

	return { sessionRoot, sessionRetentionDays };
}

/**
 * 从父会话记录路径提取父会话 id（纯函数，提取不到返回空串、不抛）。
 *
 * parentSessionPath 形如 `…/<slug>/<前缀>_<sid>.jsonl`（前缀为时间戳、
 * sid 为 UUID，两者均不含下划线），取文件名尾段 `_<sid>.jsonl` 中的 sid。
 * 兼容 Windows 反斜杠与正斜杠分隔符（含混合）；提取不到（空输入 /
 * 无下划线尾段 / 无 .jsonl 后缀 / sid 段为空）返回空字符串。
 *
 * @param parentSessionPath 父会话记录路径（_sessionFileResolver 通道）
 */
export function extractParentSessionId(parentSessionPath: string): string {
	if (!parentSessionPath) return "";
	const fileName = parentSessionPath.split(/[\\/]/).pop() ?? "";
	if (!fileName.endsWith(".jsonl")) return "";
	const idx = fileName.lastIndexOf("_");
	// 尾段 `_<sid>.jsonl`：下划线之后、.jsonl 之前须非空
	const sidStart = idx + 1;
	const sidEnd = fileName.length - ".jsonl".length;
	if (idx < 0 || sidStart >= sidEnd) return "";
	return fileName.slice(sidStart, sidEnd);
}
