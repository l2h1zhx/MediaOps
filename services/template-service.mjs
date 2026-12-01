/**
 * 模板排版服务（吸收 Easel template-library + card-xiaohongshu）
 *
 * 不依赖图像 API，用 SVG 生成固定画幅的图文卡片：
 *   小红书 1080×1440（3:4）、B站封面 1920×1080（16:9）、通用方图 1080×1080
 *
 * 对外接口：
 *   renderCard(contentId, opts)  从 contents 表取内容 → 生成 SVG → 落盘 → 返回路径
 *   renderFromData(data, opts)   直接用数据生成（不查库）
 *
 * SVG 可直接被浏览器/飞书预览；转 PNG 用系统工具（如 rsvg-convert / Chrome headless）。
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { list, F, where, update, encDatetime } from '../adapters/feishu/records.mjs';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CARD_DIR = path.join(ROOT, 'local', 'cards');

/** 画幅定义（Easel 的固定画幅规范） */
export const SIZES = {
  xhs: { w: 1080, h: 1440, name: '小红书 3:4' },
  bilibili: { w: 1920, h: 1080, name: 'B站 16:9' },
  square: { w: 1080, h: 1080, name: '方图 1:1' },
};

/** 配色方案（Easel card-design 的配色层级） */
export const THEMES = {
  fresh: { bg: '#F7FBF5', accent: '#2E7D5B', title: '#1B3022', body: '#3A4B40', tag: '#E3F1E8' },
  warm: { bg: '#FFF9F2', accent: '#D2691E', title: '#3D2A1B', body: '#5A4632', tag: '#FBEADB' },
  clean: { bg: '#FAFAFA', accent: '#2C6E8F', title: '#1A2B33', body: '#3C4A50', tag: '#E6F0F4' },
};

export class TemplateService {
  /**
   * 从 contents 表取内容 → 生成卡片 → 写回 cover_file_token
   * @param {string} contentId
   * @param {object} [opts] { size, theme, dryRun, writeBack }
   */
  async renderCard(contentId, opts = {}) {
    const rows = await list('contents', { filter: where(F.eq('content_id', contentId)), limit: 1 });
    const content = rows[0];
    if (!content) throw new Error(`内容不存在：${contentId}`);

    const title = String(content.platform_title || content.content_title || '');
    const body = String(content.platform_body || '');
    const tags = Array.isArray(content.hashtags) ? content.hashtags.map(String) : [];
    const data = { title, body, tags, contentId };
    const result = this.renderFromData(data, opts);

    if (!opts.dryRun && opts.writeBack !== false) {
      await update('contents', content._record_id, {
        cover_file_token: result.svgPath,
        updated_at: encDatetime(new Date()),
      });
    }
    return result;
  }

  /**
   * 直接用数据生成卡片 SVG（不查库）
   * @param {object} data { title, body, tags }
   * @param {object} [opts] { size='xhs', theme='fresh', name }
   */
  renderFromData(data, opts = {}) {
    const size = SIZES[opts.size || 'xhs'] || SIZES.xhs;
    const theme = THEMES[opts.theme || 'fresh'] || THEMES.fresh;
    const { w, h } = size;

    const title = this._wrap(String(data.title || ''), 18);
    const bodyLines = this._wrap(String(data.body || '').replace(/#[^\s#]+/g, ''), 26).slice(0, 12);
    const tags = (Array.isArray(data.tags) ? data.tags : []).map((t) => String(t).replace(/^#/, '')).slice(0, 6);

    const pad = Math.round(w * 0.08);
    const titleSize = Math.round(w * 0.062);
    const bodySize = Math.round(w * 0.034);
    const lineH = Math.round(bodySize * 1.65);
    const titleY = Math.round(h * 0.30);

    const titleSvg = title.map((line, i) =>
      `<text x="${pad}" y="${titleY + i * Math.round(titleSize * 1.25)}" font-size="${titleSize}" font-weight="700" fill="${theme.title}" font-family="PingFang SC, Microsoft YaHei, sans-serif">${this._esc(line)}</text>`
    ).join('');

    const bodyY = titleY + title.length * Math.round(titleSize * 1.25) + Math.round(h * 0.05);
    const bodySvg = bodyLines.map((line, i) =>
      `<text x="${pad}" y="${bodyY + i * lineH}" font-size="${bodySize}" fill="${theme.body}" font-family="PingFang SC, Microsoft YaHei, sans-serif">${this._esc(line)}</text>`
    ).join('');

    const tagY = h - Math.round(h * 0.10);
    const tagSvg = tags.map((tag, i) => {
      const tw = tag.length * bodySize * 0.95 + bodySize;
      const x = pad + tags.slice(0, i).reduce((s, t) => s + t.length * bodySize * 0.95 + bodySize * 1.6, 0);
      return `<rect x="${x}" y="${tagY - bodySize}" width="${tw}" height="${Math.round(bodySize * 1.8)}" rx="${Math.round(bodySize * 0.9)}" fill="${theme.tag}"/>` +
        `<text x="${x + bodySize / 2}" y="${tagY + bodySize * 0.25}" font-size="${Math.round(bodySize * 0.85)}" fill="${theme.accent}" font-family="PingFang SC, Microsoft YaHei, sans-serif">${this._esc(tag)}</text>`;
    }).join('');

    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
<rect width="${w}" height="${h}" fill="${theme.bg}"/>
<rect x="0" y="0" width="${Math.round(w * 0.012)}" height="${h}" fill="${theme.accent}"/>
${titleSvg}
${bodySvg}
<line x1="${pad}" y1="${h - Math.round(h * 0.16)}" x2="${w - pad}" y2="${h - Math.round(h * 0.16)}" stroke="${theme.accent}" stroke-width="2" opacity="0.3"/>
${tagSvg}
</svg>`;

    fs.mkdirSync(CARD_DIR, { recursive: true });
    const name = opts.name || `card_${Date.now()}`;
    const svgPath = path.join(CARD_DIR, `${name}.svg`);
    fs.writeFileSync(svgPath, svg, 'utf8');

    return { svgPath, size: `${w}x${h}`, theme: opts.theme || 'fresh', chars: { title: title.length, body: bodyLines.length, tags: tags.length } };
  }

  /**
   * SVG → PNG（发布平台通常要位图）。
   * 用系统 Chrome headless，用户在自己终端执行不受沙箱限制。
   * 窗口尺寸从 SVG 根节点自己的 width/height 读，不写死 —— 否则 16:9 和 1:1 会被裁/留白。
   * @param {string} svgPath
   * @param {string} [pngPath]
   * @param {{w?:number,h?:number}} [opts] 强制覆盖尺寸（一般不用）
   */
  toPng(svgPath, pngPath = svgPath.replace(/\.svg$/, '.png'), opts = {}) {
    const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
    let dims = null;
    if (opts.w && opts.h) dims = { w: opts.w, h: opts.h };
    if (!dims) {
      const head = fs.readFileSync(svgPath, 'utf8').slice(0, 600);
      const mw = /width="(\d+)"/.exec(head);
      const mh = /height="(\d+)"/.exec(head);
      if (mw && mh) dims = { w: Number(mw[1]), h: Number(mh[1]) };
    }
    if (!dims) throw new Error('toPng: 读不到 SVG 尺寸，请传 {w,h}');

    // 直接打开 .svg 会被 Chrome 当成图片居中显示，带出背景和留白；
    // 套一层零边距 HTML，视口多大图就多大，像素严格对齐。
    const wrapPath = pngPath.replace(/\.png$/, '') + '.wrap.html';
    const svgBody = fs.readFileSync(svgPath, 'utf8');
    fs.writeFileSync(wrapPath, [
      '<!doctype html><meta charset="utf-8">',
      '<style>html,body{margin:0;padding:0;overflow:hidden;background:transparent}',
      'svg{display:block;width:' + dims.w + 'px;height:' + dims.h + 'px}</style>',
      svgBody,
    ].join('\n'), 'utf8');

    execFileSync(chrome, [
      '--headless', '--disable-gpu', '--no-sandbox',
      '--hide-scrollbars', '--force-device-scale-factor=1',
      '--default-background-color=00000000',
      `--screenshot=${pngPath}`, `--window-size=${dims.w},${dims.h}`,
      `file://${path.resolve(wrapPath)}`,
    ], { stdio: 'ignore', timeout: 60000 });

    try { fs.unlinkSync(wrapPath); } catch (e) {}
    return pngPath;
  }

  /** 按字符宽度折行（中文按 1，英文/数字按 0.6） */
  _wrap(text, maxUnits) {
    const out = [];
    let cur = '', units = 0;
    for (const ch of String(text)) {
      const u = /[\u4e00-\u9fa5]/.test(ch) ? 1 : 0.6;
      if (units + u > maxUnits && cur) { out.push(cur); cur = ''; units = 0; }
      cur += ch; units += u;
    }
    if (cur) out.push(cur);
    return out;
  }

  _esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
}

export function createTemplateService() {
  return new TemplateService();
}
