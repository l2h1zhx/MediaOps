/**
 * AI Gateway —— 内容生产统一入口
 *
 * 下游（content-service / topic-service 等）只依赖本模块，不关心具体用官方还是中转站。
 * Provider 的切换、KEY 的填选，全在 config/models/*.provider.json + config.json 里完成。
 *
 * 用法：
 *   import { createGateway } from './ai-gateway.mjs';
 *   const ai = createGateway();
 *   const text = await ai.text('content_generate', sys, user);   // 按任务路由到 text 模型
 *   const img  = await ai.image('cover_image', { prompt });       // 按任务路由到 image 模型
 */

import { loadModels } from '../config/models/index.mjs';
import { LlmClient, LlmError } from '../adapters/llm/client.mjs';
import { ImageClient, ImageError } from '../adapters/image/client.mjs';

export class AIGateway {
  /**
   * @param {object} [opts] { config } 传入已加载的模型配置，缺省则调 loadModels()
   */
  constructor(opts = {}) {
    const m = opts.config || loadModels();
    this.models = m;
    this.textClient = new LlmClient(m.text);
    this.imageClient = new ImageClient(m.image);
  }

  /** 把任务名解析成 kind（text|image） */
  _kind(taskKey) {
    const kind = this.models.task_models?.[taskKey] || 'text';
    if (kind !== 'text' && kind !== 'image') {
      throw new Error(`未知的任务模型类型「${kind}」（任务 ${taskKey}）`);
    }
    return kind;
  }

  /**
   * 生成文本。taskKey 决定走 text 模型（可由 task_models 覆盖）。
   * @param {string} taskKey 任务标识，如 'content_generate' / 'topic_analysis'
   * @param {string} system 系统提示词
   * @param {string} user   用户提示词
   * @param {object} [overrides] 模型参数覆盖
   */
  async text(taskKey, system, user, overrides = {}) {
    return this.textClient.prompt(system, user, overrides);
  }

  /** 更底层：直接传消息数组 */
  async complete(taskKey, messages, overrides = {}) {
    return this.textClient.complete(messages, overrides);
  }

  /**
   * 生成图片。taskKey 决定走 image 模型。
   * @param {string} taskKey 任务标识，如 'cover_image' / 'inline_image'
   * @param {object} opts { prompt, n?, size? }
   */
  async image(taskKey, opts = {}) {
    this._kind(taskKey); // 校验任务确实走 image
    return this.imageClient.generate(opts);
  }

  /** 自检：文本+图片连通性 */
  async ping() {
    const t = await this.textClient.ping();
    const i = await this.imageClient.ping();
    return {
      ok: t.ok && i.ok,
      text: t,
      image: i,
      active_provider: this.models.active,
    };
  }

  /** 当前生效 provider 概览（脱敏，只回显 KEY 有无） */
  describe() {
    const { text, image, active, providers } = this.models;
    return {
      active_provider: active,
      providers,
      text: {
        base_url: text.base_url,
        model: text.model,
        key_configured: text.configured,
        key_env: text.api_key_env,
      },
      image: {
        base_url: image.base_url,
        model: image.model,
        key_configured: image.configured,
        key_env: image.api_key_env,
      },
    };
  }
}

export { LlmError, ImageError };
export { loadModels, inspectModels } from '../config/models/index.mjs';

/** 便捷工厂 */
export function createGateway(opts) {
  return new AIGateway(opts);
}