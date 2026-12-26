const { withInfoPlist } = require("expo/config-plugins");

/** The store app never looks for a Metro server. expo-dev-client leaves its own service behind. */
module.exports = function withoutDevLauncherBonjour(config) {
  return withInfoPlist(config, (modConfig) => {
    const services = (modConfig.modResults.NSBonjourServices ?? []).filter(
      (service) => service !== "_expo._tcp",
    );
    if (services.length > 0) modConfig.modResults.NSBonjourServices = services;
    else delete modConfig.modResults.NSBonjourServices;
    return modConfig;
  });
};
