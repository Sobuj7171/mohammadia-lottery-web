$ErrorActionPreference = "Stop"
Write-Host "1. Deploying Cloudflare Worker (with SR Entry Lock)..." -ForegroundColor Cyan
npx wrangler deploy

Write-Host "2. Deploying Cloudflare Pages (Updated Design + SR Lock)..." -ForegroundColor Cyan
npx wrangler pages deploy .\public --project-name=mohammadia-lottery-web --branch=main

Write-Host "Done! Live URL: https://mohammadia-lottery-web.pages.dev" -ForegroundColor Green
