// 小红书图文回归（确认新增 bilibili/channels 适配器没影响原有通道）
import { publishProject } from '../../services/publisher/index.mjs';

const DIR = 'local/publish/cal_c_t_e2e_live_20261204__xhs';
const t0 = Date.now();

const r = await publishProject(DIR, {
  platforms: ['xhs'],
  onChange: (st) => {
    const last = st.logs[st.logs.length - 1];
    if (last) console.log(`[${((Date.now() - t0) / 1000).toFixed(0)}s] ${st.id}/${st.status} :: ${last.msg}`);
  },
});

console.log('\n=== 结果 ===');
console.log('ok:', r.ok, '| stage:', r.stage, '| 耗时:', ((Date.now() - t0) / 1000).toFixed(0) + 's');
for (const [id, st] of Object.entries(r.states)) {
  console.log(`--- ${id} : ${st.status} (failed=${st.failed})`);
  for (const l of st.logs) console.log(`  [${l.kind}] ${l.msg}`);
}
if (r.error) console.log('ERROR:', r.error);
