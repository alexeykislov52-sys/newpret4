param([string]$InputDocx,[string]$OutputPdf)
[Console]::OutputEncoding=[System.Text.Encoding]::UTF8
$ErrorActionPreference='Stop'
$word=$null;$doc=$null
try {
 $word=New-Object -ComObject Word.Application
 $word.Visible=$false
 $doc=$word.Documents.Open((Resolve-Path $InputDocx).Path,$false,$true)
 $out=[System.IO.Path]::GetFullPath($OutputPdf)
 $doc.ExportAsFixedFormat($out,17)
 Write-Output $out
} finally {
 if($doc){$doc.Close($false)}
 if($word){$word.Quit()}
}
