#!/usr/bin/env python3
"""岁月史书自动同步守护：监听思源「岁月史书」笔记本的 .sy 文件变化，
改动停止后自动执行 sync-history.mjs（导出 → 导入 → 生成）。

由 systemd user 服务 history-autosync.service 常驻（linger 已开启，开机自启）。
日志：/srv/blog/state/history-autosync.log
"""
import fcntl
import os
import subprocess
import sys
import time

NOTEBOOK = '20260726210147-hz42f9w'
DATA = '/srv/siyuan/workspace/data/' + NOTEBOOK
SYNC = '/srv/blog/repo/tools/sync-history.mjs'
NODE = '/usr/bin/node'
STATE = '/srv/blog/state/history-autosync.json'
LOG = '/srv/blog/state/history-autosync.log'
POLL = 20       # 轮询间隔（秒）
DEBOUNCE = 45   # 最后一次改动后等待多久再同步（秒）
SYNC_TIMEOUT = 900


def log(msg):
    os.makedirs(os.path.dirname(LOG), exist_ok=True)
    with open(LOG, 'a', encoding='utf-8') as fh:
        fh.write(time.strftime('%Y-%m-%d %H:%M:%S ') + msg + '\n')


def snapshot():
    snap = {}
    for root, _dirs, files in os.walk(DATA):
        for f in files:
            if not f.endswith('.sy'):
                continue
            p = os.path.join(root, f)
            try:
                st = os.stat(p)
                snap[p] = (st.st_mtime_ns, st.st_size)
            except OSError:
                pass
    return snap


def main():
    # 单实例锁
    lock_path = STATE + '.lock'
    os.makedirs(os.path.dirname(lock_path), exist_ok=True)
    lock = open(lock_path, 'w')
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        print('另一个实例已在运行', file=sys.stderr)
        return

    base = snapshot()
    dirty_at = None
    log('启动：基线 %d 个文档，轮询 %ds，去抖 %ds' % (len(base), POLL, DEBOUNCE))

    while True:
        time.sleep(POLL)
        cur = snapshot()
        if cur != base:
            base = cur
            dirty_at = time.monotonic()
            log('检测到文档变化（共 %d 个），%ds 后同步' % (len(cur), DEBOUNCE))
            continue
        if dirty_at is not None and time.monotonic() - dirty_at >= DEBOUNCE:
            dirty_at = None
            log('开始同步：export → import → generate')
            try:
                r = subprocess.run([NODE, SYNC], capture_output=True, text=True, timeout=SYNC_TIMEOUT)
                if r.returncode == 0:
                    tail = ' | '.join((r.stdout or '').strip().splitlines()[-3:])[:400]
                    log('同步成功 rc=0 %s' % tail)
                else:
                    log('同步失败 rc=%s stderr=%s' % (r.returncode, (r.stderr or '')[-400:]))
            except Exception as e:  # noqa: BLE001
                log('同步异常 %r' % e)
            # 同步结束后重新取基线；若同步期间有新的改动，会继续等下一轮
            base = snapshot()


if __name__ == '__main__':
    main()
