/*!
 * 2.2 barrel 导出回归测试（tasks.md §2.2 / D1 双入口边界）
 *
 * 目标：pi-workflow 包根 index.ts 的导出面回归锁定——
 * 1. 任务书点名的全部功能导出在 barrel 上可达且为 Function；
 * 2. 常量导出类型正确（不含 provider 前缀等口径回归）；
 * 3. D1：launcher 默认导出（registerSubagentTool 面）不进 barrel——
 *    双入口职责（launcher = 独立 subagent 扩展入口；barrel = 库消费者 + workflow 扩展入口）。
 *
 * 注意：本文件不 mock shared-utils —— barrel 回归要求真实加载全部模块。
 */
import { describe, expect, it } from "vitest";
import * as wfBarrel from "../index";
import launcherDefault from "../subagent-launcher";

/** 任务书 2.2 点名的功能导出（函数 / class，typeof === "function"） */
const EXPECTED_FUNCTIONS: string[] = [
	// spawn 通道
	"runSubagent",
	"setSessionFileResolver",
	"spawnOnce",
	"spawnVisible",
	"SubagentSession",
	// 终端后端
	"detectTerminal",
	"getBackend",
	// 静默看门狗
	"InFlightToolTracker",
	"trackOnceEvent",
	"trackVisibleLine",
	// 超时配置
	"resolveSubagentTimeout",
	"resolveSubagentStallMs",
	// intercom 桥
	"buildIntercomBridge",
	"setOrchestratorNameResolver",
	"resolveOrchestratorName",
	// 模型持久化 + 恢复守卫（D2）
	"getSubagentModel",
	"setSubagentModel",
	"isSubagentModelRestored",
	"setSubagentModelRestored",
	"restoreSubagentModel",
	"resolveSelectedByLabel",
	// UI / 输出 / 状态
	"createSubagentWidget",
	"saveSubagentOutput",
	"readSubagentOutput",
	"createStateManager",
	"createUIUpdater",
	// workflow 工具与 utils
	"registerWorkflowTool",
	"findSessionFile",
	"getSubagentStatusSummary",
	"isSubagentSuccess",
	"isSystemicSubagentFailure",
	"buildSystemicFailureResult",
	"isEmptyPlaceholderOutput",
	"checkSessionJsonlTermination",
	"crossCheckOnceSessionJsonl",
	// agent 发现（单点收敛自 shared-utils）
	"discoverAgents",
	"getAgentDescription",
	"loadAgentDef",
];

describe("2.2 barrel 导出回归（D1 双入口边界）", () => {
	it("任务书点名的功能导出全部可达且为 Function/class", () => {
		for (const name of EXPECTED_FUNCTIONS) {
			expect(typeof (wfBarrel as Record<string, unknown>)[name], `barrel 导出 ${name} 应为 function`).toBe(
				"function",
			);
		}
	});

	it("常量导出类型正确（DEFAULT_SUBAGENT_TIMEOUT_MS 数值 / 占位数组 / agent 目录串）", () => {
		expect(typeof wfBarrel.DEFAULT_SUBAGENT_TIMEOUT_MS).toBe("number");
		expect(wfBarrel.DEFAULT_SUBAGENT_TIMEOUT_MS).toBeGreaterThan(0);
		expect(Array.isArray(wfBarrel.EMPTY_OUTPUT_PLACEHOLDERS)).toBe(true);
		expect(wfBarrel.EMPTY_OUTPUT_PLACEHOLDERS.length).toBeGreaterThan(0);
		// paths.ts：AGENT_DIR = ~/.pi/agent（可 PI_AGENT_DIR 覆盖），AGENTS_DIR = AGENT_DIR/agents
		expect(typeof wfBarrel.AGENT_DIR).toBe("string");
		expect(wfBarrel.AGENT_DIR.endsWith("agent")).toBe(true);
		expect(typeof wfBarrel.AGENTS_DIR).toBe("string");
		expect(wfBarrel.AGENTS_DIR.startsWith(wfBarrel.AGENT_DIR)).toBe(true);
		expect(wfBarrel.AGENTS_DIR.endsWith("agents")).toBe(true);
	});

	it("launcher 默认导出可独立加载（typeof function），且其注册面名不进 barrel（D1）", () => {
		expect(typeof launcherDefault).toBe("function");
		const barrel = wfBarrel as unknown as Record<string, unknown>;
		expect(barrel["subagentLauncher"]).toBeUndefined();
		expect(barrel["registerSubagentTool"]).toBeUndefined();
	});

	it("barrel 默认导出仍是 workflow 扩展入口（非 launcher 注册面）", () => {
		expect(typeof wfBarrel.default).toBe("function");
	});
});
