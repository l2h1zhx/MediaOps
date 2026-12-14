/**
 * 画面描述推断（全链路第 0 环）
 *
 * 「选题 → **画面描述** → 底图 → 叠字」里，画面描述是连接文字与图像的那一环。
 * 为什么必须有：实测「下班2小时副业」这种抽象标题直接生图，出来是一团模糊光影 ——
 * 模型不知道「副业」该拍什么。画面必须先由文本模型翻译成「拍得到的东西」，再生图。
 *
 * 两个调用方共用本模块（不能各写一份）：
 *   - content-service：内容生成时一并产出画面描述，存进「画面描述」栏给人和生图用
 *   - image-service.resolveScene：生图前取画面描述（表里已写 > AI 推断 > 规则兜底）
 *
 * 三层回落的设计意图：AI 挂了、额度没了、返回垃圾，都不能让生图断链。
 * 最差也要出一张跟题材沾边的干净图，不能让运营卡在这一步。
 */

import { SCENE_SYSTEM, sceneUserPrompt, cleanScene, guessScene, detectGenericScene } from './prompts.mjs';

/**
 * 调 AI 从标题推一句画面描述。
 * @param {object} ai AIGateway 实例（只用它的 text 能力）
 * @param {string} title 内容标题
 * @param {object} [opts] { platform, body }
 * @returns {Promise<{scene:string, source:'ai'|'rule'}>}
 */
export async function inferScene(ai, title, opts = {}) {
  const t = String(title || '').trim();
  try {
    const raw = await ai.text(
      'cover_scene',
      SCENE_SYSTEM,
      sceneUserPrompt(t, { platform: opts.platform, body: opts.body }),
      // 一句 60 字的话，关思考后 200 token 足够；给 400 留余量。
      // 这里不重试：生图才是主流程，推断失败有规则兜底，没必要为它多花几倍时间。
      { max_tokens: 400, thinking: false }
    );
    let scene = cleanScene(raw, t);
    if (scene) {
      // 通用度检测（2026-12-14）：出图前挡住「桌面+电脑+咖啡」这类通用套。
      // 命中就**重试一次**，并把问题明确告诉模型；再命中就放行但告警
      // （挡死会让人交不了货，而且有时通用图也能用）。
      const gen = detectGenericScene(scene, t);
      if (gen.generic) {
        console.log(`  ⚠️ 画面描述过于通用：${gen.reason}；重试一次`);
        try {
          const raw2 = await ai.text(
            'cover_scene',
            SCENE_SYSTEM,
            sceneUserPrompt(t, { platform: opts.platform, body: opts.body })
              + `\n\n上一次写的是「${scene}」，太通用了（换个标题也成立）。`
              + '请换一个**只有这条内容才成立**的视觉锚点，不要用桌面/电脑/咖啡/笔/浅景深。',
            { max_tokens: 400, thinking: false }
          );
          const scene2 = cleanScene(raw2, t);
          if (scene2) {
            const gen2 = detectGenericScene(scene2, t);
            if (!gen2.generic) {
              console.log(`  ✓ 重试后锚点具体了：${scene2.slice(0, 40)}`);
              return { scene: scene2, source: 'ai' };
            }
            console.log(`  ⚠️ 重试仍通用（${gen2.reason}），采用第二次结果但需人审`);
            return { scene: scene2, source: 'ai', warning: '画面描述仍偏通用，建议人工改「画面描述」栏' };
          }
        } catch { /* 重试失败就用第一次的结果 */ }
        console.log(`  ⚠️ 重试未改善，沿用第一次（偏通用）：${scene.slice(0, 40)}`);
        return { scene: scene, source: 'ai', warning: '画面描述偏通用，建议人工改「画面描述」栏' };
      }
      return { scene, source: 'ai' };
    }
    // 判空的原因要打出来：模型确实返回了东西，只是没过清洗（含写字内容/白纸/无实物/抄标题）。
    // 不打这行的话，看到「走了规则兜底」会误判成 AI 挂了，白白去查网络。
    console.log(`  ⚠️ AI 返回的描述没过清洗，改用规则兜底；原文：${String(raw).slice(0, 60)}`);
  } catch (e) {
    // AI 挂了不该让链路断 —— 落到规则兜底，并把原因说清楚（不静默降级）
    console.log(`  ⚠️ 画面描述推断失败，改用规则兜底：${String(e.message).slice(0, 100)}`);
  }
  return { scene: guessScene(t), source: 'rule' };
}
