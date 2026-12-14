/**
 * 2.4 示例 agent 文件测试 — examples/agents/example-researcher.md
 *
 * 验证面（tasks.md §2.4）：
 *   1. 示例文件存在，frontmatter 声明 name / description / tools 只读白名单；
 *   2. 示例 agent 不被 discoverAgents 自动发现（不在扫描面，安装后对子代理可见）；
 *   3. 复制到 {cwd}/.pi/agents/ 后 loadAgentDef 可正确解析（手动启用路径）。
 *
 * 先例：tests/subagent-model.test.ts（真实 discover/load API + 临时目录，
 * 不读写真实 ~/.pi/agent/**；homedir 不重定向，显式传 cwd 隔离项目级扫描面）。
 */
import { afterAll, describe, expect, it } from "vitest";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { discoverAgents, loadAgentDef } from "@pi-atelier/shared-utils";

const PKG_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const EXAMPLE_REL = join("examples", "agents", "example-researcher.md");
const EXAMPLE_FILE = join(PKG_ROOT, EXAMPLE_REL);

// 跨机器防御：全局目录若已有同名 agent（用户手动启用过），跳过负断言
const GLOBAL_SAME_NAME = [
	join(homedir(), ".pi", "agent", "agents", "example-researcher.md"),
	join(homedir(), ".agents", "agents", "example-researcher.md"),
];

let tmpRoot = "";
afterAll(() => {
	if (tmpRoot) rmSync(tmpRoot, { recursive: true, force: true });
});

describe("示例 agent 文件（example-researcher）", () => {
	it("示例文件存在，frontmatter 声明 name/description/tools 只读白名单", () => {
		expect(existsSync(EXAMPLE_FILE)).toBe(true);
		const raw = readFileSync(EXAMPLE_FILE, "utf-8");
		expect(raw).toContain("name: example-researcher");
		expect(raw).toContain("description:");
		// 工具白名单：只读集合，且无 write/edit 等写类工具
		expect(raw).toContain('tools: "read,grep,find,ls"');
		expect(raw).not.toMatch(/tools:[^\n]*\b(write|edit|bash)\b/);
	});

	it("未被安装时不出现在 discoverAgents 扫描面（包内 examples/ 不在扫描范围）", () => {
		if (GLOBAL_SAME_NAME.some((p) => existsSync(p))) return;
		const names = discoverAgents(PKG_ROOT);
		expect(names).not.toContain("example-researcher");
	});

	it("复制到 {cwd}/.pi/agents/ 后 discoverAgents 可发现、loadAgentDef 可解析", () => {
		tmpRoot = mkdtempSync(join(tmpdir(), "wf-example-agents-"));
		const targetDir = join(tmpRoot, ".pi", "agents");
		mkdirSync(targetDir, { recursive: true });
		copyFileSync(EXAMPLE_FILE, join(targetDir, "example-researcher.md"));

		expect(discoverAgents(tmpRoot)).toContain("example-researcher");

		const def = loadAgentDef("example-researcher", tmpRoot);
		expect(def).toBeDefined();
		expect(def?.name).toBe("example-researcher");
		// 只读工具白名单，顺序与 frontmatter 声明一致
		expect(def?.tools).toEqual(["read", "grep", "find", "ls"]);
		expect(def?.systemPrompt).toContain("只读");
		// 示例不强制 model / thinking
		expect(def?.model).toBeUndefined();
		expect(def?.thinking).toBeUndefined();
	});
});
