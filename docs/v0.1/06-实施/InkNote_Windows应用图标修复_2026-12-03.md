# Windows 应用图标修复

用户反馈安装后桌面快捷方式显示类似 React 的默认标志。实际原因是 Windows 打包配置未设置应用图标，使用了 Electron 默认图标；仅有托盘 PNG，不会自动成为 EXE 图标。

沿用绿色斜体 I 标志，增加代码原生矢量源 `resources/inknote.svg`、窗口 PNG 和包含 16/24/32/48/64/128/256 像素图像的 Windows ICO。`npm run icons` 可重新生成，普通 `npm run build` 通过 prebuild 自动生成。原托盘文件保留。

`win.icon`、`nsis.installerIcon`、`nsis.uninstallerIcon` 都指向该 ICO，BrowserWindow 指定窗口 PNG。桌面快捷方式使用已嵌入图标的 InkNote.exe。

验证采用原有已确认的安装配置与构建输出测试边界：新增图标回归先失败后通过；安装配置及 ICO 文件结构 3 项通过，编译后服务 4 项通过，旧构建清理回归通过，类型检查和 lint 通过。真实 NSIS 打包成功，输出到 `release/icon-fixed/InkNote Setup 0.1.0.exe`。

`node scripts/check-windows-icons.cjs release/icon-fixed` 读取实际程序和安装器的 PE 资源，确认两个 EXE 都嵌入全部 7 个尺寸的 InkNote 图像，不只检查配置文件。当前工具环境沿用已安装 Electron 和原生依赖，打包时跳过原生重建；普通构建命令未改为跳过。未启动或安装 EXE，安装后桌面与任务栏实际显示仍需实机验收；旧快捷方式或已固定任务栏项可能需要重新创建以刷新 Windows 图标缓存。
