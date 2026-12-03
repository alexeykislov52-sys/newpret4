[Console]::OutputEncoding=[System.Text.Encoding]::UTF8
$ErrorActionPreference='Stop'
try {
 $outlook=New-Object -ComObject Outlook.Application
 $ns=$outlook.GetNamespace('MAPI')
 $inbox=$ns.GetDefaultFolder(6)
 $items=$inbox.Items
 $items.Sort('[ReceivedTime]',$true)
 $count=0
 foreach($item in $items){
   if($count -ge 100){break}
   $sub=[string]$item.Subject
   if($sub -match 'Undeliver|Delivery Status|не достав|отчет о недоставке|отчёт о недоставке'){
     Write-Output ("NOTICE: "+$sub+" | "+$item.ReceivedTime)
     $count++
   }
 }
 Write-Output ("Проверено последних писем; найдено уведомлений: "+$count)
} catch { Write-Error $_; exit 1 }
