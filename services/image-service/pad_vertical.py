#!/usr/bin/env python3
"""把 3:4 底图垂直扩边成 9:16（纯标准库，复用 crop_top 的 PNG 读写）。

为什么需要：智谱 cogview-3-flash 在 9:16（1008x2032）上连续两次只出空白墙面，
主体一个都没画出来；同样的提示词在 3:4 上正常。这不是提示词问题，是模型对
超长竖图的构图能力限制。扩边是确定性的，比反复抽卡稳。

扩边颜色取**图片顶部那一行**（通常是干净墙面），上下按需补，
主体完整保留在中间，不裁不缩。

用法：python3 pad_vertical.py <输入> <输出> <目标宽> <目标高>
输出 JSON：{"ok":true,"w":1008,"h":1792,"padTop":224,"padBottom":224}
"""
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from crop_top import read_png, write_png, to_png, channels_of  # noqa: E402


def main():
    if len(sys.argv) < 5:
        print(json.dumps({'ok': False, 'error': '用法: pad_vertical.py <in> <out> <w> <h>'}))
        return
    src, dst, tw, th = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4])

    tmp_png, cleanup = to_png(src)
    try:
        w, h, depth, ctype, raw, chunks = read_png(tmp_png)

        if tw != w:
            print(json.dumps({'ok': False, 'error': f'宽度不一致（{w} → {tw}）；先 resampleWidth 再扩边'}))
            return
        if th < h:
            print(json.dumps({'ok': False, 'error': f'目标高 {th} 小于原图 {h}；这是扩边工具，不做裁切'}))
            return

        bpp = channels_of(ctype) * (depth // 8)
        stride = w * bpp + 1          # 含 1 字节 filter
        if len(raw) != stride * h:
            print(json.dumps({'ok': False, 'error': f'像素数据长度不符（{len(raw)} ≠ {stride * h}）'}))
            return

        total = th - h
        top = total // 2
        bottom = total - top

        # 取第一行像素当填充色（通常是干净墙面）。
        # filter 字节置 0（None），即原样存字节，不再做差分编码。
        fill = b'\x00' + raw[1:stride]
        out = fill * top + raw + fill * bottom

        write_png(dst, w, th, depth, ctype, out, chunks)
        print(json.dumps({'ok': True, 'w': w, 'h': th, 'padTop': top, 'padBottom': bottom}))
    finally:
        if cleanup and os.path.exists(cleanup):
            os.unlink(cleanup)


if __name__ == '__main__':
    main()
