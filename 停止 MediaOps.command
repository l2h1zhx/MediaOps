#!/bin/bash
# ============================================================================
#  MediaOps 停止.command  —— 双击这个文件，后台自动化停下
#
#  说明：停下之后飞书里的数据不会丢，只是「不再自动采集/评估/准备」。
#        想恢复就双击「MediaOps 启动.command」。
# ============================================================================

# 一路向上找带 package.json 的目录，不管脚本被放哪儿都能定位到项目根
SELF="$0"
case "$SELF" in */*) HERE="$(cd "$(dirname "$SELF")" && pwd)";; *) HERE="$(pwd)";; esac
ROOT="$HERE"
while [ "$ROOT" != "/" ] && [ ! -f "$ROOT/package.json" ]; do ROOT="$(dirname "$ROOT")"; done
if [ ! -f "$ROOT/package.json" ]; then echo "✗ 找不到项目根目录（包 package.json）"; read -r _; exit 1; fi
cd "$ROOT" || exit 1
PIDFILE="$ROOT/local/worker.pid"

echo ""
echo "============================================"
echo "  MediaOps  正在停止"
echo "============================================"
echo ""

STOPPED=0

# ---- 1. 按 PID 文件停 ----
if [ -f "$PIDFILE" ]; then
  WPID=$(cat "$PIDFILE" 2>/dev/null | tr -d ' ')
  if [ -n "$WPID" ] && kill -0 "$WPID" 2>/dev/null; then
    echo "正在停止 Worker（PID ${WPID}）…"
    # 优雅退出：SIGTERM 让它跑完当前任务
    kill -TERM "$WPID" 2>/dev/null || true
    i=0
    while [ "$i" -lt 10 ] && kill -0 "$WPID" 2>/dev/null; do
      sleep 1
      i=$((i + 1))
    done
    if kill -0 "$WPID" 2>/dev/null; then
      echo "  优雅退出超时，强制结束…"
      kill -KILL "$WPID" 2>/dev/null || true
      sleep 1
    fi
    if kill -0 "$WPID" 2>/dev/null; then
      echo "  ! PID ${WPID} 仍在运行"
    else
      echo "  ✓ 已停止"
      STOPPED=$((STOPPED + 1))
    fi
  else
    echo "PID 文件里的进程（${WPID}）已经不在了，清理掉"
  fi
  rm -f "$PIDFILE"
else
  echo "没有 PID 文件"
fi

# ---- 2. 兜底：扫一遍还有没有漏网的 ----
LEAK=$(pgrep -f "MediaOps/worker/runtime/main.mjs" 2>/dev/null)
if [ -n "$LEAK" ]; then
  echo ""
  echo "发现还有残留进程：$LEAK"
  echo "$LEAK" | while read -r pp; do
    [ -n "$pp" ] && kill -TERM "$pp" 2>/dev/null || true
  done
  sleep 2
  LEAVE=$(pgrep -f "MediaOps/worker/runtime/main.mjs" 2>/dev/null)
  if [ -n "$LEAVE" ]; then
    echo "$LEAVE" | while read -r pp; do
      [ -n "$pp" ] && kill -KILL "$pp" 2>/dev/null || true
    done
    echo "  ✓ 已强制结束残留"
  else
    echo "  ✓ 残留已清"
  fi
  STOPPED=$((STOPPED + 1))
fi

# ---- 3. 清陈旧锁（进程都没了，锁留着会挡下次启动）----
if [ -f "$ROOT/local/worker.lock" ]; then
  rm -f "$ROOT/local/worker.lock"
  echo "  ✓ 已清理运行锁"
fi

echo ""
if [ "$STOPPED" -gt 0 ]; then
  echo "✓ 已全部停止"
else
  echo "· 本来就没在运行"
fi
echo ""
echo "窗口将在 6 秒后关闭，可以安全关掉它。"
osascript -e 'display notification "后台自动化已停止" with title "MediaOps 已停止"' 2>/dev/null
sleep 6
