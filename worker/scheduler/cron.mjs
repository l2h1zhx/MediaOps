/**
 * 轻量 cron 表达式解析与下次触发时间计算
 *
 * 只支持标准 5 段格式：分 时 日 月 周
 *   分 0-59 / 时 0-23 / 日 1-31 / 月 1-12 / 周 0-6（0 = 周日）
 *
 * 每段支持：
 *   *        任意
 *   *\/n      每 n 个
 *   a        精确值
 *   a-b      范围
 *   a-b/n    范围内每 n 个
 *   a,b,c    列表（可混用上面几种）
 *
 * 不引入 npm 依赖是有意的：本机只有 ~8GB 内存，能少装一个包就少装一个。
 */

const FIELDS = [
  { name: 'minute', min: 0, max: 59 },
  { name: 'hour', min: 0, max: 23 },
  { name: 'dom', min: 1, max: 31 },
  { name: 'month', min: 1, max: 12 },
  { name: 'dow', min: 0, max: 6 },
];

/** 解析单个字段为允许值集合 */
function parseField(expr, { min, max, name }) {
  const set = new Set();

  for (const part of expr.split(',')) {
    const p = part.trim();
    if (!p) throw new Error(`cron ${name} 段有空项：${expr}`);

    // */n
    let m = /^\*\/(\d+)$/.exec(p);
    if (m) {
      const step = Number(m[1]);
      if (step < 1) throw new Error(`cron ${name} 段步长非法：${p}`);
      for (let v = min; v <= max; v += step) set.add(v);
      continue;
    }

    if (p === '*') {
      for (let v = min; v <= max; v++) set.add(v);
      continue;
    }

    // a-b/n
    m = /^(\d+)-(\d+)\/(\d+)$/.exec(p);
    if (m) {
      const [a, b, step] = [Number(m[1]), Number(m[2]), Number(m[3])];
      if (a > b || step < 1) throw new Error(`cron ${name} 段范围非法：${p}`);
      for (let v = a; v <= b; v += step) set.add(v);
      continue;
    }

    // a-b
    m = /^(\d+)-(\d+)$/.exec(p);
    if (m) {
      const [a, b] = [Number(m[1]), Number(m[2])];
      if (a > b) throw new Error(`cron ${name} 段范围反了：${p}`);
      for (let v = a; v <= b; v++) set.add(v);
      continue;
    }

    // a
    m = /^\d+$/.exec(p);
    if (m) {
      const v = Number(p);
      if (v < min || v > max) {
        throw new Error(`cron ${name} 段越界：${p}（允许 ${min}-${max}）`);
      }
      set.add(v);
      continue;
    }

    throw new Error(`cron ${name} 段无法解析：${p}`);
  }

  if (!set.size) throw new Error(`cron ${name} 段为空集：${expr}`);
  return set;
}

/** 编译 cron 表达式 */
export function compileCron(expr) {
  const parts = String(expr).trim().split(/\s+/);
  if (parts.length !== 5) {
    throw new Error(`cron 需要 5 段（分 时 日 月 周），收到 ${parts.length} 段：${expr}`);
  }
  const parsed = parts.map((p, i) => parseField(p, FIELDS[i]));
  return {
    expr,
    minute: parsed[0],
    hour: parsed[1],
    dom: parsed[2],
    month: parsed[3],
    dow: parsed[4],
    /** 日/周字段是否被限定，用于「或」语义 */
    domRestricted: parts[2] !== '*',
    dowRestricted: parts[4] !== '*',
  };
}

/**
 * 计算下一次触发时间（严格晚于 from）。
 * @param {ReturnType<compileCron>|string} cron
 * @param {Date} [from]
 * @returns {Date}
 */
export function nextRun(cron, from = new Date()) {
  const c = typeof cron === 'string' ? compileCron(cron) : cron;

  const d = new Date(from.getTime());
  d.setSeconds(0, 0);
  d.setMinutes(d.getMinutes() + 1);

  // 上限：4 年（覆盖 2/29 这类极端组合），实际几乎瞬间返回
  const limit = 4 * 366 * 24 * 60;

  for (let i = 0; i < limit; i++) {
    if (!c.month.has(d.getMonth() + 1)) {
      // 跳到下个月 1 号 00:00
      d.setMonth(d.getMonth() + 1, 1);
      d.setHours(0, 0, 0, 0);
      continue;
    }

    if (!matchDay(c, d)) {
      d.setDate(d.getDate() + 1);
      d.setHours(0, 0, 0, 0);
      continue;
    }

    if (!c.hour.has(d.getHours())) {
      d.setHours(d.getHours() + 1, 0, 0, 0);
      continue;
    }

    if (!c.minute.has(d.getMinutes())) {
      d.setMinutes(d.getMinutes() + 1, 0, 0);
      continue;
    }

    return d;
  }

  throw new Error(`cron 在 4 年内没有可触发时间：${c.expr}`);
}

/** 日 / 周 同时限定时按「或」处理（与 cron 惯例一致） */
function matchDay(c, d) {
  const domOk = c.dom.has(d.getDate());
  const dowOk = c.dow.has(d.getDay());
  if (c.domRestricted && c.dowRestricted) return domOk || dowOk;
  if (c.domRestricted) return domOk;
  if (c.dowRestricted) return dowOk;
  return true;
}

/** 人类可读描述（给日志用） */
export function describeCron(expr) {
  const c = compileCron(expr);
  const pad = (s) => String(s).padStart(2, '0');
  const hm = () => `${pad([...c.hour][0])}:${pad([...c.minute][0])}`;
  const single = c.minute.size === 1 && c.hour.size === 1;
  if (single && c.dowRestricted && !c.domRestricted && c.dow.size === 1) {
    // 0 3 * * 0 -> 每周日 03:00
    return `每周${['日', '一', '二', '三', '四', '五', '六'][[...c.dow][0]]} ${hm()}`;
  }
  if (single && c.domRestricted && !c.dowRestricted && c.dom.size === 1) {
    return `每月 ${[...c.dom][0]} 日 ${hm()}`;
  }
  if (c.minute.size === 1 && !c.domRestricted && !c.dowRestricted && c.hour.size < 24) {
    // 单分钟 + 若干整点：一天 08:00 说成「每天 08:00」，一天 08:00/20:00 说成「每天 08:00、20:00」
    const at = [...c.hour].sort((a, b) => a - b).map((h) => `${pad(h)}:${pad([...c.minute][0])}`);
    return at.length === 1 ? `每天 ${at[0]}` : `每天 ${at.join('、')}`;
  }
  if (c.minute.size === 1 && c.hour.size === 24 && !c.domRestricted && !c.dowRestricted) {
    return `每小时第 ${pad([...c.minute][0])} 分`;
  }
  if (c.hour.size === 24 && c.minute.size > 1) {
    const step = inferStep(c.minute, 0, 59);
    if (step) return `每 ${step} 分钟`;
  }
  return expr;
}

function inferStep(set, min, max) {
  const arr = [...set].sort((a, b) => a - b);
  if (arr.length < 2) return null;
  const step = arr[1] - arr[0];
  for (let i = 2; i < arr.length; i++) {
    if (arr[i] - arr[i - 1] !== step) return null;
  }
  return step;
}
