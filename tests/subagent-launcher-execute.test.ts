/**
 * Tests: subagent-launcher.ts — execute 快速返回分支
 *
 * 测试场景：
 * 1) agent 未找到 → 错误 + 可用列表，不装配 Widget、不 spawn
 * 2) 非法 timeoutMs（0/负数/NaN/Infinity）→ 拒绝且不 spawn
 * 3) execute 前设置 sessionFile resolver（桥接读取会话文件）
 *
 * 本文件只覆盖「不 spawn」的快速返回分支，spawn 相关依赖用真实模块即可
 * （不会被调用）；spawn 分支见 subagent-launcher-spawn.test.ts。
 * mock 纪律：工厂 importActual spread 真实模块后逐名覆盖（2026-11-30 判例）。
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

vi.mock("@pi-atelier/shared-utils", async (importActual) => {
	const actual = await importActual<typeof import("@pi-atelier/shared-utils")>();
	return {
		...actual,
		discoverAgents: vi.fn(() => ["alpha", "beta"]),
		getAgentDescription: vi.fn((n: string) => `desc of ${n}`),
		formatAgentsList: vi.fn(
			() => "- **alpha**: desc of alpha\n- **beta**: desc of beta",
		),
		loadAgentDef: vi.fn(),
		getEffectiveConfig: vi.fn(() => ({
			config: { defaultModel: "" },
			conflicts: [],
		})),
		getSettingsValue: vi.fn(() => ""),
		patchSettingsSectionWithBackup: vi.fn(),
	};
});

vi.mock("../subagent", async (importActual) => {
	const actual = await importActual<typeof import("../subagent")>();
	return {
		...actual,
		runSubagent: vi.fn(),
		setSessionFileResolver: vi.fn(),
	};
});

vi.mock("../widget", async (importActual) => {
	const actual = await importActual<typeof import("../widget")>();
	return {
		...actual,
		createSubagentWidget: vi.fn(() => ({ onEvent: vi.fn(), cleanup: vi.fn() })),
	};
});

import subagentLauncher from "../subagent-launcher";
import { loadAgentDef } from "@pi-atelier/shared-utils";
import { createSubagentWidget } from "../widget";
import { runSubagent, setSessionFileResolver } from "../subagent";

function createMockCtx(): ExtensionContext {
	return {
		cwd: "/proj",
		sessionManager: { getSessionFile: vi.fn(() => "/proj/.pi/sessions/s.jsonl") },
	} as unknown as ExtensionContext;
}

function getLauncherExecute(): any {
	const pi = { registerTool: vi.fn(), registerCommand: vi.fn(), on: vi.fn() };
	subagentLauncher(pi as any);
	expect(pi.registerTool).toHaveBeenCalledTimes(1);
	return pi.registerTool.mock.calls[0][0].execute;
}

beforeEach(() => {
	vi.clearAllMocks();
	(loadAgentDef as ReturnType<typeof vi.fn>).mockReset();
});

describe("execute 快速返回分支", () => {
	it("agent 未找到 → 错误 + 可用列表，不装配 Widget、不 spawn", async () => {
		(loadAgentDef as ReturnType<typeof vi.fn>).mockReturnValue(null);
		const execute = getLauncherExecute();

		const result = await execute(
			"tc1",
			{ name: "ghost", task: "t" },
			undefined,
			vi.fn(),
			createMockCtx(),
		);

		expect(result.details.error).toBe(true);
		expect(result.content[0].text).toContain('子代理 "ghost" 未找到');
		expect(result.content[0].text).toContain("- **alpha**: desc of alpha");
		expect(createSubagentWidget).not.toHaveBeenCalled();
		expect(runSubagent).not.toHaveBeenCalled();
	});

	it("非法 timeoutMs（0/负数/NaN/Infinity）→ 拒绝且不 spawn", async () => {
		(loadAgentDef as ReturnType<typeof vi.fn>).mockReturnValue({
			name: "alpha",
			tools: ["read"],
			systemPrompt: "p",
		});
		const execute = getLauncherExecute();

		for (const bad of [0, -5, Number.NaN, Number.POSITIVE_INFINITY]) {
			const result = await execute(
				"tc2",
				{ name: "alpha", task: "t", timeoutMs: bad },
				undefined,
				vi.fn(),
				createMockCtx(),
			);
			expect(result.details.error).toBe(true);
			expect(result.content[0].text).toContain("timeoutMs 必须为正整数");
		}
		expect(runSubagent).not.toHaveBeenCalled();
		expect(createSubagentWidget).not.toHaveBeenCalled();
	});

	it("execute 前设置 sessionFile resolver（供桥接读取会话文件）", async () => {
		(loadAgentDef as ReturnType<typeof vi.fn>).mockReturnValue(null);
		const execute = getLauncherExecute();

		await execute(
			"tc3",
			{ name: "ghost", task: "t" },
			undefined,
			vi.fn(),
			createMockCtx(),
		);
		expect(setSessionFileResolver).toHaveBeenCalledTimes(1);
	});
});
