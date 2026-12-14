/**
 * 清理「闸门规则上线前」遗留的待决策选题
 *
 * 背景（2026-12-14 用户定）：闸门规则 topic-gate.mjs 于 2026-12-11 14:04 上线。
 * 在此之前创建的选题用的是旧口径（七维评分 / 无「热点判据」字段），
 * 按新规则根本判不了——29 条待决策里 23 条是这类旧数据，全部卡在「必须人看」。
 * 用户决定：不符合新规则的旧数据直接清理掉，人工彻底退出选题审核。
 *
 * 判据（必须同时满足才清理）：
 *   1. decision = 待决策
 *   2. created_at < 2026-12-11T14:04:00+08:00（闸门上线时刻）
 * 动作：decision → 放弃，并在 topic_angle 里记一句清理原因。
 * 新数据（规则上线后创建的）不动，继续走正常闸门。
 *
 * 用法：
 *   node scripts/cleanup-old-topics.mjs           # dry-run，只预览
 *   node scripts/cleanup-old-topics.mjs --write   # 真正写回飞书
 */
import { list, update, F, where, encSelect, encDatetime } from '../adapters/feishu/records.mjs';

const WRITE = process.argv.includes('--write');
const CUT = Date.parse('2026-12-11T14:04:00+08:00'); // topic-gate.mjs 上线时刻
const pick = (v) => (Array.isArray(v) ? v[0] : v);

const rows = await list('topics', {
  filter: where(F.eq('decision', encSelect('待决策'))),
  all: true,
});

const targets = rows.filter((r) => {
  const t = Date.parse(String(r.created_at || ''));
  return Number.isFinite(t) && t < CUT;
});

console.log(`待决策总数 ${rows.length} | 规则上线前的旧数据 ${targets.length} 条 | 新数据 ${rows.length - targets.length} 条（不动）`);
console.log('');

const byDate = {};
for (const r of targets) {
  const d = String(r.created_at || '').slice(0, 10);
  byDate[d] = (byDate[d] || 0) + 1;
}
console.log('按创建日期：');
for (const [d, n] of Object.entries(byDate).sort()) console.log(`  ${d}  ${n} 条`);
console.log('');

if (!targets.length) {
  console.log('没有需要清理的旧数据');
  process.exit(0);
}

let done = 0;
for (const r of targets) {
  const angle = typeof r.topic_angle === 'string'
    ? (() => { try { return JSON.parse(r.topic_angle); } catch { return {}; } })()
    : (r.topic_angle || {});
  angle.AI审核 = '旧口径数据（闸门规则 2026-12-11 14:04 上线前创建），按用户决定清理';
  if (WRITE) {
    try {
      // ⚠️ topics 表没有 updated_at 字段（实测字段清单），写了会触发飞书
      //    not_found 800030201——服务端不报错但整条更新失败。别加。
      await update('topics', r._record_id, {
        decision: encSelect('放弃'),
        status: encSelect('已放弃'),   // 与 decision 同步，避免库里显示「放弃但待拍板」
        topic_angle: JSON.stringify(angle),
      });
      done++;
      console.log(`  ✓ 放弃 ${r.topic_id}  ${String(r.topic_title || '').slice(0, 40)}`);
    } catch (e) {
      console.log(`  ✗ ${r.topic_id} 失败：${e.message}`);
    }
  } else {
    console.log(`  - [预览] 放弃 ${r.topic_id}  ${String(r.topic_title || '').slice(0, 40)}`);
  }
}

console.log('');
if (WRITE) console.log(`已清理 ${done}/${targets.length} 条旧选题`);
else console.log('预览模式，未写入飞书。加 --write 才会真的改决策。');
