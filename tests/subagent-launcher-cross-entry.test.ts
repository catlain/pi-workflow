/**
 * 4.2b 跨模块图回归测试 — 启动器入口图自给自足（change package-subagent-launcher 4.2⑧）
 *
 * 背景：pi loader.js loadExtensionModule 对每个扩展入口各建一个 jiti 实例
 * （moduleCache:false），manifest 双入口（包根 index.ts 与启动器
 * subagent-launcher.ts）互不共享模块级状态。修复前恢复只在包根入口执行，
 * 启动器这张图的拦截器读到空模型，子进程回退主默认模型。
 * design D2「恢复收敛为包根入口单点」被实测证伪；正确规则是
 * 「每个扩展入口各一张模块图，入口须自己初始化所消费的模块级状态」。
 *
 * vitest 单模块图测不出该问题（同一文件 import index 与 launcher 共享一张图），
 * 本文件用 vi.resetModules() + vi.doMock 显式模拟独立入口图：
 * - 图 A：包根入口 index.ts default（恢复完成，模拟包根先加载）
 * - 图 B：启动器入口 subagent-launcher.ts default（全新图，守卫独立）
 * - 图 C（负对照）：启动器恢复被短路（isSubagentModelRestored 恒 true、
 *   restoreSubagentModel 空函数）→ 拦截器注入空模型，证明本测试确能捕捉回归。
 *
 * mock 纪律：工厂 importActual spread 真实模块后逐名覆盖
 * （先例：subagent-model-restore.test.ts / subagent-launcher-registration.test.ts）。
 * 恢复逻辑不 mock：subagent-model.ts 用 wrap 工厂计数 restoreSubagentModel，
 * 走真实恢复路径；getEffectiveConfig 恰读一次作为等价观测量
 * （subagent-model.ts 中该函数仅被 readModelFromSettings 调用，路径唯一）。
 */
import { describe, it, expect, vi, beforeEach, type Mock } from "vitest";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const MOCK_DEFAULT_MODEL = "zai-mock/glm-cross-entry";

/** 每张图的 shared-utils mock：工厂随 doMock 重新执行，vi.fn 实例按图独立 */
async function sharedUtilsMock(importActual: () => Promise<any>) {
	const actual = await importActual();
	return {
		...actual,
		discoverAgents: vi.fn(() => ["alpha"]),
		getAgentDescription: vi.fn((n: string) => `desc of ${n}`),
		loadAgentDef: vi.fn(),
		getEffectiveConfig: vi.fn(() => ({
			config: { defaultModel: MOCK_DEFAULT_MODEL },
			conflicts: [],
		})),
		getSettingsValue: vi.fn(() => ""),
		patchSettingsSectionWithBackup: vi.fn(),
	};
}

/** subagent-model wrap 工厂：恢复走真实实现，仅计数 restoreSubagentModel 调用 */
function makeSubagentModelWrap(restoreCalls: string[]) {
	return async (importActual: () => Promise<any>) => {
		const actual = await importActual();
		return {
			...actual,
			restoreSubagentModel: (...args: unknown[]) => {
				restoreCalls.push("restore");
				return (
					actual.restoreSubagentModel as (...a: unknown[]) => void)(...args);
			},
		};
	};
}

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

function getToolCallHandlers(pi: MockPi): Array<(event: any, ctx: any) => void> {
	return pi.on.mock.calls
		.filter((c: any[]) => c[0] === "tool_call")
		.map((c: any[]) => c[1]);
}

describe("跨模块图：启动器入口图自给自足（4.2⑧ 回归锁定）", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.resetModules();
	});

	it("图 A（包根）恢复后，图 B（启动器）守卫独立、自行恢复并注入默认模型", async () => {
		// ── 图 A：包根入口 index.ts（模拟包根先加载并完成恢复）──
		vi.doMock("@pi-atelier/shared-utils", sharedUtilsMock);
		const indexA = await import("../index");
		const sharedA = await import("@pi-atelier/shared-utils");
		const modelA = await import("../subagent-model");

		const piA = createMockPi();
		indexA.default(piA as unknown as ExtensionAPI);

		expect(modelA.isSubagentModelRestored()).toBe(true);
		expect(modelA.getSubagentModel()).toBe(MOCK_DEFAULT_MODEL);
		expect(vi.mocked(sharedA.getEffectiveConfig).mock.calls.length).toBe(1);

		// ── 图 B：启动器入口 subagent-launcher.ts（resetModules 后全新模块图，
		//    模拟 pi loader 对 manifest 第二入口另建 jiti 实例）──
		vi.resetModules();
		const restoreCalls: string[] = [];
		vi.doMock("@pi-atelier/shared-utils", sharedUtilsMock);
		vi.doMock("../subagent-model", makeSubagentModelWrap(restoreCalls));

		const launcherB = await import("../subagent-launcher");
		const sharedB = await import("@pi-atelier/shared-utils");
		const modelB = await import("../subagent-model");

		// 守卫按图独立：图 A 已恢复 ≠ 图 B 已恢复（D2 收敛被证伪的直接证据面）
		expect(modelB.isSubagentModelRestored()).toBe(false);
		expect(modelB.getSubagentModel()).toBe("");

		const piB = createMockPi();
		launcherB.default(piB as unknown as ExtensionAPI);

		// 入口图自给自足：registerModelManagement 入口守卫恢复，模型就绪
		expect(modelB.isSubagentModelRestored()).toBe(true);
		expect(modelB.getSubagentModel()).toBe(MOCK_DEFAULT_MODEL);
		// restoreSubagentModel 恰被调用一次（wrap 计数）
		expect(restoreCalls).toEqual(["restore"]);
		// 等价观测量：getEffectiveConfig 恰读一次（readModelFromSettings 唯一调用点）
		expect(vi.mocked(sharedB.getEffectiveConfig).mock.calls.length).toBe(1);

		// 拦截器：无 model 入参的 subagent 调用被注入本图恢复的默认模型
		const handlers = getToolCallHandlers(piB);
		expect(handlers.length).toBe(1);
		const input: Record<string, unknown> = {
			name: "pv-explorer",
			task: "跨模块图探针任务",
		};
		handlers[0]({ toolName: "subagent", input }, {});
		expect(input.model).toBe(MOCK_DEFAULT_MODEL);
	});

	it("幂等：图 B 内重复调用 registerModelManagement 不再恢复", async () => {
		vi.doMock("@pi-atelier/shared-utils", sharedUtilsMock);
		const restoreCalls: string[] = [];
		vi.doMock("../subagent-model", makeSubagentModelWrap(restoreCalls));

		const { registerModelManagement } = await import("../subagent-model-command");
		const sharedB = await import("@pi-atelier/shared-utils");
		const modelB = await import("../subagent-model");

		const piB = createMockPi();
		registerModelManagement(piB);
		expect(restoreCalls.length).toBe(1);

		// 同图重复注册：守卫短路，不重复读 settings
	// （/reload 会得到全新的入口模块图、守卫重新为 false，届时会再恢复一次——不在本例范围）
		registerModelManagement(piB);
		registerModelManagement(piB);
		expect(restoreCalls.length).toBe(1);
		expect(vi.mocked(sharedB.getEffectiveConfig).mock.calls.length).toBe(1);
		expect(modelB.getSubagentModel()).toBe(MOCK_DEFAULT_MODEL);
	});

	it("负对照：恢复被短路时拦截器注入空模型（证明测试确能捕捉回归）", async () => {
		// 图 C：模拟「启动器入口没有自己的恢复」的旧回归形态——
		// 守卫恒 true 使恢复短路，restoreSubagentModel 为空函数
		vi.doMock("@pi-atelier/shared-utils", sharedUtilsMock);
		vi.doMock("../subagent-model", async (importActual: () => Promise<any>) => {
			const actual = await importActual();
			return {
				...actual,
				isSubagentModelRestored: vi.fn(() => true),
				restoreSubagentModel: vi.fn(),
			};
		});

		const { registerModelManagement } = await import("../subagent-model-command");
		const modelC = await import("../subagent-model");

		const piC = createMockPi();
		registerModelManagement(piC);

		// 恢复被短路：模型从未就绪，拦截器注入空串（= 修复前子进程回退主模型的根因面）
		expect(modelC.getSubagentModel()).toBe("");
		const handlers = getToolCallHandlers(piC);
		expect(handlers.length).toBe(1);
		const input: Record<string, unknown> = {
			name: "pv-explorer",
			task: "负对照探针任务",
		};
		handlers[0]({ toolName: "subagent", input }, {});
		expect(input.model).toBe("");
	});
});
