// B站原生适配器实测。
// 只跑 bilibili 一个平台，验证：传视频 → 表单出现 → 封面(4:3,前台) → 标题 → 简介 → 标签 → 分区 → 定时。

import { publishProject } from '../../services/publisher/index.mjs';

const DIR = 'local/publish/t_bilibili_native_20261207';
const t0 = Date.now();

const r = await publishProject(DIR, {
  platforms: ['bilibili'],
  onChange: (st) => {
    const last = st.logs[st.logs.length - 1];
    if (last) console.log(`[${((Date.now() - t0) / 1000).toFixed(0)}s] ${st.id}/${st.status} :: ${last.msg}`);
    else console.log(`[${((Date.now() - t0) / 1000).toFixed(0)}s] ${st.id}/${st.status}`);
  },
});

console.log('\n=== 结果 ===');
console.log('ok:', r.ok, '| stage:', r.stage, '| 耗时:', ((Date.now() - t0) / 1000).toFixed(0) + 's');
for (const [id, st] of Object.entries(r.states)) {
  console.log(`\n--- ${id} : ${st.status} (failed=${st.failed}) tab=${st.tabId}`);
  for (const l of st.logs) console.log(`  [${l.kind}] ${l.msg}`);
}
if (r.error) console.log('\nERROR:', r.error);
