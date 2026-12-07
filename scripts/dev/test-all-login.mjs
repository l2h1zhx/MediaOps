// 五平台联合回归：只做登录预检（不真填表），确认新注册的适配器没破坏原有的几个。
import * as drv from '../../adapters/publisher/core/driver.mjs';

await drv.ensure();

const pj = {
  dir: 'local/publish/t_bilibili_native_20261207',
  data: { version: 1, kind: 'video', video: '成片.mp4', platforms: { bilibili: {}, channels: {}, xhs: {}, douyin: {}, kuaishou: {} } },
};

const ids = ['xhs', 'douyin', 'bilibili', 'channels', 'kuaishou'];
const t0 = Date.now();
const r = await drv.checkLogin(ids, pj);
console.log(`登录预检耗时 ${((Date.now() - t0) / 1000).toFixed(0)}s\n`);
for (const id of ids) {
  const x = r[id] || {};
  console.log(`${id.padEnd(10)} ${x.ok ? 'OK  ' : 'FAIL'} ${x.reason || ''} ${x.secs ? `(${x.secs}s)` : ''}`);
}
process.exit(0);
