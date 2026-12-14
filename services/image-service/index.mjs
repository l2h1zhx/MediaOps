/**
 * 图片生成服务（P3）
 *
 * 用 AI Gateway 的 image 能力生成封面/插图，并把结果回写到 contents 表。
 *
 * 对外接口：
 *   generateCover(contentId, prompt, opts?)   封面 → cover_file_token
 *   generateInlineImages(contentId, prompts)  插图 → image_file_tokens
 *   downloadToLocal(url, name)                把远程图拉到 local/cache（发布前用）
 *
 * 字段说明：
 *   - cover_file_token / image_file_tokens 字段实际存的是「图源引用」：
 *     优先 AI 返回的 URL；发布时由 publish 环节下载并上传到平台/飞书。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { list, update, F, where, encDatetime } from '../../adapters/feishu/records.mjs';
import { downloadBuffer } from '../../adapters/net/request.mjs';
import { lark } from '../../adapters/feishu/client.mjs';
import { createGateway } from '../ai-gateway.mjs';
import { NO_TEXT_TAIL, coverPrompt, sanitizeScene } from './prompts.mjs';
import { stripMeta } from './strip-meta.mjs';
import { inferScene } from './scene.mjs';
import { CROP_SIZES, CANVAS, canvasPlatform } from './sizes.mjs';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CACHE_DIR = path.join(ROOT, 'local', 'cache');
// 从顶部裁切的工具（纯标准库 Python，替代 sips 的居中裁）
const CROP_PY = path.join(ROOT, 'services', 'image-service', 'crop_top.py');

/**
 * 提示词里是否已经带了「不要文字」的约束。
 * 带了就不重复追加 —— 重复堆否定词反而会稀释指令，模型更容易乱画。
 */
function hasNoText(p) {
  return /不得出现任何文字|不要出现任何文字|画面中不要出现任何文字|无文字字符/.test(String(p || ''));
}

export class ImageService {
  /**
   * @param {object} [opts] { gateway }
   */
  constructor(opts = {}) {
    this.ai = opts.gateway || createGateway();
  }

  /** 按 content_id 取一条内容 */
  async getContent(contentId) {
    const rows = await list('contents', {
      filter: where(F.eq('content_id', contentId)),
      limit: 1,
    });
    return rows[0] || null;
  }

  /**
   * 从标题推断「画面描述」——全链路的第 0 环，生图前必须先有它。
   *
   * 为什么不让生图模型自己看着标题画：实测「下班2小时副业」这种抽象标题，
   * 模型只会出一团模糊光影（它不知道「副业」该拍什么）。画面必须先用文本模型
   * 想成「拍得到的东西」，再生图。这是「选题 → 画面描述 → 底图 → 叠字」里
   * 早先唯一缺的一环。
   *
   * 三层回落，保证链路永不断：
   *   ① 内容表里已有 visual_scene → 直接用（人工改过就用人的）
   *   ② AI 推断 → 清洗后仍为空则下一步
   *   ③ 关键词规则 guessScene() → 通用干净构图（不调 AI，零额度）
   *
   * @param {string} title 内容标题
   * @param {object} [opts] { platform, body, force, contentId }
   * @returns {Promise<{scene:string, source:'table'|'ai'|'rule'}>}
   */
  async resolveScene(title, opts = {}) {
    const t = String(title || '').trim();
    if (!t) return { scene: guessScene(''), source: 'rule' };

    // ① 内容表里已经有人写好了 → 尊重人的输入，不再让 AI 覆盖
    //
    // ⚠️ 这里**不做 cleanScene 那种完整清洗**（它带「必须含实物名词」「长度 ≥4」
    // 这些给 AI 输出用的判据，拿来洗人工输入会把「桌面一角」这种合理短语判失败，
    // 让 AI 结果悄悄替换掉人的输入 —— 人工优先是硬规则，不该被自动判据推翻）。
    //
    // **但零文字铁律是红线，人的输入也要过它**：实测有人（就是我）写了
    // 「摊开的纸质手账」，模型在纸上画满了手写字符 —— 图作废。
    // 所以这里只跑 sanitizeScene 这一个检查（它只丢「会让模型写字」的段落，
    // 不做长度/主体判断），丢了东西就明确告警，让人知道自己的描述被改过。
    if (opts.contentId && !opts.force) {
      const c = await this.getContent(opts.contentId);
      const saved = String(c?.visual_scene || '').trim();
      if (saved) {
        const safe = sanitizeScene(saved);
        if (safe !== saved) {
          console.log(`  ⚠️ 表里的画面描述含「会让模型写字」的段落，已剔除：`);
          console.log(`     原文：${saved}`);
          console.log(`     改后：${safe || '(为空，改用 AI 推断)'}`);
        }
        if (safe) return { scene: safe, source: 'table' };
      }
    }

    // ② AI 推断 → ③ 规则兜底（实现在 scene.mjs，content-service 共用同一份）
    return inferScene(this.ai, t, { platform: opts.platform, body: opts.body });
  }

  /**
   * 一步到位：标题 → 画面描述 → 完整生图提示词。
   * @param {string} title
   * @param {object} [opts] { platform, body, contentId, force, style }
   * @returns {Promise<{prompt:string, scene:string, source:string}>}
   */
  async buildCoverPrompt(title, opts = {}) {
    const { scene, source } = await this.resolveScene(title, opts);
    return { prompt: coverPrompt(title, { platform: opts.platform, style: opts.style, scene }), scene, source };
  }

  /**
   * 生成封面并写回。
   * @param {string} contentId contents 表的 content_id
   * @param {string} prompt 图片提示词
   * @param {object} [opts] { size, model }
   */
  async generateCover(contentId, prompt, opts = {}) {
    const content = await this.getContent(contentId);
    if (!content) throw new Error(`内容不存在：${contentId}`);
    if (this.ai?.models?.image?.available === false) {
      throw new Error('图片模型未配置：在 config.json 设 models.image_provider 指向带 KEY 的图像 provider（见 config/models/image-openai.provider.json）');
    }

    // 统一补「不得出现任何文字」的硬约束（同 generateInlineImages 的理由：
    // 放在 service 层，任何调用方都绕不过去。文字一律后期由 overlay.mjs 叠）
    const full = hasNoText(prompt) ? prompt : `${prompt}${NO_TEXT_TAIL}`;
    const img = await this.ai.image('cover_image', { prompt: full, ...opts });
    const ref = img.url || (img.b64 ? `data:image/png;base64,${img.b64.slice(0, 64)}...` : '');
    if (!ref) throw new Error('图片生成无返回（url/b64 都为空）');

    // ⚠️ 这个入口**不裁切、不洗元数据**（只把 AI 原始 URL 写回表，不落地不传飞书）。
    //    可见的「AI生成」角标和 C2PA/EXIF 都还在，不能直接拿去发。
    //    要能发的图请用 generateCropped（CLI: image --cover <id> --crop）。
    console.log('  ⚠️ generateCover 未做裁切/洗水印，产出仅供调试；正式出图请用 --crop');

    const fields = {
      cover_file_token: ref,
      updated_at: encDatetime(new Date()),
    };
    await update('contents', content._record_id, fields);
    return { contentId, ref, revised_prompt: img.revised_prompt, raw: img.raw };
  }

  /**
   * 生成多张插图，逗号分隔写回 image_file_tokens。
   * @param {string} contentId
   * @param {string[]} prompts
   * @param {object} [opts]
   */
  async generateInlineImages(contentId, prompts = [], opts = {}) {
    if (!prompts.length) return [];
    const content = await this.getContent(contentId);
    if (!content) throw new Error(`内容不存在：${contentId}`);

    const refs = [];
    for (const p of prompts) {
      // 统一补「不得出现任何文字」的硬约束。放在这一层而不是调用方，
      // 是为了任何入口（CLI/定时任务/别的服务）都无法绕过 —— 文字一律后期叠。
      const full = hasNoText(p) ? p : `${p}${NO_TEXT_TAIL}`;
      const img = await this.ai.image('inline_image', { prompt: full, ...opts });
      const ref = img.url || (img.b64 ? `data:image/png;base64,${img.b64}` : '');
      if (ref) refs.push(ref);
    }

    const fields = {
      image_file_tokens: refs.join(','),
      updated_at: encDatetime(new Date()),
    };
    await update('contents', content._record_id, fields);
    return refs;
  }

  /**
   * 把远程图片 URL 下载到 local/cache/，返回本地路径。
   * 发布前用：把 AI 生成的 URL 落地成文件，再上传到平台。
   * @param {string} url 图片 URL（http/https）
   * @param {string} [name] 文件名（不含扩展名），默认取时间戳
   */
  async downloadToLocal(url, name = `img-${Date.now()}`) {
    if (!url || !/^https?:\/\//i.test(url)) return null;
    fs.mkdirSync(CACHE_DIR, { recursive: true });
    const ext = path.extname(new URL(url).pathname).match(/\.(png|jpe?g|webp|gif)$/i)?.[0] || '.png';
    const target = path.join(CACHE_DIR, `${name}${ext}`);
    // 用统一下载层而不是裸 fetch：本机 Clash 是 fake-IP 模式，裸 fetch 会
    // 拿到 198.18.x 假地址然后静静卡满 10 秒建连超时（图床还常带 302 跳 CDN）。
    const buf = await downloadBuffer(url, { timeoutMs: 60_000 });
    fs.writeFileSync(target, buf);
    return target;
  }

  /**
   * 生成「大一圈」的图并裁掉底部水印区，上传飞书并返回链接。
   *
   * 背景：智谱 cogview 把「AI生成」角标烧在右下角像素里，API 关不掉。
   * 社区通用做法（dsh-guangke 等）：先生成比目标更高的图，裁掉底部含角标的一圈。
   *
   * 四步：生成大图 → 从顶部裁掉底部 240px → 洗隐藏元数据 → 传飞书并设团队可读。
   * 裁切用 Python 标准库（见 crop_top.py 顶部注释，sips 的居中裁会切坏顶部内容）。
   *
   * @param {string} prompt 图片提示词
   * @param {object} config { generate:'1056x1648', target:'1056x1408' }
   * @param {object} meta { name:'内容ID_平台_尺寸_日期.png', folderToken:'飞书文件夹token' }
   * @returns {Promise<{url:string, fileToken:string, target:string, name:string}>}
   */
  async generateCropped(prompt, config, meta = {}) {
    if (!config?.generate || !config?.target) throw new Error('裁切配置需要 generate 和 target 尺寸');
    const [gw, gh] = config.generate.split('x').map(Number);
    const [tw, th] = config.target.split('x').map(Number);
    if (gh <= th || gw < tw) throw new Error(`generate 必须比 target 更高（${config.generate} → ${config.target}）`);

    // 1. 生成大图（同样统一补「不要文字」的硬约束 —— 文字后期叠，AI 只出纯净底图）
    const fullPrompt = hasNoText(prompt) ? prompt : `${prompt}${NO_TEXT_TAIL}`;
    const img = await this.ai.image('cover_image', { prompt: fullPrompt, size: config.generate });
    const url = img.url;
    if (!url) throw new Error('图片生成无 URL（裁切方案需要 URL）');

    // 2. 下载到本地
    fs.mkdirSync(CACHE_DIR, { recursive: true });
    const tmpIn = path.join(CACHE_DIR, `crop-in-${Date.now()}.png`);
    const tmpOut = path.join(CACHE_DIR, `crop-out-${Date.now()}.png`);
    const buf = await downloadBuffer(url, { timeoutMs: 120_000 });
    fs.writeFileSync(tmpIn, buf);

    // 3. 从**顶部**裁掉底部水印区（保留上方 target 高度）
    //
    // ⚠️ 不能用 `sips --cropToHeightWidth`：它是**居中裁**。
    // 实测（2026-12-08，sips-316）：1648→1408 上下各去 120px —
    // 顶部内容被无端切掉（封面顶部一行字被切一半，看着像「提示词写坏了」），
    // 底部水印区却只去掉 120px，角标高于 120px 时根本裁不干净。
    // 而 `--cropOffset` 在这版 sips 上**完全无效**：传 0 0 和 120 0 产出字节数一样。
    //
    // 所以用 Python 标准库按行裁（PNG 行式存储，从顶部取前 th 行即可，像素无损）。
    // 运行时与 watermarks-remover 一致，零新增依赖。
    try {
      const out = execFileSync('python3', [CROP_PY, tmpIn, tmpOut, String(th), '--width', String(tw)], { encoding: 'utf8' });
      const r = JSON.parse(out);
      if (!r.ok) throw new Error(r.error || '未知错误');
    } catch (e) {
      throw new Error(`裁切失败（需要 python3 + 纯 PNG）：${e.message}`);
    }

    // 4. 洗掉隐藏水印（C2PA/EXIF/XMP AI 元数据）
    //    裁切只去可见角标；隐藏元数据仍留在文件里，这一步无损剥离（不动像素）。
    //
    // ⚠️ 原来调 `local/tools/watermarks-remover/.../clean_file.py`，那是一个
    //    外部 clone 的工具放在 `local/` 下 —— 而 `local/` 整个在 .gitignore 里。
    //    后果：换机器 / 重新 clone / 任何 AI 接手，`existsSync` 为 false，
    //    清洗**静默跳过，不报错不告警**。现在改成项目自带的 strip-meta.mjs
    //    （纯 Node，删 chunk 30 行），实测与 Python 版输出**逐字节一致**。
    const tmpWashed = path.join(CACHE_DIR, `washed-${Date.now()}.png`);
    let uploadFrom = tmpOut;
    try {
      const report = stripMeta(fs.readFileSync(tmpOut));
      if (report.changed) {
        fs.writeFileSync(tmpWashed, report.buf);
        console.log(`  🧹 已洗掉隐藏水印：${report.actions.join('、')}`);
        uploadFrom = tmpWashed;
      }
    } catch (e) {
      // 元数据残留不影响图能不能用，不阻断发布；但要说出来，不静默
      console.log(`  ⚠️ 隐藏水印清理失败，用未清理版本：${e.message.slice(0, 80)}`);
    }

    // 5. 上传到飞书「MediaOps 配图」文件夹 + 设置组织内可读（所有人能看到图，本地不占空间）
    const name = meta.name || `cover-${Date.now()}.png`;
    const uploadArgs = ['drive', '+upload', '--file', uploadFrom, '--name', name];
    if (meta.folderToken) uploadArgs.push('--folder-token', meta.folderToken);
    const up = await lark(uploadArgs, { allowFail: false });
    const fileToken = up?.file_token;
    const feishuUrl = up?.url;
    if (!fileToken || !feishuUrl) throw new Error('上传到飞书失败：未返回 file_token/url');

    // 设「组织内获得链接的人可阅读」，同事点链接即可看图
    await lark([
      'drive', 'permission.public', 'patch',
      '--token', fileToken,
      '--type', 'file',
      '--data', JSON.stringify({ link_share_entity: 'tenant_readable' }),
      '--yes',
    ], { allowFail: true });

    // 6. 清理本地临时文件（图在飞书，本地不占空间）
    //    keepLocal=true 时保留一份底图 —— 因为叠字工序（overlay.mjs）需要本地文件：
    //    它把底图 base64 内嵌进 SVG 再截图，没有本地文件就叠不了字。
    //    实测踩过：--crop 传完就把底图删了，紧接着 overlay 报「底图不存在」，
    //    只能从飞书重新下载一遍。所以联跑时（--crop 后接 overlay）必须留一份。
    //
    // ⚠️ 留的必须是**洗过的**那份（uploadFrom），不是 tmpOut。
    //    原来写死 copyFileSync(tmpOut) —— 元数据还在。当时没出事是因为 overlay
    //    走 SVG→Chrome 截图会重编码、元数据自然丢掉；但那是下游偶然兜住上游的错，
    //    不能算设计正确。
    if (meta.keepLocal && fs.existsSync(uploadFrom)) {
      const keepPath = path.join(CACHE_DIR, meta.name || `bg-${Date.now()}.png`);
      fs.mkdirSync(path.dirname(keepPath), { recursive: true });
      fs.copyFileSync(uploadFrom, keepPath);
      for (const f of [tmpIn, tmpOut, tmpWashed]) if (fs.existsSync(f)) fs.unlinkSync(f);
      return { url: feishuUrl, fileToken, target: config.target, name, localPath: keepPath };
    }
    for (const f of [tmpIn, tmpOut, tmpWashed]) {
      if (fs.existsSync(f)) fs.unlinkSync(f);
    }
    return { url: feishuUrl, fileToken, target: config.target, name };
  }
}

/** 便捷工厂 */
export function createImageService(opts) {
  return new ImageService(opts);
}