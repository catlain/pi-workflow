/**
 * 测试 visible 模式看门狗停滞判定（任务书 4.3）— spawnVisible 集成测
 *
 * 覆盖：session.jsonl 喂入豁免（message 行 toolCall 块 → 硬死线豁免、toolResult 行 →
 * 在途清除恢复常规判定）/ 停滞判死文案附在途上下文 + stalled/timedOut 双置位 /
 * 停滞路径经 safeCleanup(true) 有序清理（killPane → 死透确认 → beforeRemove → rmSync
 * 顺序契约由 visible-cleanup*.test.ts 原样保证，此处断言入口调用）/
 * 墙钟兜底先行（在途豁免跨墙钟 wallTimer 先杀，无配对 toolResult 的在途项随墙钟路径
 * clearAll 兜底）。降级 spawnOnce 路径透传 stallMs 断言见
 * subagent-stall-fallback.test.ts（独立成文件避免单文件超 200 行）。
 *
 * harness 骨架对齐 subagent-spawn-visible.test.ts（mock term-backend / node:fs / visible-cleanup）。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("../subagent-utils", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../subagent-utils")>();
	return {
		getPiCommand: vi.fn(() => ({ command: "node", args: ["/usr/local/bin/pi"] })),
		createVisibleTaskDir: vi.fn(() => ({
			taskDir: "/tmp/pi-visible-test",
			taskFile: "/tmp/pi-visible-test/task.txt",
			sessionFile: "/tmp/pi-visible-test/session.jsonl",
			launchScript: "/tmp/pi-visible-test/launch.sh",
		})),
		injectParentSession: vi.fn(),
		makeFallbackOnceSessionPath: actual.makeFallbackOnceSessionPath,
	};
});

const { safeCleanupMock, createSafeCleanupMock } = vi.hoisted(() => ({
	safeCleanupMock: vi.fn(() => Promise.resolve()),
	createSafeCleanupMock: vi.fn((_opts: unknown) => null as any),
}));
vi.mock("../visible-cleanup", () => ({
	createSafeCleanup: (opts: any) => {
		createSafeCleanupMock(opts);
		return safeCleanupMock;
	},
	runCleanup: (p: Promise<void>) => p.catch(() => {}),
}));

const { backendMock, termDetect } = vi.hoisted(() => {
	const backend = {
		splitPane: vi.fn(() => "%42"),
		killPane: vi.fn(),
		isPaneAlive: vi.fn(() => true),
	};
	let detect: string | null = "tmux";
	return {
		backendMock: backend,
		termDetect: {
			set: (v: string | null) => { detect = v; },
			get: () => detect,
		},
	};
});

vi.mock("../term-backend", () => ({
	detectTerminal: () => termDetect.get(),
	getBackend: () => backendMock,
}));

const { fsMock } = vi.hoisted(() => ({
	fsMock: {
		existsSync: vi.fn(() => false),
		readFileSync: vi.fn(() => ""),
		writeFileSync: vi.fn(),
		rmSync: vi.fn(),
	},
}));

vi.mock("node:fs", async (importOriginal) => {
	const actual = await importOriginal() as any;
	return { ...actual, ...fsMock };
});

import { spawnVisible } from "../subagent-spawn-visible";

const STALL_MS = 300_000; // 与 DEFAULT_SUBAGENT_STALL_MS 同值

/** message 行 toolCall 块（visible jsonl 喂入形态） */
const toolCallLine = (id: string, timeoutSec?: number): string =>
	JSON.stringify({
		type: "message",
		message: {
			role: "assistant",
			content: [{ type: "toolCall", id, name: "bash", arguments: timeoutSec === undefined ? {} : { timeout: timeoutSec } }],
		},
	}) + "\n";

/** message 行 toolResult 块 */
const toolResultLine = (id: string): string =>
	JSON.stringify({
		type: "message",
		message: { role: "toolResult", toolCallId: id },
	}) + "\n";

describe("spawnVisible 看门狗停滞判定（fake timers，pollInterval=2s）", () => {
	beforeEach(() => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		termDetect.set("tmux");
		backendMock.splitPane.mockReturnValue("%42");
		backendMock.isPaneAlive.mockReturnValue(true);
		backendMock.killPane.mockClear();
		safeCleanupMock.mockClear();
		createSafeCleanupMock.mockClear();
		fsMock.existsSync.mockReturnValue(false);
		fsMock.readFileSync.mockReturnValue("");
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	it("message 行 toolCall 块 → 豁免：在途 bash timeout=900 静默 400s 不判死", async () => {
		fsMock.existsSync.mockReturnValue(true);
		fsMock.readFileSync.mockReturnValue(toolCallLine("t1", 900));

		const resultPromise = spawnVisible("task", "/cwd", "/tmp/prompt.md", { tools: ["read"] }, undefined, undefined, undefined, undefined, undefined, undefined, undefined, STALL_MS);
		let settled = false;
		void resultPromise.then(() => { settled = true; });

		// tick at 2s 喂入：硬死线 = 2s+900s；保护窗 = +300s 宽限 → 1202s ≫ 400s
		await vi.advanceTimersByTimeAsync(400_000);

		expect(settled).toBe(false); // 400s 静默 > 300s stallMs，但豁免 → 不判死
		expect(backendMock.killPane).not.toHaveBeenCalled();
	});

	it("toolResult 行 → 清除：toolCall+toolResult 同轮喂入后，静默 stallMs 即恢复常规判死", async () => {
		fsMock.existsSync.mockReturnValue(true);
		// 同轮 start + end：条目立即清除（若未清除，豁免窗到 1202s，此处不会死）
		fsMock.readFileSync.mockReturnValue(toolCallLine("t1", 900) + toolResultLine("t1"));

		const resultPromise = spawnVisible("task", "/cwd", "/tmp/prompt.md", { tools: ["read"] }, undefined, undefined, undefined, undefined, undefined, undefined, undefined, STALL_MS);

		await vi.advanceTimersByTimeAsync(305_000); // tick at 304s：silent=302s > 300s → 判死

		const result = await resultPromise;
		expect(result.stalled).toBe(true);
		expect(result.timedOut).toBe(true);
		expect(result.output).toContain("(stalled");
		// end 同步清 descs：文案无在途段
		expect(result.output).not.toContain("in-flight");
	});

	it("停滞判死文案附在途上下文：无 timeout 工具（no timeout 形态）+ stalled/timedOut 双置位", async () => {
		fsMock.existsSync.mockReturnValue(true);
		fsMock.readFileSync.mockReturnValue(toolCallLine("t1")); // 无 timeout → 不豁免

		const resultPromise = spawnVisible("task", "/cwd", "/tmp/prompt.md", { tools: ["read"] }, undefined, undefined, undefined, undefined, undefined, undefined, undefined, STALL_MS);

		await vi.advanceTimersByTimeAsync(305_000); // tick at 304s：silent=302s > 300s → 判死

		const result = await resultPromise;
		expect(result.stalled).toBe(true);
		expect(result.timedOut).toBe(true);
		expect(result.output).toContain("(stalled, no output for 5 min");
		expect(result.output).toContain("in-flight: bash timeout=(no timeout)");
	});

	it("停滞路径经 safeCleanup(true) 有序清理（入口调用断言；顺序契约由 visible-cleanup*.test.ts 保证）", async () => {
		fsMock.existsSync.mockReturnValue(true);
		fsMock.readFileSync.mockReturnValue(toolCallLine("t1")); // 无 timeout

		const resultPromise = spawnVisible("task", "/cwd", "/tmp/prompt.md", { tools: ["read"] }, undefined, undefined, undefined, undefined, undefined, undefined, undefined, STALL_MS);
		await vi.advanceTimersByTimeAsync(305_000);

		const result = await resultPromise;
		expect(result.stalled).toBe(true);
		// 被杀路径：safeCleanup(kill=true)（内部 killPane → 死透确认 → beforeRemove → rmSync）
		expect(safeCleanupMock).toHaveBeenCalledWith(true);
		expect(createSafeCleanupMock).toHaveBeenCalledWith(expect.objectContaining({
			taskDir: "/tmp/pi-visible-test",
			paneId: "%42",
		}));
	});

	it("墙钟兜底先行：在途豁免跨墙钟 wallTimer 先杀，timedOut 不置 stalled（无配对 toolResult 的在途项随墙钟路径 clearAll 兜底）", async () => {
		fsMock.existsSync.mockReturnValue(true);
		fsMock.readFileSync.mockReturnValue(toolCallLine("t1", 900)); // 保护窗 1202s 跨墙钟

		const resultPromise = spawnVisible("task", "/cwd", "/tmp/prompt.md", { tools: ["read"] }, undefined, undefined, 10_000, undefined, undefined, undefined, undefined, STALL_MS);
		await vi.advanceTimersByTimeAsync(11_000);

		const result = await resultPromise;
		expect(result.timedOut).toBe(true);
		expect(result.stalled).toBeUndefined(); // 墙钟路径不置 stalled
		expect(result.output).toContain("(timed out)");
		expect(result.output).not.toContain("(stalled");
		expect(safeCleanupMock).toHaveBeenCalledWith(true);
	});
});
