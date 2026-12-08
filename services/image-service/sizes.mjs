/**
 * 画幅尺寸单一真相源（生图 / 裁切 / 叠字三处共用）
 *
 * 为什么单独成模块：这三个环节各自写一份尺寸表，改一处忘一处就会出现
 * 「底图是 3:4、叠字画布是 9:16」这种对不上的情况 —— 叠字时 preserveAspectRatio
 * 会自己裁切填满，看着能出图，但标题位置全偏了，很难查。
 *
 * 两条硬约束（踩过）：
 *   ① **必须是精确比例**。小红书 1024×1360 = 0.75294，差 0.4%，平台容器会轻微拉伸；
 *      1056×1408 = 0.7500 正好 3:4，且宽高都是 16 的倍数、像素 1.49M ≤ 2^21（智谱上限）。
 *   ② generate 必须比 target 高 240px：那 240px 就是智谱「AI生成」角标烧进去的区域，
 *      裁切是**从顶部**裁（sips 的 --cropToHeightWidth 是居中裁，会切坏顶部内容）。
 */

/** 各平台「生成尺寸 → 目标尺寸」 */
export const CROP_SIZES = {
  xhs: { generate: '1056x1648', target: '1056x1408' },
  // 智谱限制像素 ≤2^21：1088×2160 超限，一点一点试到 1008×2032 → 1008×1792（精确 9:16）
  douyin: { generate: '1008x2032', target: '1008x1792' },
  square: { generate: '1024x1280', target: '1024x1024' },
};

/** 叠字画布：必须与上面的 target 完全一致（多出来的只是兼容纯文字卡路线 A/D 的画幅） */
export const CANVAS = {
  xhs: { w: 1056, h: 1408 },
  douyin: { w: 1008, h: 1792 },
  square: { w: 1080, h: 1080 },
  bilibili: { w: 1920, h: 1080 },
  cover4x3: { w: 1440, h: 1080 },
  channels: { w: 1056, h: 1408 },
  kuaishou: { w: 1008, h: 1792 },
};

/** 内容平台的 key 归一：内容表里可能存中文（小红书），也可能存英文（xhs） */
const PLATFORM_ALIAS = {
  小红书: 'xhs', xhs: 'xhs',
  抖音: 'douyin', douyin: 'douyin',
  // 视频号/快手/微信生态都是竖版：视频号同小红书 3:4，快手同抖音 9:16
  视频号: 'xhs', channels: 'xhs',
  快手: 'douyin', kuaishou: 'douyin',
  // B站是横版，但生图只支持 3:4/9:16/1:1 三档；先按 3:4 出，横版另走纯文字卡路线
  B站: 'xhs', bilibili: 'xhs',
  公众号: 'xhs', 'wechat-mp': 'xhs',
  square: 'square',
};

/**
 * 取内容适用的画幅 key —— **只会返回 CROP_SIZES 里的键**（xhs/douyin/square）。
 *
 * 为什么不返回 channels/kuaishou：这两个平台的画幅与 xhs/douyin 完全一样（3:4 / 9:16），
 * 单独开键会让「生图拿不到裁切配置」这种坑重现一次。叠字画布那边由 CANVAS 兜。
 *
 * @param {string} [raw] 内容表的 platform 字段（读回来可能是数组）
 * @returns {'xhs'|'douyin'|'square'}
 */
export function canvasPlatform(raw) {
  const v = Array.isArray(raw) ? raw[0] : raw;
  const k = PLATFORM_ALIAS[String(v || '').trim()];
  return CROP_SIZES[k] ? k : 'xhs';
}
