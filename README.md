# 正方 URP 教务自动登录

一个用于**正方 URP 教务系统**（`j_spring_security_check` 登录表单）的 Edge / Chrome 扩展：
打开登录页后自动填账号密码、识别图形验证码、点登录。

验证码识别跑在**本机**（ddddocr），图片不出本机、不联网；识别宿主由扩展按需拉起，离开登录页自动退出。

## 适用条件

- 教务系统是**正方 URP 系**（登录表单提交到 `/j_spring_security_check`，字段 `j_username` / `j_password` / `j_captcha`）
- 登录页有图形验证码
- 系统为 Windows（宿主安装脚本目前只提供 Windows 版）

不是正方系统的教务不能直接用；正方不同版本的选择器差异可在 `content.js` 的 `SEL` 表里补。

## 功能

- 按配置的站点域名**动态注入**脚本，不写死学校、不读取其它网站
- 自动填充账号密码并提交（触发页面自带的密码加密逻辑）
- 本地 OCR 识别验证码，9 个变换投票给置信度
- 验证码错 → 自动换图重试（可配上限）；密码错 / 账号锁定 → 立即停手
- 识别不可靠时只填不提交，把结果交给你核对
- 设置页可查看调试日志（账号脱敏、验证码、票数、结果，**不记录密码**）

## 结构

```
extension/            Edge 扩展（manifest v3）
  manifest.json       权限、固定扩展 ID（key）
  icons/
  src/background.js   service worker：按站点注入、native messaging、设置、统计
  src/content.js      登录页自动登录主流程（候选选择器）
  src/options.*       设置页（站点、授权、账号、识别、调试日志）
  src/popup.*         工具栏弹窗
  src/selfcheck.*     本地自检（3 张内置样本）
  src/preset.example.json  预填账号模板
host/                 本地 OCR 宿主
  host.py             stdin/stdout 协议，也支持 --http 模式
  install_host.ps1    注册 native messaging（HKCU，无需管理员）
  uninstall_host.ps1  卸载
  host.bat            启动器
```

## 安装

### 1. 装 Python 依赖

```bash
python -m pip install ddddocr -i https://pypi.tuna.tsinghua.edu.cn/simple
```

### 2. 注册识别宿主

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File host\install_host.ps1
```

脚本会：定位已装 ddddocr 的 Python → 生成宿主清单 → 写入
`HKCU\Software\Microsoft\Edge\NativeMessagingHosts\app.urp.autologin.ocr`。
看到 `DONE` 即完成。Python 在非默认位置时先设 `$env:URP_PY`。

### 3. 加载扩展

`edge://extensions` → 开发人员模式 → 加载解压缩的扩展 → 选择 `extension` 目录。

扩展 ID 由 `manifest.json` 的 `key` 固定，宿主清单的 `allowed_origins` 与之对应；换 key 需两边同时改。

### 4. 配置

打开扩展设置页：

1. 填**站点域名**（如 `jwxt.example.edu.cn`，不带 `http://` 和路径）
2. 点**授权访问**（扩展只在你授权的站点注入脚本）
3. 填学号 / 密码，保存
4. 可选：点「测试连接」确认宿主可用，或「打开自检页」验证识别链路

之后打开该站点的登录页即可自动登录。

## 适配不同学校/版本

| 情况 | 改哪里 |
| --- | --- |
| 域名不同 | 设置页填即可，不用改代码 |
| 登录页元素 id 不同 | `src/content.js` 的 `SEL` 表，按顺序追加候选选择器 |
| 验证码不是 4 位 | `src/content.js` 的 `NSLOT` / `host/host.py` 的投票参数 |
| 宿主名字想改 | `manifest.json` 的 `key`、`background.js` 的 `HOST_NAME`、`install_host.ps1` 的 `$HOST_NAME` 三处保持一致 |

## 原理

扩展没有权限直接启动进程，因此用 Native Messaging：`chrome.runtime.connectNative`
拉起 `host/host.py`，把验证码图片（base64）经本地管道发过去，ddddocr 识别后回传。
连接生命周期等于宿主进程生命周期——页面跳转或空闲后连接断开，Python 进程自动退出。

识别以原图结果为锚点，再用 8 个轻微变换（±4°、0.92/1.0/1.08 缩放）交叉验证，票数作为置信度；
低于阈值不自动提交，改为填好后等你核对。

## 安全与隐私

- 默认不申请任何站点权限，只在设置页授权的域名上注入
- 账号密码仅存本机 `chrome.storage.local`；`preset.json` 默认不入库
- 验证码图片只在本机进程间传递，不发网络请求
- 调试日志不记录密码

## 免责声明

本项目仅用于自动化**本人账号**的登录流程。使用者需自行遵守所在学校的信息系统使用规定，
不得用于代他人登录、绕过风控或其它违规用途。作者不对使用后果负责。

## License

MIT
