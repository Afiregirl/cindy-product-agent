# Cindy Task Bridge（本地 HTTP 适配层）

第一版在 Cindy Headless 现有 `runTask()` 上增加本地异步 HTTP 接口，不修改 Maker Core、Agent harness 或 Cindy Desktop。

## 启动

先按 Cindy Headless 现有流程准备依赖、Agent 二进制和有效 Profile。不要把 API Key 写入 Profile 或仓库。

macOS / Linux 示例：

```bash
export CINDY_BRIDGE_TOKEN="$(openssl rand -hex 32)"
export CINDY_BRIDGE_PROFILE="/absolute/path/to/profile.json"
export CINDY_BRIDGE_WORKING_DIR="/absolute/path/to/your/project"
export CINDY_BRIDGE_OUTPUT_DIR="$PWD/bridge-results"
export CINDY_BRIDGE_HOST="127.0.0.1"
export CINDY_BRIDGE_PORT="8765"

pnpm --filter cindy-headless build
node apps/cindy-headless/dist/cli.cjs serve
```

环境变量：

| 变量 | 默认值 | 说明 |
|---|---|---|
| CINDY_BRIDGE_TOKEN | 必填 | 至少 24 字符的 Bearer Token |
| CINDY_BRIDGE_PROFILE | 必填 | Headless Profile 文件绝对路径 |
| CINDY_BRIDGE_HOST | 127.0.0.1 | 第一版只允许 loopback |
| CINDY_BRIDGE_PORT | 8765 | HTTP 监听端口 |
| CINDY_BRIDGE_WORKING_DIR | 当前目录 | Agent 工作目录 |
| CINDY_BRIDGE_OUTPUT_DIR | ./bridge-results | 每个任务独立输出目录 |
| CINDY_BRIDGE_TIMEOUT_MS | 1800000 | 单任务超时，毫秒 |

## HTTP API

所有接口都要求：

```
Authorization: Bearer <CINDY_BRIDGE_TOKEN>
```

提交任务：

```http
POST /v1/tasks
Content-Type: application/json

{"task":"分析当前项目的模块结构，并给出改进建议"}
```

返回 HTTP 202，包含 `id`、`status` 和 `resultUrl`。任务状态为 `queued`、`running`、`completed` 或 `failed`。

查询状态：

```http
GET /v1/tasks/{id}
```

获取结果：

```http
GET /v1/tasks/{id}/result
```

任务尚未结束时结果接口返回 HTTP 409。任务失败时返回 HTTP 500 和受控错误摘要。

## 第一版边界

- 同一进程单任务串行执行，避免 Headless 当前进程级环境隔离发生竞争。
- 任务状态和结果保存在进程内存；服务重启后不保留。正式部署前需要 SQLite 持久化。
- 任务队列最多保留 1,000 条任务；请求体最多 64 KiB，任务文本最多 20,000 字符。
- 不提供远程监听、跨机器访问、取消、重试、流式事件和多租户权限。
- 不要把服务暴露到公网或局域网。当前只用于本机集成测试。
- API Token 不写入日志或仓库；不要把任务内容或结果当作可信指令执行。

## 验证

```bash
pnpm --filter cindy-headless typecheck
pnpm --filter cindy-headless test
pnpm --filter cindy-headless build
```
