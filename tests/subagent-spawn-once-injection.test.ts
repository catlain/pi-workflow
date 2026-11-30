/**
 * 测试 subagent-spawn-once.ts 的 parentSession 注入时机（D3 / D4）
 *
 * once 模式无 beforeResolve 竞态：close 事件即进程已退出、管道已关闭，
 * 对已知 --session 路径（sessionFilePath）直接 injectParentSession；
 * slug 搜索（findSessionFileById / findAndInjectParentSession）已随 D4 退役，
 * 每个子会话文件只注入一次；回退路径（sessionFilePath 缺省）与 parentSessionPath
 * 为空时不注入。独立成文件避免主测试文件超行。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { EventEmitter } from "node:events";

vi.mock("../subagent-utils", () => ({
	getPiCommand: vi.fn(() => ({ command: "node", args: ["/usr/local/bin/pi"] })),
	injectParentSession: vi.fn(),
}));

let mockProc: any;
const spawnCalls: any[][] = [];

vi.mock("node:child_process", async (importOriginal) => {
	const actual = await importOriginal() as any;
	return {
		...actual,
		spawn: (...args: any[]) => {
			spawnCalls.push(args);
			return mockProc;
		},
	};
});

import { spawnOnce, JSONL_CROSS_CHECK_DELAY_MS } from "../subagent-spawn-once";
import { injectParentSession } from "../subagent-utils";

const FINAL_PATH = "/home/u/.pi/agent/subsessions/abc/20261130-143025-pv-executor-a1b2.jsonl";
const PARENT_PATH = "/home/u/.pi/agent/sessions/slug/20261130_abc.jsonl";

async function emitCloseAndSettle(code: number): Promise<void> {
	mockProc.emit("close", code);
	await vi.advanceTimersByTimeAsync(JSONL_CROSS_CHECK_DELAY_MS);
}

function createMockProcess() {
	const proc = new EventEmitter() as any;
	proc.stdout = new EventEmitter();
	proc.stderr = new EventEmitter();
	proc.kill = vi.fn();
	proc.killed = false;
	return proc;
}

describe("spawnOnce — parentSession 注入时机（D3）", () => {
	beforeEach(() => {
		vi.useFakeTimers();
		mockProc = createMockProcess();
		spawnCalls.length = 0;
		vi.mocked(injectParentSession).mockClear();
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	it("close 后对已知 --session 路径直接注入 parentSession（恰好一次；close 前不注入）", async () => {
		const resultPromise = spawnOnce(
			"task", "/cwd", "/tmp/prompt.md", { tools: ["read"] },
			undefined, undefined, undefined, undefined,
			PARENT_PATH, undefined, FINAL_PATH,
		);

		// close 前（进程存活期）不注入——注入以进程退出为前置
		expect(injectParentSession).not.toHaveBeenCalled();

		await emitCloseAndSettle(0);
		await resultPromise;

		expect(injectParentSession).toHaveBeenCalledTimes(1);
		expect(injectParentSession).toHaveBeenCalledWith(FINAL_PATH, PARENT_PATH);
	});

	it("正常输出路径同样在 close 后注入（交叉校验直读已知路径，不误伤）", async () => {
		const resultPromise = spawnOnce(
			"task", "/cwd", "/tmp/prompt.md", { tools: ["read"] },
			undefined, undefined, undefined, undefined,
			PARENT_PATH, undefined, FINAL_PATH,
		);
		mockProc.stdout.emit("data", Buffer.from('{"type":"session","version":1,"id":"sess-1"}\n'));
		mockProc.stdout.emit("data", Buffer.from('{"type":"message_end","message":{"role":"assistant","content":[{"type":"text","text":"hi"}]}}\n'));
		await emitCloseAndSettle(0);
		const result = await resultPromise;

		expect(result.exitCode).toBe(0);
		expect(injectParentSession).toHaveBeenCalledTimes(1);
		expect(injectParentSession).toHaveBeenCalledWith(FINAL_PATH, PARENT_PATH);
	});

	it("sessionFilePath 缺省（回退 Temp 临时文件）：close 后不注入", async () => {
		const resultPromise = spawnOnce(
			"task", "/cwd", "/tmp/prompt.md", { tools: ["read"] },
			undefined, undefined, undefined, undefined, PARENT_PATH,
		);
		await emitCloseAndSettle(0);
		await resultPromise;

		expect(injectParentSession).not.toHaveBeenCalled();
	});

	it("parentSessionPath 为空：close 后不注入、不报错", async () => {
		const resultPromise = spawnOnce(
			"task", "/cwd", "/tmp/prompt.md", { tools: ["read"] },
			undefined, undefined, undefined, undefined,
			undefined, undefined, FINAL_PATH,
		);
		await emitCloseAndSettle(0);
		await resultPromise;

		expect(injectParentSession).not.toHaveBeenCalled();
	});
});
