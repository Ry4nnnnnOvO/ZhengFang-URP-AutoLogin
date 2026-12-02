# 卸载 URP 教务验证码识别宿主（只删本脚本注册过的东西）
# 用法：powershell -NoProfile -ExecutionPolicy Bypass -File uninstall_host.ps1

$HOST_NAME = 'app.urp.autologin.ocr'
$targets = @(
    "HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\$HOST_NAME",
    "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$HOST_NAME"
)
foreach ($t in $targets) {
    if (Test-Path $t) {
        Remove-Item -Path $t -Recurse -Force
        Write-Host "removed $t"
    } else {
        Write-Host "absent  $t"
    }
}
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$manifest = Join-Path $here 'app.urp.autologin.ocr.json'
if (Test-Path $manifest) { Remove-Item $manifest -Force; Write-Host "removed $manifest" }
Write-Host ''
Write-Host '已完成。到 edge://extensions 移除扩展即可。'
