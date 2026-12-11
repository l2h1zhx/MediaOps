#!/usr/bin/env python3
"""分析底图的「安静区」——自动找出适合压文字的水平带。

为什么需要（2026-12-09，借鉴 guizang-social-card-skill 的 references/image-overlay.md）：
  那份文档的核心规则是「满铺图先做 quiet-zone 与主体映射，文字避开人脸、产品和关键动作；
  需要时只加局部 tint，不默认全图遮罩」。

  我们的实现之前是**写死文字位置**（zoneTop 0.19 / zoneBot 0.84 居中），
  结果白字正好压在笔记本中灰机身上 —— 整图遮罩加到能读清字，图就发灰；
  减到不发灰，字又读不清。两条路都错，因为位置本来就不该写死。

  这里做的事：把图按行切成横带，逐带算两个指标
    ① 平均亮度（越亮的地方越需要压暗，但也要看方差）
    ② 亮度方差（方差大 = 有主体/细节；方差小 = 干净的墙或桌面）
  综合给出「每行的可用度」：方差小且亮度均匀 → 适合压字。

  不追求完美视觉理解，只解决两个具体问题：
    ① 文字块该放在哪一段高度（best.top / best.bottom）
    ② 文字该用什么颜色（theme: dark=白字 / light=深字）

  关于 ②（2026-12-09 补）：原先只输出「位置」，配色仍一律白字 + 全图压暗。
  实测小红书底图整张都是柔光浅色桌面（mean 178~198），白字压在哪里都糊，
  把遮罩加重到能读清时整张图就发灰了 —— 这不是位置问题，是**配色选错**。
  guizang 的 image-overlay.md 与 baoyu-skills 的封面系统都是「亮底深字 /
  暗底亮字」明确二选一，从不靠压暗全图来救白字。所以这里把亮度也算进去，
  直接给出该用哪一套配色，调用方不必再猜。

用法：python3 quiet_zone.py <图片> [--band 0.25]
输出 JSON：{"ok":true,"w":,"h":,"mean":,"theme":"light|dark","fg":"#...","scrim":真/假,"best":{...}}
"""
import json
import os
import struct
import subprocess
import sys
import tempfile


def to_bmp(src):
    """转成 24 位未压缩 BMP（标准库直接可读，避免解 PNG 滤波）。"""
    fd, tmp = tempfile.mkstemp(suffix='.bmp')
    os.close(fd)
    r = subprocess.run(['sips', '-s', 'format', 'bmp', src, '--out', tmp],
                       capture_output=True, text=True)
    if r.returncode != 0:
        raise ValueError(f'转 BMP 失败：{(r.stderr or "").strip()[:120]}')
    return tmp


def read_bmp24(path):
    """读 24 位 BMP，返回 (w, h, rows)，rows[0] 是图像**顶部**那一行，每行是 bytes(RGB...)。"""
    d = open(path, 'rb').read()
    if d[:2] != b'BM':
        raise ValueError('不是 BMP')
    offset = struct.unpack('<I', d[10:14])[0]
    # ⚠️ BITMAPINFOHEADER 偏移：14 是头大小（4字节），**宽从 18 开始**（有符号 4 字节），
    #    高从 22 开始（有符号；负数表示自上而下存储）。早先整体错读了 14 起，
    #    把「头大小 40」当成宽度，得出 40×1056 这种荒谬尺寸。
    w, h = struct.unpack('<ii', d[18:26])
    bpp = struct.unpack('<H', d[28:30])[0]
    if bpp != 24:
        raise ValueError(f'只支持 24 位 BMP，当前 {bpp}')
    bottom_up = h > 0
    h = abs(h)
    stride = ((w * 3 + 3) // 4) * 4
    rows = []
    for i in range(h):
        start = offset + i * stride
        rows.append(d[start:start + w * 3])
    if bottom_up:
        rows.reverse()
    return w, h, rows


def band_stats(rows, w, top, bottom):
    """算一条横带的平均亮度与亮度方差（抽样，每 8 像素取 1，够用且快）。"""
    tot = 0
    tot2 = 0
    n = 0
    for y in range(top, bottom, 2):
        row = rows[y]
        for x in range(0, w, 8):
            b = row[x * 3]
            g = row[x * 3 + 1]
            r = row[x * 3 + 2]
            lum = 0.299 * r + 0.587 * g + 0.114 * b
            tot += lum
            tot2 += lum * lum
            n += 1
    if not n:
        return 0.0, 0.0
    mean = tot / n
    var = max(0.0, tot2 / n - mean * mean)
    return mean, var ** 0.5


def main():
    if len(sys.argv) < 2:
        print(json.dumps({'ok': False, 'error': '用法: quiet_zone.py <图片> [--band 0.25]'}))
        return
    src = sys.argv[1]
    band_ratio = 0.25
    if '--band' in sys.argv:
        band_ratio = float(sys.argv[sys.argv.index('--band') + 1])

    tmp = to_bmp(src)
    try:
        w, h, rows = read_bmp24(tmp)
        bh = max(1, int(h * band_ratio))
        bands = []
        # 顶部与底部各留 8% 不作为候选（平台角标区 / 标题条）
        lo = int(h * 0.08)
        hi = int(h * (1 - 0.08))
        step = max(1, bh // 4)
        for top in range(lo, hi - bh + 1, step):
            mean, sd = band_stats(rows, w, top, top + bh)

            # 两套评分，对应两套配色方案 —— 关键是**两种都算**，再挑更优的那个，
            # 而不是先假定白字、然后把亮区判为不可用。后者等于把「亮底深字」
            # 这条正路直接掐死，只能靠加重遮罩硬救白字，图就发灰了。
            #
            # 暗底白字：要够暗（白字才有对比），越亮越不适合
            pen_dark = 0.0 if mean <= 150 else (mean - 150) / 85.0
            s_dark = 1.0 - (sd / 80.0) - pen_dark * 0.9

            # 亮底深字：要够亮（深字才有对比），越暗越不适合
            pen_light = 0.0 if mean >= 165 else (165 - mean) / 100.0
            s_light = 1.0 - (sd / 80.0) - pen_light * 0.9

            theme = 'light' if s_light >= s_dark else 'dark'
            score = max(0.0, min(1.0, max(s_dark, s_light)))
            bands.append({
                'top': top, 'bottom': top + bh,
                'mean': round(mean, 1), 'sd': round(sd, 1),
                'score': round(score, 3), 'theme': theme,
            })
        best = max(bands, key=lambda b: b['score']) if bands else None

        # 扩展成「真实连续留白区」——这一步不能省。
        #
        # band_ratio=0.25 意味着上面每条只是画高 1/4 的**窗口**，它回答的是
        # 「这一带够不够干净」，不是「干净区从哪到哪」。
        # 直接把 best.top/best.bottom 当留白区用，实测会得出 904~1256（352px），
        # 而文字块要 480px —— 明明干净桌面从笔记本下沿 760px 一直延伸到安全线，
        # 却被那个窗口宽度限制住，字只能硬挤出去压到主体上。
        #
        # 所以：从最优窗口向上、向下逐格扩展，只要相邻窗口评分不明显变差就并进来。
        # 阈值 0.75×best 是试出来的 —— 太严（0.9）扩不动，太松（0.5）会把
        # 笔记本的边缘也吞进来。
        if best and best['score'] > 0:
            thr = best['score'] * 0.75
            i = bands.index(best)
            lo_i, hi_i = i, i
            while lo_i - 1 >= 0 and bands[lo_i - 1]['score'] >= thr \
                    and bands[lo_i - 1]['theme'] == best['theme']:
                lo_i -= 1
            while hi_i + 1 < len(bands) and bands[hi_i + 1]['score'] >= thr \
                    and bands[hi_i + 1]['theme'] == best['theme']:
                hi_i += 1
            # 相邻窗口之间有 step 的重叠，扩展后用首尾窗口的真实边界
            ext_top = bands[lo_i]['top']
            ext_bottom = bands[hi_i]['bottom']
            # 但不能越过上下 8% 的保护边（平台角标 / 标题条）
            ext_top = max(ext_top, lo)
            ext_bottom = min(ext_bottom, hi)
            best = dict(best)
            best['zoneTop'] = int(ext_top)
            best['zoneBottom'] = int(ext_bottom)
            best['zoneHeight'] = int(ext_bottom - ext_top)

        # 谐调性下限：如最好的一条带子也压不住字，说明这张图**不适合叠字**，
        # 应换底图或走纯色大字卡，而不是继续调排版（位置/字号再怎么调都救不回来）。
        out = {
            'ok': True, 'w': w, 'h': h,
            'best': best,
            'theme': best['theme'] if best else 'dark',
            'fg': '#FFFFFF' if (best and best['theme'] == 'dark') else '#14181A',
            # scrim: 只有暗底白字才需要文字专属暗底带；亮底深字再压暗反而糊
            'needScrim': bool(best and best['theme'] == 'dark'),
            'usable': bool(best and best['score'] >= 0.30),
            'topHalf': max([b for b in bands if b['bottom'] <= h * 0.55],
                           key=lambda b: b['score'], default=None),
            'bottomHalf': max([b for b in bands if b['top'] >= h * 0.45],
                              key=lambda b: b['score'], default=None),
        }
        print(json.dumps(out))
    finally:
        if os.path.exists(tmp):
            os.unlink(tmp)


if __name__ == '__main__':
    main()
