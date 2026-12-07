// publish.json 的字段规格与校验 —— 不依赖任何浏览器 API，纯数据规则。
//
// 来源：插件 lib/bundle.js 的 PLATFORMS + validate（MIT，规则本身是平台公开限制，
// 保留原字段上限以避免各平台静默截断）。相对原版的关键改动只有一处：
//
//   ⚠️ 原版硬性要求 `b.video`，导致「图文」根本无法通过校验 —— 这正是之前
//      拿图文内容往视频管道塞的根源。本版引入 kind 字段（video|image|article|audio），
//      只有 kind=video 才要求 video，图文要求 images。

import fs from 'node:fs';
import path from 'node:path';

export const PLATFORMS = {
  bilibili: { name: 'B 站', fields: { title: [1, 80], desc: [0, 2000] }, tags: { max: 10, each: 20 }, links: true },
  xhs: { name: '小红书', fields: { title: [1, 20], body: [1, 1000] }, topics: true, links: false },
  douyin: { name: '抖音', fields: { title: [1, 30], body: [0, 1000] }, topics: true, maxTopics: 5, links: false },
  channels: { name: '视频号', fields: { shortTitle: [6, 16], body: [0, 1000] }, topics: true, links: false },
  youtube: { name: 'YouTube', fields: { title: [1, 100], desc: [0, 5000] }, tags: { total: 500 }, links: true, noAngle: true },
  x: { name: 'X', fields: { text: [1, 25000] }, links: true },
  instagram: { name: 'Instagram', fields: { caption: [1, 2200] }, links: true, maxHashtags: 30, maxSec: 1200 },
  threads: { name: 'Threads', fields: { text: [1, 500] }, links: true, maxSec: 300 },
  kuaishou: { name: '快手', fields: { title: [0, 30], body: [1, 1000] }, topics: true, links: false },
};

// 小红书、抖音、视频号：不直接引流，最多说「整理成文档了，私信我」
const LEAD = /知识站|课程站|文档库|飞书|主页.{0,8}(搜|看|找)|评论区.{0,8}(链接|领|拿)|点链接|戳链接/;

/**
 * 同一个平台不同 kind 的字数上限不一样，规格表按 (平台, kind) 修正。
 *
 * 实测（2026-12-07）：抖音图文页的标题框是 input[placeholder="添加作品标题"]，
 * 填 40 个汉字会被静默截到 **20**；视频页那个框（填写作品标题，为作品获得更多流量）
 * 上限是 30。原规格表只有平台级 30，对图文会漏报 —— 提交后被截断，人还以为发出去了。
 */
const KIND_FIELDS = {
  'douyin:image': { title: [1, 20] },
};

export const len = (s) => [...(s || '')].length;

// X 的计数：中日韩字符算 2，链接一律算 23
export function xWeight(text) {
  let n = 0;
  const rest = String(text || '').replace(/https?:\/\/\S+/g, () => { n += 23; return ''; });
  for (const ch of rest) n += /[ᄀ-ᇿ⺀-꓏가-힣豈-﫿︰-﹏＀-￯]|\p{Extended_Pictographic}/u.test(ch) ? 2 : 1;
  return n;
}

/** 支持的载体类型。kind 缺省时按有无 images 推断，保持向后兼容 */
export const KINDS = ['video', 'image', 'article', 'audio'];

/**
 * 校验一期工程。
 *
 * @param {object} b publish.json 内容
 * @param {Set<string>|null} files 工程目录里实际存在的相对路径（null = 不检查文件）
 * @returns {{errors:string[], warnings:string[]}}
 */
export function validate(b, files = null) {
  const errors = [], warnings = [];
  const has = (p) => !files || files.has(p);

  if (b.version !== 1) errors.push(`不认识的 version：${b.version}`);

  // 载体判定：显式 kind 优先，否则「有 images 当图文，否则当视频」
  const kind = b.kind || ((b.images || []).length ? 'image' : 'video');
  if (!KINDS.includes(kind)) errors.push(`不认识的 kind：${kind}（可选 ${KINDS.join(' / ')}）`);

  // 载体自身的前置条件
  if (kind === 'video') {
    if (!b.video) errors.push('缺少 video（kind=video 必须有成片）');
    else if (!has(b.video)) errors.push(`找不到视频：${b.video}`);
    for (const [k, p] of Object.entries(b.covers || {})) if (!has(p)) errors.push(`找不到封面 ${k}：${p}`);
  } else if (kind === 'image') {
    const imgs = b.images || [];
    if (!imgs.length) errors.push('缺少 images（kind=image 至少 1 张图）');
    if (imgs.length > 18) errors.push(`图片 ${imgs.length} 张，小红书图文最多 18 张`);
    for (const p of imgs) if (!has(p)) errors.push(`找不到图片：${p}`);
  } else if (kind === 'audio') {
    if (!b.audio) errors.push('缺少 audio（kind=audio 必须有音频文件）');
    else if (!has(b.audio)) errors.push(`找不到音频：${b.audio}`);
  } else if (kind === 'article') {
    if (!String(b.articleBody || b.platforms?.xhs?.body || '').trim()) errors.push('缺少 articleBody（长文正文）');
  }

  if (b.schedule) {
    const t = Date.parse(b.schedule), now = Date.now();
    if (isNaN(t)) errors.push(`定时发布时间看不懂：${b.schedule}（要写成 2026-11-05T18:00:00+08:00）`);
    else if (t < now + 2 * 3600e3) errors.push(`定时发布要晚于现在 2 小时以上：${b.schedule}`);
    else if (t > now + 14 * 86400e3) errors.push(`定时发布最多 14 天以内：${b.schedule}`);
  }

  for (const [id, p] of Object.entries(b.platforms || {})) {
    const spec = PLATFORMS[id];
    if (!spec) { warnings.push(`未知平台 ${id}，会跳过`); continue; }
    const tag = spec.name;
    if (p.skip) { warnings.push(`${tag}：跳过（${p.skip}）`); continue; }

    for (const c of p.covers || []) if (!(b.covers || {})[c]) errors.push(`${tag}：封面 ${c} 没有在 covers 里定义`);
    if (p.video && !has(p.video)) errors.push(`${tag}：找不到这个平台单独指定的视频 ${p.video}`);

    for (const [f, [min, max]] of Object.entries(spec.fields)) {
      const n = len(p[f]);
      if (n < min) errors.push(`${tag}：${f} ${n ? `只有 ${n} 字，至少 ${min} 字` : '为空'}`);
      if (n > max) errors.push(`${tag}：${f} ${n} 字，超过上限 ${max}`);
    }

    // 同平台不同 kind 的上限差异（抖音图文标题 20 字，视频 30 字）
    const kf = KIND_FIELDS[`${id}:${kind}`] || {};
    for (const [f, [min, max]] of Object.entries(kf)) {
      const n = len(p[f]);
      if (n < min) errors.push(`${tag}（${kind}）：${f} ${n ? `只有 ${n} 字，至少 ${min} 字` : '为空'}`);
      if (n > max) errors.push(`${tag}（${kind}）：${f} ${n} 字，超过上限 ${max}（这个通道会被静默截断）`);
    }

    const all = Object.keys(spec.fields).map((f) => p[f] || '').join('\n') + (p.topics || []).join(' ');
    if (!spec.links) {
      if (/https?:\/\/|www\.|\.(com|cn|club|net)\b/i.test(all)) errors.push(`${tag}：正文里有链接，这个平台不能放`);
      if (/(微信|vx|v信|wx)\s*[:：号]?\s*[A-Za-z][-_A-Za-z0-9]{5,}|加微/i.test(all)) errors.push(`${tag}：正文里有微信号，这个平台不能放`);
      else if (/微信/.test(all)) warnings.push(`${tag}：正文提到了「微信」，确认不是在引流`);
      const lead = all.match(LEAD);
      if (lead) errors.push(`${tag}：正文在引流（「${lead[0]}」），这个平台最多写「整理成文档了，私信我」`);
      // 国内短视频平台直接写模型名容易被限流：用 Agent、CC、AI 这类代称
      const model = all.match(/Claude|Codex|ChatGPT|GPT-?\d|Gemini|Anthropic|OpenAI|DeepSeek/i);
      if (model) errors.push(`${tag}：出现了模型/厂商名「${model[0]}」，这个平台要换成 Agent、CC、AI 这类代称`);
      const grok = all.replace(/Grok\s?Bot/gi, '').match(/Grok/i);
      if (grok) warnings.push(`${tag}：出现了单独的「Grok」，确认指的是 Grok Bot 而不是模型`);
    }

    // publish.json 的 requiredTags：每个带标签/话题的平台都必须有
    const list = p.tags || p.topics;
    if (list) for (const t of b.requiredTags || []) if (!list.includes(t)) errors.push(`${tag}：缺少「${t}」标签`);
    if (spec.maxTopics && (p.topics || []).length > spec.maxTopics) {
      errors.push(`${tag}：话题 ${(p.topics || []).length} 个，最多 ${spec.maxTopics} 个（多出来的不会变成话题）`);
    }
    if (spec.noAngle && /[<>]/.test(all)) errors.push(`${tag}：标题或简介里不能有 < 或 >`);
    if (spec.tags) {
      const t = p.tags || [];
      if (spec.tags.max && t.length > spec.tags.max) errors.push(`${tag}：标签 ${t.length} 个，最多 ${spec.tags.max} 个`);
      if (spec.tags.each) t.filter((x) => len(x) > spec.tags.each).forEach((x) => errors.push(`${tag}：标签「${x}」超过 ${spec.tags.each} 字`));
      if (spec.tags.total && t.join(',').length > spec.tags.total) errors.push(`${tag}：标签总长超过 ${spec.tags.total}`);
    }
    if (spec.maxHashtags && (all.match(/#[^\s#]+/g) || []).length > spec.maxHashtags) {
      errors.push(`${tag}：话题标签 ${(all.match(/#[^\s#]+/g) || []).length} 个，最多 ${spec.maxHashtags} 个`);
    }
    if (spec.maxSec && b.durationSec > spec.maxSec) {
      errors.push(`${tag}：视频 ${Math.round(b.durationSec / 60)} 分钟，网页上传最长 ${spec.maxSec / 60} 分钟`);
    }
    if (id === 'instagram' && /https?:\/\//.test(all)) warnings.push('Instagram：配文里的链接点不了，可以改成「主页简介里的链接」');
    if (id === 'threads') {
      const links = (p.text || '').match(/https?:\/\/\S+/g) || [];
      if (links.length > 5) errors.push(`Threads：正文里有 ${links.length} 个链接，最多 5 个`);
      if (p.topic && len(p.topic) > 50) errors.push('Threads：话题超过 50 字');
      if (/(^|\s)#[^\s#]+/.test(p.text || '')) warnings.push('Threads：正文里的 #xx 不会变成话题，话题写在「**话题：**」一行');
      if (b.schedule) warnings.push('Threads：网页版定时不由程序设，会停在「待你发布」，手动设');
    }
    if (id === 'x') {
      const w = xWeight(p.text || '');
      if (w > 280) warnings.push(`X：正文按 X 规则计 ${w}，超过 280，需要 Premium 才能发`);
      if (p.mode === 'article+quote') {
        if (!/^https:\/\/x\.com\/compose\/articles\/edit\/\d+$/.test(p.article || '')) errors.push('X：长文模式需要 article（长文草稿编辑页地址）');
        if (!b.schedule) errors.push('X：长文模式需要定时（schedule）');
      }
    }
  }
  return { errors, warnings };
}

/** 读工程目录，收集实际存在的相对路径（相对路径统一用 / 分隔）*/
export function filesOf(dir) {
  const set = new Set();
  const walk = (rel) => {
    const abs = rel ? path.join(dir, rel) : dir;
    let names;
    try { names = fs.readdirSync(abs); } catch { return; }
    for (const name of names) {
      const r = rel ? `${rel}/${name}` : name;
      let st;
      try { st = fs.statSync(path.join(dir, r)); } catch { continue; }
      if (st.isDirectory()) walk(r);
      else set.add(r);
    }
  };
  walk('');
  return set;
}
