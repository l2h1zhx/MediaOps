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
  var planned = plan(input, { watermark: input.watermark, kicker: input.kicker, hook: input.hook, layout: opts.layout });
  var day = opts.date || stamp(new Date());
  var outDir = opts.outDir || path.join(CARD_DIR, contentId);

  var files = [];
  if (!opts.dryRun) fs.mkdirSync(outDir, { recursive: true });

  // 同一套图重渲染时页数可能变少（比如 4 张变 3 张），旧图不清会在目录里留下
  // 已不存在的页码，后面按目录扫配图就会多传一张废图。所以先删同 contentId 的旧 SVG/PNG。
  if (!opts.dryRun) {
    var prefix = fileNameFor(contentId, sizeKey, themeKey, day, 0).replace(/_0*\d+\.[a-z]+$/i, '');
    try {
      fs.readdirSync(outDir).forEach(function (f) {
        if (f.indexOf(prefix) === 0 && /\.(svg|png)$/i.test(f)) fs.unlinkSync(path.join(outDir, f));
      });
      var pdir = path.join(outDir, 'png');
      if (fs.existsSync(pdir)) {
        var pp = path.basename(prefix);
        fs.readdirSync(pdir).forEach(function (f) {
          if (f.indexOf(pp) === 0 && /\.png$/i.test(f)) fs.unlinkSync(path.join(pdir, f));
        });
      }
    } catch { /* 清不掉不影响出图，最坏多一张由调用方兜 */ }
  }

  var pages = [];
  for (var i = 0; i < planned.pages.length; i++) {
    var page = planned.pages[i];
    var svg = renderPage(page, { size: sizeKey, theme: themeKey });
    var name = fileNameFor(contentId, sizeKey, themeKey, day, page.index);
    var full = path.join(outDir, name);
    if (!opts.dryRun) fs.writeFileSync(full, svg, 'utf8');
    pages.push({ page: page, svg: svg, file: full, name: name });
    files.push(full);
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
  var planned = plan(input, { watermark: input.watermark, kicker: input.kicker, hook: input.hook });
  var coverPage = planned.pages[0];
  var outDir = opts.outDir || path.join(CARD_DIR, contentId);
  var coverDir = path.join(outDir, '封面');
  if (!opts.dryRun) fs.mkdirSync(coverDir, { recursive: true });

  var out = [];
  for (var i = 0; i < COVER_JOBS.length; i++) {
    var job = COVER_JOBS[i];
    var svg = renderPage(coverPage, { size: job.size, theme: themeKey, chrome: false });
    var svgPath = path.join(coverDir, '_src-' + job.ratio + '.svg');
    if (!opts.dryRun) fs.writeFileSync(svgPath, svg, 'utf8');
    out.push({ ratio: job.ratio, name: job.name, use: job.use, w: job.w, h: job.h, svg: svg, svgPath: svgPath, pngPath: path.join(coverDir, job.name) });
  }
  return { covers: out, dir: coverDir, planned: planned };
}

/**
 * 一整套的引用：封面单字段只放第 1 张，多图字段放全部（含封面）。
 * 平台侧按顺序读多图字段；封面字段是为首页/卡片流单独取的。
 */
export function refsOf(result) {
  var all = result.files;
  // ⚠️ 必须写 `local:` 前缀，否则 publish-service 的 _resolveCover 认不出来，
  // 会落到最后的 else 分支误判成「是飞书 token，需手动导出封面」，
  // 于是发布停在「找不到编辑封面」。
  // 优先用 PNG（平台要的是位图，SVG 传上去部分平台不认）。
  var toRef = function (p) {
    if (!p) return '';
    var png = p.replace(/\.svg$/i, '.png');
    var pngFull = path.join(path.dirname(p), 'png', path.basename(png));
    var use = fs.existsSync(pngFull) ? pngFull : (fs.existsSync(png) ? png : p);
    return 'local:' + use;
  };
  return {
    cover: toRef(all[0]),
    images: all.map(toRef).join(','),
  };
}

export { plan, summarize, renderPage, SIZES, THEMES };
