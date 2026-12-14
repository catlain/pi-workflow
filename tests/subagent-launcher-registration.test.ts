/**
 * Tests: subagent-launcher.ts — 注册逻辑 + 双入口边界（D1）
 *
 * 测试场景：
 * 1) 工具名 subagent、命令名 subagent-model
 * 2) 参数 schema 关键字段（name/task/model/timeoutMs，必填面）
 * 3) tool_call 拦截器 / registerTool / registerCommand 恰一次
 * 4) 工具 description 列出可用子代理（discoverAgents 驱动）
 * 5) 包根默认导出（index.ts default）不注册 subagent 工具（双入口职责，D1）
 *
 * mock 纪律：工厂 importActual spread 真实模块后逐名覆盖
 * （vi.mock 逐名列举工厂漏导出只累积 unhandled Errors 不炸用例，2026-11-30 判例）。
 * 本文件只测注册面、不调 execute，故仅 mock shared-utils。
 */

import { describe, it, expect, vi, beforeEach, type Mock } from "vitest";
import type { ExtensionContext, ExtensionAPI } from "@earendil-works/pi-coding-agent";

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

import subagentLauncher from "../subagent-launcher";
import indexDefault from "../index";
import { discoverAgents } from "@pi-atelier/shared-utils";

// ── mock pi 宿主（先例：workflow-registration.test.ts）────────

type MockPi = ExtensionAPI & {
	registerTool: Mock;
	registerCommand: Mock;
	on: Mock;
};

function createMockPi(): MockPi {
	return {
		registerTool: vi.fn(),
		registerCommand: vi.fn(),
		on: vi.fn(),
	} as unknown as MockPi;
}

beforeEach(() => {
	vi.clearAllMocks();
	(discoverAgents as ReturnType<typeof vi.fn>).mockImplementation(() => [
		"alpha",
		"beta",
	]);
});

describe("subagent-launcher 注册面", () => {
	it("工具名 subagent + 命令名 subagent-model + 各注册恰一次", () => {
		const pi = createMockPi();
		subagentLauncher(pi);

		expect(pi.registerTool).toHaveBeenCalledTimes(1);
		expect(pi.registerTool.mock.calls[0][0].name).toBe("subagent");

		expect(pi.registerCommand).toHaveBeenCalledTimes(1);
		expect(pi.registerCommand.mock.calls[0][0]).toBe("subagent-model");

		// 拦截器恰一次：唯一的事件注册就是 tool_call（模型恢复不走事件钩子——
		// registerModelManagement 入口带守卫直接恢复，design D2 实施修正）
		expect(pi.on.mock.calls.map((c: any[]) => c[0])).toEqual(["tool_call"]);
	});

	it("参数 schema 含 name/task/model/timeoutMs，name/task 必填", () => {
		const pi = createMockPi();
		subagentLauncher(pi);
		const def = pi.registerTool.mock.calls[0][0];

		const propKeys = Object.keys(def.parameters.properties ?? {});
		expect(propKeys).toEqual(
			expect.arrayContaining(["name", "task", "model", "timeoutMs"]),
		);
		expect(def.parameters.required).toEqual(
			expect.arrayContaining(["name", "task"]),
		);
		expect(def.parameters.required).not.toContain("model");
		expect(def.parameters.required).not.toContain("timeoutMs");
	});

	it("工具 description 列出可用子代理（discoverAgents 驱动）", () => {
		const pi = createMockPi();
		subagentLauncher(pi);
		const def = pi.registerTool.mock.calls[0][0];

		expect(def.description).toContain("**alpha**: desc of alpha");
		expect(def.description).toContain("**beta**: desc of beta");
	});
});

describe("双入口边界（D1）：包根默认导出不注册 subagent 工具", () => {
	it("index.ts default 调用后无 registerTool（workflow 工具面归包根）", () => {
		const pi = createMockPi();
		// 包根入口：agent_end 钩子 + orchestrator resolver + 模型恢复，不含 registerTool
		indexDefault(pi as unknown as ExtensionAPI);
		expect(pi.registerTool).not.toHaveBeenCalled();
	});
});
