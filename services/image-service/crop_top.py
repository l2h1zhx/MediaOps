#!/usr/bin/env python3
"""从顶部裁掉底部 N 像素（保持宽度不变），纯标准库，不依赖 PIL。

为什么不用 sips：
  实测（2026-12-08，sips-316）`--cropOffset` 完全不生效 ——
  传 0 0 和传 120 0 产出的文件**字节数完全相同**，都是居中裁。
  而 `--cropToHeightWidth` 是居中裁：1648→1408 会上下各去 120px，
  顶部内容被无端切掉，底部水印区却只去掉一半（角标高于 120px 就裁不干净）。
  这个坑导致封面顶部一行字被切掉一半，很容易被误判成「提示词有问题」。

  ImageMagick 不保证有；PIL 不是标准库。项目坚持零 npm 依赖，所以用标准库手写。

用法：
  python3 crop_top.py <输入> <输出> <目标高度> [--width 目标宽度]

输出 JSON：{"ok":true,"w":1056,"h":1408,"cut":240}
"""

import json
import subprocess
import struct
import sys
import tempfile
import zlib


def to_png(src):
    """确保拿到 PNG。智谱返回的是 JPEG（文件名却是 .png），别信后缀看魔数。

    sips 转 PNG 是无损的（只换容器，像素不动），所以这一步不影响画质。
    """
    head = open(src, 'rb').read(8)
    if head == b'\x89PNG\r\n\x1a\n':
        return src, None
    fd, tmp = tempfile.mkstemp(suffix='.png')
    import os
    os.close(fd)
    r = subprocess.run(['sips', '-s', 'format', 'png', src, '--out', tmp],
                       capture_output=True, text=True)
    if r.returncode != 0 or open(tmp, 'rb').read(8) != b'\x89PNG\r\n\x1a\n':
        raise ValueError(f'转 PNG 失败：{(r.stderr or "").strip()[:120]}')
    return tmp, tmp


def read_png(path):
    """读 PNG，返回 (宽, 高, 位深, 颜色类型, 解压后的原始扫描行)。"""
    raw = open(path, 'rb').read()
    if raw[:8] != b'\x89PNG\r\n\x1a\n':
        raise ValueError('不是 PNG 文件')
    pos = 8
    w = h = depth = ctype = 0
    idat = b''
    # 保留其它 chunk（调色板、透明等），重建时原样写回
    chunks = []
    while pos < len(raw):
        ln = struct.unpack('>I', raw[pos:pos + 4])[0]
        typ = raw[pos + 4:pos + 8]
        data = raw[pos + 8:pos + 8 + ln]
        pos += 12 + ln
        if typ == b'IHDR':
            w, h, depth, ctype = struct.unpack('>IIBB', data[:10])
        elif typ == b'IDAT':
            idat += data
        elif typ != b'IEND':
            chunks.append((typ, data))
    return w, h, depth, ctype, zlib.decompress(idat), chunks


def channels_of(ctype):
    """颜色类型 → 每像素通道数"""
    return {0: 1, 2: 3, 3: 1, 4: 2, 6: 4}[ctype]


def write_png(path, w, h, depth, ctype, rows, chunks):
    def chunk(t, d):
        c = struct.pack('>I', len(d)) + t + d
        return c + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)

    ihdr = struct.pack('>IIBBBBB', w, h, depth, ctype, 0, 0, 0)
    out = b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', ihdr)
    for t, d in chunks:
        out += chunk(t, d)
    out += chunk(b'IDAT', zlib.compress(rows, 6))
    out += chunk(b'IEND', b'')
    open(path, 'wb').write(out)


def main():
    if len(sys.argv) < 4:
        print(json.dumps({'ok': False, 'error': '用法: crop_top.py <输入> <输出> <目标高度> [--width W]'}))
        return 1
    src, dst, target_h = sys.argv[1], sys.argv[2], int(sys.argv[3])
    target_w = None
    if '--width' in sys.argv:
        target_w = int(sys.argv[sys.argv.index('--width') + 1])

    tmp_png, cleanup = to_png(src)
    try:
        w, h, depth, ctype, raw, chunks = read_png(tmp_png)
        ch = channels_of(ctype)
        bpp = ch * (depth // 8)          # 每像素字节数
        stride = w * bpp + 1             # 每行字节数（含 1 字节 filter）

        if target_w and target_w != w:
            # 宽度要变说明不能按行直裁 —— 直接报错，让调用方先缩放
            print(json.dumps({'ok': False, 'error': f'宽度不一致（{w} → {target_w}），本工具只做垂直裁切'}))
            return 1
        if target_h > h:
            print(json.dumps({'ok': False, 'error': f'目标高度 {target_h} 大于原图 {h}'}))
            return 1

        cut = h - target_h
        # 从顶部取：offset 0，长度 target_h 行
        out_rows = raw[:target_h * stride]
        write_png(dst, w, target_h, depth, ctype, out_rows, chunks)
        print(json.dumps({'ok': True, 'w': w, 'h': target_h, 'cut': cut}))
        return 0
    finally:
        if cleanup:
            import os
            try:
                os.unlink(cleanup)
            except OSError:
                pass


if __name__ == '__main__':
    sys.exit(main())
