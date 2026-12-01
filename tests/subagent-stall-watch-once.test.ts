/**
 * 测试 once 模式看门狗停滞判定（任务书 4.2）— spawnOnce 集成测（fake timers）
 *
 * 覆盖：在途 bash timeout=900 静默 400s 不判死（硬死线豁免，D1）/ end 信号到达后
 * 在途清除恢复常规判定 / 无 timeout 工具静默 stallMs 判死（时点与现状一致）/
 * 墙钟兜底先行（豁免窗跨墙钟 wallTimer 先杀，timed out 不置 stalled）/
 * 停滞路径 stalled + timedOut 双置位 + 判死文案附在途上下文（D4）。
 *
 * close 后注入时序断言沿用既有 tests/subagent-spawn-once-injection.test.ts（原样回归）。
 * harness 骨架对齐 subagent-spawn-once.test.ts（mock subagent-utils + node:child_process）。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("../subagent-utils", () => ({
	getPiCommand: vi.fn(() => ({ command: "node", args: ["/usr/local/bin/pi"] })),
}));

import { EventEmitter } from "node:events";

let mockProc: any;

vi.mock("node:child_process", async (importOriginal) => {
	const actual = await importOriginal() as any;
	return {
		...actual,
		spawn: vi.fn(() => mockProc),
	};
});

import { spawnOnce } from "../subagent-spawn-once";

const STALL_MS = 300_000; // 与 DEFAULT_SUBAGENT_STALL_MS 同值，显式传参不依赖配置解析

function createMockProcess() {
	const proc = new EventEmitter() as any;
	proc.stdout = new EventEmitter();
	proc.stderr = new EventEmitter();
	proc.kill = vi.fn();
	proc.killed = false;
	return proc;
}

/** 喂入 tool_execution_start（bash args.timeout 可选秒数） */
function emitToolStart(id: string, timeoutSec?: number): void {
	const args = timeoutSec === undefined ? {} : { timeout: timeoutSec };
	mockProc.stdout.emit("data", Buffer.from(JSON.stringify({
		type: "tool_execution_start", toolCallId: id, toolName: "bash", args,
	}) + "\n"));
}

/** 喂入 tool_execution_end */
function emitToolEnd(id: string): void {
	mockProc.stdout.emit("data", Buffer.from(JSON.stringify({
		type: "tool_execution_end", toolCallId: id,
	}) + "\n"));
}

describe("spawnOnce 看门狗停滞判定（D1/D2/D4，fake timers）", () => {
	beforeEach(() => {
		vi.useFakeTimers();
		mockProc = createMockProcess();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it("在途 bash timeout=900 静默 400s 不判死（硬死线豁免，默认 stallMs=300s 本已超限）", async () => {
		const resultPromise = spawnOnce("task", "/cwd", "/tmp/prompt.md", { tools: ["read"] }, undefined, undefined, undefined, undefined, undefined, undefined, undefined, STALL_MS);
		let settled = false;
		void resultPromise.then(() => { settled = true; });

		// 在途硬死线 = start + 900s；保护窗 = +900s + 300s 宽限 = start+1200s ≫ 400s
		emitToolStart("t1", 900);
		await vi.advanceTimersByTimeAsync(400_000);

		expect(settled).toBe(false); // 400s 静默 > 300s stallMs，但豁免 → 不判死
		expect(mockProc.kill).not.toHaveBeenCalled();
	});

	it("end 信号到达后在途清除、恢复常规判定（stallMs 后照常判死，文案无 in-flight 段）", async () => {
		const resultPromise = spawnOnce("task", "/cwd", "/tmp/prompt.md", { tools: ["read"] }, undefined, undefined, undefined, undefined, undefined, undefined, undefined, STALL_MS);

		emitToolStart("t1", 900);
		await vi.advanceTimersByTimeAsync(400_000); // 豁免窗内静默不判死

		emitToolEnd("t1"); // lastActivityTime 同步刷新到 t=400_000；tracker/descs 同步清除
		await vi.advanceTimersByTimeAsync(305_000); // 静默 305s > 300s → 常规判定恢复

		const result = await resultPromise;
		expect(result.stalled).toBe(true);
		expect(result.timedOut).toBe(true); // D4 双置位
		expect(result.output).toContain("(stalled");
		// end 同步清 descs：文案不含在途段
		expect(result.output).not.toContain("in-flight");
		expect(mockProc.kill).toHaveBeenCalled();
	});

	it("无 timeout 工具静默 stallMs 判死：恰好 stallMs 不判死（时点与现状一致），超一个 tick 才死", async () => {
		const resultPromise = spawnOnce("task", "/cwd", "/tmp/prompt.md", { tools: ["read"] }, undefined, undefined, undefined, undefined, undefined, undefined, undefined, STALL_MS);
		let settled = false;
		void resultPromise.then(() => { settled = true; });

		emitToolStart("t1"); // args 无 timeout → 无硬死线，不豁免（现状判定语义）
		await vi.advanceTimersByTimeAsync(300_000);
		// 严格大于判定：静默恰 = 300_000 不 > 300_000 → 不判死（与现状时点一致）
		expect(settled).toBe(false);

		await vi.advanceTimersByTimeAsync(5_000); // tick at 305_000：silent=305_000 > 300_000 → 判死
		const result = await resultPromise;
		expect(result.stalled).toBe(true);
		// 无在途条目（hardDeadline=null 不进豁免也不在文案撒谎之外——descs 仍记录在途，见下条用例）
	});

	it("停滞路径 stalled + timedOut 双置位 + 文案附在途上下文（保护窗过期后判死）", async () => {
		const resultPromise = spawnOnce("task", "/cwd", "/tmp/prompt.md", { tools: ["read"] }, undefined, undefined, undefined, undefined, undefined, undefined, undefined, STALL_MS);

		// timeout=60：保护窗 = start+60s+300s = start+360s；end 未到，descs 仍持有在途
		emitToolStart("t1", 60);
		await vi.advanceTimersByTimeAsync(360_000); // tick at 360_000：360_000 < 360_000 不成立 → 豁免失效 → 静默 360s 判死

		const result = await resultPromise;
		expect(result.stalled).toBe(true);
		expect(result.timedOut).toBe(true); // D4：停滞判死保留 timedOut
		expect(result.output).toContain("(stalled, no output for 6 min");
		expect(result.output).toContain("in-flight: bash timeout=60s");
	});

	it("墙钟兜底先行：豁免窗跨墙钟时 wallTimer 先杀，timed out 不置 stalled", async () => {
		const resultPromise = spawnOnce("task", "/cwd", "/tmp/prompt.md", { tools: ["read"] }, undefined, undefined, 10_000, undefined, undefined, undefined, undefined, STALL_MS);

		// 在途保护窗 start+1200s 跨过墙钟 10s → wallTimer 是最终上界（D1）
		emitToolStart("t1", 900);
		await vi.advanceTimersByTimeAsync(11_000);

		const result = await resultPromise;
		expect(result.timedOut).toBe(true);
		expect(result.stalled).toBeUndefined(); // 墙钟路径不置 stalled
		expect(result.output).toContain("(timed out)");
		expect(result.output).not.toContain("(stalled");
		expect(mockProc.kill).toHaveBeenCalled();
	});
});
