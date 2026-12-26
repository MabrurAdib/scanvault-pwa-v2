# ScanVault PWA

An offline-first Progressive Web App (PWA) PDF scanner designed for **GitHub Pages** and **Chromium browsers (Chrome 132+ on Android)** using the **File System Access API** (`showDirectoryPicker()`). PDFs are saved directly inside your chosen device folder and subfolders rather than bloating browser storage.

_(Recommended: Install the PWA through updated Chrome Browser for better Support)_

## Key Features & Usage

1. **One-Time Folder Mapping & Persistence**
   - Tap **Select Folder** (or **Choose Storage Folder**) to link a root folder on your device.
   - The `FileSystemDirectoryHandle` is persisted in **IndexedDB** so you don't have to browse again.
   - If Chrome resets write permission after a cold restart, tap **Reconnect Access** in the banner or Settings.

2. **Folder Explorer, Subfolders & Drag-and-Drop Reordering**
   - Browse real folders and subfolders directly inside the app.
   - Tap **📁+** in the top bar to create a new subfolder.
   - Drag rows by the `⋮⋮` handle to reorder files and folders (saved per path in settings).

3. **Recursive Search**
   - Type in the search bar to recursively find matching PDFs and folders across your linked directory tree.

4. **FAB Speed Dial & Multi-Page Scanning**
   - Tap the floating **+** button to choose:
     - **Scan**: Opens the camera view with an **Auto Edge** toggle, live page counter, **Retake**, **🗑️ Delete**, **+ Capture**, and **Done → PDF**.
     - **Select From Image / Select from Files**: Converts one or more images into a multi-page PDF via `jsPDF`.
     - **Import PDFs**: Copies existing PDFs into the current folder.

5. **Batch Selection & 3-Dot Actions**
   - Tap and hold (or use **☑**) to batch-select files for **Share** or **Delete**.
   - Tap **⋮** on any item to **Open**, **Rename**, **Move**, **Share**, or **Delete**.
   - Deleting a folder prompts you to either **delete the folder and all contents** or **delete the folder only and move its files up**.

6. **Built-in PDF Viewer with Document Dark Mode**
   - Tapping a PDF opens it inside the app using **PDF.js**.
   - Toggle **🌓** inside the viewer to invert/hue-shift rendered pages for comfortable dark reading, and share directly with **📤**.

7. **Settings & Config Backup**
   - Control **Dark App Theme**, **Default Viewer Dark Mode**, **Thumbnail Generation** (off by default for instant `PDF` icons), **Auto Edge Default**, and **Scan JPEG Quality**.
   - **Export JSON** / **Import JSON** backs up and restores your settings and custom sort mappings.

## Hosting on GitHub Pages
1. Extract `scanvault-pwa` into your repository root.
2. Enable **GitHub Pages** on your branch.
3. Open the HTTPS URL in **Chrome on Android** and tap **Install app** / **Add to Home screen**.
