/**
 * 内容生产服务（P3 核心）
 *
 * 业务流：选题(topic) → 母版内容(contents, 母版) → 各平台版本(contents, 平台版本)
 *
 * 依赖：
 *   - AI Gateway（services/ai-gateway.mjs）：文本/图片生成，官方/中转站无感知
 *   - 飞书 records（adapters/feishu/records.mjs）：读写 topics / contents / account_styles
 *
 * 对外接口（给 Worker job / 手动脚本用）：
 *   generateMaster(topicId)        选题 → 母版
 *   generatePlatformVersion(masterId, platform)  母版 → 平台版本
 *   generateForTopic(topicId, platforms)  一次跑完：母版 + 指定平台版本
 *   getTopic(id) / getContent(id) / listByTopic(topicId)  查询辅助
 *
 * 幂等：母版按 topic_id 唯一（content_type=母版）；平台版本按 topic_id+platform 唯一。
 * 重复调用会覆盖更新，不会重复建记录。
 */

import {
  list,
  get,
  create,
  update,
  F,
  where,
  encSelect,
  encNumber,
  encDatetime,
} from '../../adapters/feishu/records.mjs';
import { platformCN, providerCN, promptCN } from '../../adapters/feishu/labels.mjs';
import { createGateway } from '../ai-gateway.mjs';
import { inferScene } from '../image-service/scene.mjs';

/** 生成一个稳定 content_id（母版用 topic 派生，平台版本加平台后缀） */
function contentIdFor(topicId, platform) {
  const base = `c_${String(topicId).replace(/[^\w-]/g, '_')}`;
  return platform ? `${base}__${platform}` : `${base}__master`;
}

const PROMPT_VERSION = 'v1';

export class ContentService {
  /**
   * @param {object} [opts] { gateway } 注入 gateway；缺省则按 config/models 创建
   */
  constructor(opts = {}) {
    this.ai = opts.gateway || createGateway();
  }

  // ---------- 查询辅助 ----------

  /** 按 id 读一条 topic */
  async getTopic(topicId) {
    const rows = await list('topics', {
      filter: where(F.eq('topic_id', topicId)),
      limit: 1,
    });
    return rows[0] || null;
  }

  /** 按 id 读一条 content */
  async getContent(contentId) {
    const rows = await list('contents', {
      filter: where(F.eq('content_id', contentId)),
      limit: 1,
    });
    return rows[0] || null;
  }

  /** 按 topic 取全部 contents（含母版与平台版本） */
  async listByTopic(topicId) {
    return list('contents', {
      filter: where(F.eq('topic_id', topicId)),
      all: true,
    });
  }

  /** 读账号风格库（按 account_id） */
  async getAccountStyle(accountId) {
    const rows = await list('account_styles', {
      filter: where(F.eq('account_id', accountId)),
      limit: 1,
    });
    return rows[0] || null;
  }

  // ---------- 生产 ----------

  /**
   * 选题 → 母版内容。
   * @param {string} topicId 选题库的 topic_id
   * @param {object} [opts] { contentType } 默认 '图文'
   * @returns {Promise<object>} { recordId, created, content }（content 为写入的字段）
   */
  async generateMaster(topicId, opts = {}) {
    const topic = await this.getTopic(topicId);
    if (!topic) throw new Error(`选题不存在：${topicId}`);

    const accountId = topic.account_id;
    const style = await this.getAccountStyle(accountId);
    if (!style) {
      throw new Error(
        `账号风格库没有 account_id=${accountId} 的记录，先在 account_styles 表建一条`
      );
    }

    // 组装提示词
    const sys = this._masterSystemPrompt(style, topic);
    const user = this._masterUserPrompt(topic, opts.contentType || '图文');

    const contentId = contentIdFor(topicId);
    const now = new Date();

    // 已有则更新（幂等）
    const existing = await this.getContent(contentId);
    const fields = {
      content_id: contentId,
      topic_id: topicId,
      account_id: accountId,
      content_type: '母版',
      version: encNumber(existing?.version || 0) + 1,
      model_provider: providerCN(this.ai.models.text.provider),
      model_name: this.ai.models.text.model,
      prompt_version: promptCN(PROMPT_VERSION),
      review_status: '待审核',
      created_at: encDatetime(existing ? null : now),
      updated_at: encDatetime(now),
    };

    // 先占位建/更新（保证幂等 + 失败可查），再生成正文
    let rid = existing?._record_id || null;
    if (existing) {
      await update('contents', existing._record_id, fields);
    } else {
      // 生成需要时间，先建一条带状态的记录
      fields.content_title = `（生成中）${topic.topic_title || ''}`;
      fields.platform_title = '';
      fields.platform_body = '';
      rid = await create('contents', fields);
    }

    // 生成正文（文本）
    const text = await this.ai.text('content_generate', sys, user, {
      // 2500：关思考后一条正文 800-1500 token（见 adapters/llm/client.mjs 的注释），
      // 2500 覆盖最长平台也够。原来 3000 里那 500 是给思考链的，现在不用了。
      max_tokens: 2500,
      thinking: false,
    });

    const final = {
      ...fields,
      content_title: text.split('\n')[0].replace(/^#+\s*/, '').slice(0, 120) || topic.topic_title,
      platform_title: text.split('\n')[0].replace(/^#+\s*/, '').slice(0, 120) || topic.topic_title,
      platform_body: text,
    };
    delete final._rid; // 内部字段不写库

    await update('contents', rid, final);
    return { recordId: rid, created: !existing, content: final };
  }

  /**
   * 母版 → 指定平台版本。
   * @param {string} masterId 母版 content_id（不是 record_id）
   * @param {string} platform 平台 key，如 'xhs' / 'douyin' / 'wechat-mp'
   * @returns {Promise<object>} { recordId, created, content }
   */
  async generatePlatformVersion(masterId, platform) {
    const master = await this.getContent(masterId);
    if (!master) throw new Error(`母版内容不存在：${masterId}`);
    // 飞书单选字段读回来是数组 ["母版"]，也可能是字符串，统一取值再比较
    const masterType = Array.isArray(master.content_type) ? master.content_type[0] : master.content_type;
    if (masterType !== '母版') {
      throw new Error(`content_id=${masterId} 不是母版（当前 ${masterType}）`);
    }

    const style = await this.getAccountStyle(master.account_id);
    const topic = master.topic_id ? await this.getTopic(master.topic_id) : null;
    const platformRules = this._platformRules(platform);

    const sys = this._platformSystemPrompt(style, platformRules, master);
    const user = `母版正文：\n\n${master.platform_body || master.platform_title || ''}\n\n请按上面要求改写成${platformRules.cn}版本。`;

    const contentId = contentIdFor(master.topic_id, platform);
    const now = new Date();
    const existing = await this.getContent(contentId);
    const fields = {
      content_id: contentId,
      topic_id: master.topic_id,
      account_id: master.account_id,
      content_type: '平台版本',
      platform: encSelect(platformCN(platform)),
      model_provider: providerCN(this.ai.models.text.provider),
      model_name: this.ai.models.text.model,
      prompt_version: promptCN(PROMPT_VERSION),
      review_status: '待审核',
      version: encNumber(existing?.version || 0) + 1,
      created_at: encDatetime(existing ? null : now),
      updated_at: encDatetime(now),
    };

    const body = await this.ai.text('platform_rewrite', sys, user, {
      max_tokens: 1800,
      thinking: false,
    });

    // 平台标题 + 正文 + 话题标签
    //
    // 不能只取 lines[0] 当标题、剩下全当正文：模型经常在正文后面**再复述一遍**
    // 标题和全文（尤其 nemotron），直接切会得到「正文……#标签 标题 正文……」这种
    // 粘连结果，发到平台上是明显的重复内容。这里做一次去重：
    // 从第 2 行起扫，遇到「和标题完全相同」或「和第一段正文完全相同」的行就截断。
    const rawLines = body.split('\n').map((l) => l.trim()).filter(Boolean);
    const platformTitle =
      rawLines[0]?.replace(/^#+\s*/, '').slice(0, 120) ||
      master.platform_title ||
      master.content_title;

    const bodyStart = rawLines.slice(1);
    const cut = [];
    const firstPara = bodyStart.find((l) => !/^#/.test(l));
    for (let i = 0; i < bodyStart.length; i++) {
      // 标题（或带 # 的标题）再次出现 → 后面全是复述，丢弃
      const bare = bodyStart[i].replace(/^#+\s*/, '');
      if (i > 2 && bare === platformTitle) break;
      // 第一段正文再次出现 → 同样视为复述开头
      if (i > 2 && firstPara && bodyStart[i] === firstPara) break;
      cut.push(bodyStart[i]);
    }

    const rest = cut.join('\n') || body;
    const tags = this._extractTags(rest, platformRules.maxTags);

    // 画面描述：在这里一并产出，而不是等生图时再猜。
    // 理由：这一环的本质是「把标题翻译成拍得到的东西」，跟改写文案是同一件事，
    // 让模型在理解完标题、写完正文的上下文里顺手给一句，比事后单看标题瞎猜准得多。
    //
    // 优先级：**本平台版本自己的** > 母版 > 重新推断。
    // 早先只读母版，结果人改了小红书那行的画面描述，一重跑就被母版的旧值盖回去 ——
    // 而人真正会去改的就是平台版本这一行（生图读的也是这一行）。
    const savedScene =
      String(existing?.visual_scene || '').trim() || String(master.visual_scene || '').trim();
    let scene = '';
    if (savedScene) {
      scene = savedScene;
    } else {
      const inf = await inferScene(this.ai, platformTitle, { platform, body: rest });
      scene = inf.scene;
      if (inf.source !== 'ai') console.log(`  ⚠️ ${platform} 画面描述走了规则兜底`);
    }

    const final = {
      ...fields,
      platform_title: platformTitle,
      platform_body: rest,
      hashtags: encSelect(tags),
      visual_scene: scene,
    };

    if (existing) {
      await update('contents', existing._record_id, final);
      return { recordId: existing._record_id, created: false, content: final };
    }
    const rid = await create('contents', final);
    return { recordId: rid, created: true, content: final };
  }

  /** 一次跑完：母版 + 若干平台版本 */
  async generateForTopic(topicId, platforms = []) {
    const out = { master: null, versions: [] };
    const master = await this.generateMaster(topicId);
    out.master = master;
    for (const p of platforms) {
      if (!p) continue;
      const v = await this.generatePlatformVersion(master.content.content_id, p);
      out.versions.push(v);
    }
    return out;
  }

  // ---------- 提示词模板 ----------

  _masterSystemPrompt(style, topic) {
    const s = style || {};
    return [
      '你是一位资深自媒体内容策划与写手。',
      '下面是这个账号的固定风格设定，任何输出都必须严格贴合，不要跑偏：',
      `- 定位：${s.brand_positioning || '（未设置）'}`,
      `- 目标受众：${s.target_audience || '（未设置）'}`,
      `- 语气：${s.tone || '（未设置）'}`,
      `- 写作风格：${s.writing_style || '（未设置）'}`,
      `- 句式结构：${s.sentence_structure || '（未设置）'}`,
      `- 标题套路：${s.title_patterns || '（未设置）'}`,
      `- 开头套路：${s.opening_patterns || '（未设置）'}`,
      `- 正文结构：${s.content_structure || '（未设置）'}`,
      `- 常用词：${(s.preferred_words || []).join('、') || '（未设置）'}`,
      `- 禁用词：${(s.forbidden_words || []).join('、') || '（未设置）'}`,
      `- 合规红线：${s.compliance_rules || '（未设置）'}`,
      '',
      '输出要求：',
      '1. 第一行是标题（不带 # 号），2-5 行是正文。',
      '2. 正文必须贴合上述风格设定，不要写通用鸡汤。',
      '3. 涉及禁用词一律不用；内容要有信息增量，不空谈。',
    ].join('\n');
  }

  _masterUserPrompt(topic, contentType) {
    return [
      `请围绕下面这个选题，创作一篇${contentType}内容：`,
      `- 选题标题：${topic.topic_title || ''}`,
      `- 切入角度：${topic.topic_angle || ''}`,
      `- 目标人群：${topic.target_audience || ''}`,
      `- 人群痛点：${topic.audience_pain || ''}`,
      `- 内容价值：${topic.content_value || ''}`,
      topic.trend_ids?.length ? `- 关联热点：${topic.trend_ids.join('、')}` : '',
      '',
      '直接输出内容，不要输出任何解释。',
    ].join('\n');
  }

  _platformRules(platform) {
    const rules = {
      xhs: { cn: '小红书', maxTags: 5, note: '小红书正文要口语化、带 emoji、用「#」话题，标题 20 字内更有爆款率。' },
      douyin: { cn: '抖音', maxTags: 3, note: '抖音是短视频口播稿，短句、钩子开头、结尾引导关注。' },
      bilibili: { cn: 'B站', maxTags: 5, note: 'B站偏长文/视频简介，正式但可带梗，标题吸引点击。' },
      channels: { cn: '视频号', maxTags: 0, note: '视频号文案简短，微信生态，注意引导。' },
      'wechat-mp': { cn: '公众号', maxTags: 0, note: '公众号长文，标题 + 小标题结构，排版清晰。' },
      youtube: { cn: 'YouTube', maxTags: 5, note: 'YouTube 标题含关键词利于搜索，描述带时间戳/链接。' },
      x: { cn: 'X/Twitter', maxTags: 1, note: 'X 正文 280 字内，简洁有爆点，可带话题。' },
      instagram: { cn: 'Instagram', maxTags: 10, note: 'Instagram 正文带 emoji 和大量话题标签。' },
      threads: { cn: 'Threads', maxTags: 0, note: 'Threads 短文，口语化，像朋友圈。' },
      zsz: { cn: '知识站', maxTags: 3, note: '知识站偏专业长文，结构化，可信度高。' },
    };
    return rules[platform] || { cn: platform, maxTags: 3, note: '' };
  }

  _platformSystemPrompt(style, rules, master) {
    const s = style || {};
    return [
      '你负责把一篇母版内容改写成指定平台的版本。',
      `目标平台：${rules.cn}`,
      `平台特性：${rules.note}`,
      '保留母版核心信息与风格，但按平台习惯重组。',
      '输出格式：第一行平台标题（不带 #），第二行起正文。',
      s.tone ? `整体语气贴合账号设定：${s.tone}` : '',
    ].join('\n');
  }

  /** 从正文里提取 #话题 标签 */
  _extractTags(text, max = 5) {
    if (!text) return [];
    const tags = [...text.matchAll(/#([^\s#，。！？,\.!?]+)/g)].map((m) => m[1]);
    // 去重 + 去掉过长的
    const seen = new Set();
    const out = [];
    for (const t of tags) {
      if (t.length > 20 || seen.has(t)) continue;
      seen.add(t);
      out.push(t);
      if (out.length >= max) break;
    }
    return out;
  }
}

/** 便捷工厂 */
export function createContentService(opts) {
  return new ContentService(opts);
}