/**
 * 测试 visible 降级 spawnOnce 路径透传 stallMs（任务书 4.3「降级 spawnOnce 路径
 * 透传 stallMs 断言」）— 独立成文件避免 subagent-stall-watch-visible.test.ts 超 200 行
 * （同 visible-cleanup-before-remove.test.ts 先例）。
 *
 * 覆盖：detectTerminal=null 降级 / splitPane 抛错降级，两条降级链行为不变
 * （fallback 结果透传）+ spawnOnce 尾参（第 12 参）收到 stallMs 具体值。
 * undefined 透传形态既有断言见 subagent-spawn-visible-subsession.test.ts。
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

const { safeCleanupMock } = vi.hoisted(() => ({
	safeCleanupMock: vi.fn(() => Promise.resolve()),
}));
vi.mock("../visible-cleanup", () => ({
	createSafeCleanup: vi.fn(() => safeCleanupMock),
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
import { spawnOnce } from "../subagent-spawn-once";

describe("visible 降级 spawnOnce 路径透传 stallMs（D2 端到端）", () => {
	beforeEach(() => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		termDetect.set("tmux");
		backendMock.splitPane.mockReturnValue("%42");
		backendMock.isPaneAlive.mockReturnValue(true);
		safeCleanupMock.mockClear();
		fsMock.existsSync.mockReturnValue(false);
		fsMock.readFileSync.mockReturnValue("");
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	it("终端不可用（detectTerminal=null）降级：spawnOnce 尾参收到 stallMs 具体值", async () => {
		termDetect.set(null);
		const result = await spawnVisible("task", "/cwd", "/tmp/prompt.md", { tools: ["read"] }, undefined, undefined, undefined, undefined, undefined, undefined, undefined, 45_000);
		expect(result.output).toBe("fallback"); // 降级链行为不变：结果透传
		expect((spawnOnce as any).mock.calls[0][11]).toBe(45_000); // 第 12 参 = stallMs
	});

	it("splitPane 抛错降级：spawnOnce 尾参同样收到 stallMs 具体值", async () => {
		backendMock.splitPane.mockImplementation(() => { throw new Error("split failed"); });
		const result = await spawnVisible("task", "/cwd", "/tmp/prompt.md", { tools: ["read"] }, undefined, undefined, undefined, undefined, undefined, undefined, undefined, 45_000);
		expect(result.exitCode).toBe(0);
		expect((spawnOnce as any).mock.calls[0][11]).toBe(45_000);
	});
});
