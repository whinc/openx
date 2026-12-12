# openx

简体中文 | [English](./README.en.md)

不用为每个文件起一个静态服务器：`openx README.md` 打印一条链接，浏览器里打开的是排好版的 Markdown，不是源码。

```console
$ openx README.md
http://127.0.0.1:8087/f/3x7kq9ab/README.md?token=…
```

目录渲染成 `ls -al` 风格的索引；图片、视频、PDF 和 HTML 按原样打开；配置文件按纯文本显示；其余文件下载。所有路径共用一个后台守护进程，第二个文件只是多一次登记，不会再起一个服务。守护进程的根路径是一张说明安装和用法的页面，失效或过期的链接会自己解释原因，而不是只给一个裸错误。

## 和静态服务器有什么不同

| | openx | `python -m http.server` | `npx serve` |
| --- | --- | --- | --- |
| Markdown | 渲染成页面，表格、代码高亮、mermaid | 源码或下载 | 源码 |
| 目录 | 权限串、大小、修改时间，可逐层进入 | 文件列表 | 文件列表 |
| 进程 | 一个守护进程服务所有路径，端口固定 | 一个目录一个进程 | 一个进程，端口可能变 |

要托管一个真正的站点、要 HTTPS、缓存头或长期共享，用 `caddy`、`nginx` 或 `npx serve`。openx 只负责把本机随手要看的文件变成一条能打开的链接。

## 安装

**从本仓库装。** `PATH` 上有 Bun 1.4 或更新版本时，Bun 取源码并链接一个 shim；不下载二进制，也没有构建步骤。

```sh
bun install -g github:whinc/openx
```

`github:whinc/openx#v0.5.0` 固定某个 release。已有安装要跟到分支最新提交，用 `bun update -g @whinc/openx`：再跑一次 `bun install -g` 会沿用 Bun 全局 lockfile 里记着的旧提交。

**curl，不需要 Bun。**

```sh
curl -fsSL https://github.com/whinc/openx/releases/latest/download/install.sh | sh
```

安装脚本挑选适配你机器的资产，用 `SHA256SUMS` 校验，并写入 `~/.local/bin/openx`；找不到 `openx` 时把这个目录加进 `PATH`。`OPENX_INSTALL_DIR` 指定别的目录，`OPENX_VERSION=0.5.0` 装固定版本的 release。

**Release 二进制。** 从 Releases 下载 `openx-<os>-<arch>`（darwin 与 linux，arm64 与 x64），加上可执行权限后运行：

```sh
chmod +x openx-darwin-arm64
./openx-darwin-arm64 --version
```

二进制 90 MB 到 110 MB，首次启动要几秒钟。macOS 上从浏览器下载的文件带隔离属性，首次运行被拦时用 `xattr -d com.apple.quarantine openx-darwin-arm64` 清一次。

**npm。** 还没上 registry：拿到 token 之前，发布流程会跳过 `npm publish`。在那之前，上面的仓库命令装的是同一份源码。

## 使用

```sh
openx README.md            # 在浏览器里渲染 Markdown，并打印 URL
openx docs/ GLOSSARY.md    # 每个路径一个 URL，按参数顺序
openx --lan docs/          # 打印可以在手机上打开的局域网地址
openx --no-open docs/      # 只打印 URL，不打开浏览器
openx --idle 0 docs/       # 守护进程一直存活，直到 openx stop
```

每次登记都按参数顺序，为每个路径在 stdout 打印恰好一条裸 URL，所以 stdout 本身就是脚本可以直接使用的列表。警告和 `reused:` 提示写到 stderr。浏览器只为第一个路径打开。

日常命令：

```sh
openx status          # 守护进程状态，每条登记一行
openx ls              # 只看登记行
openx url <id>        # 重新打印该条目的带 token URL（id 来自 openx ls）
openx close <id>      # 撤销一条登记，其余继续服务
openx stop            # 关闭守护进程并撤销它的链接
openx restart         # 重启守护进程，保留所有链接
openx upgrade         # 安装最新 release，然后重启守护进程
openx --version       # 先 CLI 版本，再守护进程版本
```

`openx --help` 列出所有参数。`-f`/`--attach` 跟随守护进程日志而不是打开浏览器，在那里按 Ctrl-C 只会脱离。环境变量提供默认值：`OPENX_PORT`、`OPENX_HOST`、`OPENX_IDLE`、`OPENX_NO_OPEN`，以及用 `OPENX_RUNTIME_DIR` 挪动运行时目录（守护进程随之移动）。

## 渲染规则

- **Markdown**（`.md`、`.markdown`，大小写不限）渲染成 GitHub 浅色风格的页面，支持表格、列表、由 Prism 高亮的代码块，以及在浏览器里绘制的 mermaid 代码块。标题取自第一个标题，没有标题时取文件名。带 YAML frontmatter 的 `SKILL.md` 会把 frontmatter 当作页头而不是正文。源码里的原始 HTML 会被转义，链接只允许安全协议，每个页面自包含：不引用外部脚本或样式表，所以没有网络也能渲染。
- **目录**渲染成预格式化的列表，含权限串、链接数、所属用户、大小和修改时间，目录在前，隐藏项变暗。目录以下每一层都有返回上级的链接。
- **`.html` 文件**按 HTML 提供，它自己的脚本会执行。
- **位图、音频、视频和 PDF** 就地打开。**SVG** 在导航时下载（见下面的限制）。
- **文本**——按 MIME 类型，或嗅探前 8 KiB——按纯文本显示，所以 `.toml` 或 `LICENSE` 是能读的，而不是被下载。
- **其余文件**按附件提供，浏览器不会去渲染它不认识的字节。

渲染出来的页面里，相对链接和同级图片能解析，因为文件是经由它的父目录提供的。文件在磁盘上变化时，页面会显示一条「文件已变化」的提示条；它不会自己刷新，所以你的滚动位置能保住。

## 工作原理

每次调用都把绝对真实路径登记到同一个守护进程。第一次调用分离启动该守护进程——一个进程、一个监听、一个 token——之后的调用通过私有运行时目录里的 unix socket 把路径发给它。文件在 `/f/<id>/<name>` 提供，目录在 `/d/<id>/<rel>`，其中 `<id>` 是八个随机的 base-36 字符。

打印出来的 URL 带着 token。首次导航会用它换一个 `HttpOnly` cookie，并重定向到不带 token 的路径，所以地址栏、历史和书签保持干净，同时每个子资源都得到授权。登记到非回环监听时，stderr 会输出 `serving over LAN at <origin>`。

空闲窗口（默认 600 秒）内没有活动时，守护进程退出：没有授权请求、没有打开的流、没有挂着的 follower。可见的 Markdown 页面或目录索引会持有一条流让它活着；隐藏的标签页不会。没有 `~/.openx` 时，打印出的 URL 只活到守护进程退出，所以发到手机上的链接过了这个窗口就失效。传 `--idle 0` 关掉这个退出，用 `openx status` 看剩余时间。

## 持久链接

创建一次 `~/.openx`，守护进程就把注册表和 token 放在那里：同一个 URL 在空闲退出或重启后还能用，`openx restart` 能在升级后保留所有链接不变。状态文件权限 0600 且含 token，所以别把它放进备份；`openx stop` 会删掉它，这就是撤销链接的方式。`OPENX_STATE_DIR` 改变这个目录，而自定义 `OPENX_RUNTIME_DIR` 时链接默认只在运行时有效，除非显式设置该变量。

端口固定 8087，不会漂移。绑不上时，openx 会短暂重试、诊断谁占着它，并要求改用 `--port`，而不是悄悄换到一个会让已发出的链接失效的端口。

## 已知限制

- **四个活跃页面，之后轮询。** 一个可见的生成页面持有一条事件流；守护进程最多允许四条，第五个页面会收到 `event: poll`，改用每 5 秒一次的短请求刷新。这个上限避免页面流耗尽浏览器每个源的连接池——HTTP/1.1 下大约六个连接。
- **PDF、图片、音频或视频不会让守护进程存活。** 只有生成的页面能在不改动所服务字节的前提下携带保活流。长时间阅读或演示时用 `--idle 0`。
- **LAN 监听会被之后每次登记继承。** 绑定属于守护进程：一旦用 `--lan` 启动过，之后登记的每个路径——来自任何使用同一运行时目录的 shell——也能在网络上访问。每次这样的登记都会在 stderr 说明，`openx stop` 让机器回到回环。
- **SVG 在导航时下载。** 作为文档提供的 SVG 按附件处理，这样它无法在守护进程源上执行脚本。作为子资源时它保持 `image/svg+xml`，所以页面里的 `<img src="x.svg">` 仍然可用。
- **文件条目会暴露它的父目录。** `openx ~/notes/x.md` 经由 `~/notes` 提供服务，所以同级文件按名字在任何深度都可读——它下面没有可列举的内容，但 `openx ~/.ssh/id_rsa` 会把 `~/.ssh` 暴露给任何持有 token 的人。
- **提供的 `.html` 会带着 token cookie 运行自己的脚本。** 单文件报告和图表因此可用；这也意味着该页面能读取每一条登记，并发到任何地方。只服务你自己愿意打开的文件。
- **token 会短暂出现在进程表里。** 平台 opener 收到带 token 的 URL 作为参数，所以本地账户能在 opener 运行期间读到它。运行时目录是 0700，token 在首次加载后进入 cookie，这是剩下唯一还开着的本地通道。

## 文档

- [GLOSSARY.md](GLOSSARY.md) — 本项目使用的术语，以及它们在这里的含义。
- [docs/adr/0001-one-daemon-one-port.md](docs/adr/0001-one-daemon-one-port.md) — 为什么是一个共享守护进程和一个固定端口。
- [docs/adr/0002-registry-addressing.md](docs/adr/0002-registry-addressing.md) — 为什么按 id 寻址条目，而不是用一个被服务的根目录。
- [docs/adr/0003-embedded-assets.md](docs/adr/0003-embedded-assets.md) — 为什么高亮器和图表渲染器在二进制里。
- [docs/manual-checklist.md](docs/manual-checklist.md) — 自动化测试覆盖不到的十项浏览器检查。

## 开发

```sh
bun test                      # 纯函数、parity 账本和 shim
sh tests/e2e.sh               # CLI 与 HTTP 表面，黑盒
sh tests/package.sh           # npm tarball 安装与编译后的二进制
sh tests/channels.sh          # 每个分发渠道各跑一遍全套
sh tests/bench.sh --all       # 各渠道的冷热中位数
bun scripts/vendor-assets.ts --check   # vendored 资产与构建记录一致
```

端到端和打包测试套件会在临时运行时目录里、操作系统分配的端口上起自己的守护进程，所以既不会打扰你正在用的守护进程，也不依赖默认端口。`tests/parity-map.md` 记录旧 `yazi-serve` 套件的每条断言去了哪里，`tests/parity.test.ts` 用这份账本核对；`docs/performance.md` 按 release 记录基准数字。运行 openx 本身需要 Bun 1.4 或更新版本。

## 许可

MIT，见 [LICENSE](LICENSE)。
