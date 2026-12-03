// The disclaimer shown before the first "Build JSON from your install" run (wording approved by the owner). The
// accepted version is stored in app data; change the text only together with DISCLAIMER_VERSION, so everyone sees the
// new text once (fromgame.test.tsx fails until both move together).

export const DISCLAIMER_VERSION = 1;

/** Blizzard's End User License Agreement (short alias blizzard.com/EULA). Same URL as `EULA_URL` in fromgame.rs. */
export const EULA_URL = 'https://www.blizzard.com/legal/2c72a35c-bf1b-4ae6-99ec-80624e1b429c';

export const DISCLAIMER = {
  title: 'Before you build JSON from your install',
  intro:
    'Extracting and decoding data from your own game files sits in a legal gray area. To date, Blizzard has not appeared to object to this kind of data mining, but you proceed at your own risk.',
  keepClosed: 'Keep Diablo IV closed while extraction runs.',
  /** Split around the "Get d4data" button. */
  recommend: ['We recommend using the community d4data repository instead (', 'Get d4data', '); it doesn’t touch your install.'],
  /** Split around the EULA link. */
  property: [
    'All game data is the property of Blizzard Entertainment. Review Blizzard’s ',
    'End User License Agreement',
    ' before you continue.',
  ],
  accept: 'I understand and accept the risk',
} as const;

/** A short fingerprint of the text, so a test notices when it changes without a version bump. */
export function disclaimerFingerprint(): string {
  const text = JSON.stringify(DISCLAIMER);
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}
