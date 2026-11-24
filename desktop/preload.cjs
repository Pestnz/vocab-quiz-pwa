// 画面側(PWA本体)に公開する機能。ファイルの読み書きは、メイン側の決まった入り口だけを通す。
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktopApp', {
  isDesktop: true,
  pickPdf: () => ipcRenderer.invoke('pdf:pick'),
  recentPdfs: () => ipcRenderer.invoke('pdf:recent'),
  readRecentPdf: (p) => ipcRenderer.invoke('pdf:read', p),
  savePrintAsPdf: (name) => ipcRenderer.invoke('print:saveAsPdf', name),
  // ポモドーロの小窓(常に手前に出る)
  openMiniTimer: () => ipcRenderer.invoke('mini:open'),
  closeMiniTimer: () => ipcRenderer.invoke('mini:close'),
  isMiniTimerOpen: () => ipcRenderer.invoke('mini:isOpen'),
  // 集中のための、アプリの起動ブロック(Windows)
  setFocusBlock: (active, names) => ipcRenderer.invoke('focus:set', { active, names }),
  onFocusBlocked: (cb) => {
    const handler = (_e, info) => cb(info);
    ipcRenderer.on('focus:blocked', handler);
    return () => ipcRenderer.removeListener('focus:blocked', handler);
  },
  onFocusFailed: (cb) => {
    const handler = (_e, info) => cb(info);
    ipcRenderer.on('focus:failed', handler);
    return () => ipcRenderer.removeListener('focus:failed', handler);
  },
  // 常駐(トレイ)・自動起動の設定と、トレイメニューからの操作
  getAppPrefs: () => ipcRenderer.invoke('app:getPrefs'),
  setAppPrefs: (prefs) => ipcRenderer.invoke('app:setPrefs', prefs),
  onTrayCommand: (cb) => {
    const handler = (_e, cmd) => cb(String(cmd));
    ipcRenderer.on('tray:cmd', handler);
    return () => ipcRenderer.removeListener('tray:cmd', handler);
  },
  onMiniTimerState: (cb) => {
    const handler = (_e, open) => cb(Boolean(open));
    ipcRenderer.on('mini:state', handler);
    return () => ipcRenderer.removeListener('mini:state', handler);
  },
});
