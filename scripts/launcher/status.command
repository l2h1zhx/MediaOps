#!/bin/bash
# ============================================================================
#  MediaOps 状态.command  —— 双击看看现在到底在不在跑
#
#  只读，不改任何东西。看不懂英文没关系，结论在最后三行。
# ============================================================================

# 一路向上找带 package.json 的目录，不管脚本被放哪儿都能定位到项目根
SELF="$0"
case "$SELF" in */*) HERE="$(cd "$(dirname "$SELF")" && pwd)";; *) HERE="$(pwd)";; esac
ROOT="$HERE"
while [ "$ROOT" != "/" ] && [ ! -f "$ROOT/package.json" ]; do ROOT="$(dirname "$ROOT")"; done
if [ ! -f "$ROOT/package.json" ]; then echo "✗ 找不到项目根目录（包 package.json）"; read -r _; exit 1; fi
cd "$ROOT" || exit 1
PIDFILE="$ROOT/local/worker.pid"

NODE_BIN="/usr/local/bin/node"
[ -x "$NODE_BIN" ] || NODE_BIN="$(command -v node)"

echo ""
echo "============================================"
echo "  MediaOps  当前状态"
echo "============================================"
echo ""

RUNNING=0
RPID=""

# ---- 进程在哪 ----
if [ -f "$PIDFILE" ]; then
  RPID=$(cat "$PIDFILE" 2>/dev/null | tr -d ' ')
fi
if [ -z "$RPID" ]; then
  RPID=$(pgrep -f "MediaOps/worker/runtime/main.mjs" 2>/dev/null | head -1)
fi

if [ -n "$RPID" ] && kill -0 "$RPID" 2>/dev/null; then
  RUNNING=1
  ELAPSED=$(ps -p "$RPID" -o etime= 2>/dev/null | tr -d ' ')
  echo "运行状态    ✓ 正在运行"
  echo "进程号      $RPID"
  [ -n "$ELAPSED" ] && echo "已运行时长  $ELAPSED"
else
  echo "运行状态    ✗ 没有运行"
fi

echo ""

# ---- 飞书授权 ----
AUTH_OUT=$("$NODE_BIN" --no-warnings -e '
import("'"$ROOT"'/adapters/feishu/client.mjs").then(async (m) => {
  try {
    const st = await m.authStatus();
    if (st && st.available) {
      const d = st.expiresInDays;
      console.log("OK " + (d === null || d === undefined ? "" : Number(d).toFixed(1)) + " " + (st.userName || ""));
      process.exit(0);
    }
    console.log("NO");
    process.exit(2);
  } catch (e) {
    console.log("ERR " + String(e && e.message || e));
    process.exit(3);
  }
});
' 2>&1)

AL=$(echo "$AUTH_OUT" | grep -E "^(OK|NO|ERR)" | head -1)
if echo "$AL" | grep -q "^OK"; then
  DAYS=$(echo "$AL" | awk '{print $2}')
  WHO=$(echo "$AL" | awk '{print $3}')
  echo "飞书授权    ✓ 正常（${WHO}，剩余 ${DAYS} 天）"
  if [ -n "$DAYS" ] && awk "BEGIN{exit !($DAYS < 2)}" 2>/dev/null; then
    echo "            ⚠️ 快到期了，跑 npm run health 续期"
  fi
elif echo "$AL" | grep -q "^NO"; then
  echo "飞书授权    ✗ 已过期（双击「启动」会提示你怎么续）"
else
  echo "飞书授权    ？ 查不到（可能没装 lark-cli）"
fi

echo ""

# ---- 队列 ----
if [ -f "$ROOT/local/queue.db" ] && [ -n "$NODE_BIN" ]; then
  "$NODE_BIN" --no-warnings -e '
import("node:sqlite").then((m) => {
  const db = new m.DatabaseSync(process.argv[1]);
  const rows = db.prepare("SELECT status, COUNT(*) AS n FROM tasks GROUP BY status").all();
  const parts = rows.map((r) => r.status + " " + r.n).join("   ");
  console.log("任务队列    " + (parts || "空"));
  db.close();
});
' "$ROOT/local/queue.db" 2>/dev/null
else
  echo "任务队列    （还没有记录，正常）"
fi

# ---- 产物 ----
DIRS="$ROOT/local/publish $ROOT/local/cards"
PROD=0
for d in $DIRS; do
  [ -d "$d" ] && PROD=$((PROD + $(ls "$d" 2>/dev/null | wc -l | tr -d ' ')))
done

echo ""

echo "--------------------------------------------"
if [ "$RUNNING" -eq 1 ]; then
  echo "结论：在跑。你可以关掉所有窗口，它会自己继续。"
else
  echo "结论：停了。双击「MediaOps 启动」就能开。"
fi
echo "--------------------------------------------"
echo ""
echo "最近 10 行日志："
LOG=$(ls -t "$ROOT"/local/logs/worker-*.log 2>/dev/null | head -1)
if [ -n "$LOG" ]; then
  tail -n 10 "$LOG" | sed -e 's/^/  /'
else
  echo "  （还没有日志）"
fi
echo ""
echo "按任意键关闭…"
read -r key
