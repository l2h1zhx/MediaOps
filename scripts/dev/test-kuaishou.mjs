// 快手原生适配器实测
import { publishProject } from '../../services/publisher/index.mjs';

const DIR = 'local/publish/t_kuaishou_native_20261207';
const t0 = Date.now();

const r = await publishProject(DIR, {
  platforms: ['kuaishou'],
  onChange: (st) => {
    const last = st.logs[st.logs.length - 1];
    if (last) console.log(`[${((Date.now() - t0) / 1000).toFixed(0)}s] ${st.id}/${st.status} :: ${last.msg}`);
  },
});

console.log('\n=== 结果 ===');
console.log('ok:', r.ok, '| stage:', r.stage, '| 耗时:', ((Date.now() - t0) / 1000).toFixed(0) + 's');
for (const [id, st] of Object.entries(r.states)) {
  console.log(`--- ${id} : ${st.status} (failed=${st.failed}) tab=${st.tabId}`);
  for (const l of st.logs) console.log(`  [${l.kind}] ${l.msg}`);
}
if (r.error) console.log('ERROR:', r.error);
