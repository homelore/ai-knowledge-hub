---
title: "Agent 状态管理与持久化：如何实现任务恢复"
slug: agent-state-persistence
summary: "Agent 的状态不是一个东西，而是对话、任务、执行快照三种，各有自己的唯一数据源和存活期。本文用真实的 MariaDB 11.4（InnoDB）+ Redis 5.0.14 实测六件事：缓存与库双写会在崩溃时丢一轮对话、快照粒度决定重放代价、没有幂等键恢复会重复扣款、先查后改抢任务 20 轮全被双抢、集合更新与 SELECT FOR UPDATE 都能归零、allkeys-lru 会把没设 TTL 的键也淘汰掉。"
difficulty: advanced
read_time: 19
tags: ["agent", "mlops"]
published: true
---

## 学习目标

读完本文并完成实践任务后，你应该能够：

1. 把 Agent 的状态拆成"对话状态 / 任务状态 / 执行快照"三类，并为每一类指定唯一的写入方。
2. 用实测数据说明为什么"缓存 + 数据库双写"会丢数据，以及正确的写顺序是什么。
3. 解释 Checkpoint 的粒度如何决定恢复代价："恢复到第 3 步"到底重放了什么。
4. 在任务恢复时用幂等键把重复副作用从 1 条降到 0 条。
5. 用条件更新或 `SELECT ... FOR UPDATE` 替代"先查后改"，在 InnoDB 上把并发抢占从 20/20 降到 0/20。

## 前置知识

需要先读过：

- `/articles/enterprise-agent-architecture`：五层架构与数据所有权，本文是它的第 32 篇续篇
- `/articles/langgraph-checkpoint`：Checkpoint 的快照语义、中断与重放
- `/articles/agent-memory`：短期记忆与长期记忆的边界
- `/articles/multi-agent-platform`：会话隔离与失败回收

上一篇定下了"每张表只有一个属主层"。这一篇往下钻一层：**属主层内部，这张表到底存什么、存多久、崩了怎么恢复。**

## 状态不是一种东西

很多人把"Agent 状态"当成一个大字典，找个地方序列化存起来就完事。真出故障时才发现，三类状态的恢复语义完全不同：

| 类型 | 例子 | 崩了以后 |
|---|---|---|
| 对话状态 | 用户说过什么、模型回了什么 | 必须完整，否则上下文断裂 |
| 任务状态 | 排队/执行中/成功/失败 | 必须能判断"该不该再跑" |
| 执行快照 | 跑到第几步、中间变量 | 只影响重放代价，可重建 |

把它们混在一起存有两个后果：

- **过期策略没法分层**：对话要留三个月，快照只需要留到任务结束，混存只能一刀切。
- **恢复语义说不清**：从快照恢复会重放节点，但对话历史不能重放——一旦混在一张表里，你分不清哪些行重放后该覆盖、哪些该跳过。

所以本文的第一个动作不是写代码，是把状态模型画出来。

## 状态模型：一张表定生死

| 状态类型 | 唯一数据源 | 存活期 |
|---|---|---|
| 对话状态 | `conversations`（InnoDB） | 长期，按用户策略清理 |
| 任务状态 | `tasks`（InnoDB） | 长期，终态可归档 |
| 执行快照 | `checkpoints`（InnoDB） | 任务结束即可清 |
| 热缓存 | Redis | TTL 分钟级，随时可丢 |

"唯一数据源"的含义很严格：**只有它能决定真值**。缓存里的值哪怕更新，也只算副本；缓存和库不一致时，以库为准。

下面这张表是本文所有实测的靶子：

| 场景 | 验证什么 |
|---|---|
| 1 | 双写缓存和库，崩溃后谁说了算 |
| 2 | 快照粒度对重放次数的影响 |
| 3 | 恢复时副作用会不会重复 |
| 4 | 两个 Worker 同时抢一个任务 |
| 5 | TTL 过期后怎么回源 |
| 6 | 内存吃紧时无 TTL 的键会不会没 |

## 实测环境

这次不用模拟器：数据库和缓存都是真实进程，`SHOW` 出来的版本号即证据：

| 组件 | 版本 / 参数 |
|---|---|
| 数据库 | MariaDB 11.4.2，InnoDB，`REPEATABLE-READ` |
| 缓存 | Redis 5.0.14.1（Windows 移植版），`maxmemory 0` 起步 |
| 客户端 | PyMySQL 1.2.4 / redis-py 8.2.0 |
| Python | 3.12.2 |

为什么不是 MySQL 8：本机访问官方源和三个国内镜像全部 404 或超时，拿不到 Windows ZIP。MariaDB 11.4 是 MySQL 的分支，本文用到的 `InnoDB`、`REPEATABLE-READ`、`UPDATE ... WHERE` 行锁、`INSERT IGNORE`、`ON DUPLICATE KEY UPDATE` 语义与 MySQL 8 一致。**这是实测环境与目标环境的唯一偏差，先写在这里，不藏在脚注里。**

## 核心实现

```python
"""Agent 状态持久化：唯一数据源 / 崩溃恢复 / 幂等 / 并发抢占 / TTL 生命周期.

验证环境: Python 3.12.2
  MariaDB 11.4.2 (InnoDB, REPEATABLE READ, 127.0.0.1:3306)
  Redis 5.0.14 (Windows 版, 127.0.0.1:6379)
  PyMySQL 1.2.4 / redis-py 8.2.0
前置: 两个服务已启动; root 无密码; 库 agent_state 已创建.
"""
import itertools
import threading
import time

import pymysql
import redis

MYSQL = dict(host="127.0.0.1", port=3306, user="root", password="",
             database="agent_state", charset="utf8mb4", autocommit=True)
REDIS = dict(host="127.0.0.1", port=6379, decode_responses=True, protocol=2)
SEQ = itertools.count()          # 模拟"没有幂等键"时每次执行生成的新键

TABLES = {
    "conversations": """CREATE TABLE conversations(
        session_id VARCHAR(64) PRIMARY KEY, turns INT NOT NULL, updated_at DOUBLE) ENGINE=InnoDB""",
    "tasks": """CREATE TABLE tasks(
        id VARCHAR(64) PRIMARY KEY, session_id VARCHAR(64), status VARCHAR(16),
        attempts INT, step INT, KEY idx_status(status)) ENGINE=InnoDB""",
    "effects": """CREATE TABLE effects(
        id VARCHAR(128) PRIMARY KEY, task_id VARCHAR(64), step INT,
        created_at DOUBLE) ENGINE=InnoDB""",
    "checkpoints": """CREATE TABLE checkpoints(
        thread_id VARCHAR(64), step INT, payload TEXT,
        PRIMARY KEY(thread_id, step)) ENGINE=InnoDB""",
}


def db():
    return pymysql.connect(**MYSQL)


def rds():
    return redis.Redis(**REDIS)


def reset(conn, r):
    cur = conn.cursor()
    for name in TABLES:
        cur.execute(f"DROP TABLE IF EXISTS {name}")
    for ddl in TABLES.values():
        cur.execute(ddl)
    r.flushdb()


def one(cur, sql, args=()):
    cur.execute(sql, args)
    row = cur.fetchone()
    return row[0] if row else None


# ---------- 场景 1：对话状态的唯一数据源 ----------
def add_turn(conn, r, sid, crash=False):
    cur = conn.cursor()
    turns = (one(cur, "SELECT turns FROM conversations WHERE session_id=%s", (sid,)) or 0) + 1
    r.set(f"turns:{sid}", turns)               # 双写：先写缓存
    if crash:
        raise RuntimeError("写缓存后、写库前崩溃")
    cur.execute("INSERT INTO conversations(session_id, turns, updated_at) VALUES(%s,%s,%s) "
                "ON DUPLICATE KEY UPDATE turns=VALUES(turns), updated_at=VALUES(updated_at)",
                (sid, turns, time.time()))
    return turns


def read_turns(conn, r, sid):
    hit = r.get(f"turns:{sid}")
    if hit is not None:
        return int(hit), "cache"
    cur = conn.cursor()
    value = one(cur, "SELECT turns FROM conversations WHERE session_id=%s", (sid,)) or 0
    r.set(f"turns:{sid}", value, ex=60)
    return int(value), "db"


def scenario_single_source(conn, r):
    for _ in range(2):
        add_turn(conn, r, "u-1")
    try:
        add_turn(conn, r, "u-1", crash=True)
    except RuntimeError as e:
        print(f"  双写: 崩溃点={e}")
    cur = conn.cursor()
    db_now = one(cur, "SELECT turns FROM conversations WHERE session_id='u-1'")
    print(f"  双写: 崩溃瞬间 缓存={r.get('turns:u-1')} 落库={db_now}")
    r.flushdb()                                  # 模拟缓存进程重启
    v, src = read_turns(db(), rds(), "u-1")
    print(f"  双写: 重启后 turns={v} 来源={src}（期望 3）")

    for _ in range(3):
        add_turn(conn, r, "u-2")
        r.delete("turns:u-2")                    # 单写：缓存不参与写入
    v2, src2 = read_turns(db(), rds(), "u-2")
    print(f"  单写: 重启后 turns={v2} 来源={src2}（期望 3）")


# ---------- 场景 2：崩溃恢复的重放粒度 ----------
def run_steps(conn, thread, steps, crash_at=None, executed=None):
    executed = [] if executed is None else executed
    cur = conn.cursor()
    done = one(cur, "SELECT COALESCE(MAX(step),0) FROM checkpoints WHERE thread_id=%s", (thread,))
    for s in steps:
        if s <= done:
            continue
        executed.append(s)
        if s == crash_at:
            raise RuntimeError(f"step {s} 执行完、落快照前崩溃")
        cur.execute("INSERT INTO checkpoints(thread_id, step, payload) VALUES(%s,%s,%s) "
                    "ON DUPLICATE KEY UPDATE payload=VALUES(payload)", (thread, s, f"step {s}"))
    return executed


def scenario_replay(conn):
    first = []
    try:
        run_steps(conn, "thread-1", [1, 2, 3, 4, 5], crash_at=4, executed=first)
    except RuntimeError as e:
        print(f"  首次: 完成步骤 {first} 崩溃于 {e}")
    cur = conn.cursor()
    done = one(cur, "SELECT COALESCE(MAX(step),0) FROM checkpoints WHERE thread_id='thread-1'")
    second = run_steps(conn, "thread-1", [1, 2, 3, 4, 5])
    print(f"  恢复: 从 checkpoint={done} 重放 {second}")
    print(f"  总执行 {len(first) + len(second)} 次, 重复执行 {len(first) + len(second) - 5} 次")


# ---------- 场景 3：副作用幂等 ----------
def run_task(conn, task_id, steps, crash_at, idem: bool):
    cur = conn.cursor()
    done = one(cur, "SELECT COALESCE(MAX(step),0) FROM checkpoints WHERE thread_id=%s", (task_id,))
    for s in steps:
        if s <= done:
            continue
        pk = f"{task_id}:{s}" if idem else f"{task_id}:{s}:{next(SEQ)}"
        cur.execute("INSERT IGNORE INTO effects(id, task_id, step, created_at) "
                    "VALUES(%s,%s,%s,%s)", (pk, task_id, s, time.time()))
        if s == crash_at:
            raise RuntimeError("副作用已发生、快照未落盘")
        cur.execute("INSERT INTO checkpoints(thread_id, step, payload) VALUES(%s,%s,%s) "
                    "ON DUPLICATE KEY UPDATE payload=VALUES(payload)", (task_id, s, f"step {s}"))


def scenario_idempotent(conn):
    for idem, name in ((False, "无幂等键"), (True, "有幂等键")):
        tid = f"pay-{'naive' if not idem else 'idem'}"
        try:
            run_task(conn, tid, [1, 2, 3], crash_at=3, idem=idem)
        except RuntimeError:
            pass
        run_task(conn, tid, [1, 2, 3], crash_at=None, idem=idem)
        n = one(conn.cursor(), "SELECT COUNT(*) FROM effects WHERE task_id=%s", (tid,))
        print(f"  {name}: 副作用 {n} 条（重复 {n - 3} 条）")


# ---------- 场景 4：并发抢占 ----------
def claim_naive(conn, tid):
    cur = conn.cursor()
    cur.execute("SELECT status FROM tasks WHERE id=%s", (tid,))
    row = cur.fetchone()
    if not row or row[0] != "queued":
        return False
    time.sleep(0.01)                      # 放大"读与写之间"的窗口
    cur.execute("UPDATE tasks SET status='running' WHERE id=%s", (tid,))
    return True


def claim_for_update(conn, tid):
    cur = conn.cursor()
    conn.begin()
    cur.execute("SELECT status FROM tasks WHERE id=%s FOR UPDATE", (tid,))
    row = cur.fetchone()
    if not row or row[0] != "queued":
        conn.rollback()
        return False
    cur.execute("UPDATE tasks SET status='running' WHERE id=%s", (tid,))
    conn.commit()
    return True


def claim_cas(conn, tid):
    cur = conn.cursor()
    cur.execute("UPDATE tasks SET status='running' WHERE id=%s AND status='queued'", (tid,))
    return cur.rowcount == 1


def seed_task(tid):
    conn = db()
    conn.cursor().execute("INSERT INTO tasks(id, session_id, status, attempts, step) "
                          "VALUES(%s,%s,%s,%s,%s)", (tid, "s-1", "queued", 0, 0))
    conn.close()


def race(claim_fn, rounds=20):
    double = 0
    for i in range(rounds):
        tid = f"{claim_fn.__name__}-{i}"
        seed_task(tid)
        barrier = threading.Barrier(2)
        results = []

        def worker():
            conn = db()
            barrier.wait()
            results.append(claim_fn(conn, tid))
            conn.close()

        threads = [threading.Thread(target=worker) for _ in range(2)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        if sum(results) == 2:
            double += 1
    return double


# ---------- 场景 5：状态生命周期 ----------
def scenario_lifecycle(conn, r):
    add_turn(conn, r, "u-9")
    r.delete("turns:u-9")
    read_turns(conn, r, "u-9")                # 冷读回源，缓存被回填
    r.expire("turns:u-9", 2)                  # 把 TTL 缩到 2 秒便于观察
    v1, s1 = read_turns(conn, r, "u-9")       # 热读命中
    ttl = r.ttl("turns:u-9")
    time.sleep(2.3)
    v2, s2 = read_turns(conn, r, "u-9")       # 过期后回源
    print(f"  热读: 值={v1} 来源={s1} 剩余ttl={ttl}s")
    print(f"  过期后: 值={v2} 来源={s2} 一致={v1 == v2}")


# ---------- 场景 6：Redis 淘汰策略 ----------
def scenario_eviction(r):
    r.config_set("maxmemory", "3mb")
    r.config_set("maxmemory-policy", "allkeys-lru")
    r.flushdb()
    before = int(r.info("stats")["evicted_keys"])
    r.set("sentinel:no-ttl", "must survive")
    for i in range(4000):
        r.set(f"bulk:{i}", "x" * 1024)
    evicted = int(r.info("stats")["evicted_keys"]) - before
    print(f"  策略={r.config_get('maxmemory-policy')['maxmemory-policy']} "
          f"上限={r.config_get('maxmemory')['maxmemory']}")
    print(f"  写入 4000 个 1KB 键后 淘汰={evicted} 个, "
          f"无 TTL 的 sentinel 存活={bool(r.exists('sentinel:no-ttl'))}")
    r.config_set("maxmemory", "0")
    r.flushdb()


if __name__ == "__main__":
    conn = db()
    r = rds()
    reset(conn, r)

    print("=== 场景 1：对话状态的唯一数据源 ===")
    scenario_single_source(conn, r)

    print("\n=== 场景 2：崩溃恢复的重放粒度 ===")
    scenario_replay(conn)

    print("\n=== 场景 3：副作用幂等 ===")
    scenario_idempotent(conn)

    print("\n=== 场景 4：并发抢占（20 轮，InnoDB 行锁）===")
    print(f"  先查后改: 双抢成功 {race(claim_naive)}/20")
    print(f"  SELECT FOR UPDATE: 双抢成功 {race(claim_for_update)}/20")
    print(f"  条件更新: 双抢成功 {race(claim_cas)}/20")

    print("\n=== 场景 5：状态生命周期 TTL ===")
    scenario_lifecycle(conn, r)

    print("\n=== 场景 6：Redis 淘汰策略 ===")
    scenario_eviction(r)
```

## 实测输出

```text
=== 场景 1：对话状态的唯一数据源 ===
  双写: 崩溃点=写缓存后、写库前崩溃
  双写: 崩溃瞬间 缓存=3 落库=2
  双写: 重启后 turns=2 来源=db（期望 3）
  单写: 重启后 turns=3 来源=db（期望 3）

=== 场景 2：崩溃恢复的重放粒度 ===
  首次: 完成步骤 [1, 2, 3, 4] 崩溃于 step 4 执行完、落快照前崩溃
  恢复: 从 checkpoint=3 重放 [4, 5]
  总执行 6 次, 重复执行 1 次

=== 场景 3：副作用幂等 ===
  无幂等键: 副作用 4 条（重复 1 条）
  有幂等键: 副作用 3 条（重复 0 条）

=== 场景 4：并发抢占（20 轮，InnoDB 行锁）===
  先查后改: 双抢成功 20/20
  SELECT FOR UPDATE: 双抢成功 0/20
  条件更新: 双抢成功 0/20

=== 场景 5：状态生命周期 TTL ===
  热读: 值=1 来源=cache 剩余ttl=2s
  过期后: 值=1 来源=db 一致=True

=== 场景 6：Redis 淘汰策略 ===
  策略=allkeys-lru 上限=3145728
  写入 4000 个 1KB 键后 淘汰=2200 个, 无 TTL 的 sentinel 存活=False
```

## 对话状态：双写是最常见的丢数据方式

场景 1 的第一次运行是"缓存 + 数据库双写"，写缓存在前、写库在后。第三轮请求在两者之间崩溃：

```text
  双写: 崩溃瞬间 缓存=3 落库=2
  双写: 重启后 turns=2 来源=db（期望 3）
```

用户数了三轮对话，数据库只有两轮。缓存里有第三轮的痕迹，但**缓存进程重启就没了**，所以真值永远是 2。这一轮对话对系统来说从未发生过。

把缓存从写入链路上摘掉之后：

```text
  单写: 重启后 turns=3 来源=db（期望 3）
```

同样的崩溃点不会丢数据，因为根本没有"第二个真值"可供分叉。

结论不是"不要用缓存"，而是**缓存不能先于库成为真值**。正确的顺序只有一种：

1. 写库并提交。
2. 删除或更新缓存（不是"写缓存"）。
3. 读时缓存未命中，从库回源重建。

第 2 步用"删除"而不是"写"，是为了避免并发写导致的乱序覆盖——两个请求同时更新，后写的缓存值可能是旧的。删掉之后，下一次读自然会从库里拿到最新值。

## 任务状态与状态机

任务表要能回答三个问题：**该不该跑、谁在跑、跑完了吗**。所以至少三个字段：`status`、`attempts`、`step`。

状态流转必须是封闭的：

| 从 | 到 | 触发 |
|---|---|---|
| `queued` | `running` | 消费者抢占成功 |
| `running` | `done` | 全部步骤完成 |
| `running` | `queued` | 超时/崩溃回收 |
| `running` | `failed` | 重试超限 |

有两个容易漏的规则：

**第一，`running` 必须能回到 `queued`。** 否则进程一崩，任务永远是 `running`，谁也捡不起来。这就是上一篇里"僵尸任务"的另一种形态——那里是 `queued` 卡住，这里是 `running` 卡住。

**第二，`step` 要和 `checkpoints` 对齐。** `tasks.step` 是给调度看的快照，`checkpoints` 是给恢复用的明细。两者不一致时以 `checkpoints` 为准，这也是"唯一数据源"的一个具体应用。

## Checkpoint：快照粒度决定重放代价

场景 2 跑 5 个步骤，在第 4 步"干完活、写快照之前"崩溃：

```text
  首次: 完成步骤 [1, 2, 3, 4] 崩溃于 step 4 执行完、落快照前崩溃
  恢复: 从 checkpoint=3 重放 [4, 5]
  总执行 6 次, 重复执行 1 次
```

三个数字值得记住：

- **checkpoint=3**：数据库里最后一条成功快照是第 3 步，第 4 步的成果没落盘。
- **重放 [4, 5]**：恢复不需要从第 1 步重来，只重跑 2 步。
- **重复 1 次**：第 4 步实际上被执行了两遍。

所以"快照粒度"不是实现细节，它直接决定两件事：**恢复要花多少 token**，以及**有多少副作用会被重复触发**。

粗粒度（一个任务只在结束时记一次快照）会让恢复成本等于全量重跑；细粒度（每步都写）会让写放大。实践中的折中：

| 粒度 | 适用 |
|---|---|
| 每步一次 | 步骤少、单步昂贵（长文生成、大检索） |
| 每 N 步/关键节点 | 步骤多、单步便宜（批量工具调用） |
| 只记业务里程碑 | 副作用重、可幂等（下单、发券） |

第三种是最容易被忽略的：**快照应该落在"业务上可解释"的位置**，而不是"代码里方便"的位置。因为恢复时人要看懂"从哪继续"，机器才不管。

## 任务恢复：重放不可避免，幂等才是解

既然崩溃点在第 4 步之后，重放第 4 步就无法避免。能控制的只有一件事：**重放时会不会造成第二次副作用**。

场景 3 对比了两种副作用键：

```text
  无幂等键: 副作用 4 条（重复 1 条）
  有幂等键: 副作用 3 条（重复 0 条）
```

- 没有幂等键时，每次执行生成一个新键（代码里用 `next(SEQ)` 模拟），重放就多了一条：3 步变成 4 条记录。
- 把键固定成 `task_id:step`，重放时 `INSERT IGNORE` 直接忽略，账本还是 3 条。

放到支付场景，这就是"恢复一次、扣两次款"。

幂等键的设计有两个要求：

**第一，键必须由业务语义决定，不能含随机量或时间戳。** `f"{task}:{step}"` 是好的，`f"{task}:{step}:{now()}"` 等于没有。

**第二，幂等要写在副作用发生的那一层。** 如果副作用是一次 HTTP 调用，幂等键要传给下游（`Idempotency-Key` 头），本地账本只能挡住自己的重复插入，挡不住下游已经收了两次请求。

还有一个更隐蔽的点：`INSERT IGNORE` 的"忽略"是静默的。如果你把幂等键写成时间戳，冲突时它不会报错，只会少一行——`/articles/langgraph-checkpoint` 里说的"重复扣款不会报错"，在数据库层同样成立。

## 并发控制：先查后改、FOR UPDATE 与条件更新

场景 4 让两个线程用栅栏同时抢同一个任务，跑 20 轮：

```text
  先查后改: 双抢成功 20/20
  SELECT FOR UPDATE: 双抢成功 0/20
  条件更新: 双抢成功 0/20
```

"先查后改"的代码看起来完全正确：先 `SELECT status`，如果是 `queued` 就 `UPDATE`。但它有两个独立的时刻，中间那 10ms 就是窗口期——在 InnoDB 默认的 `REPEATABLE-READ` 下，普通 `SELECT` 走的是快照读，不加锁，20 轮全部被双抢。

两种修法都有效，差别在代价：

| 做法 | 机制 | 代价 |
|---|---|---|
| `SELECT ... FOR UPDATE` | 当前读 + 行锁，第二个事务等锁 | 多一次往返，锁持有到提交 |
| `UPDATE ... WHERE status='queued'` | 单语句原子更新，看 `rowcount` | 最短，推荐 |

条件更新的写法：

```python
# 片段（依赖上文 tasks 表，不可独立运行）
cur = conn.execute("UPDATE tasks SET status='running' WHERE id=? AND status='queued'", (tid,))
if cur.rowcount != 1:
    return False        # 没抢到，别人先改了
```

数据库把"判断"和"修改"合成一个原子操作，只有一个人能拿到 `rowcount=1`。20 轮里 0 次双抢。

这个模式有三个必须注意的点：

- **必须检查 `rowcount`**，不能执行完就当成功。`rowcount=0` 说明状态已经被别人改过。
- **必须在同一个事务里**（本文单语句自动提交，本身就是原子的）。如果先 `UPDATE` 再 `SELECT` 判断，又回到了竞态。
- **`FOR UPDATE` 不要用在长事务里**。它持有行锁直到提交，事务里有慢调用时会把整张表的相关行都堵住。条件更新没有这个问题。

## 状态生命周期：TTL 与回源

场景 5 用真实 Redis 的过期语义演示"热状态过期"：

```text
  热读: 值=1 来源=cache 剩余ttl=2s
  过期后: 值=1 来源=db 一致=True
```

要点不是"缓存能过期"，而是**过期之后必须能回源**。三类状态的存活期应该分开设：

| 状态 | 存活期 | 过期后 |
|---|---|---|
| 对话历史 | 长期（如 90 天） | 归档或删除 |
| 任务记录 | 长期，终态归档 | 只读 |
| 执行快照 | 任务结束 + 7 天 | 直接删 |
| 热上下文缓存 | 5～30 分钟 | 从库重建 |

最常见的错误是**把 TTL 状态当唯一数据源**：会话上下文只放 Redis、不落库，Redis 一重启，用户的历史全没了。缓存可以丢，是因为它是副本；一旦它成了唯一副本，"可以丢"这个前提就不成立了。

## Redis 淘汰策略：无 TTL 的键也会消失

上一版本文只写了"`allkeys-lru` 有风险"。这次把它跑成了实测：

```text
  策略=allkeys-lru 上限=3145728
  写入 4000 个 1KB 键后 淘汰=2200 个, 无 TTL 的 sentinel 存活=False
```

把 `maxmemory` 设成 3MB、策略设成 `allkeys-lru`，先写一个**故意不设过期时间**的 `sentinel:no-ttl`，再灌 4000 个 1KB 的普通键。结果 2200 个键被淘汰，`sentinel` 也没了。

这条结论很重要，因为很多人的心智模型是"只有设了 TTL 的键才会过期"。**`allkeys-*` 前缀的策略会淘汰所有键，包括你认为"常驻"的键。** 想让常驻键不被淘汰，只有两个办法：

- 用 `volatile-lru`/`volatile-ttl`，只淘汰设了过期时间的键（但内存可能还是不够，写操作会报错）。
- 把常驻数据放进数据库，缓存只放可重建的副本。

## 从本文到生产：还差什么

这套代码能跑，但不等于能上线。三件事必须补：

**第一，连接与超时。** 每个线程都 `pymysql.connect()`，生产上要用连接池，并给 `connect_timeout`/`read_timeout` 明确的值。数据库慢查询会把线程池拖死。

**第二，主从延迟。** "写库 → 立刻从从库读快照"可能读到崩溃前的状态，表现为"恢复没生效"。恢复流程要么强制走主库读，要么在快照写入时带上版本号做校验。

**第三，多租户与清理。** 快照表会随任务数线性增长，必须有按 `thread_id` 的清理任务；多租户场景下，`thread_id` 还要带租户前缀，否则跨租户恢复查询会越权。

这三件事分别属于下一篇和它的邻居：状态清理与一致性归 `agent-reliability`，租户隔离与权限归 `agent-security`。

## 我踩的坑

**第一个坑：从 SQLite 直接搬 SQL 语法。** 上一版用 `INSERT OR REPLACE` 和 `ON CONFLICT ... DO UPDATE`，换成 MariaDB 后直接语法报错。MySQL 系的对应写法是 `ON DUPLICATE KEY UPDATE` 和 `INSERT IGNORE`。**同样的语义，三家数据库三种语法，迁移时最容易埋雷。**

**第二个坑：并发场景的任务 ID 复用了。** 三次 `race()` 都用 `task-20-{i}` 当主键，第二次跑直接撞 `Duplicate entry 'task-20-0' for key 'PRIMARY'`。SQLite 版用了 `INSERT OR REPLACE` 掩盖了这个问题。改成用函数名做前缀才干净——**测试数据的主键要带命名空间，否则第二轮就会污染第一轮。**

**第三个坑：Redis 命令行传空字符串。** 想关掉持久化，用了 `redis-server --save ""`，PowerShell 把空串吃掉了，Redis 直接报 `Not enough parameters available for --save`。改成写配置文件 `save ""` 才起来。

**第四个坑：`evicted_keys` 是累计值。** 第一次跑出"淘汰 4400 个"，其实包含了上一轮探针的 2200。改成先读一次基线再取差值，才得到稳定的 2200。

**第五个坑：TTL 打印位置错了。** 把 `r.ttl()` 写在"过期后那次读"之后，读到的是回填后的 60 秒，输出看起来像"键永不过期"。把取值挪到热读之后才正确——**测量代码的位置，和被测逻辑一样重要。**

## 常见坑

| 坑 | 后果 |
|---|---|
| 先写缓存后写库 | 崩溃丢一轮对话 |
| `running` 状态无法回退 | 进程崩后任务永久卡住 |
| 幂等键含时间戳/随机数 | 重复副作用，且不报错 |
| 先查后改抢任务 | InnoDB 下 20/20 被双抢 |
| 把 TTL 缓存当唯一数据源 | 重启即数据丢失 |
| `allkeys-lru` + 常驻键 | 内存吃紧时常驻键被淘汰 |
| 长事务里用 `FOR UPDATE` | 行锁拖垮并发 |

## 自测与实践

**自测题**

1. 场景 1 里崩溃瞬间"缓存=3、落库=2"，为什么重启后读到的是 2 而不是 3？如果反过来（先写库后写缓存）会怎样？
2. 场景 2 中"重复执行 1 次"是否可以通过更细的快照粒度消除？代价是什么？
3. 场景 4 里三种抢占方式中，为什么"先查后改"在 `REPEATABLE-READ` 下必然双抢，而 `FOR UPDATE` 不会？
4. 场景 6 里 `sentinel:no-ttl` 为什么会被淘汰？换成 `volatile-lru` 后会发生什么？

**实践任务**

1. 把 `conversations` 的写路径改成"先库后删缓存"，重复场景 1，验证崩溃点不再丢数据。
2. 给 `run_task` 加一个"快照写入失败"分支：副作用成功、快照抛异常，验证恢复后幂等键仍能挡住重复。
3. 把 `scenario_eviction` 的策略换成 `volatile-lru` 和 `noeviction`，各跑一次，记录键存活情况与写入报错行为。
4. 设计一张"恢复决策表"：给定 `tasks.status`、`checkpoints.step`、`attempts` 三个字段，列出每种组合下应该"继续、重试、放弃"中的哪一个，并写成函数。

下一篇继续治"失败"：`agent-security` 会讲权限与注入，`agent-reliability` 会讲重试、超时和一致性——本文的幂等键和条件更新，是那两篇的前置工具。
