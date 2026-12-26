@echo off
setlocal
rem Windows PowerShell reads the rest of this file as UTF-8.
set "LAB_FILE=%~f0"
powershell.exe -NoProfile -Command "$code = Get-Content -LiteralPath $env:LAB_FILE -Raw -Encoding UTF8; Invoke-Expression ($code.Substring($code.IndexOf([char]35)+1))"
if errorlevel 1 pause
exit /b
#
$ErrorActionPreference = 'Stop'
# Ищем проекты рядом с батником, даже если его запустили с флешки.
$root = Split-Path -LiteralPath $env:LAB_FILE
$servers = @()
try {
    # Проверяем PHP рядом с проектом, в OSPanel 5 и 6 и в системном пути.
    $folders = @($root, "$root\..", "$root\..\..")
    foreach ($drive in Get-PSDrive -PSProvider FileSystem) {
        $folders += "$($drive.Root)OSPanel", "$($drive.Root)OpenServer"
    }
    $paths = @("$root\php\php.exe")
    foreach ($folder in $folders) {
        $paths += "$folder\modules\PHP-7.4\php.exe", "$folder\modules\php\PHP_7.4*\php.exe"
    }
    $paths += @(Get-Command php.exe -All -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source)
    # Отбрасываем неподходящие версии и сборки без драйверов SQLite и MySQL.
    $php = $null
    foreach ($file in Get-Item -Path $paths -ErrorAction SilentlyContinue) {
        & $file.FullName -r "exit(PHP_VERSION_ID >= 70400 && PHP_VERSION_ID < 80400 && extension_loaded('pdo_sqlite') && extension_loaded('pdo_mysql') && extension_loaded('mbstring') && extension_loaded('fileinfo') ? 0 : 1);" 2>$null
        if ($LASTEXITCODE -eq 0) {
            $php = $file.FullName
            break
        }
    }
    if (!$php) { throw 'Не найден PHP 7.4–8.3 с pdo_sqlite, pdo_mysql, mbstring и fileinfo. Выберите PHP 7.4 и запустите START.bat из консоли панели.' }
    Write-Host "PHP: $php"

    # Выбираем один браузер для обеих вкладок.
    $browser = $null
    foreach ($key in Get-ChildItem 'HKCU:\Software\Clients\StartMenuInternet','HKLM:\Software\Clients\StartMenuInternet' -ErrorAction SilentlyContinue) {
        $command = Get-Item -LiteralPath "$($key.PSPath)\shell\open\command" -ErrorAction SilentlyContinue
        if ($command -and $command.GetValue('') -match '^"?([^"]+\\(chrome|brave|msedge|firefox|zen|librewolf|vivaldi|browser)\.exe)"?') {
            if (Test-Path -LiteralPath $Matches[1]) {
                $browser = $Matches[1]
                break
            }
        }
    }

    # Запускаем отдельный сервер для каждой базы. Проверяем ответ до открытия вкладок.
    $urls = @()
    foreach ($i in 1,2) {
        $dir = "$root\lab$i"
        # Если порт занят другой программой, пробуем следующую пару портов.
        $port = 8000 + $i
        $busy = [Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners().Port
        while ($busy -contains $port) { $port += 2 }
        if (!(Test-Path -LiteralPath "$dir\vendor\autoload.php")) { throw "Скопируйте lab$i целиком вместе с vendor." }
        # Перед запуском второй работы подготавливаем MySQL и получаем адрес сервера.
        if ($i -eq 2) {
            Write-Host 'Проверяю базу автосалона...'
            $dbHost = & $php "$dir\database\setup.php"
            switch ($LASTEXITCODE) {
                0  { $env:DB_HOST = $dbHost }
                10 { throw 'Проверьте DB_DATABASE в lab2\.env.' }
                11 { throw 'Проверьте логин и пароль MySQL в lab2\.env.' }
                12 { throw 'Включите MySQL в OSPanel. Проверьте DB_HOST и DB_PORT в lab2\.env.' }
                13 { throw 'Нет доступа к базе или прав на её создание. Проверьте права пользователя MySQL.' }
                14 { throw 'Не найден файл lab2\database\autosalon.sql.' }
                15 { throw 'В базе уже есть таблицы, но не хватает таблиц автосалона. Укажите новое имя базы в lab2\.env.' }
                16 { throw 'Ошибка импорта. Проверьте права MySQL и файл lab2\database\autosalon.sql.' }
                default { throw 'Не удалось подготовить MySQL. Проверьте файлы lab2\.env и lab2\database\setup.php.' }
            }
            Write-Host "База автосалона готова. MySQL $dbHost"
        }
        $arguments = "-d upload_tmp_dir=`"$env:TEMP`" -d sys_temp_dir=`"$env:TEMP`" -S 127.0.0.1:$port -t public server.php"
        $server = Start-Process $php -ArgumentList $arguments -WorkingDirectory $dir -WindowStyle Hidden -PassThru
        $servers += $server
        $url = "http://127.0.0.1:$port/"
        if ($i -eq 1) { $url += 'articles' }
        $ready = $false
        for ($attempt = 0; $attempt -lt 12; $attempt++) {
            Start-Sleep -Milliseconds 300
            if ($server.HasExited) { throw "Не удалось запустить lab$i. Проверьте, свободен ли порт $port." }
            try {
                $page = Invoke-WebRequest $url -UseBasicParsing -TimeoutSec 5
                if ($page.StatusCode -eq 200) { $ready = $true; break }
            } catch { $reason = $_.Exception.Message }
        }
        if (!$ready -and $i -eq 2) { throw "Автосалон не открылся. Проверьте MySQL, lab2\.env и импорт database\autosalon.sql. $reason" }
        if (!$ready) { throw "Ошибка lab$i. $reason" }
        Write-Host "lab$i  $url"
        $urls += $url
    }
    if ($browser) {
        Write-Host "Браузер: $browser"
        Start-Process -FilePath $browser -ArgumentList $urls
    } else {
        # Если браузер не зарегистрирован в списке, используем настройки Windows.
        foreach ($url in $urls) { Start-Process $url }
    }
    Read-Host 'Оставьте это окно открытым. Для остановки обеих работ нажмите Enter' | Out-Null
} catch {
    Write-Host $_.Exception.Message -ForegroundColor Red
    exit 1
} finally {
    # Останавливаем только серверы, запущенные этим файлом.
    foreach ($server in $servers) {
        if (!$server.HasExited) { $server.Kill() }
    }
}
