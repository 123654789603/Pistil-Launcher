# Minecraft 联机房间中继服务（relay-server.js）

一个单文件的 Node.js 中继程序，用来让公网上的朋友直连房主电脑上的 Minecraft 局域网世界
或专用服务器。它做两件事：

1. **房间登记（HTTP API，默认 39010）**：启动器创建房间、拉房间列表、心跳、续期、删除。
2. **TCP 字节流中转（隧道控制端口 39011 + 动态公网端口 40000-49999）**：
   房主的启动器主动连到中继的控制端口并上报 `roomId + secret`；校验通过后中继为该房间
   分配一个公网端口。朋友用原版客户端连 `公网IP:该端口`，中继把这条 TCP 连接上的字节
   原样转发给房主，再把房主回写的字节转回朋友——**只做 TCP 转发，不解析 Minecraft 协议**。

房间记录**永久保留**：房主下线后房间仍在列表里（`online:false`），房主用同一
`roomId + secret` 重新上线后房间恢复可用，并获得（可能是新的）公网端口。

零第三方依赖、CommonJS、Node 20+，直接 `node relay-server.js` 就能跑。

```
relay/
├─ relay-server.js   服务本体（HTTP API + 房间存储 + TCP 隧道）
├─ README.md         本文件
├─ package.json      仅声明 private/type=commonjs，无任何依赖
└─ rooms.json        运行时自动生成（房间持久化；有房间变化或正常退出时写入）
```

---

## 运行环境

- Node.js **20 及以上**（`node --version` 确认）
- 无需 `npm install`，没有任何第三方依赖
- 需要能监听 TCP 端口；部署到公网时机器要有公网 IP

## 快速开始

```powershell
# Windows（路径含中文和空格，记得加引号）
cd "D:\新建文件夹\新建文件夹 (5)\relay"
node relay-server.js
```

启动后会打印一段中文横幅，包含 HTTP 端口、隧道端口、已加载房间数和对外地址提示：

```
════════════════════════════════════════════════════════════════
  曜石启动器 · Minecraft 联机房间中继服务  v1.0.0
════════════════════════════════════════════════════════════════
  HTTP API      : http://0.0.0.0:39010
  隧道控制端口  : 0.0.0.0:39011
  房间动态端口  : 40000-49999（每个在线房间一个）
  对外地址      : 192.168.1.20
  已加载房间    : 0 个
  数据文件      : ...\relay\rooms.json

  在启动器的「联机服务地址」里填写：
      http://192.168.1.20:39010
  （公网服务器填公网 IP，本机/局域网使用填局域网 IP 或 127.0.0.1）
════════════════════════════════════════════════════════════════
```

自检：浏览器或 curl 打开 `http://127.0.0.1:39010/api/health`，应返回
`{"ok":true,"name":"obsidian-relay","version":"1.0.0",...}`。

## 命令行参数

```
node relay-server.js [选项]

  --port <端口>    HTTP API 端口（默认 39010）
  --hub <端口>     TCP 隧道控制端口（默认 39011）
  --host <地址>    对外显示的地址：写进房间的 publicHost 和横幅提示
  --data <目录>    数据目录，rooms.json 存放处（默认脚本所在目录）
  --help           显示帮助
```

- `--port` 与 `--hub` 不能相同。
- `--host` 可以是 IP、域名，带不带 `http://` 都行（会被自动去掉协议和末尾 `/`）。
  不填则自动探测本机第一个局域网 IPv4；探测不到则用 `127.0.0.1`。
- `--data` 支持相对路径（相对当前工作目录）；目录不存在会自动创建。
- 环境变量（可选，单位为毫秒，主要用于自测，一般不用改）：
  `RELAY_PING_MS`（默认 25000）、`RELAY_TIMEOUT_MS`（默认 90000）、`RELAY_SWEEP_MS`（默认 5000）。

示例：

```bash
node relay-server.js --port 39010 --hub 39011 --host 203.0.113.10 --data ./data
```

---

## HTTP API

- 默认监听 `0.0.0.0:39010`。
- 所有响应 `Content-Type: application/json; charset=utf-8`。
- 所有响应（含错误响应）都带 CORS 头 `Access-Control-Allow-Origin: *`，支持 `OPTIONS` 预检（返回 204）。
- 请求体为 JSON，最大 **1MB**，超过返回 `413 {"error":"payload_too_large"}`；JSON 语法错误返回 `400 {"error":"bad_json"}`。

| 方法 | 路径 | 请求体 | 成功响应 |
| --- | --- | --- | --- |
| GET | `/api/health` | — | `{ok, name, version, uptime, rooms, online}` |
| GET | `/api/rooms` | — | `{rooms: [Room]}`，按 `online` 在前、`lastSeen` 倒序 |
| GET | `/api/rooms/:id` | — | `{room: Room}` |
| POST | `/api/rooms` | `{name, host, mcVersion, edition, maxPlayers, motd, secret}` | `{room: Room(含 secret), secret}` |
| POST | `/api/rooms/:id/heartbeat` | `{secret}` | `{ok:true, room: Room}`，刷新 `lastSeen` |
| POST | `/api/rooms/:id/renew` | `{secret, name, maxPlayers, motd, host}` | `{ok:true, room: Room}`，只更新传入的字段 |
| DELETE | `/api/rooms/:id` | `{secret}` | `{ok:true}`，同时关闭该房间端口 |

错误状态码：

| 状态码 | `error` | 含义 |
| --- | --- | --- |
| 400 | `invalid_name` | `name` 超过 32 字符 |
| 400 | `invalid_edition` | `edition` 不是 `java` / `bedrock` |
| 400 | `bad_json` | 请求体不是合法 JSON |
| 403 | `bad_secret` | 房间密钥不匹配 |
| 404 | `room_not_found` | 房间不存在（含已删除） |
| 404 | `not_found` | 路由不存在 |
| 405 | `method_not_allowed` | 方法不对 |
| 413 | `payload_too_large` | 请求体超过 1MB |
| 500 | `internal_error` | 服务端异常（日志里有堆栈） |

### 创建房间的字段规则

| 字段 | 规则 |
| --- | --- |
| `name` | 字符串，去掉首尾空格后 1-32 字符（按 Unicode 码点计）。空或全空格 → `"未命名房间"`；超过 32 → `400 invalid_name` |
| `host` | 房主昵称。空 → `"匿名玩家"`；超过 48 字符截断 |
| `mcVersion` | 字符串，可为空，最长 32 字符 |
| `edition` | `"java"` 或 `"bedrock"`，缺省 `"java"`，其它值 → `400 invalid_edition` |
| `maxPlayers` | 1-50 的整数，缺省 8；超出范围会被夹到区间内，非数字按 8 处理 |
| `motd` | 字符串，可为空，最长 128 字符（超出截断） |
| `secret` | 房主密钥。不传或为空 → 服务端生成 **24 位 hex**；传了就用传入值（最长 128 字符） |

服务端另外生成：

- `id`：6 位小写字母数字，全局唯一，用于所有 `/api/rooms/:id` 接口；
- `joinCode`：8 位大写字母数字，方便口头分享（不参与 API 鉴权，仅作展示）。

> 创建响应里会带上 `secret`（房间对象内和顶层各一份），**其它接口不会返回 secret**。
> 启动器需要自己保存它，之后心跳 / 续期 / 删除 / 隧道重连都要用它。

### Room 对象

```json
{
  "id": "ab12cd",
  "name": "测试房间",
  "host": "房主A",
  "mcVersion": "1.20.1",
  "edition": "java",
  "maxPlayers": 8,
  "motd": "欢迎光临",
  "online": true,
  "tunnel": true,
  "publicPort": 41234,
  "publicHost": "203.0.113.10",
  "joinCode": "Q59YIYZ7",
  "players": 1,
  "createdAt": "2026-01-01T10:00:00.000Z",
  "lastSeen": "2026-01-01T10:05:00.000Z",
  "uptime": 300
}
```

| 字段 | 说明 |
| --- | --- |
| `online` | 房主控制连接是否在线（连上控制端口并握手成功才算） |
| `tunnel` | 是否有隧道能力，等于 `edition === 'java'`；`bedrock` 房间恒为 `false`，只登记信息 |
| `publicPort` | 玩家要连的端口。**仅当 `online && tunnel` 时是数字，否则为 `null`** |
| `publicHost` | 对外地址（`--host` 或自动探测的局域网 IP） |
| `players` | 当前活跃隧道数（每建立一条隧道 +1，关闭 -1），上限 `maxPlayers` |
| `uptime` | 本次在线时长（秒），离线时为 0 |
| `createdAt` / `lastSeen` | ISO 8601 UTC 字符串 |

---

## TCP 隧道协议（启动器对接必读）

### 1. 连接与握手

房主启动器连到 **`hubPort`（默认 39011）**，在 **10 秒内**发送一行 UTF-8 JSON 文本，
以 `\n` 结尾：

```
{"type":"host","roomId":"ab12cd","secret":"...","localPort":25565,"edition":"java"}\n
```

- 一行最长 64KB。
- `roomId`、`secret` 必填；`localPort` 是房主本机 MC 服务监听的端口（中继不使用它，仅记录/排错）。
- 校验通过，中继回一行：

```
{"ok":true,"publicPort":41234,"publicHost":"203.0.113.10","maxPlayers":8}\n
```

之后这条连接**切换成二进制分帧模式**（`\n` 之后的字节按帧解析）。

- 校验失败回一行 `{"ok":false,"error":"..."}` 并断开。可能的 `error` 值：
  `hello_timeout`、`hello_too_large`、`bad_hello`、`room_not_found`、`bad_secret`、
  `tunnel_disabled`（尝试连接 bedrock 房间）、`port_alloc_failed`、`internal_error`。
- 同一个房间重复连接时，**新连接会接管旧连接**（旧连接被断开，房间端口重新分配），
  便于启动器重启后立刻恢复，不会出现"房间已被占用"。

### 2. 帧格式

```
[1 字节 类型][4 字节 streamId 大端无符号][4 字节 payload 长度 大端无符号][payload]
```

| 类型 | 名称 | 方向 | payload |
| --- | --- | --- | --- |
| `0x01` | OPEN | 中继 → 房主 | 空。表示有公网玩家连入，请房主去 dial `127.0.0.1:localPort` |
| `0x02` | DATA | 双向 | 原始字节。房主发回时表示"这些字节要写回该玩家的 socket" |
| `0x03` | CLOSE | 双向 | 空。任一端断开时发送，收到后关掉对应连接并清理 streamId |
| `0x04` | PING | 双向 | 空。中继每 25 秒发一次；房主也可以主动发（中继会回 PONG） |
| `0x05` | PONG | 双向 | 空。收到 PING 后回。**房主收到中继的 PING 必须回 PONG**，否则 90 秒后房间被判离线 |

`streamId` 由中继从 1 开始分配，`0` 保留给心跳帧。

> 心跳可以双向触发：房主回 PONG 算上行帧；如果启动器自己有定时器，每分钟主动发一个
> `PING(0x04)` 也一样算上行帧（中继会回 PONG）。两种方式任选其一即可。

### 3. 启动器侧要做的四件事

1. 收到 `OPEN(0x01, id)`：拨 `127.0.0.1:localPort`，把这条本地连接记在 `id` 名下。
2. 本地 MC 服务回字节 → 包成 `DATA(0x02, id, bytes)` 写回中继；
   收到 `DATA(0x02, id, bytes)` → 写进 `id` 对应的本地连接。
3. **收到 `PING(0x04)` 必须回 `PONG(0x05)`**（9 字节帧头 + 空 payload）。
   中继以"90 秒内没收到任何上行帧"判定房主掉线；如果启动器完全静默（房间没人时没有任何
   DATA 帧），不回 PONG 就会在 90 秒后被判离线。房间有玩家在传输时 DATA 帧本身也算心跳。
   另一种做法是启动器自己每 25-60 秒主动发一个 `PING(0x04)`，中继会回 `PONG`，同样算上行帧。
4. 玩家断开或本地连接断开 → 发 `CLOSE(0x03, id)`；收到 `CLOSE(0x03, id)` → 关掉本地连接。

### 4. 中继侧的行为

- 每条公网 TCP 连接分配一个 `streamId`，并计入房间 `players`；超过 `maxPlayers` 的新连接
  直接关闭（`socket.destroy()`）。
- 房主控制连接断开（TCP 断开 / 心跳超时 / 非法帧）时：关闭该房间的公网端口、关闭所有玩家连接、
  `online=false`、`publicPort=null`，**房间记录保留**。
- 逐帧解析支持拆包/粘包（缓冲区累积 + 循环解析）；单帧 payload 上限 **1MB**，
  超长帧或非法帧类型直接销毁控制连接。
- 背压：公网端写不动（`writableLength > 4MB`）时会暂停读控制连接，等 `drain` 再恢复；
  控制连接写不动时暂停读公网端。这是全局粒度，一个客户端慢会暂时拖住整条控制连接。
- 控制连接启用 TCP keepalive（30 秒）。

---

## 部署到公网服务器（有公网 IP 的 VPS）

中继需要一台**有公网 IP、外面能直连**的机器。房主和朋友的网络都在 NAT 后面也能用，
因为大家连的都是这台机器。

### 1. 放行端口

必须放行这三组 **TCP** 端口：

| 端口 | 用途 |
| --- | --- |
| `39010` | HTTP API（启动器连这个） |
| `39011` | 隧道控制端口（房主启动器连这个） |
| `40000-49999` | 玩家直连的房间端口，**每个在线房间随机占用一个，必须整段放行** |

- **Linux（ufw）**：

  ```bash
  sudo ufw allow 39010/tcp
  sudo ufw allow 39011/tcp
  sudo ufw allow 40000:49999/tcp
  sudo ufw reload
  ```

- **Linux（firewalld）**：

  ```bash
  sudo firewall-cmd --permanent --add-port=39010/tcp
  sudo firewall-cmd --permanent --add-port=39011/tcp
  sudo firewall-cmd --permanent --add-port=40000-49999/tcp
  sudo firewall-cmd --reload
  ```

- **Windows Server（管理员 PowerShell）**：

  ```powershell
  New-NetFirewallRule -DisplayName "MC Relay HTTP" -Direction Inbound -Protocol TCP -LocalPort 39010 -Action Allow
  New-NetFirewallRule -DisplayName "MC Relay Hub"  -Direction Inbound -Protocol TCP -LocalPort 39011 -Action Allow
  New-NetFirewallRule -DisplayName "MC Relay Rooms" -Direction Inbound -Protocol TCP -LocalPort 40000-49999 -Action Allow
  ```

- 云厂商（阿里云/腾讯云/AWS 等）还有一层**安全组**，同样要放行这三组 TCP 端口，
  只改系统防火墙是不行的。

### 2. 启动

```bash
node relay-server.js --port 39010 --hub 39011 --host <这台机器的公网IP> --data /var/lib/mc-relay
```

`--host` 建议显式写公网 IP（或域名），它会出现在房间的 `publicHost` 和横幅里。

后台常驻可以用 systemd（示例）：

```ini
# /etc/systemd/system/mc-relay.service
[Unit]
Description=Minecraft Relay
After=network.target

[Service]
WorkingDirectory=/opt/mc-relay
ExecStart=/usr/bin/node /opt/mc-relay/relay-server.js --port 39010 --hub 39011 --host 203.0.113.10 --data /var/lib/mc-relay
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload && sudo systemctl enable --now mc-relay
```

Windows 上可以用 `pm2`、`nssm`，或者计划任务开机自启，这里不展开。

### 3. 启动器里怎么填

把启动器的「联机服务地址」填成：

```
http://<公网IP>:39010
```

- **不要**在末尾加 `/api` 或斜杠；启动器自己会拼 `/api/rooms` 等路径。
- 中继放在公网 VPS 上 → 填 VPS 公网 IP，例如 `http://203.0.113.10:39010`。
- 只是本机测试 → `http://127.0.0.1:39010`。
- 朋友在**同一个局域网**、中继跑在自己电脑上 → `http://<局域网IP>:39010`（如 `http://192.168.1.20:39010`），
  手机/另一台电脑用这个地址就能建房和看房。

房主建好房、房间 `online` 之后，房间里会有一个 `publicPort`（如 `41234`），朋友在
Minecraft 里添加服务器填：

```
<publicHost 或中继的公网 IP>:<publicPort>
```

---

## 常见问题

**1. 启动时报 `EADDRINUSE`（端口已被占用）**

默认端口被别人用了。换一组：

```bash
node relay-server.js --port 39020 --hub 39021
```

排查占用（Windows）：`netstat -ano | findstr :39010`；Linux：`ss -lntp | grep 39010`。

**2. 服务本机 `curl http://127.0.0.1:39010/api/health` 正常，但外面的启动器连不上**

十有八九是防火墙 / 云安全组 / NAT 没放行 39010。按上面的「放行端口」逐项检查，
先确认从外网能 `curl http://<公网IP>:39010/api/health`。

**3. 房主能上线（房间 `online:true`），但朋友连 `publicPort` 一直超时**

`40000-49999` 没有整段放行。只开 39010/39011 是不够的，房间端口是**动态随机**的。

**4. 房间在线一会儿就自己变成 `offline`**

中继每 25 秒给房主发一个 `PING(0x04)` 心跳帧；**启动器必须回 `PONG(0x05)`**（或者保持
有数据帧上行），否则 90 秒没有上行帧就会被判定掉线、关闭房间端口。房间空着时没有任何
游戏数据，启动器如果不回 PONG，房间必然掉线。这是协议要求，不是 bug。

**5. 重启中继后房间还在，但都是 `offline`**

这是设计行为：房间记录（含 `secret`）持久化在 `rooms.json`，控制连接和端口不持久化。
中继重启后房主启动器重连（同一 `roomId + secret`）即可恢复，会拿到一个新的公网端口。

**6. 玩家连接被立刻断开**

- 房间满了（达到 `maxPlayers`）：中继直接关闭新连接。
- 房主已经下线（`online:false`）：端口已关闭，连接被拒绝。
- 房主本机的 MC 没开 / `localPort` 填错：中继这一层是通的，但房主拨不上本地服务。

**7. 基岩版（Bedrock）能用吗**

不能转发。`edition: "bedrock"` 的房间允许创建，但 `tunnel:false`、`publicPort` 恒为 `null`，
只做信息登记（基岩版是 UDP，本服务只转发 TCP）。

**8. 路径里有中文和空格**

Windows 上用引号把路径包起来：`node "D:\新建文件夹\新建文件夹 (5)\relay\relay-server.js"`。

**9. `rooms.json` 坏了怎么办**

启动时解析失败会打印警告并按"空房间列表"启动（不会崩）。删掉或备份该文件即可重建；
代价是房主要重新建房（`secret` 变了）。

**10. 能不能只开 39010**

不行。HTTP API 只负责房间登记，真正的游戏流量走 39011 握手 + 40000-49999 的动态端口。

---

## 安全提示与已知限制

- **明文传输**：HTTP 和隧道都是明文 TCP，没有 TLS。跨公网时会泄露 `secret` 和游戏流量；
  对安全有要求就自己在前面加 nginx/隧道，或者只用可信网络。
- **`rooms.json` 明文保存 `secret`**（为了房主重连识别），能读到这个文件的人就能冒充房主。
  部署时注意文件权限。
- **单进程、内存态连接**：进程重启后所有房间都需要房主重新上线；没有多实例/负载均衡支持。
- **端口池上限**：动态端口 40000-49999 共 10000 个，即同时在线房间数上限约 1 万；
  系统文件句柄、带宽通常先成为瓶颈。
- **所有流量经过中继**，中继的带宽和延迟决定联机质量，不适合大流量服务器。
- **不做 Minecraft 协议解析**，也不做正版验证/白名单，任何人都能连上公开的房间端口；
  需要额外的访问控制请自己在房主侧（`server.properties` 白名单）处理。
- **没有内置限流**：`/api/rooms` 是公开的，暴露到公网时建议在防火墙上限制来源 IP，
  或在前置反向代理里加限流。
- 房间的 `players` 是"活跃隧道数"，不是 Minecraft 里的真实在线人数（服务器列表 ping
  也会建立一次 TCP 连接，可能短暂计入）。
