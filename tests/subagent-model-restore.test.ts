/**
 * 2.3 恢复收敛语义测试（design D2 等价论证的验收面）
 *
 * 覆盖：
 * - 守卫幂等：包根入口重复调用不重复执行恢复（getEffectiveConfig 只读一次）
 * - 恢复时机早于首次 spawn：入口调用返回后（任何 tool_call 之前）模型已就绪
 * - D2 收敛面：迁移后注册面无 session_start 钩子（恢复不再挂在 session_start）
 */
import { describe, it, expect, vi, beforeEach, type Mock } from "vitest";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

vi.mock("@pi-atelier/shared-utils", async (importActual) => {
	const actual =
		await importActual<typeof import("@pi-atelier/shared-utils")>();
	return {
		...actual,
		getEffectiveConfig: vi.fn(() => ({
			config: { defaultModel: "zai/glm-5.2" },
			conflicts: [],
		})),
		getSettingsValue: vi.fn(() => ""),
		patchSettingsSectionWithBackup: vi.fn(),
	};
});

const { default: workflowExtension } = await import("../index");
const {
	getSubagentModel,
	isSubagentModelRestored,
	setSubagentModelRestored,
} = await import("../subagent-model");
const { getEffectiveConfig } = await import("@pi-atelier/shared-utils");

type MockPi = ExtensionAPI & {
	registerTool: Mock;
	registerCommand: Mock;
	on: Mock;
	onEvent: Mock;
};

function createMockPi(): MockPi {
	return {
		registerTool: vi.fn(),
		registerCommand: vi.fn(),
		on: vi.fn(),
		onEvent: vi.fn(),
	} as unknown as MockPi;
}

describe("2.3 恢复收敛语义（D2）", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		// 重置模块级守卫状态，保证每个用例从"未恢复"起步
		setSubagentModelRestored(false);
	});

	it("守卫幂等：入口重复调用只执行一次恢复，getEffectiveConfig 恰读一次", () => {
		const pi = createMockPi();
		expect(isSubagentModelRestored()).toBe(false);

		workflowExtension(pi);
		expect(isSubagentModelRestored()).toBe(true);
		expect(getSubagentModel()).toBe("zai/glm-5.2");
		expect(vi.mocked(getEffectiveConfig).mock.calls.length).toBe(1);

		// 同进程内再次调用入口（例如扩展重载场景）：守卫短路，不重复读 settings
		workflowExtension(pi);
		workflowExtension(pi);
		expect(vi.mocked(getEffectiveConfig).mock.calls.length).toBe(1);
		expect(getSubagentModel()).toBe("zai/glm-5.2");
	});

	it("恢复时机早于首次 spawn：入口返回后（无任何 tool_call）模型即已就绪", () => {
		const pi = createMockPi();
		workflowExtension(pi);

		// 入口同步返回后、任何 tool_call 发生前，恢复已完成
		expect(isSubagentModelRestored()).toBe(true);
		expect(getSubagentModel()).toBe("zai/glm-5.2");
	});

	it("D2 收敛面：入口注册面不含 session_start 钩子（恢复不挂 session_start）", () => {
		const pi = createMockPi();
		workflowExtension(pi);

		const hookTypes = pi.on.mock.calls.map((call: unknown[]) => call[0]);
		expect(hookTypes).not.toContain("session_start");
	});
});
