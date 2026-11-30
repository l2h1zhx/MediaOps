/**
 * ModelScope 图像编辑适配器（异步任务模式）
 *
 * 与 OpenAI 兼容的同步 /images/generations 不同，ModelScope API-Inference 是：
 *   POST /v1/images/generations  + X-ModelScope-Async-Mode: true  → task_id
 *   GET  /v1/tasks/{id}          + X-ModelScope-Task-Type: image_generation → 轮询
 *
 * 关键能力（2026-11-30 实测通过）：
 *   - Qwen/Qwen-Image-2.1 传 image_url:[data URL] 做图生图，保留参考图主体 ✅
 *   - 中文文字渲染强（Qwen-Image 系列特性）
 *   - 免费每天 500 次
 *
 * 用途：C 路线（AI 带字/人脸一致性）、D 路线（真实截图改风格）
 */

const BASE = 'https://api-inference.modelscope.cn';
const DEFAULT_MODEL = 'Qwen/Qwen-Image-2.1';
const POLL_INTERVAL_MS = 5000;
const MAX_POLLS = 60; // 5 分钟

export class ModelScopeEditClient {
  constructor({ apiKey, model = DEFAULT_MODEL } = {}) {
    if (!apiKey) throw new Error('ModelScope 需要 apiKey（魔搭 Access Token）');
    this.apiKey = apiKey;
    this.model = model;
  }

  get headers() {
    return { Authorization: `Bearer ${this.apiKey}`, 'Content-Type': 'application/json' };
  }

  /**
   * 提交异步任务
   * @param {object} opts { prompt, imageUrls?:string[], size?:string, negativePrompt?:string }
   * @returns {Promise<string>} task_id
   */
  async submit({ prompt, imageUrls = [], size = '1024x1360', negativePrompt = '' }) {
    if (!prompt) throw new Error('prompt 必填');
    const body = { model: this.model, prompt, size };
    if (imageUrls.length) body.image_url = imageUrls;
    if (negativePrompt) body.negative_prompt = negativePrompt;
    const res = await fetch(`${BASE}/v1/images/generations`, {
      method: 'POST',
      headers: { ...this.headers, 'X-ModelScope-Async-Mode': 'true' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(120000),
    });
    if (!res.ok) throw new Error(`ModelScope 提交失败 HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const data = await res.json();
    if (!data.task_id) throw new Error(`ModelScope 未返回 task_id: ${JSON.stringify(data).slice(0, 200)}`);
    return data.task_id;
  }

  /**
   * 查询任务（必须带 X-ModelScope-Task-Type，否则报 task not found）
   * @returns {Promise<{status:string, urls:string[]}>}
   */
  async query(taskId) {
    const res = await fetch(`${BASE}/v1/tasks/${taskId}`, {
      headers: { ...this.headers, 'X-ModelScope-Task-Type': 'image_generation' },
      signal: AbortSignal.timeout(60000),
    });
    if (!res.ok) throw new Error(`查询失败 HTTP ${res.status}`);
    const data = await res.json();
    return {
      status: data.task_status, // RUNNING | SUCCEED | FAILED
      urls: data.output_images || [],
      error: data.errors || null,
    };
  }

  /** 提交并等待结果（阻塞） */
  async generate(opts) {
    const taskId = await this.submit(opts);
    for (let i = 0; i < MAX_POLLS; i++) {
      await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
      const r = await this.query(taskId);
      if (r.status === 'SUCCEED') return { url: r.urls[0], urls: r.urls, taskId };
      if (r.status === 'FAILED') throw new Error(`ModelScope 生成失败: ${JSON.stringify(r.error).slice(0, 300)}`);
    }
    throw new Error(`ModelScope 任务超时（${MAX_POLLS * POLL_INTERVAL_MS / 1000}s）task_id=${taskId}`);
  }

  /** 本地图片 → data URL（参考图） */
  static imageToDataUrl(filePath, fs, mime = 'image/jpeg') {
    const buf = fs.readFileSync(filePath);
    return `data:${mime};base64,${buf.toString('base64')}`;
  }
}

export function createModelScopeEdit(opts) {
  return new ModelScopeEditClient(opts);
}
