/**
 * Expo config plugin: add a night-mode Android root window background color.
 *
 * expo-system-ui sets the light activityBackground color from app.json. This
 * adds the same color resource under values-night so dark-mode launches do not
 * flash a light window before React paints.
 */
const { withDangerousMod } = require("expo/config-plugins");
const tokens = require("@pita/ui-tokens/tokens.json");
const fs = require("fs");
const path = require("path");

module.exports = function withThemeBackground(config) {
  return withDangerousMod(config, [
    "android",
    async (cfg) => {
      const nightDir = path.join(
        cfg.modRequest.platformProjectRoot,
        "app",
        "src",
        "main",
        "res",
        "values-night",
      );
      await fs.promises.mkdir(nightDir, { recursive: true });
      const contents = `<?xml version="1.0" encoding="utf-8"?>
<resources>
  <color name="activityBackground">${tokens.colors.dark.canvas}</color>
</resources>
`;
      await fs.promises.writeFile(path.join(nightDir, "colors.xml"), contents, "utf8");
      return cfg;
    },
  ]);
};
