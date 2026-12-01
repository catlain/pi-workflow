/**
 * 分屏启动脚本的 shell 路径——单一解析口（WezTerm / tmux 两个终端后端共用）。
 *
 * 经 pi 核心 `getShellConfig` 解析（与主会话 bash 工具同一解析器：用户 shellPath →
 * Git Bash 已知路径 → PATH；主会话另会传入 settings 的 shellPath，分屏侧拿不到该设置、不传）。
 *
 * SHALL NOT 用裸 "bash"：新分屏继承的 PATH 可能把 bash 解析到 WSL 启动器别名
 * （WindowsApps\bash.exe），启动脚本 1 秒 rc=127、分屏秒关，对外签名是
 * 「session.jsonl 缺失（子进程未建立会话）」（2026-11-30「派生即死」事故，
 * pi-workflow 自 2026-08-18 起一直传裸名，靠 PATH 顺序侥幸）。
 *
 * 解析失败即抛（fail-loud），不再产生「分屏开了又秒关」的静默形态；
 * 每次 spawn 现解析，不缓存到模块加载期。
 */
import { getShellConfig } from "@earendil-works/pi-coding-agent";

export function shellPathForPane(): string {
	return getShellConfig().shell;
}
