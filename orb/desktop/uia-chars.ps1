# 字符级精框（P2 增强，可选通道）
#
# 与 uia-point.ps1（光标下那一个词）不同，这里给的是**逐字符的精确屏幕矩形**：
#   · 取传入屏幕点所在元素的 TextPattern
#   · RangeFromPoint → 扩到整行 → 拿到行文本
#   · 用一个「起点游标 + 终点前进一个字符」的窗口逐字推进，
#     每步 GetBoundingRectangles() 拿该字的真实矩形
#
# 为什么值得要：OCR 路线里多字词是按字数等分 bbox 的估算值，CJK 等宽时误差很小，
# 但缩放大 / 字距不匀 / 中英混排时会偏。TextPattern 给的是控件自己排完版之后的
# 真值，零截图零 OCR。代价是只对支持 TextPattern 的程序有效（浏览器正文 /
# 编辑器 / 记事本 / Office）；自绘 UI、Canvas、游戏会老实返回 ok:false，
# 调用方直接回退到 OCR 均分框即可。
#
# 输入：脚本里的 X / Y 占位符由调用方替换成屏幕 CSS 坐标（物理像素由 UIA 自己处理）
# 输出：stdout 一行 JSON
#   {"ok":true,"line":"整行文字","chars":[{"t":"字","x":1,"y":2,"w":3,"h":4}]}
#   {"ok":false,"reason":"no-text-pattern"}

[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$ErrorActionPreference = 'Stop'

Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName WindowsBase

function Emit([string]$line) {
  [Console]::Out.WriteLine($line)
  [Console]::Out.Flush()
}

try {
  # 占位符写成带引号的字符串：脚本本身仍是合法 PowerShell（可直接做语法检查 /
  # 单独跑），主进程把引号里的占位符换成数字字面量即可，不依赖额外传参。
  $px = [double]'__X__'
  $py = [double]'__Y__'
  $wp = New-Object System.Windows.Point($px, $py)
  $el = [System.Windows.Automation.AutomationElement]::FromPoint($wp)
  if ($null -eq $el) { Emit '{"ok":false,"reason":"no-element"}'; exit 0 }

  $pat = $null
  if (-not $el.TryGetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern, [ref]$pat)) {
    Emit '{"ok":false,"reason":"no-text-pattern"}'; exit 0
  }

  $lineRange = $pat.RangeFromPoint($wp)
  if ($null -eq $lineRange) { Emit '{"ok":false,"reason":"no-range"}'; exit 0 }
  [void]$lineRange.ExpandToEnclosingUnit([System.Windows.Automation.Text.TextUnit]::Line)
  $text = [string]$lineRange.GetText(-1)
  if ([string]::IsNullOrEmpty($text)) { Emit '{"ok":false,"reason":"empty"}'; exit 0 }

  # 一行的字太多时别拖垮取词（一屏正文通常 < 200 字）
  $limit = [math]::Min($text.Length, 400)
  $startEndpoint = [System.Windows.Automation.Text.TextPatternRangeEndpoint]::Start
  $endEndpoint = [System.Windows.Automation.Text.TextPatternRangeEndpoint]::End
  $unit = [System.Windows.Automation.Text.TextUnit]::Character

  # 把游标收成「零宽」：终点往回退整行长度，落在起点上
  $cursor = $lineRange.Clone()
  [void]$cursor.MoveEndpointByUnit($endEndpoint, $unit, -$text.Length)

  $chars = @()
  for ($i = 0; $i -lt $limit; $i++) {
    $one = $cursor.Clone()
    $moved = $one.MoveEndpointByUnit($endEndpoint, $unit, 1)
    if ($moved -eq 0) { break }
    $t = [string]$one.GetText(-1)
    $rects = $one.GetBoundingRectangles()
    if ($null -ne $rects -and $rects.Length -ge 4) {
      # GetBoundingRectangles() 是 [x,y,w,h, x,y,w,h, ...]；一字多框时取外接矩形
      $x1 = [double]::PositiveInfinity; $y1 = [double]::PositiveInfinity
      $x2 = [double]::NegativeInfinity; $y2 = [double]::NegativeInfinity
      for ($k = 0; $k + 3 -lt $rects.Length; $k += 4) {
        $rx = [double]$rects[$k]; $ry = [double]$rects[$k + 1]
        $rw = [double]$rects[$k + 2]; $rh = [double]$rects[$k + 3]
        if ($rx -lt $x1) { $x1 = $rx }; if ($ry -lt $y1) { $y1 = $ry }
        if (($rx + $rw) -gt $x2) { $x2 = $rx + $rw }
        if (($ry + $rh) -gt $y2) { $y2 = $ry + $rh }
      }
      if ($x2 -gt $x1 -and $y2 -gt $y1) {
        $chars += [pscustomobject]@{
          t = $t
          x = [int][math]::Floor($x1); y = [int][math]::Floor($y1)
          w = [int][math]::Ceiling($x2 - $x1); h = [int][math]::Ceiling($y2 - $y1)
        }
      }
    }
    $adv = $cursor.MoveEndpointByUnit($startEndpoint, $unit, 1)
    if ($adv -eq 0) { break }
  }

  if ($chars.Count -eq 0) { Emit '{"ok":false,"reason":"no-char-rects"}'; exit 0 }
  $out = [pscustomobject]@{
    ok = $true
    line = $text
    chars = @($chars)
  }
  Emit ($out | ConvertTo-Json -Depth 5 -Compress)
} catch {
  Emit '{"ok":false,"reason":"exception"}'
}
