/**
 * 测试 subagent-session-config.ts — 子会话记录配置三层合并 + 父会话 id 提取
 *
 * 覆盖：默认值 / 全局覆盖 / 项目覆盖 / 两键独立省略 / 父会话 id 提取
 * （正斜杠、反斜杠、无尾段返回空）
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { join } from "node:path";
import { homedir } from "node:os";

// mock getEffectiveConfig（三层合并由 shared-utils 测试覆盖，这里只测读取与回退）
const { configMock } = vi.hoisted(() => ({
	configMock: {
		set: (v: any) => { (configMock as any).__v = v; },
		get: () => (configMock as any).__v,
	},
}));

vi.mock("@pi-atelier/shared-utils", () => ({
	getEffectiveConfig: vi.fn((section: string, defaults: any) => ({
		config: { ...defaults, ...(configMock.get() ?? {}) },
		sources: {},
	})),
}));

import {
	resolveSubagentSessionConfig,
	extractParentSessionId,
	DEFAULT_SUBSESSION_ROOT,
	DEFAULT_SESSION_RETENTION_DAYS,
	SUBAGENT_SESSION_DEFAULTS,
} from "../subagent-session-config";
import { getEffectiveConfig } from "@pi-atelier/shared-utils";

describe("resolveSubagentSessionConfig — 三层合并", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		configMock.set(undefined);
	});

	it("无任何配置时返回默认值：sessionRoot = ~/.pi/agent/subsessions/、保留 14 天", () => {
		const cfg = resolveSubagentSessionConfig("/cwd");
		expect(cfg.sessionRoot).toBe(join(homedir(), ".pi", "agent", "subsessions"));
		expect(cfg.sessionRetentionDays).toBe(14);
		expect(DEFAULT_SESSION_RETENTION_DAYS).toBe(14);
		expect(DEFAULT_SUBSESSION_ROOT).toBe(join(homedir(), ".pi", "agent", "subsessions"));
	});

	it("全局覆盖两键（configMock 模拟合并结果含全局层值）", () => {
		configMock.set({ sessionRoot: "D:/global/subs", sessionRetentionDays: 30 });
		const cfg = resolveSubagentSessionConfig("/cwd");
		expect(cfg.sessionRoot).toBe("D:/global/subs");
		expect(cfg.sessionRetentionDays).toBe(30);
	});

	it("项目覆盖胜出（configMock 模拟项目层压过全局层的合并结果）", () => {
		configMock.set({ sessionRoot: "/proj/.pi/subsessions", sessionRetentionDays: 30 });
		const cfg = resolveSubagentSessionConfig("/proj");
		expect(cfg.sessionRoot).toBe("/proj/.pi/subsessions");
		expect(cfg.sessionRetentionDays).toBe(30);
	});

	it("两键独立省略：只配 sessionRoot，保留天数仍走默认", () => {
		configMock.set({ sessionRoot: "D:/global/subs" });
		const cfg = resolveSubagentSessionConfig("/cwd");
		expect(cfg.sessionRoot).toBe("D:/global/subs");
		expect(cfg.sessionRetentionDays).toBe(14);
	});

	it("两键独立省略：只配 sessionRetentionDays，根目录仍走默认", () => {
		configMock.set({ sessionRetentionDays: 7 });
		const cfg = resolveSubagentSessionConfig("/cwd");
		expect(cfg.sessionRoot).toBe(join(homedir(), ".pi", "agent", "subsessions"));
		expect(cfg.sessionRetentionDays).toBe(7);
	});

	it("无效值回退默认：sessionRoot 空串/非字符串、sessionRetentionDays 非正数/非数字", () => {
		configMock.set({ sessionRoot: "", sessionRetentionDays: 0 });
		let cfg = resolveSubagentSessionConfig("/cwd");
		expect(cfg.sessionRoot).toBe(join(homedir(), ".pi", "agent", "subsessions"));
		expect(cfg.sessionRetentionDays).toBe(14);

		configMock.set({ sessionRoot: 123, sessionRetentionDays: -1 });
		cfg = resolveSubagentSessionConfig("/cwd");
		expect(cfg.sessionRoot).toBe(join(homedir(), ".pi", "agent", "subsessions"));
		expect(cfg.sessionRetentionDays).toBe(14);

		configMock.set({ sessionRetentionDays: "7" });
		cfg = resolveSubagentSessionConfig("/cwd");
		expect(cfg.sessionRetentionDays).toBe(14);
	});

	it("经 getEffectiveConfig 三层合并读取（section/defaults/cwd 传递）", () => {
		resolveSubagentSessionConfig("/proj/dir");
		expect(getEffectiveConfig).toHaveBeenCalledWith(
			"subagent",
			SUBAGENT_SESSION_DEFAULTS,
			"/proj/dir",
		);
		expect(SUBAGENT_SESSION_DEFAULTS).toEqual({
			sessionRoot: join(homedir(), ".pi", "agent", "subsessions"),
			sessionRetentionDays: 14,
		});
	});
});

describe("extractParentSessionId — 父会话 id 提取", () => {
	it("正斜杠路径：取尾段 _<sid>.jsonl 的 sid", () => {
		const p = "/home/x/.pi/agent/sessions/my-slug/2026-05-06T13-19-48-435Z_019dfd71-d2d3-74e9-828b-a6993e2a5f4a.jsonl";
		expect(extractParentSessionId(p)).toBe("019dfd71-d2d3-74e9-828b-a6993e2a5f4a");
	});

	it("Windows 反斜杠路径：分隔符不参与 sid", () => {
		const p = "C:\\Users\\x\\.pi\\agent\\sessions\\my-slug\\2026-05-06T13-19-48-435Z_019dfd71-d2d3-74e9-828b-a6993e2a5f4a.jsonl";
		expect(extractParentSessionId(p)).toBe("019dfd71-d2d3-74e9-828b-a6993e2a5f4a");
	});

	it("混合分隔符路径（Windows 常见形态）", () => {
		const p = "C:\\Users\\x/.pi/agent/sessions\\slug\\pfx_abcd1234.jsonl";
		expect(extractParentSessionId(p)).toBe("abcd1234");
	});

	it("无尾段（文件名无下划线）返回空串", () => {
		expect(extractParentSessionId("/x/y/abcd.jsonl")).toBe("");
	});

	it("无 .jsonl 后缀返回空串", () => {
		expect(extractParentSessionId("/x/y/prefix_abcd.txt")).toBe("");
	});

	it("sid 段为空（prefix_.jsonl）返回空串", () => {
		expect(extractParentSessionId("/x/y/prefix_.jsonl")).toBe("");
	});

	it("空输入返回空串，不抛", () => {
		expect(extractParentSessionId("")).toBe("");
	});

	it("前缀含连字符不影响提取（真实 sessions 文件名形态）", () => {
		const p = "C:\\Users\\Administrator\\.pi\\agent\\sessions\\--C--Users-ADMINI~1-Temp-pi-2860--\\2026-05-06T13-19-48-456Z_019dfd71-d2e8-71af-9cb4-e341f5f0fa98.jsonl";
		expect(extractParentSessionId(p)).toBe("019dfd71-d2e8-71af-9cb4-e341f5f0fa98");
	});
});
