# Build Instructions - Tactical FPS

## Windows .EXE Build Guide

### Prerequisites

1. **Node.js 20+**
   - Download from [nodejs.org](https://nodejs.org/)
   - Or use `winget install OpenJS.NodeJS`

2. **Rust**
   ```powershell
   # Download rustup-init.exe from https://rustup.rs/
   # Or use winget:
   winget install Rustlang.Rustup
   ```

3. **Visual Studio Build Tools** (Windows)
   ```powershell
   winget install Microsoft.VisualStudio.2022.BuildTools
   # During install, select "Desktop development with C++"
   ```

### Build Steps

1. **Open PowerShell** in the project folder

2. **Install frontend dependencies:**
   ```powershell
   npm install
   ```

3. **Install Tauri CLI:**
   ```powershell
   cargo install tauri-cli
   ```

4. **Build the .EXE:**
   ```powershell
   cargo tauri build
   ```

5. **Find your files:**
   ```
   src-tauri\target\release\tactical-fps-game.exe    (portable)
   src-tauri\target\release\bundle\msi\*.msi          (installer)
   ```

### Alternative: Build via GitHub Actions

If you don't want to install Rust locally, use GitHub's free build servers:

1. Push this repository to GitHub
2. Go to **Actions** tab
3. Click **Build Tactical FPS Game**
4. Click **Run workflow**
5. After ~10 minutes, download the artifact

### Development Mode

```powershell
# Start with hot-reload (useful for development)
cargo tauri dev
```

## Troubleshooting

| Issue | Solution |
|-------|----------|
| `cargo not found` | Restart terminal after installing Rust |
| `linker not found` | Install Visual Studio Build Tools |
| `npm not found` | Restart terminal after installing Node.js |
| `error: failed to run custom build` | Run `rustup update` to get latest Rust |
