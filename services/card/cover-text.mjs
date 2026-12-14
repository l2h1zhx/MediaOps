/**
 * 封面文案统一取数（2026-12-14）
 *
 * 解决什么问题：
 *   原来两条渲染链路各有一套取文案的逻辑 ——
 *     card-set（纯文字卡）  → plan 内部的 autoHook，从正文摘 8~14 字
 *     overlay（底图叠字）   → 先 cover_hook，再 platform_title（可达 20 字）
 *   同一份内容，两条路渲染出来的封面文案可能不一样，甚至一条合规一条不合规。
 *
 *   用户判断正确：「规则应该一样，只是选择文字卡样式或者 AI 生图样式」。
 *   所以这里把取数抽成唯一入口，**文案是一份数据，渲染是多种样式**。
 *
 * 优先级：
 *   ① 显式指定（--title / --hook，人工覆盖最高）
 *   ② content.cover_hook（内容生成时独立产出的 8~14 字，最优）
 *   ③ autoHook 从正文摘（老内容没有 cover_hook 时的兜底）
 *   ④ 标题本身（最后兜底）
 */

import { autoHookFrom } from './plan.mjs';

/** 封面文案的合规区间（和 plan.warnings、cover-spec 的 charsMin/charsMax 同源） */
export var HOOK_MIN = 6;
export var HOOK_MAX = 14;

/**
 * 取封面文案。
 *
 * @param {object} o
 * @param {object} [o.content]  内容记录（飞书 contents 一行）
 * @param {string} [o.override] 人工指定（--title / --hook）
 * @param {string} [o.body]     正文（content.platform_body，用于 autoHook 兜底）
 * @param {string} [o.title]    标题（最后兜底）
 * @returns {{text:string, source:string, ok:boolean, warning:string|null}}
 */
export function resolveCoverText(o) {
  o = o || {};
  var override = String(o.override || '').trim();
  if (override) return verdict(override, 'override');

  var hook = o.content && String(o.content.cover_hook || '').trim();
  if (hook) return verdict(hook, 'cover_hook');

  var body = String(o.body || (o.content && o.content.platform_body) || '');
  var auto = autoHookFrom(body);
  if (auto) return verdict(auto, 'autoHook');

  var title = String(o.title || (o.content && (o.content.platform_title || o.content.content_title)) || '').trim();
  return verdict(title || '自媒体封面', 'title');
}

function verdict(text, source) {
  var t = String(text || '').trim();
  var len = t.length;
  var warning = null;
  if (len > HOOK_MAX) {
    warning = '封面文案 ' + len + ' 字，超过 ' + HOOK_MAX + ' 字（缩略图读不完）：「' + t + '」';
  } else if (len < 4) {
    warning = '封面文案只有 ' + len + ' 字，信息量偏少：「' + t + '」';
  }
  var label = { override: '人工指定', cover_hook: '内容生成时产出', autoHook: '从正文摘取', title: '标题兜底' }[source] || source;
  return { text: t, source: source, sourceLabel: label, ok: !warning, warning: warning };
}
