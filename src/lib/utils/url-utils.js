/**
 * URL utility helpers for bAInder.
 *
 * The actual conversation-URL rules now live with the platform definitions in
 * `src/lib/config/platforms.js`. This module is kept as the historical import
 * location so existing callers and tests keep working unchanged.
 */

export { isSpecificChatUrl } from '../config/platforms.js';
