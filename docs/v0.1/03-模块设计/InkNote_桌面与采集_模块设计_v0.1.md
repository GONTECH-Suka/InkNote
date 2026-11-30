# InkNote 桌面与采集模块设计 v0.1

编号 M01。依据：系统设计第 4、6、13、14 节；PRD CAP-01～06、ANN-05、AC-01/05/19/22。公共类型与约束见[模块总览](InkNote_模块总览与公共契约_v0.1.md)。状态：2026-11-29 设计稿，G0/G1 待实测。

## 1. 职责与复用

本 Module 将“主动截取当前屏幕的一个区域”和“主动导入剪贴板图片”封装为素材采集操作。复用 Electron 的窗口、screen、desktopCapturer、globalShortcut、clipboard、托盘和单实例能力；get-windows 仅作来源辅助。React 处理冻结画面选区，图片持久化调用 [M02](InkNote_标注与图片_模块设计_v0.1.md)，素材登记调用 [M03](InkNote_素材与素材篮_模块设计_v0.1.md)。

不监听剪贴板、不监控屏幕、不读取遮挡内容、不自动推断网址。窗口标题/应用名读取失败不影响截图；不为强行激活原应用增加原生实现。macOS 的权限、快捷键、菜单和生命周期以后在此适配，首版只实现 Windows。

## 2. Interface

```ts
capture.begin({ trigger: 'shortcut' | 'tray' | 'workbench' })
  -> Result<{ captureSessionId: string; state: 'acquiring' }>;
capture.confirm({ captureSessionId: string; selection: RectPx })
  -> Result<{ materialId: string; original: AssetView }>;
capture.cancel({ captureSessionId: string }) -> Result<void>;
clipboard.importImage({ importRequestId: string })
  -> Result<{ materialId: string; original: AssetView }>;
```

confirm 在选区后发布原图并建立 pending 素材，才返回成功并进入标注。初始素材不立即加入篮内；“加入素材篮”须等待最新标注暂存成功后再更新 M03 的 inBasket。这样选区 Esc 不产生空素材，已确认原图遇到标注失败也不会丢失。原图已保存、标注尚未保存需分别显示，不把原图落盘当成完整采集完成。

begin 返回会话后通过 capture.changed 通知 acquiring/selecting/editing/failed；截图二进制不放入事件。confirm 可重复提交同一会话同一选区，返回同一 materialId；不同选区的重复确认拒绝，要求重新开始。服务内部预分配 ID，原图/素材登记失败重试仍使用这些 ID，不能重复入库。importRequestId 绑定一次用户动作；再次主动粘贴用新 ID，即使画面相同也创建独立素材。

## 3. 会话与窗口

会话保留 captureSessionId、displayId、显示器 DIP bounds、冻结图真实像素宽高、图片短期句柄、触发时间、来源快照、隐藏窗口列表和确认结果。会话不存 Token，不记录整屏历史。仅有一份活动捕获会话；AI 任务不占捕获锁。

```text
idle → acquiring → selecting → publishing → editing → completed
          ↓            ↓           ↓           ↓
        failed       cancelled    failed       retained
```

acquiring/selecting 的失败释放临时整屏和窗口状态；publishing 失败保留重试所需会话；editing 的原图已是正式素材，关闭时保留已确认暂存部分，不删除素材。retained 表示保留素材稍后继续。completed 需“加入篮内成功”或成功进入立即整理/离线草稿，不等于正式笔记已保存。

主窗口默认关闭至托盘；托盘明确区分打开、截图与退出。显式退出先冲刷可暂存内容，再提示失败和未完成状态；退出不自动正式保存，不自动重发任务。全局快捷键注册失败显示改键入口，保留托盘和工作台入口。编辑控件按焦点处理 Delete/撤销；只有捕获窗口的选区 Esc 才取消未确认会话。

## 4. 捕获流程与坐标

1. main 取得会话锁，快照鼠标所在显示器、时间和可用来源。来源查询使用短超时（初值 200ms，可实测调整），超时留空；不让辅助信息阻塞捕获。
2. 隐藏可能遮挡的 InkNote 窗口，等待窗口隐藏完成后获取静态屏幕图。失败恢复原先可见状态；不能先显示选区浮层再截图。
3. 优先按 display_id 匹配 desktopCapturer 来源；为空/不匹配时明确失败，不按数组顺序猜。实际图尺寸必须读回，不把请求 thumbnailSize 当实际尺寸。
4. renderer 显示冻结图，提供单屏内选区。显示器负坐标只参与定位窗口；选区最终是该图局部像素坐标。renderer 逆掉缩放、平移、留白，再乘实际像素比例；M02 再校验边界。
5. 松开非零选区后自动调用 confirm，将限界区域交给 M02，裁切出素材原图；素材坐标以裁切图左上角为原点。成功后保持同一全屏置顶浮层、显示器位置和选区屏幕坐标，将 M02 画布叠在选区原位置。工具栏浮在选区旁，靠近屏幕边缘时调整位置并限制最大高度。确认失败保留冻结画面，允许重试同一选区。
   服务端成功后释放整屏编码缓冲并撤销获取句柄；当前 renderer 仅保留已加载冻结画面，作为本次标注背景，关闭浮层时释放，不持久化整屏。标注画布按素材像素与屏幕显示比例缩放；工具栏不占用画布空间，不改变选区尺寸。
6. 用户完成标注后，等待最新 editSeq 确认，再执行加入素材篮/创建草稿。只有成功才关闭采集浮层；返回原窗口是尽力行为。

捕获期间显示器拔插、缩放变化或休眠恢复使会话失效，提示重新截取；不拿旧图配新屏幕坐标。首版不支持一次横跨屏幕选区，不合成多显示器图。G1 若发现缩略图小字模糊，在捕获 Adapter 内验证系统设计提出的屏幕媒体单帧路径；未通过前不宣称支持原尺寸截图。

## 5. 剪贴板路径

仅处理用户点击导入或粘贴动作当时的图片，不解析剪贴板路径来自动读取文件。将读到的静态图复制成库内原图，校验格式、像素、容量后建立素材。无图、格式不支持、图片不可解码分别反馈；不清空用户剪贴板。PNG/JPEG 为首版输入范围，不能把 SVG/HTML 或远程 URL 当图执行。

M01 取得的 Electron 图片需要规范编码后再交给 M02；规范编码不是无提示降低分辨率。用户删除库外原文件不影响库内副本。重复点击导入的同一次请求只登记一次，但下一次明确导入不按哈希自动合并用户批注。

## 6. 错误与并发

| 错误 | 用户反馈与后续 |
| --- | --- |
| CAPTURE_BUSY | 打开已有采集窗口，不重复创建 |
| SHORTCUT_UNAVAILABLE | 提示改键，保留其他入口 |
| DISPLAY_CHANGED / CAPTURE_SOURCE_UNAVAILABLE | 取消过期选区，重新截图 |
| CAPTURE_FAILED | 恢复隐藏窗口，保留可用入口；不生成空素材 |
| EMPTY_SELECTION | 保持选区界面，允许重新框选 |
| CLIPBOARD_EMPTY / IMAGE_FORMAT_UNSUPPORTED | 说明未导入，不改已有素材 |
| STORAGE_UNWRITABLE | 保留当前图与用户输入，重试同一会话；不显示完整采集成功 |
| 服务进程退出 | 按 M09 重连，检查同一 materialId 是否已登记后恢复，不盲目重建 |

窗口生命周期由 main 持有；renderer 退出不代表磁盘数据被丢弃。原图已经提交但响应丢失时，重试读取已提交结果。不能因托盘驻留而无限保留已取消整屏缓冲；完成、取消、超时失效均释放。

## 7. 验证

- CAP-T01：100%/150% 单屏、混合 DPI、负坐标副屏和 4K，校验小字清晰度、选择区域与素材像素，并记录选区释放到可标注 P95（目标 ≤2s）。
- CAP-T02：自身窗口可见、重复快捷键、取消、显示器拔插，验证不截入浮层、不产生空素材且恢复原窗口状态。
- CAP-T03：原图写入/素材登记任一步失败、响应丢失后重试，仅一个 materialId，标注未存不能提示完成。
- CAP-T04：剪贴板无图、静态图、库外源删除、同次重复与再次主动导入，验证复制与幂等范围。
- CAP-T05：焦点在问题输入/CodeMirror 时 Delete、撤销、Esc 不误删素材；AI 运行期间仍能截图。
- CAP-T06：无开发环境 Windows 安装包离线启动、单实例、托盘退出与快捷键占用；来源获取失败不阻断。

纯坐标逻辑用 Vitest；原生采集、窗口焦点和 DPI 必须实机测试，不能仅用模拟数据替代。