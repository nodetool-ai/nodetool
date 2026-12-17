import { isProduction } from "../../lib/env";

interface SidebarSection {
  category: string;
  items: Array<{ id: string; label: string }>;
}

interface AboutSidebarOptions {
  /** Whether Electron system info is available (renders features and dev paths). */
  readonly hasSystemInfo?: boolean;
  /** Whether the desktop Updates section is rendered on About & updates. */
  readonly includeUpdates?: boolean;
}

export const getAboutSidebarSections = (
  options: AboutSidebarOptions = {}
): SidebarSection[] => {
  const { hasSystemInfo = true, includeUpdates = false } = options;
  return [
    {
      category: "Application",
      items: [
        ...(includeUpdates ? [{ id: "updates", label: "Updates" }] : []),
        { id: "application", label: "Application" },
        { id: "operating-system", label: "Operating system" }
      ]
    },
    {
      category: "Resources",
      items: [
        ...(hasSystemInfo && !isProduction
          ? [{ id: "installation-paths", label: "Installation paths" }]
          : []),
        ...(hasSystemInfo
          ? [{ id: "features", label: "Features & versions" }]
          : []),
        { id: "links", label: "Links" }
      ]
    }
  ];
};
