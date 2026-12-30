import { createHash } from 'node:crypto'

/** What the store shows. The entry in App Store Connect has to say the same. */
export const STORE_VERSION = '1.0.0'

/**
 * A trial copy gets its own name and ID: with the real ones its empty window
 * passed for the installed app that had lost its mail, and macOS gave both the
 * same notification settings.
 */
const TRIAL = { productName: 'sndmail TEST', identifier: 'com.anydaysomething.sndmail.trial' }

/**
 * What the Mac App Store build changes in `tauri.conf.json`. Kept apart from
 * the build script so it can be tested without a Mac.
 */
export function appStoreConfig(base, { identity, profilePath, entitlementsPath, trial = false }) {
  return {
    ...(trial && TRIAL),
    version: STORE_VERSION,
    build: { beforeBuildCommand: 'npm run build' },
    app: {
      // There is no helper in this build: the hidden window receives the mail,
      // so WebKit must not put it to sleep. A merge replaces whole arrays.
      windows: base.app.windows.map((window) =>
        window.label === 'main' ? { ...window, backgroundThrottling: 'disabled' } : window),
    },
    bundle: {
      category: 'Productivity',
      macOS: {
        entitlements: entitlementsPath,
        // SMAppService, and the first version allowed for an Apple-silicon-only app is 12
        minimumSystemVersion: '13.0',
        signingIdentity: identity,
        // Whole numbers only, and every upload needs a higher one
        bundleVersion: String(Number(base.bundle.macOS.bundleVersion)),
        files: {
          // null removes a key when Tauri merges the two configs
          'Helpers/SndmailWorker.app': null,
          ...(profilePath && { 'embedded.provisionprofile': profilePath }),
        },
      },
    },
  }
}

/**
 * SHA-1 of every certificate a provisioning profile accepts, the way
 * `security find-identity` prints them. Takes the DeveloperCertificates array
 * as an XML plist.
 */
export function profileCertificates(xml) {
  return [...xml.matchAll(/<data>([\s\S]*?)<\/data>/g)].map(([, data]) =>
    createHash('sha1').update(Buffer.from(data, 'base64')).digest('hex').toUpperCase())
}

/** Put the identifiers from the provisioning profile into the entitlements. */
export function withIdentifiers(entitlements, teamId, bundleId) {
  if (!/^[A-Z0-9]{10}$/.test(teamId)) throw new Error(`Not an Apple team ID: ${teamId}`)
  const keys = `    <key>com.apple.application-identifier</key>
    <string>${teamId}.${bundleId}</string>
    <key>com.apple.developer.team-identifier</key>
    <string>${teamId}</string>
`
  return entitlements.replace(/<\/dict>\s*<\/plist>\s*$/, `${keys}</dict>\n</plist>\n`)
}
