/**
 * 测试 fixture：写带真实首行（含 header.id）的父会话记录临时文件
 *
 * 背景（subagent-session-retention 9.1）：父会话 id 改读父记录首行 header.id
 * （readParentSessionId），不再从文件名尾段提取——parentSessionPath 必须
 * 指向真实可读、首行含 id 的文件，否则 resolveSubsessionFilePath 直接抛出。
 *
 * 首行形态对齐 pi 会话记录 header：
 * {"type":"session","cwd":"…","id":"<uuid>","timestamp":"…","version":…}
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

/** 构造 pi 会话记录首行 header（含 id） */
export function parentSessionHeader(id: string): string {
	return JSON.stringify({
		type: "session",
		cwd: "/tmp/proj",
		id,
		timestamp: "2026-11-30T12:00:00.000Z",
		version: 1,
	});
}

/**
 * 在新建临时目录下写父会话记录文件，返回文件路径。
 * 默认文件名含同名 id 尾段；测试「文件名与首行 id 分叉」时显式传 fileName。
 * extraLines 追加在首行之后（测「首行后有多行内容仍取首行 id」）。
 */
export function writeParentSessionFile(
	id: string,
	fileName?: string,
	extraLines: string[] = [],
): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-test-parent-"));
	const file = path.join(dir, fileName ?? `20261130-120000_${id}.jsonl`);
	fs.writeFileSync(
		file,
		[parentSessionHeader(id), ...extraLines].join("\n") + "\n",
		"utf-8",
	);
	return file;
}

/** 删除 writeParentSessionFile 创建的临时目录（传入其返回的文件路径） */
export function cleanupParentSessionFile(file: string): void {
	fs.rmSync(path.dirname(file), { recursive: true, force: true });
}

/**
 * 写任意内容的父会话记录文件（异常用例专用：无换行 / 非 JSON / 无 id 字段），
 * 返回文件路径；内容不自动补换行，由调用方控制。
 */
export function writeParentSessionFileRaw(content: string, fileName?: string): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-test-parent-"));
	const file = path.join(dir, fileName ?? "parent-raw.jsonl");
	fs.writeFileSync(file, content, "utf-8");
	return file;
}
