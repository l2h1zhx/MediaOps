/**
 * 标题角度库回归（2026-12-14）
 *
 * 盯两件事：
 *   ① 角度识别要准 —— 判错角度等于校验失效（比不校验更糟，会给出错误建议）
 *   ② 多样性校验要能抓到「三条同角度」—— 这是实测问题：
 *      同一选题出 3 个平台版本，模型常给 3 条几乎同角度的标题，等于同一个标题写三遍
 */
import { detectAngle, auditAngleDiversity, ANGLES, anglePromptList } from '../../services/content-service/title-angles.mjs';

let pass = 0, fail = 0;
const say = (ok, msg) => { if (ok) { pass++; console.log('  ok   ' + msg); } else { fail++; console.log('  FAIL ' + msg); } };

console.log('[A] 角度识别：每个角度至少一条正例');
{
  const cases = [
    ['curiosity', '原来这个入口一直有快捷键'],
    ['contrast', '看着最笨的方法，反而最先跑通'],
    ['deliverable', '5个提示词模板，直接复制就能用'],
    ['readervoice', '总有人问我：为什么你的图不出错字'],
    ['negspace', '这3件事我一件都没做'],
    ['identity', '一个人做号的，这套流程能省一半时间'],
    ['timeanchor', '这个功能昨天刚上线，很多人还没发现'],
    ['action', '我把整个流程压进了三个快捷键'],
  ];
  for (const [want, t] of cases) {
    const got = detectAngle(t);
    say(got === want, `${want}「${t.slice(0, 20)}」→ ${got}`);
  }
}

console.log('[B] 顺序优先级：具体角度先于泛角度');
{
  // 「我把流程压进快捷键」含「流程」，但主信号是第一人称动作，不该判成交付物
  say(detectAngle('我把整个流程压进了三个快捷键') === 'action', '第一人称动作优先于「流程」泛词');
  // 「一个人做号的…流程…」含身份 + 流程，应判身份
  say(detectAngle('一个人做号的这套流程能省一半时间') === 'identity', '身份优先于「流程」泛词');
  // 没有可拿走的东西，不该判交付物
  say(detectAngle('我的工作流程是这样的') !== 'deliverable', '只说「流程」不判交付物（无交付物）');
}

console.log('[C] 平铺直叙必须识别为 plain');
{
  say(detectAngle('AI能够建立数学理论吗') === 'plain', '纯疑问无角度 → plain');
  say(detectAngle('2026 全球主流 AI 大模型实测盘点') === 'plain', '纯陈述无角度 → plain');
  say(detectAngle('') === 'plain', '空字符串 → plain');
  say(detectAngle(null) === 'plain', 'null → plain');
}

console.log('[D] 多样性校验：同角度要告警');
{
  const same = auditAngleDiversity([
    '我把流程压进了快捷键',
    '我把工具删到只剩5个',
    '我跑了3个月工作流',
  ]);
  say(same.distinct === 1, `三条同角度 → distinct=1（实际 ${same.distinct}）`);
  say(!!same.warn, '三条同角度 → 有告警');
  say(/角度几乎相同/.test(same.warn || ''), '告警文案说明是角度问题');

  const multi = auditAngleDiversity([
    '5个模板直接复制',
    '原来一直有快捷键',
    '这3件事我都没做',
  ]);
  say(multi.distinct >= 3, `三条不同角度 → distinct=${multi.distinct} ≥3`);
  say(!multi.warn, '三条不同角度 → 无告警');
}

console.log('[E] 边界：单条/空批次不告警');
{
  const one = auditAngleDiversity(['只有一个标题']);
  say(!one.warn, '单条 → 不告警（无法比较）');
  const none = auditAngleDiversity([]);
  say(!none.warn && none.distinct === 0, '空批次 → 不告警');
  const withEmpty = auditAngleDiversity(['', null]);
  say(!withEmpty.warn, '空值过滤后不告警');
}

console.log('[F] 角度库结构完整');
{
  say(ANGLES.length >= 8, `角度至少 8 个（实际 ${ANGLES.length}）`);
  for (const a of ANGLES) {
    say(!!(a.id && a.name && a.hint && a.example && a.detect), `${a.id} 字段完整`);
    say(a.detect instanceof RegExp, `${a.id} detect 是正则`);
  }
  const prompt = anglePromptList(5);
  say(prompt.split('\n').length === 5, '提示词清单 5 行');
  say(/例：/.test(prompt), '提示词清单带例句');
}

console.log(`\n结论: ${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
