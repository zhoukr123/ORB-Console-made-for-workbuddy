# Orb 屏幕观察 L0 来源（结构化文本，零视觉）
#
# 与 uia-point.ps1 的「光标下那一个词」不同，这里是「读整个前景窗口的可见文本」：
#   · 取前台窗口句柄（GetForegroundWindow）
#   · AutomationElement.FromHandle 拿到窗口根元素
#   · 取 TextPattern，读 DocumentRange（整篇文档文本）
#
# 标准控件（编辑器 / 浏览器正文 / 记事本 / 终端）能直接拿到全部文字，零截图、零 OCR、
# 零视觉模型。读不到（自绘 / Canvas / 无 TextPattern / 游戏）就老实返回 ok:false，
# 由 describeFrame 走视觉兜底。
#
# 输出：stdout 一行 JSON —— {"ok":true,"text":"..."} 或 {"ok":false,"reason":"..."}

[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$ErrorActionPreference = 'Stop'

Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName WindowsBase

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
  Add-Type -Namespace OrbS -Name Native -MemberDefinition @"
[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
"@
  $hwnd = [OrbS.Native]::GetForegroundWindow()
  if ($hwnd -eq [IntPtr]::Zero) { Emit '{"ok":false,"reason":"no-fg"}'; exit 0 }

  $el = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
  if ($null -eq $el) { Emit '{"ok":false,"reason":"no-element"}'; exit 0 }

  $pat = $null
  if (-not $el.TryGetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern, [ref]$pat)) {
    Emit '{"ok":false,"reason":"no-text-pattern"}'; exit 0
  }

  $text = $pat.DocumentRange.GetText(-1)
  if ([string]::IsNullOrWhiteSpace($text)) { Emit '{"ok":false,"reason":"empty"}'; exit 0 }

  Emit ('{"ok":true,"text":' + (Get-JsonString $text.Trim()) + '}')
} catch {
  Emit ('{"ok":false,"reason":"exception","msg":' + (Get-JsonString $_.Exception.Message) + '}')
}
