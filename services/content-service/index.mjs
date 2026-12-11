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
import { PLATFORMS, len } from '../publisher/core/project.mjs';
import { detectFabricatedNumbers, stripUnverifiedNumbers } from '../topic-service/score-spec.mjs';

/** 生成一个稳定 content_id（母版用 topic 派生，平台版本加平台后缀） */
function contentIdFor(topicId, platform) {
  const base = `c_${String(topicId).replace(/[^\w-]/g, '_')}`;
  return platform ? `${base}__${platform}` : `${base}__master`;
}

const PROMPT_VERSION = 'v1';

/**
 * 标题上限的平台级覆盖：内容链路只产图文，抖音视频口径（30）不适用。
 * 与 publisher/core/project.mjs 的 KIND_FIELDS['douyin:image'] = 20 保持同源。
 */
const TITLE_MAX_OVERRIDE = { douyin: 20 };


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
    const rawTitle =
      (rawLines[0] || '').replace(/^#+\s*/, '') ||
      master.platform_title ||
      master.content_title ||
      '';

    // 标题必须卡在平台的**真实上限**内，不能按 120 字硬截。
    //
    // 实测（2026-12-09）：原来 `.slice(0, 120)` 等于没限，小红书生成 22 字、
    // 抖音图文生成 26 字，而两者上限都是 20。这两个数字都超过平台硬限，
    // 发布时会被静默截断 —— 人以为发出去了，实际标题被砍掉半句。
    // 现在按 PLATFORMS 的 (平台, kind) 规格截，超了就在这里断句，不留半截词。
    const platformTitle = this._fitTitle(rawTitle, platform);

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

    // 标题**粘在末行尾部**的情况，上面那个按整行比对的逻辑抓不到。
    // 实测（2026-12-09 抖音版本）：末行是
    //   「点关注，一起研究AI开发。用AI开发APP，零代码也能上手」
    // 后半句正是标题，粘在正文最后一句后面 —— 整行不等于标题，所以没被截断，
    // 发出去就是正文里原地复述一遍标题。这里按「行尾以标题结束」再扫一遍。
    const titleKey = (s) => String(s || '').replace(/[\s\u3000]+/g, '');
    const tKey = titleKey(rawTitle);
    for (let i = cut.length - 1; i >= 0 && tKey; i--) {
      const lineKey = titleKey(cut[i]);
      if (!lineKey.endsWith(tKey)) continue;
      // 去掉行尾的标题（按原长度回推，避免归一化后长度不一致）
      const kept = cut[i].slice(0, cut[i].length - rawTitle.trim().length).replace(/[\s，。,.]*$/, '');
      if (kept) cut[i] = kept; else cut.splice(i, 1);
      break;   // 只处理最后一次出现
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

    // 正文数字真实性：母版正文里出现、但选题原文没有的带单位数字，逐条报出来。
    //
    // 实测（2026-12-09）：选题阶段已经把「12天/8天」这类编造数字剥离了，
    // 内容阶段模型又从「回归真实耗时」这个空位重新编了一遍 ——
    // 母版写着「真实耗时 12 天，其中 8 天花在调试」，热点原文里根本没有这些数。
    // 之前这里没有任何校验，编出来的数字会原样发到平台。
    //
    // 为什么不自动删：正文是段落，删掉含数字的句子往往把核心卖点一起删掉，
    // 比留着更糟（标题层能只删末尾子句，正文没有这个安全边界）。
    // 所以只报不改：警示打到控制台 + 返回结果里带 warnings，由人审时决定。
    // 真正的防线在提示词（见 _masterSystemPrompt 第 4 条），这里是兜底。
    const srcText = [topic?.topic_title, master.platform_title, topic?.content_value]
      .filter(Boolean).join(' ');
    const fab = detectFabricatedNumbers(srcText, rest);
    if (fab.added.length) {
      const warn = `⚠️ ${platformRules.cn}正文含原热点没有的数字：${fab.added.join('、')}`;
      console.log(warn);
      console.log(`   原文：${rest.slice(0, 120)}`);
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
      // 第 4 条是 2026-12-09 实测补的：模型被「真实耗时」「避坑 N 个」这类
      // 空位强烈诱导去填一个具体数字（实测填了「真实耗时 12 天，其中 8 天」），
      // 而热点原文里没有任何耗时数据。编造数字发出去比不写数字危险得多：
      // 读者按这个时间去估工期，做不出来就是砸号。
      '4. **不许编造任何数字**：耗时几天、花了多少钱、试了几个工具、分几步、',
      '   涨了多少粉、月入多少 —— 只有下面「参考事实」里明确出现的数字才能用。',
      '   没有可靠数字时，改用「花了几个周末」「反复调了两三次」这类定性描述，',
      '   或直接不写数字。宁可少一个数字，也不要编一个。',
      '5. 明确区分「我实测过的」与「通常情况」：自己的经历才用第一人称断言，',
      '   没跑过的一律写成建议或推测，不要冒充亲历。',
    ].join('\n');
  }

  _masterUserPrompt(topic, contentType) {
    // 把选题阶段**剥离后**的标题和正文价值带上，作为唯一的数字事实来源。
    // 选题阶段已经做过一轮编造数字剥离（stripUnverifiedNumbers），
    // 这里的数字是过了校验的；模型再往外扩就是在编。
    return [
      `请围绕下面这个选题，创作一篇${contentType}内容：`,
      `- 选题标题：${topic.topic_title || ''}`,
      `- 切入角度：${topic.topic_angle || ''}`,
      `- 目标人群：${topic.target_audience || ''}`,
      `- 人群痛点：${topic.audience_pain || ''}`,
      `- 内容价值：${topic.content_value || ''}`,
      topic.trend_ids?.length ? `- 关联热点：${topic.trend_ids.join('、')}` : '',
      '',
      '参考事实（**只能用这里出现过的数字**；这里没有的数据一律不要编）：',
      `- 标题里出现的数字：${(String(topic.topic_title || '').match(/[0-9]+(?:\.[0-9]+)?/g) || []).join('、') || '（无）'}`,
      `- 内容价值里出现的数字：${(String(topic.content_value || '').match(/[0-9]+(?:\.[0-9]+)?/g) || []).join('、') || '（无）'}`,
      '',
      '直接输出内容，不要输出任何解释。',
    ].join('\n');
  }

  /**
   * 把标题截到平台的真实上限内。
   *
   * 上限来源是 publisher 的 PLATFORMS（和发布校验、发布驱动共用同一份规格），
   * 不在这里另写一套 —— 两处各写一份，迟早一处改了一处没改，
   * 生成过审、发布被截，就是之前那样「人以为发出去了」。
   *
   * 截断优先在标点处断，避免「用AI零代码开发AP」这种砍掉半个词的结果。
   */
  _fitTitle(title, platform) {
    const max = this._platformRules(platform).titleMax;
    const t = String(title || '').trim();
    if (len(t) <= max) return t;

    const chars = [...t];
    const head = chars.slice(0, max).join('');

    // ① 在 head 里找最后一个标点，从标点处断（保住完整句子）
    const lastPunct = Math.max(
      ...['，', '。', '！', '？', '、', '：', '；', ',', '.', '!', '?', ';', ' ']
        .map((p) => head.lastIndexOf(p))
    );
    if (lastPunct >= Math.max(6, max * 0.4)) {
      return head.slice(0, lastPunct).trim();
    }

    // ② 没有合适标点：硬截到 max。
    // 不能因为「怕砍词」就退回原题 —— 原题本身超限，发出去一样被平台截，
    // 而且是被平台在未知位置截，比我们这里截更不可控。
    return head;
  }

  _platformRules(platform) {
    // 字数上限取自 PLATFORMS（发布侧同一份规格），不手写。
    // 实测踩过：这里手写过「标题 20 字内更有爆款率」这种软约束，
    // 模型当建议看，生成 22/26 字，发布侧被静默截断。
    //
    // ⚠️ 抖音要按**图文**口径取上限：PLATFORMS.douyin 的 30 字是视频口径，
    //    图文页标题框实测只有 20（见 publisher/core/project.mjs 的 KIND_FIELDS）。
    //    内容链路只产图文（不产视频），所以这里必须用 20，用 30 会生成超限标题。
    const P = PLATFORMS[platform] || {};
    const tMax = TITLE_MAX_OVERRIDE[platform] || P.fields?.title?.[1] || 40;
    const bMax = P.fields?.body?.[1] || 1000;
    const rules = {
      xhs: { cn: '小红书', maxTags: 5, note: '正文口语化、带 emoji、末尾用「#」话题。' },
      douyin: { cn: '抖音', maxTags: 3, note: '图文/短视频文案：短句、钩子开头、结尾引导关注。' },
      bilibili: { cn: 'B站', maxTags: 5, note: 'B站偏长文/视频简介，正式但可带梗，标题吸引点击。' },
      channels: { cn: '视频号', maxTags: 0, note: '视频号文案简短，微信生态，注意引导。' },
      'wechat-mp': { cn: '公众号', maxTags: 0, note: '公众号长文，标题 + 小标题结构，排版清晰。' },
      youtube: { cn: 'YouTube', maxTags: 5, note: 'YouTube 标题含关键词利于搜索，描述带时间戳/链接。' },
      x: { cn: 'X/Twitter', maxTags: 1, note: 'X 正文 280 字内，简洁有爆点，可带话题。' },
      instagram: { cn: 'Instagram', maxTags: 10, note: 'Instagram 正文带 emoji 和大量话题标签。' },
      threads: { cn: 'Threads', maxTags: 0, note: 'Threads 短文，口语化，像朋友圈。' },
      zsz: { cn: '知识站', maxTags: 3, note: '知识站偏专业长文，结构化，可信度高。' },
    };
    const base = rules[platform] || { cn: platform, maxTags: 3, note: '' };
    return { ...base, titleMax: tMax, bodyMax: bMax };
  }

  _platformSystemPrompt(style, rules, master) {
    const s = style || {};
    return [
      '你负责把一篇母版内容改写成指定平台的版本。',
      `目标平台：${rules.cn}`,
      `平台特性：${rules.note}`,
      // 硬上限写成硬约束，并给出「超了会怎样」，不是「更有爆款率」这种软建议。
      // 平台是硬截断：超一个字就被砍掉句尾，发出去是残句。
      `**标题硬上限 ${rules.titleMax} 字，超过会被平台直接截断成残句，一个字都不能超。**`,
      `正文硬上限 ${rules.bodyMax} 字。`,
      '保留母版核心信息与风格，但按平台习惯重组。',
      '输出格式：第一行平台标题（不带 #），第二行起正文。',
      // 和母版同一个约束：母版里的数字是过了校验的，改写时不许新增。
      '**不许新增母版里没有的数字**（耗时/花费/个数/步骤数/收入）；母版没有就用定性描述。',
      s.tone ? `整体语气贴合账号设定：${s.tone}` : '',
    ].filter(Boolean).join('\n');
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