$ErrorActionPreference = "Stop"
Write-Host "1. Creating/verifying D1 database..." -ForegroundColor Cyan
npx wrangler d1 execute mohammadia-lottery-db-2026 --remote --file=./schema.sql
npx wrangler d1 execute mohammadia-lottery-db-2026 --remote --file=./seed_retailers.sql

Write-Host "2. Deploying Cloudflare Worker..." -ForegroundColor Cyan
npx wrangler deploy

Write-Host "3. Deploying Cloudflare Pages..." -ForegroundColor Cyan
npx wrangler pages deploy .\public --project-name=mohammadia-lottery-web --branch=main

Write-Host "ALL DONE! Open: https://mohammadia-lottery-web.pages.dev" -ForegroundColor Green
