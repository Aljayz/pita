/**
 * Expo config plugin: inject R8/ProGuard keep rules for Android release builds.
 *
 * expo-background-task uses WorkManager + Room. R8 strips RoomDatabase and
 * InputMerger constructors unless they are kept, which crashes release APKs
 * before React Native renders. This plugin appends the rules to the generated
 * android/app/proguard-rules.pro (idempotent across prebuilds).
 */
const { withDangerousMod } = require("@expo/config-plugins");
const fs = require("fs");
const path = require("path");

const MARKER = "// @pita/r8-keep-rules";
const RULES = `${MARKER}
# WorkManager / Room constructors used by expo-background-task.
-keep class * extends androidx.room.RoomDatabase { <init>(); }
-keep class * extends androidx.work.InputMerger { <init>(); }
`;

module.exports = function withR8KeepRules(config) {
  return withDangerousMod(config, [
    "android",
    async (cfg) => {
      const proguardPath = path.join(
        cfg.modRequest.platformProjectRoot,
        "app",
        "proguard-rules.pro",
      );
      let existing = "";
      try {
        existing = await fs.promises.readFile(proguardPath, "utf8");
      } catch {
        existing = "";
      }
      if (!existing.includes(MARKER)) {
        await fs.promises.mkdir(path.dirname(proguardPath), { recursive: true });
        const prefix = existing.length > 0 && !existing.endsWith("\n") ? "\n" : "";
        await fs.promises.writeFile(
          proguardPath,
          `${existing}${prefix}\n${RULES}`,
          "utf8",
        );
      }
      return cfg;
    },
  ]);
};
