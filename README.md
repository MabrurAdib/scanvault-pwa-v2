# ScanVault PWA (v3)

An offline-first Progressive Web App (PWA) PDF scanner using your phone's **native camera** for full-resolution photos, an **interactive draggable 4-point corner cropper**, **File System Access API** folder mapping, and a **high-DPI PDF viewer** with selectable text, in-document search, zoom, landscape rotation, and hardware back-button support.

## What's New in v3
1. **Native Phone Camera Capture** — Tapping **Scan** now opens your phone's built-in camera app (`capture="environment"`) at full original sensor resolution instead of a blurry in-app video feed. Add multiple pages, retake, delete, or re-crop inside the batch review screen before exporting to PDF.
2. **Draggable 4-Point Cropper** — Touch and drag any of the four bright corner handles directly on `cropCanvas` to adjust your crop accurately.
3. **High-DPI PDF Viewer + Text Selection + Find** —
   - Renders PDFs at full `devicePixelRatio` so text stays razor sharp.
   - Adds a PDF.js **selectable text layer** for copying text from typed PDFs.
   - Includes a **🔍 Find in PDF** bar with next/previous match highlighting.
   - Adds **− / +** zoom controls (plus landscape rotation via `"orientation": "any"`).
4. **Hardware Back Button Support** — Pressing Android's Back button closes the viewer, cropper, settings, or menus via History API (`popstate`) instead of exiting the app.
5. **Root Folder Note** — Chrome for Android automatically resets folder write permission when the app is fully killed (a browser security rule). Keeping the PWA open in Recents keeps access alive; otherwise one tap on **Reconnect Access** restores it.

## Hosting on GitHub Pages
1. Extract `scanvault-pwa-v3` into your repository root.
2. Enable **GitHub Pages** on your branch.
3. Open the HTTPS URL in **Chrome on Android** and tap **Install app** / **Add to Home screen**.
