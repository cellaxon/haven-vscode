# 안내서·홈페이지용 실행 화면을 찍는다.
#
# 쓰는 법(저장소 위치에서): npm run package; pwsh -File scripts/capture.ps1
#
# - 만든 VSIX를 따로 만든 VS Code 프로필(.capture/ext, .capture/user-*)에 깔아 쓴다. 평소 VS Code 설정·확장과 섞이지 않고,
#   "Extension Development Host" 제목도 붙지 않는다.
# - 데모 모드(HAVEN_DEMO=1)라 실제 wslc를 부르지 않고 꾸민 프로젝트(blog, shop …)를 보인다. 실제 컨테이너 이름이나
#   사용자 폴더 경로가 화면에 나오지 않는다.
# - 장면마다 VS Code 창을 새로 띄워 크기를 맞추고 PrintWindow로 찍은 뒤 닫는다(창이 잠깐 화면에 보인다).
# - 다 찍으면 scripts/optimize-images.mjs로 팔레트 PNG로 줄인다(저장소 히스토리가 덜 커진다).
# - 저장소(docs/guide/images)에는 안내서가 쓰는 화면만 둔다. 홈페이지에만 쓸 화면은 따로 찍는다. 예:
#     pwsh -File scripts/capture.ps1 -Scenes 'files,logs,images' -Themes 'Light 2026' -Out .capture/homepage
#   UI가 바뀐 장면만 -Scenes로 골라 다시 찍는다.
param(
    [string[]]$Scenes = @('containers', 'logs', 'files', 'usage', 'disk', 'images', 'compose', 'run', 'activity', 'transfers', 'system'),
    [string[]]$Locales = @('en', 'ko'),
    [string[]]$Themes = @('Dark 2026'),
    [string]$Out = 'docs/guide/images',
    [int]$Width = 1600,
    [int]$Height = 1000,
    [int]$Settle = 9
)

$ErrorActionPreference = 'Stop'
# `pwsh -File`로 부르면 쉼표 목록이 한 글자로 온다. 나눈다.
$Scenes = @($Scenes | ForEach-Object { $_ -split ',' } | Where-Object { $_ })
$Locales = @($Locales | ForEach-Object { $_ -split ',' } | Where-Object { $_ })
$Themes = @($Themes | ForEach-Object { $_ -split ',' } | Where-Object { $_ })
$root = Split-Path $PSScriptRoot
$work = Join-Path $root '.capture'
$vscodeDir = Join-Path $env:LOCALAPPDATA 'Programs\Microsoft VS Code'
$codeExe = Join-Path $vscodeDir 'Code.exe'
$cli = Join-Path $vscodeDir 'bin\code.cmd'
$workspace = Join-Path $root 'scripts\demo-workspace\shop'
$outDir = Join-Path $root $Out
New-Item -ItemType Directory -Force $work, $outDir | Out-Null

$vsix = Get-ChildItem $root -Filter 'haven-vscode-*.vsix' | Sort-Object LastWriteTime | Select-Object -Last 1
if (-not $vsix) { throw 'VSIX가 없습니다. 먼저 npm run package를 실행하세요.' }
& $cli --extensions-dir (Join-Path $work 'ext') --install-extension $vsix.FullName --force | Out-Null

Add-Type -AssemblyName System.Drawing
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class HavenWin {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int hgt, uint flags);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr hdc, uint flags);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
}
'@

function Save-Window([IntPtr]$handle, [string]$path) {
    $r = New-Object HavenWin+RECT
    [HavenWin]::GetWindowRect($handle, [ref]$r) | Out-Null
    $w = $r.Right - $r.Left
    $h = $r.Bottom - $r.Top
    $bitmap = New-Object System.Drawing.Bitmap $w, $h
    $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
    $hdc = $graphics.GetHdc()
    # PW_RENDERFULLCONTENT(2): Chromium 창의 내용까지 그린다.
    [HavenWin]::PrintWindow($handle, $hdc, 2) | Out-Null
    $graphics.ReleaseHdc($hdc)
    $graphics.Dispose()
    $bitmap.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)
    $bitmap.Dispose()
}

foreach ($theme in $Themes) {
    $themeSlug = ($theme.ToLower() -replace '[^a-z0-9]+', '-').Trim('-')
    foreach ($locale in $Locales) {
        $userDir = Join-Path $work "user-$locale-$themeSlug"
        $settingsDir = Join-Path $userDir 'User'
        New-Item -ItemType Directory -Force $settingsDir | Out-Null
        @{
            'workbench.colorTheme'                    = $theme
            'workbench.startupEditor'                 = 'none'
            'workbench.tips.enabled'                  = $false
            'workbench.secondarySideBar.defaultVisibility' = 'hidden'
            'workbench.layoutControl.enabled'         = $false
            'window.restoreWindows'                   = 'none'
            'window.commandCenter'                    = $true
            'chat.disableAIFeatures'                  = $true
            'security.workspace.trust.enabled'        = $false
            'update.mode'                             = 'none'
            'telemetry.telemetryLevel'                = 'off'
            'extensions.ignoreRecommendations'        = $true
            'git.enabled'                             = $false
            'editor.minimap.enabled'                  = $false
            'haven.language'                          = $locale
            'haven.session'                           = 'wslc-cli-demo'
        } | ConvertTo-Json | Set-Content -Encoding utf8 (Join-Path $settingsDir 'settings.json')

        foreach ($scene in $Scenes) {
            $env:HAVEN_DEMO = '1'
            $env:HAVEN_DEMO_SCENE = $scene
            $process = Start-Process $codeExe -PassThru -ArgumentList @(
                '--user-data-dir', "`"$userDir`"",
                '--extensions-dir', "`"$(Join-Path $work 'ext')`"",
                '--new-window', '--skip-welcome', '--skip-release-notes',
                "`"$workspace`""
            )
            $handle = [IntPtr]::Zero
            for ($i = 0; $i -lt 120 -and $handle -eq [IntPtr]::Zero; $i++) {
                Start-Sleep -Milliseconds 500
                $process.Refresh()
                $handle = $process.MainWindowHandle
            }
            if ($handle -eq [IntPtr]::Zero) { throw "VS Code 창을 찾지 못했습니다($scene)." }
            [HavenWin]::ShowWindow($handle, 9) | Out-Null
            [HavenWin]::SetWindowPos($handle, [IntPtr]::Zero, 0, 0, $Width, $Height, 0x0040) | Out-Null
            [HavenWin]::SetForegroundWindow($handle) | Out-Null
            # 사용량 장면은 짧은 기록(2초마다)이 쌓이도록 더 기다린다.
            $extra = if ($scene -eq 'usage') { 24 } else { 0 }
            Start-Sleep -Seconds ($Settle + $extra)
            $file = Join-Path $outDir "$scene-$locale-$themeSlug.png"
            Save-Window $handle $file
            Write-Host "saved $file"
            & taskkill /PID $process.Id /T /F | Out-Null
            Start-Sleep -Seconds 2
        }
    }
}
Remove-Item Env:HAVEN_DEMO, Env:HAVEN_DEMO_SCENE -ErrorAction SilentlyContinue
& node (Join-Path $root 'scripts\optimize-images.mjs') $outDir
