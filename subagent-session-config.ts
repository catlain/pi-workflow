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
import * as fs from "node:fs";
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

/** 首行读取缓冲：pi 会话首行 header 约 200 字节，64KB 足够；父记录整体可达数十 MB，禁止整文件读入 */
const FIRST_LINE_BUFFER_BYTES = 64 * 1024;

/**
 * 从父会话记录首行 header 读父会话 id（subagent-session-retention D1 修订：
 * pi 对 --session 指向的自定义文件名不改名、自生成 id——文件名尾段与真实
 * 会话 id 会分叉，父会话 id 只认记录首行 header.id，不从文件名提取）。
 *
 * 用 openSync + readSync 只读到首个换行（缓冲 64KB）；文件不存在 / 无换行 /
 * 首行非 JSON / 无 id 字段——直接上抛，不兜底、不回退（fail-fast：subagent
 * 调用时父记录必已落盘——助手消息先于工具执行写入，异常情形暴露优于掩盖）。
 *
 * @param parentSessionPath 父会话记录路径（_sessionFileResolver 通道）
 */
export function readParentSessionId(parentSessionPath: string): string {
	const fd = fs.openSync(parentSessionPath, "r");
	try {
		const buf = Buffer.alloc(FIRST_LINE_BUFFER_BYTES);
		const bytes = fs.readSync(fd, buf, 0, buf.length, 0);
		const nl = buf.subarray(0, bytes).indexOf(0x0a);
		if (nl < 0) {
			throw new Error(`父会话记录首行无换行符，header.id 不可解析：${parentSessionPath}`);
		}
		const header = JSON.parse(buf.subarray(0, nl).toString("utf-8")) as { id?: unknown };
		if (typeof header.id !== "string" || header.id.length === 0) {
			throw new Error(`父会话记录首行 header 无 id 字段：${parentSessionPath}`);
		}
		return header.id;
	} finally {
		fs.closeSync(fd);
	}
}
