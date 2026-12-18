# dsh-im-connect

在**飞书（Lark）/ 微信**里和 **DeepSeek Harness（`dsh`）** 聊天、发任务的桥接器。

它是 [cc-connect](https://github.com/chenhg5/cc-connect) 思路的极简实现，但驱动的是 `dsh`：

- 飞书**长连接（WebSocket）**收消息，无需公网 IP / 回调地址。
- 每条消息驱动一次 `dsh --profile headless --json "<task>"`。
- 用 `--session-id` 把同一个飞书会话映射到同一个 dsh 会话，**多轮上下文保留**。
- 执行过程以**飞书交互卡片**流式刷新（思考 / 生成中 / 完成）。
- 每个聊天串行排队，避免并发跑同一个会话。

```
飞书 App  ──WebSocket──▶  本桥接器  ──spawn──▶  dsh --profile headless --json
   ▲                                                    │
   └──────────  交互卡片流式回写（reply / patch）  ◀──────┘
```

> **连接的是命令行 `dsh`，不是桌面 App。** 桥接器用子进程驱动 `dsh --profile headless`，
> 不依赖、也不会去连正在运行的 DeepSeek Harness 桌面窗口。桌面版只是同一套 `dsh` 的另一个
> profile；这里的会话、模型、工具由 headless profile 自己起进程执行。

本项目现在有两种用法，代码完全共用：

1. **独立进程**：`npm start`（或 launchd 常驻），自读 `config.json`。
2. **dsh 插件（cordis bundle）**：把本包装进某个 profile，dsh 启动时自动加载，无需另起进程。见
   [作为 dsh 插件](#as-plugin) 与 [上架插件市场](#marketplace)。


## 前置条件

- Node.js ≥ 18。
- 已安装 DeepSeek Harness，`dsh` 在 `PATH` 上（`which dsh` 能查到）。
- 一个**独立的飞书自建应用**（不要复用 cc-connect 那个应用，否则两个长连接会抢事件）。

## 1. 创建飞书应用

1. 打开 <https://open.feishu.cn/app> → 创建企业自建应用。
2. **凭证与基础信息**：拿到 `App ID` / `App Secret`。
3. **权限管理** 开通：
   - `im:message`（读取与发送消息）
   - `im:message:send_as_bot`（以机器人身份发消息）
   - 如需读群消息：`im:message.group_msg`
4. **事件与回调 → 事件配置**：
   - 订阅方式选 **使用长连接接收事件**。
   - 添加事件：`im.message.receive_v1`（接收消息）。
5. **机器人**：启用机器人能力。
6. 发布应用（企业内自建应用需管理员审核通过）。
7. 把机器人拉进目标群，或直接与机器人单聊。

## 2. 配置

```bash
cp config.example.json config.json
cp provider.example.yml provider.yml   # 若仓库已带 provider.yml 可跳过
```

编辑 `config.json`：

| 字段 | 说明 |
| --- | --- |
| `feishu.appId` / `feishu.appSecret` | 飞书应用凭证（也可用环境变量 `FEISHU_APP_ID` / `FEISHU_APP_SECRET`）。 |
| `feishu.encryptKey` / `verificationToken` | 应用开启加密/校验时填写，否则留空。 |
| `dsh.workspace` | dsh 的工作目录（agent 操作哪个项目）。 |
| `dsh.profile` | 默认 `headless`。 |
| `dsh.patchFile` | 提供方补丁，默认 `./provider.yml`，让 headless 用你的网关/模型。 |
| `dsh.model` | 默认模型 id（例如 `deepseek-flash-latest`）；聊天里 `/model` 可按会话覆盖。 |
| `dsh.modelProvider` | 与 `dsh.model` 配对的 provider 名，默认 `sf-llm`。 |
| `dsh.models` | `/model` 展示并校验的可选模型 id 列表；留空则接受任意 id。 |
| `dsh.permissionMode` | 如 `workspace-write`，允许在 workspace 内改文件。 |
| `dsh.timeoutMinutes` | 单任务超时，默认 30。 |
| `bridge.allowChatIds` / `allowSenderIds` | 白名单；留空=全部允许。生产建议填。 |
| `bridge.showThinking` | 卡片是否展示思考过程。 |
| `bridge.streamThrottleMs` | 流式刷新节流，默认 1200ms。 |

> `provider.yml` 让 headless 走你自己的模型网关，避免默认 `deepseek-official`
> 路由缺少 `DEEPSEEK_API_KEY` 的报错。
>
> **模型 key 由 dsh 自己管理，桥接器不传任何 key。** 桥接器在 spawn 时会额外
> 传入自带的 `headless-credentials.yml`，它把 headless profile 默认**禁用**的
> 凭据服务重新打开，于是 provider 的 `apiKeyEnv` 会解析到
> `~/.dsh/.credentials.yaml`（就是 Web「模型」页写入的那份，字段名 `refs:`
> 下的名字）。所以 `provider.yml` 里只写**名字**：
> ```yaml
> apiKeyEnv: MY_GATEWAY_KEY        # 变量名，不是 key 本身
> ```
> 然后把真实 key 存进 `~/.dsh/.credentials.yaml` 的同名 ref（或用 Web 模型页），
> 例如：
> ```yaml
> refs:
>   MY_GATEWAY_KEY: sk-...
> ```
> 若你的网关用固定 `Authorization` 头鉴权，也可以把 token 留在 `provider.yml` 的
> `headers` 里；但本仓库的 `provider.yml` 刻意**不写**头，token 只存在
> `~/.dsh/.credentials.yaml` 的 `SF_LLM_API_KEY` ref（文件权限 600）。轮换时改该
> ref 即可，无需改 `provider.yml`。

## 3. 运行

```bash
npm install
npm start
```

看到 `feishu long-connection started` 后，在飞书给机器人发消息即可。

本地自检（不连飞书，直接跑一次 dsh）：

```bash
npm start -- --task "用一个词回答：OK"
```

### 聊天指令

在聊天里发 `/new`（或 `/reset`）即可重置当前会话映射，下一条消息开启全新 dsh 会话，
无需去 Web 侧栏管理面板操作。指令同样走该聊天的串行队列：若有任务正在运行，
重置会等它结束后再执行，避免旧 session id 被运行中的任务写回。

若映射的 dsh 会话已经不存在（或 headless 明确不能接管、桌面 Host 也无法继续），插件会
自动重置该聊天的映射、在当前工作区新开会话继续这条消息，并在回复开头说明原因。
若该会话是在桌面版以 agent 预设（如 `standard`）运行的（headless one-shot 不能续接），
而插件跑在桌面 Host 里，插件会改用 Host 的 `sessionController` 在**同一会话**上直接发起
这一轮并等它结束 —— 不会新建会话。

`/use <session-id 或前缀>` 把当前聊天接管到一个已存在的 dsh 会话（例如桌面端做了一半的
会话）；`/use` 不带参数会列出最近的会话。接管后直接发消息即可继续；桌面端与飞书/微信读写
的是同一份会话记录。这是通过桌面 Host 的 `sessionController`（`prompt` / `wait`）完成的，
需要该服务在当前 profile 中存在（桌面版有，headless profile 没有）。

`/model` 查看当前模型和可选列表；`/model <model-id>` 只切换当前聊天，下一条消息生效；
`/model reset` 清除该聊天的覆盖，回退到 `dsh.model` / profile 默认。模型选择按
`chat_id` 持久化在 `.dsh-sessions.json`，飞书和微信各自独立。切换不会重置会话，
需要全新上下文请再发 `/new`。

### 微信接入（iLink Bot）

无需公网 IP：插件直接用腾讯 iLink Bot 后端的**客户端长轮询**接收微信消息，扫码即可绑定。

- **Web / 桌面端（推荐）**：打开左侧栏「IM 连接」面板 →「扫码接入」，用手机微信扫码；
  登录成功后自动开始收发，并显示 botId / userId / 绑定时间。
- **命令行（可选）**：`dsh-im-connect weixin-login`，凭据默认写入
  `$DSH_HOME/.dsh-weixin-auth.json`（无 `DSH_HOME` 时写入 `~/.dsh/`）。
- 微信与飞书两条通道**相互独立**，可单独或同时启用。
- iLink 目前仅支持文本：图片 / 文件消息回「目前只支持文本消息」。

### 微信主动通知（`weixin_send`）

插件通过可选的 `ctx.inject(['tools'])` 注册一个 Agent Tool `weixin_send`：

- 参数只有 `text`；没有收件人参数，固定发给当前绑定的那一个微信用户；
- 在任意会话里让 agent “发微信通知我 / 提醒我 / 微信告诉我”时，它会调用该 tool；
- 微信桥接未启动时会尝试启动；未绑定/未连接会返回明确错误；
- iLink 的 `sendmessage` 必须携带最近一次**入站消息**下发的 `context_token`。插件会把
  它持久化到 auth 文件同目录的 `.dsh-weixin-context.json`（0600），所以 bot 重启后仍可
  继续发送；
- token 是会话能力令牌，用户约 24 小时没给 bot 发消息就会过期。这时 iLink 返回
  `HTTP 200 + ret=-2 / "prepare failed"`，tool 会明确报错并清掉失效 token，而不是
  像旧版本那样误报“已发送”。处理方式：让用户在微信里给 bot 发任意一条消息，再重试。
- 长文本按 1800 字换行边界分段发送，段间间隔 600ms；遇到 `ret=-2 / prepare failed`
  会再等 1.2s 重试一次（iLink 对连续过快发送也用同一个错误码）。只有**第 1 段之前**
  就失败才会清掉 token；若前面已有分段送达，错误会明确写出“已发出前 N/M 段”，且保留
  token，避免用户收到了一部分却被说成“没发出去”、或误删仍有效的 token。

> 这是主动发消息能力：会话中的提示注入可能让 agent 给绑定用户发内容。当前只有单一绑定
> 用户，先保持最小实现；需要更严格边界时可以在 tool 里加确认或内容白名单。

### 飞书主动通知（`feishu_send`）

与 `weixin_send` 对称的飞书 Agent Tool，同样通过可选的 `ctx.inject(['tools'])` 注册：

- 参数：`text`（必填）、`chatId`（可选，目标聊天的 `oc_…` id）。
- **`chatId` 省略时发给最近活跃的飞书聊天**（最后一条给 bot 发过消息的聊天，取自
  session 映射），所以"飞书通知我 / 提醒我 / 飞书告诉我"是一句话调用；没有历史聊天时
  会明确报错要求给 id。
- 发送走飞书 **REST API**（`im.v1.message.create`），不依赖长连接：凭证有效即可发送，
  桥接未运行也能发；凭证从 volatile 配置活读，表单改完下一次发送即生效。
- 返回 `{ sent, text, chatId, messageId }`；飞书 API 报错时原样透出 code 和 message。

> 安全边界与 `weixin_send` 相同：这是会话可用的主动发消息能力，agent 可向任意
> `chatId` 发文本。如需收紧，可在 tool 里加 chat 白名单（复用 `bridge.allowChatIds`）。

### 消息完成通知（消息条目上的铃铛）

Web 端聊天里每条**用户消息**下方多了一个铃铛按钮（本插件通过
`conversation.chat.user-actions` 槽位注册）：

- 点击即"开启"——该会话当前这轮 agent **完成后**，插件把最终回复推送到
  **最近活跃的飞书聊天**（同 `feishu_send` 的缺省目标）；再点一次取消。
- 推送在 Host 侧完成（`agent/status` idle 事件触发），**页面关掉也会收到**。
- 状态存内存：插件重载会清掉未触发的铃铛；页面刷新后按钮视觉复位但已登记的
  通知仍会发出。通知文案取该轮最后一条助手文本（截断 600 字）。

## 4. 常驻（macOS launchd，登录自启 + 崩溃拉起）

项目自带安装脚本，会按当前机器把绝对路径写进 plist 并加载：

```bash
npm run launchd:install      # 安装并启动
npm run launchd:uninstall    # 停止并移除
```

等价于 `bash scripts/install-launchd.sh`。它会：

- 生成 `~/Library/LaunchAgents/com.dsh.im-connect.plist`
  （模板在 `launchd/com.dsh.im-connect.plist.template`，占位符自动替换）。
- 在 `PATH` 里注入 `/usr/local/bin` 等，保证能解析到 `dsh`。
- `RunAtLoad` 登录即启，`KeepAlive` 崩溃自动重启（干净退出不重启，避免死循环）。
- 日志写到项目下的 `launchd.out.log` / `launchd.err.log`。

> **改完 `config.json` 后需重启守护进程**：`npm run launchd:install`（或
> `launchctl kickstart -k gui/$(id -u)/com.dsh.im-connect`）——配置是进程启动时读取的。
> 查看状态：`launchctl print gui/$(id -u)/com.dsh.im-connect | head -30`。
>
> 注意：用 launchd 常驻后就不要再手动 `npm start`，否则两个进程会抢同一个飞书长连接。

## 目录结构

```
src/
  index.ts          # dsh 插件入口（cordis：name / inject / Config / apply）
  cli.ts            # 独立进程入口（读 config.json / --task 干跑）
  config.ts         # 配置归一化（文件与插件共用 per-section normalizer）
  dsh-runner.ts     # spawn dsh + 解析 NDJSON 事件 + 会话续传
  host-session.ts   # 经桌面 Host 的 sessionController 继续同一个会话（agent preset / /use）
  feishu.ts         # 飞书长连接、事件分发、卡片流式回写
  weixin.ts         # 微信 iLink Bot 长轮询、扫码登录、收发
  session-store.ts  # chat_id → sessionId 持久化
  web-api.ts        # 侧边栏面板的管理 API（/im-connect/api，web server required-auth 路由）
  logger.ts         # 极简日志
client.js           # client UI 伴随包（插件页配置表单 + 左侧栏管理面板）
lib/                # 编译产物（插件入口 lib/index.js，CLI lib/cli.js）
cordis.patch.yml    # 插件 bundle 的 cordis 补丁（把插件 insert 进 profile）
icon.svg            # 插件图标
locale/en.json      # 插件展示元数据
docs/DETAIL.md      # 插件详情页文案
market/market-index.json  # 插件市场索引（format 1）
config.example.json # 配置模板
provider.example.yml# 提供方补丁模板
launchd/            # launchd plist 模板
scripts/            # install/uninstall-launchd.sh
```

## 事件协议（`dsh --profile headless --json`）

每行一个 JSON：

- `{"type":"session","sessionId":"…","cwd":"…"}` —— 会话建立（可取 id 续传）。
- `{"type":"status","phase":"turn_start|step_start|step_end|turn_end", …}` —— 阶段状态。
- `{"type":"thinking","text":"…"}` —— 思考内容。
- `{"type":"text","text":"…"}` —— **完整**助手文本（非增量）。
- `{"type":"final","sessionId":"…","reason":{…},"text":"…"}` —— 最终答案（权威）。

## 已知限制

- 仅处理文本消息；图片/文件消息会回复「目前只支持文本消息」。
- 单进程串行处理同一聊天；不同聊天之间并发。
- 一次任务一个 `dsh` 进程（headless 模型决定的），续传靠持久化 session。

<a id="as-plugin"></a>

## 作为 dsh 插件（cordis bundle）

本包同时是一个符合官方 bundle 规范的 cordis 插件：

- `package.json` 里 `"dsh": { "bundle": { "patch": "./cordis.patch.yml" } }` 声明补丁入口。
- `cordis.patch.yml` 把插件 `dsh-im-connect`（即 `lib/index.js`）`insert` 进 profile。
- 插件入口导出 `name` / `inject` / `Config`（schemastery 校验）/ `apply(ctx, config)`。
- 注册 Agent Tool `weixin_send`（通过可选 `ctx.inject(['tools'])`）：会话可以主动给
  绑定的微信用户发通知。
- 附带 client UI 伴随包（`dsh.client` + `./client`）：装好后可在 Web 端
  **Plugins → Installed plugins → IM 连接 → 配置** 页直接填写凭证与参数。

### 在插件页配置（推荐）

`feishu` / `dsh` / `bridge` 三个配置子树声明为 schemastery `.volatile()`，
即插件页表单可编辑的字段，**保存后即时生效**：

- 飞书凭证：`appId` / `appSecret` / `encryptKey` / `verificationToken`
  （schema 标记 `role('secret')`，表单不回显已存值，只显示"已保存"状态）。
  凭证变化时插件自动断开并重连飞书长连接。
- dsh 调用：`binPath` / `profile` / `patchFile` / `workspace` / `timeoutMinutes` /
  `permissionMode` / `approvalPolicy` —— 每次执行任务时活读。模型 key 不在此配置，
  由 dsh 的凭据服务（`~/.dsh/.credentials.yaml`）解析。
- 桥接行为：`showThinking` / `streamThrottleMs` / `ackText` / `errorText` /
  `allowChatIds` / `allowSenderIds` —— 每条消息活读。

`logLevel` 与 `sessionStore` 是普通字段：修改需要走配置编辑器（会重启插件）。
字段留空提交 = 清除该字段的用户覆盖，回退到补丁层/环境变量值
（`FEISHU_APP_ID` / `FEISHU_APP_SECRET` 等环境变量始终优先）。
桥接器不读取也不传递模型 key —— 该由 dsh 凭据服务负责。

### 侧边栏管理面板

Web 端左侧栏有一个本插件的入口（聊天气泡图标，排在"日程"之下），点开是管理面板：

- **桥接状态**：运行中/未运行徽标，未运行时显示最后一次重连失败原因；
- **应用凭证**：`appId` 直接显示、`appSecret` 以固定长度星号遮罩（与插件页配置表单
  同一数据源，覆盖 patch/环境变量等所有配置层；secret 本体不出主机，"修改"后
  才出现输入框），保存后几秒内自动重连；
- **会话映射**：列出全部 `chat_id → sessionId`（含最近使用时间），可单个"重置"
  （下一条飞书消息开启全新会话）、"全部重置"，映射的 dsh 会话若在当前工作区
  可直接"打开"。
  > 注意：GUI 打开会话后，桌面端会持有该会话的写句柄，期间飞书消息的 headless
  > 续接会失败（回执会直接显示 `already owned by an active write handle`）。
  > 在侧栏把该会话**归档**即可释放；失败时错误详情现在会写入飞书回执。

面板数据走插件在 web server 上注册的专属路由 `/im-connect/api`，路由声明
`auth: 'required'`：DSH 0.3.0+ 由共享 web server 统一用 GUI 浏览器会话鉴权并把
admitted peer 传给 handler；更老的 web server 忽略 `auth`，插件才回退到
`connection.admit`。**不要同时做两次准入**——0.3.0 的 `admit` 请求形状已变，重复
调用会抛错并显示为面板 500。写操作额外校验 Origin。没有 web server 的 headless
组合不注册该路由，桥接不受影响。

### 构建

```bash
npm run build          # tsc → lib/
```

### 装进某个 profile

dsh 的 profile 由 `~/.dsh/profiles/<name>/package.json` 的 `dsh.profile.bundles`
和 `cordis.patch.yml` 组成。因为要长期持有飞书长连接，请装进一个**常驻**的 profile
（如 `web` 或 `desktop`），而不是一次性的 `headless`。

```bash
# 用 dsh 自带的插件安装器（本质是 pnpm add 到该 profile）
dsh plugin --profile web add /absolute/path/to/dsh-im-connect
# 或先发布到 npm 后：
dsh plugin --profile web add dsh-im-connect
```

然后把包名加进该 profile 的 `package.json` `dsh.profile.bundles`，重启该 profile。
插件在 `apply` 时读取 `cordis.patch.yml` 的 `config:`，飞书凭证可用环境变量提供
（`FEISHU_APP_ID` / `FEISHU_APP_SECRET` / `DSH_FEISHU_WORKSPACE`）。模型 key
不经过插件，走 dsh 凭据服务（见上文 provider.yml 说明）。

> 插件内部的“驱动 agent”方式与独立进程完全一致：仍然 spawn `dsh --profile headless`。
> 好处是行为可预测、与 CLI 一致；插件本体不直接调用模型，只通过可选的
> `ctx.inject(['tools'])` 注册 `weixin_send`，以及可选的 `webServer`/`connection`
> 管理面板路由。想改成进程内原生 `ctx.agents` 也可以，但那是更大的改动。

> **`link:` 安装的依赖解析**：`dsh plugin add /path/to/repo` 只会在 profile 里放一个
> 软链，**不会安装本包的依赖**。Node 会从项目真实路径解析
> `@deepseek-ai/schemastery` 等依赖，所以 link 安装前必须在项目根目录执行
> `npm install`，并且不要删除项目的 `node_modules`。生产 profile 建议直接装 npm 版
> （`dsh plugin --profile web add dsh-im-connect@0.3.0`），依赖由 pnpm 管理。
>
> 如果启动时看到
> `Cannot find package '@deepseek-ai/schemastery' imported from .../dsh-feishu-connect/lib/index.js`，
> 就是项目 `node_modules` 缺失：在项目根目录 `npm install` 后重启 profile 即可。

### 卸载

> **只执行 `dsh plugin remove` 不够。** 它只转发 `pnpm remove`，既不会清理 profile 的
> `cordis.patch.yml` 覆盖，也不会热卸载正在运行的实例；如果进程没有真正退出，飞书
> 仍会回消息。

完整步骤：

1. 完全退出 DeepSeek Harness（⌘Q），确认进程消失。
2. 从该 profile 的 `dsh.profile.bundles` 移除 `dsh-im-connect`，再执行
   `dsh plugin --profile <name> remove dsh-im-connect`。
3. 删除 `link:` 安装残留的软链：
   `~/.dsh/profiles/<name>/node_modules/dsh-im-connect`。
4. 可选：删除 profile 的 `cordis.patch.yml` 中从 `# im-connect` 注释到
   `disabled: false` 的整段覆盖，避免启动时出现
   `patch: entry "im-connect" not found` 的告警。
5. 重启 profile；`dsh --profile <name> --dump-config | grep im-connect` 应无输出。

为什么**真正重启后不会复活**：profile 里那段 `- id: im-connect` 是**覆盖**，不是插入；
真正插入 `im-connect` 的是包内 `cordis.patch.yml` 的 bundle patch，只有包在
`dsh.profile.bundles` 中才生效。依赖和 bundle 条目都移除后：

- 包已不在 `node_modules` → DSH 跳过该 bundle（`skipping profile bundle ... cannot resolve`）；
- bundle 条目也没了 → 覆盖层只剩 `entry "im-connect" not found` 告警。

两种情况下都不会加载插件、不会连飞书。只有以下情况会重连：

- bundle 条目还在，且包仍可解析（典型是 `link:` 软链没删）；
- 另一个 profile 还装着，启动那个 profile；
- 宿主进程没有真正退出（刷新页面 / 关窗口不算重启）。

> 这是 dsh 插件管理器的卸载语义问题：`dsh plugin` 只做 pnpm 层操作，不知道 profile
> patch 里的用户覆盖。彻底修复需要 dsh 在卸载时同步清理/禁用同名 patch 条目，并
> dispose 已挂载的插件（或明确提示重启）。

<a id="marketplace"></a>

## 上架插件市场

dsh 的“插件市场”不是中心化审核，而是一份**索引 JSON（format 1）**：市场读取它列出可安装的
bundle，用户点安装时用 `marketInstallTarget` 生成 `pnpm add` 的 spec。任何人都可以托管一份
索引作为“市场源”。

本仓库自带 `market/market-index.json`，已用官方校验器 `parseMarketIndex` 验证通过。要点：

- `format: 1`，`title` 必填（`LocalizedText`，必须含 `en`）。
- 每个插件 `name` 是 npm 包名，`versions` 非空并按 SemVer 降序。
- `source` 二选一：
  - `{ "type": "npm" }`（从当前 registry 安装 `dsh-im-connect@0.3.0`）；
  - `{ "type": "git", "url": "https://github.com/<owner>/<repo>", "commit": "<40位sha>", "path": "可选子目录" }`。

发布流程：

1. 把包发布到 npm：`npm publish`（`publishConfig.access: public`）。
2. 把 `market/market-index.json` 挂到任意 HTTPS（GitHub Pages 即可），例如
   `https://<owner>.github.io/dsh-im-connect/market/market-index.json`。
   `icon` 目前内联为 `data:` URL，无需额外托管图片。
3. 在 dsh 插件市场里**添加该索引 URL** 作为市场源，即可看到并安装 `IM 连接`。

要新增版本时，往 `versions` 里加一条并重新 `npm publish` 对应版本即可。
