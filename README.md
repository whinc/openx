# openx

简体中文 | [English](./README.en.md)

打开任意文件，用浏览器看：`openx report.md` 打印一条链接，Markdown 渲染成页面，目录、图片、PDF、单文件 HTML 各自按该有的样子打开，不用为它起一个静态服务器。

```console
$ openx report.md chart.png dashboard.html
http://127.0.0.1:8087/3x7kq9ab/report.md?token=…
http://127.0.0.1:8087/k2m9x1cd/chart.png?token=…
http://127.0.0.1:8087/7p4wq8ze/dashboard.html?token=…
```

加 `--lan` 打印局域网地址，同一网络里的手机、平板直接打开。最常见的用途是浏览 AI 产物：报告、图表、截图、PDF、单文件 HTML 散在临时目录里，用完即弃，不值得为每个文件装阅读器或起服务。

## 支持的文件

| 类型 | 格式 | 打开后 | 示例 | 效果 |
| --- | --- | --- | --- | --- |
| Markdown | `.md` | 渲染成页面：标题、表格、代码高亮（服务端完成）、mermaid 图 | [gfm.md](examples/gfm.md) | [![Markdown 渲染页](examples/screenshots/md.png)](examples/screenshots/md.png) |
|  | `.markdown` |  | [sample.markdown](examples/sample.markdown) | [![Markdown（.markdown）渲染页](examples/screenshots/markdown-ext.png)](examples/screenshots/markdown-ext.png) |
| 目录 | 任意目录 | 左侧目录树、右侧所选文件：默认打开目录的 README，点文件夹名进入该目录页（默认打开它的 README），点文件夹图标或行其余位置就地展开，点文件换右侧内容，点目录树头部标题回到根目录，面包屑回到上层 | [tree/](examples/tree/) | [![目录页](examples/screenshots/directory.png)](examples/screenshots/directory.png) |
| 网页 | `.html` | 按网页打开，自带样式与脚本照常执行，所以单文件报告和图表能用；页面里的相对链接也会跳转，点到 Markdown 时在预览里直接渲染（不带外壳） | [report.html](examples/report.html) | [![单文件 HTML 报告](examples/screenshots/html.png)](examples/screenshots/html.png) |
| 图片 | `.png` | 固定尺寸适配查看器，点击全屏查看，可缩放、拖动；左右方向键或页内按钮切换同目录图片（含 SVG） | [chart.png](examples/chart.png) | [![图片（PNG）](examples/screenshots/png.png)](examples/screenshots/png.png) |
|  | `.jpg` |  | [sample.jpg](examples/sample.jpg) | [![图片（JPEG）](examples/screenshots/jpg.png)](examples/screenshots/jpg.png) |
|  | `.gif` |  | [sample.gif](examples/sample.gif) | [![图片（GIF）](examples/screenshots/gif.png)](examples/screenshots/gif.png) |
|  | `.webp` |  | [sample.webp](examples/sample.webp) | [![图片（WebP）](examples/screenshots/webp.png)](examples/screenshots/webp.png) |
|  | `.avif` |  | [sample.avif](examples/sample.avif) | [![图片（AVIF）](examples/screenshots/avif.png)](examples/screenshots/avif.png) |
| 矢量图 | `.svg` | 包装页里按图片显示，文件里带的脚本不会执行 | [icon.svg](examples/icon.svg) | [![SVG 包装页](examples/screenshots/svg.png)](examples/screenshots/svg.png) |
| PDF | `.pdf` | 浏览器内置阅读器，可翻页与缩放 | [report.pdf](examples/report.pdf) | [![PDF 阅读](examples/screenshots/pdf.png)](examples/screenshots/pdf.png) |
| 音视频 | `.mp4` | 播放器直接播放，可拖动进度 | [clip.mp4](examples/clip.mp4) | [![视频播放（MP4）](examples/screenshots/mp4.png)](examples/screenshots/mp4.png) |
|  | `.webm` |  | [sample.webm](examples/sample.webm) | [![视频播放（WebM）](examples/screenshots/webm.png)](examples/screenshots/webm.png) |
|  | `.mov` |  | [sample.mov](examples/sample.mov) | [![视频播放（MOV）](examples/screenshots/mov.png)](examples/screenshots/mov.png) |
|  | `.mp3` |  | [tone.mp3](examples/tone.mp3) | [![音频播放（MP3）](examples/screenshots/mp3.png)](examples/screenshots/mp3.png) |
|  | `.wav` |  | [tone.wav](examples/tone.wav) | [![音频播放（WAV）](examples/screenshots/wav.png)](examples/screenshots/wav.png) |
|  | `.m4a` |  | [sample.m4a](examples/sample.m4a) | [![音频播放（M4A）](examples/screenshots/m4a.png)](examples/screenshots/m4a.png) |
| 表格 | `.csv` | 首行作表头，表头吸顶；引号、引号内换行按原样；大表流式完整显示 | [data.csv](examples/data.csv) | [![CSV 表格](examples/screenshots/csv.png)](examples/screenshots/csv.png) |
|  | `.tsv` |  | [sample.tsv](examples/sample.tsv) | [![TSV 表格](examples/screenshots/tsv.png)](examples/screenshots/tsv.png) |
| Notebook | `.ipynb` | 按单元格顺序显示 Markdown、代码与已保存的输出：图片内联、错误标红、长输出折叠 | [analysis.ipynb](examples/analysis.ipynb) | [![Notebook 页](examples/screenshots/ipynb.png)](examples/screenshots/ipynb.png) |
| 代码与文本 | `.ts` | 带行号与语法高亮；diff 有增删配色；不认识的扩展名按纯文本显示，不会被下载 | [app.ts](examples/app.ts) | [![代码页（TypeScript）](examples/screenshots/ts.png)](examples/screenshots/ts.png) |
|  | `.py` |  | [sample.py](examples/sample.py) | [![代码页（Python）](examples/screenshots/py.png)](examples/screenshots/py.png) |
|  | `.json` |  | [sample.json](examples/sample.json) | [![代码页（JSON）](examples/screenshots/json.png)](examples/screenshots/json.png) |
|  | `.yaml` |  | [sample.yaml](examples/sample.yaml) | [![代码页（YAML）](examples/screenshots/yaml.png)](examples/screenshots/yaml.png) |
|  | `.toml` |  | [sample.toml](examples/sample.toml) | [![代码页（TOML）](examples/screenshots/toml.png)](examples/screenshots/toml.png) |
|  | `.sql` |  | [sample.sql](examples/sample.sql) | [![代码页（SQL）](examples/screenshots/sql.png)](examples/screenshots/sql.png) |
|  | `.sh` |  | [sample.sh](examples/sample.sh) | [![代码页（Shell）](examples/screenshots/sh.png)](examples/screenshots/sh.png) |
|  | `LICENSE` |  | [LICENSE](examples/LICENSE) | [![纯文本页（无扩展名）](examples/screenshots/license.png)](examples/screenshots/license.png) |
| 其他 | `.zip` | 下载页显示文件图标、大小与下载按钮，点下载取得原文件 | [archive.zip](examples/archive.zip) | [![下载页（ZIP）](examples/screenshots/zip.png)](examples/screenshots/zip.png) |
|  | 二进制 |  | [sample.bin](examples/sample.bin) | [![下载页（二进制）](examples/screenshots/bin.png)](examples/screenshots/bin.png) |
|  | Office 文档 |  | [sample.docx](examples/sample.docx) | [![下载页（Office 文档）](examples/screenshots/docx.png)](examples/screenshots/docx.png) |

示例与截图都在 `examples/`：`openx examples/` 打开目录逐个点开，点图片看原图。Markdown 语法夹具见 [`examples/gfm.md`](examples/gfm.md)。

## 安装

macOS 或 Linux 装了 Homebrew 时：

```sh
brew install whinc/tap/openx
```

有 Bun 1.4 或更新版本时，从本仓库安装，取源码并链接一个 shim，不下载二进制：

```sh
bun install -g github:whinc/openx
```

没有 Bun 时用安装脚本，校验 `SHA256SUMS` 后写入 `~/.local/bin/openx`：

```sh
curl -fsSL https://github.com/whinc/openx/releases/latest/download/install.sh | sh
```

也可以从 Releases 下载 `openx-<os>-<arch>`（darwin、linux，arm64、x64），`chmod +x` 后使用。二进制约 65 MB，经 AOT 编译并裁剪了未用运行时；macOS 被隔离属性拦住时执行 `xattr -d com.apple.quarantine <文件>`。

升级：Homebrew 安装用 `brew upgrade openx`；其他方式用 `openx upgrade`，或 `bun update -g @whinc/openx`。`github:whinc/openx#v0.16.0` 固定某个 release。npm 尚未发布。

## 用法

```sh
openx report.md            # 渲染并在浏览器里打开，同时打印 URL
openx docs/ chart.png      # 每个路径一条 URL，按参数顺序逐个在浏览器打开
openx --lan report.md      # 打印局域网地址，手机扫过去的链接就能看
openx --no-open report.md  # 只打印 URL，不打开浏览器
openx --idle 0 report.md   # 会话不自动释放，适合长时间阅读
openx --disable-write docs/ # 登记为只读条目，即使开启写模式也不能改
openx examples/            # 仓库自带的样例，每种支持的类型各一个文件
```

stdout 只输出 URL，一行一条，可直接喂给脚本；警告写到 stderr。打开浏览器的工具缺失或打开失败时，stderr 多一行原因，URL 照常打印，退出码仍为 0。页面 URL 加 `?shell=0` 去掉外壳（顶栏、目录树、会话菜单），只留内容；HTML 预览 iframe 里点到的 Markdown 自动按无壳页渲染。

| 命令 | 作用 |
| --- | --- |
| `openx ls` | 列出当前登记的条目和 id |
| `openx url <id>` | 重新打印某条的带 token URL |
| `openx close <id>` | 撤销一条，其余继续服务 |
| `openx close --all` | 一次撤销全部，守护进程继续跑 |
| `openx stop` | 关掉守护进程，撤销所有链接 |
| `openx restart` | 重启守护进程，链接不变 |
| `openx upgrade` | 装最新 release 再重启 |

`openx --help` 列出全部参数。

## 配置

配置文件是可选的 TOML，位于 `~/.openx/config.toml`；不存在时全部使用默认值。修改后执行 `openx restart` 生效（`[hooks]` 由 CLI 每次打开时读取，改完即生效）。

```toml
idle = 600
theme = "auto"
language = "en"
write = false
gitignore = false
hide_hidden = false
```

| 配置项 | 描述 | 默认值 |
| --- | --- | --- |
| `idle` | 会话无活动多少秒后释放文件监听与事件流；链接保留，打开时自动恢复（路径已不存在时显示释放页）；`0` 表示从不释放 | `600` |
| `theme` | 页面默认主题：`light`、`dark`、`auto`（跟随系统） | `auto` |
| `language` | 页面界面语言：`en` 或 `zh-CN` | `en` |
| `write` | 允许在目录页里修改文件；默认只读，开启前读下面的写风险 | `false` |
| `gitignore` | 目录树和列表按 `.gitignore` 规则隐藏被忽略的文件；未开启隐藏时，被忽略的条目仍会列出，但以弱化（灰显）样式与普通条目区分。版本库与系统元数据（`.git`、`.DS_Store` 等）始终隐藏。目录树「设置」里的开关保存到浏览器，有记录时优先 | `false` |
| `hide_hidden` | 隐藏以 `.` 开头的文件和文件夹；与 `gitignore` 独立，可在目录树「设置」里单独开关 | `false` |

`--idle` 和 `OPENX_IDLE` 优先于配置文件；配置值非法时在 stderr 提示并回退默认值。守护进程启动时读取配置，改完执行 `openx restart` 生效。

### 打开钩子

在 `[hooks]` 里声明 `pre_open` / `post_open` 命令，每次 `openx <路径>` 打开本地路径时触发；子命令和 URL 参数不触发，未配置时行为与之前完全一致。命令经 `/bin/sh -c` 执行，目标路径通过环境变量 `$OPENX_PATH` 传入。

```toml
[hooks]
# 打开前同步执行：可在浏览器打开前调整文件内容
pre_open = ["bun ~/scripts/render.ts \"$OPENX_PATH\""]

[[hooks.pre_open]]
command = "prettier --write \"$OPENX_PATH\""
match = "*.md"
timeout = 5

[[hooks.post_open]]
command = "echo opened \"$OPENX_PATH\" >> /tmp/openx.log"
```

| 字段 | 描述 | 默认值 |
| --- | --- | --- |
| `command` | 经 `/bin/sh -c` 执行的命令；目标路径在 `$OPENX_PATH` | 必填 |
| `match` | 可选 glob：不含 `/` 时匹配文件名（如 `*.md`），含 `/` 时匹配完整路径（如 `**/docs/*.md`）；不匹配则跳过这条钩子 | 匹配所有路径 |
| `timeout` | `pre_open` 单条命令的超时秒数，超时后终止该命令并继续打开 | `10` |

每条钩子可以写成纯命令字符串，也可以写成带 `command`、`match`、`timeout` 的表（`[[hooks.pre_open]]` 或内联表）；`timeout` 只对 `pre_open` 生效，写在 `post_open` 上会提示并忽略。多条按声明顺序逐条执行，多路径时按参数顺序为每个路径匹配执行。`pre_open` 在路径校验后、登记会话与打印 URL 之前同步执行，失败（非零退出码、超时、命令不存在）只在 stderr 提示并继续打开；`post_open` 在打印 URL 并拉起浏览器之后后台执行，不阻塞 CLI 返回，其输出全部丢弃。`pre_open` 的输出转到 stderr，CLI 的 stdout 始终只有 URL。配置非法时在 stderr 提示并跳过该条或回退默认值。

## 要知道的

- 所有路径共用一个后台守护进程，默认端口 8087。会话空闲 10 分钟（`idle`）后释放监听和事件流，链接保留并在再次打开时自动恢复；`--idle 0` 从不释放。右上角会话切换器可释放单个会话或一键关闭全部已释放会话，`openx close` 直接永久撤销。
- 链接带 token，可发给同一网络的人，别发到公开场合。`openx ~/notes/x.md` 通过 `~/notes` 提供，别用它打开放着密钥的目录。
- 写模式默认关闭：`write = true` 并 `openx restart` 后目录条目才可写；`openx --disable-write <path>` 让单个条目保持只读，普通 `openx <path>` 不会解除，要恢复先 `openx close <id>` 再登记。文件条目始终只读。
- 可写目录页支持新建、重命名、移动、复制、删除和编辑，限制在登记目录内；删除移到系统废纸篓（macOS `~/.Trash`，Linux `$XDG_DATA_HOME/Trash`）。只有合法 UTF-8、非二进制且不超过 2 MiB 的文件可编辑；保存原子替换，磁盘文件被外部改动时提示冲突，不覆盖。
- 写模式开启并绑定非 loopback 地址时会警告：网络上的任何人都能改文件，同源 HTML 页面也能调用写接口。

要托管站点、HTTPS 或缓存头，用 `caddy` 或 `nginx`；openx 只把本机文件变成一条能打开的链接。

设计取舍见 [docs/adr](docs/adr)，术语见 [GLOSSARY.md](GLOSSARY.md)。参与开发见 [CONTRIBUTING.md](CONTRIBUTING.md)。

## 许可

MIT，见 [LICENSE](LICENSE)。