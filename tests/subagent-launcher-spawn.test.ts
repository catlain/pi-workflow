/**
 * Tests: subagent-launcher.ts — execute spawn 分支（覆盖拉升）
 *
 * 测试场景：
 * 1) 成功路径：Widget 装配+cleanup 恰一次、spawn 收到 model/timeoutMs、
 *    onUpdate 进度、输出落盘、结果含输出文件路径
 * 2) timedOut 分支：结果标记 timedOut
 * 3) 失败分支：isSubagentSuccess=false → 错误结果含 stderr
 *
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
		loadAgentDef: vi.fn(),
		getEffectiveConfig: vi.fn(() => ({
			config: { defaultModel: "" },
			conflicts: [],
		})),
		getSettingsValue: vi.fn(() => ""),
		patchSettingsSectionWithBackup: vi.fn(),
	};
});

vi.mock("../widget", async (importActual) => {
	const actual = await importActual<typeof import("../widget")>();
	return {
		...actual,
		createSubagentWidget: vi.fn(() => ({
			onEvent: vi.fn(),
			cleanup: vi.fn(),
		})),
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

vi.mock("../output", async (importActual) => {
	const actual = await importActual<typeof import("../output")>();
	return {
		...actual,
		saveSubagentOutput: vi.fn(() => ({
			summary: "输出摘要（mock）",
			filePath: "/proj/.pi/tmp/subagent-x/output.md",
		})),
	};
});

vi.mock("../utils", async (importActual) => {
	const actual = await importActual<typeof import("../utils")>();
	return {
		...actual,
		isSubagentSuccess: vi.fn(),
	};
});

import subagentLauncher from "../subagent-launcher";
import { loadAgentDef } from "@pi-atelier/shared-utils";
import { createSubagentWidget } from "../widget";
import { runSubagent } from "../subagent";
import { saveSubagentOutput } from "../output";
import { isSubagentSuccess } from "../utils";

const AGENT_DEF = { name: "alpha", tools: ["read"], systemPrompt: "p" };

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

describe("execute spawn 分支", () => {
	it("成功路径：Widget 装配+cleanup 恰一次，spawn 收到 model/timeoutMs", async () => {
		(loadAgentDef as ReturnType<typeof vi.fn>).mockReturnValue(AGENT_DEF);
		(runSubagent as ReturnType<typeof vi.fn>).mockResolvedValue({
			output: "done",
			timedOut: false,
			stderr: "",
		});
		(isSubagentSuccess as ReturnType<typeof vi.fn>).mockReturnValue(true);
		const execute = getLauncherExecute();
		const onUpdate = vi.fn();

		const result = await execute(
			"tc1",
			{ name: "alpha", task: "做点事", model: "prov/m1", timeoutMs: 60000 },
			new AbortController().signal,
			onUpdate,
			createMockCtx(),
		);

		expect(createSubagentWidget).toHaveBeenCalledTimes(1);
		const widget = (createSubagentWidget as ReturnType<typeof vi.fn>).mock
			.results[0].value;
		expect(widget.cleanup).toHaveBeenCalledTimes(1);

		const spawnArgs = (runSubagent as ReturnType<typeof vi.fn>).mock.calls[0];
		expect(spawnArgs[0]).toBe("alpha");
		expect(spawnArgs[1]).toBe("做点事");
		expect(spawnArgs[4]).toBe("prov/m1");
		expect(spawnArgs[5]).toBe(60000);

		expect(onUpdate).toHaveBeenCalledTimes(1);
		expect(saveSubagentOutput).toHaveBeenCalledTimes(1);
		expect(result.details.outputFile).toBe("/proj/.pi/tmp/subagent-x/output.md");
		expect(result.content[0].text).toContain("子代理 alpha 完成");
		expect(result.content[0].text).toContain("`/proj/.pi/tmp/subagent-x/output.md`");
	});

	it("timedOut 分支：结果标记 timedOut 且含输出文件", async () => {
		(loadAgentDef as ReturnType<typeof vi.fn>).mockReturnValue(AGENT_DEF);
		(runSubagent as ReturnType<typeof vi.fn>).mockResolvedValue({
			output: "partial",
			timedOut: true,
			stderr: "",
		});
		const execute = getLauncherExecute();

		const result = await execute(
			"tc2",
			{ name: "alpha", task: "t" },
			undefined,
			vi.fn(),
			createMockCtx(),
		);
		expect(result.details.timedOut).toBe(true);
		expect(result.content[0].text).toContain("超时");
	});

	it("失败分支：isSubagentSuccess=false → 错误结果含 stderr", async () => {
		(loadAgentDef as ReturnType<typeof vi.fn>).mockReturnValue(AGENT_DEF);
		(runSubagent as ReturnType<typeof vi.fn>).mockResolvedValue({
			output: "",
			timedOut: false,
			stderr: "boom",
		});
		(isSubagentSuccess as ReturnType<typeof vi.fn>).mockReturnValue(false);
		const execute = getLauncherExecute();

		const result = await execute(
			"tc3",
			{ name: "alpha", task: "t" },
			undefined,
			vi.fn(),
			createMockCtx(),
		);
		expect(result.details.error).toBe(true);
		expect(result.content[0].text).toContain("子代理 alpha 失败: boom");
	});
});
