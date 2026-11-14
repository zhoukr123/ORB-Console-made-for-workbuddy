# Orb 光标点取词（L0 取词通道）
#
# 与 selection-watch.ps1 的「拖拽划选」不同，这里是「点一下屏幕上的词就取出来」：
#   · 取当前光标位置（或传入的 x y）
#   · UI Automation 的 FromPoint 拿到光标下的元素
#   · 取 TextPattern，用 RangeFromPoint 定位到光标所在文本范围
#   · ExpandToEnclosingUnit(Word) 把范围收拢到「光标下那一个词」
#   · GetText(-1) 读出那个词
#
# 全程零截图、零 OCR、零视觉模型、不碰剪贴板。读不到（自绘控件 / Canvas / 无 TextPattern）
# 就老实返回 ok:false，由上层走 OCR / 视觉兜底。
#
# 输出：stdout 一行 JSON —— {"ok":true,"text":"..."} 或 {"ok":false,"reason":"..."}

[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$ErrorActionPreference = 'Stop'

Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName WindowsBase

# 光标位置：参数优先（x y），否则取当前光标
$px = $null; $py = $null
if ($args.Count -ge 2) { $px = [int]$args[0]; $py = [int]$args[1] }

function Get-JsonString([string]$s) {
  if ($null -eq $s) { return 'null' }
  $sb = New-Object System.Text.StringBuilder
  foreach ($ch in $s.ToCharArray()) {
    switch ($ch) {
      '"'  { [void]$sb.Append('\"') }
      '\'  { [void]$sb.Append('\\') }
      "`n" { [void]$sb.Append('\n') }
      "`r" { [void]$sb.Append('\r') }
      "`t" { [void]$sb.Append('\t') }
      default {
        if ([int]$ch -lt 32) { [void]$sb.Append(('\u{0:x4}' -f [int]$ch)) }
        else { [void]$sb.Append($ch) }
      }
    }
  }
  return '"' + $sb.ToString() + '"'
}

function Emit([string]$line) {
  [Console]::Out.WriteLine($line)
  [Console]::Out.Flush()
}

try {
  if ($null -eq $px) {
    Add-Type -Namespace OrbP -Name Native -MemberDefinition @"
[DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT lpPoint);
[StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
"@
    $pt = New-Object OrbP.Native+POINT
    [void][OrbP.Native]::GetCursorPos([ref]$pt)
    $px = $pt.X; $py = $pt.Y
  }

  $wp = New-Object System.Windows.Point($px, $py)
  $el = [System.Windows.Automation.AutomationElement]::FromPoint($wp)
  if ($null -eq $el) { Emit '{"ok":false,"reason":"no-element"}'; exit 0 }

  $pat = $null
  if (-not $el.TryGetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern, [ref]$pat)) {
    Emit '{"ok":false,"reason":"no-text-pattern"}'; exit 0
  }

  $range = $pat.RangeFromPoint($wp)
  if ($null -eq $range) { Emit '{"ok":false,"reason":"no-range"}'; exit 0 }

  # 收拢到「光标下那一个词」：先 Expand 到 Word，再取整个范围文本
  $range.ExpandToEnclosingUnit([System.Windows.Automation.Text.TextUnit]::Word)
  $word = $range.GetText(-1)
  if ([string]::IsNullOrWhiteSpace($word)) { Emit '{"ok":false,"reason":"empty"}'; exit 0 }

  Emit ('{"ok":true,"text":' + (Get-JsonString $word.Trim()) + '}')
} catch {
  Emit ('{"ok":false,"reason":"exception","msg":' + (Get-JsonString $_.Exception.Message) + '}')
}
