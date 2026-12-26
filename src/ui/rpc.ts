import type { BackgroundRequest, BackgroundResponse } from '../shared/messaging';

/**
 * Sends a typed request to the MV3 background service worker and unwraps the response.
 */
export async function sendBg<T = unknown>(request: BackgroundRequest): Promise<T> {
  const response = (await chrome.runtime.sendMessage(request)) as BackgroundResponse<T> | undefined;
  if (!response) {
    throw new Error('No response from extension background worker.');
  }
  if (!response.ok) {
    throw new Error(response.error || 'Extension request failed.');
  }
  return response.data as T;
}
