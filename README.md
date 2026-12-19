# openx

简体中文 | [English](./README.en.md)

打开任意文件，用浏览器看：`openx report.md` 打印一条链接，Markdown 渲染成页面，目录、图片、PDF、单文件 HTML 各自按该有的样子打开，不用为它起一个静态服务器。

```console
$ openx report.md chart.png dashboard.html
http://127.0.0.1:8087/f/3x7kq9ab/report.md?token=…
http://127.0.0.1:8087/f/k2m9x1cd/chart.png?token=…
http://127.0.0.1:8087/f/7p4wq8ze/dashboard.html?token=…
```

加 `--lan`，打印的就是局域网地址，同一网络里的手机、平板打开就能看。最常见的用法是浏览 AI 产物：它生成的报告、图表、截图、PDF、单文件 HTML 散在临时目录里，用完即弃，不值得为每一个装阅读器或起服务。

## 支持的文件

| 类型 | 格式 | 打开后 | 示例 | 效果 |
| --- | --- | --- | --- | --- |
| Markdown | `.md` | 渲染成页面：标题、表格、代码高亮（服务端完成）、mermaid 图 | [gfm.md](examples/gfm.md) | [![Markdown 渲染页](examples/screenshots/md.png)](examples/screenshots/md.png) |
|  | `.markdown` |  | [sample.markdown](examples/sample.markdown) | [![Markdown（.markdown）渲染页](examples/screenshots/markdown-ext.png)](examples/screenshots/markdown-ext.png) |
| 目录 | 任意目录 | 左侧目录树、右侧所选文件：默认打开目录的 README，点文件夹名进入该目录页（默认打开它的 README），点文件夹图标或行其余位置就地展开，点文件换右侧内容，面包屑回到上层 | [tree/](examples/tree/) | [![目录页](examples/screenshots/directory.png)](examples/screenshots/directory.png) |
| 网页 | `.html` | 按网页打开，自带样式与脚本照常执行，所以单文件报告和图表能用 | [report.html](examples/report.html) | [![单文件 HTML 报告](examples/screenshots/html.png)](examples/screenshots/html.png) |
| 图片 | `.png` | 就地显示，浏览器自己的图片视图 | [chart.png](examples/chart.png) | [![图片（PNG）](examples/screenshots/png.png)](examples/screenshots/png.png) |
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

表格里的示例链接与截图都来自 `examples/`：`openx examples/` 打开整个目录，点任意示例就能直接看效果，截图也是改完之后的回归参照，点图片可单独打开原图。Markdown 的完整语法夹具在 [`examples/gfm.md`](examples/gfm.md)（frontmatter 指向 GFM 规范）；每类扩展语法另用独立 `.md` 文件，并在本表登记一行。

## 安装

有 Bun 1.4 或更新版本时，从本仓库装——取源码、链接一个 shim，不下载二进制：

```sh
bun install -g github:whinc/openx
```

没有 Bun 用安装脚本，校验 `SHA256SUMS` 后写入 `~/.local/bin/openx`：

```sh
curl -fsSL https://github.com/whinc/openx/releases/latest/download/install.sh | sh
```

也可以从 Releases 下载 `openx-<os>-<arch>`（darwin、linux，arm64、x64）自己 `chmod +x`。二进制 90 MB 到 110 MB，首次启动要几秒；macOS 上被隔离属性拦住时，`xattr -d com.apple.quarantine <文件>` 清一次。

升级：`openx upgrade`，或 `bun update -g @whinc/openx`。`github:whinc/openx#v0.7.0` 固定某个 release。npm 还没发布。

## 用法

```sh
openx report.md            # 渲染并在浏览器里打开，同时打印 URL
openx docs/ chart.png      # 每个路径一条 URL，按参数顺序，浏览器只打开第一个
openx --lan report.md      # 打印局域网地址，手机扫过去的链接就能看
openx --no-open report.md  # 只打印 URL，不打开浏览器
openx --idle 0 report.md   # 会话不自动释放，适合长时间阅读
openx --disable-write docs/ # 登记为只读条目，即使开启写模式也不能改
openx examples/            # 仓库自带的样例，每种支持的类型各一个文件
```

stdout 只有 URL，一行一条，所以可以直接喂给脚本；警告写到 stderr。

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

配置文件是可选的 TOML，位于 `~/.openx/config.toml`；不存在时全部使用默认值。修改后执行 `openx restart` 生效。

```toml
idle = 600
theme = "auto"
language = "en"
write = false
```

| 配置项 | 描述 | 默认值 |
| --- | --- | --- |
| `idle` | 会话无活动多少秒后释放其文件监听等资源；链接保留并显示释放页，可点击恢复；`0` 表示从不释放 | `600` |
| `theme` | 页面默认主题：`light` 亮色、`dark` 深色、`auto` 跟随系统 | `auto` |
| `language` | 页面界面语言：`en` 英文、`zh-CN` 简体中文 | `en` |
| `write` | 是否允许在目录页里修改文件（重命名、移动、删除、新建、复制、编辑）；默认只读，开启前请读下面的写风险 | `false` |

命令行 `--idle` 和 `OPENX_IDLE` 优先于配置文件；配置值非法时会在 stderr 提示并回退默认值。配置文件在守护进程启动时读取，改完执行 `openx restart` 生效。

## 要知道的

所有路径共用一个后台守护进程，端口固定 8087；默认空闲 10 分钟没有活动就释放对应会话（关闭文件监听与事件流等资源），链接保留并在访问时显示释放页与恢复按钮；恢复后继续使用原地址。会话切换器（页面右上角）列出全部会话，每行可释放或恢复，顶部按钮可一键永久关闭所有已释放会话；`openx close` 直接永久撤销。可在 `~/.openx/config.toml` 调整 `idle`，或临时用 `--idle 0` 从不释放。链接里带 token，可以发给同一网络里的人，别发到公开的地方。`openx ~/notes/x.md` 是经由 `~/notes` 提供的，所以别拿它打开放着密钥的目录。

写模式默认关闭：只有把 `write = true` 写进配置并 `openx restart` 后，目录条目才可写；单个条目可用 `openx --disable-write <path>` 保持只读，重启后仍然保留，重跑普通 `openx <path>` 不会解除标记（需先 `openx close <id>` 再重新登记）；对已有目录条目的子路径使用该标志会折叠进该容器并把整个容器条目标为只读（标记是条目级的）。文件条目始终只读。可写目录页在树上方和行菜单里提供 New file / New folder：新条目默认命名为 `untitled` / `untitled folder`，重名时用 `-1`、`-2` 递增，创建后直接进入行内重命名并选中；新文件同时登记为可编辑，行内重命名完成、取消或冲突结束后自动打开编辑模式（文件夹只重命名），创建后既能改名也能直接编辑。行菜单还提供 Duplicate（文件和文件夹都可复制）：文件副本命名为 `name copy.ext`（多扩展名按最后一段扩展名拆分，无扩展名 `name copy`），文件夹递归复制为 `name copy`，重名时递增为 `name copy 2.ext` / `name copy 2`，绝不覆盖已有条目；副本保留内容与权限，符号链接按链接本身复制而不跟随；复制完成后树中选中新副本；可编辑源文件的副本会立刻登记为可编辑（副本行菜单直接出现 Edit），当前标签页不弹横幅，其他标签页仍收到 SSE 提示。行内重命名也可用 F2、行末菜单按钮或右键菜单的 Rename 触发（输入框聚焦时不触发快捷键）；单文件重名默认拒绝，确认后可替换，目录重名冲突整体中止并提示冲突项。文件或文件夹可直接拖到树里的目标文件夹完成移动，也可从行菜单的 Move to… 输入相对路径，输入时实时补全磁盘上已有目录；目标只能是已存在的真实目录，符号链接目标、根外路径和把文件夹移入自身子树都会被拒绝，移动中状态栏显示进行状态，失败时提示错误并恢复树。移动冲突规则与重命名一致：默认拒绝，单文件可确认替换，目录冲突整体中止；跨目录移动保留内容与权限，移动后的条目及子树在树中刷新并选中；根内重命名或移动遇跨设备（EXDEV）时回退为复制后删除，复制失败会清理目标、源删除失败会明确报错。当前打开的文件或其父目录被重命名或移动时，地址栏 `?file=` 与右栏按新路径重新拉取并替换预览内容（不整页刷新），树顺序、筛选和展开状态保持，当前标签页不弹变更横幅而其他标签仍收到 SSE 提示。原子保存产生的 `.openx-tmp-*` 临时文件事件会被监听与自身变更抑制忽略，不会闪出横幅。写操作严格限制在所登记目录根内：客户端只传相对路径，服务端逐段用 realpath 校验父目录、目标和源，不跟随符号链接（符号链接条目本身可重命名）；新条目独占创建，已存在报冲突；服务端错误按种类返回：编辑基线过期是 409 `save-conflict`，保存时目标变为目录等不是可编辑普通文件的情况返回 415 `not-editable`，废纸篓移动失败返回 `trash-failure` 并保留底层状态码。编辑用同目录临时文件原子替换；删除走行菜单的 Delete 或聚焦行上的 Delete/Backspace（输入框聚焦时不拦截）：文件与空目录一次确认，非空目录二次确认并说明将影响的文件/文件夹数量；条目移入系统废纸篓（macOS `~/.Trash`，Linux `$XDG_DATA_HOME/Trash` 并按 freedesktop 规范写 `.trashinfo`），重名时在废纸篓内递增避让，跨设备时复制后删除兜底，任一步失败只报错误、绝不降级为永久删除；删除后树中移除该行，删除当前打开的文件或其父目录时右栏显示 File deleted 空态并移除 `?file=`，当前标签页不弹变更横幅，其他标签仍走 SSE 提示。可编辑文件由服务端判定为合法 UTF-8、非二进制且不超过 2 MiB（结果按 `mtimeMs` + `size` 缓存并在变化时重检，避免列表和渲染重复读取，判定仍以字节为准）；可写目录页的右栏文件操作区和文件行菜单提供 Edit，只读模式、只读条目、文件条目和不可编辑文件不显示入口（不可编辑文件在右栏说明原因）。编辑用原生等宽 textarea，Save/Cancel 或 Cmd/Ctrl+S 显式保存，不自动保存；有未保存改动时页内跳转和关闭/刷新会要求确认丢弃。保存走同目录临时文件加 rename 原子替换并保留原权限，不原地写 inode（硬链接不修改根外内容），并携带加载时的 mtime+size 基线：磁盘文件被外部修改时返回冲突且不写入，界面提供 Reload（丢弃本地改动重载）或 Overwrite（确认后先 `edit-load` 取最新基线再重试保存，服务端始终校验基线、不绕过冲突检查），成功保存返回新基线。编辑期间该文件被外部修改时显示“磁盘上的文件已变化”提示而非刷新横幅；本标签页自身保存不弹横幅，其他标签页仍按既有行为收到 SSE 提示。删除移到系统废纸篓。只读模式、只读条目和文件条目页面不渲染任何写入口或写脚本钩子，写接口返回 403。写模式开启时，绑定非 loopback 地址会在启动时向 stderr 打印警告：明文网络上的任何人都能改文件；并且同源打开的 HTML 页面共享 origin 的 token，可以调用写接口——这正是写模式必须明确开启的原因。

要托管真正的站点、要 HTTPS 或缓存头，用 `caddy`、`nginx`。openx 只负责把本机的一个文件变成一条能打开的链接。

设计取舍见 [docs/adr](docs/adr)，术语见 [GLOSSARY.md](GLOSSARY.md)。

## 许可

MIT，见 [LICENSE](LICENSE)。