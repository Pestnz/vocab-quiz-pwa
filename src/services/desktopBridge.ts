/**
 * デスクトップ版(Electron)だけが用意する機能の入り口。
 * ブラウザ・PWAでは window.desktopApp が無いので、すべて「使えない」扱いになり、従来どおり動く。
 */
export interface DesktopPdf {
  name: string;
  path: string;
  bytes: Uint8Array;
}

export interface DesktopRecentPdf {
  name: string;
  path: string;
  openedAt: string;
}

interface DesktopApi {
  isDesktop: true;
  pickPdf: () => Promise<DesktopPdf | null>;
  recentPdfs: () => Promise<DesktopRecentPdf[]>;
  readRecentPdf: (path: string) => Promise<DesktopPdf>;
  savePrintAsPdf: (name: string) => Promise<{ saved: boolean; path?: string }>;
}

export function getDesktop(): DesktopApi | null {
  const api = (window as unknown as { desktopApp?: DesktopApi }).desktopApp;
  return api && api.isDesktop === true ? api : null;
}

export function desktopPdfToFile(p: DesktopPdf): File {
  // Uint8Array を、そのまま File にする(ArrayBuffer に切り出して型を合わせる)
  const buf = p.bytes.buffer.slice(p.bytes.byteOffset, p.bytes.byteOffset + p.bytes.byteLength) as ArrayBuffer;
  return new File([buf], p.name, { type: 'application/pdf' });
}

/** ポモドーロの小窓(デスクトップ版のみ)。ブラウザでは undefined */
export interface DesktopMiniApi {
  openMiniTimer: () => Promise<boolean>;
  closeMiniTimer: () => Promise<boolean>;
  isMiniTimerOpen: () => Promise<boolean>;
  onMiniTimerState: (cb: (open: boolean) => void) => () => void;
}

export function getDesktopMini(): DesktopMiniApi | null {
  const api = (window as unknown as { desktopApp?: Partial<DesktopMiniApi> & { isDesktop?: boolean } }).desktopApp;
  return api && api.isDesktop === true && typeof api.openMiniTimer === 'function' ? (api as DesktopMiniApi) : null;
}

/** 集中のための、アプリの起動ブロック(デスクトップ版・Windows)。ブラウザでは null */
export interface DesktopFocusApi {
  setFocusBlock: (active: boolean, names: string[]) => Promise<{ supported: boolean; names: string[]; active: boolean }>;
  onFocusBlocked: (cb: (info: { name: string; at: string }) => void) => () => void;
  onFocusFailed: (cb: (info: { name: string }) => void) => () => void;
}

export function getDesktopFocus(): DesktopFocusApi | null {
  const api = (window as unknown as { desktopApp?: Partial<DesktopFocusApi> & { isDesktop?: boolean } }).desktopApp;
  return api && api.isDesktop === true && typeof api.setFocusBlock === 'function' ? (api as DesktopFocusApi) : null;
}
