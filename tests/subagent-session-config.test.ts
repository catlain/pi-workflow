/**
 * 测试 subagent-session-config.ts — 子会话记录配置三层合并 + 父会话 id 读取
 *
 * 覆盖：默认值 / 全局覆盖 / 项目覆盖 / 两键独立省略 / 父会话 id 读取
 * （9.1 修订：父会话 id 改读父记录首行 header.id，不再从文件名尾段提取；
 * 读取失败/无换行/无 id 字段一律抛出不兜底）
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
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
	readParentSessionId,
	DEFAULT_SUBSESSION_ROOT,
	DEFAULT_SESSION_RETENTION_DAYS,
	SUBAGENT_SESSION_DEFAULTS,
} from "../subagent-session-config";
import { getEffectiveConfig } from "@pi-atelier/shared-utils";
import { writeParentSessionFile, cleanupParentSessionFile, writeParentSessionFileRaw } from "./parent-session-fixture";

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

describe("readParentSessionId — 父会话 id 读取（父记录首行 header.id）", () => {
	const REAL_ID = "019dfd71-d2e8-71af-9cb4-e341f5f0fa98";
	const OTHER_ID = "019dfd71-d2d3-74e9-828b-a6993e2a5f4a";
	let parentPath: string | undefined;

	// fixture 文件用完即删（mkdtemp 临时目录，测试互不干扰）
	function writeFixture(id: string, fileName?: string, extraLines: string[] = []): string {
		parentPath = writeParentSessionFile(id, fileName, extraLines);
		return parentPath;
	}

	// eslint 不适用于测试文件的清理收尾：afterEach 统一删本组 fixture，避免残留
	afterEach(() => {
		if (parentPath) {
			cleanupParentSessionFile(parentPath);
			parentPath = undefined;
		}
	});

	it("首行 header.id 正常返回（pi 会话记录真实形态）", () => {
		const p = writeFixture(REAL_ID);
		expect(readParentSessionId(p)).toBe(REAL_ID);
	});

	it("首行后有多行内容 → 仍取首行 id（不读全文）", () => {
		const p = writeFixture(REAL_ID, undefined, [
			JSON.stringify({ type: "message", role: "assistant", text: "body" }),
			JSON.stringify({ type: "message", role: "user", text: "hi" }),
		]);
		expect(readParentSessionId(p)).toBe(REAL_ID);
	});

	it("回归：文件名尾段 UUID ≠ 首行 id → 取首行 id（不从文件名提取）", () => {
		const p = writeFixture(REAL_ID, `20261130-120000_${OTHER_ID}.jsonl`);
		expect(readParentSessionId(p)).toBe(REAL_ID);
	});

	it("回归：文件名无 UUID 尾段（parent.jsonl）→ 取首行 id", () => {
		const p = writeFixture(REAL_ID, "parent.jsonl");
		expect(readParentSessionId(p)).toBe(REAL_ID);
	});

	it("文件不存在 → 抛出（不兜底）", () => {
		expect(() => readParentSessionId("/nonexistent-dir-no-way/parent-session.jsonl")).toThrow();
	});

	it("首行无换行（单行无结尾换行符）→ 抛出", () => {
		const p = writeParentSessionFileRaw(JSON.stringify({ type: "session", id: REAL_ID }));
		expect(() => readParentSessionId(p)).toThrow(/无换行/);
		cleanupParentSessionFile(p);
	});

	it("首行非 JSON → 抛出（SyntaxError 自然上抛）", () => {
		const p = writeParentSessionFileRaw("not-a-json-line\n");
		expect(() => readParentSessionId(p)).toThrow();
		cleanupParentSessionFile(p);
	});

	it("首行 JSON 无 id 字段 → 抛出（不返回 undefined）", () => {
		const p = writeParentSessionFileRaw(JSON.stringify({ type: "session", cwd: "/x" }) + "\n");
		expect(() => readParentSessionId(p)).toThrow(/无 id 字段/);
		cleanupParentSessionFile(p);
	});
});
