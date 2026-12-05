# @auto-mas/auto-mas-plugin-adapter-maa

支持通过 maa-cli 或 Windows 图形版 MAA 托管明日方舟。已有托管默认使用 maa-cli。

在托管设置中选择 **MAA.exe（原生窗口）**，选择图形版安装目录中的 `MAA.exe`，然后保存。在账号编辑页点击 **用 MAA 编辑**。首次可以让 MAA 创建默认配置，也可以从安装目录现有配置开始。窗口在运行 MASC 的 Windows 主机上打开。退出窗口后即可托管。

每个托管账号有自己的 MAA 工作目录，保存在 `%LOCALAPPDATA%\AUTO-MASC\maa-native`。如果 Windows 将用户数据目录指向临时目录，则改用用户主目录下的 `.cordis-mas\maa-native`。首次编辑需要复制程序和资源。托管启动同一套原生程序，读取该账号选中的配置、任务顺序和详细参数。执行期间使用配置副本，临时启用自动运行和完成后退出，使用托管绑定的设备和登录账号。保护的原配置在执行结束后恢复。使用 CLI 时仍在账号页面编辑 CLI 任务。

在本仓运行 `corepack yarn install --immutable`、`corepack yarn typecheck` 和 `corepack yarn build`。将本仓作为 `maa` 的官方开发工作区登记到 MASC，即可在「插件配置 → 加载插件」中使用。前端资源变更后重新构建。

源码取自 [AUTO-MAS-Cordis-Adapters](https://github.com/AUTO-MASC-Project/AUTO-MAS-Cordis-Adapters/tree/f85836f08bb0fd2a69c502cb8d2a79bb1906f464/plugins/maa)，本仓独立维护。
