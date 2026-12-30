import { useCallback, useEffect, useState } from "react";
import { Check } from "lucide-react";
import { Tooltip } from "@/components/ui/Tooltip";
import { Button } from "@/components/ui/Button";
import { useUIStore } from "@/stores/uiStore";
import { getSetting, setSetting } from "@/services/db/settings";
import { isLoginItemEnabled, setLoginItemEnabled } from "@/services/loginItem";
import { reportError } from "@/stores/toastStore";
import { IS_APP_STORE } from "@/constants/appStore";
import { COLOR_THEMES } from "@/constants/themes";
import { Section } from "../SettingsSection";
import { SettingRow } from "../SettingRow";
import { SelectField } from "../SelectField";
import { ToggleRow } from "../ToggleRow";
import { SidebarNavEditor } from "../SidebarNavEditor";

/** Appearance, sidebar, startup, privacy and storage. */
export function GeneralTab() {
  const theme = useUIStore((s) => s.theme);
  const setTheme = useUIStore((s) => s.setTheme);
  const readingPanePosition = useUIStore((s) => s.readingPanePosition);
  const setReadingPanePosition = useUIStore((s) => s.setReadingPanePosition);
  const emailDensity = useUIStore((s) => s.emailDensity);
  const setEmailDensity = useUIStore((s) => s.setEmailDensity);
  const threadViewMode = useUIStore((s) => s.threadViewMode);
  const setThreadViewMode = useUIStore((s) => s.setThreadViewMode);
  const fontScale = useUIStore((s) => s.fontScale);
  const setFontScale = useUIStore((s) => s.setFontScale);
  const colorTheme = useUIStore((s) => s.colorTheme);
  const setColorTheme = useUIStore((s) => s.setColorTheme);
  const inboxViewMode = useUIStore((s) => s.inboxViewMode);
  const setInboxViewMode = useUIStore((s) => s.setInboxViewMode);
  const timeFormat = useUIStore((s) => s.timeFormat);
  const setTimeFormat = useUIStore((s) => s.setTimeFormat);
  const reduceMotion = useUIStore((s) => s.reduceMotion);
  const setReduceMotion = useUIStore((s) => s.setReduceMotion);

  const [blockRemoteImages, setBlockRemoteImages] = useState(true);
  const [phishingDetectionEnabled, setPhishingDetectionEnabled] = useState(true);
  const [phishingSensitivity, setPhishingSensitivity] = useState<"low" | "default" | "high">("default");
  const [autostartEnabled, setAutostartEnabled] = useState(false);
  // null = system Downloads folder
  const [downloadDirSetting, setDownloadDirSetting] = useState<string | null>(null);
  const [cacheMaxMb, setCacheMaxMb] = useState("500");
  const [cacheSizeMb, setCacheSizeMb] = useState<number | null>(null);
  const [clearingCache, setClearingCache] = useState(false);

  useEffect(() => {
    async function load() {
      setBlockRemoteImages((await getSetting("block_remote_images")) !== "false");
      setPhishingDetectionEnabled((await getSetting("phishing_detection_enabled")) !== "false");
      const phishingSens = await getSetting("phishing_sensitivity");
      if (phishingSens === "low" || phishingSens === "high") setPhishingSensitivity(phishingSens);
      setDownloadDirSetting(await getSetting("download_dir"));

      // Load autostart state
      try {
        setAutostartEnabled(await isLoginItemEnabled());
      } catch {
        // autostart plugin may not be available in dev
      }
      // Load cache settings
      setCacheMaxMb((await getSetting("attachment_cache_max_mb")) ?? "500");
      try {
        const { getCacheSize } = await import("@/services/attachments/cacheManager");
        const size = await getCacheSize();
        setCacheSizeMb(Math.round(size / (1024 * 1024) * 10) / 10);
      } catch {
        // cache manager may not be available
      }
    }
    load();
  }, []);

  const handleAutostartToggle = useCallback(async () => {
    try {
      await setLoginItemEnabled(!autostartEnabled);
      setAutostartEnabled(!autostartEnabled);
    } catch (err) {
      reportError("Could not change launch at login", err);
    }
  }, [autostartEnabled]);

  return (
    <>
      <Section title="Appearance">
        <SettingRow label="Theme">
          <SelectField
            value={theme}
            options={[
              { value: "system", label: "System" },
              { value: "light", label: "Light" },
              { value: "dark", label: "Dark" },
            ]}
            onChange={(val) => {
              setTheme(val);
              setSetting("theme", val);
            }}
          />
        </SettingRow>
        <SettingRow label="Font size">
          <SelectField
            value={fontScale}
            options={[
              { value: "small", label: "Small" },
              { value: "default", label: "Default" },
              { value: "large", label: "Large" },
              { value: "xlarge", label: "Extra Large" },
            ]}
            onChange={setFontScale}
          />
        </SettingRow>
        <SettingRow label="Accent color">
          <div className="flex items-center gap-2">
            {COLOR_THEMES.map((t) => {
              const isSelected = colorTheme === t.id;
              return (
                <Tooltip content={t.name}><button
                  key={t.id}
                  onClick={() => setColorTheme(t.id)}
                  aria-label={`${t.name} accent`}
                  className={`relative w-7 h-7 rounded-full transition-all ${
                    isSelected
                      ? "ring-2 ring-offset-2 ring-offset-bg-primary scale-110"
                      : "hover:scale-105"
                  }`}
                  style={{
                    backgroundColor: t.swatch,
                    boxShadow: isSelected
                      ? `0 0 0 2px var(--color-bg-primary), 0 0 0 4px ${t.swatch}`
                      : undefined,
                  }}
                >
                  {isSelected && (
                    <Check size={14} className="absolute inset-0 m-auto text-white drop-shadow-sm" />
                  )}
                </button></Tooltip>
              );
            })}
          </div>
        </SettingRow>
        <SettingRow label="Time format">
          <SelectField
            value={timeFormat}
            options={[
              { value: "system", label: "Match system" },
              { value: "12h", label: "12-hour (1:30 PM)" },
              { value: "24h", label: "24-hour (13:30)" },
            ]}
            onChange={setTimeFormat}
          />
        </SettingRow>
        <ToggleRow
          label="Reduce motion"
          description="Disable UI animations and transitions"
          checked={reduceMotion}
          onToggle={() => setReduceMotion(!reduceMotion)}
        />
      </Section>

      <Section title="Inbox">
        <SettingRow label="Inbox">
          <SelectField
            value={inboxViewMode}
            options={[
              { value: "unified", label: "One list" },
              { value: "split", label: "Split by category" },
            ]}
            onChange={setInboxViewMode}
          />
        </SettingRow>
        <SettingRow label="Reading pane">
          <SelectField
            value={readingPanePosition}
            options={[
              { value: "right", label: "Right" },
              { value: "bottom", label: "Bottom" },
              { value: "hidden", label: "Off" },
            ]}
            onChange={setReadingPanePosition}
          />
        </SettingRow>
        <SettingRow label="Thread layout">
          <SelectField
            value={threadViewMode}
            options={[
              { value: "classic", label: "Message list" },
              { value: "chat", label: "Chat bubbles" },
            ]}
            onChange={setThreadViewMode}
          />
        </SettingRow>
        <SettingRow label="Email density">
          <SelectField
            value={emailDensity}
            options={[
              { value: "compact", label: "Compact" },
              { value: "default", label: "Default" },
              { value: "spacious", label: "Spacious" },
            ]}
            onChange={setEmailDensity}
          />
        </SettingRow>
      </Section>

      <SidebarNavEditor />

      <Section title="Startup">
        <ToggleRow
          label="Launch at login"
          description={IS_APP_STORE ? "Open sndmail when you log in" : "Open sndmail minimized to the tray"}
          checked={autostartEnabled}
          onToggle={handleAutostartToggle}
        />
      </Section>

      <Section title="Privacy & Security">
        <ToggleRow
          label="Block remote images"
          description="Hides tracking pixels and remote images until you choose to load them"
          checked={blockRemoteImages}
          onToggle={async () => {
            const newVal = !blockRemoteImages;
            setBlockRemoteImages(newVal);
            await setSetting("block_remote_images", newVal ? "true" : "false");
          }}
        />
        <ToggleRow
          label="Phishing link detection"
          description="Scan message links for phishing indicators and show warnings"
          checked={phishingDetectionEnabled}
          onToggle={async () => {
            const newVal = !phishingDetectionEnabled;
            setPhishingDetectionEnabled(newVal);
            await setSetting("phishing_detection_enabled", newVal ? "true" : "false");
          }}
        />
        {phishingDetectionEnabled && (
          <SettingRow label="Detection sensitivity">
            <SelectField
              value={phishingSensitivity}
              options={[
                { value: "low", label: "Low (fewer warnings)" },
                { value: "default", label: "Default" },
                { value: "high", label: "High (more warnings)" },
              ]}
              onChange={async (val) => {
                setPhishingSensitivity(val);
                await setSetting("phishing_sensitivity", val);
              }}
            />
          </SettingRow>
        )}
      </Section>

      <Section title="Storage" folded>
        {/* The sandbox forgets a picked folder when the app quits */}
        {!IS_APP_STORE && <div className="flex items-center justify-between">
          <div className="min-w-0 mr-4">
            <span className="text-sm text-text-secondary">Downloads folder</span>
            <p className="text-xs text-text-tertiary mt-0.5 truncate">
              {downloadDirSetting ?? "System Downloads folder"}
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {downloadDirSetting && (
              <Button
                variant="secondary"
                onClick={async () => {
                  setDownloadDirSetting(null);
                  await setSetting("download_dir", "");
                }}
                className="bg-bg-tertiary text-text-primary border border-border-primary"
              >
                Reset
              </Button>
            )}
            <Button
              variant="secondary"
              onClick={async () => {
                const { open } = await import("@tauri-apps/plugin-dialog");
                const dir = await open({ directory: true, multiple: false, title: "Choose downloads folder" });
                if (!dir || Array.isArray(dir)) return;
                setDownloadDirSetting(dir);
                await setSetting("download_dir", dir);
              }}
              className="bg-bg-tertiary text-text-primary border border-border-primary"
            >
              Choose...
            </Button>
          </div>
        </div>}
        <div className="flex items-center justify-between">
          <div>
            <span className="text-sm text-text-secondary">Attachment cache</span>
            <p className="text-xs text-text-tertiary mt-0.5">
              {cacheSizeMb !== null ? `${cacheSizeMb} MB used` : "Calculating..."}
            </p>
          </div>
          <Button
            variant="secondary"
            onClick={async () => {
              setClearingCache(true);
              try {
                const { clearAllCache } = await import("@/services/attachments/cacheManager");
                await clearAllCache();
                setCacheSizeMb(0);
              } catch (err) {
                console.error("Failed to clear cache:", err);
              } finally {
                setClearingCache(false);
              }
            }}
            disabled={clearingCache}
            className="bg-bg-tertiary text-text-primary border border-border-primary"
          >
            {clearingCache ? "Clearing..." : "Clear Cache"}
          </Button>
        </div>
        <SettingRow label="Max cache size">
          <SelectField
            value={cacheMaxMb}
            options={[
              { value: "100", label: "100 MB" },
              { value: "250", label: "250 MB" },
              { value: "500", label: "500 MB" },
              { value: "1000", label: "1 GB" },
              { value: "2000", label: "2 GB" },
            ]}
            onChange={async (val) => {
              setCacheMaxMb(val);
              await setSetting("attachment_cache_max_mb", val);
            }}
          />
        </SettingRow>
      </Section>
    </>
  );
}
