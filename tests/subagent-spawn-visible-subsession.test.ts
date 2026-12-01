/**
 * 测试 subagent-spawn-visible.ts 的 sessionFilePath 透传与降级兜底
 * （subagent-session-retention 节 2 / D2：--session 目标为 subsessions 最终路径）。
 *
 * 全部用例走降级路径（termDetect null）：createVisibleTaskDir 在分屏前被调用，
 * 降级时透传/兜底给 spawnOnce。mock 网最小化，不涉及 pane 轮询（完整分屏链路见 subagent-spawn-visible.test.ts）。
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import * as os from "node:os";
import * as path from "node:path";

// makeFallbackOnceSessionPath 用真实实现（纯函数无 IO）：兜底路径断言才真实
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
vi.mock("../term-backend", () => ({
	detectTerminal: () => null, // 全部用例走降级路径
	getBackend: () => {
		throw new Error("unreachable");
	},
}));

const { fsMock } = vi.hoisted(() => ({
	fsMock: { rmSync: vi.fn() },
}));
vi.mock("node:fs", async (importOriginal) => {
	const actual = await importOriginal() as any;
	return { ...actual, rmSync: fsMock.rmSync };
});

import { spawnVisible } from "../subagent-spawn-visible";
import { spawnOnce } from "../subagent-spawn-once";
import { createVisibleTaskDir } from "../subagent-utils";

const FINAL_PATH = "/root/subsessions/abc/20261130-143025-pv-executor-a1b2.jsonl";

describe("spawnVisible 的 sessionFilePath（subagent-session-retention 节 2）", () => {
	beforeEach(() => {
		(spawnOnce as ReturnType<typeof vi.fn>).mockClear();
		(createVisibleTaskDir as ReturnType<typeof vi.fn>).mockClear();
	});

	it("sessionFilePath 透传到 createVisibleTaskDir（launch.sh 的 --session 由此指向最终路径）", async () => {
		await spawnVisible("task", "/cwd", "/tmp/prompt.md", { tools: ["read"] }, undefined, undefined, undefined, undefined, undefined, undefined, FINAL_PATH);
		expect(createVisibleTaskDir).toHaveBeenCalledWith(
			"task", "/cwd", "/tmp/prompt.md", { tools: ["read"] },
			undefined, undefined, FINAL_PATH,
		);
	});

	it("降级到 spawnOnce：主路径透传 sessionFilePath（记录仍落 subsessions 最终位置）", async () => {
		await spawnVisible("task", "/cwd", "/tmp/prompt.md", { tools: ["read"] }, undefined, undefined, undefined, undefined, undefined, undefined, FINAL_PATH);
		expect(spawnOnce).toHaveBeenCalledWith(
			"task", "/cwd", "/tmp/prompt.md", { tools: ["read"] },
			undefined, undefined, undefined, undefined, undefined, undefined, FINAL_PATH, undefined,
		);
	});

	it("降级到 spawnOnce 且无 sessionFilePath（回退）→ Temp 下 pi-subsession- 前缀路径，不落 sessions 根", async () => {
		await spawnVisible("task", "/cwd", "/tmp/prompt.md", { tools: ["read"] });
		const p = (spawnOnce as ReturnType<typeof vi.fn>).mock.calls[0][10] as string;
		expect(path.dirname(p)).toBe(os.tmpdir());
		expect(path.basename(p)).toMatch(/^pi-subsession-.+\.jsonl$/);
	});
});
