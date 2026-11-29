# InkNote 技术依据核查 v0.1

核查日期：2026-11-29（北京时间）。对象：[系统设计与技术选型](../02-系统设计/InkNote_系统设计与技术选型_v0.1.md)及[PRD](../01-需求/InkNote_PRD_v0.1.md)。本次只核实关键技术依据，未修改这两份文件，未安装依赖、运行代码或测试安装包。

结论：未发现足以推翻 Electron 主线的技术事实错误，可以开始 G0/G1 原型；不能把官方 API 存在等同于 Windows 截图清晰度、混合 DPI 或原生模块组合已经通过。设计的版本和迁移声明有本次实际打开的一手资料支持。

## 1. 核查结果

| 设计主张 | 核查与证据 | 对开工的影响 |
| --- | --- | --- |
| Electron 稳定候选 45.5.0 | 本次打开[发布列表](https://releases.electronjs.org/)及[45.5.0 发布详情](https://releases.electronjs.org/release/v45.5.0)，详情写明 Latest Stable、2026-11-24，附明确安装版本。与设计日期 2026-11-28 不冲突。页面相对时间显示“4 days ago”，本记录采用绝对发布日期。 | 可作为候选。并未独立验证 npm 包完整性、签名、实际下载或历史当日页面快照；不能由本次页面证明作者在 11 月 28 日实际完成过核查。 |
| Electron 45 使用异步 safeStorage，同步 API 弃用，Windows 使用 DPAPI | 不仅核查 latest 文档，也打开了 [v45.5.0 tag 文档](https://raw.githubusercontent.com/electron/electron/v45.5.0/docs/api/safe-storage.md)，该版本确实列出异步方法及同步接口弃用说明。Windows 不防同一用户空间内其他应用的保护边界与设计一致。 | 结论成立；实现时须遵循下面的精确返回类型，不能照搬旧同步例子。 |
| desktopCapturer 可作为截图起点 | [官方来源结构](https://www.electronjs.org/docs/latest/api/structures/desktop-capturer-source)把返回图定义为 thumbnail，明确其尺寸不保证与请求 thumbnailSize 相同；display_id 对应 screen Display.id，但可能为空。 | 官方资料不能证明请求屏幕像素尺寸必然取得未降采样的原图。设计已经保留验证与媒体单帧后备路径，方向合理。必须通过 G1；display_id 空时应报错或走经验证的映射后备，不能猜列表序号。 |
| electron-vite 5.x；Forge Vite 插件仍实验性 | [electron-vite 指南](https://electron-vite.org/guide/)本次显示 v5.0.0，支持 main/preload/renderer 单点配置，列出开发 Node/Vite 前提；[Forge 插件文档](https://www.electronforge.io/config/plugins/vite)仍明确 experimental，允许未来 minor 出现破坏性变化。 | 采用 electron-vite 是可接受的工程判断；上述状态不证明它与全部候选依赖组合已兼容。开发 Node 版本要单独锁定，不能直接以 Electron 内嵌 Node 版本替代。 |
| CodeMirror GitHub 开发仓库归档是迁移，不应据此判定停更 | [旧官方仓库](https://github.com/codemirror/dev)显示 2026-04-15 归档，并明确迁往 code.haverbeke.berlin/codemirror/dev，同时说明使用者应从 npm 安装独立包。 | 迁移声明核实成立。新站本次返回 403，未验证其近期提交、发布包新鲜度和所选版本的维护状态，不应进一步声称“新仓库持续活跃已核实”。 |
| openai SDK 可以关闭重试并设置超时、取消 | [官方 SDK README](https://github.com/openai/openai-node#retries)明确默认自动重试 2 次，可设 maxRetries: 0；超时默认也会重试。提供 timeout 与请求 signal 的配置。 | 设计的一次主动发送策略可以落实。所有测试与生成共用零重试配置，避免调用级选项覆盖；关闭 SDK 重试不能证明网关或供应商没有服务端重试。 |
| Sharp、better-sqlite3 必须按 Electron 原生模块要求打包 | [Sharp 安装说明](https://sharp.pixelplumbing.com/install/#electron)要求 ASAR 解包 sharp 和 @img，Vite 排除 sharp 打包；[better-sqlite3 排错说明](https://github.com/WiseLibs/better-sqlite3/blob/master/docs/troubleshooting.md#electron)要求 Electron 重建及原生库解包。 | 原设计处理方向正确。必须验证 utilityProcess 内加载与安装后离线读写；没有证据证明尚未锁版本的 better-sqlite3/Sharp/get-windows 与 Electron45 已兼容。不能统一假定所有模块都只需重新编译即可。 |

## 2. safeStorage 实现时须补足的契约

v45.5.0 tag 文档中的可用性方法名是 `isAsyncEncryptionAvailable()`，返回 `Promise<boolean>`；加密是 `encryptStringAsync(text)`，返回 `Promise<Buffer>`；解密是 `decryptStringAsync(buffer)`，返回包含 `result` 和 `shouldReEncrypt` 的对象，而非直接返回字符串。初始化发生在 app ready 后。设计没有写错方法名，但尚未给出这些实现契约。[版本固定文档](https://raw.githubusercontent.com/electron/electron/v45.5.0/docs/api/safe-storage.md)

该文档对 `shouldReEncrypt` 的后续动作表述存在歧义：字段解释要求重新加密，下一句却写再次调用 decryptStringAsync。因此不能在没有类型/源码与实机验证的情况下自行认定轮换流程已明确。G0 应确认返回结构、失败与临时不可用处理；凭据落盘也必须等待加密成功。此项不要求更换方案。[同一版本文档](https://raw.githubusercontent.com/electron/electron/v45.5.0/docs/api/safe-storage.md)

## 3. 真正需要前置验证的风险

1. **G1：原尺寸捕获与 DPI。** thumbnail 路径是试验入口，不是官方原图保证。记录实际图像像素、对照小字清晰度、100%/150% 混合屏、负坐标副屏及自身窗口隐藏；媒体单帧后备路径同样没有本次实测证据。
2. **G0：原生依赖与生产包。** 锁具体版本后，在 Windows x64 的 utilityProcess 与安装包中分别验证 SQLite、Sharp、凭据。Sharp 解包须覆盖平台产物 `@img`；来源辅助失败按设计允许留空。
3. **G2：真实兼容服务。** 官方 SDK 的请求控制能力成立，但不能推出任意兼容网关的多图、取消、重定向、请求大小限制与返回格式均相同。服务端是否已经处理取消请求也无法仅靠 AbortSignal 保证。

本次没有验证性能、依赖 peerDependencies、许可证全集、预编译二进制可用性和真实服务质量；也没有将文档“覆盖某验收项”视作已经通过验收。这些属于安装与原型关卡的证据，不应通过多次网页核查替代。
