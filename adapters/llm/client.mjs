/**
 * LLM 文本生成适配器（统一接口，OpenAI 兼容协议）
 *
 * 为什么只写一个 client：
 *   OpenAI 官方和中转站（中站）都实现 /v1/chat/completions 这套协议，
 *   差别只有 base_url 和 api_key。所以无需分官方/中转两个实现，
 *   一个 client + 可配 base_url 即可覆盖两者。
 *
 * 用法：
 *   import { LlmClient } from './client.mjs';
 *   const llm = new LlmClient(models.text);   // models 来自 config/models/index.mjs 的 loadModels()
 *   const { text } = await llm.complete([
 *     { role: 'system', content: '你是...' },
 *     { role: 'user', content: '写一篇...' },
 *   ]);
 */

/** 内部 HTTP 请求（用全局 fetch，Node 18+ 自带，零依赖） */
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
      `LLM HTTP ${res.status}: ${data?.error?.message || raw.slice(0, 300)}`
    );
    err.status = res.status;
    err.body = data;
    err.url = url;
    throw err;
  }
  return data;
}

export class LlmError extends Error {
  constructor(message, { status, body, url } = {}) {
    super(message);
    this.name = 'LlmError';
    this.status = status;
    this.body = body;
    this.url = url;
  }
}

const MOCK = process.env.MEDIAOPS_AI_MOCK === '1';

/**
 * 生成一段文本（mock 模式返回假文本，用于不花钱跑通全链路）。
 */
async function _mockComplete(model, messages) {
  const last = [...messages].reverse().find((m) => m.role === 'user');
  const input = last?.content || '';
  const body = [
    `【Mock 文本】模型=${model}，消息=${messages.length} 条`,
    input.slice(0, 120),
    '这是 MEDIAOPS_AI_MOCK=1 的模拟输出，用于验证流程，不代表真实生成结果。',
  ].join('\n');
  return {
    text: body,
    model,
    usage: { prompt_tokens: input.length, completion_tokens: body.length, total_tokens: input.length + body.length },
    raw: { choices: [{ message: { content: body } }], model },
    _mock: true,
  };
}

export class LlmClient {
  /**
   * @param {object} cfg 来自 loadModels().text
   *   { base_url, model, api_key, max_tokens, temperature }
   */
  constructor(cfg = {}) {
    if (!cfg.base_url) throw new LlmError('LLM 配置缺少 base_url');
    if (!cfg.api_key && !MOCK) throw new LlmError('LLM 配置缺少 api_key（未配置 KEY）');
    this.baseUrl = String(cfg.base_url).replace(/\/+$/, '');
    this.model = cfg.model || 'gpt-4o';
    this.apiKey = cfg.api_key || '';
    this.maxTokens = cfg.max_tokens ?? 4096;
    this.temperature = cfg.temperature ?? 0.7;
    this.mock = Boolean(cfg.api_key ? false : MOCK);
  }

  get chatUrl() {
    return `${this.baseUrl}/chat/completions`;
  }

  /**
   * 生成一段文本。
   * @param {Array<{role:string,content:string}>} messages 对话消息
   * @param {object} [overrides] 覆盖默认参数（model/max_tokens/temperature）
   * @returns {Promise<{text:string, model:string, usage?:object, raw:object}>}
   */
  async complete(messages, overrides = {}) {
    const model = overrides.model || this.model;
    if (this.mock) return _mockComplete(model, messages);

    const payload = {
      model,
      messages,
      temperature: overrides.temperature ?? this.temperature,
    };
    if (overrides.max_tokens ?? this.maxTokens) {
      payload.max_tokens = overrides.max_tokens ?? this.maxTokens;
    }

    let data;
    try {
      data = await httpJson(this.chatUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify(payload),
      });
    } catch (e) {
      throw new LlmError(e.message, { status: e.status, body: e.body, url: e.url });
    }

    const choice = data?.choices?.[0];
    if (!choice) {
      throw new LlmError('LLM 返回中没有 choices', { body: data, url: this.chatUrl });
    }
    return {
      text: choice.message?.content ?? '',
      model: data.model || this.model,
      usage: data.usage || null,
      raw: data,
    };
  }

  /**
   * 便捷方法：一段 system + 一段 user 提示。
   * @param {string} system
   * @param {string} user
   * @param {object} [overrides]
   */
  async prompt(system, user, overrides = {}) {
    const messages = [];
    if (system) messages.push({ role: 'system', content: system });
    if (user) messages.push({ role: 'user', content: user });
    const r = await this.complete(messages, overrides);
    return r.text;
  }

  /** 简单连通性自检（health-check 用） */
  async ping() {
    const r = await this.complete(
      [{ role: 'user', content: 'ping' }],
      { max_tokens: 8 }
    );
    return { ok: true, model: r.model, sample: r.text.slice(0, 40) };
  }
}