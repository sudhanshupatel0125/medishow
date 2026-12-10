# MediVault — Medical Stock Report Showcase & QR Portal

Interactive showcase website for the consolidated **Medical Stock Reports** dataset (`8` batches, `5` unique products, `69` total units, `20` data fields merged from the 3-page report).

## Features

- **Showcase Cards, Grouped Product View & Full 20-Column Ledger**: Browse stock by batch cards, grouped by `ItemId`, or inspect all 20 consolidated columns from pages 1–3 in one unified table.
- **Per-Item QR Code Deep-Linking (`?item=<uid>`)**: Every stock batch generates a unique QR code that opens directly into that item's verified showcase card on mobile or desktop.
- **Built-in QR Scanner**: Live webcam QR scanning (`jsQR`), QR image upload decoding, and manual Item ID / Batch / Invoice lookup.
- **Printable QR Sticker Labels**: Print-ready A4 QR label sheet for physical boxes and pharmacy shelves.
- **LAN Wi-Fi Mobile Scanning + Static Deployment Ready**: Local server automatically detects your Wi-Fi LAN IP via `/api/network-info`, and you can also set a custom public Base URL in the UI.
- **Consolidated CSV Export**: Export all 20 columns plus QR deep-link URLs as CSV.

## Quick Start

```bash
npm install
npm run dev
```

Or on Windows, double-click `start.bat`.

- Local URL: `http://localhost:3000`
- Mobile/LAN URL: printed automatically in the terminal along with a scannable QR code.
