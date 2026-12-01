# InkNote 配置与凭据模块设计 v0.1

> 当前进度（2026-11-30）：已实现并通过本地服务/页面自动验证，现行输入与接口见末尾 M08 已实现接口补充；真实服务与原生凭据仍待人工验收。下文较早状态描述保留设计历史。


编号 M08。依据：系统设计第 9.1/9.4、13 节；PRD AI-08～11、PRIV-01。公共契约见[模块总览](InkNote_模块总览与公共契约_v0.1.md)，API 事实参考[技术依据核查](../05-调研/InkNote_技术依据核查_v0.1.md)。状态：2026-11-29 完成 MR-05 文档修订；配置交错、系统加密与打包待 G0/MOD-R05 验证。

## 1. 职责与数据

管理一个生效模型配置、配置版本、两个独立测试结果和加密 Token。main 独占 safeStorage 与配置文件，service 只在用户主动测试/生成时获得该次请求所需的内存 Token；renderer 只获取配置状态及用于辨认的 Token 末四位，不能通过普通读取找回原文。

| 数据 | 位置与规则 |
| --- | --- |
| baseURL/model/configRevision/tokenRef | 系统应用数据目录 preferences.json 中的模型配置记录；不放进笔记库 |
| textTest/visionTest | 绑定 configRevision 的 success/failed/needsReview/untested，含时间和稳定错误码 |
| 加密凭据 | credentials.bin 中受控 tokenRef→密文记录；不存明文或可导出的 Token 哈希 |
| 运行中请求配置 | 仅 main/service 内存的不可变快照，不返回 UI、不广播 |

configRevision 为随机不透明 ID，URL/模型/Token 改变后生成新值；不要以 Token 哈希代表配置。相同配置重复提交可保持 revision，比较过程不得把 Token 输出日志。UI 刚输入的 Token 使用完即清除临时表单状态，不存 localStorage/Zustand 持久化。

## 2. Interface

```ts
model.getConfiguration() -> Result<PublicModelConfig>;
model.configure({ expectedRevision?: string, baseURL: string, model: string,
  tokenUpdate: { mode: 'keep' | 'clear' } | { mode: 'replace'; value: string } })
  -> Result<PublicModelConfig>;
model.test({ kind: 'text' | 'vision'; configRevision: string })
  -> Result<{ jobId: string }>;
```

PublicModelConfiguration 仅含服务基础地址、模型名、revision、tokenConfigured、可选 tokenSuffix、加密能力与两个测试状态。main 在本地读取受保护凭据以提取末四位，只返回后缀，不将明文或后缀另行写入偏好文件；Token 长度不超过四位时不返回后缀，避免泄露完整凭据。凭据无法解锁时仍可编辑配置，界面保留遮罩。tokenUpdate=keep 保留现有凭据；clear 删除活动引用并使模型调用不可用，不影响离线记录。界面移除更新方式选择，新输入使用密码框、显示圆点及末四位供核对，填入新值直接保存替换，留空保存保留原凭据。配置变更不自动发请求、不自动运行测试，不依赖 /models。

内部 `getRequestConfig(revision, purpose)` 仅允许 M04 的已验证 start/test 调用，返回快照和短作用域 Token；普通 preload 不提供它。主进程必须检查调用来源和用途，禁止通用“解密字符串”IPC。

## 3. URL 与配置校验

使用 URL 解析器校验，只接受 HTTP(S)，拒绝 userinfo、fragment、query、空 host 与不可支持协议；保留用户基础路径，规范尾部斜杠，不猜测服务商。输入完整 `/chat/completions` 时返回 BASE_URL_EXPECTED，设置页展示删除该尾段后的基础地址供用户改正，不重复拼接路径。

默认示例为 `https://host/v1`；实际请求目标为该 baseURL 下 chat/completions。HTTP 地址在设置/发送预览标明未加密传输，用户决定地址和暴露内容，不另加自动脱敏流程。UI 展示实际服务 host/路径与模型；改目的地址时明确标示仍使用已设置 Token，不能隐藏目的地变化。传输层禁止重定向，不把一次批准扩大为任意跳转目标。

model 去首尾空白后不能为空；Token 不改写内部字符，不让模型名/URL进入文件路径。长度设合理消息上限（URL 2KB、模型 256 字符、Token 16KB 初值），超限显示校验错误，不截断后继续请求。未配置/未通过测试不阻塞离线功能；测试未通过时不伪装服务已兼容。

## 4. 系统加密与配置提交

应用 ready 后先检查候选 Electron 的异步 safeStorage 能力。isAsyncEncryptionAvailable 返回可用性；encryptStringAsync 得到加密 Buffer；decryptStringAsync 的结果按已核查版本读取 result/shouldReEncrypt，不能当作裸字符串使用。具体签名以工程锁定版本和 G0 验证为准，不在这里假装调用已经跑通。系统加密不可用时返回 CREDENTIAL_PROTECTION_UNAVAILABLE，不降级明文保存；离线记录可继续。

配置和凭据是两个文件，使用以下顺序避免丢掉旧配置：

1. 通过 main 统一设置修改队列执行整个 configure，在队列内读取最新已提交配置并校验 expectedRevision。replace 生成新 tokenRef 并完成加密；keep 复用旧引用，clear 不设引用。
2. 原子写 credentials.bin 的密文映射，先保留旧活动记录并加入新记录。此时还不改变生效配置。
3. 原子写 preferences.json 中新配置/revision/新引用并重置两个测试结果；此文件替换成功才算配置生效并广播 config.changed。
4. 配置提交失败保持旧配置有效，新孤立密文稍后清理；若清理失败不宣称配置失败。只删除确认未被活动配置引用的旧密文。不会因先删旧 Token 而使失败后的旧配置失效。

文件写入复用 write-file-atomic，不先删除旧文件。运行中任务在配置更新前已获得批准配置快照及 Token，因此不需要永久保留全部旧凭据；尚未 start 的旧 preview 因 revision 变化失效。getRequestConfig 也经该队列取得一致的已提交配置与凭据引用，短作用域解密后释放队列；模型网络请求不占队列，防止长请求阻断设置或半更新引用。

### 4.1 所有设置共用修改队列（MR-05）

preferences.json 只有一个 main 所有者和一个内部 `mutatePreferences` Interface。configure、text/vision 测试结果、其他非秘密设置、密文重加密/清理都必须通过同一队列；M01 等只提交具体变更意图，不能读取旧文件后整份覆盖。队列任务执行期间不允许下一个设置任务进入，即使当前任务正在 await 文件替换。

测试网络调用在队列外。回调仅携带 `{configRevision, kind, result}`，排队后才读取最新快照并比对 revision：不匹配则丢弃此次设置更新，仅把测试任务标为针对旧配置完成；匹配则只合并该 kind 的结果，保留另一测试字段和全部最新设置，原子替换完成后才公布新快照。不能在排队前检查一次就提交整份旧 preferences。

configure 的凭据写入、配置提交与旧密文清理按前述协议占用同一个队列任务；清理以生效引用为准。配置替换发生异常且提交结果不确定时，在队列内重读文件确定生效快照，未确定前暂停后续设置修改，不能让清理基于猜测删凭据。启动初始化同样先读取完整快照，再接收队列任务。普通配置查询只返回已提交快照，不看到半成品。

decrypt 报损坏/系统账户变化等错误时显示需要重新填写 Token，不尝试从笔记库或日志找回。shouldReEncrypt 仅在具体版本行为确认后更新同一引用的密文，失败不得破坏已有文件。safeStorage 保护凭据并不等于全库加密，也不防同一登录用户环境内的全部访问；产品无需据此增加用户资料自动处理功能。

## 5. 两种模型测试

用户主动选择 text 或 vision，界面提前展示调用配置服务且可能计费。M04 共用单请求槽位、零重试、超时和取消规则。text 只用固定短文本；vision 只用随包自带图及固定问题，不读取截图/笔记/剪贴板，也不在线下载测试图。

结果分别存储，不相互推导。vision 接口接受图片并返回符合协议的非空回答即 success，不核对固定答案、语言或描述内容；空回答、无效响应和请求错误标 failed，不再产生 needsReview。旧版 vision needsReview 表示收到有效回答但措辞未匹配，读取时按 success 展示；text 的判定保持原规则。文本通过不表示图片通过。测试回调进入统一修改队列后，基于最新快照比对 configRevision 并仅合并本类字段，旧配置结果不能覆盖新配置状态；UI 可显示本次测试针对旧配置已结束，但当前配置仍 untested。

测试失败明确区分可判定的鉴权/网络/协议/图像不支持等原因；不把任意 HTTP400 统称图片不支持。日志只写 jobId、测试种类、revision、稳定码和耗时，不写服务原始返回、Token 或请求。

## 6. 验证

- CONFIG-T01：读取配置只能获得 tokenConfigured 与可选末四位；完整 Token 不进入 SQLite、正文、日志、renderer 持久状态或错误栈展示。
- CONFIG-T02：URL 基础路径/尾斜杠/完整端点/非法协议/用户信息，目标正确且不会拼两次 chat/completions。
- CONFIG-T03：replace/keep/clear、凭据写失败、配置写失败、清理失败、重启，对外只见旧或新完整配置。
- CONFIG-T04：加密能力不可用、密文损坏，明确提示重填/离线，不生成明文备份；打包后验证实际 safeStorage 返回类型。
- CONFIG-T05：text 与 vision 独立，修改 URL/Token/model 后旧结果失效，测试中改配置不写回新配置。
- CONFIG-T06：配置变更前运行任务沿快照完成，旧 preview 不可 start；3xx 不向新地址发送 Authorization。
- MOD-R05：在配置/凭据替换与两种测试回调之间注入异步等待，枚举入队顺序；新 revision 不回退、测试字段不互丢、其他设置不丢且活动 tokenRef 存在。网络等待不占队列。

Windows 用户账户与安装包是首版测试环境。macOS Keychain 与权限交互未来在此 Adapter 验证，不因 Electron 跨平台就标为已支持。

## 补充：笔记保存设置

preferences.get() 与 preferences.setSaveMode({ saveMode: 'manual' | 'auto' }) 由 main 持有，专用命名 IPC 仅工作台可用。默认 manual；auto 为停止输入 1000ms 后写入真实笔记文件。设置位于应用 userData/preferences.json 的 editorSaveMode，不是库内数据，也不是模型配置。

createEditorPreferences 使用同一修改队列读最新完整对象、合并该字段、write-file-atomic 持久化，成功后才更新 UI；保留其他设置字段。未来模型设置必须接入同一个偏好写入所有者，不能另写整份文件。读取失败明确提示并让编辑器以手动模式继续，不能静默开启自动保存或覆盖损坏配置。已开始的文件提交不因切换模式而回滚；切换只控制后续调度。

## 补充：M08 已实现接口（2026-11-30）

model.getConfiguration/configure、model.test/getTest/cancelTest 已由命名 preload 接入。PublicModelConfiguration 使用 revision 字段，test 输入 configRevision。一个 createEditorPreferences 所有者为保存设置、模型提交与测试回调提供同一队列，密文映射先写、偏好提交后才清孤立密文；失败保留旧活动 Token。safeStorage 使用锁定版本异步 API 和 result 字段，无明文降级。shouldReEncrypt 自动轮换留待原生验证，不假称已完成。

service 只能通过 main/utility 私有 RPC 取得批准版本的请求配置，renderer 无通用解密入口。真实加密字节与故障队列由系统 Adapter 测试，实际 Windows safeStorage/Keychain/商业服务仍待验收，见[实施记录](../06-实施/InkNote_模型接入实施_2026-11-30.md)。
