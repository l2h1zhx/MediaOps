/**
 * AI 配置自检
 *
 * 查看当前 AI Gateway 的配置状态：
 *   - 生效的 provider 是哪个
 *   - 有哪些 provider 可选
 *   - 文本/图片模型 base_url、model、KEY 是否已配置（脱敏）
 *   - （可选 --ping）实际连通性自检
 *
 * 用法：
 *   node scripts/ai-check.mjs            # 只看配置，不联网
 *   node scripts/ai-check.mjs --ping     # 额外做一次文本+图片真实调用（会花 API 额度）
 */

import { inspectModels } from '../config/models/index.mjs';
import { createGateway } from '../services/ai-gateway.mjs';

const PING = process.argv.includes('--ping');
const TEXT_ONLY = process.argv.includes('--text-only');

function line(k, v) {
  console.log(`  ${String(k).padEnd(18)} ${v}`);
}

console.log('=== AI 配置状态 ===\n');
const m = inspectModels();

if (!m.ok) {
  console.log('配置未就绪：');
  console.log(`  ${m.error}`);
  console.log('\n修法：在 config/models/ 下复制样例为 my.provider.json 并填 KEY，');
  console.log('      或设置对应的环境变量（见上面报错提示）。');
  process.exit(1);
}

console.log(`生效 provider : ${m.active || '(未指定，用静态兜底)'}`);
if (m.providers?.length) {
  console.log('可选 provider :');
  for (const p of m.providers) console.log(`  - ${p.name}（${p.label}）`);
}

console.log('\n-- 文本模型 --');
line('base_url', m.text.base_url);
line('model', m.text.model);
line('api_key_env', m.text.api_key_env);
line('key 已配置', m.text.configured ? '是' : '否');

console.log('\n-- 图片模型 --');
line('base_url', m.image.base_url);
line('model', m.image.model);
line('api_key_env', m.image.api_key_env);
line('key 已配置', m.image.configured ? '是' : '否');

if (PING) {
  console.log('\n=== 连通性自检 ===\n');
  const ai = createGateway({ config: m });
  const t = await ai.textClient.ping();
  console.log(`文本 ping     : 通过 (model=${t.model}, 样本="${t.sample}")`);
  if (TEXT_ONLY) {
    console.log('图片 ping     : 跳过（--text-only，该 provider 无图像接口）');
  } else {
    const i = await ai.imageClient.ping();
    console.log(`图片 ping     : 通过 (has_url=${i.has_url}, has_b64=${i.has_b64})`);
  }
  console.log('\nAI Gateway 自检通过。');
} else {
  console.log('\n（未联网。加 --ping 可做真实连通性自检，会花 API 额度）');
}