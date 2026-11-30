/**
 * 测试 spawnOnce close 分支的 jsonl 交叉校验（spec: subagent-spawn-runtime「once 模式系统性失败 jsonl 交叉校验」，D4）
 *
 * 法2 缺口：once 后台模式下子进程加载崩溃经 bash 包装后 exitCode 报 0 且 stderr 为空，
 * F1 的 exitCode/stderr 判定失效，仍呈现 (no output) 假成功。修复把 visible 模式的 jsonl 信号源
 * 接入 once：空占位形态下先等 JSONL_CROSS_CHECK_DELAY_MS（孤儿进程 jsonl 尾刷容忍窗），
 * 再直读 spawn 已知的 --session 路径（主路径 = subsessions 落点，回退 = Temp 临时文件）
 * 判定终结形态，异常则注入 error 归系统性失败档；slug 目录推导搜索已退役。
 *
 * 隔离：spawn 与 injectParentSession 走 mock；checkSessionJsonlTermination 走真实实现读临时文件
 * ——close 分支判定逻辑、已知路径直读定位与真实信号函数一起被覆盖。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { EventEmitter } from "node:events";

vi.mock("../subagent-utils", () => ({
	getPiCommand: vi.fn(() => ({ command: "node", args: ["/usr/local/bin/pi"] })),
	injectParentSession: vi.fn(),
}));

let mockProc: any;
vi.mock("node:child_process", async (importOriginal) => {
	const actual = await importOriginal() as any;
	return {
		...actual,
		spawn: vi.fn(() => mockProc),
	};
});

import { spawnOnce, JSONL_CROSS_CHECK_DELAY_MS } from "../subagent-spawn-once";
import { isSystemicSubagentFailure, isSubagentSuccess } from "../utils";

const CWD = "/cwd";
const SOURCE = "once 模式信号源=jsonl 交叉校验";

function createMockProcess() {
	const proc = new EventEmitter() as any;
	proc.stdout = new EventEmitter();
	proc.stderr = new EventEmitter();
	proc.kill = vi.fn();
	proc.killed = false;
	return proc;
}

/** spawnOnce 第 11 参 = spawn 已知的 --session 路径（D4 直读定位） */
function startOnce(sessionFilePath?: string, signal?: AbortSignal) {
	return spawnOnce(
		"task", CWD, "/tmp/prompt.md", { tools: ["read"] },
		signal, undefined, undefined, undefined, undefined, undefined, sessionFilePath,
	);
}

function emitSessionEvent(id: string) {
	mockProc.stdout.emit("data", Buffer.from(`{"type":"session","version":1,"id":"${id}"}\n`));
}

async function emitCloseAndSettle(code: number) {
	mockProc.emit("close", code);
	await vi.advanceTimersByTimeAsync(JSONL_CROSS_CHECK_DELAY_MS);
}

/** 在 dir 下写真实 session.jsonl：header + 可选 message 事件（checkSessionJsonlTermination 真实读取） */
function writeSessionFile(id: string, withMessage: boolean, dir: string): string {
	const lines = [`{"type":"session","version":1,"id":"${id}"}`];
	if (withMessage) {
		lines.push('{"type":"message","message":{"role":"assistant","content":[{"type":"text","text":"hi"}]}}');
	}
	const file = path.join(dir, `${id}.jsonl`);
	fs.writeFileSync(file, lines.join("\n") + "\n", "utf-8");
	return file;
}

describe("spawnOnce — jsonl 交叉校验直读已知 --session 路径（D4）", () => {
	let tmpDir: string;
	let tmpFallbackDir: string;

	beforeEach(() => {
		vi.useFakeTimers();
		mockProc = createMockProcess();
		tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "piwf-xcheck-"));
		tmpFallbackDir = fs.mkdtempSync(path.join(os.tmpdir(), "piwf-xcheck-temp-"));
	});
	afterEach(() => {
		vi.useRealTimers();
		fs.rmSync(tmpDir, { recursive: true, force: true });
		fs.rmSync(tmpFallbackDir, { recursive: true, force: true });
	});

	it("① 空占位+无 session 事件：注入 error 含来源与 stdout 无 session 事件，归系统性失败（分支优先于读文件）", async () => {
		const missingPath = path.join(tmpDir, "sess-nope.jsonl"); // 不存在——若先读文件会误报「缺失」
		const resultPromise = startOnce(missingPath);
		mockProc.stdout.emit("data", Buffer.from("(no output)\n"));
		await emitCloseAndSettle(0);
		const result = await resultPromise;

		expect(result.error).toContain(SOURCE);
		expect(result.error).toContain("stdout 无 session 事件");
		expect(result.error).toContain("exitCode=0");
		expect(result.error).toContain("stderr 空");
		expect(result.error).not.toContain("缺失");
		expect(isSystemicSubagentFailure(result)).toBe(true);
	});

	it("①' stderr 非空时在 error 中标注（区分真报错与静默假退出）", async () => {
		const resultPromise = startOnce(path.join(tmpDir, "x.jsonl"));
		mockProc.stderr.emit("data", Buffer.from("boom\n"));
		await emitCloseAndSettle(0);
		const result = await resultPromise;

		expect(result.error).toContain("stderr 非空");
	});

	it("② 已知路径 jsonl 存在且含 message 事件：不误伤（error 空、session 正常终结）", async () => {
		const knownPath = writeSessionFile("sess-ok", true, tmpDir);
		const resultPromise = startOnce(knownPath);
		emitSessionEvent("sess-ok");
		await emitCloseAndSettle(0);
		const result = await resultPromise;

		expect(result.error).toBeUndefined();
		expect(result.exitCode).toBe(0);
		expect(result.subSessionId).toBe("sess-ok");
		expect(isSubagentSuccess(result)).toBe(true);
	});

	it("③ 已知路径 jsonl 无 message 事件：注入 error 含 sessionId，归系统性失败", async () => {
		const knownPath = writeSessionFile("sess-empty", false, tmpDir);
		const resultPromise = startOnce(knownPath);
		emitSessionEvent("sess-empty");
		await emitCloseAndSettle(0);
		const result = await resultPromise;

		expect(result.error).toContain(SOURCE);
		expect(result.error).toContain("sess-empty");
		expect(result.error).toContain("无 message 事件");
		expect(isSystemicSubagentFailure(result)).toBe(true);
	});

	it("③' 有 session 事件但已知路径文件缺失：注入 error 含 sessionId 与「缺失」，归系统性失败", async () => {
		const missingPath = path.join(tmpDir, "sess-lost.jsonl");
		const resultPromise = startOnce(missingPath);
		emitSessionEvent("sess-lost");
		await emitCloseAndSettle(0);
		const result = await resultPromise;

		expect(result.error).toContain(SOURCE);
		expect(result.error).toContain("sess-lost");
		expect(result.error).toContain("缺失");
		expect(isSystemicSubagentFailure(result)).toBe(true);
	});

	it("④ 回退路径（--session 指 Temp）：直读该 Temp 路径，语义不变（正常文件不误判缺失）", async () => {
		// 回退落点是 Temp 临时文件，不在 sessions/subsessions 树内；若实现仍走 slug 目录搜索
		// 会定位不到 sess-fallback → 误报缺失。直读已知路径则判定正常。
		const tempPath = writeSessionFile("sess-fallback", true, tmpFallbackDir);
		const resultPromise = startOnce(tempPath);
		emitSessionEvent("sess-fallback");
		await emitCloseAndSettle(0);
		const result = await resultPromise;

		expect(result.error).toBeUndefined();
		expect(result.subSessionId).toBe("sess-fallback");
	});

	it("④' 回退路径下无 message 事件：判定语义与主路径一致（注入 error 归系统性失败）", async () => {
		const tempPath = writeSessionFile("sess-fb-empty", false, tmpFallbackDir);
		const resultPromise = startOnce(tempPath);
		emitSessionEvent("sess-fb-empty");
		await emitCloseAndSettle(0);
		const result = await resultPromise;

		expect(result.error).toContain("无 message 事件");
		expect(isSystemicSubagentFailure(result)).toBe(true);
	});

	it("正常路径（有文本输出）维持现状零变化", async () => {
		const knownPath = writeSessionFile("sess-ok", true, tmpDir);
		const resultPromise = startOnce(knownPath);
		emitSessionEvent("sess-ok");
		mockProc.stdout.emit(
			"data",
			Buffer.from('{"type":"message_end","message":{"role":"assistant","content":[{"type":"text","text":"解析 5 个文件"}]}}\n'),
		);
		await emitCloseAndSettle(0);
		const result = await resultPromise;

		expect(result.error).toBeUndefined();
		expect(result.output).toContain("解析 5 个文件");
	});

	it("正文含 (no output) 字面量（有 session 事件）不触发注入", async () => {
		const knownPath = writeSessionFile("sess-lit", true, tmpDir);
		const resultPromise = startOnce(knownPath);
		emitSessionEvent("sess-lit");
		mockProc.stdout.emit(
			"data",
			Buffer.from('{"type":"message_end","message":{"role":"assistant","content":[{"type":"text","text":"(no output) 是字面量"}]}}\n'),
		);
		await emitCloseAndSettle(0);
		const result = await resultPromise;

		expect(result.error).toBeUndefined();
	});

	it("容忍窗：close 后等 JSONL_CROSS_CHECK_DELAY_MS 才 resolve（jsonl 尾刷窗口）", async () => {
		const knownPath = writeSessionFile("sess-timing", true, tmpDir);
		const resultPromise = startOnce(knownPath);
		emitSessionEvent("sess-timing");
		mockProc.emit("close", 0);

		let settled = false;
		void resultPromise.then(() => { settled = true; });
		await vi.advanceTimersByTimeAsync(JSONL_CROSS_CHECK_DELAY_MS - 1);
		expect(settled).toBe(false);
		await vi.advanceTimersByTimeAsync(1);
		expect(await resultPromise).toBeDefined();
	});

	it("等待窗内被 abort 先行 resolve → 结果取 abort，交叉校验不覆盖", async () => {
		const knownPath = writeSessionFile("sess-abort", true, tmpDir);
		const controller = new AbortController();
		const resultPromise = startOnce(knownPath, controller.signal);
		emitSessionEvent("sess-abort");
		mockProc.emit("close", 0);

		controller.abort();
		await vi.advanceTimersByTimeAsync(JSONL_CROSS_CHECK_DELAY_MS);
		const result = await resultPromise;

		expect(result.stderr).toContain("aborted");
		expect(result.error).toBeUndefined();
	});

	it("barrel 导出防回归：crossCheckOnceSessionJsonl 显式列名导出在位（签名随 D4 变化）", async () => {
		const barrel = await import("../index");
		expect(typeof barrel.crossCheckOnceSessionJsonl).toBe("function");
		// 新签名直读已知路径：传真实临时文件，capturedSessionId 缺失仍优先判 stdout 无事件
		const knownPath = writeSessionFile("sess-sig", true, tmpDir);
		expect(barrel.crossCheckOnceSessionJsonl(knownPath, undefined, 0, "")).toContain("stdout 无 session 事件");
		expect(barrel.crossCheckOnceSessionJsonl(undefined, "sess-sig", 0, "")).toContain("已知 --session 路径缺失");
	});
});
