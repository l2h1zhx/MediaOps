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

/**
 * 内部 HTTP 请求（走 adapters/net/request.mjs 的 node:https，不用全局 fetch）
 *
 * timeoutMs 必须给：早先这里没有超时，上游一挂死，请求就一直挂着，
 * 整条 worker 队列被一个请求堵住（实测 topic-plan 因此从「每小时」退化成
 * 「几小时跑一次」，看起来像调度问题，其实是这里没有下界）。
 *
 * 为什么不用 fetch：本机 Clash 是 fake-IP 模式，域名会解析成 198.18.x
 * 这种公网不存在的假地址，undici 不认代理层、又硬编码 10 秒建连超时，
 * 表现就是「随机卡 10 秒、十条坏四条」。request.mjs 自己解析真实 IP
 * 并复用连接池，实测 10/10 通过。细节见那个文件的头部注释。
 */
import { requestJson } from '../net/request.mjs';

async function httpJson(
  url,
  { method = 'POST', headers = {}, body, timeoutMs = 0, connectTimeoutMs = 8_000 } = {}
) {
  try {
    return await requestJson(url, { method, headers, body, timeoutMs, connectTimeoutMs });
  } catch (e) {
    const err = new LlmError(
      e.status === 'timeout'
        ? `LLM 请求超时（${timeoutMs}ms 未响应）`
        : `LLM 请求失败：${e.message}`,
      { status: e.status, body: e.body, url: e.url || url }
    );
    // 能不能重试由底层判定，别在这里再猜一遍：网络层/超时/429/5xx 可重试，
    // 4xx（key 错、参数错）重试只会白烧额度。
    err.retriable = Boolean(e.retriable);
    if (e.code) err.code = e.code;
    throw err;
  }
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
    // 单次请求超时。默认 60 秒：NIM 实测正常 4-16 秒，60 秒足够判定「挂了」，
    // 又不至于把偶发的慢请求误杀。
    this.timeoutMs = cfg.timeout_ms ?? 60_000;
    // 默认关思考（provider 配置里 thinking:true 可开）。
    // 这不是"省着用"，是本项目所有文本任务（热点摘要、选题打分、平台改写）
    // 都是「给定输入产出结构化短文本」，没有需要多步推理的。开着只会
    // 每条约 1300 token 的思考开销、多 6-8 秒延迟，还有一定概率把预算烧光
    // 返回空串 —— 三项都是纯损失。
    this.thinking = cfg.thinking ?? false;
  }

  get chatUrl() {
    return `${this.baseUrl}/chat/completions`;
  }

  /**
   * 生成一段文本。
   * @param {Array<{role:string,content:string}>} messages 对话消息
   * @param {object} [overrides] 覆盖默认参数（model/max_tokens/temperature/thinking）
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

    // 思考开关。这跟「省 token」无关，是能不能拿到正文的问题：
    // 推理型模型（NIM nemotron 等）的 reasoning_tokens 计入 max_tokens，
    // 且思考长度不可控 —— 实测让模型输出 {"a":1} 这种 6 token 的东西，
    // 它先烧 1292 token 思考，max_tokens 给 300 时直接烧满 300、content 为空串。
    // 打分/抽字段/按模板改写这类任务本就不需要思考链，关掉后：
    // 同一条 9.4s / 1333 token  ->  1.6s / 40 token，且不再出现空正文。
    // 需要推理的任务（复盘分析等）别关，显式传 thinking:true 即可。
    const thinking = overrides.thinking ?? this.thinking;
    if (thinking === false) {
      // 只发这一个字段。别"顺手两个都带上"：
      // NIM 实测只认 chat_template_kwargs.thinking，
      // 同时带 enable_thinking 会 400 Unsupported parameter(s): enable_thinking，
      // 整条请求直接失败 —— 关思考的写法必须比思考本身更确定。
      payload.chat_template_kwargs = { ...(payload.chat_template_kwargs || {}), thinking: false };
    }

    let data;
    const timeoutMs = overrides.timeout_ms ?? this.timeoutMs;
    // 重试只在「网络层/超时/429/5xx」发生 —— 这类是瞬时故障，重试有意义。
    // 4xx（key 错、参数错）重试只会白白多等一轮，直接抛。
    //
    // 默认 2（即最多 3 次机会）。原来给 3 是权宜：那时请求走全局 fetch，
    // 会被本机 Clash 的 fake-IP 骗到假地址上，10 条有 4 条静静卡满 undici
    // 硬编码的 10 秒建连超时，只能靠多试几次碰运气。现在 httpJson 改走
    // adapters/net/request.mjs（自己解析真实 IP + 连接池），实测 10/10 一次过，
    // 这个值退回正常网络的量级：真的抖了才重试，不再拿它兜 DNS 的锅。
    const maxAttempts = Math.max(1, overrides.retries ?? 2);
    let lastErr = null;
    // 已经因为「上游不认 thinking 参数」摘过一次就不再摘，避免死循环
    let stripped = false;
    let attempt = 0;
    while (attempt < maxAttempts) {
      attempt++;
      try {
        data = await httpJson(this.chatUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${this.apiKey}`,
          },
          body: JSON.stringify(payload),
          timeoutMs,
        });
        break;
      } catch (e) {
        // 上游明确不认 chat_template_kwargs（400/422）时，摘掉该字段立刻重试一次，
        // 不要因为「可选优化」把整条任务搞挂。这不是理论风险：OpenAI 官方端点、
        // 部分中转站会回 unrecognized parameter 并整条拒绝。
        // 注意 attempt-- ：摘参数的这一次重试不消耗重试预算，否则 retries=1 时会
        // 因为这次降级把正课次数用光，直接落到"未返回数据"。
        if (!stripped && payload.chat_template_kwargs
            && (e.status === 400 || e.status === 422)
            && /thinking|chat_template|unknown|unrecognized|unsupported|extra/i.test(String(e.message))) {
          stripped = true;
          delete payload.chat_template_kwargs;
          attempt--;
          continue;
        }
        lastErr = new LlmError(e.message, { status: e.status, body: e.body, url: e.url });
        // 能不能重试以底层判定为准：网络层/超时/429/5xx 才 retriable。
        // 原来这里自己拼一遍 status 列表，和底层对不上时就会“该重的没重、不该重的重了”。
        const retriable = e.retriable === true
          || e.status === 'timeout'
          || e.status === 429
          || (typeof e.status === 'number' && e.status >= 500);
        if (!retriable || attempt === maxAttempts) break;
        await new Promise((r) => setTimeout(r, attempt * 1000));
      }
    }
    if (!data) throw lastErr || new LlmError('LLM 未返回数据', { url: this.chatUrl });

    const choice = data?.choices?.[0];
    if (!choice) {
      throw new LlmError('LLM 返回中没有 choices', { body: data, url: this.chatUrl });
    }
    const usage = data.usage || null;
    return {
      text: choice.message?.content ?? '',
      model: data.model || this.model,
      usage,
      raw: data,
      // 思考是否真的关掉了。上游不认参数时会照常思考（reasoning_tokens > 0），
      // 有这一位能在日志里一眼看出"关了但没关成"，而不是猜。
      thinking_off: Boolean(usage?.completion_tokens_details?.reasoning_tokens === 0),
      reasoning_tokens: usage?.completion_tokens_details?.reasoning_tokens ?? null,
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