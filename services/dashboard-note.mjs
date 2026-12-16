/**
 * 仪表盘文本块更新（盯盘状态条 / 复盘周叙事）
 *
 * 飞书仪表盘的日期筛选是静态 ExactDate，做不了「本周」动态口径；
 * 因此把需要动态口径的文字结论交给采集 job 每天/每周重写文本块。
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';

const LARK = process.env.MEDIAOPS_LARK_CLI
  || path.join(process.env.HOME || '', '.workbuddy/binaries/node/cli-connector-packages/bin/lark-cli');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function run(args) {
  const r = spawnSync(LARK, args, { encoding: 'utf8' });
  try { return JSON.parse(r.stdout); } catch { return { ok: false, error: (r.stderr || r.stdout || '').slice(0, 200) }; }
}

export function baseToken() {
  const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'config.json'), 'utf8'));
  return cfg?.feishu?.base_app_token || '';
}

/** 按屏名 + 块名定位并更新文本，返回是否成功（找不到块时静默失败，不阻断主流程） */
export function updateTextBlock(dashboardName, blockName, text) {
  const B = baseToken();
  if (!B) return false;
  const dl = run(['base', '+dashboard-list', '--base-token', B]);
  const did = (dl?.data?.items || []).find((d) => d.name === dashboardName)?.dashboard_id;
  if (!did) return false;
  const bl = run(['base', '+dashboard-block-list', '--base-token', B, '--dashboard-id', did]);
  const blockId = (bl?.data?.items || bl?.data?.blocks || []).find((b) => b.name === blockName)?.block_id;
  if (!blockId) return false;
  const r = run([
    'base', '+dashboard-block-update', '--base-token', B, '--dashboard-id', did,
    '--block-id', blockId, '--data-config', JSON.stringify({ text }),
  ]);
  return Boolean(r?.ok);
}
