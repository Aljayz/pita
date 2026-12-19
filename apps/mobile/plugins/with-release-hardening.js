/**
 * Expo config plugin: enforce release hardening for generated Android projects.
 *
 * Keeps R8 minification, resource shrinking, and SQLCipher (with FTS) enabled
 * after every prebuild so EAS and local Gradle release builds stay encrypted
 * at rest and obfuscated.
 */
const { withGradleProperties } = require("expo/config-plugins");

const PROPERTIES = {
  "android.enableMinifyInReleaseBuilds": "true",
  "android.enableShrinkResourcesInReleaseBuilds": "true",
  "expo.sqlite.useSQLCipher": "true",
  "expo.sqlite.enableFTS": "true",
};

function ensureProperty(entries, key, value) {
  const existing = entries.find(
    (entry) => entry.type === "property" && entry.key === key,
  );
  if (existing) {
    existing.value = value;
  } else {
    entries.push({ type: "property", key, value });
  }
}

module.exports = function withReleaseHardening(config) {
  return withGradleProperties(config, (cfg) => {
    if (!Array.isArray(cfg.modResults)) {
      cfg.modResults = [];
    }
    for (const [key, value] of Object.entries(PROPERTIES)) {
      ensureProperty(cfg.modResults, key, value);
    }
    return cfg;
  });
};
