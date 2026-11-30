/**
 * 测试 sweepSubsessions — 子会话记录保留期清扫（subagent-session-retention 节 5.1/5.3）
 *
 * 夹具隔离 tmpRoot（mkdtemp 独立目录），真实 ~/.pi/agent/subsessions/ 零触碰。
 * 锚点语义：目录内条目最大 mtime——运行中形态 = 目录自身 mtime 旧（Windows 写
 * 内容不刷新父目录 mtime）+ 条目 mtime 新（记录持续 append），用 utimesSync 制造。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { sweepSubsessions } from "../subsession-sweep";

const DAY = 24 * 60 * 60 * 1000;
const RETENTION_MS = 14 * DAY;
const PARENT_ID = "abcdef12-3456-7890-abcd-ef0123456789";

// ESM namespace 不可 spyOn：vi.mock 部分替换 rmSync / readdirSync（其余保留真实）
const holder = vi.hoisted(() => ({
	origRm: null as any,
	origReaddir: null as any,
}));
vi.mock("node:fs", async (importOriginal) => {
	const actual = (await importOriginal()) as any;
	holder.origRm = actual.rmSync;
	holder.origReaddir = actual.readdirSync;
	return {
		...actual,
		rmSync: vi.fn((t: any, o: any) => holder.origRm(t, o)),
		readdirSync: vi.fn((...a: any[]) => holder.origReaddir(...a)),
	};
});
const rmMock = vi.mocked(fs.rmSync);
const readdirMock = vi.mocked(fs.readdirSync);

const mkRoot = () => fs.mkdtempSync(path.join(os.tmpdir(), "pi-subsession-sweep-"));

/** 家族目录 + 内部一条子会话记录 */
const mkFamily = (root: string, parentId: string): string => {
	const dir = path.join(root, parentId);
	fs.mkdirSync(dir, { recursive: true });
	fs.writeFileSync(path.join(dir, "20261130-120000-pv-executor-a1b2.jsonl"), '{"type":"message"}\n');
	return dir;
};

/** 把目标及其内部全部条目的 atime/mtime 回拨指定毫秒 */
const backdateTree = (target: string, ms: number) => {
	const past = new Date(Date.now() - ms);
	fs.utimesSync(target, past, past);
	if (!fs.lstatSync(target).isDirectory()) return;
	for (const entry of fs.readdirSync(target)) {
		fs.utimesSync(path.join(target, entry), past, past);
	}
};

describe("sweepSubsessions（保留期清扫，节 5.1/5.3）", () => {
	let errSpy: ReturnType<typeof vi.spyOn>;

	beforeEach(() => {
		vi.clearAllMocks();
		errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("超龄整目录删除：条目最大 mtime 超过保留期 → 整个 <父id>/ 目录被删（含全部记录）", () => {
		const root = mkRoot();
		try {
			const stale = mkFamily(root, PARENT_ID);
			backdateTree(stale, RETENTION_MS + 3600_000);

			sweepSubsessions(root, RETENTION_MS);

			expect(fs.existsSync(stale)).toBe(false);
		} finally { fs.rmSync(root, { recursive: true, force: true }); }
	});

	it("未超龄保留：条目最大 mtime 在保留期内 → 目录与记录原样保留", () => {
		const root = mkRoot();
		try {
			const fresh = mkFamily(root, PARENT_ID);
			backdateTree(fresh, 1 * DAY);

			sweepSubsessions(root, RETENTION_MS);

			expect(fs.existsSync(fresh)).toBe(true);
			expect(fs.readdirSync(fresh)).toContain("20261130-120000-pv-executor-a1b2.jsonl");
		} finally { fs.rmSync(root, { recursive: true, force: true }); }
	});

	it("运行中目录不误删：目录自身 mtime 超龄但条目 mtime 新鲜 → 以条目最大 mtime 为锚点，不删", () => {
		const root = mkRoot();
		try {
			const running = mkFamily(root, PARENT_ID);
			// 目录自身 mtime 回拨 20 天（Windows 写内容不刷新父目录 mtime 的形态）
			backdateTree(running, RETENTION_MS + 6 * DAY);
			// 但 session.jsonl 5 分钟前刚 append（子代理仍在运行）
			fs.writeFileSync(path.join(running, "session.jsonl"), "later line\n");
			const recent = new Date(Date.now() - 5 * 60_000);
			fs.utimesSync(path.join(running, "session.jsonl"), recent, recent);

			sweepSubsessions(root, RETENTION_MS);

			expect(fs.existsSync(running)).toBe(true);
			expect(fs.readdirSync(running)).toHaveLength(2);
		} finally { fs.rmSync(root, { recursive: true, force: true }); }
	});

	it("root 不存在直接返回：不抛、不创建（真实 ~/.pi/agent/subsessions/ 首次使用前形态）", () => {
		const missing = path.join(os.tmpdir(), `pi-subsession-sweep-missing-${Date.now()}`);
		expect(() => sweepSubsessions(missing, RETENTION_MS)).not.toThrow();
		expect(fs.existsSync(missing)).toBe(false);
		expect(errSpy).not.toHaveBeenCalled(); // ENOENT 属常态：静默无留痕
	});

	it("root 下非目录条目不触碰：普通文件（即使超龄）保留", () => {
		const root = mkRoot();
		try {
			const stray = path.join(root, "stray.txt");
			fs.writeFileSync(stray, "x");
			backdateTree(stray, RETENTION_MS * 2);

			sweepSubsessions(root, RETENTION_MS);

			expect(fs.existsSync(stray)).toBe(true);
		} finally { fs.rmSync(root, { recursive: true, force: true }); }
	});

	it("单个目录删除失败：留痕并继续扫描其余目录（逐目录容错）", () => {
		const root = mkRoot();
		try {
			const poisoned = mkFamily(root, PARENT_ID);
			const stale = mkFamily(root, "11111111-2222-3333-4444-555555555555");
			backdateTree(poisoned, RETENTION_MS * 2);
			backdateTree(stale, RETENTION_MS * 2);
			rmMock.mockImplementation(((target: any, opts: any) => {
				if (String(target) === poisoned) throw Object.assign(new Error("EPERM"), { code: "EPERM" });
				return holder.origRm(target, opts);
			}) as any);

			sweepSubsessions(root, RETENTION_MS);

			expect(fs.existsSync(poisoned)).toBe(true); // 失败目录保留（下轮再试）
			expect(fs.existsSync(stale)).toBe(false);   // 后续目录继续处理
			expect(errSpy).toHaveBeenCalledTimes(1);    // 删除失败留痕
		} finally {
			rmMock.mockImplementation(((t: any, o: any) => holder.origRm(t, o)) as any);
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	it("扫描失败（readdirSync 抛非 ENOENT）：不向上传播且留痕", () => {
		const root = mkRoot();
		try {
			readdirMock.mockImplementation(((...a: any[]) => {
				const p = String(a[0]);
				if (p === root) throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
				return holder.origReaddir(...(a as [string]));
			}) as any);

			expect(() => sweepSubsessions(root, RETENTION_MS)).not.toThrow();
			expect(errSpy).toHaveBeenCalledTimes(1);
			expect(String(errSpy.mock.calls[0][0])).toContain("[subsession-sweep]");
		} finally {
			readdirMock.mockImplementation(((...a: any[]) => holder.origReaddir(...(a as [string]))) as any);
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	it("空 root（存在但无条目）不抛、无动作", () => {
		const root = mkRoot();
		try {
			expect(() => sweepSubsessions(root, RETENTION_MS)).not.toThrow();
			expect(errSpy).not.toHaveBeenCalled();
		} finally { fs.rmSync(root, { recursive: true, force: true }); }
	});
});
