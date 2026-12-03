/**
 * 飞书展示字段中文化映射
 *
 * 背景：系统内部用英文 key（xhs/douyin、D1/D3…）做逻辑判断和幂等，
 * 但飞书表格给人看时要全中文。本模块提供双向映射：
 *   - 写入飞书：xxxCN(key) 转中文
 *   - 读取飞书：xxxKey(中文) 转回内部 key
 *
 * 关键约束：任何读飞书 platform / review_period 后做逻辑判断的地方，
 * 必须先经过 Key() 转回，否则发布/采集/复盘会全部失效。
 */

/** 平台 key → 中文显示名 */
export const PLATFORM_CN = {
  xhs: '小红书',
  douyin: '抖音',
  bilibili: 'B站',
  channels: '视频号',
  'wechat-mp': '公众号',
  youtube: 'YouTube',
  x: 'X',
  instagram: 'Instagram',
  threads: 'Threads',
  zsz: '知识站',
  // 热点来源平台（trends 表）
  weibo: '微博',
  zhihu: '知乎',
  baidu: '百度',
  toutiao: '头条',
  // 「采集配置」表里平台列存的是英文 key，和上面 xhs 那套写法不一致
  // （xhs vs xiaohongshu、wechat-mp vs wechat），两边都要能翻，
  // 否则 RSS 源采集出来的平台会写成英文，看板又裂成两列。
  xiaohongshu: '小红书',
  wechat: '公众号',
  // 资讯站类来源统一归到「知识站」：热点库平台选项里已有这个中文值，
  // 不必为每个 RSS 源新增一个空选项（用户明确反对看板出现零数据的列）。
  // 具体哪一家在 trends 的 source_id / 来源字段里区分。
  hackernews: '知识站',
  reddit: '知识站',
  rss: '知识站',
};

/** 中文显示名 → 平台 key（反向） */
const CN_PLATFORM = Object.fromEntries(
  Object.entries(PLATFORM_CN).map(([k, v]) => [v, k])
);

/** 复盘周期 key → 中文 */
export const PERIOD_CN = {
  D1: '第1天',
  D3: '第3天',
  D7: '第7天',
  D30: '第30天',
  周报: '周报',
};
const CN_PERIOD = Object.fromEntries(Object.entries(PERIOD_CN).map(([k, v]) => [v, k]));

/** Provider 名 → 中文显示名 */
export const PROVIDER_CN = {
  my: 'NVIDIA NIM',
  relay: '中转站',
  'openai-official': 'OpenAI 官方',
};
const CN_PROVIDER = Object.fromEntries(Object.entries(PROVIDER_CN).map(([k, v]) => [v, k]));

/** 提示词版本 → 中文 */
export const PROMPT_CN = { v1: '第1版' };
const CN_PROMPT = Object.fromEntries(Object.entries(PROMPT_CN).map(([k, v]) => [v, k]));

/** 从飞书单选/多选字段取第一个值（兼容字符串与数组） */
export function first(v) {
  if (v == null) return '';
  return String(Array.isArray(v) ? (v[0] ?? '') : v);
}

// ---------- 写入飞书：key → 中文 ----------
export const platformCN = (key) => PLATFORM_CN[String(key ?? '')] || String(key ?? '');
export const periodCN = (key) => PERIOD_CN[String(key ?? '')] || String(key ?? '');
export const providerCN = (key) => PROVIDER_CN[String(key ?? '')] || String(key ?? '');
export const promptCN = (key) => PROMPT_CN[String(key ?? '')] || String(key ?? '');

// ---------- 读取飞书：中文 → key ----------
export const platformKey = (v) => CN_PLATFORM[first(v)] || first(v);
export const periodKey = (v) => CN_PERIOD[first(v)] || first(v);
export const providerKey = (v) => CN_PROVIDER[first(v)] || first(v);
export const promptKey = (v) => CN_PROMPT[first(v)] || first(v);
