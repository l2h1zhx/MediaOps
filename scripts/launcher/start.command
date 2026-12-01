#!/bin/bash
# ============================================================================
#  MediaOps 启动.command  —— 双击这个文件，自动化就开始跑
#
#  看到什么算什么：
#    出来一个黑窗口，里面开始滚字  = 正在运行
#    黑窗口关掉了                  = 已停止（数据不会丢）
#    窗口可以最小化，别关它就行
#
#  要停止：关掉这个窗口，或者双击「MediaOps 停止.command」
#  看状态：双击「MediaOps 状态.command」
# ============================================================================

# 一路向上找 package.json，不管脚本放哪儿都能定位到项目根
SELF="$0"
case "$SELF" in
  */*) HERE="$(cd "$(dirname "$SELF")" && pwd)" ;;
  *)   HERE="$(pwd)" ;;
esac
ROOT="$HERE"
while [ "$ROOT" != "/" ] && [ ! -f "$ROOT/package.json" ]; do
  ROOT="$(dirname "$ROOT")"
done
if [ ! -f "$ROOT/package.json" ]; then
  echo ""
  echo "  ✗ 找不到项目根目录"
  echo ""
  echo "  这个脚本要放在 MediaOps 文件夹里（和 package.json 同一层）。"
  echo ""
  read -r _
  exit 1
fi
cd "$ROOT" || exit 1

PIDFILE="$ROOT/local/worker.pid"
LOCKFILE="$ROOT/local/worker.lock"

# ---------- 找 node ----------
NODE_BIN="/usr/local/bin/node"
if [ ! -x "$NODE_BIN" ]; then
  NODE_BIN="$(command -v node 2>/dev/null)"
fi
if [ -z "$NODE_BIN" ] || [ ! -x "$NODE_BIN" ]; then
  echo ""
  echo "  ✗ 这台 Mac 上找不到 Node.js"
  echo ""
  echo "  装一个就行（免费）："
  echo "    1. 打开 https://nodejs.org/zh-cn"
  echo "    2. 下载那个写着「LTS」的大按钮版本"
  echo "    3. 双击安装，一路点「继续」"
  echo "    4. 装完再双击本文件"
  echo ""
  read -r _
  exit 1
fi

echo ""
echo "============================================"
echo "   MediaOps  内容自动化"
echo "============================================"
echo ""

# ---------- 1. 已经在跑吗 ----------
ALREADY=0
if [ -f "$PIDFILE" ]; then
  OLD=$(cat "$PIDFILE" 2>/dev/null | tr -d ' ')
  if [ -n "$OLD" ] && kill -0 "$OLD" 2>/dev/null; then
    ALREADY=1
    echo "  ! 已经有一个在运行了（进程号 ${OLD}）"
  else
    rm -f "$PIDFILE"
  fi
fi
if [ "$ALREADY" -eq 0 ] && [ -f "$LOCKFILE" ]; then
  LPID=$("$NODE_BIN" -e "try{var s=require('fs').readFileSync(process.argv[1],'utf8');var m=s.match(/\"pid\"\s*:\s*(\d+)/);process.stdout.write(m?m[1]:'')}catch(e){}" "$LOCKFILE" 2>/dev/null)
  if [ -n "$LPID" ] && kill -0 "$LPID" 2>/dev/null; then
    ALREADY=1
    echo "  ! 已经有一个在运行了（进程号 ${LPID}）"
  else
    echo "  · 清理上次残留的运行锁…"
    rm -f "$LOCKFILE"
  fi
fi

if [ "$ALREADY" -eq 1 ]; then
  echo ""
  echo "  不用重复启动，直接关掉这个窗口就行。"
  echo ""
  echo "  想看它现在什么状态：双击「MediaOps 状态.command」"
  echo "  想让它停下来：      双击「MediaOps 停止.command」"
  echo ""
  sleep 8
  exit 0
fi

# ---------- 2. 飞书授权 ----------
echo ""
echo "  [1/2] 检查飞书授权…"

AUTH_OUT=$("$NODE_BIN" --no-warnings -e '
import("'"$ROOT"'/adapters/feishu/client.mjs").then(async (m) => {
  try {
    const st = await m.authStatus();
    if (st && st.available) {
      const d = st.expiresInDays;
      console.log("OK|" + (d === null || d === undefined ? "" : Number(d).toFixed(1)) + "|" + (st.userName || ""));
      process.exit(0);
    }
    console.log("NO||");
    process.exit(2);
  } catch (e) {
    console.log("ERR|" + String((e && e.message) || e) + "|");
    process.exit(3);
  }
});
' 2>&1)

AUTH_LINE=$(echo "$AUTH_OUT" | grep -E "^(OK|NO|ERR)" | head -1)

# 解析：OK|7.0|李子豪
AUTH_CODE=$(echo "$AUTH_LINE" | cut -d'|' -f1)
AUTH_DAYS=$(echo "$AUTH_LINE" | cut -d'|' -f2)
AUTH_WHO=$(echo "$AUTH_LINE" | cut -d'|' -f3)

if [ "$AUTH_CODE" = "OK" ]; then
  echo "        ✓ 授权正常（${AUTH_WHO}，还剩 ${AUTH_DAYS} 天）"
elif [ "$AUTH_CODE" = "NO" ]; then
  echo ""
  echo "  ✗ 飞书授权已过期，现在启动也跑不动。"
  echo ""
  echo "  续期只要三步："
  echo "    1. 打开「终端」这个 App"
  echo "    2. 粘贴下面这行，回车："
  echo ""
  echo "         cd $ROOT && npm run health"
  echo ""
  echo "    3. 跟着提示在浏览器里点「授权」"
  echo ""
  echo "  弄完再双击本文件。"
  echo ""
  read -r _
  exit 1
else
  echo "        ！ 授权检查没通过，继续启动，有问题看下面输出"
  echo "        $AUTH_OUT"
fi

# ---------- 3. 起 Worker（前台） ----------
echo ""
echo "  [2/2] 启动 Worker…"
echo ""
echo "============================================"
echo "  正在运行 —— 这个窗口别关"
echo "============================================"
echo ""
echo "  记住三句话就够："
echo "    · 窗口开着 = 自动化在跑（可以最小化）"
echo "    · 关掉窗口 = 自动化停止（飞书里的数据都还在）"
echo "    · 电脑重启后  要再双击一次这个文件"
echo ""
echo "  现在它会自动做这些事："
echo "    · 每 30 分钟  采集一次热点"
echo "    · 每 1 小时   给新热点打七维分、生成选题"
echo "    · 每 5 分钟   把选题的「决策」同步成「状态」"
echo "    · 每 2 分钟   扫发布日历，到点的准备成待发布"
echo "    · 每 1 小时   准备到期的发布任务（只准备，不点发布）"
echo "    · 每天 09:00 回采作品数据"
echo "    · 每天 09:10 生成运营日报"
echo ""
echo "--------------------------------------------"
echo ""

echo $$ > "$PIDFILE"

# 前台运行。窗口一关，Worker 就停 —— 这是设计好的，不是故障。
exec "$NODE_BIN" --no-warnings "$ROOT/worker/runtime/main.mjs"
