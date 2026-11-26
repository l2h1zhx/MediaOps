/**
 * 平台注册表：集中声明各平台的能力与行为差异。
 *
 * 这是平台能力的单一真相源。新增平台只需在此登记，
 * 上层服务通过 getPlatform 查询能力，不硬编码平台判断。
 */

/**
 * @typedef {Object} PlatformSpec
 * @property {string} id            平台标识
 * @property {string} name          中文名称
 * @property {string} homepage      平台主页
 * @property {string} creatorUrl    创作者后台地址
 * @property {string[]} contentTypes 支持的内容类型
 * @property {boolean} requiresManualConfirm 是否必须人工确认发布
 * @property {boolean} supportMetrics      是否支持指标采集
 * @property {boolean} supportFollowers    是否支持粉丝采集
 * @property {boolean} supportAccountVideos 是否支持账号作品列表采集
 * @property {boolean} supportMultiAccount  是否支持多账号
 * @property {string} dedupStrategy  防重复检查策略
 */

/** @type {Record<string, PlatformSpec>} */
export const PLATFORMS = {
  xhs: {
    id: 'xhs',
    name: '小红书',
    homepage: 'https://www.xiaohongshu.com',
    creatorUrl: 'https://creator.xiaohongshu.com',
    contentTypes: ['note', 'video'],
    requiresManualConfirm: true,
    supportMetrics: true,
    supportFollowers: true,
    supportAccountVideos: true,
    supportMultiAccount: false,
    dedupStrategy: 'creator-backend-list',
  },

  douyin: {
    id: 'douyin',
    name: '抖音',
    homepage: 'https://www.douyin.com',
    creatorUrl: 'https://creator.douyin.com',
    contentTypes: ['video', 'image-text'],
    requiresManualConfirm: true,
    supportMetrics: true,
    supportFollowers: true,
    supportAccountVideos: true,
    supportMultiAccount: false,
    dedupStrategy: 'creator-backend-list',
  },

  bilibili: {
    id: 'bilibili',
    name: 'B站',
    homepage: 'https://www.bilibili.com',
    creatorUrl: 'https://member.bilibili.com',
    contentTypes: ['video', 'article'],
    requiresManualConfirm: true,
    supportMetrics: true,
    supportFollowers: true,
    supportAccountVideos: true,
    supportMultiAccount: true,
    dedupStrategy: 'creator-backend-list',
  },

  channels: {
    id: 'channels',
    name: '视频号',
    homepage: 'https://channels.weixin.qq.com',
    creatorUrl: 'https://channels.weixin.qq.com/platform',
    contentTypes: ['video'],
    requiresManualConfirm: true,
    supportMetrics: true,
    supportFollowers: true,
    supportAccountVideos: false,
    supportMultiAccount: false,
    dedupStrategy: 'creator-backend-list',
  },

  youtube: {
    id: 'youtube',
    name: 'YouTube',
    homepage: 'https://www.youtube.com',
    creatorUrl: 'https://studio.youtube.com',
    contentTypes: ['video', 'shorts'],
    requiresManualConfirm: false,
    supportMetrics: true,
    supportFollowers: true,
    supportAccountVideos: false,
    supportMultiAccount: false,
    dedupStrategy: 'studio-content-list',
  },

  x: {
    id: 'x',
    name: 'X',
    homepage: 'https://x.com',
    creatorUrl: 'https://x.com/compose/post',
    contentTypes: ['text', 'image', 'video'],
    requiresManualConfirm: false,
    supportMetrics: true,
    supportFollowers: true,
    supportAccountVideos: false,
    supportMultiAccount: false,
    dedupStrategy: 'scheduled-list-and-profile',
  },

  instagram: {
    id: 'instagram',
    name: 'Instagram',
    homepage: 'https://www.instagram.com',
    creatorUrl: 'https://www.instagram.com',
    contentTypes: ['image', 'reels'],
    requiresManualConfirm: false,
    supportMetrics: true,
    supportFollowers: true,
    supportAccountVideos: false,
    supportMultiAccount: false,
    dedupStrategy: 'profile-existing-check',
  },

  threads: {
    id: 'threads',
    name: 'Threads',
    homepage: 'https://www.threads.com',
    creatorUrl: 'https://www.threads.com',
    contentTypes: ['text', 'image'],
    requiresManualConfirm: false,
    supportMetrics: true,
    supportFollowers: true,
    supportAccountVideos: false,
    supportMultiAccount: false,
    dedupStrategy: 'profile-existing-check',
  },

  zsz: {
    id: 'zsz',
    name: '知识站',
    homepage: '',
    creatorUrl: '',
    contentTypes: ['article'],
    requiresManualConfirm: false,
    supportMetrics: true,
    supportFollowers: true,
    supportAccountVideos: false,
    supportMultiAccount: false,
    dedupStrategy: 'site-backend-check',
  },

  // 微信公众号：与视频号是不同平台，需独立适配。
  // 优先走官方 API 创建草稿；API 不可用时走专用 Chrome 填写后台 + 人工确认。
  'wechat-mp': {
    id: 'wechat-mp',
    name: '微信公众号',
    homepage: 'https://mp.weixin.qq.com',
    creatorUrl: 'https://mp.weixin.qq.com',
    contentTypes: ['article'],
    requiresManualConfirm: true,
    supportMetrics: true,
    supportFollowers: true,
    supportAccountVideos: false,
    supportMultiAccount: false,
    dedupStrategy: 'mp-backend-draft-check',
  },
};

/** 全部平台 ID 列表 */
export const ALL_PLATFORM_IDS = Object.keys(PLATFORMS);

/** 必须人工确认发布的平台 */
export const MANUAL_CONFIRM_PLATFORMS = ALL_PLATFORM_IDS.filter(
  (id) => PLATFORMS[id].requiresManualConfirm
);

/** 可自动提交的平台 */
export const AUTO_SUBMIT_PLATFORMS = ALL_PLATFORM_IDS.filter(
  (id) => !PLATFORMS[id].requiresManualConfirm
);

/**
 * 获取平台规格。未知平台抛出明确错误，避免静默失败。
 * @param {string} id
 * @returns {PlatformSpec}
 */
export function getPlatform(id) {
  const base = String(id).split('@')[0];
  const spec = PLATFORMS[base];
  if (!spec) throw new Error(`未知平台：${id}（可用：${ALL_PLATFORM_IDS.join(', ')}）`);
  return spec;
}

/**
 * 过滤出启用且满足能力条件的平台。
 * @param {string[]} enabledIds
 * @param {keyof PlatformSpec} capability
 */
export function filterByCapability(enabledIds, capability) {
  return enabledIds.filter((id) => {
    const spec = PLATFORMS[String(id).split('@')[0]];
    return spec && spec[capability] === true;
  });
}
