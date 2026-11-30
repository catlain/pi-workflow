/**
 * visible-cleanup: 可见子代理任务目录的有序安全清理
 *
 * 目录删除永不早于 pane 内进程树死透确认（safe-cleanup-visible-subagent）。
 * 工厂形态便于独立单测清理时序，不依赖整个 spawnVisible。
 */
import * as fs from "node:fs";
import type { TermBackend } from "./term-backend";
import { readProcPid, resolvePlatformPid, waitForPidExit, killTree } from "./proc-guard";

/** 降级延迟：身份文件缺失时的保守删除延迟（秒级，不劣于无确认机制的现状） */
const FALLBACK_DELETE_DELAY_MS = 10_000;

export interface SafeCleanupOptions {
	taskDir: string;
	paneId: string;
	backend: TermBackend;
	/** 死透确认/树杀兜底完成后、目录删除前的前置回调（如 parentSession 注入，subagent-session-retention D3）；降级链（身份文件缺失，无死透确认动作）不触发此回调；回调异常向调用点传播、不被吞没（D3：抛错后 rmSync 不执行，残留即失败信号） */
	beforeRemove?: () => void | Promise<void>;
}

/**
 * 生成有序安全清理函数。
 *
 * kill=true（超时/stalled/abort）：killPane 关 PTY → 等待 proc.pid 对应进程
 * 死透（上限 10s）→ 未死透则 taskkill /T /F 整树强杀 → 删除目录。
 * kill=false（正常结束/pane 消失）：不主动杀，只等死透（上限 10s，超时同样
 * 树杀兜底——防 isPaneAlive 高负载误判导致的存活 pi 写已删文件）→ 删除目录。
 * 身份文件缺失（无法解析出平台适用 pid）→ 降级：kill 场景仍先 killPane，
 * 再延迟 10s 删除（行为不劣于现状，且不抛错中断清理）；降级链无死透确认动作，
 * 不执行 beforeRemove 前置回调（可能仍在被追加的文件不做重写，spec: subagent-spawn-runtime）。
 *
 * 调用方应先 resolveOnce 再触发清理（异步后台执行，延迟不影响结果返回）。
 */
export function createSafeCleanup(options: SafeCleanupOptions): (kill: boolean) => Promise<void> {
	const { taskDir, paneId, backend } = options;

	const rmTaskDir = () => {
		try { fs.rmSync(taskDir, { recursive: true, force: true }); } catch { /* ignore */ }
	};

	return async (kill: boolean): Promise<void> => {
		const pid = resolvePlatformPid(readProcPid(taskDir));
		if (pid === null) {
			if (kill) {
				try { backend.killPane(paneId); } catch { /* ignore */ }
			}
			await new Promise((resolve) => setTimeout(resolve, FALLBACK_DELETE_DELAY_MS));
			rmTaskDir();
			return;
		}
		if (kill) {
			try { backend.killPane(paneId); } catch { /* ignore */ }
		}
		const dead = await waitForPidExit(pid);
		if (!dead) {
			try { killTree(pid); } catch { /* ignore */ }
		}
		// 前置回调：进程死透确认/树杀兜底已完成、目录尚未删除的窗口执行（D3 注入时点）。
		// 回调异常向调用点传播、不被吞没（抛错后 rmSync 不执行，任务目录残留即注入失败的可观测信号，
		// 由 24h 超龄清扫兜底；四个 fire-and-forget 调用点以 runCleanup 显式 .catch 留痕，D3）
		if (options.beforeRemove) {
			await options.beforeRemove();
		}
		rmTaskDir();
	};
}

/**
 * fire-and-forget 清理链的显式留痕（subagent-session-retention D3）：safeCleanup 的
 * beforeRemove 前置回调异常向调用点传播后，四个清理调用点均为后台 promise，
 * 以显式 .catch 留痕避免 unhandledRejection 崩进程——错误留痕、注入没发生就是没发生；
 * 这是 unhandledRejection 边界的显式化而非兜底（不改变异常语义，只补可观测性）。
 */
export function runCleanup(p: Promise<void>, context: string): void {
	p.catch((err) => console.error(`[pi-workflow] visible 子代理清理链异常（${context}）：`, err));
}
