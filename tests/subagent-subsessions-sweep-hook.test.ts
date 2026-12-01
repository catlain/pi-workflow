/**
 * 测试 runSubagent 保留期清扫挂点（subagent-session-retention 节 5.2/5.3）
 *
 * 挂点断言：sweepSubsessions 以 (sessionRoot, sessionRetentionDays × 86_400_000)
 * 在 spawn 之前被调用（visible 与 once 共同路径）；清扫抛错不阻塞 spawn。
 * sweepSubsessions 为 mock、sessionRoot 指向测试临时目录——真实
 * ~/.pi/agent/subsessions/ 零触碰；once 路径经 unset TMUX/WEZTERM_PANE 走 spawnOnce。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

vi.mock("@pi-atelier/shared-utils", () => ({
	loadAgentDef: vi.fn(),
	getEffectiveConfig: vi.fn(() => ({ config: {}, sources: {} })),
}));
vi.mock("../timeout-config", () => ({
	resolveSubagentTimeout: vi.fn(() => 30 * 60 * 1000),
	resolveSubagentStallMs: vi.fn(() => 5 * 60 * 1000),
	DEFAULT_SUBAGENT_TIMEOUT_MS: 30 * 60 * 1000,
	SUBAGENT_TIMEOUT_DEFAULTS: { timeoutMs: 1800000, agentTimeouts: {} },
}));
vi.mock("../intercom-bridge", () => ({
	buildIntercomBridge: vi.fn(() => ({ PI_SUBAGENT_RUN_ID: "run-test" })),
	resolveOrchestratorName: vi.fn(async () => undefined),
	setOrchestratorNameResolver: vi.fn(),
}));
vi.mock("../subagent-utils", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../subagent-utils")>();
	return {
		writeTempPrompt: vi.fn().mockResolvedValue("/tmp/pi-pv-xxx/system-prompt.md"),
		getPiCommand: vi.fn(),
		makeFallbackOnceSessionPath: actual.makeFallbackOnceSessionPath,
	};
});
vi.mock("../subagent-spawn-once", () => ({ spawnOnce: vi.fn() }));
vi.mock("../subagent-spawn-visible", () => ({ spawnVisible: vi.fn() }));
vi.mock("../subsession-sweep", () => ({ sweepSubsessions: vi.fn() }));

import { loadAgentDef, getEffectiveConfig } from "@pi-atelier/shared-utils";
import { spawnOnce } from "../subagent-spawn-once";
import { spawnVisible } from "../subagent-spawn-visible";
import { sweepSubsessions } from "../subsession-sweep";
import { runSubagent, setSessionFileResolver } from "../subagent";
import { writeParentSessionFile, cleanupParentSessionFile } from "./parent-session-fixture";

const asFn = (m: unknown) => m as ReturnType<typeof vi.fn>;
const PARENT_ID = "abcdef12-3456-7890-abcd-ef0123456789";
/** 每用例新建：真实临时文件，首行 header.id = PARENT_ID（9.1：父会话 id 从父记录首行读取） */
let parentSessionPath: string;
const DAY = 24 * 60 * 60 * 1000;

describe("runSubagent 保留期清扫挂点（subsessions sweep，节 5.2/5.3）", () => {
	let sweepRoot: string;
	let errSpy: ReturnType<typeof vi.spyOn>;

	beforeEach(() => {
		vi.clearAllMocks();
		asFn(loadAgentDef).mockReturnValue({
			name: "pv-executor",
			description: "test",
			tools: ["bash"],
			systemPrompt: "you are a test agent. GOOD",
			model: undefined,
		});
		errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		sweepRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pi-test-sweep-hook-"));
		asFn(getEffectiveConfig).mockReturnValue({ config: { sessionRoot: sweepRoot }, sources: {} });
		parentSessionPath = writeParentSessionFile(PARENT_ID);
	});

	afterEach(() => {
		setSessionFileResolver(undefined);
		cleanupParentSessionFile(parentSessionPath);
		vi.restoreAllMocks();
		fs.rmSync(sweepRoot, { recursive: true, force: true });
		delete process.env.TMUX;
		delete process.env.WEZTERM_PANE;
	});

	it("once 模式 spawn 触发清扫：sweepSubsessions 以 (sessionRoot, 14d) 被调用一次（retentionDays 省略取默认）", async () => {
		asFn(spawnOnce).mockResolvedValue({ exitCode: 0, output: "done", stderr: "" });
		setSessionFileResolver(() => parentSessionPath);

		await runSubagent("pv-executor", "task", "/cwd", undefined, undefined, undefined, undefined, undefined, false);

		expect(asFn(sweepSubsessions)).toHaveBeenCalledTimes(1);
		expect(asFn(sweepSubsessions)).toHaveBeenCalledWith(sweepRoot, 14 * DAY);
		expect(asFn(spawnOnce)).toHaveBeenCalledTimes(1); // spawn 照常执行
	});

	it("visible 模式同样触发清扫（共同路径，非单侧挂点）", async () => {
		process.env.TMUX = "1";
		asFn(spawnVisible).mockResolvedValue({ exitCode: 0, output: "visible done", stderr: "" });
		setSessionFileResolver(() => parentSessionPath);

		await runSubagent("pv-executor", "task", "/cwd");

		expect(asFn(sweepSubsessions)).toHaveBeenCalledTimes(1);
		expect(asFn(sweepSubsessions)).toHaveBeenCalledWith(sweepRoot, 14 * DAY);
		expect(asFn(spawnVisible)).toHaveBeenCalledTimes(1);
	});

	it("maxAgeMs 换算：sessionRetentionDays 配置覆盖 3 → sweepSubsessions 收到 3d", async () => {
		asFn(getEffectiveConfig).mockReturnValue({ config: { sessionRoot: sweepRoot, sessionRetentionDays: 3 }, sources: {} });
		asFn(spawnOnce).mockResolvedValue({ exitCode: 0, output: "done", stderr: "" });
		setSessionFileResolver(() => parentSessionPath);

		await runSubagent("pv-executor", "task", "/cwd", undefined, undefined, undefined, undefined, undefined, false);

		expect(asFn(sweepSubsessions)).toHaveBeenCalledWith(sweepRoot, 3 * DAY);
	});

	it("清扫抛错不阻塞 spawn：spawnOnce 仍执行、runSubagent 正常返回、留痕", async () => {
		asFn(sweepSubsessions).mockImplementation(() => { throw new Error("sweep boom"); });
		asFn(spawnOnce).mockResolvedValue({ exitCode: 0, output: "done", stderr: "" });
		setSessionFileResolver(() => parentSessionPath);

		const result = await runSubagent("pv-executor", "task", "/cwd", undefined, undefined, undefined, undefined, undefined, false);

		expect(result.exitCode).toBe(0);
		expect(asFn(spawnOnce)).toHaveBeenCalledTimes(1);
		expect(errSpy).toHaveBeenCalledTimes(1);
		expect(String(errSpy.mock.calls[0][0])).toContain("[subsession-sweep]");
	});
});
