const { getDefaultConfig } = require("expo/metro-config");
const { withNativeWind } = require("nativewind/metro");

const config = getDefaultConfig(__dirname);

// Allow importing Drizzle/SQLCipher migration .sql files as strings.
config.resolver.sourceExts.push("sql");

module.exports = withNativeWind(config, { input: "./global.css" });
