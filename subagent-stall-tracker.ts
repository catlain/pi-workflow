/**
 * 子代理停滞看门狗 — 在途工具 tracker（once / visible 双模式共享）
 *
 * 设计依据：openspec change subagent-stall-watchdog-respect-tool-timeout D1/D2。
 *
 * 语义（D1）：
 * - 有 timeout 的在途工具硬死线 = start + timeout×1000，硬死线后附加 stallMs 宽限窗
 *   （覆盖 bash 超时处理 + end 事件传播），即单个有 timeout 在途工具的总保护窗
 *   = start + timeout×1000 + stallMs；
 * - 无 timeout（缺失 / 0 / 负 / 非数 / 非有限数）不产生硬死线，不豁免，静默判定
 *   与现状完全一致；
 * - 豁免谓词 = 存在性：`now < 硬死线 + stallMs` 对任一在途工具成立即豁免；
 *   protectionUntil 返回满足谓词者的最早到期时刻（min 仅作报告/测试值），无满足者
 *   返回 null，判死方只看 `!== null`；
 * - 同 id start 幂等覆盖；end 按 id 清除；close / error / 墙钟判死 / stall 判死
 *   路径 clearAll 整表清空（防泄漏）；
 * - 墙钟是最终上界，wallTimer 独立计时不受豁免影响。
 *
 * 纯状态容器：零 IO、零时钟依赖（startedAt / now 均由调用方传入），两模式事件形态
 * 适配见 trackOnceEvent / trackVisibleLine。
 */

/** 在途工具条目（D1 数据结构） */
interface InFlightEntry {
	/** 工具名（可观测性报告用） */
	toolName: string;
	/** start 时刻（epoch ms） */
	startedAt: number;
	/** start + timeout×1000；timeout 非正数 / 非数 → null（无硬死线，不豁免） */
	hardDeadline: number | null;
}

/** onToolStart 输入 */
export interface ToolStartInput {
	/** 工具调用 id（once: toolCallId / visible: toolCall 块 id） */
	toolCallId: string;
	/** 工具名 */
	toolName: string;
	/**
	 * 工具自报超时（秒，bash `args.timeout` 形态）。
	 * 缺失 / 0 / 负 / 非数 / 非有限数 → 无硬死线，不豁免（防御式，见 design Risks）。
	 */
	timeoutSec?: unknown;
	/** start 时刻（epoch ms，调用方时钟；tracker 不取系统时间） */
	startedAt: number;
}

export class InFlightToolTracker {
	private inFlight = new Map<string, InFlightEntry>();

	/** 工具开始：同 id 幂等覆盖（重复 start 重置条目） */
	onToolStart(input: ToolStartInput): void {
		const t = input.timeoutSec;
		const hardDeadline =
			typeof t === "number" && Number.isFinite(t) && t > 0
				? input.startedAt + t * 1000
				: null;
		this.inFlight.set(input.toolCallId, {
			toolName: input.toolName,
			startedAt: input.startedAt,
			hardDeadline,
		});
	}

	/** 工具结束：按 id 清除（未知 id 静默忽略） */
	onToolEnd(toolCallId: string): void {
		this.inFlight.delete(toolCallId);
	}

	/**
	 * 当前时刻的保护到期点：存在 `now < 硬死线 + stallMs` 的在途工具时返回
	 * 最早到期时刻（min(硬死线) + stallMs，仅作报告/测试值）；无满足者返回 null。
	 * 判死方只看 `!== null`（主会话 D1 裁定：豁免谓词 = 存在性）。
	 */
	protectionUntil(now: number, stallMs: number): number | null {
		let earliestDeadline: number | null = null;
		for (const entry of this.inFlight.values()) {
			if (entry.hardDeadline === null) continue;
			if (now < entry.hardDeadline + stallMs) {
				if (earliestDeadline === null || entry.hardDeadline < earliestDeadline) {
					earliestDeadline = entry.hardDeadline;
				}
			}
		}
		return earliestDeadline === null ? null : earliestDeadline + stallMs;
	}

	/** 整表清空（close / error / 墙钟判死 / stall 判死路径防泄漏） */
	clearAll(): void {
		this.inFlight.clear();
	}
}

/**
 * once 模式喂入：stdout json 事件 → tracker（parseStreamEvent 同层形态）。
 *
 * start = `{type:"tool_execution_start", toolCallId, toolName, args}`
 * （bash `args.timeout` 可选 number 秒）；
 * end = `{type:"tool_execution_end", toolCallId, ...}`（按 id 清除）。
 *
 * 防御式解析：事件对象经 JSON.parse 进入，字段形态不符一律静默忽略
 * （SDK 形态变化的最坏情形 = 回到现状误杀线，见 design Risks）。
 */
export function trackOnceEvent(
	tracker: InFlightToolTracker,
	event: unknown,
	now: number,
): void {
	if (typeof event !== "object" || event === null) return;
	const e = event as Record<string, unknown>;
	if (e.type === "tool_execution_start") {
		if (typeof e.toolCallId !== "string" || !e.toolCallId) return;
		const args =
			typeof e.args === "object" && e.args !== null
				? (e.args as Record<string, unknown>)
				: undefined;
		tracker.onToolStart({
			toolCallId: e.toolCallId,
			toolName: typeof e.toolName === "string" ? e.toolName : "",
			timeoutSec: args?.timeout,
			startedAt: now,
		});
		return;
	}
	if (e.type === "tool_execution_end") {
		if (typeof e.toolCallId !== "string" || !e.toolCallId) return;
		tracker.onToolEnd(e.toolCallId);
	}
}

/**
 * visible 模式喂入：session.jsonl 解析行 → tracker（parseSessionLine 同层形态）。
 *
 * jsonl 不含 `tool_execution_*` 事件行（212 份全量实证，见 design Context），
 * 信号源为 message 行形态：
 * - start = type:"message" 行内 assistant `content[]` 的
 *   `{type:"toolCall", id, name, arguments}` 块（`arguments.timeout` 可选秒数）；
 *   一条消息可含多个 toolCall 块（并发常态），逐块喂入；
 * - end = `message.role:"toolResult"` 行（按 `toolCallId` 清除）。
 *
 * 防御式解析：行对象形态不符一律静默忽略。
 */
export function trackVisibleLine(
	tracker: InFlightToolTracker,
	entry: unknown,
	now: number,
): void {
	if (typeof entry !== "object" || entry === null) return;
	const e = entry as Record<string, unknown>;
	if (e.type !== "message") return;
	const message =
		typeof e.message === "object" && e.message !== null
			? (e.message as Record<string, unknown>)
			: undefined;
	if (!message) return;
	if (message.role === "toolResult") {
		if (typeof message.toolCallId === "string" && message.toolCallId) {
			tracker.onToolEnd(message.toolCallId);
		}
		return;
	}
	if (message.role !== "assistant" || !Array.isArray(message.content)) return;
	for (const block of message.content) {
		if (typeof block !== "object" || block === null) continue;
		const b = block as Record<string, unknown>;
		if (b.type !== "toolCall" || typeof b.id !== "string" || !b.id) continue;
		const args =
			typeof b.arguments === "object" && b.arguments !== null
				? (b.arguments as Record<string, unknown>)
				: undefined;
		tracker.onToolStart({
			toolCallId: b.id,
			toolName: typeof b.name === "string" ? b.name : "",
			timeoutSec: args?.timeout,
			startedAt: now,
		});
	}
}
