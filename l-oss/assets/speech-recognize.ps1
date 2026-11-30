param([int]$Timeout = 20)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false) } catch { }
try {
  $culture = [System.Globalization.CultureInfo]::GetCultureInfo('zh-CN')
  $rec = New-Object System.Speech.Recognition.SpeechRecognitionEngine($culture)
  try { $rec.SetInputToDefaultAudioDevice() } catch { [Console]::Error.WriteLine('ERR:没有可用的麦克风'); exit 1 }
  $dict = New-Object System.Speech.Recognition.DictationGrammar
  $rec.LoadGrammar($dict)
  $rec.MaxAlternates = 6
  $end = (Get-Date).AddSeconds($Timeout)
  [Console]::Out.WriteLine('READY')
  [Console]::Out.Flush()
  while ((Get-Date) -lt $end) {
    try {
      $r = $rec.Recognize([TimeSpan]::FromSeconds(6))
      if ($r -and $r.Text) {
        $text = $r.Text.Trim()
        if ($text) {
          [Console]::Out.WriteLine('RESULT:' + $text + '|' + $r.Confidence.ToString('0.000'))
          try {
            foreach ($alt in $r.Alternates) {
              if ($alt.Text -and $alt.Text -ne $text) { [Console]::Out.WriteLine('ALT:' + $alt.Text.Trim() + '|' + $alt.Confidence.ToString('0.000')) }
            }
          } catch { }
          [Console]::Out.Flush()
        }
      }
    } catch { }
  }
  try { $rec.Dispose() } catch { }
  [Console]::Out.WriteLine('DONE')
} catch {
  [Console]::Error.WriteLine('ERR:' + $_.Exception.Message)
  exit 1
}
