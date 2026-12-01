/**
 * 图文卡组渲染（无模型调用）
 *
 * 一套图 = 封面卡 + 正文卡 N 张 + 收尾卡，连续编号 01/05..05/05。
 * 全部本地 SVG，不调任何 AI 模型。
 */

import { wrapText, esc } from './text.mjs';

var FONT = 'PingFang SC, Hiragino Sans GB, Microsoft YaHei, sans-serif';

/** 各版式的字号区间与容量上限（以 1080 宽为基准） */
export var SPEC = {
  para: { max: 40, min: 28, gapK: 0.95, cap: 7, budget: 210, lh: 1.62 },
  ledger: { max: 38, min: 28, gapK: 1.0, cap: 6, budget: 260, lh: 1.5 },
  pipeline: { max: 36, min: 28, gapK: 1.05, cap: 5, budget: 220, lh: 1.5 },
  compare: { max: 34, min: 28, gapK: 1.0, cap: 4, budget: 220, lh: 1.45 },
  matrix: { max: 32, min: 28, gapK: 0.9, cap: 4, budget: 200, lh: 1.42 },
  data: { max: 62, min: 40, gapK: 1.2, cap: 3, budget: 130, lh: 1.06 },
  quote: { max: 80, min: 46, gapK: 1.0, cap: 2, budget: 60, lh: 1.5 },
};

function tx(x, y, size, fill, weight, content, extra) {
  return '<text x="' + x + '" y="' + y + '" font-size="' + size + '" font-weight="' + weight +
    '" fill="' + fill + '" font-family="' + FONT + '"' + (extra || '') + '>' + esc(content) + '</text>';
}
