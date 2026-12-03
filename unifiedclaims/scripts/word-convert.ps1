param([string]$InputDoc,[string]$OutputDocx)
[Console]::OutputEncoding=[System.Text.Encoding]::UTF8
# Конвертация .doc -> .docx через установленный Microsoft Word (для бланков в старом формате)
$ErrorActionPreference='Stop'
$word=$null;$doc=$null
try {
 $word=New-Object -ComObject Word.Application
 $word.Visible=$false
 $word.DisplayAlerts=0
 $doc=$word.Documents.Open((Resolve-Path $InputDoc).Path,$false,$true)
 $out=[System.IO.Path]::GetFullPath($OutputDocx)
 $doc.SaveAs2($out,16)
 Write-Output $out
} finally {
 if($doc){$doc.Close($false)}
 if($word){$word.Quit()}
}
