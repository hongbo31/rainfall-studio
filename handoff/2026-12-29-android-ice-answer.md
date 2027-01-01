# 安卓 1.4.3 仅共享屏幕时 ICE 空地址诊断

Mate X5 已配对，用户选择仅共享屏幕后报“手机未能连通远控中继”。现场只读核对工作坊本地与公网 desk/ice 均为 STUN，forceRelay=false，无 TURN。桌面无头 Chromium 返回 host 和 srflx，另有候选错误 701。未记录地址、配对码或密钥。设备列表查询时目标手机离线。

旧 RemoteProjection.sendAnswer 在 localDescription 里没有 a=candidate: 时立即失败，onIceCandidate 没有使用。仅凭此现象无法确认设备是否真的取得过候选。1.4.3（9）把回调留在本次 PeerConnection，跟踪撤销事件，只有原描述没有候选时才尝试按媒体分段补入，不扩大仅中继策略。过早的 COMPLETE 不再立即终止，沿用 14 秒上限；没有候选时手机提示区分网络地址和中继。仅共享授权、手势授权、鉴权和设备配对保持原规则。工作坊 InternetRemoteAssist.tsx 的 ICE_FAILED 文案同步更新。

已同步常用入口源码。AndroidManifest.xml、RemoteProjection.java、IceAnswer.java、test/IceAnswerTest.java，桌面提示与交接索引。本地 Java 断言覆盖空值、回调去重、撤销、分段、保留已有候选、仅中继和拒绝无效行。双 ARM 构建与 v2/v3 原证书验证通过，试用位 HEAD 200，公网校验件匹配。工作坊仅后台构建。未重启在用客户端。回退用构建根 internet-remote/public-apk-v8-* 的旧试用包和校验件；新包在 qa-android-ice143 记录。未实测实体 Mate X5 取流与跨网连接，仍需真机确认系统屏幕共享。当前网络若无法直连还需可用 TURN。共用 HTTPS 地址仅用于配对和信令，不提供 TURN。
