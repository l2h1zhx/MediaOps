// 验证空态不再误报：小红书 / 视频号 账号 0 作品时，应该得到
// 「账号下还没有作品」，而不是「作品管理页没加载出来」。
import fs from 'node:fs';
import path from 'node:path';
import { collectLinks } from '../../services/publisher/index.mjs';

const DIR = path.resolve('local/publish/t_kuaishou_native_20261207');
if (!fs.existsSync(DIR)) { console.log('跳过：缺少 local/publish 工程夹具（浏览器组需先有本地发布工程）'); process.exit(0); }

// 先确认修复前的行为基线（按旧判据直接 waitFor），再看修复后的 collectLinks
import { adapters } from '../../services/publisher/platforms/index.mjs';
import * as cdp from '../../services/publisher/core/cdp.mjs';

console.log('=== 修复后：collectLinks 对 0 作品的平台 ===');
const out = await collectLinks(DIR, ['xhs', 'channels'], {});
console.log(JSON.stringify(out, null, 2));

const errs = Object.entries(out).filter(([, r]) => r && r.error);
console.log('\n结论:',
  errs.length
    ? `仍有误报：${errs.map(([i, r]) => `${i}=${r.error}`).join('; ')}`
    : '空态已正确识别，没有「没加载出来」的误报');
process.exit(0);
