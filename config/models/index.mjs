/**
 * 模型 Provider 配置加载器
 *
 * 职责：扫描 config/models/*.provider.json，把「用户填的 KEY / 官方 / 中转站」多套配置，
 *       归并成一份运行时模型配置 { text, image, byTask }。
 *
 * 用户怎么用（保留接口，自己填 KEY 选官方或中转站）：
 *   1. 复制样例：  cp config/models/openai-official.provider.json config/models/my.provider.json
 *   2. 编辑 my.provider.json：把 base_url 改成官方或中转站的地址，api_key 填你的 KEY
 *      （或留空 api_key、改 api_key_env 指向已有环境变量）
 *   3. 系统默认启用「最后修改」的那个 provider；也可在 config.json 的 models.provider 指名
 *
 * 解析规则（一层层覆盖，后写的优先）：
 *   - 先读 config.json 里的 models 段（静态兜底，来自 config.example.json）
 *   - 再扫描 config/models/*.provider.json，每个 provider 展开成 text/image 两套
 *   - 若 config.json.models.provider 指明用某个 name，则只取那一个
 *   - 否则用 config/models 目录里 mtime 最新的 provider 文件作为当前生效 provider
 *
 * 密钥安全：api_key 优先取配置文件里填的值；若为空，则从 api_key_env 指定的环境变量读。
 *           环境变量为空时给「未配置」的明确报错，绝不用占位符硬编码。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..'
);

const MODELS_DIR = path.join(ROOT, 'config', 'models');
const CONFIG_JSON = path.join(ROOT, 'config', 'config.json');

/** 默认模型配置（与 config.example.json 保持一致，作为静态兜底） */
const DEFAULT_MODELS = {
  text: {
    provider: 'openai',
    base_url: 'https://api.openai.com/v1',
    model: 'gpt-4o',
    api_key_env: 'MEDIAOPS_TEXT_API_KEY',
    max_tokens: 4096,
    temperature: 0.7,
  },
  image: {
    provider: 'openai',
    base_url: 'https://api.openai.com/v1',
    model: 'gpt-image-1',
    api_key_env: 'MEDIAOPS_IMAGE_API_KEY',
    size: '1024x1024',
  },
};

const DEFAULT_TASK_MODELS = {
  trend_summary: 'text',
  topic_analysis: 'text',
  content_generate: 'text',
  platform_rewrite: 'text',
  review_analysis: 'text',
  // 画面描述推断：标题 → 「拍得到的东西」，是生图的输入（见 services/image-service/prompts.mjs）
  cover_scene: 'text',
  cover_image: 'image',
  inline_image: 'image',
};

/** 读取 config.json（不存在时返回 {}） */
function readConfigJson() {
  try {
    return JSON.parse(fs.readFileSync(CONFIG_JSON, 'utf8'));
  } catch {
    return {};
  }
}

/**
 * 扫描 config/models/*.provider.json，返回排序后的数组
 * @returns {Array<{name:string,label:string,base_url:string,api_key:string,api_key_env:string,text:object,image:object,file:string,mtime:number}>}
 */
export function listProviders() {
  if (!fs.existsSync(MODELS_DIR)) return [];
  const files = fs
    .readdirSync(MODELS_DIR)
    .filter((f) => f.endsWith('.provider.json'))
    .sort();

  const out = [];
  for (const f of files) {
    const p = path.join(MODELS_DIR, f);
    let cfg;
    try {
      cfg = JSON.parse(fs.readFileSync(p, 'utf8'));
    } catch (e) {
      throw new Error(`解析模型 Provider 配置失败（${f}）：${e.message}`);
    }
    // name 优先取文件名（去掉 .provider.json），保证复制样例后自动得到唯一名。
    // 文件里若显式写了 name 且与文件名不同，以文件名为准（避免重名混乱）。
    const nameFromFile = path.basename(f, '.provider.json');
    const st = fs.statSync(p);
    out.push({
      name: nameFromFile,
      label: cfg.label || cfg.name || nameFromFile,
      base_url: cfg.base_url || '',
      api_key: cfg.api_key || '',
      api_key_env: cfg.api_key_env || '',
      text: cfg.text || {},
      image: cfg.image || {},
      file: p,
      mtime: st.mtimeMs,
    });
  }
  return out;
}

/** 读取一个环境变量并打码（只回显前后 4 位） */
function maskKey(k) {
  if (!k) return '(未设置)';
  if (k.length <= 8) return '*'.repeat(k.length);
  return `${k.slice(0, 4)}...${k.slice(-4)}`;
}

/**
 * 把单个 provider 展开成 text/image 两套「最终模型配置」（已解析好 api_key）
 * 每套（text/image）可各自用 kind 级 api_key / api_key_env 覆盖 provider 级；
 * 不写则沿用 provider 级（同一 KEY 通常文本图片通用）。
 * @param {object} prov provider 原始配置
 */
function expandProvider(prov) {
  const out = {};
  for (const kind of ['text', 'image']) {
    const base = DEFAULT_MODELS[kind];
    const p = prov[kind] || {};
    // kind 级 api_key / api_key_env 优先，否则回退 provider 级
    const kindEnv = p.api_key_env || '';
    const provEnv = prov.api_key_env || '';
    const envName = kindEnv || provEnv;
    const key = p.api_key || prov.api_key || (envName && process.env[envName]) || '';
    const apiKeyEnv = envName;
    out[kind] = {
      provider: prov.name,
      label: prov.label || prov.name,
      base_url: p.base_url || prov.base_url || base.base_url,
      model: p.model || base.model,
      api_key: key,
      api_key_env: apiKeyEnv,
      configured: Boolean(key),
      // 保留各 kind 专属参数
      max_tokens: p.max_tokens ?? base.max_tokens,
      temperature: p.temperature ?? base.temperature,
      // 思考开关：不写 = 客户端默认关（见 adapters/llm/client.mjs）。
      // 想给某个 provider 全局开回思考，在它的 text 段写 "thinking": true 即可。
      thinking: p.thinking,
      size: p.size ?? base.size,
      // 多平台尺寸表（如 xhs=3:4 / douyin=9:16），供生图 CLI 按平台选用
      sizes: p.sizes || {},
      // 水印裁切配置（生成大一圈再裁掉底部角标）
      watermark: p.watermark || {},
    };
  }
  return out;
}

/**
 * 计算当前生效的模型配置。
 * 优先级：config.json.models.provider 指名 > config/models 里最新修改的 provider。
 *
 * @returns {{ text:object, image:object, byTask:object, task_models:object, providers:Array, active:string }}
 */
export function loadModels() {
  const cfg = readConfigJson();
  const providers = listProviders();

  // 归并成「按 name」的地图，方便指名查找
  const byName = {};
  for (const p of providers) {
    byName[p.name] = expandProvider(p);
  }

  let active = null;
  const named = cfg?.models?.provider;
  if (named) {
    if (!byName[named]) {
      throw new Error(
        `config.json 里 models.provider 指名「${named}」，但 config/models/ 下没有该 provider 文件`
      );
    }
    active = named;
  } else if (providers.length) {
    // 取 mtime 最新的那个作为当前生效
    active = providers.reduce((a, b) => (a.mtime >= b.mtime ? a : b)).name;
  }

  const text = active ? byName[active].text : { ...DEFAULT_MODELS.text };
  // 图片可独立指名 provider（文本模型如 NIM 没有 /images/generations 接口时必填）
  const imageNamed = cfg?.models?.image_provider;
  let image;
  if (imageNamed) {
    if (!byName[imageNamed]) {
      throw new Error(`config.json 里 models.image_provider 指名「${imageNamed}」但找不到对应 provider 文件`);
    }
    image = byName[imageNamed].image;
  } else {
    image = active ? byName[active].image : { ...DEFAULT_MODELS.image };
  }
  const task_models = { ...DEFAULT_TASK_MODELS, ...(cfg?.task_models || {}) };

  // 校验：文本/图片必须已配置 KEY，否则给明确指引（mock 模式跳过，用于不花钱跑通全链路）
  const MOCK = process.env.MEDIAOPS_AI_MOCK === '1';
  if (!MOCK && !text.configured) {
    throw new Error(
      `文本模型未配置 API KEY。请编辑 ${active || 'config/models'} 下生效 provider 填 api_key，` +
        `或设置环境变量 ${text.api_key_env || 'MEDIAOPS_TEXT_API_KEY'}。当前 ${text.api_key_env} = ${maskKey(process.env[text.api_key_env])}`
    );
  }
  // 图片未配置不抛错中断（文本仍可用），只标记不可用——调用图片时会给明确错误
  const imageReady = Boolean(image.configured);
  if (!MOCK && !imageReady) {
    if (process.env.MEDIAOPS_VERBOSE === '1') {
      console.warn('[models] 图片模型未配置（设 models.image_provider 指向带 KEY 的图像 provider）');
    }
  }
  image.available = imageReady;
  image.provider = imageNamed || active || image.provider;

  return {
    text,
    image,
    task_models,
    providers: providers.map((p) => ({ name: p.name, label: p.label })),
    active,
    image_active: imageNamed || active,
  };
}

/**
 * 只读版本：校验通过与否，但即使 KEY 没配也不抛（给 setup/verify 用）
 */
export function inspectModels() {
  try {
    const m = loadModels();
    return { ok: true, ...m };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}