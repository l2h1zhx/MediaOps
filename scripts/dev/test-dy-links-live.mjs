// 用真实作品验证抖音链接回读（账号上有 18 个作品，用其中一个真标题）
import { adapters } from '../../services/publisher/platforms/index.mjs';
import * as cdp from '../../services/publisher/core/cdp.mjs';

const ad = adapters.douyin;
const port = cdp.DEFAULT_PORT;

const tab = await cdp.openTab(ad.links.url, port, { wait: 10000 });
await cdp.sleep(3000);

const ok = await cdp.waitFor(tab, ad.links.ready, 30000, 1000);
console.log('ready 判据:', ok ? '通过' : '失败（选择器还是不对）');
if (!ok) { await cdp.closeTab(tab, port); process.exit(1); }

// 真标题
const p = { title: '征婚' };
const r = await ad.links.collect(tab, p, {}, port);
console.log('\n=== collect("征婚") ===');
console.log(JSON.stringify(r, null, 2));

// 不存在的标题 → 必须返回 null，不能瞎认一条
const r2 = await ad.links.collect(tab, { title: '这个标题绝对不存在_zzz' }, {}, port);
console.log('\n=== collect(不存在的标题) ===');
console.log(JSON.stringify(r2), r2 === null ? ' ← 正确，没瞎认' : ' ← 错误，认错了');

await cdp.closeTab(tab, port);
process.exit(0);
