// Saving recordings: system share sheet (iOS "Save Video", Android share targets) and downloads.
import { isIOS } from './util.js';

export function canShareFile(file) {
  try { return !!(navigator.canShare && navigator.share && navigator.canShare({ files: [file] })); }
  catch { return false; }
}

/** Returns 'shared' | 'cancelled' | 'unsupported' | 'error' */
export async function shareFile(blob, name, title = 'PromptCam') {
  const file = new File([blob], name, { type: blob.type || 'video/mp4' });
  if (!canShareFile(file)) return { result: 'unsupported' };
  try {
    await navigator.share({ files: [file], title });
    return { result: 'shared' };
  } catch (e) {
    if (e && e.name === 'AbortError') return { result: 'cancelled' };
    return { result: 'error', error: e };
  }
}

/** Triggers a file download. On iOS Safari the file goes to Files › Downloads. */
export function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name; a.rel = 'noopener';
  if (isIOS && !('download' in HTMLAnchorElement.prototype)) a.target = '_blank';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
