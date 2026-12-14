/**
 * 卡片渲染统一入口：plan（分页）→ layout（测量）→ svg（绘制）
 */

import { plan, summarize } from './plan.mjs';
import { buildRows } from './_rows.mjs';
import { createPainter, tx } from './_painter.mjs';
import { wrapText, esc } from './text.mjs';

export var SIZES = {
  xhs: { w: 1080, h: 1440, name: '小红书 3:4' },
  // 抖音图文封面：9:16 必须与 services/image-service/sizes.mjs 的 douyin target 一致，
  // 否则同一份内容在「叠字」和「纯文字卡」两条路线上会出两种尺寸，发布时比例对不上。
  douyin: { w: 1008, h: 1792, name: '抖音图文 9:16' },
  bilibili: { w: 1920, h: 1080, name: 'B站 16:9' },
  square: { w: 1080, h: 1080, name: '方图 1:1' },
  cover4x3: { w: 1440, h: 1080, name: '横封面 4:3（B站/抖音横/视频号分享卡）' },
  // 通用画布（2026-12-14）：9:16 满幅，但内容压在中间 3:4 安全区里。
  // 一份设计出两种用法 —— 抖音直接用 9:16，小红书裁掉上下 240px 即得 3:4。
  //
  // 安全区怎么算的（两个平台的遮挡区取交集）：
  //   小红书 3:4：[240,1680]，顶部 12%(173) 被账号信息压 → 上界 413
  //                              底部 8%(115) 被标题压   → 下界 1565
  //   抖音 9:16 ：底部 18%(346) 被标题/作者压          → 下界 1574
  //   交集：y ∈ [413,1565]（高 1152），x ∈ [86,918]（左右 8% + 右侧 15%）
  // 内容区本身比例 832/1152 = 0.72，接近 3:4 的 0.75，裁切几乎不变形。
  universal: {
    w: 1080, h: 1920, name: '通用 9:16（内容压在 3:4 安全区）',
    safe: { top: 413, bottom: 1565, left: 86, right: 918 },
  },
};

export var THEMES = {
  fresh: { bg: '#F7FBF5', accent: '#2E7D5B', title: '#1B3022', body: '#3A4B40', tag: '#E3F1E8', muted: '#7C9188' },
  warm: { bg: '#FFF9F2', accent: '#D2691E', title: '#3D2A1B', body: '#5A4632', tag: '#FBEADB', muted: '#A08A72' },
  clean: { bg: '#FAFAFA', accent: '#2C6E8F', title: '#1A2B33', body: '#3C4A50', tag: '#E6F0F4', muted: '#7C8E96' },
};

export { plan, summarize };

export var GROW = { para: 64, ledger: 56, pipeline: 52, compare: 48, matrix: 44, data: 80, quote: 104 };

export var SPEC = {
  para: { max: 40, min: 28, gapK: 1.0, cap: 7, budget: 210, lh: 1.62, gapMax: 3 },
  ledger: { max: 38, min: 28, gapK: 1.0, cap: 6, budget: 260, lh: 1.5, gapMax: 2.6 },
  pipeline: { max: 36, min: 28, gapK: 1.05, cap: 5, budget: 220, lh: 1.5, gapMax: 3 },
  compare: { max: 34, min: 28, gapK: 1.0, cap: 4, budget: 220, lh: 1.45, gapMax: 2 },
  matrix: { max: 32, min: 28, gapK: 0.7, cap: 4, budget: 200, lh: 1.42, gapMax: 1 },
  data: { max: 62, min: 40, gapK: 1.4, cap: 3, budget: 130, lh: 1.06, gapMax: 2.6 },
  quote: { max: 80, min: 46, gapK: 1.0, cap: 2, budget: 60, lh: 1.5, gapMax: 1.2 },
};

/** 正文卡版式选择（直接取 plan 里的 layout） */
export function makeCtx(size, theme, scale) {
  var pad = Math.round(size.w * 0.088);
  return {
    x: pad,
    contentW: size.w - pad * 2,
    scale: scale,
    theme: theme,
    wrap: function (text, maxUnits) { return wrapText(text, maxUnits); },
  };
}

/** 在 avail 高度内选最大字号并撑开间距 */
export function fitBlock(layout, units, ctx, avail) {
  var spec = SPEC[layout] || SPEC.para;
  var sc = ctx.scale;
  var maxSize = Math.round((GROW[layout] || spec.max) * sc);
  var minSize = Math.round(spec.min * sc);
  var step = Math.max(2, Math.round(2 * sc));
  var sizes = [];
  for (var z = maxSize; z >= minSize; z -= step) sizes.push(z);
  if (sizes.indexOf(minSize) < 0) sizes.push(minSize);

  var painter = createPainter(ctx);
  for (var i = 0; i < sizes.length; i++) {
    var rows = buildRows(layout, units, sizes[i], ctx, 0, painter);
    if (!rows.length) return null;
    var inner = 0;
    for (var j = 0; j < rows.length; j++) inner += rows[j].h;
    var wt = 0;
    for (j = 0; j < rows.length - 1; j++) wt += rows[j].w;
    var baseGap = Math.max(4, Math.round(sizes[i] * spec.gapK));
    if (inner + wt * baseGap <= avail) {
      var gap = baseGap;
      if (wt > 0) {
   // 行距可以撑开，但按版式封顶：矩阵/对比撑太开就不成格了
        var ceiling = Math.round(baseGap * (spec.gapMax || 2.4));
        var room = Math.floor((avail - inner) / wt);
        gap = Math.min(ceiling, Math.max(baseGap, room));
      }
      return { size: sizes[i], gap: gap, rows: rows, height: inner + wt * gap };
    }
  }
  return null;
}
