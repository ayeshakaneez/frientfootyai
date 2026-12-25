// Android setup. Keep the same green symbol as the welcome screen.
const { withAndroidManifest, withAppBuildGradle, withDangerousMod } = require('expo/config-plugins');
const fs = require('node:fs');
const path = require('node:path');

module.exports = function configureAndroid(config) {
  // Shorten long C++ filenames on Windows when the native project is regenerated.
  withAppBuildGradle(config, android => {
    const file = android.modResults;
    if (!file.contents.includes('CMAKE_OBJECT_PATH_MAX')) {
      file.contents = file.contents.replace('defaultConfig {',
        'defaultConfig {\n        externalNativeBuild { cmake { arguments "-DCMAKE_OBJECT_PATH_MAX=240" } }');
    }
    return android;
  });
  withDangerousMod(config, ['android', async android => {
    const res = path.join(android.modRequest.platformProjectRoot, 'app/src/main/res/drawable');
    fs.mkdirSync(res, { recursive: true });
    fs.copyFileSync(path.join(__dirname, 'footy_icon.xml'), path.join(res, 'footy_icon.xml'));
    return android;
  }]);
  return withAndroidManifest(config, android => {
    const app = android.modResults.manifest.application[0].$;
    app['android:icon'] = '@drawable/footy_icon';
    app['android:roundIcon'] = '@drawable/footy_icon';
    // The laptop API on port 8002 uses HTTP over the USB connection.
    app['android:usesCleartextTraffic'] = 'true';
    return android;
  });
};
