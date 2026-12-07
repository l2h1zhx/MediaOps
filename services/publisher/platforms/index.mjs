// 平台适配器注册表。
//
// 已搬过来的（不依赖插件）：
//   xhs      小红书   video / image / article / audio（四通道全做）
//   douyin   抖音     video / image
//   bilibili B 站     video（单通道）
//   channels 视频号   video（单通道，表单在 wujie Shadow DOM 里）
//
// 还没搬的（暂时仍走插件回落，见 adapters/publisher/core/driver.mjs 的 mode）：
//   youtube / x / instagram / threads / kuaishou
//
// 新增适配器只要在这里加一行 import + 注册，引擎不用改。

import xhs from './xhs.mjs';
import douyin from './douyin.mjs';
import bilibili from './bilibili.mjs';
import channels from './channels.mjs';

export const adapters = { xhs, douyin, bilibili, channels };

/** 当前这套原生底座支持的平台 id */
export const NATIVE_IDS = Object.keys(adapters);

/** 该平台支持的 kind 列表；没注册返回 null */
export function kindsOf(id) {
  const a = adapters[id];
  return a && a.supports ? a.supports.slice() : null;
}

/** 按 kind 取平台的入口地址（适配器提供 urlFor 就用它，否则用 url） */
export function urlFor(id, kind) {
  const a = adapters[id];
  if (!a) return null;
  return a.urlFor ? a.urlFor(kind) : a.url;
}

export default adapters;
