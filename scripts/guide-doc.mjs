#!/usr/bin/env node
/**
 * 生成飞书「使用说明」文档（可阅读版）
 *
 * 运行：node scripts/guide-doc.mjs
 *
 * 与表格版的区别：表格一行行很难读；这里按分组生成一篇结构化文档，
 * 同事打开飞书文档就能像读手册一样看，标题/编号步骤/提示框齐全。
 * 内容来自 scripts/guide-content.mjs（使用说明表的镜像）。
 *
 * 幂等：config.json 里记了 guide_doc_token，已存在则 overwrite 更新，不重复建文档。
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { GUIDE } from './guide-content.mjs';
import { lark, ROOT } from '../adapters/feishu/client.mjs';
import { loadConfig, saveConfig } from '../adapters/feishu/records.mjs';

const execFileAsync = promisify(execFile);

const LARK_CLI = process.env.MEDIAOPS_LARK_CLI
  || path.join(process.env.HOME || '', '.workbuddy/binaries/node/cli-connector-packages/bin/lark-cli');

const DOC_TITLE = 'MediaOps 使用说明（团队手册）';

/** 按分组渲染 Markdown */
function renderMarkdown() {
  const groups = new Map();
  for (const g of GUIDE) {
    // 入口行只放在表格里引导跳转，文档自身不再重复引用自己
    if (g.guide_id === 'g-doc-entry') continue;
    if (!groups.has(g.section)) groups.set(g.section, []);
    groups.get(g.section).push(g);
  }

  const lines = [
    `# ${DOC_TITLE}`,
    '',
    '> 这是 MediaOps 内容运营系统的团队使用手册。系统以飞书为数据中心：自动找热点 → AI 选选题 → 写内容 → 排期发布 → 采数据 → 复盘。团队成员只需在飞书里协作，不需要装任何软件、不需要懂代码。',
    '',
  ];

  let n = 0;
  for (const [section, items] of groups) {
    lines.push(`## ${section}`, '');
    for (const g of items) {
      n++;
      lines.push(`### ${n}. ${g.title}`, '');
      // steps 里每行可能自带「1. xxx」编号，或「方案A：」这类普通行。
      // 已有编号的保持原样（否则飞书会渲染成 "- 1. xxx" 很乱），普通行才加 "- "。
      const stepLines = String(g.steps || '').split('\n').map((s) => s.trim()).filter(Boolean);
      if (stepLines.length === 1) {
        lines.push(stepLines[0], '');
      } else {
        for (const s of stepLines) {
          // 已是 "- xxx" 或 "1. xxx" 的行原样保留，普通行补 "- "
          if (/^([-*]\s|\d+\.\s)/.test(s)) lines.push(s);
          else lines.push(`- ${s}`);
        }
        lines.push('');
      }
      if (g.tips) lines.push(`> 提示：${g.tips}`, '');
    }
  }

  lines.push('---', '');
  lines.push('需要改配置（AI KEY、发布平台）？找管理员跑 `npm run config-wizard`；调整定时节奏：`npm run schedule`（详见 README「自定义定时」）。');
  lines.push('');
  lines.push('> **免责声明**：本工具为非官方开源辅助工具，与飞书及各平台无隶属关系。自动化操作存在账号风控/限流/封号等风险；AI 内容发布前请人工核对。完整条款见仓库 `DISCLAIMER.md`。');
  lines.push('');
  return lines.join('\n');
}

async function main() {
  const md = renderMarkdown();
  // @file 只接受 cwd 相对路径，写到项目根的临时文件
  const tmpRel = './_guide-doc-content.md';
  const tmpAbs = path.join(ROOT, tmpRel);
  fs.writeFileSync(tmpAbs, md, 'utf8');

  const cfg = loadConfig();

  // 优先写「Base 内的文档块」（同事不离开多维表格就能读），
  // 没有则用独立飞书文档 token（兼容旧配置）。
  const inBase = cfg.feishu?.guide_block_doc_token;
  const standalone = cfg.feishu?.guide_doc_token;
  const target = inBase || standalone;

  let result;
  if (target) {
    result = await lark([
      'docs', '+update',
      '--doc', target,
      '--command', 'overwrite',
      '--doc-format', 'markdown',
      '--content', `@${tmpRel}`,
    ], { allowFail: false });
    console.log(`使用说明手册已更新（${inBase ? 'Base 内文档' : '独立文档'}）：${target}`);
  } else {
    // 兜底：Base 里还没有文档块 → 先在 Base 内建一个 docx block
    const tk = cfg.feishu.base_app_token;
    const created = await lark([
      'base', '+base-block-create',
      '--base-token', tk,
      '--type', 'docx',
      '--name', '使用说明手册',
    ], { allowFail: false });
    const docToken = created?.block?.docx_token || created?.block?.obj_token || '';
    if (!docToken) throw new Error('在 Base 内创建文档块失败，未返回 docx_token');
    cfg.feishu.guide_block_id = created.block.id;
    cfg.feishu.guide_block_doc_token = docToken;
    saveConfig(cfg);
    result = await lark([
      'docs', '+update',
      '--doc', docToken,
      '--command', 'overwrite',
      '--doc-format', 'markdown',
      '--content', `@${tmpRel}`,
    ], { allowFail: false });
    console.log(`使用说明手册已创建于 Base 内：${docToken}`);
  }

  fs.unlinkSync(tmpAbs);
  return result;
}

main().catch((e) => { console.error('文档生成失败:', e.message); process.exit(1); });
