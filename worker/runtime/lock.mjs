/**
 * 单实例锁
 *
 * 用 PID 文件防止同时跑起两个 Worker（两个进程抢队列虽然靠数据库锁也能防重复执行，
 * 但会产生重复的定时入队日志、双倍飞书调用，没必要）。
 *
 * 判定：PID 文件存在 + 该进程还活着 → 拒绝启动；
 *       该进程已死（kill -0 失败）→ 视为陈旧锁，直接覆盖。
 */

import fs from 'node:fs';
import path from 'node:path';

/** 进程是否活着 */
function isAlive(pid) {
  if (!pid || Number.isNaN(pid)) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    // EPERM 说明进程存在但没权限，也算活着
    return e.code === 'EPERM';
  }
}

/**
 * 获取锁。失败时抛出带指引的错误。
 * @returns {{pid:number, file:string, release:()=>void}}
 */
export function acquireLock(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });

  if (fs.existsSync(file)) {
    let info = null;
    try {
      info = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      /* 内容坏了就当陈旧锁 */
    }
    if (info?.pid && isAlive(info.pid)) {
      throw new Error(
        `已有 Worker 在运行（PID ${info.pid}，启动于 ${info.startedAt || '未知'}）。` +
          `如果确认没在跑，删掉 ${file} 再试。`
      );
    }
  }

  const self = {
    pid: process.pid,
    startedAt: new Date().toISOString(),
    cwd: process.cwd(),
  };
  fs.writeFileSync(file, JSON.stringify(self, null, 2), 'utf8');

  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    try {
      const cur = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (cur.pid === process.pid) fs.unlinkSync(file);
    } catch {
      /* 文件已不在，忽略 */
    }
  };

  // 进程退出时兜底清理
  process.on('exit', release);

  return { ...self, file, release };
}

/** 读取当前锁状态（不获取），给状态命令用 */
export function lockStatus(file) {
  if (!fs.existsSync(file)) return { locked: false };
  try {
    const info = JSON.parse(fs.readFileSync(file, 'utf8'));
    return { locked: isAlive(info.pid), stale: !isAlive(info.pid), ...info };
  } catch {
    return { locked: false, corrupt: true };
  }
}
