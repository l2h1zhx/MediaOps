/**
 * 错误提示与帮助入口。
 *
 * 这里的链接指向本项目自己的文档与仓库，不再包含任何第三方推广信息。
 * 可以在 config.json 中设置 "helpLinks": false 关闭提示。
 */

const REPO_URL = process.env.MEDIAOPS_REPO_URL || '';

/** 生成帮助文档链接（相对仓库的 docs 路径） */
export function docUrl(path = '') {
  if (!REPO_URL) return '';
  const clean = String(path).replace(/^\/+/, '');
  return clean ? `${REPO_URL}/blob/main/docs/${clean}` : `${REPO_URL}/tree/main/docs`;
}

/** 是否显示帮助提示 */
export const helpOn = (cfg) => !cfg || cfg.helpLinks !== false;

/** 排错提示文案：只给可操作的排查方向，不带推广 */
export function troubleHint(stage = '') {
  const lines = ['💡 排查方向：'];
  if (stage) lines.push(`- 出错环节：${stage}`);
  lines.push('- 确认专用 Chrome 已启动且账号处于登录状态');
  lines.push('- 运行 hub.mjs doctor 查看各平台体检结果');
  lines.push('- 平台改版会导致选择器失效，需更新平台适配器');
  return lines.join('\n');
}
