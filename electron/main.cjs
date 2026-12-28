'use strict';

const { app, BrowserWindow, Menu, nativeImage, session } = require('electron');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

// Force hardware GPU acceleration so laptops don't fall back to CPU software rendering (SwiftShader)
app.commandLine.appendSwitch('ignore-gpu-blocklist');
app.commandLine.appendSwitch('enable-gpu-rasterization');
app.commandLine.appendSwitch('enable-zero-copy');
app.commandLine.appendSwitch('force_high_performance_gpu');

// Ensure Web Audio API playback starts cleanly without extra user gesture friction
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

const DIST_DIR = path.resolve(__dirname, '..', 'dist');
const WINDOW_TITLE = 'M7 Metro İstanbul Simülatörü';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.cjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
};

/** @type {http.Server | null} */
let staticServer = null;
/** @type {BrowserWindow | null} */
let mainWindow = null;

function resolveAssetPath(requestUrl) {
  let pathname = '/';
  try {
    const parsed = new URL(requestUrl || '/', 'http://127.0.0.1');
    pathname = decodeURIComponent(parsed.pathname);
  } catch {
    return null;
  }

  if (pathname === '/' || pathname.endsWith('/')) {
    pathname += 'index.html';
  }

  const relativePath = pathname.replace(/^\/+/, '');
  const candidate = path.resolve(DIST_DIR, relativePath);
  const distPrefix = DIST_DIR.endsWith(path.sep) ? DIST_DIR : DIST_DIR + path.sep;

  if (candidate !== DIST_DIR && !candidate.startsWith(distPrefix)) {
    return null;
  }

  return candidate;
}

function startStaticServer() {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Method Not Allowed');
        return;
      }

      const filePath = resolveAssetPath(req.url);
      if (!filePath) {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Bad Request');
        return;
      }

      fs.readFile(filePath, (err, data) => {
        if (err) {
          const status = err.code === 'ENOENT' || err.code === 'EISDIR' ? 404 : 500;
          res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end(status === 404 ? 'Not Found' : 'Internal Server Error');
          return;
        }

        const ext = path.extname(filePath).toLowerCase();
        const contentType = MIME_TYPES[ext] || 'application/octet-stream';
        const baseHeaders = {
          'Content-Type': contentType,
          'Accept-Ranges': 'bytes',
          'Access-Control-Allow-Origin': '*',
          'Cache-Control': 'no-cache',
        };

        const rangeHeader = req.headers.range;
        if (rangeHeader && /^bytes=\d*-\d*$/.test(rangeHeader)) {
          const [startStr, endStr] = rangeHeader.replace(/^bytes=/, '').split('-');
          const total = data.length;
          const start = startStr
            ? parseInt(startStr, 10)
            : Math.max(0, total - parseInt(endStr, 10));
          const end =
            endStr && startStr
              ? Math.min(parseInt(endStr, 10), total - 1)
              : total - 1;

          if (
            Number.isNaN(start) ||
            Number.isNaN(end) ||
            start < 0 ||
            start > end ||
            start >= total
          ) {
            res.writeHead(416, { 'Content-Range': `bytes */${total}` });
            res.end();
            return;
          }

          const chunk = data.subarray(start, end + 1);
          res.writeHead(206, {
            ...baseHeaders,
            'Content-Range': `bytes ${start}-${end}/${total}`,
            'Content-Length': chunk.length,
          });
          res.end(req.method === 'HEAD' ? undefined : chunk);
          return;
        }

        res.writeHead(200, {
          ...baseHeaders,
          'Content-Length': data.length,
        });
        res.end(req.method === 'HEAD' ? undefined : data);
      });
    });

    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        reject(new Error('Failed to bind local loopback HTTP server.'));
        return;
      }
      resolve({ server, port: address.port });
    });
  });
}

function stopStaticServer() {
  if (staticServer) {
    try {
      staticServer.close();
    } catch {
      // Ignore close errors during shutdown
    }
    staticServer = null;
  }
}

function createMainWindow(origin) {
  const windowOptions = {
    width: 1280,
    height: 720,
    title: WINDOW_TITLE,
    backgroundColor: '#0e1116',
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  };

  const iconPath = path.join(DIST_DIR, 'assets', 'images', 'm7logo.png');
  if (fs.existsSync(iconPath)) {
    const icon = nativeImage.createFromPath(iconPath);
    if (!icon.isEmpty()) {
      windowOptions.icon = icon;
    }
  }

  const win = new BrowserWindow(windowOptions);
  win.setMenu(null);
  win.setMenuBarVisibility(false);

  // Keep consistent desktop window title after index.html loads
  win.on('page-title-updated', (event) => {
    event.preventDefault();
  });

  // F11 fullscreen toggle
  win.webContents.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown' && input.key === 'F11' && !input.isAutoRepeat) {
      event.preventDefault();
      win.setFullScreen(!win.isFullScreen());
    }
  });

  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  win.once('ready-to-show', () => {
    win.show();
  });

  win.on('closed', () => {
    if (mainWindow === win) {
      mainWindow = null;
    }
  });

  win.loadURL(`${origin}/`);
  return win;
}

const ALLOWED_PERMISSIONS = new Set([
  'pointerLock',
  'fullscreen',
  'loopback-network',
]);

function isLocalOrigin(urlOrOrigin, localOrigin) {
  if (!urlOrOrigin) return false;
  try {
    return new URL(urlOrOrigin).origin === localOrigin;
  } catch {
    return false;
  }
}

app
  .whenReady()
  .then(async () => {
    Menu.setApplicationMenu(null);

    const { server, port } = await startStaticServer();
    staticServer = server;
    const localOrigin = `http://127.0.0.1:${port}`;

    session.defaultSession.setPermissionCheckHandler(
      (_webContents, permission, requestingOrigin) => {
        return (
          isLocalOrigin(requestingOrigin, localOrigin) &&
          ALLOWED_PERMISSIONS.has(permission)
        );
      },
    );

    session.defaultSession.setPermissionRequestHandler(
      (_webContents, permission, callback, details) => {
        const reqUrl = details?.requestingUrl || '';
        const allowed =
          isLocalOrigin(reqUrl, localOrigin) && ALLOWED_PERMISSIONS.has(permission);
        callback(allowed);
      },
    );

    mainWindow = createMainWindow(localOrigin);

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        mainWindow = createMainWindow(localOrigin);
      }
    });
  })
  .catch((err) => {
    console.error('[electron] Failed to launch M7 Metro Simulator:', err);
    stopStaticServer();
    app.quit();
  });

app.on('before-quit', () => {
  stopStaticServer();
});

app.on('will-quit', () => {
  stopStaticServer();
});

app.on('window-all-closed', () => {
  stopStaticServer();
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
