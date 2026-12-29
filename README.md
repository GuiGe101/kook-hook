# KookHook

在 KOOK 桌面端的设置页里加一项「自定义状态」，手动指定「正在玩什么」「正在听什么」，显示在别人的好友列表和你的资料卡上。

和直接改客户端配置不同，它不改任何 KOOK 的服务端数据格式——用的是 KOOK 客户端自己在用的那几个动态接口，只是把触发权交给你。

## 效果

设置页 → 应用设置 → 最后一项 **自定义状态**：

```
总开关        自定义状态                    [开]
            打开后由本功能接管「正在玩 / 正在听」，
            关闭则回到 KOOK 官方识别。

正在玩        显示正在玩                     [开]
            显示方式   自定义名称（无图标） ▾
            游戏名称   疯狂水世界
                      5/10

正在听        显示正在听                     [关]
            歌名 / 歌手 / 平台（QQ音乐、网易云、酷狗）

            [ 立即生效 ]  [ 清除状态 ]
```

打开总开关、填上名字、点「立即生效」，别人看你的资料卡就是「正在玩 疯狂水世界」。

## 要求

- **KOOK 桌面端 0.114.3 / 0.114.4**（其他版本未验证，程序会提示）
- Windows 10/11 x64
- 不需要装 .NET、Node 或其他运行时，`KookHook.exe` 是 58.7 MB 单文件，自带运行时

## 用法

双击 `KookHook.exe`，是一个窗口，显示检测到的 KOOK 版本、目录和当前状态，下面三个按钮：

```
[    注入    ]  [    还原    ]

[        清除账号状态        ]
```

**注入** — 往 `app.asar` 里挂上 loader。点之前**必须完全退出 KOOK**（托盘图标也要退），否则文件被占用会失败。注入一次就够了，之后正常用 KOOK，不用一直开着这个程序。

**还原** — 把客户端恢复成官方原版。会先清掉账号上的活动状态，再换文件，步骤见下面「还原」一节。

**清除账号状态** — 单独清掉账号上的「正在玩 / 正在听」，不动客户端文件。需要 KOOK 正在运行且当前是注入状态。

## 两种显示方式

KOOK 的接口有个硬限制：**自定义游戏条目不能设置图标**，`icon` 字段会被静默忽略（传了也返回空字符串）。所以给了两条路：

| 显示方式 | 名字 | 图标 | 说明 |
|---|---|---|---|
| 自定义名称 | 自己填，最多 10 字 | 没有 | 创建自定义条目，接口返回的 `icon` 恒为空 |
| 从 KOOK 游戏库选择 | 官方名字，不能改 | 有 | 直接用 KOOK 已有的游戏条目，1700+ 个，自带官方图标 |

想要图标就从游戏库里搜；想要「正在玩 疯狂水世界」这种自定义名字，就接受没有图标。

## 还原

点「还原」后依次做三件事：

```
1. 在 KOOK 内部清除账号上的「正在玩 / 正在听」
2. 等你关闭 KOOK，把 app.asar 换回注入前的备份
3. 删除备份文件
```

**第 1 步为什么要在 KOOK 里面做**：账号上的活动状态存在 KOOK 服务器上，清它必须发 HTTP 请求、需要你的登录凭据。程序自己拿不到凭据（它不继承 KOOK 的登录态），所以由注入的 loader 在客户端内部发请求——这样带完整的客户端上下文，跟正常客户端行为一致，不会触发风控。

**第 1 步失败会直接中止还原**，不会跳过。原因是跳过之后客户端干净了、服务器上还挂着状态，正是最难排查的情况。遇到失败先解决清除，再还原。

如果 KOOK 没开，程序会问你要不要帮你打开。如果打开了但加载太久导致清除超时，可以先把客户端的「自定义状态」总开关关掉（这一步也会清状态），再点还原。

还原后客户端完全原版，KOOK 的自动更新也能正常覆盖。

## 已知限制

- **KOOK 更新会覆盖**。自动更新重写 `app.asar` 后注入失效，重新点一次「注入」即可。备份文件还在，直接注入就行。
- **只支持 0.114.3 和 0.114.4**。其他版本的 DOM 结构可能不同。要做多版本适配得先摸清各版本的设置页结构。
- **设置页是远端微前端**。KOOK 的设置界面从 `img.kookapp.cn` 加载，不在本地包里。所以「自定义状态」这一项是运行时插进 DOM 的，靠中文文案和结构特征定位——KOOK 改版可能失效。
- **状态绑在会话上**。KOOK 客户端关闭后动态会消失，重新打开时 loader 会自动重放上次的设置。
- **还原后 `localStorage` 里还留着设置**。它不影响使用（loader 已经不在），但如果你再注入一次，会看到上次填的名字被自动恢复。想彻底清就在注入状态下点一次「清除账号状态」，那会把开关关掉。
- **图标不可自定义上传**，见上一节。

## 怎么实现的

1. 改 `app.asar` 里的 `webapp/build/index.htm`，在 `</body>` 前加一个 `<script>`
2. 把 loader 塞进 `webapp/build/static/js/`
3. loader 监听 `.user-setting-mf-page-mask` 出现，往「应用设置」分组末尾插一项
4. 点开后在 `.user-setting-mf-page-main-content` 里渲染自己的面板，样式用 KOOK 自己的 CSS 变量和 `kook-button` 类
5. 上报时读 `localStorage.authorization` 和 `window.kaiheiSocket.session.sessionId`，调：
   - `POST /api/v2/games` — 创建自定义游戏条目
   - `PATCH /api/v2/games/activity/{id}` — 设置正在玩
   - `POST /api/v2/games/music-activity` — 设置正在听

重打包 `app.asar` 是自己实现的读写层（C# 和 TypeScript 各一份），能完整保留 485 个 `unpacked` 标记（原生模块靠它加载），注入前后逐字节校验过其他 8036 个文件不变。

**清除状态的控制通道**：点「清除账号状态」或「还原」时，patcher 在 `127.0.0.1:59778` 起一个临时 HTTP 服务，loader 每 4 秒轮询一次 `/pending`；拿到清除指令后执行，再 `GET /done?ok=1&detail=...` 回报。用 GET 回报是为了避开 CORS 预检。

## 目录

```
loader/src/index.ts       注入到 KOOK 的代码（面板、上报、状态、控制通道轮询）
gui/                      WPF patcher
  Kook.cs                 定位 KOOK 安装、版本检查
  Asar.cs                 asar 读写，保留 unpacked/link/offset
  Injector.cs             注入与还原
  ControlServer.cs        还原期间的控制通道（TcpListener 手写最小 HTTP）
  Activity.cs             读登录凭据、查/清账号活动
  MainWindow.xaml         界面
patcher/                  Bun 版 CLI，开发期用来验证注入逻辑
tools/                    调试工具（CDP、asar 查看、验证脚本、控制通道测试）
tools/icongen/            生成程序图标
```

两个 patcher 共用同一份 loader。`gui/` 是给用户用的正式程序，`patcher/` 保留是因为验证脚本（`verify-repack.ts`、`verify-inject.ts`）依赖它的 TypeScript 实现。

## 开发

**构建 loader**（改动注入代码后必须做）：

```sh
bun install
bun run build:loader            # 产出 loader/dist/kook-hook.js
bun run tools/embed-loader.ts   # 内嵌进 patcher/src/generated-loader.ts
```

**构建 GUI**（`gui/KookHook.csproj` 会把 `loader/dist/kook-hook.js` 作为资源嵌入，所以要先构建 loader）：

```sh
dotnet publish gui/KookHook.csproj -c Release -r win-x64 --self-contained true \
  -p:PublishSingleFile=true -p:IncludeAllContentForSelfExtract=true \
  -p:EnableCompressionInSingleFile=true -o publish
```

`IncludeAllContentForSelfExtract` 不能省。WPF 的 `DirectWriteForwarder.dll` 在默认的"内存中加载"单文件模式下会 `BadImageFormatException`，程序启动即闪退；这个参数会退回启动时解压到磁盘的老模式。

**验证脚本**：

```sh
bun run tools/verify-repack.ts <app.asar>              # 重打包保真
bun run tools/verify-inject.ts <app.asar> <loader.js>  # 注入只改必要文件
bun run tools/test-control.ts --clear                  # 控制通道 + 清除流程
bun run tools/diagnose-activity.ts                     # 账号当前活动
```

**调试页面**：给 KOOK 加 `--remote-debugging-port=9222` 启动，配合 `tools/cdp.ts`：

```sh
bun run tools/cdp.ts list
bun run tools/cdp.ts shot out.png
bun run tools/cdp.ts eval "JSON.stringify(window.__kookhookControl)"
```

`window.__kookhookControl` 里有控制通道的执行阶段、轮询次数、回报状态，排查清除问题看这个。

## 更新记录

**0.1.4**

- 修掉「立即生效」偶发卡在「上报中…」的问题。KOOK 自己的 fetch 包装在个别情况下会挂起不返回，上报流程等不到结果，按钮就一直锁着。现在所有 KOOK 请求带 12 秒超时，按钮另有 8 秒兜底恢复，最坏情况也不会卡死

**0.1.3**

- 修掉「正在听」被 KOOK 自己的音乐识别顶掉的问题。播放器切歌时 KOOK 会重新 dispatch 本地状态、并上报 `music-activity`，把用户手填的歌名覆盖。现在接管期间（总开关 + 正在听开关都打开、且填了歌名）会拦住这两条路：本地 dispatch 丢弃，网络请求拦下；KookHook 自己的请求带 `x-kookhook-internal` 头放行。关掉开关后自动放行，回到 KOOK 官方识别

**0.1.2**

- 修掉「正在听」发布后自己这边不显示的问题。KOOK 界面上那句「正在听 xxx」读的是本地 `userInfo.music`，只调 `music-activity` 接口不会更新它。现在发布和清除时都会同步 dispatch 一次本地状态，和 KOOK 自己识别音乐时做的两步一致

**0.1.1**

- 适配 KOOK 0.114.4
- 修掉「一打开 KookHook.exe 就显示在玩某个游戏」的问题。创建自定义条目时 `process_name` 不再写死成 `kookhook`，改成留空——KOOK 会拿这个字段匹配运行中的进程，写死等于把工具自己的进程名绑成了一个假游戏
- 修掉设置页卡死的问题。游戏库加载失败时 `loadCatalog` 会无限重试，每次重试又触发一次重渲染，最后把渲染进程拖到无响应

## 说明

接口路径和调用方式是在 [cdapp](https://github.com/mistyry/cdapp) 的公开源码里看来的，这个项目没有复制它的代码。

非官方工具，与 KOOK 无关。KOOK 收紧客户端接口校验就会失效。

用脚本直接调 KOOK 接口（比如 `tools/clear-activity.ts`）会触发风控，`user/view` 这类接口可能返回「登录环境异常」。正常使用这个程序不会——清除走的是客户端内部的请求栈。
