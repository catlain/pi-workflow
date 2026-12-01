/**
 * 分屏启动命令的 shell 解析（2026-11-30「派生即死」事故的根治）。
 *
 * WezTerm / tmux 后端 SHALL 用 pi 核心 getShellConfig 解析出的 shell 路径启动脚本，
 * SHALL NOT 传裸 "bash"：新分屏继承的 PATH 可能把 bash 解析到 WSL 启动器别名
 * （WindowsApps\bash.exe），启动脚本 1 秒 rc=127、分屏秒关，对外签名是
 * 「session.jsonl 缺失（子进程未建立会话）」——2–6 秒即死、换壳探针同签名。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const execFileSyncCalls: any[][] = [];
let execFileSyncResult = "7\n";
let resolveShell: () => string = () => "/fake/Git/bin/bash.exe";

vi.mock("node:child_process", async (importOriginal) => {
	const actual = (await importOriginal()) as any;
	return {
		...actual,
		execFileSync: (...args: any[]) => {
			execFileSyncCalls.push(args);
			return execFileSyncResult;
		},
	};
});

vi.mock("@earendil-works/pi-coding-agent", () => ({
	getShellConfig: () => ({ shell: resolveShell(), args: ["-c"] }),
}));

import { weztermBackend } from "../term-wezterm";
import { tmuxBackend } from "../term-tmux";

const SAVED_ENV = {
	WEZTERM_PANE: process.env.WEZTERM_PANE,
	TMUX_PANE: process.env.TMUX_PANE,
};

/** `--` / `#{pane_id}` 之后、启动脚本之前的那一项 = shell 路径 */
function shellArgOf(args: string[], marker: string): string {
	return args[args.indexOf(marker) + 1];
}

describe("分屏启动命令的 shell 解析", () => {
	beforeEach(() => {
		execFileSyncCalls.length = 0;
		execFileSyncResult = "7\n";
		resolveShell = () => "/fake/Git/bin/bash.exe";
		// 走「第 1 个子 pane」分支：不读映射文件、不探活，命令构造即全貌
		delete process.env.WEZTERM_PANE;
		delete process.env.TMUX_PANE;
	});

	afterEach(() => {
		for (const [key, value] of Object.entries(SAVED_ENV)) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	});

	it("wezterm：启动脚本用解析出的 shell 路径，不传裸 bash", () => {
		const pane = weztermBackend.splitPane("/cwd", "/tmp/launch.sh");

		expect(pane).toBe("7");
		expect(execFileSyncCalls).toHaveLength(1);
		const [bin, args] = execFileSyncCalls[0] as [string, string[]];
		expect(bin).toBe("wezterm");
		expect(shellArgOf(args, "--")).toBe("/fake/Git/bin/bash.exe");
		expect(args[args.indexOf("--") + 2]).toBe("/tmp/launch.sh");
		expect(args).not.toContain("bash");
	});

	it("tmux：与 wezterm 同一解析口", () => {
		tmuxBackend.splitPane("/cwd", "/tmp/launch.sh");

		const [bin, args] = execFileSyncCalls[0] as [string, string[]];
		expect(bin).toBe("tmux");
		expect(shellArgOf(args, "#{pane_id}")).toBe("/fake/Git/bin/bash.exe");
		expect(args[args.indexOf("#{pane_id}") + 2]).toBe("/tmp/launch.sh");
		expect(args).not.toContain("bash");
	});

	it("每次 spawn 现解析，不缓存到模块加载期", () => {
		weztermBackend.splitPane("/cwd", "/tmp/a.sh");
		resolveShell = () => "/other/bash.exe";
		weztermBackend.splitPane("/cwd", "/tmp/b.sh");

		const second = execFileSyncCalls[1][1] as string[];
		expect(shellArgOf(second, "--")).toBe("/other/bash.exe");
	});

	it("解析失败即抛、不开分屏——fail-loud，不再「分屏开了又秒关」", () => {
		resolveShell = () => {
			throw new Error("No bash shell found");
		};

		expect(() => weztermBackend.splitPane("/cwd", "/tmp/launch.sh")).toThrow(/No bash shell found/);
		expect(() => tmuxBackend.splitPane("/cwd", "/tmp/launch.sh")).toThrow(/No bash shell found/);
		expect(execFileSyncCalls).toHaveLength(0);
	});
});
