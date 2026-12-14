/**
 * term-tmux 锚点复用专属测试（tasks.md §1.2，测试先行红态）。
 *
 * 目标行为（design D2）：锚点用前按 `tmux list-panes -t <TMUX_PANE> -F '#{pane_id}'`
 * 取主 pane 所在 window 的 pane id 集合校验（合法 ⇔ 记录在集合内 ∧ ≠ 主 pane；
 * 一条命令同时覆盖存活、同 window、同 server 语义）；不合法/无法校验 → 清记录 →
 * 首屏 `split-window -h -d -t <主pane>`；记录合法 → `-v -d -t <锚点>`；
 * 校验抛错 → 异常不上抛；无 TMUX_PANE → 维持现状 argv（无 -t）。
 *
 * 全 mock child_process（execFileSync + execSync 双挂钩，对实现自由度中性）、
 * shell-path（与 term-shell-path.test.ts 同范式）、node:fs（记录调用）。
 * 仅验证 argv 与校验调用形态，不依赖真实 tmux CLI（design 风险表要求）。
 * 用例间隔离进程内 Map：vi.resetModules() + 动态 import；锚点记录黑盒构造
 * （首次 splitPane 让实现建立记录），不新增模块导出面。
 * 红态：针对改动前的文件映射版实现应当失败（现实现 tmux 侧连存活校验都没有）。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const fsCalls: { fn: string; args: unknown[] }[] = [];
const execFileSyncCalls: any[][] = [];
const execSyncCalls: any[][] = [];
/** list-panes 输出：主 pane 所在 window 的 pane id 集合（每行一个，如 "%0\n%1\n"） */
let listPanesStdout = "";
let listPanesThrows = false;
/** split-window -P -F #{pane_id} 返回值（新 pane id） */
let splitPaneResult = "%1\n";
/** shell-path 哨兵 */
let shellPath = "/fake/Git/bin/bash.exe";

vi.mock("node:child_process", async (importOriginal) => {
	const actual = (await importOriginal()) as Record<string, unknown>;
	return {
		...actual,
		execFileSync: (...args: any[]) => {
			execFileSyncCalls.push(args);
			const [, cmdArgs] = args as [string, string[]];
			if (Array.isArray(cmdArgs) && cmdArgs.includes("list-panes")) {
				if (listPanesThrows) throw new Error("tmux list-panes failed");
				return listPanesStdout;
			}
			return splitPaneResult;
		},
		execSync: (...args: any[]) => {
			execSyncCalls.push(args);
			const [cmd] = args as [string];
			if (typeof cmd === "string" && cmd.includes("list-panes")) {
				if (listPanesThrows) throw new Error("tmux list-panes failed");
				return listPanesStdout;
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

import { tmuxBackend } from "../term-tmux";

const SAVED_ENV = {
	WEZTERM_PANE: process.env.WEZTERM_PANE,
	TMUX_PANE: process.env.TMUX_PANE,
};

const MAIN_PANE = "%0";
const ANCHOR_PANE = "%1";
const MAP_PREFIXES = ["pi-subpane-", "pi-tmux-subpane-"];
const TMP = os.tmpdir();
const realFs = await vi.importActual<typeof import("node:fs")>("node:fs");

/** 首屏 argv：-h -d（带主 pane 时 -t <主pane>）-P -F #{pane_id} shell command */
const FIRST_SCREEN = (paneId: string | null) =>
	["split-window", "-h", "-d",
		...(paneId ? ["-t", paneId] : []), "-P", "-F", "#{pane_id}", shellPath, "/tmp/launch.sh"];
/** 合法锚点 argv：-v -d -t <锚点> -P -F #{pane_id} shell command */
const BOTTOM_AT_ANCHOR = () =>
	["split-window", "-v", "-d", "-t", ANCHOR_PANE, "-P", "-F", "#{pane_id}", shellPath, "/tmp/launch.sh"];

/** 用例间隔离进程内 Map 状态：重置模块注册表后动态 import 新实例 */
async function freshBackend() {
	vi.resetModules();
	const mod = await import("../term-tmux");
	return mod.tmuxBackend;
}

/** 黑盒构造锚点记录：首次 splitPane 让实现记录 anchorId；随后清空调用痕迹 */
async function seedAnchor(anchorId: string) {
	const backend = await freshBackend();
	splitPaneResult = `${anchorId}\n`;
	backend.splitPane("/cwd", "/tmp/launch.sh");
	execFileSyncCalls.length = 0;
	execSyncCalls.length = 0;
	fsCalls.length = 0;
	splitPaneResult = "%2\n";
	return backend;
}

/** 第 1 次 execFileSync（split 调用）的 argv */
function splitArgv(): string[] {
	expect(execFileSyncCalls.length, "应恰有 split 的 execFileSync 调用").toBeGreaterThanOrEqual(1);
	const [bin, args] = execFileSyncCalls[0] as [string, string[]];
	expect(bin).toBe("tmux");
	return args as string[];
}

function cliArgvText(call: any[]): string {
	const [bin, rest] = call;
	if (typeof rest === "string") return `${bin} ${rest}`;
	return [bin, ...(Array.isArray(rest) ? rest : [])].join(" ");
}

/** 全部 list-panes 校验调用（扫描 execFileSync / execSync 两种形态） */
const listPanesCalls = () => [...execFileSyncCalls, ...execSyncCalls].filter(c => cliArgvText(c).includes("list-panes"));

/** 校验调用形态断言：list-panes -t <TMUX_PANE> -F #{pane_id}（design D2） */
function expectValidationCall(): void {
	expect(listPanesCalls().length, "应恰有 1 次 list-panes 校验调用").toBe(1);
	const text = cliArgvText(listPanesCalls()[0]);
	expect(text).toContain("list-panes -t %0");
	expect(text).toContain("#{pane_id}");
}

/** 触碰过 tmux 映射文件的 fs 调用（红态断言：目标实现零落盘） */
const mapFsCalls = () => fsCalls.filter(c => String(c.args[0] ?? "").includes("pi-tmux-subpane"));

function mapFileNamesNow(): string[] {
	return realFs.readdirSync(TMP).filter(n => MAP_PREFIXES.some(p => n.startsWith(p)) && n.endsWith(".json"));
}

describe("term-tmux 锚点复用（目标行为：list-panes 集合校验，§1.2 红态）", () => {
	let baselineMapFiles: Set<string>;

	beforeEach(() => {
		execFileSyncCalls.length = 0;
		execSyncCalls.length = 0;
		fsCalls.length = 0;
		listPanesStdout = "";
		listPanesThrows = false;
		splitPaneResult = "%1\n";
		shellPath = "/fake/Git/bin/bash.exe";
		// 预清本用例会命名的映射残留，防与机器既有文件撞名
		for (const name of [MAIN_PANE, "%0"].flatMap(id => MAP_PREFIXES.map(p => `${p}${id}.json`))) {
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

	it("① 无记录 → 首屏 split-window -h -d -t <主pane>；无 list-panes 校验调用；返回值写进程内记录（零落盘）", async () => {
		process.env.TMUX_PANE = MAIN_PANE;
		listPanesStdout = `${MAIN_PANE}\n`;
		const backend = await freshBackend();

		expect(backend.splitPane("/cwd", "/tmp/launch.sh")).toBe("%1");
		expect(execFileSyncCalls).toHaveLength(1);
		expect(splitArgv()).toEqual(FIRST_SCREEN(MAIN_PANE));
		expect(listPanesCalls()).toHaveLength(0); // 首屏分支不调校验命令
		expect(mapFsCalls()).toHaveLength(0);
	});

	it("② 记录合法（在主 pane 所在 window 集合内）→ 恰 1 次 list-panes -t <TMUX_PANE> -F #{pane_id} 校验 + -v -d -t <锚点>", async () => {
		process.env.TMUX_PANE = MAIN_PANE;
		const backend = await seedAnchor(ANCHOR_PANE);
		listPanesStdout = `${MAIN_PANE}\n${ANCHOR_PANE}\n`; // 集合含锚点

		expect(backend.splitPane("/cwd", "/tmp/launch.sh")).toBe("%2");
		expectValidationCall();
		expect(splitArgv()).toEqual(BOTTOM_AT_ANCHOR());
	});

	it("③ 记录越 window（集合不含锚点）→ 回落 -h -d -t <主pane>", async () => {
		process.env.TMUX_PANE = MAIN_PANE;
		const backend = await seedAnchor(ANCHOR_PANE);
		listPanesStdout = `${MAIN_PANE}\n%5\n`; // 集合缺锚点 %1

		backend.splitPane("/cwd", "/tmp/launch.sh");
		expect(splitArgv()).toEqual(FIRST_SCREEN(MAIN_PANE));
	});

	it("⑤ 记录已死（list-panes 返回空集合）→ 回落 -h -d -t <主pane>", async () => {
		process.env.TMUX_PANE = MAIN_PANE;
		const backend = await seedAnchor(ANCHOR_PANE);
		listPanesStdout = ""; // 空

		backend.splitPane("/cwd", "/tmp/launch.sh");
		expect(splitArgv()).toEqual(FIRST_SCREEN(MAIN_PANE));
	});

	it("⑥ 记录 == 主 pane → 回落 -h -d -t <主pane>（主 pane 不被切割）", async () => {
		process.env.TMUX_PANE = MAIN_PANE;
		const backend = await seedAnchor(MAIN_PANE); // 记录值 = 主 pane 自身
		listPanesStdout = `${MAIN_PANE}\n%5\n`; // 集合含主 pane（「锚点」活着）

		backend.splitPane("/cwd", "/tmp/launch.sh");
		expect(splitArgv()).toEqual(FIRST_SCREEN(MAIN_PANE));
		expect(splitArgv()).not.toContain("-v"); // 不从主 pane 上下分
	});

	it("⑧ list-panes 抛错（校验失败）→ 异常不上抛、回落 -h -d -t <主pane>，split 仍正常执行", async () => {
		process.env.TMUX_PANE = MAIN_PANE;
		const backend = await seedAnchor(ANCHOR_PANE);
		listPanesThrows = true;

		let pane: string | undefined;
		expect(() => {
			pane = backend.splitPane("/cwd", "/tmp/launch.sh");
		}).not.toThrow();
		expect(pane).toBe("%2");
		expect(splitArgv()).toEqual(FIRST_SCREEN(MAIN_PANE));
	});

	it("⑨ 无 TMUX_PANE → 维持现状 argv（无 -t），不触碰记录", async () => {
		delete process.env.TMUX_PANE;
		listPanesThrows = true; // 健壮性佐证：无记录时即便实现误校验也不得影响首屏形态
		const backend = await freshBackend();

		expect(backend.splitPane("/cwd", "/tmp/launch.sh")).toBe("%1");
		expect(execFileSyncCalls).toHaveLength(1);
		expect(splitArgv()).toEqual(FIRST_SCREEN(null));
	});
});
