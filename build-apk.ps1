$ErrorActionPreference = "Stop"

Write-Host "=== 1. Installing Capacitor dependencies ===" -ForegroundColor Cyan
npm install

if (-not (Test-Path ".\android")) {
  Write-Host "=== 2. Adding Android platform ===" -ForegroundColor Cyan
  npx cap add android
} else {
  Write-Host "=== 2. Syncing web assets to Android ===" -ForegroundColor Cyan
  npx cap sync android
}

Write-Host "=== 3. Compiling Android APK via Gradle ===" -ForegroundColor Cyan
Set-Location .\android
if (Test-Path ".\gradlew.bat") {
  .\gradlew.bat assembleDebug
} else {
  gradle assembleDebug
}

$apkPath = Get-ChildItem -Path ".\app\build\outputs\apk\debug" -Filter "*.apk" -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1
if ($apkPath) {
  Copy-Item $apkPath.FullName "..\Mohammadia-Digital-Portal-debug.apk" -Force
  Write-Host "SUCCESS! APK ready at: ..\Mohammadia-Digital-Portal-debug.apk" -ForegroundColor Green
} else {
  Write-Host "Build completed. Check android\app\build\outputs\apk\ for generated APK." -ForegroundColor Yellow
}
Set-Location ..
