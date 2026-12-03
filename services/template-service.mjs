/**
 * 模板排版服务 —— 内容库编排层
 *
 * 历史：本文件原有一套独立的 SVG 排版实现（单页、线性折行、固定位置），
 * 与 services/card/ 那套（分页 plan + 7 种版式 + 多画幅）重复，两边都在生成卡片。
 * 现已合并：**排版统一走 services/card/**，本文件只做「读 contents 表 → 调卡片渲染
 * → 写回 cover_file_token」这层编排，不再自己拼 SVG。
 *
 * 对外接口保持不变，调用方（scripts/card.mjs、scripts/card-set.mjs）无需改动：
 *   renderCard(contentId, opts)   从 contents 表取内容 → 生成卡片 → 落盘 → 返回路径
 *   renderFromData(data, opts)    直接用数据生成（不查库）
 *   toPng(svgPath, pngPath, opts) SVG 转 PNG（委托 services/card/png.mjs）
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { list, F, where, update, encDatetime } from '../adapters/feishu/records.mjs';
import { SIZES, THEMES } from './card/index.mjs';
import { renderPage } from './card/svg.mjs';
import { plan } from './card/plan.mjs';
import { toPng as pngFromSvg } from './card/png.mjs';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CARD_DIR = path.join(ROOT, 'local', 'cards');

// 画幅与主题统一由 services/card 提供，这里只做转出，避免两处定义漂移
export { SIZES, THEMES };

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
   *
   * 走 services/card 的 plan → renderPage 流程，与 card-set 出图规范一致。
   * @param {object} data { title, body, tags }
   * @param {object} [opts] { size='xhs', theme='fresh', name }
   */
  renderFromData(data, opts = {}) {
    const sizeKey = opts.size || 'xhs';
    const themeKey = opts.theme || 'fresh';

    const planned = plan(
      {
        title: String(data.title || ''),
        body: String(data.body || '').replace(/#[^\s#]+/g, ''),
        tags: (Array.isArray(data.tags) ? data.tags : []).map((t) => String(t).replace(/^#/, '')),
        contentId: data.contentId || '',
        name: opts.name,
      },
      { size: sizeKey, theme: themeKey }
    );

    // plan 只产数据不落盘，这里只出**第一张**（封面），
    // 与旧的 renderFromData 语义一致：单张卡片。整套多图走 card-set。
    const page = planned.pages[0];
    const svg = renderPage(page, { size: sizeKey, theme: themeKey });

    fs.mkdirSync(CARD_DIR, { recursive: true });
    const name = opts.name || `card_${Date.now()}`;
    const svgPath = path.join(CARD_DIR, `${name}.svg`);
    fs.writeFileSync(svgPath, svg, 'utf8');

    const sz = SIZES[sizeKey] || SIZES.xhs;
    return {
      svgPath,
      size: `${sz.w}x${sz.h}`,
      theme: themeKey,
      chars: {
        title: String(data.title || '').split('\n').length,
        body: String(data.body || '').split('\n').length,
        tags: (Array.isArray(data.tags) ? data.tags : []).length,
      },
    };
  }

  /**
   * SVG → PNG（发布平台通常要位图）。
   * 实现在 services/card/png.mjs，本方法只是转发，保持旧调用方兼容。
   */
  toPng(svgPath, pngPath = svgPath.replace(/\.svg$/, '.png'), opts = {}) {
    return pngFromSvg(svgPath, pngPath, opts);
  }
}

export function createTemplateService() {
  return new TemplateService();
}
