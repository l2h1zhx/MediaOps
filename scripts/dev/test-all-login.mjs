// 五平台联合回归：只做登录预检（不真填表），确认原生适配器都有登录态。
// 走 services/publisher 的 cdp + engine.preflight（原 driver.checkLogin 的 native 分支）。
import * as cdp from '../../services/publisher/core/cdp.mjs';
import * as engine from '../../services/publisher/core/engine.mjs';
import adapters from '../../services/publisher/platforms/index.mjs';

await cdp.ensureChrome({});

const ids = ['xhs', 'douyin', 'bilibili', 'channels', 'kuaishou'];
const t0 = Date.now();
const r = await engine.preflight(ids.map((id) => adapters[id]), { kind: 'video', keepTabs: false });
console.log(`登录预检耗时 ${((Date.now() - t0) / 1000).toFixed(0)}s\n`);
for (const id of ids) {
  const x = r[id] || {};
  console.log(`${id.padEnd(10)} ${x.ok ? 'OK  ' : 'FAIL'} ${x.reason || ''} ${x.secs ? `(${x.secs}s)` : ''}`);
}
process.exit(0);
