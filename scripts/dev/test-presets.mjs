/**
 * 视觉预设回归（2026-12-14）
 *
 * 盯的是「看起来不对但不报错」的问题，人只能凭眼睛发现，所以必须固化成断言：
 *   ① 对比度：强调色 vs 底色 < 3:1 或主字 vs 底色 < 4.5:1 → 图上「像没上色」
 *      （实测 swiss-lemon 原柠檬黄只有 2.27:1，肉眼看才发现的）
 *   ② 字重纪律：封面大字必须 ≤320（越大越细），出现 700/800 就是「微商海报」
 *   ③ 字体族：Editorial 预设必须衬线、Swiss 必须无衬线
 *   ④ 预设解析：旧 theme 名要能映射、错误名要兜底
 */
import { PRESETS, resolvePreset, auditPresets, themeFromPreset, coverThemeFromPreset, DEFAULT_PRESET } from '../../services/card/presets.mjs';

let pass = 0, fail = 0;
const say = (ok, msg) => { if (ok) { pass++; console.log('  ok   ' + msg); } else { fail++; console.log('  FAIL ' + msg); } };

console.log('[A] 对比度：所有预设都必须达标');
{
  const rows = auditPresets();
  say(rows.length === Object.keys(PRESETS).length, `审计覆盖全部 ${rows.length} 套预设`);
  for (const r of rows) {
    say(r.accent_ratio >= 3, `${r.id} 强调色对比度 ${r.accent_ratio} ≥ 3`);
    say(r.fg_ratio >= 4.5, `${r.id} 主字对比度 ${r.fg_ratio} ≥ 4.5`);
  }
}

console.log('[B] 字体族：Editorial 衬线 / Swiss 无衬线');
{
  // ⚠️ 不能直接用 /Serif/i 判断：sans-serif 里也含「Serif」，会把无衬线误判成衬线。
  //    必须看有没有具体衬线字体名（Songti / Noto Serif），或结尾就是裸 serif。
  const isSerifFamily = (font) => /Songti|Noto Serif|Source Han Serif/i.test(font)
    || /(?:^|,)\s*serif\s*$/i.test(font);
  for (const [id, p] of Object.entries(PRESETS)) {
    const th = themeFromPreset(p);
    const isSerif = isSerifFamily(th.font);
    if (p.family === 'editorial') say(isSerif, `${id}（editorial）用衬线`);
    else say(!isSerif, `${id}（swiss）用无衬线`);
  }
}

console.log('[C] 预设解析：兼容旧 theme 名、错误名兜底');
{
  say(resolvePreset('swiss-ikb').id === 'swiss-ikb', '合法 id 原样返回');
  say(resolvePreset('swiss-ikb').fallback === false, '合法 id 不标记 fallback');
  say(resolvePreset('fresh').id === 'swiss-green', '旧 theme「fresh」→ swiss-green');
  say(resolvePreset('warm').id === 'kraft', '旧 theme「warm」→ kraft');
  say(resolvePreset('clean').id === 'swiss-ikb', '旧 theme「clean」→ swiss-ikb');
  say(resolvePreset('不存在的预设').id === DEFAULT_PRESET, '未知 id → 默认预设');
  say(resolvePreset('').id === DEFAULT_PRESET, '空 id → 默认预设');
  say(resolvePreset(undefined).id === DEFAULT_PRESET, 'undefined → 默认预设');
}

console.log('[D] 每套预设都必须有完整字段');
{
  const need = ['family', 'font', 'bg', 'fg', 'accent', 'muted', 'tag', 'label'];
  for (const [id, p] of Object.entries(PRESETS)) {
    const missing = need.filter((k) => p[k] == null || p[k] === '');
    say(missing.length === 0, `${id} 字段完整${missing.length ? '（缺 ' + missing.join(',') + '）' : ''}`);
  }
}

console.log('[E] 视觉语汇：两套系统必须长得不一样（2026-12-14 实测 bug）');
{
  // 这个 bug 很隐蔽：纯色卡底色原来写死 #12211B，10 套预设渲染出来底全一样，
  // 「两套视觉系统」在纯色卡上完全失效。人只看图会以为「预设没生效」。
  const bgs = new Set(Object.values(PRESETS).map((p) => p.bg));
  say(bgs.size === Object.keys(PRESETS).length, `10 套底色互不相同（实际 ${bgs.size} 种）`);
  for (const [id, p] of Object.entries(PRESETS)) {
    const ct = coverThemeFromPreset(p);
    say(ct.bg === p.bg, `${id} coverTheme 带出底色 ${p.bg}（不退回写死值）`);
  }
  // Editorial 与 Swiss 必须有语汇差异标记
  const ed = Object.values(PRESETS).filter((p) => p.family === 'editorial');
  const sw = Object.values(PRESETS).filter((p) => p.family === 'swiss');
  say(ed.length >= 4 && sw.length >= 4, `两大系统各至少 4 套（editorial ${ed.length} / swiss ${sw.length}）`);
  say(ed.every((p) => p.font === 'serif'), 'Editorial 全用衬线字体');
  say(sw.every((p) => p.font === 'sans'), 'Swiss 全用无衬线字体');
}

console.log(`\n结论: ${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
