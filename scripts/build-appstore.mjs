#!/usr/bin/env node
/**
 * Build the signed .pkg for the Mac App Store. Uploads nothing.
 *
 *   APPSTORE_PROFILE=/path/to/sndmail.provisionprofile npm run build:appstore
 *
 * With `-- --trial` it makes an app to try the sandbox on this Mac instead: signed
 * with Apple Development and without a profile, because macOS refuses to start
 * a store-signed app that did not come from the store. The trial is called
 * "sndmail TEST" and has its own ID, data and notification settings.
 *
 * Needs, on this Mac: an "Apple Distribution" certificate, a "Mac Installer
 * Distribution" one (shown as "3rd Party Mac Developer Installer") and a Mac
 * App Store provisioning profile for the app's bundle ID.
 *
 * Apple silicon only: ort has no Intel library, and support for Intel Macs
 * can be added to a store app later but not taken away again.
 */
import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { STORE_VERSION, appStoreConfig, profileCertificates, withIdentifiers } from './appstore-config.mjs'

const TARGET = 'aarch64-apple-darwin'
const root = fileURLToPath(new URL('..', import.meta.url))
const tauriDir = join(root, 'src-tauri')
const read = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8', cwd: root })
const run = (cmd, args, env) => execFileSync(cmd, args, { stdio: 'inherit', cwd: root, env: { ...process.env, ...env } })
const fail = (message) => { console.error(message); process.exit(1) }

if (process.platform !== 'darwin') fail('The App Store build needs a Mac.')
const trial = process.argv.includes('--trial')
if (!trial && !process.env.APPSTORE_PROFILE) fail('Set APPSTORE_PROFILE to the Mac App Store provisioning profile.')
const profilePath = trial ? undefined : resolve(process.env.APPSTORE_PROFILE)
if (profilePath && !existsSync(profilePath)) fail(`No provisioning profile at ${profilePath}`)

const base = JSON.parse(readFileSync(join(tauriDir, 'tauri.conf.json'), 'utf8'))
const work = mkdtempSync(join(tmpdir(), 'sndmail-appstore-'))

let teamId
let profileSigners
let bundledProfile
if (profilePath) {
  const profilePlist = join(work, 'profile.plist')
  writeFileSync(profilePlist, read('security', ['cms', '-D', '-i', profilePath]))
  const inProfile = (key) => read('/usr/libexec/PlistBuddy', ['-c', `Print ${key}`, profilePlist]).trim()
  teamId = inProfile(':TeamIdentifier:0')
  profileSigners = profileCertificates(read('plutil', ['-extract', 'DeveloperCertificates', 'xml1', '-o', '-', profilePlist]))
  // The bundler keeps the file's mode, and Apple refuses a package with a file
  // that only its owner can read (90255)
  bundledProfile = join(work, 'embedded.provisionprofile')
  copyFileSync(profilePath, bundledProfile)
  chmodSync(bundledProfile, 0o644)
  const profileApp = inProfile(':Entitlements:com.apple.application-identifier')
  if (profileApp !== `${teamId}.${base.identifier}`) {
    fail(`The profile is for ${profileApp}, not ${teamId}.${base.identifier}`)
  }
}

// Picked by hash: a renewed certificate has the same name as the old one
function identity(kinds, policy, allowed) {
  const lines = read('security', ['find-identity', '-v', ...policy]).split('\n')
  const hash = (l) => l.match(/([0-9A-F]{40})/)?.[1]
  const line = lines.find((l) => (!allowed || allowed.includes(hash(l))) && (!teamId || l.includes(`(${teamId})`)) && kinds.some((kind) => l.includes(`"${kind}:`)))
  return (line && hash(line)) ?? fail(`No ${allowed ? 'profile-approved ' : ''}"${kinds[0]}" certificate${teamId ? ` of team ${teamId}` : ''} on this Mac.`)
}
const signer = identity(trial ? ['Apple Development'] : ['Apple Distribution', '3rd Party Mac Developer Application'], ['-p', 'codesigning'], profileSigners)
const installer = trial ? undefined : identity(['3rd Party Mac Developer Installer', 'Mac Installer Distribution'], [])

const entitlementsPath = join(work, 'Entitlements.plist')
const entitlements = readFileSync(join(tauriDir, 'Entitlements.appstore.plist'), 'utf8')
writeFileSync(entitlementsPath, teamId ? withIdentifiers(entitlements, teamId, base.identifier) : entitlements)
const configPath = join(work, 'tauri.appstore.json')
const config = appStoreConfig(base, { identity: signer, profilePath: bundledProfile, entitlementsPath, trial })
writeFileSync(configPath, JSON.stringify(config))

// Notarisation is for apps outside the store; its credentials would start it
// Vite reads `.env` itself, but a variable that is already set wins. Everybody
// makes their own Google client, so ours must not be in this build.
const env = { VITE_APP_STORE: 'true', VITE_GOOGLE_CLIENT_ID: '', VITE_GOOGLE_CLIENT_SECRET: '', VITE_TRIAL_COPY: String(trial) }
for (const key of ['APPLE_API_KEY', 'APPLE_API_ISSUER', 'APPLE_API_KEY_PATH', 'APPLE_ID', 'APPLE_PASSWORD', 'APPLE_SIGNING_IDENTITY']) {
  delete process.env[key]
}
run('npm', ['run', 'tauri', '--', 'build', '--bundles', 'app', '--target', TARGET,
  '--features', 'app-store', '--config', configPath, '--', '--no-default-features'], env)

const targetDir = JSON.parse(execFileSync(
  'cargo', ['metadata', '--format-version', '1', '--no-deps', '--manifest-path', join(tauriDir, 'Cargo.toml')],
  { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })).target_directory
const app = join(targetDir, TARGET, 'release', 'bundle', 'macos', `${config.productName ?? base.productName}.app`)

const assets = join(root, 'dist', 'assets')
if (readdirSync(assets).some((file) => /GOCSPX-[\w-]{20}/.test(readFileSync(join(assets, file), 'latin1')))) {
  fail('A Google client secret is in this build.')
}

// What Apple would refuse, found here instead of after an upload
run('codesign', ['--verify', '--deep', '--strict', '--verbose=2', app])
const signed = read('codesign', ['-d', '--entitlements', '-', '--xml', app])
if (!signed.includes('com.apple.security.app-sandbox')) fail('The app is not sandboxed.')
if (!trial && !existsSync(join(app, 'Contents', 'embedded.provisionprofile'))) fail('The provisioning profile is missing.')
if (existsSync(join(app, 'Contents', 'Helpers'))) fail('The background helper must not be in this build.')
const programs = readdirSync(join(app, 'Contents', 'MacOS'))
if (programs.length !== 1) fail(`Expected one program in the app, found: ${programs.join(', ')}`)
if (readFileSync(join(app, 'Contents', 'MacOS', programs[0])).includes('_inspector')) {
  fail('The web inspector is still in the app. Apple refuses the private calls it makes.')
}

if (trial) {
  console.log(`\nSandboxed trial app: ${app}`)
  process.exit(0)
}

const outDir = join(targetDir, 'appstore')
mkdirSync(outDir, { recursive: true })
const pkg = join(outDir, `sndMail-${STORE_VERSION}-${base.bundle.macOS.bundleVersion}.pkg`)
run('xcrun', ['productbuild', '--sign', installer, '--component', app, '/Applications', pkg])
run('pkgutil', ['--check-signature', pkg])
console.log(`\nReady for App Store Connect: ${pkg}`)
