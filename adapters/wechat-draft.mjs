/**
 * 公众号草稿适配器（吸收麦田 examples/wechat 的本地钩子模式）
 *
 * 设计：公众号**只建草稿，绝不群发**。复用现有 Chrome 扩展填表框架，
 * 但最后一步停在草稿箱，不点群发——比国内其它平台更保守。
 *
 * 用法（本地钩子覆盖，不改主干）：
 *   1. 复制本文件为 adapters/wechat-draft.local.mjs 并按你的公众号后台微调
 *   2. 在 publish-service 的 prepareProject 后检测 platform='wechat-mp' 走本适配器
 *
 * 当前实现：给出契约与占位，检测扩展是否支持公众号；不支持时明确提示等插件更新
 * （与麦田一致——DOM 操作在扩展里，主仓库不硬编码公众号后台 DOM）。
 */

import path from 'node:path';

/** 公众号发布策略：只建草稿 */
export const POLICY = { draftOnly: true, neverMassSend: true };

/**
 * 检测发布助手是否支持公众号（麦田 0.5.1 商店版不支持）
 * @returns {Promise<{supported:boolean, version?:string, message:string}>}
 */
export async function checkSupport() {
  try {
    const { pluginInfo } = await import('../adapters/publisher/core/plugin.mjs');
    const info = pluginInfo();
    if (!info?.dir) return { supported: false, message: '未安装发布助手扩展' };
    // 扩展的 PLATFORMS 里是否有 wechat/wechat-mp
    const mod = await import(pathToFileURL(path.join(info.dir, 'lib', 'bundle.js')).href);
    const supported = Boolean(mod.PLATFORMS?.wechat || mod.PLATFORMS?.['wechat-mp']);
    return {
      supported,
      version: info.version,
      message: supported ? `发布助手 ${info.version} 支持公众号` : `发布助手 ${info.version} 尚不支持公众号，等插件更新`,
    };
  } catch (e) {
    return { supported: false, message: `检测失败：${e.message}` };
  }
}

function pathToFileURL(p) {
  return new URL(`file://${p}`);
}

/**
 * 建草稿（占位契约）。扩展支持后，这里调扩展的 wechat 填写能力，
 * 填完停在草稿箱——绝不调用任何群发/发布接口。
 */
export async function createDraft(dir, publishJson) {
  const support = await checkSupport();
  if (!support.supported) return { ok: false, ...support };
  return {
    ok: true,
    policy: POLICY,
    note: '公众号只建草稿，需人工到公众号后台点群发（系统绝不自动群发）',
    // 实际填写由扩展完成；此处留契约位，扩展支持后接入
    todo: '接入扩展 PLATFORMS.wechat 的填写入口',
  };
}
