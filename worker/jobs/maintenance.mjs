/**
 * job: maintenance —— 每周维护（热点归档 + 数据保留）
 *
 * 合并原来的两个每周日 job，保留全部行为，且仍是同一顺序：
 *   1. trend-archive：热点库归档（48h 已判 / 7d 未判 / 被引用永不删）
 *   2. data-retention：数据保留策略 + 运营日汇总按月压缩
 *
 * 原 cron 是 03:30 与 03:45，刻意错开 15 分钟让归档跑完；这里改为同一 job
 * 内顺序执行（归档 resolve 后才开始保留），不再依赖时间差。两者合计仍在
 * 600s 租约内（数据量有上限：trends 稳态百行级、topics/contents 千行级）。
 */
import trendArchive from './trend-archive.mjs';
import dataRetention from './data-retention.mjs';

export default {
  name: 'maintenance',
  cron: '30 3 * * 0',
  priority: 3,
  maxAttempts: 2,

  async run(ctx) {
    const archive = await trendArchive.run(ctx);
    const retention = await dataRetention.run(ctx);
    return { archive, retention };
  },
};
