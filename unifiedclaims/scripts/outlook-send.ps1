param([string]$JobFile)
# Отправка письма через классический Outlook БЕЗ открытия окна письма и без показа программы.
# Параметры приходят в JSON-файле (UTF-8): to, subject, body, attachments[], account
[Console]::OutputEncoding=[System.Text.Encoding]::UTF8
$ErrorActionPreference='Stop'
$job = Get-Content -LiteralPath $JobFile -Raw -Encoding UTF8 | ConvertFrom-Json
try { $outlook=New-Object -ComObject Outlook.Application } catch { Write-Error 'Не удалось запустить Outlook через COM. Нужен классический Outlook из Microsoft 365/Office (новый Outlook for Windows не поддерживается).'; exit 1 }

$mail=$outlook.CreateItem(0)
$mail.To=[string]$job.to
$mail.Subject=[string]$job.subject
$mail.Body=[string]$job.body
foreach($a in @($job.attachments)){
  if($a -and (Test-Path -LiteralPath $a)){ $null=$mail.Attachments.Add((Resolve-Path -LiteralPath $a).Path) }
  elseif($a){ Write-Error ('Файл вложения не найден: '+$a); exit 1 }
}

# Почта-отправитель: строго та, что указана у поставщика. Если такой учётной записи в Outlook нет — письмо не уходит с другой почты.
$account=[string]$job.account
$acc=$null
if($account){
  foreach($x in $outlook.Session.Accounts){ if(([string]$x.SmtpAddress) -ieq $account){ $acc=$x; break } }
  if(-not $acc){ Write-Error ('В Outlook нет учётной записи '+$account+'. Добавьте её в Outlook или исправьте адрес в карточке поставщика.'); exit 1 }
  $mail.SendUsingAccount=$acc
}

# Метка, по которой письмо находится в «Исходящих»
$guid=[guid]::NewGuid().ToString()
$prop=$mail.UserProperties.Add('UCJob',1,$false)
$prop.Value=$guid

$mail.Send()   # без Display(): окно письма не открывается

# Ждём, пока Outlook реально передаст письмо: оно должно уйти из «Исходящих» (до 60 секунд)
try {
  if($acc){ $outbox=$acc.DeliveryStore.GetDefaultFolder(4) } else { $outbox=$outlook.Session.GetDefaultFolder(4) }
} catch { $outbox=$null }
$deadline=(Get-Date).AddSeconds(60)
$still=$true
while($still -and (Get-Date) -lt $deadline){
  $still=$false
  if($outbox){
    foreach($i in $outbox.Items){
      try { $up=$i.UserProperties.Find('UCJob'); if($up -and ([string]$up.Value) -eq $guid){ $still=$true; break } } catch {}
    }
  }
  if($still){ Start-Sleep -Milliseconds 1500 }
}
if($still){ Write-Output 'QUEUED' } else { Write-Output 'SENT' }
