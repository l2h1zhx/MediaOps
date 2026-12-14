/**
 * 整套图文渲染：plan 出分页 → 逐页出 SVG → 按统一命名落盘。
 *
 * 一套图不是一张封面。，是「封面 + 正文若干 + 收尾」拼起来的交付物。
 * 编号、风格、水印三者在整套内必须一致，所以渲染放在这里统一做，
 * 不允许外部脚本自己 foreach 拼文件名（那样必然有人漏掉补零）。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { plan, summarize } from './plan.mjs';
import { renderPage } from './svg.mjs';
import { SIZES, THEMES } from './index.mjs';

export var ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export var CARD_DIR = path.join(ROOT, 'local', 'cards');

function stamp(d) {
  var y = d.getFullYear();
  var m = d.getMonth() + 1;
  var day = d.getDate();
  return String(y) + (m < 10 ? '0' + m : '' + m) + (day < 10 ? '0' + day : '' + day);
}

function pad2(n) {
  return n < 10 ? '0' + n : String(n);
}

/** 文件名：内容ID_平台_画幅_日期_序号.svg —— 序号在最尾，按文件名排序即阅读顺序 */
function fileNameFor(contentId, sizeKey, themeKey, day, index) {
  var safe = String(contentId || 'card').replace(/[^\w\u4e00-\u9fa5-]/g, '_');
  var dim = (SIZES[sizeKey] || SIZES.xhs);
  return safe + '_' + sizeKey + '_' + dim.w + 'x' + dim.h + '_' + themeKey + '_' + day + '_' + pad2(index) + '.svg';
}

/**
 * 共享入口：参数规范化 + plan（两条渲染路径的唯一 plan 调用点）。
 *
 * 为什么抽这个（2026-12-14）：renderSet（整套）和 renderCovers（三比例封面）
 * 各自维护一份「参数规范化 + plan 调用」，今天 structure/kicker 透传就是
 * 漏在其中一条上静默失效的 —— 排查两轮。抽成一处后，新增透传参数只改这里。
 */
function preparePlan(input, opts) {
  return plan(input, {
    watermark: input.watermark, kicker: input.kicker, hook: input.hook,
    layout: opts.layout, structure: opts.structure,
  });
}

/**
 * 渲染一整套。
 * @param {object} input { title, body, kicker, hook, watermark }
 * @param {object} [opts] { size, theme, contentId, outDir, date, dryRun }
 * @returns {{pages:object[], files:string[], plan:object, summary:string[]}}
 */
export function renderSet(input, opts) {
  opts = opts || {};
  var sizeKey = SIZES[opts.size] ? opts.size : 'xhs';
  var themeKey = THEMES[opts.theme] ? opts.theme : 'fresh';
  var contentId = String(opts.contentId || input.contentId || 'card').trim();
  // structure 透传收口到 preparePlan（2026-12-14）：这里原来自己拼 plan 参数，
  // 「大字型→色块版式」漏透传就静默失效，实测排查了两轮才发现是两条独立路径。
  var planned = preparePlan(input, opts);
  var day = opts.date || stamp(new Date());
  var outDir = opts.outDir || path.join(CARD_DIR, contentId);

  var files = [];
  if (!opts.dryRun) fs.mkdirSync(outDir, { recursive: true });

  var pages = [];
  for (var i = 0; i < planned.pages.length; i++) {
    var page = planned.pages[i];
    // 封面不带页码/分隔线（2026-12-14）：封面是发到平台的缩略图，
    // 上面的「01/03」是内部页码，不该露给读者；色块型下页码还会压在
    // 深色块上看不清（实测深灰压墨褐，等于一块脏点）。
    var svg = renderPage(page, {
      size: sizeKey, theme: themeKey, preset: opts.preset,
      chrome: page.role !== 'cover',
    });
    var name = fileNameFor(contentId, sizeKey, themeKey, day, page.index);
    var full = path.join(outDir, name);
    if (!opts.dryRun) fs.writeFileSync(full, svg, 'utf8');
    pages.push({ page: page, svg: svg, file: full, name: name });
    files.push(full);
  }

  // 同一套图重渲染时页数可能变少（4 张 → 3 张），多余页码要清掉，
  // 否则后面按目录扫配图会多传废图。
  // ⚠️ 必须**渲染完之后**再清，不能清在渲染前 —— 清在前会把自己刚写的也删掉，
  // 目录直接变空（踩过一次，png 全没了）。
  if (!opts.dryRun) {
    var prefix = fileNameFor(contentId, sizeKey, themeKey, day, 0).replace(/_0*\d+\.[a-z]+$/i, '');
    var keep = {};
    files.forEach(function (f) { keep[path.basename(f)] = 1; });
    var pp = path.basename(prefix);
    try {
      fs.readdirSync(outDir).forEach(function (f) {
        if (f.indexOf(prefix) === 0 && /\.(svg|png)$/i.test(f) && !keep[f]) fs.unlinkSync(path.join(outDir, f));
      });
      var pdir = path.join(outDir, 'png');
      if (fs.existsSync(pdir)) {
        fs.readdirSync(pdir).forEach(function (f) {
          // PNG 比 SVG 多一层 png/ 目录，按同名匹配保留
          var svgName = f.replace(/\.png$/i, '.svg');
          if (f.indexOf(pp) === 0 && /\.png$/i.test(f) && !keep[svgName]) fs.unlinkSync(path.join(pdir, f));
        });
      }
    } catch { /* 清不掉不影响出图 */ }
  }

  return { pages: pages, files: files, plan: planned, summary: summarize(planned), outDir: outDir };
}

/**
 * 三比例封面：麦田只扫这三个固定文件名，而且它默认会用「4:3 补模糊边」生成 16:9。
 * 我们这里三张都自己出真比例，不让任何平台或插件再裁切/补边。
 */
export var COVER_JOBS = [
  { ratio: '3x4', size: 'xhs', name: 'cover-3x4.png', w: 1080, h: 1440, use: '小红书、抖音竖、视频号个人主页卡片' },
  { ratio: '4x3', size: 'cover4x3', name: 'cover-4x3.png', w: 1440, h: 1080, use: 'B站、抖音横、视频号分享卡片' },
  { ratio: '16x9', size: 'bilibili', name: 'cover-16x9.jpg', w: 1920, h: 1080, use: 'YouTube、Instagram' },
];

/**
 * 只渲染三张封面的 SVG（不转位图，转图要 Chrome，交给 CLI 做）。
 * @param {object} input { title, body, kicker, hook, watermark }
 * @param {object} [opts] { theme, contentId, outDir, dryRun }
 */
export function renderCovers(input, opts) {
  opts = opts || {};
  var themeKey = THEMES[opts.theme] ? opts.theme : 'fresh';
  var contentId = String(opts.contentId || input.contentId || 'card').trim();
  // structure 透传收口到 preparePlan（2026-12-14）：「大字型」内容漏透传
  // 永远渲不出色块版式 —— 实测就是这么静默失效的。
  var planned = preparePlan(input, opts);
  var coverPage = planned.pages[0];
  var outDir = opts.outDir || path.join(CARD_DIR, contentId);
  var coverDir = path.join(outDir, '封面');
  if (!opts.dryRun) fs.mkdirSync(coverDir, { recursive: true });

  var out = [];
  for (var i = 0; i < COVER_JOBS.length; i++) {
    var job = COVER_JOBS[i];
    var svg = renderPage(coverPage, { size: job.size, theme: themeKey, preset: opts.preset, chrome: false });
    var svgPath = path.join(coverDir, '_src-' + job.ratio + '.svg');
    if (!opts.dryRun) fs.writeFileSync(svgPath, svg, 'utf8');
    out.push({ ratio: job.ratio, name: job.name, use: job.use, w: job.w, h: job.h, svg: svg, svgPath: svgPath, pngPath: path.join(coverDir, job.name) });
  }
  return { covers: out, dir: coverDir, planned: planned };
}

/**
 * 一整套的引用：封面单字段只放第 1 张，多图字段放全部（含封面）。
 * 平台侧按顺序读多图字段；封面字段是为首页/卡片流单独取的。
 *
 * ⚠️ 存的是**飞书云盘链接**，不是本地路径（这是既定规则，别改成 local:）：
 *   - 图统一放云空间「MediaOps 配图」文件夹（config.feishu.assets_folder_token）
 *   - 表格里存链接 → 点开就能预览/下载，团队所有人都看得到
 *   - 放本地路径只有本机能看，别人一律打不开
 *   - 发布时 publish-service._resolveCover 走 http 分支把图拉回工程目录
 *
 * 这里只算「本地待上传的 PNG 路径」，真正上传由 uploadRefs() 做。
 * 保持同步函数签名是为了不破坏既有调用方。
 */
export function localPngOf(result) {
  var all = result.files;
  var toPng = function (p) {
    if (!p) return '';
    var png = p.replace(/\.svg$/i, '.png');
    var inPng = path.join(path.dirname(p), 'png', path.basename(png));
    if (fs.existsSync(inPng)) return inPng;
    if (fs.existsSync(png)) return png;
    return p;
  };
  var pngs = all.map(toPng).filter(Boolean);
  return { cover: pngs[0] || '', images: pngs };
}

/**
 * 把一套图上传到飞书「MediaOps 配图」并设成组织内可读，返回可写进表的链接。
 * 与 image-service 的上传口径保持一致（同一文件夹、同一权限、同样清本地临时文件）。
 *
 * @returns {{cover:string, images:string[], urls:string[]}}
 */
export async function uploadRefs(result, opts = {}) {
  var { cover, images } = localPngOf(result);
  if (!images.length) return { cover: '', images: [], urls: [] };

  var { uploadImageToFeishu } = await import('./preview.mjs');
  var urls = [];
  for (var i = 0; i < images.length; i++) {
    var idx = String(i + 1).padStart(2, '0');
    var base = path.basename(images[i]).replace(/\.png$/i, '');
    // 命名规则：内容ID_平台_尺寸_日期.png，这里在原名后加页码，保证排序稳定
    var r = await uploadImageToFeishu(images[i], { suffix: '_' + idx, deleteLocal: opts.deleteLocal !== false });
    urls.push(r.url);
  }
  return { cover: urls[0] || '', images: urls, urls: urls, raw: images };
}

export { plan, summarize, renderPage, SIZES, THEMES };
