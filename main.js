const { app, BrowserWindow, ipcMain, dialog, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs');

const DATA_DIR = path.join(__dirname, 'data');
const SEED_PATH = path.join(DATA_DIR, 'seed_data.json');
const DB_PATH = path.join(DATA_DIR, 'sigma_db.json');
const ICON_PATH = path.join(__dirname, 'assets', 'app-icon.png');

function ensureDatabase() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(DB_PATH)) {
    const seed = fs.readFileSync(SEED_PATH, 'utf8');
    fs.writeFileSync(DB_PATH, seed, 'utf8');
  }
}

function readDb() {
  ensureDatabase();
  const data = JSON.parse(fs.readFileSync(DB_PATH, 'utf8'));
  if (!Array.isArray(data.bancos)) {
    const seed = JSON.parse(fs.readFileSync(SEED_PATH, 'utf8'));
    data.bancos = seed.bancos || [];
    writeDb(data);
  }
  return data;
}

function writeDb(data) {
  ensureDatabase();
  const tmp = DB_PATH + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, DB_PATH);
  return true;
}

let mainWindow = null;

function createWindow() {
  const icon = fs.existsSync(ICON_PATH) ? nativeImage.createFromPath(ICON_PATH) : undefined;
  mainWindow = new BrowserWindow({
    width: 1380,
    height: 860,
    minWidth: 1080,
    minHeight: 700,
    title: 'Sigma Ferragens — Gestão Financeira e Operacional',
    backgroundColor: '#1E2126',
    icon,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  mainWindow.setMenuBarVisibility(false);
  mainWindow.loadFile(path.join(__dirname, 'src', 'index.html'));
}

app.whenReady().then(() => {
  ensureDatabase();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

ipcMain.handle('db:load', () => readDb());
ipcMain.handle('db:save', (_, data) => writeDb(data));
ipcMain.handle('db:reset', () => {
  const seed = JSON.parse(fs.readFileSync(SEED_PATH, 'utf8'));
  writeDb(seed);
  return seed;
});

ipcMain.handle('file:export-csv', async (_, { defaultName, csvContent }) => {
  const res = await dialog.showSaveDialog(mainWindow, {
    title: 'Exportar Planilha CSV',
    defaultPath: defaultName || 'sigma_export.csv',
    filters: [{ name: 'CSV (Excel)', extensions: ['csv'] }]
  });
  if (res.canceled || !res.filePath) return { canceled: true };
  // UTF-8 BOM para acentuação perfeita no Excel
  fs.writeFileSync(res.filePath, '\uFEFF' + csvContent, 'utf8');
  return { canceled: false, filePath: res.filePath };
});

ipcMain.handle('file:export-backup', async (_, data) => {
  const res = await dialog.showSaveDialog(mainWindow, {
    title: 'Salvar Backup Completo (JSON)',
    defaultPath: `sigma_ferragens_backup_${new Date().toISOString().slice(0, 10)}.json`,
    filters: [{ name: 'JSON Backup', extensions: ['json'] }]
  });
  if (res.canceled || !res.filePath) return { canceled: true };
  fs.writeFileSync(res.filePath, JSON.stringify(data, null, 2), 'utf8');
  return { canceled: false, filePath: res.filePath };
});

ipcMain.handle('file:import-backup', async () => {
  const res = await dialog.showOpenDialog(mainWindow, {
    title: 'Restaurar Backup JSON',
    properties: ['openFile'],
    filters: [{ name: 'JSON Backup', extensions: ['json'] }]
  });
  if (res.canceled || !res.filePaths.length) return { canceled: true };
  const raw = fs.readFileSync(res.filePaths[0], 'utf8');
  const parsed = JSON.parse(raw);
  if (!parsed || !Array.isArray(parsed.produtos) || !Array.isArray(parsed.vendas)) {
    throw new Error('Arquivo JSON inválido para o sistema Sigma Ferragens.');
  }
  if (!Array.isArray(parsed.bancos)) {
    const seed = JSON.parse(fs.readFileSync(SEED_PATH, 'utf8'));
    parsed.bancos = seed.bancos || [];
  }
  writeDb(parsed);
  return { canceled: false, data: parsed };
});

ipcMain.handle('app:print-pdf', async (_, defaultName) => {
  const res = await dialog.showSaveDialog(mainWindow, {
    title: 'Exportar Relatório em PDF',
    defaultPath: defaultName || `sigma_relatorio_${new Date().toISOString().slice(0, 10)}.pdf`,
    filters: [{ name: 'Documento PDF', extensions: ['pdf'] }]
  });
  if (res.canceled || !res.filePath) return { canceled: true };
  const pdf = await mainWindow.webContents.printToPDF({
    landscape: true,
    printBackground: true,
    pageSize: 'A4'
  });
  fs.writeFileSync(res.filePath, pdf);
  return { canceled: false, filePath: res.filePath };
});
