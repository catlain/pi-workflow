/**
 * workflow: 通用类型定义
 *
 * 只含与业务无关的通用类型。PV 专用类型保留在 plan-verify。
 */

/** 子代理执行结果 */
export interface SubagentResult {
	exitCode: number;
	output: string;
	stderr: string;
	error?: string;
	/** 墙钟超时被杀时置位 */
	timedOut?: boolean;
	/** 看门狗停滞（stall）判死路径置位（静默超限且无在途硬死线豁免）；墙钟路径不置位 */
	stalled?: boolean;
	subSessionId?: string;
}

/** 子代理实时事件，用于转发到父窗口 TUI */
export interface SubagentEvent {
	type: "tool" | "thinking" | "message";
	toolName?: string;
	toolArgs?: Record<string, unknown>;
	text?: string;
	message?: unknown;
}
