---
title: "企业级 Multi-Agent 平台实战：架构整合与容器化部署"
slug: enterprise-multi-agent-platform
summary: "把前面五篇拼成一个能跑的平台：3 个 Agent Worker 各自独立进程，监督层按任务类型路由，12 个任务全成功、3 个降级；9 个任务串行 834ms、并发 278ms；杀掉 coder 后 6 个代码任务降级到 analyst 仍 100% 成功；draining 时在途任务跑完、新任务被 503 拒绝；最后给出 compose 与 Dockerfile——但要先说清：本机没有 Docker，容器一次都没启动过，只做了静态校验。"
difficulty: advanced
read_time: 22
tags: ["agent", "mlops"]
published: true
---

## 学习目标

读完本文并完成实践任务后，你应该能够：

1. 把一个多 Agent 系统拆成 API、监督、Worker、存储四层，并说清每层的验收标准。
2. 用独立进程实现多个 Agent Worker，通过健康检查与监督路由把任务分派到正确的 Agent。
3. 实测并行带来的吞吐收益，并解释为什么加速比不是 Worker 数。
4. 实现故障转移与优雅停止（draining），验证在途任务不丢、新任务被拒。
5. 读懂 compose 的四个服务、健康检查与依赖关系，并知道"没启动过容器"时哪些话不能说。

## 前置知识

这是 P3 的收尾，需要先读过：

- `/articles/enterprise-agent-architecture`：五层架构与服务边界
- `/articles/agent-state-persistence`：任务表与幂等
- `/articles/agent-security`：RBAC、租户隔离、审批
- `/articles/agent-reliability`：超时、重试、断路器
- `/articles/agent-observability`：指标、trace、日志
- `/articles/supervisor-agent`：Supervisor 模式的基本形态

## 平台目标：先说验收，再说架构

一个"企业级平台"最容易写成 PPT。所以先定验收标准，每一条都能跑：

| 能力 | 验收方式 |
|---|---|
| 多 Agent 独立部署 | 3 个进程各自监听端口、各自健康检查 |
| 任务正确路由 | 12 个任务按类型分发，未知类型降级 |
| 并行吞吐 | 同样 9 个任务，并发耗时显著低于串行 |
| 故障转移 | 杀掉一个 Worker，相关任务仍成功 |
| 优雅停止 | draining 期间在途完成、新任务 503 |
| 可部署 | compose 静态校验通过（容器未启动，见后文） |

## 总体架构

```text
client
  │ POST /task
  ▼
API 层（8000）── 鉴权 / 租户 / 限流
  │  写入 tasks 表（MySQL），投递队列（Redis）
  ▼
监督层（supervisor）── 按 task.type 选 Worker，健康不可用则降级
  ├──▶ researcher（8101）
  ├──▶ coder（8102）
  └──▶ analyst（8103）
        │
        ▼
      存储：MySQL（状态/快照/审计） + Redis（缓存/TTL）
```

四个服务，各有明确的数据与职责：

| 服务 | 职责 |
|---|---|
| api | 接入、鉴权、写任务、返回 task_id |
| supervisor | 路由、降级、重试入口 |
| worker | 执行单类任务，无状态可水平复制 |
| mysql / redis | 唯一数据源 / 可丢缓存 |

本文的实验把 api 与 supervisor 简化成驱动脚本，worker 是真实进程。被简化的是"接入层"，不是"多进程"这个核心——下面每个数字都来自三个独立进程。

## 核心实现

单文件、纯标准库（外加 PyYAML 校验 compose）。同一个文件既能当 Worker 被拉起，也能当驱动跑全部场景。

```python
"""企业级 Multi-Agent 平台：多进程 Worker / 监督路由 / 故障转移 / 优雅停止 / compose 静态校验.

验证环境: Python 3.12.2, 仅标准库 + PyYAML 6.0.2
说明: 本机没有 Docker, compose 只做静态校验(解析/端口唯一/healthcheck/依赖无环), 未启动任何容器.
用法: python platform_demo.py                     # 驱动全部场景
      python platform_demo.py --worker NAME PORT  # 被驱动脚本拉起的 Worker 进程
"""
import argparse
import json
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import yaml

PORTS = {"researcher": 8101, "coder": 8102, "analyst": 8103}
ROUTES = {"research": "researcher", "code": "coder", "analysis": "analyst"}
COST = {"research": 0.08, "code": 0.08, "analysis": 0.08, "slow": 0.4}
FALLBACK = "researcher"

STATE = {"name": "", "inflight": 0, "done": 0, "stopping": False, "server": None}
LOCK = threading.Lock()


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def _json(self, code, obj):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path == "/health":
            with LOCK:
                self._json(200, {"ok": not STATE["stopping"], "worker": STATE["name"],
                                 "inflight": STATE["inflight"], "done": STATE["done"]})
        else:
            self._json(404, {"error": "not found"})

    def do_POST(self):
        length = int(self.headers.get("Content-Length") or 0)
        payload = json.loads(self.rfile.read(length) or b"{}")
        if self.path == "/task":
            with LOCK:
                if STATE["stopping"]:
                    self._json(503, {"ok": False, "reason": "draining"})
                    return
                STATE["inflight"] += 1
            try:
                time.sleep(COST.get(payload.get("type"), 0.08))
                with LOCK:
                    STATE["done"] += 1
                self._json(200, {"ok": True, "worker": STATE["name"], "task": payload.get("id")})
            finally:
                with LOCK:
                    STATE["inflight"] -= 1
        elif self.path == "/shutdown":
            with LOCK:
                STATE["stopping"] = True
                inflight = STATE["inflight"]
            self._json(202, {"ok": True, "draining": inflight})

            def drain():
                while True:
                    with LOCK:
                        if STATE["inflight"] == 0:
                            break
                    time.sleep(0.02)
                STATE["server"].shutdown()

            threading.Thread(target=drain, daemon=True).start()
        else:
            self._json(404, {"error": "not found"})


def run_worker(name, port):
    STATE["name"] = name
    server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    server.daemon_threads = True
    STATE["server"] = server
    print(f"worker {name} listening {port}", flush=True)
    server.serve_forever()


def call(method, url, payload=None, timeout=3):
    data = json.dumps(payload).encode() if payload is not None else None
    req = urllib.request.Request(url, data=data, method=method,
                                 headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return resp.status, json.loads(resp.read() or b"{}")
    except urllib.error.HTTPError as exc:          # 4xx/5xx 也当正常响应读出来
        return exc.code, json.loads(exc.read() or b"{}")
    except Exception as exc:
        return 0, {"error": type(exc).__name__}


def health(name):
    code, body = call("GET", f"http://127.0.0.1:{PORTS[name]}/health", timeout=1)
    return code == 200 and body.get("ok", False)


def spawn(name):
    return subprocess.Popen([sys.executable, __file__, "--worker", name, str(PORTS[name])],
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def dispatch(task, alive):
    """监督路由：按任务类型选 Worker，不可用时降级到 FALLBACK。"""
    target = ROUTES.get(task["type"])
    degraded = False
    if target is None or not alive.get(target, False):
        target, degraded = FALLBACK, True
    code, body = call("POST", f"http://127.0.0.1:{PORTS[target]}/task", task)
    return code == 200 and body.get("ok"), degraded, target


def scenario_boot(procs):
    for name in PORTS:
        procs[name] = spawn(name)
    deadline = time.time() + 8
    while time.time() < deadline and not all(health(n) for n in PORTS):
        time.sleep(0.1)
    for name in PORTS:
        print(f"  {name}: port={PORTS[name]} health={health(name)}")


def scenario_routing():
    types = ["research", "code", "analysis"] * 3 + ["unknown"] * 3
    alive = {n: health(n) for n in PORTS}
    counts, degraded, ok = {}, 0, 0
    for i, t in enumerate(types):
        success, deg, target = dispatch({"id": f"t{i}", "type": t}, alive)
        counts[target] = counts.get(target, 0) + 1
        degraded += deg
        ok += success
    print(f"  12 个任务: 成功={ok}/12 降级={degraded} 分布={counts}")


def scenario_parallel():
    tasks = [{"id": f"p{i}", "type": t} for i, t in enumerate(["research", "code", "analysis"] * 3)]
    t0 = time.perf_counter()
    for task in tasks:
        dispatch(task, {n: True for n in PORTS})
    serial = (time.perf_counter() - t0) * 1000

    t0 = time.perf_counter()
    with ThreadPoolExecutor(max_workers=3) as pool:
        list(pool.map(lambda t: dispatch(t, {n: True for n in PORTS}), tasks))
    parallel = (time.perf_counter() - t0) * 1000
    print(f"  9 个任务: 串行={serial:.0f}ms 并发={parallel:.0f}ms 加速={serial / parallel:.1f}x")


def scenario_failover(procs):
    procs["coder"].terminate()
    procs["coder"].wait(timeout=5)
    alive = {"researcher": health("researcher"), "analyst": health("analyst"), "coder": False}
    ok = degraded = 0
    for i in range(6):
        success, deg, _ = dispatch({"id": f"f{i}", "type": "code"}, alive)
        ok += success
        degraded += deg
    print(f"  coder 下线: health(coder)={alive['coder']} 6 个代码任务 成功={ok}/6 降级={degraded}")


def scenario_graceful(procs):
    result = {}

    def slow_task():
        result["resp"] = call("POST", f"http://127.0.0.1:{PORTS['researcher']}/task",
                              {"id": "g1", "type": "slow"})

    t = threading.Thread(target=slow_task)
    t.start()
    time.sleep(0.05)
    code, body = call("POST", f"http://127.0.0.1:{PORTS['researcher']}/shutdown")
    code2, body2 = call("POST", f"http://127.0.0.1:{PORTS['researcher']}/task",
                        {"id": "g2", "type": "research"})
    t.join(timeout=5)
    exited = procs["researcher"].wait(timeout=3) is not None
    print(f"  优雅停止: 收到 202 且 draining={body.get('draining')}, "
          f"在途任务成功={result.get('resp', (0, {}))[0] == 200}, "
          f"新任务被拒={code2} 原因={body2.get('reason')}, 进程已退出={exited}")


COMPOSE = """
services:
  api:
    build: .
    ports: ["8000:8000"]
    depends_on: [mysql, redis, worker]
    healthcheck:
      test: ["CMD", "curl", "-f", "http://localhost:8000/api/health"]
      interval: 30s
      retries: 3
  worker:
    build: .
    command: python main.py --worker
    depends_on: [mysql, redis]
    healthcheck:
      test: ["CMD", "python", "-c", "import urllib.request;urllib.request.urlopen('http://localhost:8001/health')"]
      interval: 30s
      retries: 3
  mysql:
    image: mysql:8.4
    environment:
      MYSQL_ROOT_PASSWORD: example
    healthcheck:
      test: ["CMD", "mysqladmin", "ping", "-h", "localhost"]
      interval: 30s
      retries: 5
  redis:
    image: redis:7
    healthcheck:
      test: ["CMD", "redis-cli", "ping"]
      interval: 30s
      retries: 3
"""


def scenario_compose():
    spec = yaml.safe_load(COMPOSE)["services"]
    ports = [p.split(":")[0] for s in spec.values() for p in s.get("ports", [])]
    no_health = [n for n, s in spec.items() if "healthcheck" not in s]
    graph = {n: s.get("depends_on", []) for n, s in spec.items()}
    state, cyclic = {}, []

    def visit(node, stack):
        if state.get(node) == 1:
            cyclic.append(node)
            return
        if state.get(node) == 2:
            return
        state[node] = 1
        for dep in graph.get(node, []):
            visit(dep, stack + [node])
        state[node] = 2

    for node in graph:
        visit(node, [])
    print(f"  compose 静态校验: services={len(spec)} 端口={ports} 唯一={len(set(ports)) == len(ports)}")
    print(f"  缺 healthcheck={no_health or '无'} 依赖环={cyclic or '无'}（未启动容器：本机无 Docker）")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--worker")
    parser.add_argument("port", nargs="?", type=int)
    args = parser.parse_args()
    if args.worker:
        run_worker(args.worker, args.port)
        sys.exit(0)

    procs = {}
    try:
        print("=== 场景 1：多进程启动与健康检查 ===")
        scenario_boot(procs)

        print("\n=== 场景 2：监督路由与降级 ===")
        scenario_routing()

        print("\n=== 场景 3：串行 vs 并发 ===")
        scenario_parallel()

        print("\n=== 场景 4：Worker 故障转移 ===")
        scenario_failover(procs)

        print("\n=== 场景 5：优雅停止（draining）===")
        scenario_graceful(procs)

        print("\n=== 场景 6：compose 静态校验 ===")
        scenario_compose()
    finally:
        for name, p in procs.items():
            if p.poll() is None:
                p.kill()
```

## 实测输出

```text
=== 场景 1：多进程启动与健康检查 ===
  researcher: port=8101 health=True
  coder: port=8102 health=True
  analyst: port=8103 health=True

=== 场景 2：监督路由与降级 ===
  12 个任务: 成功=12/12 降级=3 分布={'researcher': 6, 'coder': 3, 'analyst': 3}

=== 场景 3：串行 vs 并发 ===
  9 个任务: 串行=834ms 并发=278ms 加速=3.0x

=== 场景 4：Worker 故障转移 ===
  coder 下线: health(coder)=False 6 个代码任务 成功=6/6 降级=6

=== 场景 5：优雅停止（draining）===
  优雅停止: 收到 202 且 draining=1, 在途任务成功=True, 新任务被拒=503 原因=draining, 进程已退出=True

=== 场景 6：compose 静态校验 ===
  compose 静态校验: services=4 端口=['8000'] 唯一=True
  缺 healthcheck=无 依赖环=无（未启动容器：本机无 Docker）
```

时间类数字波动在 ±30ms，与机器负载有关；结构性结论（成功数、降级数、状态码）稳定。

## 监督路由：任务怎么找到对的 Agent

场景 2 的 12 个任务里有 3 个类型是 `unknown`：

```text
  12 个任务: 成功=12/12 降级=3 分布={'researcher': 6, 'coder': 3, 'analyst': 3}
```

分布说明了三件事：

- **明确类型按表路由**：3 个 research、3 个 code、3 个 analysis 各归各位。
- **未知类型不报错，走兜底**：3 个 `unknown` 全部落到 `researcher`，任务没失败。
- **降级是显式的**：返回值里有 `degraded=True`，可以打指标、可以告警，而不是悄悄换了人。

第三点最容易被忽略。路由"静默兜底"在演示里很方便，在生产里是事故来源：用户以为是 coder 干的，实际是 researcher 用通用能力猜的，结果质量下降却查不到原因。

路由表还有两个工程约束：

- **路由键要稳定**：`task.type` 是枚举，不能让模型自由生成任意字符串。
- **兜底要有上限**：兜底 Worker 也有并发上限，否则所有未知任务涌向它，会把一个 Agent 打死。

## 并行与吞吐：加速比不是 Worker 数

```text
  9 个任务: 串行=834ms 并发=278ms 加速=3.0x
```

3 个 Worker、9 个任务，理论加速上限 3x，实测 3.0x——已经到顶。这组数字的解读要点：

- **加速比的上限是 min(Worker 数, 任务数/单 Worker 串行队列长度)**。9 个任务分给 3 个 Worker，正好每个 3 个，才可能跑满。
- **单任务耗时 80ms 里有多少是等待**。这里 80ms 全是 `sleep`，属于纯等待型任务，并行收益最大；如果任务是 CPU 密集，加进程只会抢核。
- **并发度受下游约束**。真实的 Agent 任务下游是模型 API，通常有并发配额，Worker 加多了只会排队或 429。

所以"扩容"不能只看自己起了几个 Worker，要看**下游允许多少并发**。这也是第 34 篇断路器要按下游分桶的原因。

## 故障转移：Worker 下线之后

场景 4 直接 `terminate()` 掉 coder：

```text
  coder 下线: health(coder)=False 6 个代码任务 成功=6/6 降级=6
```

6 个代码任务全部成功，代价是全部降级到 researcher。三个要点：

- **故障检测靠健康检查，不靠异常**。进程被 kill 时连接会直接断，调用方看到的是连接错误；健康检查把"能不能用"变成一个显式状态。
- **降级不是免费的**。researcher 用通用能力处理代码任务，成功率可能下降——本文的 Worker 是模拟的，所以 6/6；真实系统要在指标里区分"正常成功"和"降级成功"。
- **降级要有次数上限**。连续降级说明主 Worker 真的挂了，这时候正确的动作是告警 + 扩容，而不是让所有流量压到兜底。

再进一步就是自动恢复：健康检查连续失败 → 重启容器 / 摘除实例 / 触发扩容。这部分属于编排平台（K8s、Nomad），compose 只能做到 `restart: unless-stopped`。

## 优雅停止：draining 的语义

场景 5 是全文最值得抄走的一段：

```text
  优雅停止: 收到 202 且 draining=1, 在途任务成功=True, 新任务被拒=503 原因=draining, 进程已退出=True
```

四个动作对应四个语义：

| 动作 | 含义 |
|---|---|
| 立即返回 202 | 停止是异步的，不要阻塞调用方 |
| 标记 `stopping` | 新任务一律 503，不再接活 |
| 等在途任务归零 | 已接的任务必须跑完 |
| 归零后 shutdown | 真正退出进程 |

顺序不能颠倒。先等再拒，新任务会在等待期涌进来，永远等不完；先拒不等，在途任务被硬砍，用户看到的是"处理到一半消失"。

生产上还有两个补充：

- **给 draining 设上限**（比如 30 秒），超时就强杀，否则一个卡死的任务会让实例永远退不出去。
- **注册中心要先摘流量**，再发停止信号。本文是驱动直接调用，真实环境要经过负载均衡。

## 任务持久化与审批：接到平台上

前面几篇的机制在这里各就各位：

- **任务表**（第 32 篇）：`status`/`attempts`/`step`/`next_run_at`，决定"该不该跑、什么时候再跑"。
- **幂等键**：`task_id:step`，保证降级重跑不会重复副作用。
- **审批单**（第 33 篇）：`send_email` 这类操作先写 `waiting_approval`，审批通过才进队列，超时自动拒绝。
- **审计链**：每次路由与拒绝都落一条，出问题能还原"谁在什么时候调了哪个 Agent"。

它们在平台里的位置很明确：**Worker 只管执行，状态只在 MySQL**。Worker 挂掉重启后，靠任务表恢复，不靠内存里的任何东西——这也是 Worker 必须无状态的原因。

## 权限与租户：别让 Worker 变成后门

平台层面的权限有两层：

- **入口层**：API 从 token 解析 `tenant_id` 与角色，任务落库时带上，Worker 无权改写（第 33 篇的"覆盖而非校验"）。
- **工具层**：每次工具调用再过一遍 RBAC 与租户过滤，因为 Worker 可能被降级到别的 Agent，能力集合会变。

常见漏洞是只做入口层：任务在库里带着 tenant，但 Worker 调工具时用"服务账号"读全量数据，租户隔离就形同虚设。

## 日志与 Tracing：平台级串联

平台里有三个进程，日志天然是散的。串联靠两件事：

- **trace_id 从入口生成**，写进任务表，Worker 执行时带上；跨进程传递用 HTTP header。
- **每个 span 带 worker 名与 task_id**，这样"某个任务慢在哪"和"某个 Worker 整体慢"可以分开看。

第 35 篇的指标在这里要补一列维度：`worker`。没有这个维度，降级流量和正常流量会混在一起，p95 突然变好也可能只是"代码任务都被降级到快路径了"。

## Docker 部署：能做与不能做

先说清边界：**本机没有 Docker（也没有可用的镜像源），本文的容器一次都没启动过。** 下面的 compose 只做了静态校验：YAML 可解析、服务数、端口唯一、每个服务有 healthcheck、依赖无环（场景 6）。这四条能证明"文件结构没写错"，不能证明"能起来"。

```yaml
services:
  api:
    build: .
    ports: ["8000:8000"]
    depends_on: [mysql, redis, worker]
    healthcheck:
      test: ["CMD", "curl", "-f", "http://localhost:8000/api/health"]
      interval: 30s
      retries: 3
  worker:
    build: .
    command: python main.py --worker
    depends_on: [mysql, redis]
    healthcheck:
      test: ["CMD", "python", "-c", "import urllib.request;urllib.request.urlopen('http://localhost:8001/health')"]
      interval: 30s
      retries: 3
  mysql:
    image: mysql:8.4
    environment:
      MYSQL_ROOT_PASSWORD: example
    healthcheck:
      test: ["CMD", "mysqladmin", "ping", "-h", "localhost"]
      interval: 30s
      retries: 5
  redis:
    image: redis:7
    healthcheck:
      test: ["CMD", "redis-cli", "ping"]
      interval: 30s
      retries: 3
```

配套的 `Dockerfile` 与 `.env.example`（同样未构建验证）：

```dockerfile
FROM python:3.12-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY . .
EXPOSE 8000
CMD ["python", "main.py"]
```

```bash
# .env.example（复制为 .env 后填入真实值）
MYSQL_HOST=mysql
MYSQL_PORT=3306
MYSQL_USER=agent
MYSQL_PASSWORD=change-me
REDIS_URL=redis://redis:6379/0
MODEL_API_KEY=sk-replace-me
```

三个 deploy 层面的坑，写在这里比踩在线上好：

- **`depends_on` 不等于"等服务就绪"**。它只管启动顺序，MySQL 起来但还没准备好接受连接时，api 照样会挂。所以每个服务都要有 `healthcheck` + 应用侧重试。
- **Worker 不要映射端口到宿主机**，只走内网。本文只暴露 `8000`，这也是静态校验里 `端口=['8000']` 的原因——它只检查了对外暴露的端口。
- **密钥不进镜像**。用环境变量或 secret，别 `COPY .env`。

真正上线前必须补的验证清单：容器能否构建、健康检查是否真的返回 200、MySQL 初始化脚本是否执行、Worker 重启后能否从任务表恢复、trace 在跨容器后是否还能串起来。

## 测试与验收清单

| 层 | 验收 |
|---|---|
| 单元 | 路由表、draining 状态机、幂等键 |
| 集成 | 12 个任务全成功、3 个降级 |
| 故障 | 杀 Worker 后任务不丢（本文已验证） |
| 性能 | 9 任务串行 vs 并发基线（本文已验证） |
| 部署 | compose 起服务、健康检查通过（**未验证**） |

"未验证"这一格必须留着。把没跑过的东西写成"已支持"，是这类实战文章最坏的示范。

## 性能与成本：只报实测

本文实测的只有本地单机、模拟任务：

- 9 个任务：串行 834ms、并发 278ms、加速 3.0x（3 Worker）。
- 单任务固定 80ms 的纯等待，属于并行收益最好的情况。
- 未测真实模型延迟与 token 成本——本机没有 API Key，也不该编造。

要得到成本数字，方法是固定的：用第 35 篇的 token 指标（输入/输出分开）乘以你所用模型的当前价格，再除以任务数。**没有这一步，任何"每任务成本 X 元"都是假的。**

性能分析同理：先看 span，再决定优化哪一段。第 35 篇的追踪树已经证明过，`llm 52ms` 占了 70% 的时间，优化检索的天花板只有 16ms。

## 我踩的坑

**第一个坑：用 urllib 调 503 端点，"拒绝"被当成网络错误。** 优雅停止的验证里，新任务本该返回 503，但输出是"新任务被拒=0 原因=None"——因为 `urllib.request.urlopen` 遇到 4xx/5xx 直接抛 `HTTPError`，被我的 `except Exception` 吞成了一个"连接失败"。必须显式捕获 `HTTPError` 并读它的 body。**如果只看"有没有异常"，你会把正常的业务拒绝当成故障，反之亦然。**

**第二个坑：compose 的"端口唯一"检查几乎是空检查。** 校验输出 `端口=['8000']`——因为只有 api 映射了宿主机端口，其余服务都在内网。一个只有单个端口的唯一性检查，永远返回 True。**静态校验要诚实标注它没覆盖什么，否则"通过"会给人虚假的安全感。**

**第三个坑：想写"已验证 Docker 部署"。** 本机没有 Docker，镜像源也拉不动。第一版大纲里写了"docker compose up 验收通过"，写到一半意识到这是编的，改成静态校验 + 明确写"容器未启动"。**文章里最贵的不是代码，是"已验证"这三个字的可信度。**

## 常见坑

| 坑 | 后果 |
|---|---|
| 未知任务静默兜底 | 质量下降但查不到来源 |
| 停止时先拒后等 | 在途任务被硬砍 |
| 停止时只等不拒 | 永远退不出去 |
| Worker 映射到宿主机端口 | 绕过网关，暴露内部接口 |
| 只做入口层租户隔离 | Worker 读全量数据 |
| 把没跑过的部署写成已验证 | 读者照着做直接踩坑 |

## 自测与实践

**自测题**

1. 场景 2 里 3 个 `unknown` 任务被降级到 researcher，为什么要在返回值里显式标记 `degraded`？
2. 场景 3 的加速是 3.0x，如果任务数是 40 而不是 9，加速会更高还是更低？为什么？
3. 场景 5 中"先返回 202、再等在途归零"的顺序为什么不能反？
4. 为什么"compose 静态校验通过"不能等同于"可以部署"？

**实践任务**

1. 给 `dispatch` 加"最多降级 2 次"的限制，超过就返回 503，验证第 3 个降级任务被拒。
2. 把 `scenario_graceful` 改成等 30 秒超时强杀，注入一个 60 秒的慢任务，验证进程在 30 秒后退出。
3. 给平台加一条真实持久化：Worker 从 MariaDB 任务表取任务（复用第 32 篇的表结构），杀掉 Worker 后重启，验证任务被重新拾取。
4. 如果你有 Docker 环境：补全 `Dockerfile` 与初始化 SQL，把本文的"未验证"逐项跑成"已验证"，并把真实耗时写回来。

P3 到这里结束。回看这条线：第 31 篇定边界，32 篇治状态，33 篇防越权，34 篇扛失败，35 篇让它可见，36 篇把它们装进一个能跑、能停、能降级的平台。真正决定能不能上生产的，不是任何单篇里的代码，而是**每一层都愿意为下一层留好接口和状态**。
