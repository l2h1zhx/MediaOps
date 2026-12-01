import { createTrendService } from '/Users/lzh/MediaOps/services/trend-service/index.mjs';

const ts = createTrendService();
const r = await ts.collectAll({ withSummary: false });
console.log('采集：新增=' + r.total_created + ' 更新=' + r.total_updated + ' 错误=' + r.errors.length);
for (const e of r.errors) console.log('  ✗ ' + e.source + ' : ' + String(e.error).slice(0, 120));
