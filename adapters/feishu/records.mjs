/**
 * 飞书多维表格 · 业务语义层
 *
 * 在 client.mjs（原始 lark-cli 调用）之上，提供「按表 key 读写记录」的接口，
 * 让 Worker / services 不用关心 --json 的矩阵格式、CellValue 编码规则、分页。
 *
 * 关键事实（实测）：
 *   +record-list --json 返回的是「列式矩阵」不是对象数组：
 *     { data: [[v1,v2,...], ...], fields: [列名...], field_type_list: [...], record_id_list: [...] }
 *   所以要按 fields 的索引把每行 zip 回对象。
 *
 *   CellValue 编码（写记录时）：
 *     text/phone/url  → "字符串"
 *     number          → 12.5
 *     select          → ["选项"]（多选可多个，单选也只能是数组）
 *     datetime        → "2026-03-24 10:00"
 *     checkbox        → true / false
 *     user/group/link → [{"id":"ou_xxx"}]
 */

import fs from 'node:fs';
import path from 'node:path';
import { lark, ROOT, writeTmp, LarkError } from './client.mjs';

const CONFIG_PATH = path.join(ROOT, 'config', 'config.json');

let cachedConfig = null;

/** 读取 config/config.json（带缓存）；不存在则报错并给出指引 */
export function loadConfig({ reload = false } = {}) {
  if (cachedConfig && !reload) return cachedConfig;
  if (!fs.existsSync(CONFIG_PATH)) {
    throw new LarkError(
      `配置不存在：${path.relative(ROOT, CONFIG_PATH)}。先跑 node scripts/setup-feishu.mjs`,
      { type: 'config' }
    );
  }
  try {
    cachedConfig = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  } catch (e) {
    throw new LarkError(`config.json 不是合法 JSON：${e.message}`, { type: 'config' });
  }
  return cachedConfig;
}

export function saveConfig(cfg) {
  const tmp = `${CONFIG_PATH}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, CONFIG_PATH);
  cachedConfig = cfg;
}

/** 取 Base token */
export function baseToken() {
  const t = loadConfig()?.feishu?.base_app_token;
  if (!t) {
    throw new LarkError('config.json 里没有 feishu.base_app_token，先跑 setup 脚本', {
      type: 'config',
    });
  }
  return t;
}

/** 按业务 key 取 table_id，兼容直接用 tbl 开头的裸 ID */
export function tableId(keyOrId) {
  if (/^tbl/.test(String(keyOrId))) return keyOrId;
  const id = loadConfig()?.feishu?.tables?.[keyOrId];
  if (!id) {
    throw new LarkError(
      `config.json 里没有表 ${keyOrId} 的 table_id，先跑 setup 脚本或 verify 脚本同步`,
      { type: 'config' }
    );
  }
  return id;
}

// ---------- 矩阵 → 对象 ----------

/**
 * 把 +record-list 的列式矩阵转成对象数组。
 * 返回值每项包含 `_record_id`，字段值用原字段名。
 */
import { fieldCN, fieldKey } from './field-cn.mjs';

/**
 * 把字段名对象转成飞书中文名（写边界）：
 *   { publish_id: 'x' } → { '发布编号': 'x' }
 * 内部字段（_ 开头）原样保留。
 * raw=true 时字段名完全不翻译（用于字段名在飞书里保持英文原样的表，如 guide 使用说明表）。
 */
function toLarkFields(fields, raw = false) {
  if (!fields || typeof fields !== 'object') return fields;
  const out = {};
  for (const [k, v] of Object.entries(fields)) {
    out[k.startsWith('_') ? k : (raw ? k : fieldCN(k))] = v;
  }
  return out;
}

/**
 * 把 filter 里的字段名转中文（查询边界）。
 * 注意：只转 conditions 里的字段名（第 0 项），**值必须原样保留**——
 * 否则像 demo_topic_dy 这样的值会被 fieldCN 误翻成「demo选题dy」导致查不到。
 */
function toLarkQueryFields(filter) {
  if (!filter) return filter;
  const out = { ...filter };
  if (Array.isArray(filter.conditions)) {
    out.conditions = filter.conditions.map((c) => {
      // condition 形如 [field, op, value]；只转第 0 项字段名
      return Array.isArray(c) ? [fieldCN(c[0]), c[1], ...c.slice(2)] : c;
    });
  }
  // 其它字段（logic 等）原样保留
  return out;
}

export function toObjects(d) {
  const cols = d?.fields || [];
  const ids = d?.record_id_list || [];
  const rows = d?.data || [];
  return rows.map((row, i) => {
    const obj = { _record_id: ids[i] || null };
    for (let j = 0; j < cols.length; j++) {
      // 飞书返回中文字段名 → 转回代码用的英文 key
      obj[fieldKey(cols[j])] = row[j] ?? null;
    }
    return obj;
  });
}

// ---------- 读 ----------

/**
 * 列出记录。
 *
 * @param {string} key 表 key 或 table_id
 * @param {object} [opts]
 * @param {object} [opts.filter] lark-cli 的 filter JSON：{logic,conditions:[[field,op,val]]}
 * @param {Array}  [opts.sort] 如 [{field:'due_at',desc:true}]
 * @param {string[]} [opts.fields] 只取这些字段
 * @param {number} [opts.limit] 默认 200
 * @param {number} [opts.offset]
 * @param {boolean} [opts.all] 自动翻页取全部（上限 2000）
 * @returns {Promise<Array<object>>} 每项含 _record_id
 */
export async function list(key, opts = {}) {
  const { filter, sort, fields, limit = 200, offset = 0, all = false } = opts;
  const collected = [];
  let cur = offset;

  for (;;) {
    const args = [
      'base', '+record-list',
      '--base-token', baseToken(),
      '--table-id', tableId(key),
      '--limit', String(all ? 200 : Math.min(limit, 200)),
      '--offset', String(cur),
      '--json',
    ];
    if (filter) args.push('--filter-json', JSON.stringify(toLarkQueryFields(filter)));
    if (sort?.length) {
      const larkSort = sort.map((s) => ({ ...s, field: fieldCN(s.field) }));
      args.push('--sort-json', JSON.stringify(larkSort));
    }
    if (fields?.length) for (const f of fields) args.push('--field-id', fieldCN(f));

    const d = await lark(args);
    const batch = toObjects(d);
    collected.push(...batch);

    if (!all) break;
    if (!d?.has_more || batch.length === 0) break;
    cur += batch.length;
    if (cur >= 2000) break;
  }

  return collected;
}

/** 按 record_id 精确取一条（不依赖分页，最可靠） */
export async function get(key, recordId) {
  const d = await lark([
    'base', '+record-get',
    '--base-token', baseToken(),
    '--table-id', tableId(key),
    '--record-id', recordId,
  ]);
  const list0 = toObjects(d);
  return list0[0] || null;
}

// ---------- 写 ----------

/** 新建一条，返回 record_id；opts.raw=true 时字段名原样不翻译 */
export async function create(key, fields, opts = {}) {
  const p = writeTmp(`rec-${Date.now()}.json`, toLarkFields(fields, opts.raw));
  const d = await lark([
    'base', '+record-upsert',
    '--base-token', baseToken(),
    '--table-id', tableId(key),
    '--json', `@${p}`,
  ]);
  const ids = d?.record?.record_id_list || d?.record_id_list || [];
  return ids[0] || null;
}

/** 更新指定记录；opts.raw=true 时字段名原样不翻译 */
export async function update(key, recordId, fields, opts = {}) {
  const p = writeTmp(`upd-${Date.now()}.json`, toLarkFields(fields, opts.raw));
  const d = await lark([
    'base', '+record-upsert',
    '--base-token', baseToken(),
    '--table-id', tableId(key),
    '--record-id', recordId,
    '--json', `@${p}`,
  ]);
  return d?.record?.record_id_list?.[0] || recordId;
}

/**
 * 批量创建。
 * @param {object[]} records 每项是字段对象
 */
export async function batchCreate(key, records) {
  if (!records?.length) return [];
  // 注意：这里必须用箭头函数显式只传一个参数。
  // records.map(toLarkFields) 会把 (元素, 索引, 数组) 三个参数都灌进回调，
  // 而 toLarkFields 的第二个参数是 raw —— 于是第 0 条正常翻译字段名，
  // 第 1 条起 raw=1/2/3... 全是 truthy，字段名不翻译，飞书报 not_found。
  // 症状极具欺骗性：单条能写、多条必挂、更新接口却一切正常。
  const p = writeTmp(`batch-${Date.now()}.json`, {
    create_records: records.map((r) => toLarkFields(r)),
  });
  const d = await lark([
    'base', '+record-batch-create',
    '--base-token', baseToken(),
    '--table-id', tableId(key),
    '--json', `@${p}`,
  ]);
  return d?.records?.map((r) => r.record_id) || d?.record_id_list || [];
}

/**
 * 批量更新。
 * @param {Array<{record_id:string, fields:object}>} items
 */
export async function batchUpdate(key, items) {
  if (!items?.length) return;
  const p = writeTmp(`batchupd-${Date.now()}.json`, {
    records: items.map((it) => ({ record_id: it.record_id, fields: toLarkFields(it.fields) })),
  });
  await lark([
    'base', '+record-batch-update',
    '--base-token', baseToken(),
    '--table-id', tableId(key),
    '--json', `@${p}`,
  ]);
}

/** 删除（需要 --yes） */
export async function remove(key, recordIds) {
  const ids = Array.isArray(recordIds) ? recordIds : [recordIds];
  if (!ids.length) return;
  const args = [
    'base', '+record-delete',
    '--base-token', baseToken(),
    '--table-id', tableId(key),
    '--yes',
  ];
  for (const id of ids) args.push('--record-id', id);
  await lark(args);
}

/**
 * 按业务主键 upsert：先按主键查，有则更新，无则创建。
 * 注意 lark-cli 的 +record-upsert 不会按业务键自动 upsert，必须自己先查。
 *
 * @param {string} key 表 key
 * @param {string} primaryField 主键字段名（如 account_id）
 * @param {object} fields 字段对象，必须包含 primaryField
 */
/**
 * 按主键读**信息最全**的一条。
 *
 * 存在的理由：`publish_id` 在飞书侧不是唯一字段，同键多条是可能的（实测发生过）。
 * 裸 `list(..., {limit:1})` 返回哪条由服务端顺序决定，可能是空记录 ——
 * 于是「链接丢了」「状态不对」里有一半其实是读串了记录，而不是真丢。
 *
 * 选法：非空字段最多者优先，其中 post_url（含 http）与 platform_post_id 权重最高，
 * 因为它们是人工发布后回读来的、不可重建的数据。
 */
export async function getByKey(key, field, value) {
  const rows = await list(key, {
    filter: { logic: 'and', conditions: [[field, '==', value]] },
    limit: 20,
  });
  if (!rows.length) return null;
  if (rows.length === 1) return rows[0];

  const score = (r) => {
    let s = 0;
    for (const k of Object.keys(r)) {
      if (k === '_record_id') continue;
      const v = r[k];
      if (v !== null && v !== undefined && v !== '' &&
          !(Array.isArray(v) && v.length === 0)) s += 1;
    }
    if (String(r.post_url || '').includes('http')) s += 20;
    if (String(r.platform_post_id || '').trim()) s += 10;
    return s;
  };
  return rows.reduce((a, b) => (score(b) > score(a) ? b : a));
}

/**
 *
 * ⚠️ 这张表的 `publish_id` **不是飞书的唯一字段**，服务端允许重复记录。
 * 早先这里只查一条（limit:1）→ 一旦历史上有重复，插入和更新会落在不同记录上：
 * 读回时按 publish_id 取到的可能是空白那条，看着像「链接被抹掉了」，
 * 其实两条都在。实测 2026-12-08：create 建出一条重复后，回读 post_url 变 null。
 *
 * 所以这里必须：
 *   ① 查全部同主键记录
 *   ② 多于一条时优先选**已有内容最多**的那条（有链接的优先），别让空白记录胜出
 *   ③ 把重复情况报出来（`duplicates`），让人能清理，而不是默默地在两条之间漂移
 */
export async function upsertByKey(key, primaryField, fields) {
  const pk = fields[primaryField];
  if (!pk) throw new LarkError(`upsertByKey 缺少主键值：${primaryField}`, { type: 'usage' });

  const rows = await list(key, {
    filter: { logic: 'and', conditions: [[primaryField, '==', pk]] },
    limit: 20,
  });

  if (rows.length) {
    // 选信息最全的那条更新（选法同 getByKey，避免两处判据各写一份以后漂移）
    const target = await getByKey(key, primaryField, pk);
    const targetId = (target && target._record_id) || rows[0]._record_id;
    await update(key, targetId, fields);
    return {
      recordId: targetId,
      created: false,
      duplicates: rows.length > 1 ? rows.map((r) => r._record_id) : [],
    };
  }
  const recordId = await create(key, fields);
  return { recordId, created: true, duplicates: [] };
}

// ---------- CellValue 编码辅助 ----------

/** select 字段：统一成数组 */
export const encSelect = (v) => (v == null ? null : Array.isArray(v) ? v : [v]);

/** checkbox：布尔兜底 */
export const encCheckbox = (v) => Boolean(v);

/** number：空值转 null，字符串数字转 number */
export const encNumber = (v) =>
  v === '' || v === null || v === undefined ? null : Number(v);

/**
 * datetime：飞书接受 "YYYY-MM-DD HH:mm" 字符串。
 * 传 Date 或 ISO 字符串都会转成这个格式。
 */
export function encDatetime(v) {
  if (v === null || v === undefined || v === '') return null;
  if (v instanceof Date) return fmtDateTime(v);
  const s = String(v);
  // 已经是 "2026-03-24 10:00" 这种就直接用
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(s)) return s;
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return s;
  return fmtDateTime(d);
}

/** 本地时区的 "YYYY-MM-DD HH:mm" */
export function fmtDateTime(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(
    d.getHours()
  )}:${p(d.getMinutes())}`;
}

/** 本地时区的 "YYYY-MM-DD" */
export function fmtDate(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/**
 * 把飞书返回的日期值解析成 Date。
 * 飞书同一个字段可能返回：毫秒时间戳（number）、"2026-03-24 10:00"、ISO 字符串，都会兼容。
 * 空值或不认识的值返回 null（调用方自己判断，不要抛错打断整个任务）。
 */
export function parseDatetime(v) {
  if (v === null || v === undefined || v === '') return null;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v;
  if (typeof v === 'number') {
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  if (Array.isArray(v)) return parseDatetime(v[0]);
  const s = String(v).trim();
  // 纯数字字符串当时间戳
  if (/^\d{10,13}$/.test(s)) {
    const n = Number(s);
    return new Date(s.length === 10 ? n * 1000 : n);
  }
  const d = new Date(s.replace(' ', 'T'));
  return Number.isNaN(d.getTime()) ? null : d;
}

// ---------- filter 构造（只用实测可用的操作符） ----------

export const F = {
  /** 等于：["field","==",value] */
  eq: (field, value) => [field, '==', value],
  /** 不等于 */
  ne: (field, value) => [field, '!=', value],
  /** 文本包含 / 选项交集：["field","intersects",value] */
  has: (field, value) => [field, 'intersects', value],
};

/** 组合成 and 条件的 filter 对象 */
export function where(...conditions) {
  const conds = conditions.filter(Boolean);
  if (!conds.length) return null;
  return { logic: 'and', conditions: conds };
}
