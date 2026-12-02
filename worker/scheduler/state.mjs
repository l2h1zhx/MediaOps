/**
 * 调度状态的持久化小抽屉
 *
 * 只做两件事：把「某个 job 上次真正触发的计划时间点」存进 kv 表，重启后读回来。
 * 为什么需要：调度器原先每次启动都从「现在」往后算下一次，
 * 断电 / 关机 / 进程被杀期间该跑的点就被静默跳过 —— 不是漏一条数据，
 * 是漏一整轮采集。有了这个抽屉，重启时从上次触发的点往后推，
 * 已经过期的那个点会被当场补跑一次（只补一次，不补历史洪流）。
 *
 * 用 kv 表而不是另开一张表：kv 本来就是干这个的，避免为一个键造一套结构。
 */

const PREFIX = 'sched:';

export function createStateStore(db) {
  const getStmt = db.prepare('SELECT v FROM kv WHERE k = ?');
  const setStmt = db.prepare(`
    INSERT INTO kv (k, v, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(k) DO UPDATE SET v = excluded.v, updated_at = excluded.updated_at
  `);

  return {
    /**
     * 读某个 job 上次触发的计划时间点。
     * @param {string} name job 名
     * @returns {string|null} ISO 字符串，没记录过就 null
     */
    get(name) {
      try {
        const row = getStmt.get(PREFIX + name);
        return row ? String(row.v) : null;
      } catch {
        return null; // 抽屉坏了不该拖垮调度
      }
    },

    /**
     * 写回。坏值 / 写失败一律吞掉，调度继续跑。
     * @param {string} name job 名
     * @param {string} iso 计划时间点
     */
    set(name, iso) {
      try {
        if (!iso) return;
        setStmt.run(PREFIX + name, String(iso), new Date().toISOString());
      } catch {
        /* 忽略 */
      }
    },
  };
}
