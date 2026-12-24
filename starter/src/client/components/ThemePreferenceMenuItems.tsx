import { SegmentedToggle } from "@/client/components/SegmentedToggle";
import { type ThemePreference, useThemePreference } from "@/client/lib/theme";

const THEME_OPTIONS: { value: ThemePreference; label: string }[] = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

/** System, Light or Dark, at the foot of the sidebar (`AppShell`). */
export function ThemePreferenceRadio() {
  const { themePreference, setThemePreference } = useThemePreference();

  return (
    <SegmentedToggle
      label="Theme"
      items={THEME_OPTIONS}
      value={themePreference}
      onChange={setThemePreference}
      className="w-full"
    />
  );
}
