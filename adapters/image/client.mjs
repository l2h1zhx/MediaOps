/**
 * 图片生成适配器（统一接口，OpenAI 兼容协议）
 *
 * 与 LLM 同理：官方和中转站都实现 /v1/images/generations，差别只在 base_url 和 api_key。
 * 一个 client + 可配 base_url 即覆盖两者。
 *
 * 用法：
 *   import { ImageClient } from './client.mjs';
 *   const img = new ImageClient(models.image);   // models 来自 loadModels().image
 *   const out = await img.generate({ prompt: '赛博朋克城市夜景' });
 *   // out.url 为生成图 URL；若中转站返回 b64_json，则 out.b64 有值
 */

async function httpJson(url, { method = 'POST', headers = {}, body } = {}) {
  const res = await fetch(url, { method, headers, body });
  let data = null;
  const raw = await res.text();
  try {
    data = raw ? JSON.parse(raw) : null;
  } catch {
    data = null;
  }
  if (!res.ok) {
    const err = new Error(
      `图片 HTTP ${res.status}: ${data?.error?.message || raw.slice(0, 300)}`
    );
    err.status = res.status;
    err.body = data;
    err.url = url;
    throw err;
  }
  return data;
}

export class ImageError extends Error {
  constructor(message, { status, body, url } = {}) {
    super(message);
    this.name = 'ImageError';
    this.status = status;
    this.body = body;
    this.url = url;
  }
}

const MOCK = process.env.MEDIAOPS_AI_MOCK === '1';

/**
 * 生成一张 mock 图片（1x1 透明 PNG 的 data URL），用于不花钱跑通全链路。
 */
function _mockImage(prompt) {
  // 1x1 透明 PNG
  const b64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
  return {
    url: null,
    b64,
    revised_prompt: `[mock] ${prompt}`,
    raw: { data: [{ b64_json: b64 }] },
    _mock: true,
  };
}

export class ImageClient {
  /**
   * @param {object} cfg 来自 loadModels().image
   *   { base_url, model, api_key, size }
   */
  constructor(cfg = {}) {
    if (!cfg.base_url) throw new ImageError('图片配置缺少 base_url');
    if (!cfg.api_key && !MOCK) throw new ImageError('图片配置缺少 api_key（未配置 KEY）');
    this.baseUrl = String(cfg.base_url).replace(/\/+$/, '');
    this.model = cfg.model || 'gpt-image-1';
    this.apiKey = cfg.api_key || '';
    this.size = cfg.size || '1024x1024';
    this.mock = Boolean(cfg.api_key ? false : MOCK);
  }

  get imageUrl() {
    return `${this.baseUrl}/images/generations`;
  }

  /**
   * 生成图片。
   * @param {object} opts
   *   { prompt, n?, size?, model?, response_format? }
   * @returns {Promise<{url?:string, b64?:string, revised_prompt?:string, raw:object}>}
   */
  async generate(opts = {}) {
    if (!opts.prompt) throw new ImageError('generate 需要 prompt');
    if (this.mock) return _mockImage(opts.prompt);
    const payload = {
      model: opts.model || this.model,
      prompt: opts.prompt,
      n: opts.n ?? 1,
      size: opts.size || this.size,
    };
    if (opts.response_format) payload.response_format = opts.response_format;

    let data;
    try {
      data = await httpJson(this.imageUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify(payload),
      });
    } catch (e) {
      throw new ImageError(e.message, { status: e.status, body: e.body, url: e.url });
    }

    const item = data?.data?.[0];
    if (!item) throw new ImageError('图片接口返回无 data', { body: data });
    return {
      url: item.url || null,
      b64: item.b64_json || null,
      revised_prompt: item.revised_prompt || null,
      raw: data,
    };
  }

  /** 简单连通性自检 */
  async ping() {
    // 用配置的合法尺寸（默认 1024x1024）；不能硬编码 256x256：
    // 智谱 cogview 要求 512-2880 且 16 的倍数，256 会被 API 拒绝（400）。
    const r = await this.generate({
      prompt: '一张纯色占位图',
      size: this.size,
    });
    return { ok: true, has_url: Boolean(r.url), has_b64: Boolean(r.b64) };
  }
}