# @auto-mas/auto-mas-plugin-adapter-maa

支持通过 maa-cli 或 Windows 图形版 MAA 托管明日方舟。程序先在 MASuzuran 的「脚本程序」页登记，托管设置中选择哪个程序就使用哪种模式：

- **MAA（图形版）**：登记包含 `MAA.exe` 的安装目录。托管启动前先从 Mirror酱或 GitHub 检查并安装更新，请关闭 MAA 自己的自动更新。要由 MAA 自行更新，把更新源设为「不更新」，此时 Mirror酱 CDK 在 MAA 自己的设置中填写。
- **maa-cli**：登记 maa-cli 可执行文件。托管启动前先从 GitHub 检查更新，更新时只替换该文件；每次更新检查后运行 `maa update` 更新默认数据目录中的 MaaCore 和资源。不需要时可关闭「运行前更新」。

选择图形版程序并保存托管后，在账号编辑页点击 **用 MAA 编辑**。首次可以让 MAA 创建默认配置，也可以从安装目录现有配置开始。窗口在运行 MASuzuran 的 Windows 主机上打开。退出窗口后即可托管。

每个托管账号的工作副本保存在 Runtime 数据目录的 `plugin-data/maa/accounts/<账号散列>/editor`。散列同时包含托管 ID 和账号 ID。同一账号首次查看设置、打开原生窗口或执行任务时，插件会查找旧 `maa-native` 目录，复制工作副本并保留旧文件。上次运行意外中断时优先恢复 `saved-config`，配置 JSON 中指向旧工作副本的绝对路径会随之更新。发布新副本前会比对程序目录清单及文件大小，逐文件校验账号配置的 SHA-256，并再次核对旧源是否变化。发现多份旧配置或新旧配置冲突时，界面会列出目录，备份并移开不使用的副本后可重试。原生窗口需要将 Runtime 数据目录设在系统临时目录以外。

首次创建账号工作副本需要复制程序和资源。原生托管以该账号的 MAA 配置为模板，按其中选中的配置和顺序运行任务：账号页「MAA 任务」和「理智作战」中填写的项在运行副本上覆盖 MAA 中的同名设置，留空的项沿用 MAA，不写回 MAA 窗口。执行期间还在配置副本中启用自动运行、完成后退出、绑定设备和登录账号，退出后恢复编辑配置。

每次重新打开已完成初始化的账号配置时，插件会先备份该账号的 MAA 配置（MAA 模板备份）。可以在账号编辑页选择最近十份备份中的任意一份，在关闭 MAA 窗口后恢复。恢复前也会备份当前配置。

CLI 模式仍在账号页面编辑任务。账号指定了 maa-cli 任务文件（`tasks/<名称>`）时，每次运行现读该文件作为模板，账号的任务设置和理智作战设置逐项覆盖其中的同类任务（含多条同类任务和变体中的同名参数），剩余理智和剿灭作战照常插入。临时任务 JSON 写入 `plugin-data/maa/work` 下的独占目录，运行结束后清理。CLI 状态和缓存保存在 `plugin-data/maa/cli`，每个显式指定的 MaaCore 资源目录有独立的状态和缓存。既有 CLI 配置、任务文件、设备配置和 MaaCore 资源继续从所选位置读取，旧日志和缓存保留在原目录。

在本仓运行 `corepack yarn install --immutable`、`corepack yarn typecheck` 和 `corepack yarn build`。将本仓作为 `maa` 的官方开发工作区登记到 MASuzuran，即可在「插件配置 → 加载插件」中使用。前端资源变更后重新构建。

源码取自 [AUTO-MAS-Cordis-Adapters](https://github.com/AUTO-MASC-Project/AUTO-MAS-Cordis-Adapters/tree/f85836f08bb0fd2a69c502cb8d2a79bb1906f464/plugins/maa)，本仓独立维护。
