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
import { list, update, F, where, encDatetime } from '../../adapters/feishu/records.mjs';
import { createGateway } from '../ai-gateway.mjs';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CACHE_DIR = path.join(ROOT, 'local', 'cache');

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

    const img = await this.ai.image('cover_image', { prompt, ...opts });
    const ref = img.url || (img.b64 ? `data:image/png;base64,${img.b64.slice(0, 64)}...` : '');
    if (!ref) throw new Error('图片生成无返回（url/b64 都为空）');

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
      const img = await this.ai.image('inline_image', { prompt: p, ...opts });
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
    const res = await fetch(url);
    if (!res.ok) throw new Error(`下载图片失败 HTTP ${res.status}: ${url}`);
    const buf = Buffer.from(await res.arrayBuffer());
    fs.writeFileSync(target, buf);
    return target;
  }
}

/** 便捷工厂 */
export function createImageService(opts) {
  return new ImageService(opts);
}