import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';

export const DEFAULT_LINUX_BROWSER_CANDIDATES = [
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
];

export const DEFAULT_MACOS_BROWSER_CANDIDATES = [
  path.join(os.tmpdir(), 'ms-playwright/chromium_headless_shell-1217/chrome-headless-shell-mac-arm64/chrome-headless-shell'),
  path.join(os.homedir(), 'Library/Caches/ms-playwright/chromium_headless_shell-1217/chrome-headless-shell-mac-arm64/chrome-headless-shell'),
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
];

const defaultCanExecute = (candidate) => {
  if (!candidate) return false;

  try {
    fs.accessSync(candidate, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

export function getSmokeBrowserCandidates({
  env = process.env,
  platform = process.platform,
  playwrightExecutablePath = '',
} = {}) {
  const explicit = String(env?.SMOKE_BROWSER_PATH || '').trim();
  if (explicit) return [explicit];

  const platformCandidates = platform === 'linux'
    ? [...DEFAULT_LINUX_BROWSER_CANDIDATES, ...DEFAULT_MACOS_BROWSER_CANDIDATES]
    : [...DEFAULT_MACOS_BROWSER_CANDIDATES, ...DEFAULT_LINUX_BROWSER_CANDIDATES];

  const ordered = [
    String(playwrightExecutablePath || '').trim(),
    ...platformCandidates,
  ].filter(Boolean);

  return [...new Set(ordered)];
}

export function resolveSmokeBrowserPath({
  env = process.env,
  platform = process.platform,
  playwrightExecutablePath = '',
  canExecute = defaultCanExecute,
} = {}) {
  const explicit = String(env?.SMOKE_BROWSER_PATH || '').trim();
  if (explicit) return explicit;

  const candidates = getSmokeBrowserCandidates({
    env,
    platform,
    playwrightExecutablePath,
  });

  return candidates.find((candidate) => canExecute(candidate)) || '';
}
