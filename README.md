# Mohammadia Digital — Capacitor Android APK Package

## Windows PowerShell Build Steps
1. Extract this ZIP into `C:\Users\Sobuj\mohammadia-android-apk`
2. Open PowerShell in that folder and run:
   ```powershell
   Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass
   .\build-apk.ps1
   ```
3. The compiled APK will be generated at `Mohammadia-Digital-Portal-debug.apk` (and inside `android\app\build\outputs\apk\debug\`).
