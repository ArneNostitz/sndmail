import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { appStoreConfig, profileCertificates, withIdentifiers } from "./appstore-config.mjs";

const tauriDir = resolve(__dirname, "../src-tauri");
const base = JSON.parse(readFileSync(resolve(tauriDir, "tauri.conf.json"), "utf-8"));
const config = appStoreConfig(base, { identity: "ID", profilePath: "/p", entitlementsPath: "/e" });

describe("App Store build", () => {
  it("leaves the background helper out and does not build it", () => {
    const helpers = Object.keys(base.bundle.macOS.files);
    expect(helpers.length).toBeGreaterThan(0);
    for (const file of helpers) expect(config.bundle.macOS.files).toHaveProperty([file], null);
    expect(config.build.beforeBuildCommand).not.toContain("worker");
  });

  it("changes only throttling on the windows it has to repeat", () => {
    const [main, ...rest] = config.app.windows;
    expect(main).toEqual({ ...base.app.windows[0], backgroundThrottling: "disabled" });
    expect(rest).toEqual(base.app.windows.slice(1));
  });

  it("writes the build number the way Apple reads it", () => {
    expect(config.bundle.macOS.bundleVersion).toMatch(/^[1-9]\d*$/);
  });

  it("never lets a trial copy pass for the installed app", () => {
    const trial = appStoreConfig(base, { identity: "ID", entitlementsPath: "/e", trial: true });
    expect(trial.identifier).not.toBe(base.identifier);
    expect(trial.productName).not.toBe(base.productName);
    expect(config).not.toHaveProperty("identifier");
    expect(config).not.toHaveProperty("productName");
  });

  it("reads which certificates a profile accepts", () => {
    // SHA-1 of "abc", split over lines the way plutil prints it
    expect(profileCertificates("<array>\n\t<data>\n\tYW\n\tJj\n\t</data>\n</array>"))
      .toEqual(["A9993E364706816ABA3E25717850C26C9CD0D89D"]);
  });

  it("asks for the sandbox and names the app the profile is for", () => {
    const plist = withIdentifiers(
      readFileSync(resolve(tauriDir, "Entitlements.appstore.plist"), "utf-8"), "ABCDE12345", base.identifier);
    const doc = new DOMParser().parseFromString(plist, "text/xml");
    expect(doc.querySelector("parsererror")).toBeNull();
    expect(plist).toMatch(/app-sandbox<\/key>\s*<true\/>/);
    expect(plist).toContain(`<string>ABCDE12345.${base.identifier}</string>`);
    expect(() => withIdentifiers(plist, "nope", base.identifier)).toThrow();
  });
});
