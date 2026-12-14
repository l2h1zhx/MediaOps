/**
 * 飞书底层客户端（lark-cli 封装）
 *
 * 为什么用 lark-cli 而不是 Open API：
 *   lark-cli 是飞书官方连接器，用「用户本人的 OAuth 身份」操作，
 *   不需要自建应用、不需要配权限、不需要加 Base 协作者。
 *   代价是授权 7 天 refresh，需要定期续期（本模块提供 ensureAuth 检查）。
 *
 * 契约要点（踩过的坑，别改）：
 *   1. 成功判据是返回体 ok === true，不是 code === 0
 *   2. auth 类命令不支持 --as / --format 全局参数
 *   3. --json @ 只接受 cwd 下的相对路径，绝对路径报 unsafe file path
 *   4. 写操作可能要求 --yes（退出码 10 / risk: high-risk-write）
 *   5. 表更新的生效是异步的，写完立刻读可能看不到
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);

export const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..'
);

/** lark-cli 可能的落点，按优先级尝试 */
const CLI_CANDIDATES = [
  process.env.MEDIAOPS_LARK_CLI,
  'lark-cli',
  path.join(
    os.homedir(),
    '.workbuddy/binaries/node/cli-connector-packages/bin/lark-cli'
  ),
].filter(Boolean);

let resolvedCli = null;

/** 找到可用的 lark-cli 可执行文件 */
export async function resolveCli() {
  if (resolvedCli) return resolvedCli;
  for (const c of CLI_CANDIDATES) {
    try {
      await execFileAsync(c, ['--version'], { timeout: 15_000 });
      resolvedCli = c;
      return c;
    } catch {
      /* 试下一个 */
    }
  }
  throw new LarkError(
    'lark-cli 不可用。请确认飞书连接器已启用，或设置 MEDIAOPS_LARK_CLI 指向可执行文件。',
    { type: 'env' }
  );
}

export class LarkError extends Error {
  constructor(message, { code, type, subtype, hint, raw } = {}) {
    super(message);
    this.name = 'LarkError';
    this.code = code;
    this.type = type;
    this.subtype = subtype;
    this.hint = hint;
    this.raw = raw;
  }
}

const DEFAULT_TIMEOUT = Number(process.env.MEDIAOPS_LARK_TIMEOUT_MS || 60_000);

/**
 * 调用 lark-cli，返回 data 部分。
 *
 * @param {string[]} args
 * @param {object} [opts]
 * @param {boolean} [opts.allowFail] 失败时返回 {ok:false,...} 而不抛
 * @param {boolean} [opts.globalFlags] 是否附加 --as user --format json（auth 类命令传 false）
 * @param {string}  [opts.as] 身份，默认 user
 * @param {number}  [opts.timeout]
 * @param {string}  [opts.cwd]
 */
export async function lark(args, opts = {}) {
  const {
    allowFail = false,
    globalFlags = true,
    as = 'user',
    timeout = DEFAULT_TIMEOUT,
    cwd = ROOT,
  } = opts;

  const cli = await resolveCli();
  const full = globalFlags ? [...args, '--as', as, '--format', 'json'] : [...args];

  let stdout = '';
  let stderr = '';
  try {
    const r = await execFileAsync(cli, full, {
      cwd,
      timeout,
      maxBuffer: 32 * 1024 * 1024,
      env: { ...process.env },
    });
    stdout = r.stdout || '';
    stderr = r.stderr || '';
  } catch (e) {
    stdout = e.stdout || '';
    stderr = e.stderr || '';
    if (!stdout && !stderr) {
      // 进程根本没起来（ENOENT / 超时 / 被杀）
      throw new LarkError(`lark-cli 执行失败：${e.message}`, {
        code: e.code,
        type: 'process',
        raw: null,
      });
    }
  }

  let parsed;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    const text = (stdout || stderr).trim();
    if (allowFail) return { ok: false, error: { message: text.slice(0, 400) } };
    throw new LarkError(`lark-cli 返回非 JSON：${text.slice(0, 200)}`, {
      type: 'parse',
      raw: text,
    });
  }

  if (parsed.ok === true) return parsed.data ?? parsed;
  if (allowFail) return parsed;

  const err = parsed.error || {};
  throw new LarkError(
    err.message || `lark-cli 调用失败（${args.slice(0, 3).join(' ')}）`,
    {
      code: err.code,
      type: err.type,
      subtype: err.subtype,
      hint: err.hint,
      raw: parsed,
    }
  );
}

/**
 * 授权状态。注意：此命令不接受 --as / --format。
 * 返回 {available, userName, openId, status, refreshExpiresAt, expiresInDays}
 */
export async function authStatus() {
  const st = await lark(['auth', 'status'], { allowFail: true, globalFlags: false });
  if (!st || st.ok === false) {
    throw new LarkError('读取授权状态失败，请执行：lark-cli auth login --recommend', {
      type: 'auth',
      raw: st,
    });
  }
  const u = st?.identities?.user || {};
  const exp = u.refreshExpiresAt ? new Date(u.refreshExpiresAt) : null;
  return {
    available: Boolean(u.available),
    userName: u.userName || null,
    openId: u.openId || null,
    status: u.status || 'unknown',
    refreshExpiresAt: u.refreshExpiresAt || null,
    expiresInDays: exp ? (exp.getTime() - Date.now()) / 86_400_000 : null,
    bot: st?.identities?.bot || null,
  };
}

/**
 * 确认授权可用，否则抛出带指引的错误。
 * Worker 每次启动都应调用。
 */
export async function ensureAuth({ warnDays = 3 } = {}) {
  const s = await authStatus();
  if (!s.available) {
    throw new LarkError(
      '飞书用户身份不可用。执行：lark-cli auth login --recommend',
      { type: 'auth' }
    );
  }
  const warnings = [];
  if (s.expiresInDays !== null && s.expiresInDays < warnDays) {
    warnings.push(
      `飞书授权将在 ${s.expiresInDays.toFixed(1)} 天后过期，执行 lark-cli auth login --recommend 续期`
    );
  }
  return { ...s, warnings };
}

// ---------- 临时文件（--json @ 只接受 cwd 下相对路径） ----------

const TMP_DIR = path.join(ROOT, '.tmp');

/** 把对象写进 .tmp，返回相对 ROOT 的路径（供 @ 引用） */
export function writeTmp(name, obj) {
  fs.mkdirSync(TMP_DIR, { recursive: true });
  const safe = String(name).replace(/[^\w.-]/g, '_');
  const p = path.join(TMP_DIR, safe);
  fs.writeFileSync(p, JSON.stringify(obj, null, 2), 'utf8');
  return path.relative(ROOT, p);
}

export function cleanupTmp() {
  try {
    fs.rmSync(TMP_DIR, { recursive: true, force: true });
  } catch {
    /* 忽略 */
  }
}

/**
 * 清掉 1 小时前的临时载荷（rec-/upd-/batch-*）。
 *
 * 为什么必须有：每次飞书写操作都往 .tmp 落一份 `--json @` 载荷（lark-cli 只吃
 * cwd 下相对路径），写入完成后没有任何人删它。实测（2026-12-14）攒了 4949 个
 * 文件 / 22MB —— 一个月量级就是上万个 inode，纯垃圾。
 *
 * 保留 1 小时而不是全清：worker 与脚本可能并发写，删掉正在被引用的载荷会让
 * 那次写操作失败。1 小时远大于单次 lark 调用的时长，安全。
 */
export function pruneTmp(maxAgeMs = 60 * 60_000) {
  let removed = 0;
  try {
    if (!fs.existsSync(TMP_DIR)) return 0;
    const cutoff = Date.now() - maxAgeMs;
    for (const name of fs.readdirSync(TMP_DIR)) {
      // 只删本模块生成的运行时载荷，别碰 .tmp/backup 这类人工留档
      if (!/^(rec|upd|batch|batchupd|add|fields)-/.test(name)) continue;
      const p = path.join(TMP_DIR, name);
      try {
        if (fs.statSync(p).mtimeMs < cutoff) {
          fs.unlinkSync(p);
          removed += 1;
        }
      } catch {
        /* 单个文件删不掉不影响其余 */
      }
    }
  } catch {
    /* .tmp 不可读就放弃，不影响主流程 */
  }
  return removed;
}

// ---------- 错误诊断 ----------

/** 把错误翻译成可执行的下一步提示 */
export function diagnose(err) {
  const msg = String(err?.message || '');
  const type = err?.type || '';
  const code = err?.code;
  const tips = [];

  if (/command not found|ENOENT/i.test(msg) || type === 'process') {
    tips.push('lark-cli 未找到 → 确认飞书连接器已启用，或设置 MEDIAOPS_LARK_CLI');
  }
  if (/unauthorized|token|auth|重新登录|refresh|expired/i.test(msg) || type === 'auth') {
    tips.push('授权失效 → lark-cli auth login --recommend');
  }
  if (/scope|permission|forbidden|1254036/i.test(msg)) {
    tips.push('权限范围不足 → lark-cli auth login --recommend 补授权');
  }
  if (code === 1254040 || /NOTEXIST|not exist/i.test(msg)) {
    tips.push('Base 或 Table 不存在 → 检查配置里的 token / table_id');
  }
  if (/confirmation|high-risk|退出码 10/i.test(msg)) {
    tips.push('该操作需要确认 → 命令加 --yes');
  }
  if (/unsafe file path/i.test(msg)) {
    tips.push('--json @ 只接受 cwd 下相对路径 → 用 writeTmp() 生成路径');
  }
  if (!tips.length) tips.push(`原始报错：${msg.slice(0, 300)}`);
  return tips;
}
