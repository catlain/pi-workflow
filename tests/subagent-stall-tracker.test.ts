/**
 * 测试 subagent-stall-tracker.ts — InFlightToolTracker 单元测（任务书 4.1）
 *
 * 覆盖六语义点：硬死线计算（timeout 秒→毫秒换算）/ end 按 id 清除 /
 * protectionUntil 并发多工具取最小未过期 / 无 timeout 不豁免 / 同 id 幂等覆盖 /
 * clearAll 防泄漏。
 *
 * tracker 是纯状态容器（startedAt / now 均由调用方传入，零时钟依赖）——
 * 本文件不用 fake timers，时间全部显式传值。
 */
import { describe, it, expect } from "vitest";

import { InFlightToolTracker } from "../subagent-stall-tracker";

describe("InFlightToolTracker — onToolStart 硬死线计算（timeout 换算毫秒）", () => {
	it("timeoutSec 秒 × 1000 换算：保护窗右端 = startedAt + timeout×1000 + stallMs", () => {
		const t = new InFlightToolTracker();
		// timeoutSec=0.5（500ms）小数形态精确验证换算，startedAt=10_000
		t.onToolStart({ toolCallId: "t1", toolName: "bash", timeoutSec: 0.5, startedAt: 10_000 });

		// stallMs=0：保护窗即硬死线本身（纯换算验证）
		expect(t.protectionUntil(10_400, 0)).toBe(10_500);
		expect(t.protectionUntil(10_499, 1)).toBe(10_501);
		// 开区间：now ≥ 硬死线 + stallMs 即不豁免
		expect(t.protectionUntil(10_501, 1)).toBeNull();
	});

	it("整数秒形态：timeout=900 → 保护窗 = start + 900_000 + stallMs", () => {
		const t = new InFlightToolTracker();
		t.onToolStart({ toolCallId: "t1", toolName: "bash", timeoutSec: 900, startedAt: 1_000 });

		expect(t.protectionUntil(1_000, 300_000)).toBe(1_201_000); // 1_000+900_000+300_000
		expect(t.protectionUntil(1_200_999, 300_000)).toBe(1_201_000); // 窗内仍豁免
		expect(t.protectionUntil(1_201_000, 300_000)).toBeNull(); // 窗口到期（开区间）
	});
});

describe("InFlightToolTracker — onToolEnd 按 id 清除", () => {
	it("end 后条目清除：保护窗立即失效；未知 id 静默忽略不抛错不误删", () => {
		const t = new InFlightToolTracker();
		t.onToolStart({ toolCallId: "t1", toolName: "bash", timeoutSec: 900, startedAt: 0 });
		expect(t.protectionUntil(0, 300_000)).not.toBeNull();

		t.onToolEnd("t1");
		expect(t.protectionUntil(0, 300_000)).toBeNull();

		// 未知 id：静默忽略，不影响其他在途条目
		expect(() => t.onToolEnd("never-started")).not.toThrow();
		t.onToolStart({ toolCallId: "t2", toolName: "read", timeoutSec: 10, startedAt: 0 });
		t.onToolEnd("never-started");
		expect(t.protectionUntil(5_000, 1_000)).toBe(11_000); // t2 条目完好（5_000+10_000+1_000）
	});
});

describe("InFlightToolTracker — protectionUntil 并发多工具取最小未过期", () => {
	it("多在途：返回满足谓词者的最早到期（min(hardDeadline) + stallMs）", () => {
		const t = new InFlightToolTracker();
		t.onToolStart({ toolCallId: "t1", toolName: "bash", timeoutSec: 600, startedAt: 0 }); // deadline 600_000
		t.onToolStart({ toolCallId: "t2", toolName: "read", timeoutSec: 100, startedAt: 0 }); // deadline 100_000

		// 两者均未过期 → min(600_000, 100_000) + 30_000
		expect(t.protectionUntil(50_000, 30_000)).toBe(130_000);
		// t2 已过期（50_000+100_000+30_000=180_000 ≤ 500_000）被跳过，仅 t1 豁免
		expect(t.protectionUntil(500_000, 30_000)).toBe(630_000);
	});

	it("end 清除短窗工具后，保护窗切换到剩余最长者", () => {
		const t = new InFlightToolTracker();
		t.onToolStart({ toolCallId: "t1", toolName: "bash", timeoutSec: 600, startedAt: 0 });
		t.onToolStart({ toolCallId: "t2", toolName: "read", timeoutSec: 100, startedAt: 0 });

		t.onToolEnd("t2");
		expect(t.protectionUntil(50_000, 30_000)).toBe(630_000);

		t.onToolEnd("t1");
		expect(t.protectionUntil(50_000, 30_000)).toBeNull();
	});
});

describe("InFlightToolTracker — 无 timeout 不豁免", () => {
	it.each([
		["缺失 undefined", undefined],
		["0", 0],
		["负数 -5", -5],
		["NaN", Number.NaN],
		["Infinity", Number.POSITIVE_INFINITY],
		["字符串 \"900\"", "900"],
		["null", null],
	])("timeoutSec=%s → 无硬死线，protectionUntil 恒 null（回到现状误杀线）", (_label, v) => {
		const t = new InFlightToolTracker();
		t.onToolStart({ toolCallId: "t1", toolName: "bash", timeoutSec: v as unknown, startedAt: 0 });
		expect(t.protectionUntil(0, 300_000)).toBeNull();
		expect(t.protectionUntil(299_999, 300_000)).toBeNull();
	});
});

describe("InFlightToolTracker — 同 id 幂等覆盖", () => {
	it("同 id 重复 start 以最后一次为准（旧硬死线不再豁免）", () => {
		const t = new InFlightToolTracker();
		t.onToolStart({ toolCallId: "t1", toolName: "bash", timeoutSec: 900, startedAt: 0 }); // deadline 900_000
		t.onToolStart({ toolCallId: "t1", toolName: "bash", timeoutSec: 60, startedAt: 1_000 }); // 覆盖 → deadline 61_000

		// 覆盖后保护窗按新条目：61_000 + 30_000 = 91_000（若未覆盖应为 900_000+30_000）
		expect(t.protectionUntil(50_000, 30_000)).toBe(91_000);
		// 旧 900s 窗口不再生效：now=100_000 已超出新窗（91_000）
		expect(t.protectionUntil(100_000, 30_000)).toBeNull();
	});
});

describe("InFlightToolTracker — clearAll 防泄漏", () => {
	it("整表清空：所有在途条目保护窗失效；清空后 tracker 可重用", () => {
		const t = new InFlightToolTracker();
		t.onToolStart({ toolCallId: "t1", toolName: "bash", timeoutSec: 900, startedAt: 0 });
		t.onToolStart({ toolCallId: "t2", toolName: "read", timeoutSec: 600, startedAt: 0 });
		expect(t.protectionUntil(0, 300_000)).not.toBeNull();

		t.clearAll();
		expect(t.protectionUntil(0, 300_000)).toBeNull();

		// 重用：clearAll 后正常接收新条目（close 后复用同实例场景防御）
		t.onToolStart({ toolCallId: "t3", toolName: "bash", timeoutSec: 5, startedAt: 0 }); // deadline 5_000
		expect(t.protectionUntil(1_000, 1_000)).toBe(6_000); // 5_000 + 1_000
		t.clearAll();
		expect(t.protectionUntil(1_000, 1_000)).toBeNull();
	});
});
