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
```

打开总开关、填上名字、点「立即生效」，别人看你的资料卡就是「正在玩 疯狂水世界」。

## 要求

- **KOOK 桌面端 0.114.3**（其他版本未验证，patcher 会提示）
- Windows 10/11 x64
- 不需要装 Node、Bun 或其他运行时，`KookHook.exe` 是单文件

## 用法

双击 `KookHook.exe`，出现菜单：

```
1  注入（添加「自定义状态」到设置页）
2  还原（恢复成官方原版并清理痕迹）
3  只看状态，不做修改
0  退出
```

也可以带参数跑：

```bat
KookHook.exe status
KookHook.exe inject
KookHook.exe restore
```

注入前**必须完全退出 KOOK**（托盘图标也要退），否则 `app.asar` 被占用会失败。注入完成后重新打开 KOOK 就能看到。

注入是一次性的，之后每次开机正常用 KOOK 即可，不需要一直开着 exe。

## 两种显示方式

KOOK 的接口有个硬限制：**自定义游戏条目不能设置图标**，`icon` 字段会被静默忽略。所以给了两条路：

| 显示方式 | 名字 | 图标 | 说明 |
|---|---|---|---|
| 自定义名称 | 自己填，最多 10 字 | 没有 | 创建自定义条目，接口返回的 `icon` 恒为空 |
| 从 KOOK 游戏库选择 | 官方名字，不能改 | 有 | 直接用 KOOK 已有的游戏条目，1700+ 个，自带官方图标 |

想要图标就从游戏库里搜；想要「正在玩 疯狂水世界」这种自定义名字，就接受没有图标。

## 还原

菜单选 2，或 `KookHook.exe restore`。做的事：

1. 把 `app.asar` 换回注入前的备份
2. 删掉备份文件
3. 清理 loader 留在用户数据目录的痕迹

还原后就是完全原版，KOOK 的自动更新也能正常覆盖。

## 已知限制

- **KOOK 更新会覆盖**。自动更新重写 `app.asar` 后注入失效，需要重新跑一次注入。备份文件还在，直接注入即可。
- **只支持 0.114.3**。其他版本的 DOM 结构可能不同，patcher 会拦下来。要做多版本适配得先摸清各版本的设置页结构。
- **设置页是远端微前端**。KOOK 的设置界面从 `img.kookapp.cn` 加载，不在本地包里。所以「自定义状态」这一项是运行时插进 DOM 的，靠中文文案和结构特征定位——KOOK 改版可能失效。
- **状态绑定在会话上**。KOOK 客户端关闭后动态会消失；重新打开时 loader 会自动重放上次的设置。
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

重打包 `app.asar` 是自己实现的读写层，能完整保留 485 个 `unpacked` 标记（原生模块靠它加载），注入前后逐字节校验过其他 8036 个文件不变。

## 目录

```
loader/src/index.ts     注入到 KOOK 的代码（面板、上报、状态）
patcher/src/kook.ts     定位 KOOK 安装、版本检查
patcher/src/asarx.ts    asar 读写，保留 unpacked/link/offset
patcher/src/inject.ts   注入与还原
patcher/src/main.ts     菜单与命令
tools/                  开发期调试工具（CDP、asar 查看、验证脚本）
dist/KookHook.exe       打包好的 patcher
```

## 开发

```sh
bun install
bun run build:loader          # 构建 loader
bun run tools/embed-loader.ts # 内嵌进 patcher
bun run build:patcher         # 打包 exe
```

验证脚本：

```sh
bun run tools/verify-repack.ts <app.asar>              # 重打包保真
bun run tools/verify-inject.ts <app.asar> <loader.js>  # 注入只改必要文件
```

调试时给 KOOK 加 `--remote-debugging-port=9222` 启动，配合 `tools/cdp.ts` 可以直接读写页面：

```sh
bun run tools/cdp.ts list
bun run tools/cdp.ts shot out.png
bun run tools/cdp.ts evalfile tools/check-state.js
```

## 说明

接口路径和调用方式是在 [cdapp](https://github.com/mistyry/cdapp) 的公开源码里看来的，这个项目没有复制它的代码。

非官方工具，与 KOOK 无关。KOOK 收紧客户端接口校验就会失效。
