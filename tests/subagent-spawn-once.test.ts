/**
 * 测试 subagent-spawn-once.ts：spawnOnce
 *
 * 通过 mock node:child_process 的 spawn 来测试各种场景。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// mock getPiCommand
vi.mock("../subagent-utils", () => ({
	getPiCommand: vi.fn(() => ({ command: "node", args: ["/usr/local/bin/pi"] })),
}));

import { EventEmitter } from "node:events";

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

/**
 * 空占位形态的 close 路径会先等 JSONL_CROSS_CHECK_DELAY_MS（孤儿进程 jsonl 尾刷容忍窗）
 * 再做 jsonl 交叉校验后 resolve——fake timers 下必须推进过等待窗 Promise 才会落定。
 */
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

describe("spawnOnce", () => {
	beforeEach(() => {
		vi.useFakeTimers();
		mockProc = createMockProcess();
		spawnCalls.length = 0;
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it("正常执行并收集输出", async () => {
		const resultPromise = spawnOnce("task", "/cwd", "/tmp/prompt.md", { tools: ["read"] });

		// 模拟 session 开始
		mockProc.stdout.emit("data", Buffer.from('{"type":"session","version":1,"id":"sess-1"}\n'));
		// 模拟 message_end
		mockProc.stdout.emit("data", Buffer.from('{"type":"message_end","message":{"role":"assistant","content":[{"type":"text","text":"hello"}]}}\n'));
		// 模拟 close
		mockProc.emit("close", 0);

		const result = await resultPromise;
		expect(result.exitCode).toBe(0);
		expect(result.output).toContain("hello");
		expect(result.subSessionId).toBe("sess-1");
	});

	it("工具事件通过 onEvent 回调", async () => {
		const onEvent = vi.fn();
		const resultPromise = spawnOnce("task", "/cwd", "/tmp/prompt.md", { tools: ["read"] }, undefined, undefined, undefined, onEvent);

		mockProc.stdout.emit("data", Buffer.from('{"type":"tool_execution_start","toolName":"read"}\n'));
		await emitCloseAndSettle(0);

		await resultPromise;
		expect(onEvent).toHaveBeenCalledWith(expect.objectContaining({ type: "tool", toolName: "read" }));
	});

	it("thinking 事件通过 onEvent 回调", async () => {
		const onEvent = vi.fn();
		const resultPromise = spawnOnce("task", "/cwd", "/tmp/prompt.md", { tools: ["read"] }, undefined, undefined, undefined, onEvent);

		mockProc.stdout.emit("data", Buffer.from('{"type":"message_update","assistantMessageEvent":{"type":"text_delta","delta":"thinking..."}}\n'));
		await emitCloseAndSettle(0);

		await resultPromise;
		expect(onEvent).toHaveBeenCalledWith(expect.objectContaining({ type: "thinking" }));
	});

	it("进程错误时返回 error 信息", async () => {
		const resultPromise = spawnOnce("task", "/cwd", "/tmp/prompt.md", { tools: ["read"] });

		mockProc.emit("error", new Error("spawn failed"));

		const result = await resultPromise;
		expect(result.exitCode).toBe(1);
		expect(result.stderr).toBe("spawn failed");
	});

	it("超时时终止进程", async () => {
		const resultPromise = spawnOnce("task", "/cwd", "/tmp/prompt.md", { tools: ["read"] }, undefined, undefined, 5000);

		// 推进时间到超时
		vi.advanceTimersByTime(6000);

		const result = await resultPromise;
		expect(result.timedOut).toBe(true);
		expect(mockProc.kill).toHaveBeenCalled();
	});

	it("signal abort 时终止进程（有 sessionId）", async () => {
		const controller = new AbortController();
		const resultPromise = spawnOnce("task", "/cwd", "/tmp/prompt.md", { tools: ["read"] }, controller.signal);

		// 先发送 session 事件以捕获 sessionId
		mockProc.stdout.emit("data", Buffer.from('{"type":"session","version":1,"id":"sess-abort"}\n'));

		controller.abort();

		const result = await resultPromise;
		expect(result.exitCode).toBe(1);
		expect(result.stderr).toContain("aborted");
	});

	it("没有输出时返回 (no output)", async () => {
		const resultPromise = spawnOnce("task", "/cwd", "/tmp/prompt.md", { tools: ["read"] });

		// 注：此形态现会额外注入 error（jsonl 交叉校验），断言见 subagent-spawn-once-jsonl-crosscheck.test.ts
		await emitCloseAndSettle(0);

		const result = await resultPromise;
		expect(result.output).toBe("(no output)");
	});

	it("model override 传递给 pi 命令", async () => {
		const resultPromise = spawnOnce("task", "/cwd", "/tmp/prompt.md", { tools: ["read"] }, undefined, "gpt-4");

		await emitCloseAndSettle(0);
		await resultPromise;

		const args = spawnCalls[0][1];
		expect(args).toContain("--model");
		expect(args).toContain("gpt-4");
	});

	it("agentDef.model 作为默认 model", async () => {
		const resultPromise = spawnOnce("task", "/cwd", "/tmp/prompt.md", { tools: ["read"], model: "claude-3" });

		await emitCloseAndSettle(0);
		await resultPromise;

		const args = spawnCalls[0][1];
		expect(args).toContain("--model");
		expect(args).toContain("claude-3");
	});

	// subagent-session-retention 节 2（D2）：once 启动参数带 --session 最终路径
	it("传入 sessionFilePath 时 args 含 --session <路径>，且在 task 参数之前", async () => {
		const finalPath = "/home/u/.pi/agent/subsessions/abc/20261130-143025-pv-executor-a1b2.jsonl";
		const resultPromise = spawnOnce("task", "/cwd", "/tmp/prompt.md", { tools: ["read"] }, undefined, undefined, undefined, undefined, undefined, undefined, finalPath);

		await emitCloseAndSettle(0);
		await resultPromise;

		const args = spawnCalls[0][1];
		const idx = args.indexOf("--session");
		expect(idx).toBeGreaterThan(-1);
		expect(args[idx + 1]).toBe(finalPath);
		// task 位置参数在 --session 之后（pi CLI 约定）
		expect(args[args.length - 1]).toBe("task");
		expect(idx).toBeLessThan(args.length - 1);
	});

	it("未传 sessionFilePath 时无 --session 参数（现行为不变）", async () => {
		const resultPromise = spawnOnce("task", "/cwd", "/tmp/prompt.md", { tools: ["read"] });

		await emitCloseAndSettle(0);
		await resultPromise;

		expect(spawnCalls[0][1]).not.toContain("--session");
	});
});
