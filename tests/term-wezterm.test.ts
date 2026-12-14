/**
 * term-wezterm 锚点复用专属测试（tasks.md §1.1，测试先行红态）。
 *
 * 目标行为（design D2 行为矩阵）：映射放进程内 Map（%TEMP% 零文件）；锚点用前按
 * `wezterm cli list` 实时列表校验（存在 ∧ 同 window_id ∧ 同 tab_id ∧ ≠ 主 pane），
 * 不合法/无法校验 → 清记录 → 首屏 `--right --pane-id <主pane>`；主 pane 失效 → 忽略
 * 记录但 argv 仍带 <失效id>；无 WEZTERM_PANE → 维持现状 argv；首屏分支不调 cli list。
 *
 * 全 mock child_process（execFileSync + execSync 双挂钩：旧实现探活用 execSync、
 * 新实现按 design 注记统一 execFileSync，测试对两种形态中性）、shell-path（与
 * term-shell-path.test.ts 同范式）、node:fs（记录调用，断言映射文件零操作）。
 * 用例间隔离进程内 Map：vi.resetModules() + 动态 import；锚点记录黑盒构造
 * （首次 splitPane 让实现建立记录），不新增模块导出面。
 * 红态：针对改动前的文件映射版实现应当失败（现实现读写 %TEMP%/pi-subpane-*.json、
 * 不校验 window/tab、无「锚点==主 pane」防卫）。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const fsCalls: { fn: string; args: unknown[] }[] = [];
const execFileSyncCalls: any[][] = [];
const execSyncCalls: any[][] = [];
/** cli list 输出（pane_id/window_id/tab_id 为 number，design 实测形态） */
let listStdout = "[]";
let listThrows = false;
/** cli split-pane 返回值（新 pane id） */
let splitPaneResult = "7\n";
/** shell-path 哨兵 */
let shellPath = "/fake/Git/bin/bash.exe";

vi.mock("node:child_process", async (importOriginal) => {
	const actual = (await importOriginal()) as Record<string, unknown>;
	return {
		...actual,
		execFileSync: (...args: any[]) => {
			execFileSyncCalls.push(args);
			const [, cmdArgs] = args as [string, string[]];
			if (Array.isArray(cmdArgs) && cmdArgs.includes("list")) {
				if (listThrows) throw new Error("wezterm cli list failed");
				return listStdout;
			}
			return splitPaneResult;
		},
		execSync: (...args: any[]) => {
			execSyncCalls.push(args);
			const [cmd] = args as [string];
			if (typeof cmd === "string" && cmd.includes("cli list")) {
				if (listThrows) throw new Error("wezterm cli list failed");
				return listStdout;
			}
			return "";
		},
	};
});

vi.mock("node:fs", async (importOriginal) => {
	const actual = (await importOriginal()) as typeof import("node:fs");
	return {
		...actual,
		existsSync: (...args: any[]) => {
			fsCalls.push({ fn: "existsSync", args });
			return actual.existsSync(args[0] as string);
		},
		readFileSync: (...args: any[]) => {
			fsCalls.push({ fn: "readFileSync", args });
			return actual.readFileSync(args[0] as string, "utf-8");
		},
		writeFileSync: (...args: any[]) => {
			fsCalls.push({ fn: "writeFileSync", args });
			return actual.writeFileSync(args[0] as string, args[1] as string);
		},
		unlinkSync: (...args: any[]) => {
			fsCalls.push({ fn: "unlinkSync", args });
			return actual.unlinkSync(args[0] as string);
		},
	};
});

vi.mock("@earendil-works/pi-coding-agent", () => ({
	getShellConfig: () => ({ shell: shellPath, args: ["-c"] }),
}));

import { weztermBackend } from "../term-wezterm";

const SAVED_ENV = {
	WEZTERM_PANE: process.env.WEZTERM_PANE,
	TMUX_PANE: process.env.TMUX_PANE,
};

const MAIN_PANE = "6";
const ANCHOR_PANE = "7";
const MAP_PREFIXES = ["pi-subpane-", "pi-tmux-subpane-"];
const TMP = os.tmpdir();
const realFs = await vi.importActual<typeof import("node:fs")>("node:fs");

const FIRST_SCREEN = (paneId: string | null) =>
	["cli", "split-pane", "--right", "--cwd", "/cwd",
		...(paneId ? ["--pane-id", paneId] : []), "--", shellPath, "/tmp/launch.sh"];
const BOTTOM_AT_ANCHOR = () =>
	["cli", "split-pane", "--bottom", "--cwd", "/cwd", "--pane-id", ANCHOR_PANE, "--", shellPath, "/tmp/launch.sh"];

/** 用例间隔离进程内 Map 状态：重置模块注册表后动态 import 新实例 */
async function freshBackend() {
	vi.resetModules();
	const mod = await import("../term-wezterm");
	return mod.weztermBackend;
}

/** 黑盒构造锚点记录：首次 splitPane 让实现记录 anchorId；随后清空调用痕迹 */
async function seedAnchor(anchorId: string) {
	const backend = await freshBackend();
	splitPaneResult = `${anchorId}\n`;
	backend.splitPane("/cwd", "/tmp/launch.sh");
	execFileSyncCalls.length = 0;
	execSyncCalls.length = 0;
	fsCalls.length = 0;
	splitPaneResult = "9\n";
	return backend;
}

/** 第 1 次 execFileSync（split 调用）的 argv */
function splitArgv(): string[] {
	expect(execFileSyncCalls.length, "应恰有 split 的 execFileSync 调用").toBeGreaterThanOrEqual(1);
	const [bin, args] = execFileSyncCalls[0] as [string, string[]];
	expect(bin).toBe("wezterm");
	return args as string[];
}

function cliArgvText(call: any[]): string {
	const [bin, rest] = call;
	if (typeof rest === "string") return `${bin} ${rest}`;
	return [bin, ...(Array.isArray(rest) ? rest : [])].join(" ");
}

/** 全部 cli list 探活调用（扫描 execFileSync / execSync 两种形态） */
const listCalls = () => [...execFileSyncCalls, ...execSyncCalls].filter(c => cliArgvText(c).includes("cli list"));

/** 映射文件（pi-subpane-* 路径）相关的 fs 调用 */
const mapFsCalls = () => fsCalls.filter(c => String(c.args[0] ?? "").includes("pi-subpane"));

function mapFileNamesNow(): string[] {
	return realFs.readdirSync(TMP).filter(n => MAP_PREFIXES.some(p => n.startsWith(p)) && n.endsWith(".json"));
}

describe("term-wezterm 锚点复用（目标行为：进程内记录 + 实时校验，§1.1 红态）", () => {
	let baselineMapFiles: Set<string>;

	beforeEach(() => {
		execFileSyncCalls.length = 0;
		execSyncCalls.length = 0;
		fsCalls.length = 0;
		listStdout = "[]";
		listThrows = false;
		splitPaneResult = "7\n";
		shellPath = "/fake/Git/bin/bash.exe";
		// 预清本用例会命名的映射残留，防与机器既有文件撞名
		for (const name of [MAIN_PANE, "99"].flatMap(id => MAP_PREFIXES.map(p => `${p}${id}.json`))) {
			realFs.rmSync(path.join(TMP, name), { force: true });
		}
		baselineMapFiles = new Set(mapFileNamesNow());
	});

	afterEach(() => {
		// 红态实现会把映射写进 tmpdir——删除测试期间新增的映射文件，零残留
		for (const name of mapFileNamesNow()) {
			if (!baselineMapFiles.has(name)) realFs.rmSync(path.join(TMP, name), { force: true });
		}
		for (const [key, value] of Object.entries(SAVED_ENV)) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	});

	it("① 无记录 → 首屏 --right --pane-id <主pane>；execFileSync 仅 1 次（无 cli list）；返回值写进程内记录（零落盘）", async () => {
		process.env.WEZTERM_PANE = MAIN_PANE;
		listStdout = JSON.stringify([{ pane_id: 6, window_id: 1, tab_id: 1 }]);
		const backend = await freshBackend();

		expect(backend.splitPane("/cwd", "/tmp/launch.sh")).toBe("7");
		expect(execFileSyncCalls).toHaveLength(1);
		expect(splitArgv()).toEqual(FIRST_SCREEN(MAIN_PANE));
		expect(listCalls()).toHaveLength(0); // 行为矩阵：首屏分支不调 cli list
		expect(mapFsCalls()).toHaveLength(0); // 记录写进程内 Map，不落盘
	});

	it("② 记录存活且同 window 同 tab → --bottom --pane-id <锚点>", async () => {
		process.env.WEZTERM_PANE = MAIN_PANE;
		const backend = await seedAnchor(ANCHOR_PANE);
		listStdout = JSON.stringify([
			{ pane_id: 6, window_id: 1, tab_id: 1 },
			{ pane_id: 7, window_id: 1, tab_id: 1 },
		]);

		expect(backend.splitPane("/cwd", "/tmp/launch.sh")).toBe("9");
		expect(splitArgv()).toEqual(BOTTOM_AT_ANCHOR());
	});

	it("③ 记录存活但在别的 tab → 回落 --right <主pane>，记录被清（第 3 次调用仍首屏）", async () => {
		process.env.WEZTERM_PANE = MAIN_PANE;
		const backend = await seedAnchor(ANCHOR_PANE);
		const otherTab = JSON.stringify([
			{ pane_id: 6, window_id: 1, tab_id: 1 },
			{ pane_id: 7, window_id: 1, tab_id: 2 },
		]);
		listStdout = otherTab;
		backend.splitPane("/cwd", "/tmp/launch.sh"); // 第 2 次：应回落并清记录
		expect(splitArgv()).toEqual(FIRST_SCREEN(MAIN_PANE));

		execFileSyncCalls.length = 0;
		listStdout = otherTab;
		backend.splitPane("/cwd", "/tmp/launch.sh"); // 第 3 次：记录已清 → 仍首屏
		expect(splitArgv()).toEqual(FIRST_SCREEN(MAIN_PANE));
	});

	it("④ 记录存活但同 tab 不同 window → 同③回落 --right <主pane>", async () => {
		process.env.WEZTERM_PANE = MAIN_PANE;
		const backend = await seedAnchor(ANCHOR_PANE);
		listStdout = JSON.stringify([
			{ pane_id: 6, window_id: 1, tab_id: 1 },
			{ pane_id: 7, window_id: 2, tab_id: 1 },
		]);

		backend.splitPane("/cwd", "/tmp/launch.sh");
		expect(splitArgv()).toEqual(FIRST_SCREEN(MAIN_PANE));
	});

	it("⑤ 记录已死（不在实时列表）→ 回落 --right <主pane>", async () => {
		process.env.WEZTERM_PANE = MAIN_PANE;
		const backend = await seedAnchor(ANCHOR_PANE);
		listStdout = JSON.stringify([{ pane_id: 6, window_id: 1, tab_id: 1 }]); // 锚点 7 不在

		backend.splitPane("/cwd", "/tmp/launch.sh");
		expect(splitArgv()).toEqual(FIRST_SCREEN(MAIN_PANE));
	});

	it("⑥ 记录 == 主 pane → 回落 --right --pane-id <主pane>（主 pane 不被切割）", async () => {
		process.env.WEZTERM_PANE = MAIN_PANE;
		const backend = await seedAnchor(MAIN_PANE); // 记录值 = 主 pane 自身（异常防卫场景）
		listStdout = JSON.stringify([{ pane_id: 6, window_id: 1, tab_id: 1 }]); // 「锚点」（=主pane）活着

		backend.splitPane("/cwd", "/tmp/launch.sh");
		expect(splitArgv()).toEqual(FIRST_SCREEN(MAIN_PANE));
	});

	it("⑦ 主 pane 不在实时列表（WEZTERM_PANE 失效）→ 忽略记录、argv 仍含 --right --pane-id <失效id>", async () => {
		process.env.WEZTERM_PANE = "99";
		const backend = await seedAnchor(ANCHOR_PANE);
		listStdout = JSON.stringify([{ pane_id: 7, window_id: 2, tab_id: 5 }]); // 主 pane 99 不在

		backend.splitPane("/cwd", "/tmp/launch.sh");
		expect(splitArgv()).toEqual(FIRST_SCREEN("99"));
	});

	it("⑧ cli list 抛错 → 异常不上抛、忽略记录、回落 --right <主pane>", async () => {
		process.env.WEZTERM_PANE = MAIN_PANE;
		const backend = await seedAnchor(ANCHOR_PANE);
		listThrows = true;

		let pane: string | undefined;
		expect(() => {
			pane = backend.splitPane("/cwd", "/tmp/launch.sh");
		}).not.toThrow();
		expect(pane).toBe("9");
		expect(splitArgv()).toEqual(FIRST_SCREEN(MAIN_PANE));
	});

	it("⑨ 无 WEZTERM_PANE → 维持现状 argv（无 --pane-id），不触碰记录", async () => {
		delete process.env.WEZTERM_PANE;
		listThrows = true; // 健壮性佐证：无记录时即便实现误探活也不得影响首屏形态
		const backend = await freshBackend();

		expect(backend.splitPane("/cwd", "/tmp/launch.sh")).toBe("7");
		expect(execFileSyncCalls).toHaveLength(1);
		expect(splitArgv()).toEqual(FIRST_SCREEN(null));
	});

	it("⑩ 零文件：不读取预置残留 pi-subpane-*.json（含诱饵）、不产生新文件；-- 后为解析 shell 路径而非裸 bash", async () => {
		// 预置残留诱饵：若实现读它，会错拿 77 当锚点
		realFs.writeFileSync(path.join(TMP, `pi-subpane-${MAIN_PANE}.json`), JSON.stringify({ firstSubPaneId: "77" }));
		process.env.WEZTERM_PANE = MAIN_PANE;
		listStdout = JSON.stringify([
			{ pane_id: 6, window_id: 1, tab_id: 1 },
			{ pane_id: 77, window_id: 1, tab_id: 1 },
		]);
		const backend = await freshBackend();

		expect(backend.splitPane("/cwd", "/tmp/launch.sh")).toBe("7"); // 残留不被采纳
		expect(mapFsCalls()).toHaveLength(0); // 读/写/删/存在性检查全不碰映射文件
		expect(listCalls()).toHaveLength(0); // 无记录 → 不探活（诱饵不触发校验）
		const args = splitArgv();
		expect(args).toEqual(FIRST_SCREEN(MAIN_PANE));
		expect(args).not.toContain("bash"); // 不传裸 bash（ADR-0066）
	});
});
