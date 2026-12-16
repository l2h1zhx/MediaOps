// native 链接回读实测。
//
// 两种状态都要看：
//   A. 还没发布（表单停在待你点发布）→ 管理页里不该有这条作品，
//      正确表现是 {matched:false} 或 null，**不能崩、不能瞎认一条**
//   B. 真发布之后 → 应该能取回 URL / 状态 / 时间
//
// 用法：
//   node scripts/dev/test-links.mjs <工程目录> [平台...]
import path from 'node:path';
import fs from 'node:fs';
import { collectLinks, loadProject } from '../../services/publisher/index.mjs';
import { NATIVE_IDS } from '../../services/publisher/platforms/index.mjs';

const dir = process.argv[2] || 'local/publish/t_kuaishou_native_20261207';
const ids = process.argv.slice(3).length ? process.argv.slice(3) : ['xhs', 'douyin', 'bilibili', 'channels', 'kuaishou'];

const abs = path.resolve(dir);
if (!fs.existsSync(path.join(abs, 'publish.json'))) { console.log('跳过：没有 publish.json 工程夹具:', abs); process.exit(0); }

const { data } = loadProject(abs);
console.log('工程:', data.id, '| kind:', data.kind || '(按有无 images 推断)');
console.log('定时:', data.schedule || '无');
console.log('要回读的平台:', ids.filter((i) => NATIVE_IDS.includes(i)).join(', '));

const t0 = Date.now();
const out = await collectLinks(abs, ids.filter((i) => NATIVE_IDS.includes(i)));

console.log(`\n=== 回读结果（${((Date.now() - t0) / 1000).toFixed(0)}s）===`);
for (const [id, r] of Object.entries(out)) {
  console.log(`\n--- ${id} ---`);
  console.log(JSON.stringify(r, null, 2));
}

// 断言：每个平台都要有返回结构，不能是 undefined；也没抛异常
const bad = Object.entries(out).filter(([, r]) => r === undefined);
console.log('\n结论:', bad.length ? `异常：${bad.map(([i]) => i).join(',')} 返回 undefined` : '全部有结构化返回');
process.exit(0);
