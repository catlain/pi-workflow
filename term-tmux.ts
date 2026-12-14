/**
 * tmux 分屏后端
 *
 * 分屏策略与 WezTerm 相同：
 *   第 1 个子代理左右分，第 2+ 个从第 1 个子 pane 上下分。
 *
 * 通过进程内 Map 记录主 pane → 第 1 个子 pane 的映射关系（随 pi 进程生死，
 * 不落盘、不跨进程持久化），只认自己创建的子 pane，不会误用其他会话的 pane。
 * 锚点使用前按主 pane 所在 window 的实时 pane id 集合校验（一条 list-panes
 * 命令同时覆盖存活、同 window、同 server 语义）：合法 ⇔ 记录在集合内
 * ∧ ≠ 主 pane；不合法/无法校验 → 清记录、回落首屏分支（fail-safe）。
 */

import { execFileSync, execSync } from "node:child_process";
import { shellPathForPane } from "./shell-path";
import type { TermBackend } from "./term-backend";

/** 主 pane → 第 1 个子 pane 的映射（进程内生命周期） */
const firstSubPaneMap = new Map<string, string>();

/**
 * 锚点取出并校验（take：取出记录并校验，仅存在记录时被 splitPane 调用，
 * 首屏分支零额外 CLI 开销）：
 * `list-panes -t <TMUX_PANE> -F '#{pane_id}'` 输出主 pane 所在 window 的
 * pane id 集合，合法 ⇔ 记录在集合内 ∧ ≠ 主 pane。
 * 任何不合法/无法校验（命令失败等）→ 消耗记录（删除）、返回 null（回落首屏分支），
 * 异常不上抛。
 */
function takeFirstSubPane(mainPaneId: string): string | null {
	const firstSubPaneId = firstSubPaneMap.get(mainPaneId);
	if (firstSubPaneId === undefined) return null;
	try {
		const windowPanes = execSync(
			`tmux list-panes -t ${mainPaneId} -F '#{pane_id}'`,
			{ encoding: "utf8", stdio: "pipe" },
		)
			.trim()
			.split(/\r?\n/);
		const valid =
			windowPanes.includes(firstSubPaneId) && firstSubPaneId !== mainPaneId;
		if (!valid) firstSubPaneMap.delete(mainPaneId);
		return valid ? firstSubPaneId : null;
	} catch {
		firstSubPaneMap.delete(mainPaneId);
		return null;
	}
}

export const tmuxBackend: TermBackend = {
	splitPane(_cwd: string, command: string): string {
		const fromPane = process.env.TMUX_PANE;
		let args: string[];

		// 查找我们之前创建的第 1 个子 pane，并按所在 window 的 pane 集合校验
		const firstSub = fromPane ? takeFirstSubPane(fromPane) : null;

		if (!firstSub) {
			// 第 1 个子代理：左右分
			args = ["split-window", "-h", "-d"];
			if (fromPane) args.push("-t", fromPane);
		} else {
			// 第 2+ 个子代理：从第 1 个子 pane 上下分
			args = ["split-window", "-v", "-d", "-t", firstSub];
		}
		// shell 路径经 pi 核心解析，不传裸 bash（见 shell-path.ts）
		args.push("-P", "-F", "#{pane_id}", shellPathForPane(), command);

		const newPaneId = execFileSync("tmux", args, { encoding: "utf8" }).trim();

		// 第 1 个子代理创建后，记录映射（进程内）
		if (!firstSub && fromPane) {
			firstSubPaneMap.set(fromPane, newPaneId);
		}

		return newPaneId;
	},
	killPane(paneId: string): void {
		try {
			execSync(`tmux kill-pane -t ${paneId}`, { stdio: "pipe" });
		} catch {
			/* ignore */
		}
	},
	isPaneAlive(paneId: string): boolean {
		try {
			execSync(`tmux list-panes -t ${paneId}`, { stdio: "pipe" });
			return true;
		} catch {
			return false;
		}
	},
};
