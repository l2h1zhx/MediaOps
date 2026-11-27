#!/usr/bin/env node
/**
 * 使用说明表写入（飞书「使用说明」表 seed）
 *
 * 运行：node scripts/seed-guide.mjs
 *
 * 幂等：已存在的 guide_id 跳过，只补缺失。内容为团队成员日常使用手册，
 * 同事打开飞书多维表格的「使用说明」表即可看到每件事怎么做。
 */

import { create, update, list, F, where, encSelect, encDatetime } from '../adapters/feishu/records.mjs';

const FORCE = process.argv.includes('--force');

import { GUIDE } from '../data/guide-content.mjs';

async function main() {
  const existing = await list('guide', { all: true });
  const byId = new Map(existing.map((r) => [String(r.guide_id || ''), r]));
  let created = 0, updatedN = 0, skipped = 0;
  for (const g of GUIDE) {
    const fields = {
      guide_id: g.guide_id,
      section: encSelect(g.section),
      title: g.title,
      steps: g.steps,
      tips: g.tips || '',
      updated_at: encDatetime(new Date()),
    };
    const old = byId.get(g.guide_id);
    if (old) {
      if (FORCE) { await update('guide', old._record_id, fields); updatedN++; }
      else skipped++;
      continue;
    }
    await create('guide', fields);
    created++;
  }
  console.log(`使用说明写入完成：新增 ${created} 条，更新 ${updatedN} 条，跳过 ${skipped} 条（共 ${GUIDE.length} 条）`);
}

main().catch((e) => { console.error('写入失败:', e.message); process.exit(1); });