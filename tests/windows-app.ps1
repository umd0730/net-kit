# インストールした Net-Kit を実際に起動し、画面から操作して確かめる。
# 画面の部品は、読み上げソフトと同じ仕組み（UI Automation）で名前から探す。
# IP設定を変える試験を含むので、試験用の NIC（vEthernet (netkit-test)）がある使い捨ての Windows だけで動かす
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Windows.Forms, System.Drawing
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class Native {
    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] public static extern void mouse_event(uint flags, int x, int y, uint data, UIntPtr extra);
}
'@
[Native]::SetProcessDPIAware() | Out-Null
$exe = Join-Path $env:NETKIT_DIR 'net-kit.exe'
$database = "$env:LOCALAPPDATA\jp.netkit.desktop\net-kit.db"
$testNic = 'vEthernet (netkit-test)'
$out = New-Item -ItemType Directory -Force test-results
$script:shots = 0
$script:failed = 0

function Wait-For([scriptblock]$check, [string]$what, [int]$seconds = 20) {
    $until = (Get-Date).AddSeconds($seconds)
    while ((Get-Date) -lt $until) {
        $found = & $check
        if ($found) { return $found }
        Start-Sleep -Milliseconds 250
    }
    throw "$what が現れません"
}
function Start-App {
    $script:app = Start-Process $exe -PassThru
    Wait-For { $script:app.Refresh(); if ($script:app.HasExited) { throw "起動直後に終了しました（$($script:app.ExitCode)）" }; $script:app.MainWindowTitle -eq 'Net-Kit' } 'ウィンドウ' 60 | Out-Null
    [Native]::SetForegroundWindow($script:app.MainWindowHandle) | Out-Null
    $script:root = [Windows.Automation.AutomationElement]::FromHandle($script:app.MainWindowHandle)
    Start-Sleep 2
}
function Get-Parts {
    $script:root.FindAll('Descendants', [Windows.Automation.Condition]::TrueCondition)
}
# 表の行は、列の中身をつないだ名前になる。一部だけで探すときは * を付ける
function Find-Part([string]$name) {
    foreach ($part in Get-Parts) { if ($part.Current.Name -like $name -and !$part.Current.BoundingRectangle.IsEmpty) { return $part } }
}
function Invoke-Click([string]$name) {
    $part = Wait-For { Find-Part $name } "「$name」"
    $box = $part.Current.BoundingRectangle
    [Native]::SetCursorPos($box.X + $box.Width / 2, $box.Y + $box.Height / 2) | Out-Null
    Start-Sleep -Milliseconds 150
    [Native]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero)
    [Native]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero)
    Start-Sleep -Milliseconds 500
}
function Send-Keys([string]$keys) {
    [Windows.Forms.SendKeys]::SendWait($keys)
    Start-Sleep -Milliseconds 300
}
function Save-Shot([string]$name) {
    $area = [Windows.Forms.SystemInformation]::VirtualScreen
    $image = [Drawing.Bitmap]::new($area.Width, $area.Height)
    [Drawing.Graphics]::FromImage($image).CopyFromScreen($area.Location, [Drawing.Point]::Empty, $area.Size)
    $script:shots++
    $image.Save((Join-Path $out ('{0:00}-{1}.png' -f $script:shots, $name)))
}
# 1つ失敗しても残りを続け、最後にまとめて知らせる
function Step([string]$name, [scriptblock]$run) {
    try { & $run; Write-Host "OK  $name" }
    catch {
        $script:failed++
        Write-Host "NG  $name`n    $_"
        try { Get-Parts | ForEach-Object { "      $($_.Current.ControlType.ProgrammaticName) $($_.Current.Name)" } | Select-Object -First 80 | Write-Host } catch { }
    }
    try { Save-Shot $name } catch { Write-Host "    画像を保存できません: $_" }
}
function Test-Saved([string]$text) {
    # 書き込み中の内容は net-kit.db-wal にある
    $bytes = foreach ($file in $database, "$database-wal") {
        if (Test-Path $file) {
            $stream = [IO.File]::Open($file, 'Open', 'Read', 'ReadWrite')
            $copy = [IO.MemoryStream]::new()
            $stream.CopyTo($copy); $stream.Dispose()
            [Text.Encoding]::UTF8.GetString($copy.ToArray())
        }
    }
    ($bytes -join '').Contains($text)
}

Start-App
Step '起動する' {
    if (!(Test-Path $database)) { throw '保存先に台帳がありません' }
    Wait-For { Find-Part '機器を追加' } '「機器を追加」' | Out-Null
}
Step '台帳に機器を登録する' {
    Invoke-Click '機器を追加'
    Send-Keys 'TEST-PLC{TAB}127.0.0.1{ENTER}'
    Wait-For { Test-Saved 'TEST-PLC' } '保存した機器' | Out-Null
    Wait-For { Find-Part '*TEST-PLC*127.0.0.1*' } '台帳の行' | Out-Null
}
Step 'ネットワーク情報を見る' { Invoke-Click 'ネットワーク情報'; Start-Sleep 2 }
Step 'Pingを送る' {
    Invoke-Click 'Ping'
    Invoke-Click '台帳から選ぶ'
    Invoke-Click '*TEST-PLC*'
    Send-Keys '{ESC}'
    Invoke-Click '送信を開始'
    Wait-For { Find-Part '127.0.0.1*TEST-PLC*' } 'Pingの結果' | Out-Null
}
Step 'IP設定の確認を開く' { Invoke-Click 'IP設定'; Start-Sleep 2; Invoke-Click 'IP設定を適用' }
Step '終了する' {
    $script:app.CloseMainWindow() | Out-Null
    if (!$script:app.WaitForExit(15000)) { throw '終了しません' }
}
Start-App
Step '次の起動でも台帳が残っている' {
    Invoke-Click '管理台帳'
    Wait-For { Find-Part '*TEST-PLC*127.0.0.1*' } '台帳の行' | Out-Null
}
$script:app.CloseMainWindow() | Out-Null
if (!$script:app.WaitForExit(15000)) { $script:app.Kill() }
if ($script:failed) { throw "$($script:failed)件が失敗" }
Write-Host 'すべて通過'
