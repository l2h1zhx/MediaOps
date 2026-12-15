#!/usr/bin/env node
/**
 * 把 adapters/feishu/schema.mjs 导出为「平台无关」的 JSON。
 *
 * 为什么需要这个文件：
 *   schema.mjs 是给本项目脚本用的（Node ESM，字段类型用 lark-cli 的字符串规范）。
 *   但外部用户可能用别的 AI agent + 别的飞书接入方式（官方 MCP 走 Open API，
 *   字段类型是数字码；或者手动在网页上点）。他们读不了 .mjs，也不该被绑死在
 *   lark-cli 上。
 *
 *   所以导出成 JSON，并同时给出两套类型映射：
 *     type        —— 语义类型（text / number / select / ...），人类和 AI 都能读
 *     lark_cli    —— lark-cli / WorkBuddy 连接器用（字符串类型）
 *     open_api    —— 飞书 Open API / 官方 MCP 用（数字码）
 *
 * 用法：
 *   node scripts/export-schema.mjs
 *   node scripts/export-schema.mjs --out <path>
 *
 * 输出默认写到 docs/skills/feishu-bootstrap/schema.json
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TABLES, TABLE_KEYS, VIEWS, DASHBOARDS } from '../adapters/feishu/schema.mjs';
import { fieldCN } from '../adapters/feishu/field-cn.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ARGV = process.argv.slice(2);
const OUT = ARGV.includes('--out')
  ? path.resolve(ROOT, ARGV[ARGV.indexOf('--out') + 1])
  : path.join(ROOT, 'docs', 'skills', 'feishu-bootstrap', 'schema.json');

/**
 * 语义类型 → 两套 API 的映射。
 *
 * open_api 数字码来自飞书开放平台「字段类型」定义：
 *   1 多行文本  2 数字  3 单选  4 多选  5 日期  7 复选框
 *   11 人员  13 电话  15 超链接  17 附件  1005 自动编号
 */
const TYPE_MAP = {
  text: { lark_cli: 'text', open_api: 1 },
  'text:url': { lark_cli: 'text', open_api: 15 },
  'text:phone': { lark_cli: 'text', open_api: 13 },
  'text:email': { lark_cli: 'text', open_api: 1 },
  number: { lark_cli: 'number', open_api: 2 },
  'select:single': { lark_cli: 'select', open_api: 3 },
  'select:multi': { lark_cli: 'select', open_api: 4 },
  datetime: { lark_cli: 'datetime', open_api: 5 },
  checkbox: { lark_cli: 'checkbox', open_api: 7 },
  user: { lark_cli: 'user', open_api: 11 },
  attachment: { lark_cli: 'attachment', open_api: 17 },
};

/** 把 schema.mjs 的单字段定义转成通用结构 */
function normalizeField(f) {
  let semantic = f.type;
  if (f.type === 'text' && f.style) semantic = `text:${f.style}`;
  if (f.type === 'select') semantic = f.multiple ? 'select:multi' : 'select:single';

  const map = TYPE_MAP[semantic] || TYPE_MAP.text;

  const out = {
    name: f.name,
    type: semantic,
    required: Boolean(f.core),
    lark_cli: map.lark_cli,
    open_api: map.open_api,
  };

  if (f.options?.length) out.options = [...f.options];
  if (f.precision !== undefined) out.precision = f.precision;
  if (f.note) out.note = f.note;

  return out;
}

function build() {
  const tables = TABLE_KEYS.map((key) => {
    const def = TABLES[key];
    return {
      key,
      name_cn: def.cn,
      primary_field: def.primary,
      // 重要：飞书建表时，fields 的第一项就是主字段，必须放主键
      fields: def.fields.map(normalizeField),
    };
  });

  const views = Object.entries(VIEWS).map(([table, list]) => ({
    table,
    views: list.map((v) => ({
      name: v.name,
      type: v.type,
      ...(v.calendarField ? { calendar_field: v.calendarField } : {}),
      // 日历/gantt 的起止区间。不写这个，calendar 视图建出来是空的时间轴
      ...(v.timebar
        ? {
            timebar: {
              start: fieldCN(v.timebar.start),
              end: fieldCN(v.timebar.end),
              title: fieldCN(v.timebar.title),
            },
          }
        : {}),
      ...(v.groupField ? { group_by_field: v.groupField } : {}),
      // 视图筛选（字段名转中文，值保持原样 —— 值是选项中文名，不能翻）
      ...(v.filter
        ? {
            filter: {
              logic: v.filter.logic || 'and',
              conditions: v.filter.conditions.map(([f, op, val]) => [fieldCN(f), op, val]),
            },
          }
        : {}),
    })),
  }));

  const dashboards = DASHBOARDS.map((d) => ({
    name: d.name,
    blocks: d.blocks.map((b) => ({ name: b.name, type: b.type, position: b.position, config: b.config })),
  }));

  const fieldTotal = tables.reduce((n, t) => n + t.fields.length, 0);
  const coreTotal = tables.reduce((n, t) => n + t.fields.filter((f) => f.required).length, 0);

  return {
    $comment:
      '由 scripts/export-schema.mjs 从 adapters/feishu/schema.mjs 生成，请勿手改。改结构请改 .mjs 后重跑导出。',
    version: 1,
    stats: {
      tables: tables.length,
      fields: fieldTotal,
      required_fields: coreTotal,
      views: views.reduce((n, v) => n + v.views.length, 0),
      dashboards: dashboards.length,
      dashboard_blocks: dashboards.reduce((n, d) => n + d.blocks.length, 0),
    },
    type_hints: {
      '字段为什么有两套类型': '不同接入方式的字段类型定义不一样，按你用的工具取对应那套。',
      lark_cli: {
        used_by: 'WorkBuddy 飞书连接器 / lark-cli 命令行的 --fields 参数',
        text: 'text（超链接/电话/邮箱也是 text，靠 style.type 区分）',
        number: 'number + style:{type:"plain",precision:0..4}',
        select: 'select + multiple:boolean + options:[{name}]',
        datetime: 'datetime',
        checkbox: 'checkbox',
        user: 'user',
        attachment: 'attachment',
      },
      open_api: {
        used_by: '飞书 Open API / 官方 MCP（@larksuiteoapi/lark-mcp）',
        codes: {
          1: '多行文本',
          2: '数字',
          3: '单选',
          4: '多选',
          5: '日期',
          7: '复选框',
          11: '人员',
          13: '电话',
          15: '超链接',
          17: '附件',
        },
      },
    },
    tables,
    views,
    dashboards,
  };
}

const data = build();
const json = JSON.stringify(data, null, 2) + '\n';

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, json, 'utf8');

const rel = path.relative(ROOT, OUT);
console.log(`✓ 已导出 ${rel}`);
console.log(
  `  ${data.stats.tables} 张表 / ${data.stats.fields} 字段（${data.stats.required_fields} 必需）` +
    ` / ${data.stats.views} 自定义视图 / ${data.stats.dashboards} 仪表盘 ${data.stats.dashboard_blocks} 图表`
);
console.log(`  ${(json.length / 1024).toFixed(1)} KB`);
