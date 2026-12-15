/**
 * 手动发布包生成器
 *
 * 插件只支持视频，图文只能人工发。这个模块把一条内容整理成「照着抄就能发」的成品：
 * 标题、正文（含话题）、配图绝对路径清单、发布设置，落到 local/manual/<content_id>.md。
 *
 * 用法（CLI 见 scripts/manual-pack.mjs）：
 *   node scripts/manual-pack.mjs <content_id> [--platform xhs]
 */

import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './publish-service/index.mjs';
import { list, get, where, F, encSelect, parseDatetime } from '../adapters/feishu/records.mjs';

const MANUAL_DIR = path.join(ROOT, 'local', 'manual');

const PLATFORM_CN = { xhs: '小红书', douyin: '抖音', 'wechat-mp': '公众号', bilibili: 'B站', zsz: '知识站' };

/** 从写回的文件标识里取本地卡片路径 —— 飞书回写的是文件名，实体在 local/cards/<content_id> */
function cardFiles(contentId) {
  const dir = path.join(ROOT, 'local', 'cards', contentId, 'png');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter((f) => /\.png$/i.test(f))
    .sort()
    .map((f) => path.join(dir, f));
}

/**
 * 配图清单：优先用飞书云空间链接，本地 PNG 只作兜底。
 *
 * ⚠️ 为什么不能只看本地：card-set --write 上传成功后会**删掉本地 PNG**
 *    （preview.mjs 的 deleteLocal 默认 true）。实测（2026-12-11）刚写完的手发包
 *    「配图：0 张」，因为本地 png/ 目录已被清空 —— 而图其实好好躺在飞书云空间里。
 *    手发包是给人照着发的，人需要的是能点开下载的链接，不是本机路径。
 *    表里 image_file_tokens / cover_file_token 存的就是上传后的飞书链接。
 *
 * @returns {{items:Array<{ref:string,isUrl:boolean}>, fromTable:boolean}}
 */
function imageRefs(content) {
  const split = (v) => String(v || '')
    .split(/[,\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
  // 表里可能混存三种形态：飞书链接 / `local:/abs/path.png` / 裸 file_token。
  // 飞书链接直接给人点；`local:` 剥掉前缀后若文件还在就用本地路径；裸 token 拼成云盘链接。
  const norm = (s) => {
    const m = /^(?:[a-z0-9]+:)?local:(.+)$/i.exec(s);
    if (m) return { ref: m[1], isUrl: false, isToken: false };
    if (/^https?:/i.test(s)) return { ref: s, isUrl: true, isToken: false };
    if (/^[A-Za-z0-9_-]{20,}$/.test(s)) return { ref: 'https://my.feishu.cn/file/' + s, isUrl: true, isToken: true };
    return { ref: s, isUrl: false, isToken: false };
  };
  let items = split(content.image_file_tokens).map(norm);
  // 本地路径可能已被上传后清理，过滤掉不存在的，但保留表里原本就有的远程链接
  items = items.filter((x) => x.isUrl || fs.existsSync(x.ref));
  if (items.length) return { items, fromTable: true };
  const local = cardFiles(content.content_id || '');
  return { items: local.map((ref) => ({ ref, isUrl: false })), fromTable: false };
}

/** 话题数组 → "#a #b #c" */
function topicLine(topics) {
  const arr = Array.isArray(topics) ? topics : String(topics || '').split(/[\s,，、]+/);
  return arr.map((t) => String(t).trim()).filter(Boolean)
    .map((t) => (t.startsWith('#') ? t : '#' + t)).join(' ');
}

export async function buildManualPack(contentId, opts = {}) {
  // 入参是业务编号（c_xxx），不是 record_id；必须按字段查，不能直接 get
  const rows = await list('contents', { filter: where(F.eq('content_id', contentId)), limit: 1 });
  const content = rows[0];
  if (!content) throw new Error(`找不到内容：${contentId}`);

  const platform = opts.platform || 'xhs';
  const title = content.platform_title || content.content_title || '';
  const body = String(content.platform_body || '').trim();
  const topics = topicLine(content.topics);
  const imgsRef = imageRefs(content);
  const imgs = imgsRef.items.map((x) => x.ref);

  // 日历里的定时（若已排产）
  // ⚠️ 字段名是 content_id，不是 content_id_str（后者不存在，服务端直接报"没有该字段"）。
  //    platform 读回来是**数组** `["小红书"]`，必须取首元素再比，否则永远匹配不上，
  //    会静默落到 rows[0] 上，拿错平台的定时。
  let scheduled = '';
  try {
    const rows = await list('content_calendar', {
      filter: where(F.eq('content_id', contentId)),
      all: true,
    });
    const first = (v) => (Array.isArray(v) ? v[0] : v);
    const want = PLATFORM_CN[platform] || platform;
    // ⚠️ 一条内容可能对应**多条**日历任务（发过一版、又排了新一期）。
    //    原来直接 rows[0]，实测（2026-12-11）拿到的是一条已完成任务的旧定时 12-10 03:31，
    //    而真正待发的排在 12-11 20:00 —— 手发包上的「定时」也就跟着错了。
    //    优先级：未完成（待发布）> 已完成，同类取 scheduled_at 最大。
    //    日历状态 2026-12-14 收缩为 4 个，终态只有「已完成」算发完
    //    （「放弃/失败」不是发完，但也不该上包 —— 它们排在后边即可）。
    const DONE = ['已完成'];
    const rank = (st) => (DONE.includes(st) ? 1 : 0);
    const cands = rows
      .filter((r) => first(r.platform) === want)
      .map((r) => ({ r, ts: parseDatetime(r.scheduled_at) }))
      .sort((a, b) => {
        const dr = rank(first(a.r.status)) - rank(first(b.r.status));
        if (dr) return dr;
        return (b.ts ? b.ts.getTime() : 0) - (a.ts ? a.ts.getTime() : 0);
      });
    const t = (cands[0] || {}).r;
    const d = t && parseDatetime(t.scheduled_at);
    if (d) scheduled = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  } catch { /* 没排产就不写时间 */ }

  // 正文里若已自带话题行，就不再重复追加
  const hasTopics = /(^|\n)\s*#[^\s#]+/.test(body);
  const fullBody = hasTopics || !topics ? body : `${body}\n\n${topics}`;

  const lines = [];
  lines.push(`# 手动发布包 · ${title}`, '');
  lines.push(`> 平台：${PLATFORM_CN[platform] || platform}（图文）`);
  lines.push(`> 内容编号：${contentId}`);
  if (scheduled) lines.push(`> 定时：${scheduled}`);
  lines.push('', '---', '');
  lines.push('## 一、标题（复制这一行）', '', '```', title, '```', '');
  lines.push('## 二、正文（复制代码块内全部内容）', '', '```', fullBody, '```', '');
  lines.push('## 三、配图（按顺序上传）', '');
  if (!imgs.length) {
    lines.push('_（这套内容还没生成配图，先跑 `npm run card:set -- ' + contentId + ' --png --write`）_');
  } else {
    const anyUrl = imgsRef.items.some((x) => x.isUrl);
    lines.push(anyUrl
      ? '> 图在飞书云空间「MediaOps 配图」，点链接可直接预览/下载。**按下面顺序上传**：'
      : '> 本地 PNG（还没上传飞书）。');
    lines.push('');
    lines.push('| 顺序 | 图 |', '|---|---|');
    imgsRef.items.forEach((x, i) => {
      const tag = i === 0 ? '封面' : i === imgsRef.items.length - 1 ? '收尾' : '正文';
      const cell = x.isUrl ? `[${tag}](${x.ref})` : `\`${x.ref}\`（${tag}）`;
      lines.push(`| ${String(i + 1).padStart(2, '0')} | ${cell} |`);
    });
  }
  lines.push('', '## 四、发布设置', '');
  lines.push(`- 发布时间：${scheduled || '自选'}${scheduled ? ' 之后任意时间' : ''}`);
  lines.push('- 位置：可不填');
  lines.push('- 可见范围：公开');
  lines.push('');
  lines.push('---', '');
  lines.push('## 为什么是手动', '');
  lines.push('发布助手插件 0.7.1 的两个适配器都只实现了**视频**上传：');
  lines.push('');
  lines.push('- `lib/platforms/xhs.js:41` — `setFiles(..., [ctx.video])`，无图文分支');
  lines.push('- `lib/platforms/douyin.js:33` — `setFiles(..., [ctx.video])`，无图文分支');
  lines.push('');
  lines.push('图文只能「系统生产 → 人工复制」；视频两端都能全自动。');

  const md = lines.join('\n');
  fs.mkdirSync(MANUAL_DIR, { recursive: true });
  const out = path.join(MANUAL_DIR, `${contentId}.md`);
  fs.writeFileSync(out, md, 'utf8');
  return { out, md, title, body: fullBody, images: imgs, scheduled };
}
