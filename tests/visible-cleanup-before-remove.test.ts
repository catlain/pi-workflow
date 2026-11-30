/**
 * 测试 visible-cleanup.ts 的 beforeRemove 前置回调（D3 注入时机）— 独立成文件避免主测试文件超行
 *
 * 顺序契约：回调在死透确认 / 树杀兜底之后、rmSync 之前（kill=true 与 kill=false 两路径）；
 * 降级链（proc.pid 缺失，无死透确认动作）SHALL NOT 触发回调。
 * proc-guard 全 mock，不触碰真实进程与文件。
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("node:fs", () => ({
	rmSync: vi.fn(),
	existsSync: vi.fn(() => false),
	readFileSync: vi.fn(() => { throw new Error("no fs in cleanup test"); }),
}));

vi.mock("../proc-guard", () => ({
	readProcPid: vi.fn(() => ({ shellPid: 111, winpid: 222 })),
	resolvePlatformPid: vi.fn(() => 222),
	waitForPidExit: vi.fn(() => Promise.resolve(true)),
	killTree: vi.fn(),
}));

import * as fs from "node:fs";
import { waitForPidExit, killTree, resolvePlatformPid } from "../proc-guard";
import { createSafeCleanup } from "../visible-cleanup";
import type { TermBackend } from "../term-backend";

const fsMock = vi.mocked(fs);
const mockedWait = vi.mocked(waitForPidExit);
const mockedKillTree = vi.mocked(killTree);
const mockedResolve = vi.mocked(resolvePlatformPid);

const makeBackend = (calls: string[]) => ({
	splitPane: vi.fn(() => "%1"),
	killPane: vi.fn((id: string) => { calls.push(`killPane:${id}`); }),
	isPaneAlive: vi.fn(() => true),
}) as unknown as TermBackend;

const makeCalls = () => [] as string[];

// 回调统一记入 calls，与 killPane/killTree/rmSync 同轴断言顺序
const withBeforeRemove = (calls: string[]) =>
	vi.fn(() => { calls.push("beforeRemove"); });

describe("createSafeCleanup — beforeRemove 前置回调（D3 注入时机）", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockedWait.mockReturnValue(Promise.resolve(true));
		mockedResolve.mockReturnValue(222);
	});

	it("kill=true 死透：回调在死透确认之后、rmSync 之前", async () => {
		const calls = makeCalls();
		const backend = makeBackend(calls);
		mockedWait.mockImplementation(async () => { calls.push("confirmed-dead"); return true; });
		fsMock.rmSync.mockImplementation(() => calls.push("rmSync"));

		const beforeRemove = withBeforeRemove(calls);
		const safeCleanup = createSafeCleanup({ taskDir: "/tmp/pi-visible-x", paneId: "%42", backend, beforeRemove });
		await safeCleanup(true);

		expect(calls).toEqual(["killPane:%42", "confirmed-dead", "beforeRemove", "rmSync"]);
		expect(beforeRemove).toHaveBeenCalledTimes(1);
	});

	it("kill=true 未死透树杀兜底：回调在 killTree 之后、rmSync 之前", async () => {
		const calls = makeCalls();
		const backend = makeBackend(calls);
		mockedWait.mockResolvedValue(false);
		mockedKillTree.mockImplementation(() => calls.push("killTree"));
		fsMock.rmSync.mockImplementation(() => calls.push("rmSync"));

		const beforeRemove = withBeforeRemove(calls);
		const safeCleanup = createSafeCleanup({ taskDir: "/tmp/pi-visible-x", paneId: "%42", backend, beforeRemove });
		await safeCleanup(true);

		expect(calls).toEqual(["killPane:%42", "killTree", "beforeRemove", "rmSync"]);
	});

	it("kill=false 死透：回调在死透确认之后、rmSync 之前（不触发 killPane）", async () => {
		const calls = makeCalls();
		const backend = makeBackend(calls);
		fsMock.rmSync.mockImplementation(() => calls.push("rmSync"));

		const beforeRemove = withBeforeRemove(calls);
		const safeCleanup = createSafeCleanup({ taskDir: "/tmp/pi-visible-x", paneId: "%42", backend, beforeRemove });
		await safeCleanup(false);

		expect(calls).toEqual(["beforeRemove", "rmSync"]);
	});

	it("kill=false 未死透树杀兜底：回调同样在 killTree 之后、rmSync 之前", async () => {
		const calls = makeCalls();
		const backend = makeBackend(calls);
		mockedWait.mockResolvedValue(false);
		mockedKillTree.mockImplementation(() => calls.push("killTree"));
		fsMock.rmSync.mockImplementation(() => calls.push("rmSync"));

		const beforeRemove = withBeforeRemove(calls);
		const safeCleanup = createSafeCleanup({ taskDir: "/tmp/pi-visible-x", paneId: "%42", backend, beforeRemove });
		await safeCleanup(false);

		expect(calls).toEqual(["killTree", "beforeRemove", "rmSync"]);
	});

	it("降级链（kill=true）：无死透确认动作，SHALL NOT 触发回调", async () => {
		const calls = makeCalls();
		const backend = makeBackend(calls);
		mockedResolve.mockReturnValue(null);
		fsMock.rmSync.mockImplementation(() => calls.push("rmSync"));

		const beforeRemove = withBeforeRemove(calls);
		const safeCleanup = createSafeCleanup({ taskDir: "/tmp/pi-visible-x", paneId: "%42", backend, beforeRemove });
		vi.useFakeTimers();
		const pending = safeCleanup(true);
		await vi.advanceTimersByTimeAsync(10_000);
		await pending;
		expect(calls).toEqual(["killPane:%42", "rmSync"]);
		expect(beforeRemove).not.toHaveBeenCalled();
		vi.useRealTimers();
	});

	it("降级链（kill=false）：SHALL NOT 触发回调", async () => {
		const calls = makeCalls();
		const backend = makeBackend(calls);
		mockedResolve.mockReturnValue(null);
		fsMock.rmSync.mockImplementation(() => calls.push("rmSync"));

		const beforeRemove = withBeforeRemove(calls);
		const safeCleanup = createSafeCleanup({ taskDir: "/tmp/pi-visible-x", paneId: "%42", backend, beforeRemove });
		vi.useFakeTimers();
		const pending = safeCleanup(false);
		await vi.advanceTimersByTimeAsync(10_000);
		await pending;
		expect(calls).toEqual(["rmSync"]);
		expect(beforeRemove).not.toHaveBeenCalled();
		vi.useRealTimers();
	});

	it("异步回调（Promise）await 完成后才 rmSync", async () => {
		const calls = makeCalls();
		const backend = makeBackend(calls);
		fsMock.rmSync.mockImplementation(() => calls.push("rmSync"));
		let released = false;
		const beforeRemove = vi.fn(async () => {
			await new Promise<void>((r) => setTimeout(r, 50));
			calls.push("beforeRemove");
			released = true;
		});

		const safeCleanup = createSafeCleanup({ taskDir: "/tmp/pi-visible-x", paneId: "%42", backend, beforeRemove });
		vi.useFakeTimers();
		const pending = safeCleanup(false);
		expect(released).toBe(false);
		await vi.advanceTimersByTimeAsync(50);
		await pending;
		expect(calls).toEqual(["beforeRemove", "rmSync"]);
		vi.useRealTimers();
	});

	it("回调抛错不阻塞 rmSync（清理流程不被注入异常中断）", async () => {
		const calls = makeCalls();
		const backend = makeBackend(calls);
		fsMock.rmSync.mockImplementation(() => calls.push("rmSync"));
		const beforeRemove = vi.fn(() => { calls.push("beforeRemove"); throw new Error("inject failed"); });

		const safeCleanup = createSafeCleanup({ taskDir: "/tmp/pi-visible-x", paneId: "%42", backend, beforeRemove });
		await expect(safeCleanup(false)).resolves.toBeUndefined();
		expect(calls).toEqual(["beforeRemove", "rmSync"]);
	});
});
