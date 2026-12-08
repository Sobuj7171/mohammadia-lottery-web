$ErrorActionPreference = "Stop"

Write-Host "1. Installing Flutter packages..." -ForegroundColor Cyan
flutter pub get

Write-Host "2. Building Android Debug APK from https://mohammadia-lottery-web.pages.dev ..." -ForegroundColor Cyan
flutter build apk --debug

$apk = ".\build\app\outputs\flutter-apk\app-debug.apk"
if (Test-Path $apk) {
  Copy-Item $apk ".\Mohammadia-Digital-Flutter-debug.apk" -Force
  Write-Host "SUCCESS! APK created at: .\Mohammadia-Digital-Flutter-debug.apk" -ForegroundColor Green
} else {
  Write-Host "Build completed. Check build\app\outputs\flutter-apk\" -ForegroundColor Yellow
}
