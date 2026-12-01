/**
 * 测试 subagent.ts：子会话记录路径解析（subagent-session-retention 节 2）
 *
 * 主路径：parentSessionPath 有值 → 读父记录首行 header.id 作目录名，两模式收到
 * <sessionRoot>/<父id>/<YYYYMMDD-HHmmss>-<agent>-<4位随机>.jsonl（9.1 修订：不从文件名尾段提取，
 * fixture 必须是带真实首行的临时文件，见 parent-session-fixture）
 * 回退（D1，唯一触发条件）：parentSessionPath 为空 → visible 收到 undefined（任务目录内
 * session.jsonl）、once 收到 Temp 下 pi-subsession- 前缀路径；均不落 sessions 根、spawn 不阻塞
 * 父记录读取失败（文件缺失/无换行/无 id）→ 直接抛出，不兑底回退（9.1：fail-fast）
 *
 * mock 风格同 subagent-api.test.ts；spawn 层参数断言在 subagent-spawn-once/visible.test.ts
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

import { loadAgentDef, getEffectiveConfig } from "@pi-atelier/shared-utils";
import { spawnOnce } from "../subagent-spawn-once";
import { spawnVisible } from "../subagent-spawn-visible";
import { runSubagent, setSessionFileResolver } from "../subagent";
import { writeParentSessionFile, cleanupParentSessionFile } from "./parent-session-fixture";

const PARENT_ID = "abcdef12-3456-7890-abcd-ef0123456789";
/** 每用例新建：真实临时文件，首行 header.id = PARENT_ID（9.1：父会话 id 从父记录首行读取） */
let parentSessionPath: string;
const FILE_NAME_RE = /^\d{8}-\d{6}-pv-executor-[0-9a-f]{4}\.jsonl$/;

const agentOk = () => {
	(loadAgentDef as ReturnType<typeof vi.fn>).mockReturnValue({
		name: "pv-executor",
		tools: ["read"],
		systemPrompt: "You are a test agent",
	});
};
const asFn = (f: unknown) => f as ReturnType<typeof vi.fn>;

describe("runSubagent 子会话记录路径（subsessions 落点，节 2）", () => {
	let tmpRoot: string;

	beforeEach(() => {
		vi.clearAllMocks();
		agentOk();
		// sessionRoot 指向测试临时目录：真实 ~/.pi/agent/subsessions/ 零触碰
		tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pi-test-subsessions-"));
		asFn(getEffectiveConfig).mockReturnValue({ config: { sessionRoot: tmpRoot }, sources: {} });
		parentSessionPath = writeParentSessionFile(PARENT_ID);
	});

	afterEach(() => {
		setSessionFileResolver(undefined);
		cleanupParentSessionFile(parentSessionPath);
		fs.rmSync(tmpRoot, { recursive: true, force: true });
		delete process.env.TMUX;
		delete process.env.WEZTERM_PANE;
	});

	it("主路径·once：spawn 收到 <sessionRoot>/<父id>/<时刻>-<agent>-<4位随机>.jsonl，目录被递归创建", async () => {
		asFn(spawnOnce).mockResolvedValue({ exitCode: 0, output: "done", stderr: "" });
		setSessionFileResolver(() => parentSessionPath);

		const result = await runSubagent("pv-executor", "task", "/cwd", undefined, undefined, undefined, undefined, undefined, false);

		expect(result.exitCode).toBe(0);
		const p = asFn(spawnOnce).mock.calls[0][10] as string;
		expect(path.dirname(path.dirname(p))).toBe(tmpRoot);
		expect(path.basename(path.dirname(p))).toBe(PARENT_ID);
		expect(path.basename(p)).toMatch(FILE_NAME_RE);
		expect(fs.existsSync(path.dirname(p))).toBe(true);
	});

	it("主路径·visible：同样传入 subsessions 最终路径且目录被创建", async () => {
		process.env.TMUX = "1";
		asFn(spawnVisible).mockResolvedValue({ exitCode: 0, output: "visible done", stderr: "" });
		setSessionFileResolver(() => parentSessionPath);

		const result = await runSubagent("pv-executor", "task", "/cwd");

		expect(result.exitCode).toBe(0);
		expect(asFn(spawnVisible).mock.calls[0][10]).toBeDefined();
		const p = asFn(spawnVisible).mock.calls[0][10] as string;
		expect(path.dirname(path.dirname(p))).toBe(tmpRoot);
		expect(path.basename(path.dirname(p))).toBe(PARENT_ID);
		expect(path.basename(p)).toMatch(FILE_NAME_RE);
		expect(fs.existsSync(path.dirname(p))).toBe(true);
	});

	it("回退·once：parentSessionPath 为空 → Temp 下 pi-subsession- 前缀路径，spawn 不阻塞、不落 sessions 根", async () => {
		asFn(spawnOnce).mockResolvedValue({ exitCode: 0, output: "done", stderr: "" });
		setSessionFileResolver(() => undefined);

		const result = await runSubagent("pv-executor", "task", "/cwd", undefined, undefined, undefined, undefined, undefined, false);

		expect(result.exitCode).toBe(0);
		const p = asFn(spawnOnce).mock.calls[0][10] as string;
		expect(path.dirname(p)).toBe(os.tmpdir());
		expect(path.basename(p)).toMatch(/^pi-subsession-.+\.jsonl$/);
	});

	it("回退·visible：parentSessionPath 为空 → sessionFilePath undefined（spawnVisible 内部用任务目录内 session.jsonl），不阻塞", async () => {
		process.env.TMUX = "1";
		asFn(spawnVisible).mockResolvedValue({ exitCode: 0, output: "visible done", stderr: "" });
		setSessionFileResolver(() => undefined);

		const result = await runSubagent("pv-executor", "task", "/cwd");

		expect(result.exitCode).toBe(0);
		expect(asFn(spawnVisible).mock.calls[0][10]).toBeUndefined();
	});

	it("父记录读取失败（路径指向缺失文件）→ 直接抛出不兑底（9.1：fail-fast，spawn 不发生）", async () => {
		asFn(spawnOnce).mockResolvedValue({ exitCode: 0, output: "done", stderr: "" });
		setSessionFileResolver(() => "/nonexistent-dir/parent-session.jsonl");

		await expect(
			runSubagent("pv-executor", "task", "/cwd", undefined, undefined, undefined, undefined, undefined, false),
		).rejects.toThrow();
		expect(asFn(spawnOnce)).not.toHaveBeenCalled();
	});

	it("回归：文件名无 UUID 尾段（parent.jsonl）但首行 id 已知 → 目录名取首行 id", async () => {
		const KNOWN_ID = "019dfd71-d2e8-71af-9cb4-e341f5f0fa98";
		asFn(spawnOnce).mockResolvedValue({ exitCode: 0, output: "done", stderr: "" });
		const p = writeParentSessionFile(KNOWN_ID, "parent.jsonl");
		setSessionFileResolver(() => p);

		await runSubagent("pv-executor", "task", "/cwd", undefined, undefined, undefined, undefined, undefined, false);

		expect(path.basename(path.dirname(asFn(spawnOnce).mock.calls[0][10] as string))).toBe(KNOWN_ID);
		cleanupParentSessionFile(p);
	});

	it("回归：文件名尾段 UUID 与首行 id 不同 → 目录名取首行 id（不从文件名提取）", async () => {
		const HEADER_ID = "019dfd71-d2d3-74e9-828b-a6993e2a5f4a";
		asFn(spawnOnce).mockResolvedValue({ exitCode: 0, output: "done", stderr: "" });
		// 文件名尾段用 PARENT_ID、首行 id 用 HEADER_ID：分叉场景（--session 自定义文件名下 pi 自生成 id）
		const p = writeParentSessionFile(HEADER_ID, `20261130-120000_${PARENT_ID}.jsonl`);
		setSessionFileResolver(() => p);

		await runSubagent("pv-executor", "task", "/cwd", undefined, undefined, undefined, undefined, undefined, false);

		expect(path.basename(path.dirname(asFn(spawnOnce).mock.calls[0][10] as string))).toBe(HEADER_ID);
		cleanupParentSessionFile(p);
	});

	it("格式重试：每次 spawn 获得同目录下独立文件名（新时刻+随机段防碰撞）", async () => {
		const constraints = [{ rule: "必须包含 GOOD", validate: (s: string) => (s.includes("GOOD") ? null : "缺少 GOOD") }];
		asFn(spawnOnce).mockResolvedValueOnce({ exitCode: 0, output: "bad", stderr: "" });
		asFn(spawnOnce).mockResolvedValueOnce({ exitCode: 0, output: "GOOD", stderr: "" });
		setSessionFileResolver(() => parentSessionPath);

		await runSubagent("pv-executor", "task", "/cwd", undefined, undefined, undefined, undefined, constraints, false);

		const calls = asFn(spawnOnce).mock.calls;
		expect(calls).toHaveLength(2);
		const files = calls.map((c) => path.basename(c[10] as string));
		const dirs = calls.map((c) => path.basename(path.dirname(c[10] as string)));
		expect(files[0]).toMatch(FILE_NAME_RE);
		expect(files[1]).toMatch(FILE_NAME_RE);
		expect(files[0]).not.toBe(files[1]);
		expect(dirs[0]).toBe(PARENT_ID);
		expect(dirs[1]).toBe(PARENT_ID);
	});
});
