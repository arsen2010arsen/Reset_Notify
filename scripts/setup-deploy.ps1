#Requires -Version 5.1
$ErrorActionPreference = "Stop"

$projectRoot = Split-Path -Parent $PSScriptRoot
$varsPath = Join-Path $projectRoot ".dev.vars"

if (-not (Test-Path $varsPath)) {
    Write-Host "ERROR: File .dev.vars not found at $varsPath" -ForegroundColor Red
    exit 1
}

# Parse .dev.vars locally (never print secret values)
$secrets = @{}
foreach ($line in Get-Content $varsPath) {
    $trimmed = $line.Trim()
    if (-not $trimmed -or $trimmed.StartsWith("#")) { continue }
    $idx = $trimmed.IndexOf("=")
    if ($idx -lt 1) { continue }
    $key = $trimmed.Substring(0, $idx).Trim()
    $val = $trimmed.Substring($idx + 1).Trim()
    if ($val.StartsWith('"') -and $val.EndsWith('"') -and $val.Length -ge 2) {
        $val = $val.Substring(1, $val.Length - 2)
    }
    $secrets[$key] = $val
}

function Test-IsPlaceholder([string]$val) {
    return (-not $val) -or $val.StartsWith("PASTE_") -or $val.StartsWith("REPLACE_")
}

if (Test-IsPlaceholder $secrets["TELEGRAM_BOT_TOKEN"]) {
    Write-Host "ERROR: Paste your real TELEGRAM_BOT_TOKEN into .dev.vars first." -ForegroundColor Red
    exit 1
}
if (Test-IsPlaceholder $secrets["GEMINI_API_KEY"]) {
    Write-Host "ERROR: Paste your real GEMINI_API_KEY into .dev.vars first." -ForegroundColor Red
    exit 1
}

# Auto-generate TELEGRAM_WEBHOOK_SECRET locally if empty/placeholder
if (Test-IsPlaceholder $secrets["TELEGRAM_WEBHOOK_SECRET"]) {
    $bytes = New-Object byte[] 24
    [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
    $generated = -join ($bytes | ForEach-Object { $_.ToString("x2") })
    $secrets["TELEGRAM_WEBHOOK_SECRET"] = $generated

    $rawContent = Get-Content $varsPath -Raw
    if ($rawContent -match "(?m)^TELEGRAM_WEBHOOK_SECRET=.*$") {
        $rawContent = [regex]::Replace($rawContent, "(?m)^TELEGRAM_WEBHOOK_SECRET=.*$", "TELEGRAM_WEBHOOK_SECRET=$generated")
    } else {
        $rawContent = $rawContent.TrimEnd() + "`r`nTELEGRAM_WEBHOOK_SECRET=$generated`r`n"
    }
    Set-Content -Path $varsPath -Value $rawContent -NoNewline
    Write-Host "[OK] Generated local TELEGRAM_WEBHOOK_SECRET in .dev.vars" -ForegroundColor Green
}

Push-Location $projectRoot
try {
    $prodConfig = Join-Path $projectRoot "wrangler.production.jsonc"
    $configArgs = @()
    if (Test-Path $prodConfig) {
        $configArgs = @("-c", "wrangler.production.jsonc")
        Write-Host "`n[1/3] Deploying Cloudflare Worker (using wrangler.production.jsonc)..." -ForegroundColor Cyan
    } else {
        Write-Host "`n[1/3] Deploying Cloudflare Worker (using wrangler.jsonc)..." -ForegroundColor Cyan
    }

    $deployOut = & npx wrangler deploy @configArgs 2>&1
    $deployExit = $LASTEXITCODE
    $deployOut | ForEach-Object { Write-Host $_ }
    if ($deployExit -ne 0) {
        Write-Host "ERROR: wrangler deploy failed." -ForegroundColor Red
        exit $deployExit
    }

    $workerUrl = $null
    foreach ($line in $deployOut) {
        if ("$line" -match "(https://[a-zA-Z0-9.-]+\.workers\.dev)") {
            $workerUrl = $Matches[1]
            break
        }
    }

    Write-Host "`n[2/3] Uploading secrets to Cloudflare Workers (values hidden)..." -ForegroundColor Cyan
    $secretKeys = @("TELEGRAM_BOT_TOKEN", "GEMINI_API_KEY", "TELEGRAM_WEBHOOK_SECRET")
    if (-not (Test-IsPlaceholder $secrets["TELEGRAM_CHAT_ID"])) {
        $secretKeys += "TELEGRAM_CHAT_ID"
    }

    foreach ($k in $secretKeys) {
        $val = $secrets[$k]
        $val | & npx wrangler secret put $k @configArgs | Out-Null
        if ($LASTEXITCODE -ne 0) {
            Write-Host "ERROR: Failed to upload secret $k" -ForegroundColor Red
            exit 1
        }
        Write-Host "  [OK] Secret uploaded: $k" -ForegroundColor Green
    }

    if ($workerUrl) {
        Write-Host "`n[3/3] Registering Telegram webhook -> $workerUrl/webhook ..." -ForegroundColor Cyan
        $token = $secrets["TELEGRAM_BOT_TOKEN"]
        $webhookSecret = $secrets["TELEGRAM_WEBHOOK_SECRET"]
        $body = @{
            url          = "$workerUrl/webhook"
            secret_token = $webhookSecret
        } | ConvertTo-Json -Compress

        $tgResp = Invoke-RestMethod -Method Post -Uri "https://api.telegram.org/bot$token/setWebhook" -ContentType "application/json" -Body $body
        if ($tgResp.ok) {
            Write-Host "  [OK] Telegram webhook registered!" -ForegroundColor Green
        } else {
            Write-Host "  [WARN] Telegram setWebhook returned non-ok response." -ForegroundColor Yellow
        }

        Write-Host "`nHealth check: $workerUrl/health" -ForegroundColor Cyan
        try {
            $health = Invoke-RestMethod -Method Get -Uri "$workerUrl/health"
            Write-Host "  [OK] Worker health: ok=$($health.ok), service=$($health.service)" -ForegroundColor Green
        } catch {
            Write-Host "  [WARN] Health check skipped: $($_.Exception.Message)" -ForegroundColor Yellow
        }
    } else {
        Write-Host "`n[WARN] Could not auto-detect workers.dev URL from deploy output." -ForegroundColor Yellow
    }

    if (Test-IsPlaceholder $secrets["TELEGRAM_CHAT_ID"]) {
        Write-Host "`n=== NEXT STEP ===" -ForegroundColor Yellow
        Write-Host "1. Open your Telegram bot and send: /start"
        Write-Host "2. Copy the Chat ID it replies with into TELEGRAM_CHAT_ID=... in .dev.vars"
        Write-Host "3. Run .\scripts\setup-deploy.ps1 one more time to bind your Chat ID."
    } else {
        Write-Host "`n=== ALL SET! ===" -ForegroundColor Green
        Write-Host "Open your Telegram bot and test: /test , /status , /sources , /check"
    }
} finally {
    Pop-Location
}
