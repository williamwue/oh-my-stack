# Oh My Stack

OMS 只发布一个插件 `pstack@oms`。它由两个开源项目重新组合而成：

- [pstack-claude v1.0.0](https://github.com/michael-denyer/pstack-claude/tree/v1.0.0)：负责 Claude Code、Codex、OpenCode、Pi 等原生宿主的 pstack（同步至 cursor/plugins 的 pstack v0.15.51）。
- [t3-pstack v2.11.1](https://github.com/chhoumann/t3-pstack/tree/v2.11.1) 的安装器（含 OpenCode）、T3 模型表、协调者停机规则与 PR 评审静默窗口。安装器另选取了 [v3.1.2](https://github.com/chhoumann/t3-pstack/compare/v2.11.1...v3.1.2) 的修复。派发层已精简为顺应 T3 Code 原生编排规则的薄适配，配合 `SessionStart` 模型表直注与 Codex `PreToolUse` 守卫，见 [T3 适配](docs/t3.md)。

同一套技能在原生宿主上使用宿主自带的子代理派发；在提供 T3 编排工具的会话中，启动钩子会自动注入 `~/.config/t3-pstack/models.md`（若存在），并按 [T3 映射](plugins/pstack/skills/poteto-mode/references/t3-tools.md) 顺应 T3 编排规则使用 `delegate_task` 或显式 `model` 的原生子代理。没有 T3 工具时，行为与 pstack-claude 一致。

<a id="install"></a>

## 安装

已有 OMS 2.x 的 `t3-pstack@oms` 或其他 pstack 安装时，先阅读[迁移说明](docs/oms-migration.md)，避免两个插件同时加载。

### T3 Code

OMS 3.4.0 通过 [GitHub Releases](https://github.com/williamwue/oh-my-stack/releases) 分发。请安装 Git 和 Node.js 20 或更高版本，并登录 T3 要使用的后端。在一个没有同名目录的位置运行以下命令。

```sh
git clone --depth 1 --branch v3.4.0 https://github.com/williamwue/oh-my-stack.git oh-my-stack-3.4.0
cd oh-my-stack-3.4.0
node tools/install.mjs install --source williamwue/oh-my-stack
node tools/install.mjs doctor --source williamwue/oh-my-stack
```

若诊断提示使用 `npx -y oh-my-stack@latest install`，请使用上面的 `node tools/install.mjs install` 命令，并保留原有的 `--source` 参数。此版本未发布到 npm。

安装器会找出 T3 管理的每个 Claude Code、Codex 和 Antigravity 实例，把 `pstack@oms` 装进去。它还会把 Codex marketplace 固定到当前发布 tag，在验证插件内容后信任 Codex 的 `SessionStart` 和 `PreToolUse` Hook，并把模型表迁移到 `~/.config/t3-pstack/models.md`。重复运行不会产生额外改动。`update` 与 `install` 相同，`doctor` 只做检查、不写入。用 `--source <目录>` 可以从本地检出安装。

装好后，T3 会在缺少模型表或角色行时使用内置 small 档。要改用其他档位或设置角色覆盖，在新的 T3 会话中运行 `pstack:setup-pstack`。用 `doctor --catalog <file>` 校验有效角色。默认角色和 panel 席位见 [T3 映射的 Models 段](plugins/pstack/skills/poteto-mode/references/t3-tools.md#models)。

<a id="codex"></a>

### 独立 Claude Code 与 Codex

Claude Code：

```text
/plugin marketplace add williamwue/oh-my-stack
/plugin install pstack@oms
```

Codex：

```sh
codex plugin marketplace add williamwue/oh-my-stack
codex plugin add pstack@oms
```

从 OMS 仓库根目录运行 `node installer/bin/open-pstack.mjs --list` 可列出支持的原生宿主。用 `--only claude,codex --dry-run` 预览安装命令。

独立宿主用 `pstack:setup-pstack` 写入原生模型表 `pstack-models.md`。T3 模型表与原生模型表互不影响。

## 更新与卸载

升级 T3 后端时，按[安装步骤](#install)下载目标版本，在新目录中运行 `node tools/install.mjs update --source williamwue/oh-my-stack`，再运行 `doctor` 检查结果。独立宿主使用原生命令，例如 `claude plugin update pstack@oms`。不要照抄上游文档中的 `pstack@pstack-claude`。

OMS 不管理 AIHero、电子书或安装数据库，现有工具、文件和凭据保持原样。历史文档与书籍授权见[归档说明](docs/oms-history/README.md)。

## 开发与同步

```sh
bun install --frozen-lockfile
bun install --frozen-lockfile --cwd plugins
bun tools/generate.mjs --check
bun test tests/
```

修改生成源后运行 `bun tools/generate.mjs`。两个上游各自的同步方式、组合边界和检查方法见 [T3 适配](docs/t3.md)，其他检查沿用[上游贡献说明](CONTRIBUTING.md)。

<a id="other-harnesses"></a>

## 其他宿主

pstack-claude 支持的其他宿主全部保留，安装方式见[上游安装说明](README.upstream.md#install)。Pi 的最低版本要求沿用上游：Pi 1.5.1 or later。使用 marketplace 时名称写 `oms`，避免装到原版来源。

<a id="license"></a>

## 许可

[上游许可证](LICENSE)、[作者声明](NOTICE.md)、[t3-pstack 许可证](LICENSE-t3-pstack)、[OMS 适配许可证](LICENSE-oms)和历史书籍授权分别保留。书籍不适用代码的 MIT 许可。
