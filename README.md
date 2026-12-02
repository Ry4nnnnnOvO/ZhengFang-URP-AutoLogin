# NCNU 教务一键登录

一个用于校园教务系统（正方 URP 系，`j_spring_security_check` 表单）的 Edge / Chrome 扩展：
打开登录页后自动填账号密码、识别图形验证码、点登录。

验证码识别跑在**本机**（ddddocr），图片不出本机、不联网；识别宿主由扩展按需拉起，离开登录页自动退出。

## 功能

- 自动填充账号密码并提交（触发页面自带的密码加密逻辑）
- 本地 OCR 识别 4 位图形验证码，9 个变换投票给置信度
- 验证码错 → 自动换图重试（可配上限）；密码错 / 账号锁定 → 立即停止
- 识别不可靠时只填不提交，把结果交给你核对
- 设置页可查看调试日志（账号脱敏、验证码、票数、结果）

## 结构

```
extension/            Edge 扩展（manifest v3）
  src/background.js   service worker：native messaging / 设置 / 统计
  src/content.js      登录页自动登录主流程
  src/options.*       设置页
  src/popup.*         工具栏弹窗
  src/selfcheck.*     本地自检（3 张内置样本）
  src/preset.example.json  预置账号模板（复制为 preset.json 生效）
host/                 ddddocr 识别宿主
  host.py             stdin/stdout 协议，也支持 --http 模式
  install_host.ps1    注册 native messaging（Windows，HKCU，无需管理员）
```

## 安装

### 1. 准备 Python 与 ddddocr

```bash
python -m pip install ddddocr -i https://pypi.tuna.tsinghua.edu.cn/simple
```

### 2. 注册识别宿主

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File host\install_host.ps1
```

脚本会定位已装 ddddocr 的 Python、生成宿主清单、写入
`HKCU\Software\Microsoft\Edge\NativeMessagingHosts\`。看到 `DONE` 即完成。

### 3. 加载扩展

`edge://extensions` → 开发人员模式 → 加载解压缩的扩展 → 选择 `extension` 目录。

扩展 ID 由 `manifest.json` 里的 `key` 固定，宿主清单的 `allowed_origins` 与之对应；
换 key 的话两边都要改。

### 4. 配置

`extension/src/preset.example.json` 复制为 `preset.json` 并填入账号（或用设置页保存）。
设置页可测宿主连接，也可打开自检页验证识别链路。

## 适配其它学校

改三处即可：

1. `extension/manifest.json` 的 `host_permissions` 与 `content_scripts.matches`
2. `extension/src/popup.js` 里判断当前标签页的域名正则
3. `extension/src/content.js` 顶部的字段选择器（`#input_username` 等）

验证码尺寸/颜色不同的话，调整 `content.js` 里取图后的处理或宿主侧预处理。

## 原理

扩展没有权限直接启动进程，因此用 Native Messaging：`chrome.runtime.connectNative`
拉起 `host/host.py`，把验证码图片（base64）经本地管道发过去，ddddocr 识别后回传。
连接生命周期等于宿主进程生命周期——页面跳转或空闲后连接断开，Python 进程自动退出。

识别用原图结果作锚点，再用 8 个轻微变换（±4°、0.92/1.0/1.08 缩放）交叉验证，
票数作为置信度；低于阈值不自动提交。

## 免责声明

本项目仅用于**自动化本人账号的登录流程**。使用者需自行遵守所在学校的系统使用规定，
不得用于代他人登录、绕过风控或其它违规用途。作者不对使用后果负责。

## License

MIT
