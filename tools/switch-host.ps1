<#
切换工作台监听地址：lan（0.0.0.0，手机同 WiFi 可直连） / local（127.0.0.1，仅本机）。

背景：DSH 工作台默认只绑 127.0.0.1，手机浏览器打不开。要在手机上直接上传持仓截图，
就得让 web 服务监听 0.0.0.0。但工作台**没有鉴权**，局域网内任何人都能打开，
所以出门或换到不可信网络时必须切回 local。

用法：
    pwsh -File tools/switch-host.ps1 status   # 看当前监听地址与访问链接
    pwsh -File tools/switch-host.ps1 lan      # 允许手机访问
    pwsh -File tools/switch-host.ps1 local    # 只允许本机访问（默认安全态）

改完需要「完整退出并重启 DSH」才生效（仅重载页面不会重新绑定端口）。
#>
param(
  [Parameter(Position = 0)]
  [ValidateSet('status', 'lan', 'local')]
  [string]$Mode = 'status'
)

$ErrorActionPreference = 'Stop'
$profiles = @(
  'C:\Users\Lihu\.dsh\profiles\desktop\cordis.patch.yml',
  'C:\Users\Lihu\.dsh\profiles\web\cordis.patch.yml'
)

function Get-WebserverHost([string]$text) {
  $m = [regex]::Match($text, 'id:\s*"?webserver"?[\s\S]{0,400}?host:\s*(\S+)')
  if ($m.Success) { return $m.Groups[1].Value.Trim('"', "'") }
  return $null
}

if ($Mode -eq 'status') {
  foreach ($file in $profiles) {
    if (-not (Test-Path $file)) { Write-Host "$file  —— 不存在"; continue }
    $host_ = Get-WebserverHost (Get-Content $file -Raw)
    Write-Host ("{0}  ->  {1}" -f (Split-Path $file -Parent | Split-Path -Leaf), $host_)
  }
  Write-Host ''
  Write-Host '手机访问地址（当前机器局域网 IP + 3080）：'
  Get-NetIPAddress -AddressFamily IPv4 |
    Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' } |
    ForEach-Object { Write-Host ("  http://{0}:3080/dsh-invest/" -f $_.IPAddress) }
  return
}

$target = if ($Mode -eq 'lan') { '0.0.0.0' } else { '127.0.0.1' }
$changed = 0
foreach ($file in $profiles) {
  if (-not (Test-Path $file)) { Write-Host "跳过（不存在）：$file"; continue }
  $text = Get-Content $file -Raw
  $current = Get-WebserverHost $text
  if ($null -eq $current) { Write-Host "跳过（没找到 webserver 段）：$file"; continue }
  if ($current -eq $target) { Write-Host "无需修改：$file（已是 $target）"; continue }
  $replaced = [regex]::Replace(
    $text,
    '(id:\s*"?webserver"?[\s\S]{0,400}?host:\s*)(\S+)',
    { param($m) $m.Groups[1].Value + $target }
  )
  Set-Content -Path $file -Value $replaced -NoNewline -Encoding UTF8
  Write-Host ("已改：{0}  {1} -> {2}" -f $file, $current, $target)
  $changed++
}

Write-Host ''
if ($changed -eq 0) {
  Write-Host "当前已经是 $target，无需重启。"
} else {
  Write-Host '需要完整退出并重启 DSH 才会重新绑定端口。'
  if ($Mode -eq 'lan') {
    Write-Host '提示：工作台没有鉴权，只在家里/可信 WiFi 下开着；出门前记得切回 local。'
    Write-Host '手机访问：'
    Get-NetIPAddress -AddressFamily IPv4 |
      Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' } |
      ForEach-Object { Write-Host ("  http://{0}:3080/dsh-invest/" -f $_.IPAddress) }
  }
}
