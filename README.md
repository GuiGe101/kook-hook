# KookHook

[![Release](https://img.shields.io/github/v/release/GuiGe101/kook-hook?style=flat-square)](https://github.com/GuiGe101/kook-hook/releases)
[![License](https://img.shields.io/badge/license-GPL--3.0-blue?style=flat-square)](https://github.com/GuiGe101/kook-hook)
[![Platform](https://img.shields.io/badge/platform-Windows%2010%2F11-lightgrey?style=flat-square)]()

在 KOOK 桌面端的设置页加一项「自定义状态」，手动指定「正在玩什么」「正在听什么」，显示在好友列表和你的资料卡上。

不改 KOOK 的服务端数据，也不伪造协议——用的是客户端本来就在调的几个接口，只是把触发权交给你。

## 用起来

1. **完全退出 KOOK**，托盘图标也要退。`app.asar` 被占用时注入会失败
2. 双击 `KookHook.exe`，点「注入」
3. 打开 KOOK → 设置 → 应用设置 → 最后一项 **自定义状态**

打开总开关、填名字、点「立即生效」。别人看你的资料卡就是「正在玩 xxx」。

想回官方原版就点「还原」，步骤见下面。

## 程序界面

一个小窗口，显示检测到的 KOOK 版本、目录和当前状态，三个按钮：

```
[    注入    ]  [    还原    ]

[        清除账号状态        ]
```

- **注入** — 往 `app.asar` 里挂 loader，加一行 `<script>` 和一个 js 文件。点一次就够了，之后正常用 KOOK，不用开着这个程序
- **还原** — 清掉账号活动状态，再把 `app.asar` 换回备份
- **清除账号状态** — 只清账号上的「正在玩 / 正在听」，不动客户端文件。需要 KOOK 在运行且当前是注入状态

## 设置页里长什么样

```
总开关      自定义状态                          [开]
           打开后由本功能接管「正在玩 / 正在听」，
           关闭则回到 KOOK 官方识别。

正在玩      显示正在玩                           [开]
           显示方式   自定义名称（无图标） ▾
           游戏名称   疯狂水世界                  5/10

正在听      显示正在听                           [关]
           歌名 / 歌手 / 平台（QQ音乐、网易云、酷狗）

           [ 立即生效 ]  [ 清除状态 ]
```

## 两种显示方式

KOOK 的接口不允许给自定义游戏条目设置图标——`icon` 字段传了也会被忽略，返回空字符串。所以只能二选一：

| 方式 | 名字 | 图标 |
|---|---|---|
| 自定义名称 | 自己填，最多 10 个字符 | 没有 |
| 从 KOOK 游戏库选 | 官方名字，不能改 | 有 |

游戏库是 KOOK 自己的，1752 条条目，其中 1714 条带图标。

## 注意

- 支持 **KOOK 0.114.3 / 0.114.4**，其他版本未验证，程序会在界面上提示
- Windows 10/11 x64，不需要装 .NET 或 Node，`KookHook.exe` 是 58.7 MB 单文件
- **KOOK 自动更新会覆盖注入**。它重写 `app.asar` 之后重新点一次「注入」就行，备份还在
- **设置页是远端微前端**，从 `img.kookapp.cn` 加载，不在本地包里。「自定义状态」这一项是运行时插进 DOM 的，靠中文文案和结构特征定位，KOOK 改版可能失效
- **关掉 KOOK 后动态会消失**，重新打开时 loader 会自动重放上次的设置
- **「正在听」是手动填的，不跟着播放器自动变**。接管期间（总开关 + 正在听都打开、填了歌名）会挡住 KOOK 自己的音乐识别；关掉开关就还给 KOOK
- **还原后 `localStorage` 里的设置还在**。不影响使用，但再注入一次会看到上次填的名字。想彻底清就在注入状态下点「清除账号状态」

## 还原做了什么

三步：

```
1. 在 KOOK 内部清掉账号上的「正在玩 / 正在听」
2. 等你关闭 KOOK，把 app.asar 换回注入前的备份
3. 删除备份文件
```

**第 1 步必须在客户端内部做**。账号状态存在 KOOK 服务器上，清它要发 HTTP 请求、要登录凭据，而程序自己拿不到凭据（不继承 KOOK 的登录态）。所以交给注入的 loader 在客户端里发请求，带完整的客户端上下文，和正常客户端行为一致。

**第 1 步失败会中止还原，不跳过**。跳过就成了「客户端干净了、服务器上还挂着状态」，这是最难排查的情况。遇到失败先解决清除，再还原。

如果 KOOK 没开，程序会问要不要帮你打开。加载太久导致清除超时的话，可以先把「自定义状态」的总开关关掉（这一步也会清状态），再点还原。

还原之后客户端完全原版，KOOK 的自动更新能正常覆盖。

## 怎么实现的

1. 改 `app.asar` 里的 `webapp/build/index.htm`，在 `</body>` 前插一行 `<script src="/app/static/js/kook-hook.js">`
2. 把 loader 写进 `webapp/build/static/js/kook-hook.js`
3. loader 监听设置页的 `.user-setting-mf-page-mask` 出现，往「应用设置」分组末尾插一项
4. 点开后把面板渲染进 `.user-setting-mf-page-main-content`，样式复用 KOOK 自己的 CSS 变量和 `kook-button` 类
5. 上报时读 `localStorage.authorization` 和 `window.kaiheiSocket.session.sessionId`，调这几个接口：
   - `POST /api/v2/games` — 创建自定义游戏条目
   - `PATCH /api/v2/games/activity/{id}` — 设置正在玩
   - `POST /api/v2/games/music-activity` — 设置正在听

重打包是自己实现的 asar 读写层（C# 和 TypeScript 各一份）。原版 8522 个条目里有 485 个 `unpacked` 标记，原生模块靠它加载，必须原样保留；注入前后逐字节校验过其余条目没变。

**清除状态的控制通道**：点「清除账号状态」或「还原」时，patcher 在 `127.0.0.1:59778` 起一个临时 HTTP 服务，loader 每 4 秒轮询 `/pending`，拿到指令后执行，再用 `GET /done?ok=1&detail=...` 回报（GET 是为了避开 CORS 预检）。

## 目录

```
loader/src/index.ts   注入到 KOOK 的代码：面板、上报、状态、控制通道轮询
gui/                  WPF 程序，给用户用的
  Kook.cs             定位 KOOK 安装、版本检查
  Asar.cs             asar 读写，保留 unpacked/link/offset
  Injector.cs         注入与还原
  ControlServer.cs    还原期间的控制通道（TcpListener 手写最小 HTTP）
  Activity.cs         读登录凭据、查/清账号活动
  MainWindow.xaml     界面
patcher/              Bun 版命令行，开发期验证注入逻辑用
tools/                调试脚本（CDP、asar 查看、校验、控制通道测试）
tools/icongen/        生成程序图标
```

两个 patcher 共用同一份 loader。`gui/` 是正式程序；`patcher/` 留着是因为校验脚本（`verify-repack.ts`、`verify-inject.ts`）依赖它的 TypeScript 实现。

## 开发

改完 loader 要重新构建，`gui` 会把产物作为资源嵌进 exe：

```sh
bun install
bun run build:loader            # → loader/dist/kook-hook.js
bun run tools/embed-loader.ts   # → patcher/src/generated-loader.ts
```

然后编译 exe：

```sh
dotnet publish gui/KookHook.csproj -c Release -r win-x64 --self-contained true \
  -p:PublishSingleFile=true -p:IncludeAllContentForSelfExtract=true \
  -p:EnableCompressionInSingleFile=true -o publish
```

`IncludeAllContentForSelfExtract` 不能省。WPF 的 `DirectWriteForwarder.dll` 在默认「内存中加载」的单文件模式下会抛 `BadImageFormatException`，程序启动就闪退；这个参数会退回启动时解压到磁盘的老模式。

校验脚本：

```sh
bun run tools/verify-repack.ts <app.asar>              # 重打包保真
bun run tools/verify-inject.ts <app.asar> <loader.js>  # 注入只改必要文件
bun run tools/test-control.ts --clear                  # 控制通道 + 清除流程
bun run tools/diagnose-activity.ts                     # 账号当前活动
```

调试页面：给 KOOK 加 `--remote-debugging-port=9222` 启动，然后用 `tools/cdp.ts`：

```sh
bun run tools/cdp.ts list
bun run tools/cdp.ts shot out.png
bun run tools/cdp.ts eval "JSON.stringify(window.__kookhookControl)"
```

`window.__kookhookControl` 里有控制通道的阶段、轮询次数、回报状态，排查清除问题看这个。

## 更新记录

| 版本 | 改动 |
|---|---|
| 0.1.4 | 修「立即生效」偶发卡在「上报中…」：KOOK 的 fetch 包装有时挂起不返回，现在请求带 12 秒超时，按钮另有 8 秒兜底 |
| 0.1.3 | 修「正在听」被 KOOK 自己的音乐识别顶掉：接管期间拦掉 KOOK 的本地 dispatch 和 `music-activity` 请求 |
| 0.1.2 | 修「正在听」发布后自己这边不显示：KOOK 界面读的是本地 `userInfo.music`，只调接口不更新它 |
| 0.1.1 | 适配 KOOK 0.114.4；修「打开 KookHook.exe 就显示在玩某个游戏」（`process_name` 不再写死）；修游戏库加载失败导致的设置页卡死 |
| 0.1.0 | 第一个可用版本 |

0.1.0 到 0.1.3 都有「立即生效」卡住的老毛病，0.1.4 才修掉。

## 说明

接口路径和调用方式是在 [cdapp](https://github.com/mistyry/cdapp) 的公开源码里看来的，这个项目没有复制它的代码。

非官方工具，与 KOOK 无关。KOOK 收紧客户端接口校验就会失效。

用脚本直接调 KOOK 接口（比如 `tools/clear-activity.ts`）会触发风控，`user/view` 这类接口可能返回「登录环境异常」。正常使用这个程序不会——清除走的是客户端内部的请求栈。
