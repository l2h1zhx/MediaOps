/**
 * SVG → PNG（Chrome headless）
 *
 * 卡片渲染与转图都在 services/card/ 下，避免「渲染」和「转图」分裂成两份。
 * （template-service.mjs 2026-12-14 已删，单张卡需求由 card-set 统一承担。）
 *
 * 关键坑（踩过）：直接让 Chrome 打开 .svg 文件，它会把 SVG 当图片居中显示，
 * 视口大于图形时四周带出白底留边，像素对不齐。必须套一层 margin/padding:0
 * 的 HTML 包装页，并把 --window-size 设成 SVG 自身的宽高。
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

/**
 * 读 SVG 头部的 width/height。
 * @returns {{w:number,h:number}|null}
 */
export function svgSize(svgPath) {
  const head = fs.readFileSync(svgPath, 'utf8').slice(0, 600);
  const mw = /width="(\d+)"/.exec(head);
  const mh = /height="(\d+)"/.exec(head);
  if (!mw || !mh) return null;
  return { w: Number(mw[1]), h: Number(mh[1]) };
}

/**
 * SVG 转 PNG。
 *
 * @param {string} svgPath  源 SVG 路径
 * @param {string} [pngPath] 目标 PNG，默认同名换扩展名
 * @param {{w?:number,h?:number}} [opts] 显式指定尺寸（读不到头部时必传）
 * @returns {string} pngPath
 */
export function toPng(svgPath, pngPath = svgPath.replace(/\.svg$/, '.png'), opts = {}) {
  let dims = opts.w && opts.h ? { w: opts.w, h: opts.h } : null;
  if (!dims) dims = svgSize(svgPath);
  if (!dims) throw new Error('toPng: 读不到 SVG 尺寸，请传 {w,h}');

  const wrapPath = pngPath.replace(/\.png$/, '') + '.wrap.html';
  const svgBody = fs.readFileSync(svgPath, 'utf8');
  fs.writeFileSync(
    wrapPath,
    [
      '<!doctype html><meta charset="utf-8">',
      '<style>html,body{margin:0;padding:0;overflow:hidden;background:transparent}',
      'svg{display:block;width:' + dims.w + 'px;height:' + dims.h + 'px}</style>',
      svgBody,
    ].join('\n'),
    'utf8'
  );

  execFileSync(
    CHROME,
    [
      '--headless',
      '--disable-gpu',
      '--no-sandbox',
      '--hide-scrollbars',
      '--force-device-scale-factor=1',
      '--default-background-color=00000000',
      `--screenshot=${pngPath}`,
      `--window-size=${dims.w},${dims.h}`,
      `file://${path.resolve(wrapPath)}`,
    ],
    { stdio: 'ignore', timeout: 60000 }
  );

  try {
    fs.unlinkSync(wrapPath);
  } catch (e) {
    // 包装页删不掉不影响成品
  }
  return pngPath;
}
