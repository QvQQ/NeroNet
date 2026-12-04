# 协议回归与临时私聊边界

本次修复基于仓库已有的 `app/index.mjs` 单文件发行结构，不改动 Native 组件或引入依赖。

## 行为变化

- 实时私聊接受 QQ 消息类型 141；OneBot 事件仍为 `message_type=private`，并以 `sub_type=group`、`group_id`、`temp_source=0` 保留群临时会话来源。普通好友和群消息的类型不变。
- 收到带有效来源群 UIN 和对端 UID 的非自身 141 消息时，当前 UpperCore 保存该对端的临时路由。普通私信动作可以使用此路由发送 `grpTmp`，不接受客户端自行提供来源群或 UID 来创建临时会话。
- 临时消息的 `contentHead` 为 `type=1 / subType=0 / c2cCmd=0`，两个零值显式编码；时间戳以 MessageControl 写入请求字段 6 `syncCookie`。普通好友的 `c2c`、`c2cCmd=11` 和 `ctrl` 保持原有字节格式。
- 临时私聊图片在媒体准备前选定可信会话快照，并贯穿上传申请和最终发送。上传仍用 `0x11c5_100`、`sceneType=1`、`accountType=2`；`c2c.targetUid` 等于快照中的 `toUid`，`c2c.routingHead` 写入完整 `RoutingHead{grpTmp{groupUin,toUid}}` 编码，来源群沿用入站保存的 wire UIN。普通好友和群图片上传保留原有黄金字节。
- 群目录保留现有 GroupListInfo 字段 10 `shutUpAllTimestamp`。OneBot 的 `group_all_shut` 按实际截止时间映射：未来为 -1，零或已过期为 0；缺少整个群资料或内部状态无效为 null。有效 proto3 群资料中省略的零标量仍按零解释。

## 临时会话边界

- 路由按 UpperCore 实例、账号和对端隔离；最多 1024 项，有效期 30 分钟。新有效 141 刷新路由，普通好友消息 166 清除；208/529 不清除已有路由，也不延长有效期。已缓存的真实好友仍走普通好友通道。
- 关闭、账号切换或重启后不会恢复旧路由。需要收到新的 141 才能使用临时路由；不会按群成员关系推断来源或重放旧消息。
- QQ 的发送拒绝原样向调用者返回，不自动重试、不自动加好友。开始发送时没有有效来源（含已过期来源）仍保留原有普通 C2C 行为；对端 UID 缺失时保留原有本地错误，不使用调用者的 UID 或群来源提示补全身份。
- 图片读取前校验已保存临时路由与对端 UID；冲突时不读取远程素材。下载完成后的上传申请、Highway 获取 session 与端点审批后、每次分块读取及 HTTP POST（含端点轮换、网络/繁忙重试）前、连接建立后实际写入 socket 前，以及最终 `PbSendMsg` 前再次校验同一账号、账号代次、缓存记录身份和有效期。准备期间 TTL 到期、166 清除、任意有效 141 刷新（即使字段相同）、UID 冲突、好友缓存变化、切换账号或关闭都会以 `NERONET_TEMPORARY_SESSION_INVALID` 终止，不换来源、不回退普通 C2C。上传申请被拒绝时不会调用 Highway 或 `PbSendMsg`。
- 临时文字和图片的 QQ 服务端接受、必要的 Highway 上传及收端图片可见性仍需真机确认。本回归验证真实 bundle 的请求序列化、路由选择和异步边界，不代表 QQ 服务器一定接受或对方一定收到。临时文件及合并转发使用独立流程，语音和视频上传也未在此次图片修复中扩展来源字段。

临时消息格式参考：[WeQ 发消息文档](https://weq-devs.github.io/WeqDocs/develop/send-message.html)。公开实现对临时消息的 contentHead 和时间戳位置存在版本差异；此补丁采用该文档较新的抓包说明。临时图片上传字段参考 [SnowLuma 的固定修复提交](https://git.fragrance.moe/Momoko-Ayase/SnowLuma/commit/1914880df48f1b3f5bb4f852d669bf9dbe00bbc3)，与当前 bundle 已有 schema 交叉核对；这些参考资料均不视为本补丁的真机验收。

## 运行回归

使用 Node.js 24，在仓库根目录运行：

```sh
node --check app/index.mjs
node --test tests/*.test.mjs
```

此仓库的发行目录为 Windows 布局。在 Windows 上，既有 `scripts/Test-NeroNet.ps1` 调用以下原有入口，校验发行文件及 Native 清单：

```sh
node app/index.mjs check .
```

Linux 上可以使用 `sha256sum --check SHA256SUMS.txt` 校验文件摘要。直接运行 `check` 会按宿主系统寻找 Linux 启动文件，因此不能用该 Windows 目录验证 Linux 发行包；文件校验也不执行 Native 组件或证明 QQ 可用。

测试使用合成号码、UID、固定时间和内存中的传输响应；不连接 QQ、启动网关或读取用户数据。辅助加载器只载入发行文件的声明部分，移除 CLI 入口后导出需要的内部对象。覆盖实际 protobuf 解码、UpperCore、OneBot 动作、MessageSender 和请求字节；测试不以替代实现重复生产逻辑。

`SHA256SUMS.txt` 同步记录改动和新增文件的校验值，并保留其余发行文件的原始条目。Windows QQ 实测不在这些离线测试的范围内。
