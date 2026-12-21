# 用 Bun Shell 替换 tests/e2e.sh 的可行性调研

日期：2026-12-18　环境：macOS arm64（Darwin 27.0.0）、Bun 1.4.5、/bin/sh = GNU bash 3.2.57。
被测仓库：openx 仓库工作树。

## 结论摘要

**不建议用 Bun Shell 替换 `tests/e2e.sh`，也不要把 `e2e.sh` 改写成 `bun tests/e2e.sh` 的 .sh 脚本。**

1. **Bun Shell 不是 POSIX sh 的替代品，现有脚本跑不起来。** 实测 Bun 1.4.5 的 Bun Shell 不支持 `tests/e2e.sh` 大量依赖的语法：函数定义、`case`、`while`/`for`、`$(( ))`、heredoc、`&` 后台、`wait`/`$!`、`trap`、`!` 取反，以及 `${var:-default}`、`${var%%...}`、`${#var}` 等参数展开；`set -u`、`trap` 会被当成不存在的命令静默失败（`bun: command not found`），错误后脚本继续执行并可能以 0 退出。这些不是小修补能绕过的，意味着必须整体改写成 TS/JS 或继续留在 sh。
2. **性能上 Bun Shell 没有收益，局部还更慢。** Bun Shell 调外部命令（`grep`/`cat`）比 bash fork/exec 快约 1.6–1.8 倍，但 `printf` 不是 Bun 内建命令，200 次耗时从 bash 内建的 17.5ms 变成 246ms（慢约 14 倍），而 `tests/e2e.sh` 里有 281 处 `printf`。另外 Bun 进程启动比 sh 慢（`bun -e 0` 约 6.9ms vs `sh -c true` 约 4.3ms）。当前全量套件 real 24.82s（并行 11 分片，749 ok），其中大头是真实等待、CLI 启动与 HTTP/页面渲染，不是 shell 解释器。
3. **可维护性收益只存在于“完整 TS 重写”，且代价高。** TypeScript 可以提供结构化断言、helper、JSON/字符串解析替代 grep/sed/awk、`Bun.spawn` 管理后台进程与信号等收益，但这是把 3099 行、749 条断言、23 个 shell 函数、11 个并发分片全部重写，回归风险高；还要同步修改 `tests/channels.sh`、`package.json`、`.github/workflows/release.yml` 对 `sh tests/e2e.sh` 的调用与输出格式依赖。为一份 24.8 秒的端到端套件付出这个成本不划算。
4. **建议：保持 POSIX sh 主体。** 若要做局部改进，优先减少 `core` 分片内的外部进程链（`grep`/`sed`/`awk`/多次重定向）与并行争用，而不是换壳；如果未来确实要迁 TS，只做渐进迁移（先迁低风险分片、保留输出契约、双向对照），不要把 Bun Shell .sh 模式当中间态。

---

## 一手来源

- Bun 官方 Shell 文档（仓库内随 `bun-types` 分发）：
  `node_modules/bun-types/docs/runtime/shell.mdx`
  - Features（第 21 行起）：glob、template literal、插值默认转义、`.sh` 文件加载、Rust lexer/parser/interpreter。
  - Redirection（第 127 行起）、Piping（第 225 行起）、Command substitution（第 249 行起）；其中第 270–297 行提醒：因为使用模板字符串的 `raw` 属性，反引号命令替换不工作，要用 `$(...)`。
  - Environment variables（第 300 行起）、Reading output（第 398 行起）。
  - Builtin Commands（第 460 行起）：只实现 `cd ls rm echo pwd bun cat touch mkdir which mv exit true false yes seq dirname basename`，其余走 PATH。
  - Utilities `$.braces`/`$.escape`（第 489 行起）、`.sh` file loader（第 528 行起）、Implementation notes（第 556 行起：“does not invoke a system shell like /bin/sh… runs in the same Bun process”）、Security（第 562 行起：所有插值变量按单字符串字面量处理）。
  - 在线地址：https://bun.com/docs/runtime/shell
- 类型定义：`node_modules/bun-types/shell.d.ts` —— `ShellPromise`（第 90 行起）只有 `cwd/env/quiet/lines/text/json/arrayBuffer/blob/nothrow/throws`；`ShellOutput`（第 299 行起）只有 `stdout/stderr/exitCode`，**没有 pid、kill、signal 或后台任务句柄**。
- 被测脚本与调用方：
  - `tests/e2e.sh`（3099 行；`set -u` 在第 13 行，`trap 'cleanup' EXIT INT TERM` 在第 18 行，23 个函数，11 个分片，749 条 `ok` 断言）。
  - `tests/channels.sh:75`：`OPENX_E2E_CLI="$2" sh "$repo/tests/e2e.sh" >"$3" 2>&1`，随后按 `^ok  `/ `^not ok` 计数并断言 >= 380。
  - `package.json:19`：`"e2e": "sh tests/e2e.sh"`。
  - `.github/workflows/release.yml:93`：`run: sh tests/e2e.sh`。

> 下列行为均在 Bun 1.4.5 上用探针实测（`bun file.ts` 与 `bun file.sh`），探针源码与命令见文末附录。

---

## 1. Bun Shell 能力与限制 vs tests/e2e.sh

### 1.1 支持的语法（实测）

| 能力 | Bun Shell 结果 | e2e.sh 使用情况 | 备注 |
| --- | --- | --- | --- |
| 变量赋值/展开 `x=hello; echo $x` | 支持 | 大量 | 只支持 `$x` 简单形式 |
| 变量来自命令替换 `x=$(echo hi)` | 支持，且尾部换行会被去掉 | 大量 | 与 sh 的 `$()` 一致；但 JS `.text()` 保留尾部换行（实测 `echo hello` -> `"hello\n"`） |
| 环境变量前缀 `FOO=bar cmd`、`export` | 支持（外部命令与 `sh -c` 可见） | 大量（`OPENX_RUNTIME_DIR=... "$cli_bin"` 等） | 实测 `FOO=local echo $FOO` 中展开为空，前缀变量在同一条模板字符串的 `$FOO` 中不可见，需注意 |
| 管道 `|` | 支持 | 大量 | 退出码同 sh 无 pipefail：`false|true` rc=0，`true|false` rc=1 |
| 重定向 `>`、`2>`、`2>&1`、`&>`、`<` | 支持，路径可插值 | 大量（`2>"$tmp/..."`、`>/dev/null`） | 需注意 `echo x >&2` 简写实测报 Redirection with no file，文档只列 `1>&2`/`2>&1` |
| 条件 `if/elif/else/fi` + `[ ]`/`test` + `&&`/`||` | 支持 | 少量（`if [ -f ]` 等，大量用 `&& pass || bad`） | `[ ! -s file ]` 可用 |
| 命令替换 `$(...)` | 支持 | 801 处 `$(` | 见 raw 模板字符串注意事项 |
| 子 shell `( ... )` | 支持 | 少量（如 `(cd "$repo" && ...)`） | 需逐处确认 cd 隔离 |
| 花括号展开 `{a,b}` | 支持 | 少量 | 文档 §Utilities |
| 外部命令 `grep/sed/awk/curl/sleep/kill/ln/mkfifo/...` | 走 PATH 执行 | 大量 | `kill` 是外部命令，参数需 JS/变量传入，无内置 signal API |
| 插值安全转义、数组插值 | 支持；数组逐项作为独立参数，字符串整体作为单参数（不拼命令注入） | 可替代引号拼接 | `{ raw: "..." }` 只是跳过 JS 转义，Bun Shell 仍会展开 `$HOME`、反引号（实测），是潜在脚坑 |

### 1.2 不支持 / 语义不同的语法（对 e2e.sh 是硬阻塞）

| POSIX sh 特性 | Bun Shell 实测结果 | e2e.sh 依赖位置 |
| --- | --- | --- |
| 函数定义 `f() { ...; }` | **语法解析失败**：`Unexpected token: (` | 23 个函数：`pass/bad/cleanup/free_port/req/code/id_of/url_path/changes_in/wait_changes/want/cli_reg/cli_cmd/status_of/hget/sse_open/gi_cli/p_cli/p_reg/cfg_cli/trash_path/w_cli/w_reg`（如 `tests/e2e.sh:20-65`、`:751-760`、`:912`、`:1760` 等） |
| `case ... in ... esac` | **解析失败**：`Unexpected ')'` | 75 处（URL/状态码/输出模式匹配） |
| `while ... do ... done` / `for ... do ... done` | **不支持**：被当成不存在的命令（`bun: command not found: while/for/do/done`），继续执行，极易静默通过/假失败 | 25 处 `while`、43 处 `for`：分片轮询、`wait_changes`、等待 server.json、等待 idle 退出等 |
| 算术展开 `$((...))` | **解析失败**：`expected a command or assignment but got: "CmdSubstEnd"` | 计数器、超时循环、时间差（如 `:20-21`、`:55-60`、`:1326-1340`） |
| 后台任务 `&`、`$!`、`wait` | **明确报错**：`Background commands "&" are not supported yet.`；`$!` 不展开；`wait` 不支持 | 分片子进程（`:95`）、attach 后台（`:1244,1261,1282`）、slow/vanishing fixture（`:1320,1360`）、并发冷启动（`:1476,1478`）、`sleep 30 &` 锁占用（`:1535,1560,1681`）、SSE `curl ... &`（`:1763,1766,1894,1971,1974,2025,2777,2868,2990`） |
| `trap 'cleanup' EXIT INT TERM` | **不支持**：`bun: command not found: trap`，cleanup 根本不会执行，且不改变退出码 | `:18` 的 `trap` 与 `:26-36` 的 `cleanup`（杀 child/extra pids、按 `rt*/server.json` 杀 daemon、清临时目录、支持 `OPENX_KEEP_TMP`）——不跑会残留 daemon 与临时目录 |
| heredoc `cat <<'EOF'` | **不支持**：把 `<<'EOF'` 当重定向文件名，报 No such file or directory: EOF... | 5 处：`:459` ipynb 夹具、`:1272/1388/1404` opener stub、`:1867` `.gitignore` |
| 参数展开 `${v:-default}`、`${v%%...}`、`${v##...}`、`${#v}` | **不支持/不展开**：在 .sh 文件里原样输出 `${FOO:-def}`、`${u%%?*}`、`${#id}`；在 TS 模板字符串里会先被 JS 当插值，报 ReferenceError 或语法错 | 20 处 `%%\?*}`（抠 URL 参数）、`:-}` 5 处、`##*token=}` 4 处、`#http://}`/`#*/f/}` 等，以及 `:383` 的 `${#npm_id}` 长度检查 |
| 特殊变量 `$?`、`$$`、`$#`、`$@` | 均不展开，原样输出（`$0`/`$1` 在 .sh 文件里可用） | 脚本各处用 `rc=$?`、`[ $# -ge 2 ]`、`"$@"`（如 `:42-43`、`:1760-1765`） |
| `! cmd` 取反 | **不支持**：`bun: command not found: !` | 命令行 `!` 不可用（`[ ! -s file ]` 在 [] 内可用） |
| `set -u` | **不支持**：`bun: command not found: set`，脚本继续 | `:13` 的 `set -u`（typo 防护失效） |
| `eval` | 不支持 | 分片 driver 用 `eval "pid_$s=$!"`（`:97,101`）；TS 里不需要 |
| `local` | 不支持（实测作为命令未找到处理） | e2e.sh 未用 `local` 关键字（已查） |
| `printf` 内建 | **不是内建**，实际执行 `/usr/bin/printf` | 281 处，性能差异见 §2 |
| `pwd -P` | 内建 `pwd` 拒绝参数：`pwd: too many arguments`；`pwd` 返回逻辑路径（`/tmp` 而非 `/private/tmp`） | `:686,748,749` 用 `pwd -P` 解析真实路径，macOS 下必须物理路径；Bun Shell 需改用 `/bin/pwd -P` 或 JS realpath |
| `ls -l` 格式 | Bun 自实现 `ls`，`ls -l /etc/hosts | cut -c1-10` 这次得到 `-rw-r--r--` 与模式位兼容，但输出列/顺序并非 BSD/GNU ls（实测列宽不同） | `:159`、`:163`、`:2542` 等用 `ls -l ... | cut -c1-10` 判 0600；失败详情里也有 `$(ls "$tmp/rt-attach")`（`:1291`） |

补充：
- 在 `.sh` 文件模式下（`bun script.sh`）与 TS 的 `$` 模板字面量下，上述缺失行为一致；Bun 文档的 `.sh` file loader 只是用同一个 Bun Shell 解释器，不是 bash 兼容层。
- 脚本出错不会中止（实测 `.sh` 中 `false; echo after` 仍执行并 rc=0）；e2e 依赖显式 `rc=$?` 与 `&&/||` 记录失败，不能依赖 Bun Shell 的默认 throw（TS `$` 默认抛异常，但需要在每处 `.nothrow()` 或全局 `$.nothrow()`）。
- Bun Shell 的 `raw` 模板字符串规则（文档 `shell.mdx:270-297`）：因为内部读的是 template literal 的 `raw` 属性，JS 侧反斜杠转义与普通模板字符串不同；把 shell 代码嵌入 TS 时，反斜杠与美元花括号的转义容易写错。

### 1.3 结论

Bun Shell 适合“在 JS 里跑几条短命令并拿输出”的场景（docs 的 Getting started/Piping/Reading output），而不是执行 3099 行真实端到端测试脚本。`tests/e2e.sh` 的控制流、后台进程、信号清理、参数展开和 5 个 heredoc 都是它的空白区；**用 Bun Shell 直接替换需要先重写成 TS 逻辑，Bun Shell 只作为其中少量外部命令的糖**。

---

## 2. 性能

### 2.1 微基准（Bun 1.4.5，macOS arm64）

复现脚本见 §5。以下为实测（多次运行有 ±10–40% 波动，数量级稳定）：

| 项目 | 命令 | 实测 | 说明 |
| --- | --- | --- | --- |
| sh 启动 | `sh -c true` ×20 | 61ms（中位 4.3ms/次） | 系统 bash 3.2 |
| Bun 启动 | `bun -e '0'` ×20 | 126ms（中位 6.9ms/次） | 约 1.6 倍 |
| CLI 基础启动 | `bun src/main.ts --version` ×5 | 中位 42.8ms | 含模块加载 |
| CLI 冷启动注册 | `OPENX_RUNTIME_DIR=... bun src/main.ts --no-open --port P notes.txt` | 103ms | 第 1 次启动 daemon |
| CLI 热注册 | 同上，daemon 已存在 | 45–47ms | 3 次 |
| CLI status / stop | 同上 | 44ms / 94ms | |
| sh 内建 `printf` 200 次 | `i=0; while ...; do printf 'x' >/dev/null; ...` | **17.5ms**（0.09ms/次） | bash 3.2 内建 |
| Bun.$ `printf` 200 次 | `for(...) await $`printf x`.quiet()` | **246.1ms**（1.23ms/次） | printf 是外部命令，慢约 14 倍 |
| sh 外部 `cat /etc/hosts` 200 次 | sh 循环 | 393.3ms（1.97ms/次） | fork/exec |
| Bun.$ `cat /etc/hosts` 200 次 | `$`cat ...`.quiet()` | 224.1ms（1.12ms/次） | 约快 1.75 倍 |
| Bun.spawn `cat /etc/hosts` 200 次 | `Bun.spawn(["cat",...],{stdout:"ignore"}).exited` | 199.2ms | 约快 2 倍 |
| sh 外部 `grep -q x /etc/hosts` 200 次 | sh 循环 | 403.7ms（2.02ms/次） | |
| Bun.$ `grep -q x /etc/hosts` 200 次 | `$`grep ...`.quiet()` | 249.7–349.9ms（1.25–1.75ms/次） | 快约 1.2–1.6 倍 |
| Bun.spawn `grep` 200 次 | `Bun.spawn([...]).exited` | 244.5ms | |
| Bun.$ `echo x` 200 次 | 内建 | 6.2ms（0.03ms/次） | 与 sh 内建相近（sh echo 500 次 13.8ms） |
| Bun.$ `cat` 200 次 | 文档列 cat 内建，实测 224ms | 1.12ms/次 | 与该次 Bun.$ 外部 cat 相当量级 |
| JS 读文件替代 cat | `await Bun.file("/etc/hosts").text()` 200 次 | 4.9ms（0.025ms/次） | 用 JS 替代外部命令可完全消掉进程开销 |
| `while [ ]` / `for` 等控制流 | Bun Shell 不支持 | — | 无性能可比 |

**关键对比：**
- Bun Shell 的外部进程启动比 bash 3.2 的 fork/exec 快约 1.6–1.8 倍；如果脚本大量外部命令，换成 Bun.$ 执行同样外部命令会略快。
- 但 e2e.sh 中最高频的 `printf`（281 处）在 Bun Shell 里从内建变成外部进程，**单条慢约 14 倍**；按字面把 281 处 `printf` 换过去会明显变慢。
- 真正能提速的是 TS 重写时用字符串/文件 API 替代 `grep/sed/awk/cat/printf/head/tr/cut` 等进程（200 次读文件从 200–400ms 降到 4.9ms），而不是改用 Bun Shell 语法。
- Bun.$ 的 `ShellPromise` 没有 pid/kill（`shell.d.ts:90`），后台进程（attach、SSE、fixtures、sleep 占用、进程竞争）只能用 `Bun.spawn` 或由 Bun Shell 调 `sh -c '... &'` 并自己从文件/日志找 pid——后者把测试逻辑又塞回 sh，得不偿失。

### 2.2 tests/e2e.sh 当前时间分布

实测（2026-12-18，本机）：

- **全量**：real 24.82s，user 18.96s，sys 38.32s；749 条 `ok`，0 failure。（`/usr/bin/time -p sh tests/e2e.sh`）
- **分片并发计时**（同时跑 11 个 `E2E_SHARD=<name>`）：
  core 24.71s、write 17.43s、serving 17.20s、restart 16.53s、cli 15.95s、attach 15.62s、stalled 14.29s、locks 12.36s、streams 11.40s、gitignore 9.74s、idle 8.02s。
  各分片断言数：core 314、write 183、serving 119、cli 41、restart 35、attach 18、gitignore 13、stalled 11、locks 6、streams 5、idle 4。
- **core 单独跑**（无并发争用）：real 16.25s，user 6.24s，sys 8.65s。可见并行后 core 从 16.25s 被撑到 24.71s，主要是 11 个分片同时 fork/exec 与文件/HTTP 操作的 CPU/系统争用（全量 sys 38.32s）。
- **core 内命令量**（对 `:143-1232` + `:1386-1435` + `:1461-1470` 静态统计）：
  - 45 次 `cli_bin` 调用（冷启动 103ms、热调用约 45ms，仅 CLI 进程启动约 2.5–3s；编译/加载 app 占 42.8ms 基础开销）；
  - `req` 76 次 + `code` 38 次（每次 curl 约 8.5ms，本地请求约 1s，不含页面渲染与响应处理耗时）；
  - 外部工具调用约 400+ 次：grep 123、printf 88、cat 48、head 43、tr 40、ls 22、awk 21、sed 15、wc 11、cut 10、cmp 5 等；按 sh fork/exec 约 2ms 计约 1–1.5s；
  - core 静态固定 `sleep` 约 1.6s（含轮询循环里的 `sleep 0.1/0.25`）；全脚本非后台固定 sleep 总计约 32.6s（分布在各分片；3 个 `sleep 30 &` 是后台占位进程，不阻塞等待）。
  - 其余时间是真实页面渲染（含 4MiB 大文件、notebook、PDF 等流式响应）、daemon 操作、锁/竞争等待和轮询。
- **固有等待**：idle 2/3s 空闲退出、attach 持有 5s、stalled 的 12s fixture 与 CLI 超时（等待 1–10s 与 6–18s 校验）、streams 的 idle 2s 与持有 3.5s、`wait_changes` 去抖轮询等，换成任何语言都无法消除。

**性能判断：**
- 换 Bun Shell（哪怕语法都支持）不会带来明显收益：它只是换了 shell 解释器，真实等待、CLI 启动和 HTTP/渲染不变，`printf` 还会退化。
- 完整 TS 重写如果同时把 grep/sed/awk/printf/head/cat 等换成 JS API，可减少大量 fork/exec，降低全量 sys 38s 与并行争用；理论上 core 的 400+ 工具进程与部分 contention 可省下 1–4 秒量级（实测外部进程总开销上限就这么多），但 16.25s 的 core 单跑下限里的 CLI 启动（~2.5–3s）、curl（~1s）、固定 sleep（~1.6s）与渲染/daemon 交互仍在。**收益是“小幅且不确定”，不是数量级提升。**

---

## 3. 可维护性

### 3.1 可能的收益（仅当改写成 TypeScript）

- **断言 helper 与结构化输出**：现有 749 条断言几乎都是 `[ cond ] && pass "name" || bad "name" "detail"`，还有 `case ... in`、管道 `printf | grep`、多行 `awk` 解析。TS 里可以集中成 `check(name, cond, detail)` / `eq(name, actual, expected)`，失败信息和计数自然统一，且避免 `&&/||` 与子 shell 退出码的坑。
- **解析与文件操作**：`server.json`、`status` 七列 tab 文本、header、HTML 片段等用 `JSON.parse` / `split("\t")` / `includes` / `readFile` 取代 sed/awk/grep，更可读、无正则转义/BSD vs GNU 工具差异，也更快。
- **进程管理**：`Bun.spawn` 提供 `pid`、`kill(signal)`、`exited`（实测 `child.kill("SIGINT")` 后 `await child.exited` 得 0；SIGKILL 得 137；`process.kill(pid, 0)` 判定存活返回 ESRCH，见 §5），可以替代 `&`/`$!`/`kill -0`/`wait`；清理可用 `process.on("exit"|"SIGINT"|"SIGTERM")` 做同步清理，等价于 `trap`。
- **类型与静态检查**：`bun check`/TS 对 helper 参数、结果对象、环境变量做约束；IDE 跳转/调试比 3100 行 sh 容易。
- **并发编排**：`Promise.all`/spawn 子进程可按分片、按请求并发；但现有分片已并行，单分片内断言大多依赖前一步状态（同一 daemon 的注册/关闭/watch 顺序），不能盲目并发。

### 3.2 代价与风险

- **不是等价翻译**：Bun Shell 缺的语法（§1.2）必须全部改写成 JS 控制流、数组、参数展开（`urlPath`、`idOf`、`token`、`:-` 等）、heredoc（用 `Bun.write`/模板字符串）、清理逻辑。3100 行/749 条断言/11 个分片都要逐行校对。
- **输出与调用契约必须逐字兼容**：
  - `tests/channels.sh:75` 用 `sh "$repo/tests/e2e.sh"` 跑工作树/编译二进制/npm tarball 三个渠道，并 grep `^ok `、`^not ok`、要求断言数 >=380；`package.json:19` 与 `.github/workflows/release.yml:93` 也直接 `sh tests/e2e.sh`。
  - 若改为 `tests/e2e.ts`，这三处都要改调用（`bun tests/e2e.ts`），且输出必须保持 `ok <name>`、`not ok <name> - <detail>`、末尾 `N failure(s)`、退出码 0/1/2、`E2E_ONLY`/`E2E_SHARD`/`OPENX_E2E_CLI`/`OPENX_KEEP_TMP` 环境变量与分片名。channels.sh 的调用若忘了改，CI/本地 `test:channels` 会直接失败或跑旧脚本。
  - `e2e.sh` 的隔离依赖：每个分片独立 `mktemp -d`、`free_port` 用 `Bun.serve({port:0})`、`trap cleanup` 杀 daemon 和临时目录。TS 的清理回调必须同步（`process.on("exit")` 里不能 await），且要用 `fs.rmSync` + `process.kill(pid, "SIGTERM")` 等同步操作；否则中断时会残留 daemon。
- **真实 CLI/HTTP 契约不应弱化**：脚本刻意不只断言内部函数，而是通过真实 `curl`（cookies/redirect/Range/HEAD/自定义 header/--max-time/--noproxy）、真实文件（0600 权限、符号链接、FIFO）、真实进程（SIGINT/SIGKILL、attach、idle 退出、两进程冷启动竞争）验证。TS 改写可以用 fetch，但会改变这些底层契约覆盖；保留 curl 则仍需子进程，只是换驱动语言。
- **Bun.$ 的额外坑**（实测）：
  - 默认非零退出抛 `ShellError`，脚本里大量断言故意让命令失败（`--version` 失败、404 状态、`close` 未知 id 等），每处要 `.nothrow()` 或全局 `$.nothrow()`；
  - 默认会回显 stdout/stderr，捕获输出要 `.quiet()`/`.text()`（`.text()` 保留尾部换行，而 sh 的 `$(...)` 会去掉尾部换行，解析多行输出时行为不同）；
  - 没有 `$?`/`$$`/`$!`，只能拿 `exitCode`/自建 promise；
  - `{ raw: ... }` 不做转义且仍会展开变量（安全边界需重新审视）；
  - `pwd -P` 不可用、`ls -l` 是自实现、`printf` 是外部命令。

### 3.3 与现有测试的分工

仓库已有 `bun test` 单测（`tests/*.test.ts`：state、ipc、network、render-policy、page 等）覆盖逻辑与快速回归；`tests/e2e.sh` 是真实 CLI+daemon 的黑盒端到端层。保持职责边界比把 e2e 搬进 TS 更重要：TS 空间已有单测，e2e 的独特价值正是 POSIX 环境下的真实进程/信号/文件/HTTP 交互。

---

## 4. 明确结论与建议

### 决策

- **完全替换（Bun Shell .sh 或 TS 重写）：不推荐。** Bun Shell .sh 不可行（§1.2 硬阻塞）；完整 TS 重写可达“可维护性中等提升 + 性能小幅不确定提升（秒级）”，但成本/回归风险远高于收益。
- **部分替换 / 局部改进：推荐。** 保留 `tests/e2e.sh` 为唯一端到端驱动，做以下低风险改进：
  1. **减少 core 的外部进程与并行争用**（最值得做的性能项）：core 单独 16.25s、并行 24.71s、全量 sys 38.32s 说明 fork/exec 争用明显。可在不改行为的前提下把 core 中纯读取/解析类断言从 `printf | grep`、`sed`、`awk` 改为 sh 内建 `case $var in *pat*) ...` 与参数展开（`${v#...}` / `${v%...}`），减少管道进程；或评估限制分片并发度/拆分 core 为两个独立 shard（需保证各自 temp/runtime 隔离）以降低争用。注意别碰固定等待（idle/attach/stalled/streams 的 sleep 是契约验证）。
  2. **统一断言 helper 在 sh 内即可**：现有 `pass/bad` 足够；可加 `eq()` 减少重复的 `[ x = y ] && pass || bad`，但不要为形式重写。
  3. **保持输出/环境契约**：`ok/not ok/N failure(s)`、退出码、`E2E_ONLY`/`E2E_SHARD`/`OPENX_E2E_CLI`/`OPENX_KEEP_TMP` 不动，channels.sh/package.json/release.yml 零改动。
  4. **新功能测试优先放 `bun test`**（快、可并发、类型安全），只有需要真实 CLI/daemon/HTTP/信号的契约才加到 e2e 分片；不要为了“用 TS”把已有 e2e 整体迁移。

### 如果未来仍决定迁移 TS：渐进路径

1. **不要用 Bun Shell .sh 做中间态**（不支持语法、错误静默、`trap` 不清理）。
2. 先建 TS harness：`tests/e2e.ts` + `tests/e2e/` 模块，断言/输出/环境变量/退出码逐字复刻；进程用 `Bun.spawn`（需要 pid/kill/signal），短命令用 `Bun.$` 并全局 `$.nothrow()`，字符串/文件/JSON 用 JS API；清理用 `process.on("exit"|"SIGINT"|"SIGTERM")` 同步实现；`pwd -P` 用 `fs.realpathSync` 或 `/bin/pwd -P`。
3. 按分片渐进：先迁低风险、无长暂停的分片（如 `gitignore`、`locks`、`restart`），每个分片保持同名同输出；用环境变量切换 `E2E_IMPL=sh|ts`，在 CI 里对同一 `OPENX_E2E_CLI` 跑两套并对比 `ok` 数量、断言文本集合、退出码与耗时；`core` 最后迁。
4. 修入口前保留兼容 wrapper：`tests/e2e.sh` 暂留为 `exec bun "$(dirname "$0")/e2e.ts" "$@"`（或双实现），确认三渠道（工作树/编译二进制/npm tarball）与 release workflow 都通过后再改 `channels.sh:75` / `package.json:19` / `release.yml:93` 的调用说明。
5. 迁移验收标准：749 条断言（或新基线）在三个渠道全过、失败注入时输出格式一致、中断后无残留 daemon/临时目录、总耗时明显优于 24.82s（否则不值得）。

---

## 5. 附录：复现命令与探针

环境：`bun --version` = 1.4.5；`/bin/sh --version` = GNU bash 3.2.57（macOS arm64）。

### 5.1 e2e 计时与分片

```sh
# 全量（约 25s；749 ok）
/usr/bin/time -p sh tests/e2e.sh > /tmp/e2e.out 2> /tmp/e2e.time
tail -2 /tmp/e2e.out; cat /tmp/e2e.time

# core 单独（约 16s）
/usr/bin/time -p sh -c 'E2E_SHARD=core sh tests/e2e.sh > /tmp/e2e-core.out' 2> /tmp/e2e-core.time

# 分片并发计时（示例）
for s in core attach stalled cli idle locks serving gitignore streams restart write; do
  (t0=$(python3 -c 'import time;print(time.time())');
   E2E_SHARD=$s sh tests/e2e.sh >/tmp/e2e-$s.log 2>&1; rc=$?;
   t1=$(python3 -c 'import time;print(time.time())');
   echo "$s rc=$rc sec=$(python3 -c "print(f'{$t1-$t0:.2f}')")") &
done; wait
```

### 5.2 Bun Shell 探针（节选）

```ts
import { $ } from "bun";
$.nothrow();
// 支持：赋值/命令替换/管道/重定向/if/[ ]/test/&&/||/export/子 shell
console.log(await $`x=hello; echo $x`.text());
console.log(await $`if echo hi | grep -q hi; then echo yes; else echo no; fi`.text());
// 不支持：
// 函数：$`f() { echo hi; }; f`       -> Unexpected token: (
// case：$`case $x in a) echo A;; esac` -> Unexpected ')'
// while/for：被当成不存在的命令（bun: command not found: while/for）
// $(( ))：expected a command or assignment but got: "CmdSubstEnd"
// 后台 &：Background commands "&" are not supported yet.
// trap：bun: command not found: trap（cleanup 不执行）
// heredoc：No such file or directory: EOF...
// set -u：bun: command not found: set
// !：bun: command not found: !
// printf 非内建：which printf -> /usr/bin/printf
// pwd -P：pwd: too many arguments；cd /tmp; pwd -> /tmp（非 /private/tmp）
// 参数展开：${FOO:-def} / ${u%%?*} / ${#id} 在 .sh 模式下原样输出
// $? / $$ / $# / $@ 不展开
```

```sh
# .sh 模式
printf 'set -u\necho $UNDEF\nfalse\necho after\n' > /tmp/probe.sh
bun /tmp/probe.sh   # 输出 "bun: command not found: set"、空行、after；rc=0
```

### 5.3 性能探针

```sh
# sh 内建与外部命令（200 次）
t0=$(python3 -c 'import time;print(time.time())')
i=0; while [ $i -lt 200 ]; do printf 'x' >/dev/null; i=$((i+1)); done
t1=$(python3 -c 'import time;print(time.time())')
python3 -c "print('sh printf 200:', round(($t1-$t0)*1000,1),'ms')"
# sh printf 200: 17.5 ms；sh cat 200: 393.3 ms；sh grep 200: 403.7 ms
```

```ts
import { $ } from "bun";
$.nothrow();
let t = performance.now();
for (let i = 0; i < 200; i++) await $`printf x`.quiet();
console.log("bun-$ printf 200:", (performance.now() - t).toFixed(1)); // 246.1ms
t = performance.now();
for (let i = 0; i < 200; i++) await $`cat /etc/hosts`.quiet();
console.log("bun-$ cat 200:", (performance.now() - t).toFixed(1));    // 224.1ms
t = performance.now();
for (let i = 0; i < 200; i++) await $`grep -q x /etc/hosts`.quiet();
console.log("bun-$ grep 200:", (performance.now() - t).toFixed(1));   // 249.7–349.9ms
t = performance.now();
for (let i = 0; i < 200; i++) await Bun.spawn(["cat", "/etc/hosts"], { stdout: "ignore" }).exited;
console.log("Bun.spawn cat 200:", (performance.now() - t).toFixed(1)); // 199.2ms
t = performance.now();
for (let i = 0; i < 200; i++) await Bun.file("/etc/hosts").text();
console.log("Bun.file read 200:", (performance.now() - t).toFixed(1)); // 4.9ms
```

```ts
// Bun.spawn 信号与存活（替代 & / $! / kill -0 / wait）
const child = Bun.spawn(["bun", "-e", 'process.on("SIGINT", () => process.exit(0)); setInterval(() => {}, 1000);']);
child.kill("SIGINT");
console.log(await child.exited); // 0
try { process.kill(child.pid, 0); } catch (e) { console.log(e.code); } // ESRCH（已退出）
```
