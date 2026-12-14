/**
 * WezTerm 分屏后端
 *
 * 分屏策略：
 *   第 1 个子代理 --right（左右分，保留宽度）
 *   第 2+ 个子代理从第 1 个子 pane --bottom（上下分，宽度不变）
 *
 * 通过进程内 Map 记录主 pane → 第 1 个子 pane 的映射关系（随 pi 进程生死，
 * 不落盘、不跨进程持久化），只认自己创建的子 pane，不会误用其他会话的 pane。
 * 锚点使用前按实时 pane 列表校验：合法 ⇔ 存活 ∧ 同 window_id ∧ 同 tab_id
 * ∧ ≠ 主 pane；不合法/无法校验 → 清记录、回落首屏分支（fail-safe）。
 */

import { execFileSync, execSync } from "node:child_process";
import { shellPathForPane } from "./shell-path";
import type { TermBackend } from "./term-backend";

interface WezPaneInfo {
	pane_id: number;
	window_id: number;
	tab_id: number;
}

/** 主 pane → 第 1 个子 pane 的映射（进程内生命周期） */
const firstSubPaneMap = new Map<string, string>();

/** 实时 pane 列表（cli list --format json）；失败/解析失败返回 null，不抛 */
function listWezPanes(): WezPaneInfo[] | null {
	try {
		const list = execSync("wezterm cli list --format json", {
			encoding: "utf8",
		}).trim();
		return JSON.parse(list) as WezPaneInfo[];
	} catch {
		return null;
	}
}

/**
 * 锚点取出并校验（take：取出记录并校验，仅存在记录时被 splitPane 调用，
 * 首屏分支零额外 CLI 开销）：
 * 合法 ⇔ 记录 pane 存活 ∧ 与主 pane 同 window_id ∧ 同 tab_id ∧ ≠ 主 pane。
 * 主 pane 不在列表（WEZTERM_PANE 失效）或 cli list 失败 → 无法校验。
 * 任何不合法/无法校验 → 消耗记录（删除）、返回 null（回落首屏分支），异常不上抛。
 */
function takeFirstSubPane(mainPaneId: string): string | null {
	const firstSubPaneId = firstSubPaneMap.get(mainPaneId);
	if (firstSubPaneId === undefined) return null;
	const panes = listWezPanes();
	const main = panes?.find((p) => String(p.pane_id) === mainPaneId);
	const anchor = panes?.find((p) => String(p.pane_id) === firstSubPaneId);
	const valid =
		main !== undefined &&
		anchor !== undefined &&
		main.window_id === anchor.window_id &&
		main.tab_id === anchor.tab_id &&
		firstSubPaneId !== mainPaneId;
	if (!valid) firstSubPaneMap.delete(mainPaneId);
	return valid ? firstSubPaneId : null;
}

/** 检查 wezterm pane 是否存活 */
function isWezPaneAlive(paneId: string): boolean {
	const panes = listWezPanes();
	return panes?.some((p) => String(p.pane_id) === paneId) ?? false;
}

export const weztermBackend: TermBackend = {
	splitPane(cwd: string, command: string): string {
		const currentPane = process.env.WEZTERM_PANE;
		let args: string[];

		// 查找我们之前创建的第 1 个子 pane，并按实时列表校验（同 window 同 tab）
		const firstSub = currentPane ? takeFirstSubPane(currentPane) : null;

		if (!firstSub) {
			// 第 1 个子代理：从主 pane 左右分
			args = ["cli", "split-pane", "--right", "--cwd", cwd];
			if (currentPane) args.push("--pane-id", currentPane);
		} else {
			// 第 2+ 个子代理：从第 1 个子 pane 上下分
			args = [
				"cli",
				"split-pane",
				"--bottom",
				"--cwd",
				cwd,
				"--pane-id",
				firstSub,
			];
		}
		// shell 路径经 pi 核心解析，不传裸 bash（见 shell-path.ts）
		args.push("--", shellPathForPane(), command);

		const newPaneId = execFileSync("wezterm", args, {
			encoding: "utf8",
		}).trim();

		// 第 1 个子代理创建后，记录映射（进程内）
		if (!firstSub && currentPane) {
			firstSubPaneMap.set(currentPane, newPaneId);
		}

		return newPaneId;
	},
	killPane(paneId: string): void {
		try {
			execSync(`wezterm cli kill-pane --pane-id ${paneId}`, {
				stdio: "pipe",
			});
		} catch {
			/* ignore */
		}
	},
	isPaneAlive(paneId: string): boolean {
		return isWezPaneAlive(paneId);
	},
};
