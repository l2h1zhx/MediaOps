/**
 * 生图提示词：AI 只出「纯净底图」，一切文字后期用代码叠。
 *
 * 为什么这件事要单独成模块（2026-12-08 用户定）：
 *   实测智谱 cogview 对「无文字」这种弱否定几乎无效 —— 提示词写了「无文字」，
 *   出的图里照样有一堆乱码字符（中文尤其明显，看着像字但其实是拼接的笔画）。
 *   根因：中文文字渲染本来就是这个模型的弱项，提示它是「不要画字」等于没提。
 *
 * 所以策略改成两条：
 *   ① 从**正向**描述画面（构图/光线/色调/材质），把「文字」这个概念彻底挤出去
 *   ② 给出**可执行的负向指令**，并明确「如果是海报版面，画面上不要留任何文字位」
 *      （否则模型经常留一块空白"等着放标题"，那块空白很难看）
 *
 * 文字由 `scripts/overlay.mjs` 那道工序后期叠上去 —— 100% 可控、可改、可换字体。
 * 这是社区主流做法（AI 出干净底图 + 代码叠字），也是唯一能让中文不乱的路线。
 */

/** 万能负向尾巴：所有底图提示词都必须带上 */
export const NO_TEXT_TAIL = [
  '画面中不要出现任何文字、字母、汉字、数字、符号、水印、logo、签名、印章、二维码、UI 界面元素。',
  '不要书页、不要海报排版、不要标题框、不要空白文字占位区、不要对话框、不要弹幕。',
  '只要纯粹的影像画面本身。',
].join('');

/** 短版（有些接口对 prompt 长度敏感） */
export const NO_TEXT_SHORT = '画面内不得出现任何文字字母汉字数字符号水印logo，仅为纯影像画面。';

/**
 * 构造封面底图提示词。
 *
 * @param {string} title 内容标题（**只当作题材提示，不会被画进图里**）
 * @param {object} [opts]
 * @param {string} [opts.style] 风格描述，覆盖默认
 * @param {string} [opts.scene] 具体画面描述（优先于按 title 生成的通用描述）
 * @param {string} [opts.platform] 'xhs' | 'douyin' | 'square'
 * @returns {string}
 */
export function coverPrompt(title, opts = {}) {
  const t = String(title || '').trim() || '自媒体内容';
  const platform = opts.platform || 'xhs';
  // 竖版封面留出上方呼吸区，标题后期叠在偏上 1/3 处，不要在底图里留白块
  const compose = platform === 'douyin'
    ? '竖版构图，主体居中偏下，上方留自然的天空或纯净背景过渡，无任何文字'
    : '竖版构图，主体位于画面中部偏下，上方三分之一是自然渐变的空间，无任何文字';

  const style = opts.style || '高级质感摄影风格，柔和自然光，明亮通透的配色，画面干净留白，细节清晰';
  const scene = opts.scene ? `画面内容：${opts.scene}。` : '';

  // 题材只作为「拍什么」的提示，明确说明不要把它当文字内容
  return [
    `一张用于社交媒体封面的摄影作品，题材灵感来自「${t}」。`,
    scene,
    compose + '。',
    style + '。',
    NO_TEXT_TAIL,
  ].join('');
}

/**
 * 构造插图提示词（正文配图，比封面更简洁）。
 */
export function inlinePrompt(desc) {
  return `一张插图，内容：${String(desc || '').trim()}。简洁构图，画面干净，色彩协调。${NO_TEXT_TAIL}`;
}
