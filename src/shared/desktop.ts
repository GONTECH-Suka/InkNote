export interface DesktopState {
  trayAvailable: boolean;
  screenshotShortcutRegistered: boolean;
}
export interface DesktopBridge {
  showWindow(): Promise<void>;
  setModalWindowControls(locked: boolean): Promise<void>;
  getState(): Promise<DesktopState>;
  retryScreenshotShortcut(): Promise<DesktopState>;
  onStateChanged(callback: (state: DesktopState) => void): () => void;
}
