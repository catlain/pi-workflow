/**
 * 看门狗停滞判定上下文（Batch 3，D1/D2/D4）
 *
 * InFlightToolTracker（Batch 2）的 spawn 侧包装：once/visible 两模式共享
 * 「喂入 → 两段判定 → 判死文案」的判定语义（只实现一遍），spawn 文件只保留
 * 判死动作（resolveOnce / kill / runCleanup，时序红线见 INV-05 / INV-17）。
 *
 * - tracker 为判定权威；descs 仅供判死文案附在途上下文（D4 可观测性；
 *   tracker 定稿 API 无 snapshot 方法，映射与 tracker 喂入同点同步 start/end）
 * - stallMs 缺省回落 DEFAULT_SUBAGENT_STALL_MS（timeout-config）
 */
import {
	InFlightToolTracker,
	trackOnceEvent as feedOnceEvent,
	trackVisibleLine as feedVisibleLine,
} from "./subagent-stall-tracker";
import { DEFAULT_SUBAGENT_STALL_MS } from "./timeout-config";

export interface StallWatchContext {
	/** 在途工具 tracker（clearAll 调用方：close / error / 墙钟 / 停滞四路径） */
	tracker: InFlightToolTracker;
	/** 停滞判定阈值（毫秒） */
	stallMs: number;
	/** once 喂入（parseStreamEvent 同层）：tool_execution_start → 硬死线、end → 按 id 清除 */
	trackOnceEvent: (evt: unknown, now?: number) => void;
	/** visible 喂入（parseSessionLine 同层）：assistant toolCall 块 → start、toolResult 行 → end */
	trackVisibleLine: (parsedLine: unknown, now?: number) => void;
	/** D1 两段判定：硬死线豁免或不超限 → null（不判死）；否则返回已静默毫秒数（判死） */
	stallCheck: (lastActivityTime: number, now: number) => number | null;
	/** D4 判死文案："(stalled, no output for N min)"，有在途时附 "; in-flight: ..." */
	stalledNote: (silentMs: number) => string;
}

/** 构造 spawn 侧看门狗上下文（once / visible 各构造一次，判定语义共享） */
export function createStallWatchContext(stallMs?: number): StallWatchContext {
	const limit = stallMs ?? DEFAULT_SUBAGENT_STALL_MS;
	const tracker = new InFlightToolTracker();
	const descs = new Map<string, string>();
	const describe = (toolName: unknown, timeout: unknown): string => {
		const t = typeof timeout === "number" && Number.isFinite(timeout) && timeout > 0
			? `${timeout}s` : "(no timeout)";
		return `${typeof toolName === "string" && toolName ? toolName : "?"} timeout=${t}`;
	};
	// 文案映射同步是 best-effort，宽松断言解析（判定权威在 tracker，不依赖此映射）
	const syncDesc = (evt: unknown) => {
		const e = evt as { type?: string; toolCallId?: string; toolName?: string; args?: { timeout?: unknown } };
		if (e?.type === "tool_execution_start" && e.toolCallId) {
			descs.set(e.toolCallId, describe(e.toolName, e.args?.timeout));
		} else if (e?.type === "tool_execution_end" && e.toolCallId) {
			descs.delete(e.toolCallId);
		}
	};
	const syncDescLine = (line: unknown) => {
		const e = line as { type?: string; message?: { role?: string; toolCallId?: string; content?: unknown } };
		const m = e?.type === "message" ? e.message : undefined;
		if (!m) return;
		if (m.role === "assistant" && Array.isArray(m.content)) {
			for (const c of m.content as Array<{ type?: string; id?: string; name?: string; arguments?: { timeout?: unknown } }>) {
				if (c?.type === "toolCall" && c.id) descs.set(c.id, describe(c.name, c.arguments?.timeout));
			}
		} else if (m.role === "toolResult" && typeof m.toolCallId === "string") {
			descs.delete(m.toolCallId);
		}
	};
	return {
		tracker,
		stallMs: limit,
		trackOnceEvent: (evt, now) => { feedOnceEvent(tracker, evt, now ?? Date.now()); syncDesc(evt); },
		trackVisibleLine: (line, now) => { feedVisibleLine(tracker, line, now ?? Date.now()); syncDescLine(line); },
		stallCheck: (lastActivityTime, now) => {
			if (tracker.protectionUntil(now, limit) !== null) return null; // D1 硬死线豁免
			const silent = now - lastActivityTime;
			return silent > limit ? silent : null; // 静默回落判定
		},
		stalledNote: (silentMs) => {
			const inFlight = [...descs.values()].join(", ");
			return `(stalled, no output for ${Math.max(0, Math.round(silentMs / 60000))} min${inFlight ? `; in-flight: ${inFlight}` : ""})`;
		},
	};
}
