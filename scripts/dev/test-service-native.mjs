// 验证 publish-service 已接到 native 底座：
//   1. 从 native 覆盖范围反查（不碰飞书、不碰 Chrome）
//   2. _downloadImages 抽出来后两处都能用
//   3. publishTask 的分派逻辑：所有平台走原生底座，无插件通道
import fs from 'node:fs';
import path from 'node:path';
import { NATIVE_IDS } from '../../services/publisher/platforms/index.mjs';
import * as pub from '../../services/publisher/index.mjs';

console.log('=== 执行层 native 覆盖 ===');
console.log(NATIVE_IDS.join(', '));

const src = fs.readFileSync('services/publish-service/index.mjs', 'utf8');

const checks = [
  ['publishTask 引 native 入口', /import\('\.\.\/publisher\/index\.mjs'\)/.test(src)],
  ['publishTask 按 NATIVE_IDS 分派', /NATIVE_IDS\.includes\(p\)/.test(src)],
  ['无插件通道残留（无 HUB / adapters/publisher）', !/HUB|pluginIds|adapters\/publisher/.test(src)],
  // 断言要跟实现同宽：图文通道现在必须**带 data 覆盖**（不写回 publish.json），
  // 早先只匹配 `{ platforms: ['xhs'] }`，加了 data 参数后这条就假失败了。
  ['图文通道走 native', /publishProject\(dir, \{ platforms: \['xhs'\], data: pj2 \}\)/.test(src)],
  ['_downloadImages 已抽出', /async _downloadImages\(content, dir\)/.test(src)],
  ['_nativeLog 已加', /_nativeLog\(res\)/.test(src)],
  ['kuaishou 在 videoPlatforms', /videoPlatforms = \[[^\]]*'kuaishou'/.test(src)],
];

console.log('\n=== 代码断言 ===');
let bad = 0;
for (const [name, ok] of checks) {
  console.log(` ${ok ? 'OK ' : 'FAIL'} ${name}`);
  if (!ok) bad += 1;
}

// 实跑：校验一个真实工程（本地无夹具时跳过运行时部分，只保留静态断言）
const DIR = path.resolve('local/publish/t_kuaishou_native_20261207');
if (fs.existsSync(DIR)) {
  const c = pub.check(DIR, { platforms: ['kuaishou'] });
  console.log('\n=== check(快手工程) ===');
  console.log('ok:', c.ok, '| kind:', c.kind, '| errors:', c.errors, '| unknown:', c.unknown);
} else {
  console.log('\n跳过运行时 check：无 local/publish 工程夹具（静态断言仍生效）');
}

console.log('\n结论:', bad === 0 ? '断言全过' : `${bad} 条断言失败`);
process.exit(bad === 0 ? 0 : 1);
