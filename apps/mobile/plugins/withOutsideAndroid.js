// Expo config plugin: Android network security config (docs/05-auth-and-permissions.md#tls-private-ca-and-self-signed-endpoints).
//  - trusts user-installed CAs (install your internal CA once, e.g. your home lab's);
//  - permits cleartext HTTP, so a LAN dev server (http://192.168.x.x:3000) works. The app warns when
//    the paired server URL is http://.
const fs = require("fs");
const path = require("path");
const { withAndroidManifest, withDangerousMod } = require("expo/config-plugins");

const XML = `<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
  <base-config cleartextTrafficPermitted="true">
    <trust-anchors>
      <certificates src="system" />
      <certificates src="user" />
    </trust-anchors>
  </base-config>
</network-security-config>
`;

function withNetworkSecurityConfig(config) {
  config = withDangerousMod(config, [
    "android",
    async (c) => {
      const dir = path.join(c.modRequest.platformProjectRoot, "app", "src", "main", "res", "xml");
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "network_security_config.xml"), XML);
      return c;
    },
  ]);
  return withAndroidManifest(config, (c) => {
    const app = c.modResults.manifest.application?.[0];
    if (app) app.$["android:networkSecurityConfig"] = "@xml/network_security_config";
    return c;
  });
}

module.exports = function withOutsideAndroid(config) {
  return withNetworkSecurityConfig(config);
};
