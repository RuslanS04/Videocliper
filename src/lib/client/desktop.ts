/** Native features exposed by the Electron preload script (desktop/preload.js). */
export interface DesktopBridge {
  isDesktop: true;
  platform: string;
  pickFolder(current?: string): Promise<string | null>;
  pickVideo(): Promise<string | null>;
  pickCookies(): Promise<string | null>;
  openPath(path: string): Promise<string>;
  revealPath(path: string): Promise<void>;
  openExternal(url: string): Promise<void>;
  readClipboard(): Promise<string>;
  setTheme(theme: "dark" | "light"): void;
  setProgress(value: number): void;
  getPathForFile(file: File): string;
}

declare global {
  interface Window {
    kesit?: DesktopBridge;
  }
}

export function desktop(): DesktopBridge | null {
  return typeof window !== "undefined" ? (window.kesit ?? null) : null;
}
