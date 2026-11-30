/**
 * subsession-sweep: 子会话记录保留期清扫（subagent-session-retention D5/D6）
 *
 * 保留期策略与删除动作只存在于 pi-workflow 一处（D6：守卫与 session-analyzer
 * 对 subsessions 目录只读不删）。清扫挂 runSubagent 入口（visible 与 once 的
 * 共同路径），每次 spawn 前顺带执行。
 *
 * 超龄锚点：<父会话id>/ 目录内全部条目（含文件）的最大 mtime，不取目录自身
 * mtime——Windows 写文件内容不刷新父目录 mtime，取目录自身会把记录持续 append
 * 的运行中家族误判为超龄（锚点取法同 proc-guard.ts sweepStaleVisibleTaskDirs；
 * Design Note subagent-runtime.md §4 决策表同型陷阱）。
 *
 * 超龄删除以整个 <父会话id>/ 目录为单位（不逐文件删，避免碎片目录）。
 */
import * as fs from "node:fs";
import * as path from "node:path";

/**
 * 扫描 <root> 下超龄的 <父会话id>/ 目录并整目录删除。
 *
 * root 不存在（真实 ~/.pi/agent/subsessions/ 首次使用前的常态）时直接返回：
 * 不抛错、不创建。单个目录删除失败留痕并继续扫描其余目录；清扫异常一律
 * 留痕（console.error）不向上传播，不阻塞 spawn。
 *
 * @param root     子会话记录根目录（resolveSubagentSessionConfig().sessionRoot）
 * @param maxAgeMs 保留期毫秒数（sessionRetentionDays × 86_400_000）
 */
export function sweepSubsessions(root: string, maxAgeMs: number): void {
	try {
		const entries = fs.readdirSync(root);
		for (const name of entries) {
			const dir = path.join(root, name);
			try {
				if (!isStaleSubsessionDir(dir, maxAgeMs)) continue;
				fs.rmSync(dir, { recursive: true, force: true });
			} catch (e) {
				console.error(`[subsession-sweep] 目录 ${dir} 删除失败（跳过）:`, e);
			}
		}
	} catch (e) {
		// root 不存在属常态：静默直接返回；其余错误留痕不抛
		if ((e as NodeJS.ErrnoException).code === "ENOENT") return;
		console.error(`[subsession-sweep] 扫描 ${root} 失败:`, e);
	}
}

/**
 * 目录是否超龄：锚点取目录内全部条目的最大 mtime（目录自身 mtime 仅作
 * 初始兜底值参与取 max）。stat 失败视为不超龄——宁可保留不误删。
 */
function isStaleSubsessionDir(dir: string, maxAgeMs: number): boolean {
	try {
		const stat = fs.statSync(dir);
		if (!stat.isDirectory()) return false;
		let newest = stat.mtimeMs;
		for (const entry of fs.readdirSync(dir)) {
			try {
				newest = Math.max(newest, fs.statSync(path.join(dir, entry)).mtimeMs);
			} catch { /* 条目消失则跳过 */ }
		}
		return Date.now() - newest > maxAgeMs;
	} catch {
		return false;
	}
}
