/**
 * 视觉预设库（2026-12-14）
 *
 * 为什么要有这个文件：
 *   账号矩阵要跨领域，不能一套版式锁死全站；但完全自由（随手写 hex）正是
 *   「AI 做图丑」的病因 —— 每个颜色单看都对，凑一块就 low。
 *   参考 guizang-social-card-skill（8.5k star）的核心判断：
 *     「不允许随手写 hex，只允许从预设里挑」——保护风格一致比给自由更重要。
 *
 * 三层选择模型：
 *   ① 预设库（本文件，10 套，按领域调性分组）
 *   ② 账号绑定默认（飞书 account_styles.visual_preset，每号一套）
 *   ③ 单次覆盖（card-set --preset xxx）
 *
 * 每个预设**锁死三件事**：
 *   - 配色（bg/fg/accent/muted/tag）
 *   - 字体族（衬线 or 无衬线）
 *   - 字重纪律（越大越细：大字细、小字粗）
 * 这样账号之间能区分，但同一套图里不会混搭变形。
 *
 * 配色来源全部有设计史出处（不是从 Material 默认值里随手选的）：
 *   IKB 是 Yves Klein 国际克莱因蓝；
 *   Lemon/Safety Orange 是瑞士国际主义平面设计的锚点色；
 *   kraft/dune/ink 取自 Monocle/Kinfolk 一类纸媒的纸墨关系。
 */

/**
 * 字体族。
 * ⚠️ 只用系统自带字体，不下载 webfont —— 渲染走 SVG→PNG，缺字体会静默回退成
 *    宋体/黑体默认值，中文可能变成「方框」。macOS 上 PingFang / Songti 一定在。
 */
export var FONTS = {
  sans: 'PingFang SC, Hiragino Sans GB, Microsoft YaHei, Helvetica Neue, sans-serif',
  serif: 'Songti SC, Noto Serif SC, Source Han Serif SC, serif',
};

/**
 * 字重纪律（对应 guizang 的「越大越细，小字越粗」硬规则）。
 *
 * 为什么必须这样：
 *   实测所有 AI 生成的封面丑在同一个地方 —— 大字又粗又黑。
 *   90px 的标题用 700，瞬间从「瑞士国际主义」掉到「微商海报」。
 *   正确关系是反直觉的：字号越大，字重越细；小标签反而要加粗。
 */
export var WEIGHTS = {
  display: 300,   // 主封面大字：细，撑住空间感
  hero: 320,      // 页标题
  sub: 500,       // 副标题 / 信息补全行
  body: 400,      // 正文
  label: 600,     // 小标签 / 角标 / 元信息：粗，保证小字可读
};

/**
 * 字号阶梯（按 1080×1440 画布的像素值，其它尺寸按比例缩放）。
 * 4 档，对应 guizang 的 typography guidance 表。
 */
export var SCALE = {
  displayMax: 128, displayMin: 84,   // 主封面标题
  heroMax: 82, heroMin: 52,          // 页标题
  bodyMax: 42, bodyMin: 28,          // 正文
  metaMax: 28, metaMin: 20,          // 说明 / 元信息
  ratioBase: 1440,                   // 上面数值对应的画布高度
};

/**
 * 预设定义。
 *
 * 字段说明：
 *   family   'swiss' | 'editorial' —— 视觉系统（决定字体与结构语汇）
 *   bg/fg   底色 / 主字色
 *   accent  唯一强调色（swiss 严守「一套只用一个」）
 *   muted   次级文字
 *   tag     标签底色
 *   font    标题字体族 key（FONTS.sans / FONTS.serif）
 *   label   场景说明，给人和 AI 选预设时看
 */
export var PRESETS = {
  // ============ Swiss：工具 / 测评 / 方法论 ============
  'swiss-ikb': {
    family: 'swiss', font: 'sans',
    bg: '#F7F7F5', fg: '#0A0A0B', accent: '#002FA7', muted: '#6B6B70', tag: '#E8EAF2',
    label: '瑞士风 · 克莱因蓝：AI 工具、技术、方法论。最百搭的工具类预设',
  },
  'swiss-lemon': {
    family: 'swiss', font: 'sans',
    // ⚠️ 2026-12-14 实测：原 #C9A800 在 #FFFDF2 浅底上对比度只有 2.27:1，
    //    低于 3:1 可读线，线条/小字几乎看不见（拼图里那套像没上色）。
    //    压深成芥末黄 #8A6A00，对比度 5.0:1，既有柠檬黄的辨识度又能读清。
    bg: '#FFFDF2', fg: '#12120E', accent: '#8A6A00', muted: '#6E6A55', tag: '#FBF2C4',
    label: '瑞士风 · 柠檬黄：年轻、消费、运动、潮流话题',
  },
  'swiss-orange': {
    family: 'swiss', font: 'sans',
    bg: '#FFF8F4', fg: '#141110', accent: '#D94F1E', muted: '#7A6459', tag: '#FBE3D8',
    label: '瑞士风 · 安全橙：警示、避坑、强对比、干货清单',
  },
  'swiss-green': {
    family: 'swiss', font: 'sans',
    bg: '#F6FBF3', fg: '#0E1A10', accent: '#3F7A1E', muted: '#5C6E58', tag: '#E4F1DA',
    label: '瑞士风 · 柠檬绿：健康、生态、可持续、生活方式改进',
  },

  // ============ Editorial：叙事 / 生活 / 观察 ============
  ink: {
    family: 'editorial', font: 'serif',
    bg: '#F1EFEA', fg: '#0A0A0B', accent: '#8A6A3B', muted: '#6A6459', tag: '#E2DDD1',
    label: '墨水经典 · 米白纸墨：通用默认，不知道选啥时最稳',
  },
  indigo: {
    family: 'editorial', font: 'serif',
    bg: '#F1F3F5', fg: '#0A1F3D', accent: '#1F4E8C', muted: '#5A6B7D', tag: '#DDE5EF',
    label: '靛蓝瓷：科技观察、研究、行业深度、AI 思考',
  },
  kraft: {
    family: 'editorial', font: 'serif',
    bg: '#EEDFC7', fg: '#2A1E13', accent: '#8B5E34', muted: '#6E5B47', tag: '#DFCBAD',
    label: '牛皮纸：人文、阅读、书评、成长记录',
  },
  dune: {
    family: 'editorial', font: 'serif',
    bg: '#F0E6D2', fg: '#1F1A14', accent: '#9C6B3F', muted: '#6F6252', tag: '#E2D3BA',
    label: '沙丘：艺术、设计、创意、审美类话题',
  },
  forest: {
    family: 'editorial', font: 'serif',
    bg: '#F5F1E8', fg: '#1A2E1F', accent: '#3D5C43', muted: '#5D6B5E', tag: '#E2E8DD',
    label: '森林墨：自然、户外、可持续、非虚构',
  },
  midnight: {
    family: 'editorial', font: 'serif',
    bg: '#0E0D0C', fg: '#ECE2CF', accent: '#D4A04A', muted: '#9A9385', tag: '#241F1A',
    label: '午夜墨（暗色）：游戏、夜间、影调、深色题材',
  },
};

export var DEFAULT_PRESET = 'ink';

/**
 * 取预设。名字不存在就用默认，并返回是否命中（调用方可以据此 warn）。
 * @param {string} name
 * @returns {{id:string,name:string,preset:object,fallback:boolean}}
 */
export function resolvePreset(name) {
  var id = String(name || '').trim();
  if (id && PRESETS[id]) return { id: id, preset: PRESETS[id], fallback: false };
  // 兼容旧的 theme 名（fresh/warm/clean → 映射到最接近的预设），避免旧调用全断
  var legacy = { fresh: 'swiss-green', warm: 'kraft', clean: 'swiss-ikb' };
  if (id && legacy[id]) return { id: legacy[id], preset: PRESETS[legacy[id]], fallback: true };
  return { id: DEFAULT_PRESET, preset: PRESETS[DEFAULT_PRESET], fallback: true };
}

/**
 * 把预设转成正文卡渲染用的 THEMES 形状。
 * 旧 THEMES 的字段是 bg/accent/title/body/tag/muted，这里做一次映射，
 * 让现有的 _page.mjs / _body.mjs 不用改就能吃预设。
 */
export function themeFromPreset(p) {
  return {
    bg: p.bg,
    accent: p.accent,
    title: p.fg,
    body: p.fg,
    tag: p.tag,
    muted: p.muted,
    font: FONTS[p.font] || FONTS.sans,
    weights: WEIGHTS,
    family: p.family,
  };
}

/**
 * 把预设转成封面叠字用的 theme 形状（cover-spec 的 THEME.dark/light）。
 *
 * 封面叠字是「压在 AI 底图上」的，需要额外的遮罩强度与文字色。
 * 暗底预设（midnight / indigo 这类深字）用亮字 + 黑遮罩；浅底用深字 + 白遮罩。
 */
export function coverThemeFromPreset(p) {
  var lightBg = isLight(p.bg);
  return {
    fg: lightBg ? p.fg : '#FFFFFF',
    subFg: lightBg ? p.fg : '#FFFFFF',
    subOpacity: 0.92,
    accent: p.accent,
    pillFg: lightBg ? '#FFFFFF' : '#0B0F0D',
    mask: lightBg ? null : undefined,   // 由调用方按原逻辑选 MASK / MASK_LIGHT
    light: lightBg,
    // 纯色卡底色：必须带出去，否则纯色卡会退回写死的深绿，10 套预设长得一样
    bg: p.bg,
    font: FONTS[p.font] || FONTS.sans,
    weights: WEIGHTS,
    family: p.family,
    tag: p.tag,
  };
}

/** 判断颜色是否偏亮（用于决定文字色/遮罩方向） */
export function isLight(hex) {
  var m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
  if (!m) return true;
  var n = parseInt(m[1], 16);
  var r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  // 感知亮度（ITU-R BT.601）
  return (0.299 * r + 0.587 * g + 0.114 * b) > 140;
}

/** 列出所有预设（给 CLI --list-presets 和文档用） */
export function listPresets() {
  return Object.entries(PRESETS).map(function (e) {
    return { id: e[0], family: e[1].family, accent: e[1].accent, label: e[1].label };
  });
}

/**
 * 对比度自检：强调色 vs 底色 WCAG 对比度不得低于 3:1。
 *
 * 为什么必须有这层（2026-12-14 实测教训）：
 *   swiss-lemon 原始的柠檬黄 #C9A800 在 #FFFDF2 浅底上只有 2.27:1，
 *   渲染出来的封面「像没上色」——强调线几乎看不见。肉眼看图才发现，
 *   纯靠肉眼过 10 套预设一定会漏。
 *   加预设后跑 `node -e "import('./services/card/presets.mjs').then(p=>console.log(p.auditPresets()))"`
 *   就能一次查出哪套不合格。
 */
export function auditPresets() {
  function lum(hex) {
    var m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''));
    if (!m) return 0;
    var n = parseInt(m[1], 16);
    var c = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map(function (v) {
      v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  }
  function ratio(a, b) {
    var l1 = lum(a), l2 = lum(b), hi = Math.max(l1, l2), lo = Math.min(l1, l2);
    return (hi + 0.05) / (lo + 0.05);
  }
  var out = [];
  for (var id in PRESETS) {
    var p = PRESETS[id];
    var accentRatio = ratio(p.accent, p.bg);
    var fgRatio = ratio(p.fg, p.bg);
    out.push({
      id: id,
      accent_ratio: Math.round(accentRatio * 100) / 100,
      fg_ratio: Math.round(fgRatio * 100) / 100,
      ok: accentRatio >= 3 && fgRatio >= 4.5,
    });
  }
  return out;
}
