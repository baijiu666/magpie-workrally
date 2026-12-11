# WorkRally 0.9.27 登录方式逆向结论（纯静态）

证据等级：**[实证]**=代码或本机文件原样读到；**[推断]**=由代码结构推导；**[未决]**=需真机实验。
路径缩写：
- `main.js` / `env-init.js` / `preload.js` = `D:\AI\magpie\workrally-reverse\asar\.vite\build\`
- `renderer` = `D:\AI\magpie\workrally-reverse\asar\.vite\renderer\main_window\assets\main-Cn3QhKuG.js`
- `umi.js` / `pslogin.js` = 登录窗实际加载的网页 bundle（`https://zenvideo.gtimg.com/anime/dist/umi.f80a8dc1.js`、`p__ps-login__index.4b58238d.async.js`，本轮 curl 取得，未执行）

本轮未启动客户端、未登录、未发送带凭据请求。仅读取了本机 `%APPDATA%\WorkRally` 下的 DB 元数据（cookie 名/域/标志/长度），未解密任何 value。

## 1. 结论摘要

1. 登录 = 腾讯「智创平台」网页登录（`ps-login` 页），鉴权只用 Cookie，无 Bearer token、无 `safeStorage`（`safeStorage` 在 main.js 0 命中）[实证]。
2. 桌面端不自己调登录接口：它开 480×489 登录窗，等网页自己发起 `GET /zenstudio/api/tviLoginCallback`，只从该响应的 `Set-Cookie` 取 cookie [实证]。
3. Cookie 实际键不是 `uin/skey/p_skey`，而是 `koa:sess`、`koa:sess.sig`、`zuid`、`zuid.sig`、`zaccesstoken`、`zaccesstoken.sig`、`zdeviceid`、`zdeviceid.sig`（本机 DB 8 行）[实证]。main.js 没有任何「按键名挑 cookie」的逻辑（`getCookie` 全量拼接，`setCookie` 原样透传），故换名不影响客户端 [实证]。
4. 「登录成功」条件 = 回调响应带 `set-cookie` **且** `GET /zenstudio/api/user` 返回体 `code===0`；HTTP 状态码不参与判定（未登录时该接口也是 HTTP 200 + `{"code":401}`）[实证]。
5. 持久登录态 = `%APPDATA%\WorkRally\Network\Cookies`（值 `v10` + AES-GCM + DPAPI 包裹的密钥，存于 `Local State`）+ `cloud-user-data-store.json` 的 `isLoggedIn/cloudUserInfo`；`%USERPROFILE%\.workrally\global.json` 与登录无关 [实证]。
6. 客户端只支持「单账号 + 多企业/项目」：没有账号列表文件，换 QQ/微信账号必须退出登录重登；切换企业是 `POST /zenstudio/api/switch-login {corp_id}` [实证]。

## 2. 桌面端登录链路时序

| # | 动作 | 位置 | 等级 |
|---|---|---|---|
| 1 | 渲染进程 `cloudLogin.login()` 经 preload 暴露 | preload.js:27:17034、preload.js:27:28930（`cloudLogin:Yp`）；renderer:5025:12791 | 实证 |
| 2 | 主进程 `CloudLoginService.login()` → `openLoginWindow()`（并发调用排队，已有窗则 focus） | main.js:2001:4963、main.js:2001:9845 前 | 实证 |
| 3 | 建分区会话 `session.fromPartition("persist:login",{cache:false})`，套用网络代理 | main.js:2001:9845 | 实证 |
| 4 | 每次登录前清空该分区 `cookies+localstorage` 并清 HTTP 缓存 | main.js:2001:9954、main.js:2001:10010 | 实证 |
| 5 | 建 `BrowserWindow 480×489`（不可缩放/最小化/全屏，`skipTaskbar`，`parent=主窗`，`webSecurity=app.isPackaged`，`title:"云端登录"`），loadURL(`process.env.LOGIN_URL`) | main.js:2001:10086、main.js:2001:10366 | 实证 |
| 6 | `LOGIN_URL` = `${LOGIN_ORIGIN||SERVER_URL}/ps-login?source=client`；正式 `SERVER_URL=https://workrally.qq.com` | env-init.js:2:1166；env-init.js:2:1228（endpoints 同址） | 实证 |
| 7 | 无 UA 覆写：全文件仅 1 处 `setUserAgent`，属知识库视图（main.js:1949:62616）；登录窗用 Electron 默认 UA。非 `<webview>`，是原生 BrowserWindow | main.js 全文 | 实证 |
| 8 | 全局 `app.on("web-contents-created")` + `did-finish-load` 判断 `url.includes(LOGIN_URL)` 后注册拦截 | main.js:2001:10836、main.js:2001:10978 | 实证 |
| 9 | 拦截条件：`session.webRequest.onHeadersReceived({urls:[INTERCEPT_CALLBACK_URL+"*"]})`，即前缀匹配 `https://workrally.qq.com/zenstudio/api/tviLoginCallback*` | main.js:2001:11250、main.js:2001:11280；env-init.js:2:1265 | 实证 |
| 10 | 只读响应头 `set-cookie` / `Set-Cookie`（兼容数组）；读不到则 warn 后继续等，不关窗 | main.js:2001:11335 | 实证 |
| 11 | `oi.setCookie(headers)` → 解析后写入 **defaultSession**（不是登录分区） | main.js:2001:11456、main.js:1857:23729 | 实证 |
| 12 | 清登录分区内存（origin 下 localstorage + 全部 cookies），保留分区目录 | main.js:2001:9255、main.js:2001:9323 | 实证 |
| 13 | `GET /zenstudio/api/user` 拉用户信息，结果暂存 `pendingUserInfo`（此时**尚未**落盘） | main.js:2001:11511、main.js:2001:11997、main.js:2001:11543 | 实证 |
| 14 | `POST /zenstudio/api/trpc/AigcUserManager/GetUserCorpList {page_info:{page,page_size:20},keyword}` 拉企业列表 | main.js:2001:11608、main.js:2001:6770、main.js:2001:6806 | 实证 |
| 15 | 关登录窗，回调返回 `{userInfo, corpList, currentCorpId, corpTotal}` | main.js:2001:11633、main.js:2001:11566、main.js:2001:11721 | 实证 |
| 16 | 渲染层：`corpTotal>1` 弹「选择登录项目」；否则直接 `commitLogin()` | renderer:5025:12791、renderer:5346:95193 | 实证 |
| 17 | `commitLogin()`：`Mr.setCloudUserInfo` 落盘、`lD(uid)` 仅上报 Aegis、`refreshPostLoginConfig({resetArchivePause:true})` | main.js:2001:5007、main.js:2001:5137、main.js:2001:14552 | 实证 |
| 18 | 登录后配置刷新：`GET /zenstudio/api/getShiplyConfig` + `GET /api/wuji/desktopModels`，再预热知识库 | main.js:2001:13344、main.js:2001:12428、main.js:2001:15162 | 实证 |
| 19 | 权限/IP 闸门：`specialToggle.access===false` 时清缓存并 `logout()` | main.js:2001:13703 | 实证 |
| 20 | 失败兜底：任何一步抛错 → `oi.clearCookie()` + 关窗 + reject | main.js:2001:11760 | 实证 |
| 21 | 启动时若 store 有用户才刷新（`cloud-user-data-store` 是「已登录」唯一依据） | main.js:5185:2677、main.js:2001:3437、main.js:218:35909 | 实证 |

登录成功判定（三处口径）：
- 桌面：回调有 `set-cookie` 且 `/zenstudio/api/user` 业务码 0 [实证 main.js:2001:11335 / 1857:24951 响应拦截器 `s.code!==0` 即抛]。
- 网页：`loginAnime` 返回 `code===ELoginRetCode.Success(0)` 才 toast「登录成功」[实证 umi.js:1241:238334、umi.js:1241:239131]。
- HTTP 状态码不作为判据：未带 cookie 请求 `/zenstudio/api/user` 得 `HTTP/1.1 200` + `{"code":401,"msg":"登录失效，请重新登录！"}`（本轮 curl）[实证]。

## 3. 登录窗里的网页链路（决定「登录方式」）

| 步 | 内容 | 位置 | 等级 |
|---|---|---|---|
| W1 | `?source=client` → `isClient=true`；登录窗标题被改成 `workrally-登录` | pslogin.js:1:5724 | 实证 |
| W2 | 登录 SDK：`bv_toolkit.v("ps-login", LoginConstructor)`，`new LoginConstructor({id:"login-toolkit", appid:"1035", scenes})` | pslogin.js:1:8936 | 实证 |
| W3 | `scenes=["weixin","sms"]`，`isClient` 时追加 `"ioa"` → 桌面端可选 **微信 / 短信验证码 / IOA（腾讯内部统一登录）** | pslogin.js:1:8815 | 实证（scenes）/ 推断（ioa 语义） |
| W4 | SDK 回调 `login` 事件给出 `res.code`（token）与 `res.scene` | pslogin.js:1:5724 后 | 实证 |
| W5 | token → `GET /zenstudio/api/tviOauthCheck?token=<token>`，取 `data.auth`（JWT，`jwt_decode` 可读 `id`） | pslogin.js:1:11851、pslogin.js:1:11993 | 实证 |
| W6 | `GET /zenstudio/api/tviLoginCallback?code=<auth>&domain=workrally[&loginScene][&invitationCode]` —— 服务端在此下发 Set-Cookie | umi.js:1241:239131、pslogin.js:1:6977 | 实证 |
| W7 | 成功后 `fetchInitialData()` 再取 `/zenstudio/api/user`；有 `window.uxpHost`（腾讯视频客户端内嵌）才 `postMessage({action:"loginCallback",...{zuid,zaccesstoken,zdeviceid}})`，否则仅前端跳转 | pslogin.js:1:6106、pslogin.js:1:6398、pslogin.js:1:6606 | 实证 |
| W8 | 桌面端不用这个 postMessage：main.js 无 `uxpHost`/`tviOauthCheck` 字符串（0 命中），只靠 W6 的响应头 | main.js 全文 | 实证 |

结论：桌面登录窗里可见三种方式（微信扫码、短信、IOA）；具体扫码/短信 UI 由远程 SDK 渲染，未展开 [未决]。桌面侧不关心用哪种方式，只等 cookie。

## 4. Cookie 明细

`Cookies` 表实测 8 行，`host_key=workrally.qq.com`，`path=/`，全部 `is_secure=1`、`is_httponly=1`、`samesite=1`(Lax)、`is_persistent=1`，`encrypted_value` 前缀 `v10` [实证]。

| 名称 | encrypted_value 长度 | 有效期(UTC) | 含义 | 等级 |
|---|---|---|---|---|
| `koa:sess` | 175 | 2026-12-23T06:58:32Z | koa 会话（值 base64 JSON：`{secret,_expire,_maxAge}`，本轮匿名访问实测结构） | 实证 |
| `koa:sess.sig` | 90 | 同上 | 上述 cookie 的 HMAC 签名 | 实证 |
| `zaccesstoken` | 417 | 同上 | 平台访问令牌（LoginConstructor appid=1035 签发） | 实证（名）/推断（语义） |
| `zaccesstoken.sig` | 90 | 同上 | 签名 | 实证 |
| `zuid` | 95 | 同上 | 平台用户 ID | 实证 |
| `zuid.sig` | 90 | 同上 | 签名 | 实证 |
| `zdeviceid` | 99 | 同上 | 设备 ID | 实证 |
| `zdeviceid.sig` | 90 | 同上 | 签名 | 实证 |

- 域名：`workrally.qq.com`（host-only，非 `.qq.com`），与 `env-init` 的 `SERVER_URL` 一致 [实证]。
- 有效期约 12 天（登录时点为 2026-12-11；curl 首页 Set-Cookie 的 `expires` 同为 2026-12-23，返回体 `_maxAge=10368000000`≈120 天，实际以服务端 `expires` 为准）[实证]。
- 无 `uin`/`skey`/`p_uin`/`p_skey`/`RK` 任何痕迹：main.js 中 `skey` 仅命中 MIME `mosskey-*` 噪声 [实证]。
- 写入方式：`session.defaultSession.cookies.set({url:getServerUrl(), expirationDate, ...pick(name,value,domain,path,secure,httpOnly)})`；`sameSite` **未显式传**，故取 Chromium 默认 Lax，与 DB 相符 [实证 main.js:1857:23816、1857:23851、1857:23920]。
- 发送方式：Rally 请求拦截器把 `cookies.get({url:server})` 全量拼成 `Cookie: n=v; n=v`；基础头仅 `Channel: desktop`、`X-Client-Version: 0.9.27`，无签名参 [实证 main.js:1857:23575、1857:23642、1857:24633、1711:6796]。

## 5. 本机落盘与导入路径

| 用途 | 路径（本机已存在） | 说明 | 等级 |
|---|---|---|---|
| 主登录 Cookie | `%APPDATA%\WorkRally\Network\Cookies` | Chromium SQLite，表 `cookies`；**注意在 Network 子目录，不是根目录 Cookies** | 实证 |
| 解密密钥 | `%APPDATA%\WorkRally\Local State` | `os_crypt.encrypted_key`，base64 解码后前缀 `DPAPI` | 实证 |
| 「已登录」标记 + 用户信息 | `%APPDATA%\WorkRally\cloud-user-data-store.json` | `cloudUserLoginState:{isLoggedIn,cloudUserInfo{name,avatar,corpName,corpId,corpType,uid,ecell,corpRole,customizedInfo},lastUpdated}` | 实证（main.js:218:35909、218:35965）+ 本机文件形状实测 |
| 套餐/功能开关缓存 | `%APPDATA%\WorkRally\shiply-config-store.json` | 与登录绑定，登出即清 | 实证 |
| 内置模型缓存 | `%APPDATA%\WorkRally\builtin-models-store.json` | 登录后拉取 | 实证 |
| 登录窗临时分区 | `%APPDATA%\WorkRally\Partitions\login\Network\Cookies` | `persist:login`，登录前/后各清一次；本机实测 **0 行**，不留 passport 态 | 实证 |
| 知识库网络分区 | `%APPDATA%\WorkRally\Partitions\workrally-knowledge-api\Network` | BFF 模式无 Cookies 文件（本机实测） | 实证 |
| 知识库 localStorage | `%APPDATA%\WorkRally\Local Storage\leveldb` | `weknora_*`（门户 WebContentsView 走 defaultSession） | 实证 |
| 实例注册表 | `%USERPROFILE%\.workrally\global.json` | `{activeInstanceId:"personal",version:1}`，**与登录无关** | 实证（main.js:1382:30487）+ 本机文件 |
| 环境开关 | `%USERPROFILE%\.workrally\app-env.json` | 不存在=正式环境；存在且 `isOnline:false` 会改 `LOGIN_URL`/回调域 | 实证（env-init.js:2:2046 区） |
| 业务库 | `%APPDATA%\WorkRally\dbs\workrally.db` | `tasks.ownerUid`、`workspaces.corpId` 等归属字段，不是凭据 | 实证 |

本机导入前置条件（顺序不可省）：
1. 必须同一 Windows 用户 + 同一台机器：`Local State` 的 `encrypted_key` 是 DPAPI 包裹（`RFBBUEk`=`DPAPI`），`CryptUnprotectData` 才能解开，得到 32 字节 AES 密钥 [实证]。
2. `encrypted_value` = `"v10"`(3B) + nonce(12B) + AES-256-GCM(ciphertext+tag) [实证：DB 前缀 `763130`]。
3. 复用到插件/其它进程时直接 `session.defaultSession.cookies.set({url:"https://workrally.qq.com", name, value, domain:"workrally.qq.com", path:"/", secure:true, httpOnly:true, expirationDate})` 即可，与 `oi.setCookie` 等价；cookie **值**只能靠 DPAPI 解出，不能跨机搬运 [实证 main.js:1857:23729 + 本机 Local State]。
4. 只写 Cookie 不够：界面「已登录」读 `cloud-user-data-store.json`。要跳过登录窗，需同时写 `cloudUserLoginState.isLoggedIn=true` 与 `cloudUserInfo{uid,corpId,...}`（`m1()` 的缓存键是 `uid:corpId`，main.js:2001:3043）[实证]。
5. 可用性校验：带 cookie `GET https://workrally.qq.com/zenstudio/api/user`，body `code===0` 才算有效；HTTP 200 不代表有效 [实证 curl]。

## 6. switch-login 与多账号

| 项 | 结论 | 位置 | 等级 |
|---|---|---|---|
| 触发 | 渲染层「切换项目/选择登录项目」弹窗，确认时 `cloudLogin.switchCorp(corpId)` | renderer:5346:95193、renderer:5346:93635 | 实证 |
| 请求 | `POST /zenstudio/api/switch-login`，body `{corp_id}`，走 `postRaw` 拿原始头 | main.js:2001:7984、endpoints（2001:8010） | 实证 |
| 更新本地态 | 读响应 `set-cookie`（字符串或数组）→ `oi.setCookie` 覆盖 defaultSession；无 set-cookie 只 warn，不失败 | main.js:2001:8191、main.js:2001:8218 | 实证 |
| 再校验 | 重新 `GET /zenstudio/api/user` → `Mr.setCloudUserInfo` 覆盖 store → `lD(uid)` → 清内置模型缓存 → 刷新 shiply/models → `qt.resetSession()` 重置知识库 → 预热知识库 | main.js:2001:8321、main.js:2001:8496、main.js:2001:8525 | 实证 |
| 响应体 | 代码不解析 body，只看头；因此「哪个字段是新账号」在客户端不存在 | main.js:2001:7984 区 | 实证 |
| 账号标识 | 唯一身份字段 `cloudUserInfo.uid` + `corpId`；缓存键 `${uid}:${corpId}` | main.js:2001:12249、2001:3043 | 实证 |
| 多账号 | 不支持并存：store 只存一个 `cloudUserInfo`；登录前清 `persist:login`，回调覆盖 defaultSession cookie；换账号 = `logout()`（`clearCookie`+清 store/shiply/models）再登录 | main.js:218:35965、2001:6263、2001:5666 | 实证 |
| 企业列表 | `GetUserCorpList` 分页（默认 20/页，带 keyword 搜索），`is_login_corp` 标当前企业 | main.js:2001:6770、2001:2719 | 实证 |
| 上限 | `maxCorp:5`、`corpCreateDisabled:false`（默认值，服务端可覆盖 `corp_control`） | main.js:9:344 区（`vKe`）、2001:2719（`zpn`） | 实证 |

补充：充值窗等内置浏览器遇到 `/(oauth-login|ps-login|login)` 路径不会自行登录，只弹「请回客户端重新登录」[实证 main.js:4040:8482]。

## 7. weknora（知识库）子系统

| 项 | 结论 | 位置 | 等级 |
|---|---|---|---|
| 是否独立登录 | 默认 BFF 模式：不独立登录，复用主 Cookie；`token` 常量为字符串 `"bff"` | main.js:1883:4575、main.js:1949:31914 | 实证 |
| 接入点 | `${SERVER_URL}/api/weknora`；`sm()` 判断 pathname 命中即 BFF 模式 | main.js:1883:4557、main.js:1883:5107 | 实证 |
| 请求鉴权 | `fetchViaBff` 删掉 `Authorization`，手动把 defaultSession 的 Cookie 拼进 `Cookie` 头；无 cookie 时警告「Grail 将返回登录失效」 | main.js:1883:7705、main.js:1883:7760 | 实证 |
| 身份/空间 | `GET /api/weknora/api/v1/auth/me`、`/tenants`、`/auth/switch-tenant`（均带主 Cookie，`X-Tenant-ID`） | main.js:1949:3326、main.js:1949:5054 | 实证 |
| 刷新 | BFF 下无 refresh_token；失败时 `recoverExpiredSession` 删 `weknora_token` 并重载门户，再次从 `/auth/me` 重建 | main.js:1993:76 | 实证 |
| 门户视图 | `WebContentsView`，**未指定 partition → defaultSession**，UA 追加 `WorkRallyKnowledge/0.1` | main.js:1949:62189、main.js:1949:62650 | 实证 |
| localStorage 键 | 由主进程注入：`weknora_token`、`weknora_refresh_token`、`weknora_user`、`weknora_tenant`、`weknora_memberships`、`weknora_selected_tenant_id/name`、`weknora_knowledge_bases`、`weknora_current_kb`；BFF 下 token 值即 `"bff"` | main.js:1952:9、main.js:1966:63 | 实证 |
| 存储位置 | 因走 defaultSession：`%APPDATA%\WorkRally\Local Storage\leveldb`（本机未开门户，暂未出现这些键） | main.js:1949:62189 + 本机实测 | 实证/推断 |
| 独立凭据模式 | 仅当 `WORKRALLY_KNOWLEDGE_VIA_BFF=0` 或门户 URL 非 `/api/weknora` 时走直连，需邮箱密码换 JWT，与主登录无绑定 | main.js:1883:5294 区、main.js:1949:3711 | 实证 |
| 与主登录绑定 | 强绑定：切换企业后 `qt.resetSession()` 重放知识库身份；登出后 `prepareKnowledgePortal` 跳过 | main.js:2001:8496、main.js:1949:62189 区 | 实证 |

## 8. 登录页可达性（curl 实测，无凭据）

| URL | 结果 |
|---|---|
| `https://workrally.qq.com/ps-login?source=client` | `HTTP/1.1 200`，无跳转；`Content-Length:8700`，返回 SPA index（`//zenvideo.gtimg.com/anime/dist/umi.f80a8dc1.js`）；`Set-Cookie: koa:sess…`、`koa:sess.sig…`，`expires=Wed, 23 Dec 2026` |
| `https://workrally.qq.com/` | `HTTP/1.1 200`，同一 8700 字节 index，同样下发 `koa:sess` |
| `https://workrally.qq.com/zenstudio/api/user`（无 cookie） | `HTTP/1.1 200` + `{"code":401,"msg":"登录失效，请重新登录！"}` |

结论：登录页可直接打开，无服务端重定向、无 SSO 强制跳转；所有登录交互都在该 SPA 内完成 [实证]。

## 9. 未决清单

1. **服务端最小鉴权集合**：desktop 全量透传 8 个 cookie，但未知哪几个必需（推测 `koa:sess`+`zaccesstoken`+`zuid` 为主）。需真机逐个剔除实验 [未决]。
2. **有效期是否滑动续期**：DB 与响应头都是 12 天固定，是否有响应刷新 cookie 的续期逻辑未观测 [未决]。
3. **cookie 是否随输入框/短信流程变化**：`tviLoginCallback` 是服务端一次性下发还是多次（如 `zdeviceid` 复用）未见 [未决]。
4. **`auth` JWT 与 cookie 的对应关系**：客户端不解析（`jwt_decode` 只在网页侧用于取 `id`），是否可离线换取 cookie 未知 [未决]。
5. **session 过期的用户可见行为**：业务 401 以 body `code=401` 返回，而 `auth:unauthorized` 只在 HTTP 401/网络异常时触发（main.js:1857:25716、2001:14329）→ 推断「cookie 已失效但界面仍显示已登录，直到某次调用失败」。需实测 [推断/未决]。
6. **bv toolkit 内部实现**：微信扫码 / 短信 / IOA 的远程模块（`singleify.js` 为 Module Federation 运行时）未展开，未确认是否 `ptlogin2.qq.com` 或二维码接口 [未决]。
7. **`/oauth-login` 与 `/zenstudio/oauth-login`**：网页路由存在（umi.js 39622 模块），桌面端 `LOGIN_URL` 不指向它，用途（合作方 OAuth？）未确认 [未决]。
8. **企业上限与建企业权限**：`maxCorp:5` 为客户端默认，真实值由 `corp_control` 下发，字段是否还有 `corp_create_disbale`（原文拼写如此）之外的控制项未验证 [未决]。

## 10. 对 structure.md 的纠错

| 旧结论 | 现状 | 证据 |
|---|---|---|
| Cookie 键为 `uin/skey/p_uin/p_skey/RK` | 实际为 `koa:sess(.sig)`、`zuid(.sig)`、`zaccesstoken(.sig)`、`zdeviceid(.sig)` | 本机 `Network\Cookies` 8 行 + curl Set-Cookie |
| `%APPDATA%\WorkRally\Cookies` | 实际在 `%APPDATA%\WorkRally\Network\Cookies`（Chromium 新版布局） | 本机目录实测 |
| 「登录成功 = 某接口 200」 | 判据是 body `code===0`；未登录时 `/zenstudio/api/user` 也是 HTTP 200 | curl 实测 + main.js:1857 响应拦截器 |
| `weknora_*` 属「知识库子系统单独登录」 | BFF 模式下 token 就是 `"bff"`，不是凭据；真实鉴权是主 Cookie | main.js:1883:4575、1883:7705 |
