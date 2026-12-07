module.exports = {
  assets: ['./src/assets/fonts'],
  dependencies: {
    'react-native-ios-context-menu': {
      platforms: { android: null },
    },
    // Dreamflash trim: no tracking/marketing SDKs in the APK (JS resolves to stubs in metro.config.js).
    'react-native-appsflyer': { platforms: { android: null } },
    'react-native-branch': { platforms: { android: null } },
    'posthog-react-native': { platforms: { android: null } },
    '@react-native-firebase/app': { platforms: { android: null } },
    '@react-native-firebase/firestore': { platforms: { android: null } },
    '@react-native-firebase/messaging': { platforms: { android: null } },
    '@react-native-firebase/remote-config': { platforms: { android: null } },
  },
  project: {
    android: {},
    ios: {},
  },
};
