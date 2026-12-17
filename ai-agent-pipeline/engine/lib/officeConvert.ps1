# Converts documents with the Office installed on this PC. Called only by officeConvert.js.
# ASCII only: Windows PowerShell 5.1 reads scripts without BOM in the system code page.
param(
  [Parameter(Mandatory = $true)][ValidateSet('word', 'excel', 'ppt', 'image')][string]$App,
  [Parameter(Mandatory = $true)][string]$In,
  [string]$Out,
  [ValidateSet('open', 'pdf')][string]$To = 'open'
)
$ErrorActionPreference = 'Stop'

if ($App -eq 'image') {
  # Every picture in the folder that the AI cannot open -> png next to it
  Add-Type -AssemblyName System.Drawing
  foreach ($f in Get-ChildItem -LiteralPath $In -File | Where-Object { $_.Extension -match '^\.(emf|wmf|bmp|dib|tiff?)$' }) {
    try {
      $img = [System.Drawing.Image]::FromFile($f.FullName)
      $scale = [Math]::Min(1, 2000 / [Math]::Max($img.Width, $img.Height))
      $w = [Math]::Max(1, [int]($img.Width * $scale)); $h = [Math]::Max(1, [int]($img.Height * $scale))
      $bmp = New-Object System.Drawing.Bitmap $w, $h
      $g = [System.Drawing.Graphics]::FromImage($bmp)
      $g.Clear([System.Drawing.Color]::White)
      $g.InterpolationMode = 'HighQualityBicubic'
      $g.DrawImage($img, 0, 0, $w, $h)
      $bmp.Save([IO.Path]::ChangeExtension($f.FullName, '.png'), [System.Drawing.Imaging.ImageFormat]::Png)
      $g.Dispose(); $bmp.Dispose(); $img.Dispose()
    } catch { [Console]::Error.WriteLine($_.Exception.Message) }
  }
  exit 0
}

$exe = @{ word = 'WINWORD'; excel = 'EXCEL'; ppt = 'POWERPNT' }[$App]
$before = @(Get-Process $exe -ErrorAction SilentlyContinue | ForEach-Object { $_.Id })
$o = New-Object -ComObject (@{ word = 'Word.Application'; excel = 'Excel.Application'; ppt = 'PowerPoint.Application' }[$App])
# The caller kills this process on timeout. PowerPoint may attach to the user's own window: never report or quit that one.
$mine = @(Get-Process $exe -ErrorAction SilentlyContinue | Where-Object { $before -notcontains $_.Id } | ForEach-Object { $_.Id })
if ($mine.Count) { [Console]::Out.WriteLine("PID $($mine[0])"); [Console]::Out.Flush() }
$doc = $null
try {
  $o.AutomationSecurity = 3 # macros off
  $noPassword = 'no-password'  # makes a protected file fail at once instead of showing a prompt
  if ($App -eq 'word') {
    $o.DisplayAlerts = 0
    $doc = $o.Documents.Open($In, $false, $true, $false, $noPassword)
    if ($To -eq 'pdf') { $doc.ExportAsFixedFormat($Out, 17) } else { $doc.SaveAs2($Out, 12) }
  } elseif ($App -eq 'excel') {
    $o.DisplayAlerts = $false
    $o.AskToUpdateLinks = $false
    $doc = $o.Workbooks.Open($In, 0, $true, [Type]::Missing, $noPassword)
    if ($To -eq 'pdf') {
      foreach ($s in $doc.Worksheets) {
        try { $s.PageSetup.Zoom = $false; $s.PageSetup.FitToPagesWide = 1; $s.PageSetup.FitToPagesTall = $false } catch {}
      }
      $doc.ExportAsFixedFormat(0, $Out)
    } else { $doc.SaveAs($Out, 51) }
  } else {
    $doc = $o.Presentations.Open("$In`::$noPassword`::", -1, 0, 0)
    if ($To -eq 'pdf') { $doc.SaveAs($Out, 32) } else { $doc.SaveAs($Out, 24) }
  }
} finally {
  try { if ($doc) { if ($App -eq 'word') { $doc.Close(0) } elseif ($App -eq 'excel') { $doc.Close($false) } else { $doc.Close() } } } catch {}
  if ($mine.Count) { try { $o.Quit() } catch {} }
  [void][Runtime.InteropServices.Marshal]::ReleaseComObject($o)
}
