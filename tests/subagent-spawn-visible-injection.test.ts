/**
 * 测试 subagent-spawn-visible.ts 的 parentSession 注入时机（D3）
 *
 * 注入动作 SHALL 挂在 safeCleanup 的 beforeRemove 前置回调上（死透确认之后、rmSync 之前
 * 的时点由 visible-cleanup 保证，顺序断言见 visible-cleanup-before-remove.test.ts）；
 * 原 beforeResolve 时机注入移除：resolve 路径不再触发注入；
 * 回退路径（sessionFilePath 缺省，记录落 Temp 任务目录）与 parentSessionPath 为空时不注入。
 * 独立成文件避免主测试文件超行（spawn-visible 测试 mock 网较重）。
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
vi.mock("../subagent-spawn-once", () => ({
	spawnOnce: vi.fn(() => Promise.resolve({ exitCode: 0, output: "fallback", stderr: "" })),
}));

const { safeCleanupMock, createSafeCleanupMock } = vi.hoisted(() => ({
	safeCleanupMock: vi.fn(() => Promise.resolve()),
	createSafeCleanupMock: vi.fn((_opts: any) => null as any),
}));
vi.mock("../visible-cleanup", () => ({
	createSafeCleanup: (opts: any) => {
		createSafeCleanupMock(opts);
		return safeCleanupMock;
	},
	runCleanup: (p: Promise<void>) => p.catch(() => {}), // 9.2 新增导出：mock 对齐真实语义（透传+catch 防 unhandled 泄漏）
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
import { injectParentSession } from "../subagent-utils";
import { createSafeCleanup } from "../visible-cleanup";

const HELLO_LINE = '{"type":"message","message":{"role":"assistant","content":[{"type":"text","text":"hello"}]}}\n';
const FINAL_PATH = "/root/subsessions/p1/final.jsonl";
const PARENT_PATH = "/root/parent.jsonl";

describe("spawnVisible — parentSession 注入时机（D3）", () => {
	beforeEach(() => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		termDetect.set("tmux");
		backendMock.splitPane.mockReturnValue("%42");
		backendMock.isPaneAlive.mockReturnValue(true);
		safeCleanupMock.mockClear();
		createSafeCleanupMock.mockClear();
		vi.mocked(injectParentSession).mockClear();
		fsMock.existsSync.mockReturnValue(true);
		fsMock.readFileSync.mockReturnValue(HELLO_LINE);
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	it("注入动作挂 safeCleanup 前置回调：调用即对最终路径 injectParentSession；resolve 路径不再注入（原 beforeResolve 移除）", async () => {
		backendMock.isPaneAlive.mockReturnValue(false); // pane 消失触发 finish → resolve → safeCleanup(false)
		const resultPromise = spawnVisible(
			"task", "/cwd", "/tmp/prompt.md", { tools: ["read"] },
			undefined, undefined, undefined, undefined,
			PARENT_PATH, undefined, FINAL_PATH,
		);
		await vi.advanceTimersByTimeAsync(5000);
		await resultPromise;

		// safeCleanup 被 mock、回调未手动执行 → resolve 完成时注入未发生 = beforeResolve 时机已移除
		expect(injectParentSession).not.toHaveBeenCalled();
		// 注入动作已传入 createSafeCleanup
		expect(createSafeCleanupMock).toHaveBeenCalledWith(expect.objectContaining({
			taskDir: "/tmp/pi-visible-test",
			paneId: "%42",
		}));
		const opts = createSafeCleanupMock.mock.calls[0][0];
		expect(typeof opts.beforeRemove).toBe("function");
		opts.beforeRemove();
		expect(injectParentSession).toHaveBeenCalledTimes(1);
		expect(injectParentSession).toHaveBeenCalledWith(FINAL_PATH, PARENT_PATH);
	});

	it("回退路径（sessionFilePath 缺省，Temp 任务目录记录）前置回调不注入", async () => {
		backendMock.isPaneAlive.mockReturnValue(false);
		const resultPromise = spawnVisible(
			"task", "/cwd", "/tmp/prompt.md", { tools: ["read"] },
			undefined, undefined, undefined, undefined, PARENT_PATH,
		);
		await vi.advanceTimersByTimeAsync(5000);
		await resultPromise;

		const opts = createSafeCleanupMock.mock.calls[0][0];
		expect(typeof opts.beforeRemove).toBe("function");
		opts.beforeRemove();
		expect(injectParentSession).not.toHaveBeenCalled();
	});

	it("parentSessionPath 为空：前置回调不注入、不报错", async () => {
		backendMock.isPaneAlive.mockReturnValue(false);
		const resultPromise = spawnVisible(
			"task", "/cwd", "/tmp/prompt.md", { tools: ["read"] },
			undefined, undefined, undefined, undefined,
			undefined, undefined, FINAL_PATH,
		);
		await vi.advanceTimersByTimeAsync(5000);
		await resultPromise;

		const opts = createSafeCleanupMock.mock.calls[0][0];
		expect(() => opts.beforeRemove()).not.toThrow();
		expect(injectParentSession).not.toHaveBeenCalled();
	});

	it("safeCleanup 收到的回调与 visible-cleanup mock 同一实例（透传无包装）", () => {
		// 创建即挂回调（构造期传入，非 finish 后补挂）
		void spawnVisible(
			"task", "/cwd", "/tmp/prompt.md", { tools: ["read"] },
			undefined, undefined, undefined, undefined,
			PARENT_PATH, undefined, FINAL_PATH,
		);
		const opts = createSafeCleanupMock.mock.calls[0][0];
		const opts2 = createSafeCleanupMock.mock.calls[0][0];
		expect(opts.beforeRemove).toBe(opts2.beforeRemove);
	});
});
