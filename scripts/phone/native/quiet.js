/** Phone services that nothing on a picture depends on. */
const sub = { remove() {} };
const listen = () => sub;
const none = async () => null;
const nothing = async () => {};
const Nothing = () => null;
const denied = async () => ({
  status: "denied",
  granted: false,
  canAskAgain: false,
});
const ids = () => new Proxy({}, { get: (_t, k) => k });
export const selectionAsync = nothing,
  impactAsync = nothing,
  notificationAsync = nothing,
  performAndroidHapticsAsync = nothing;
export const ImpactFeedbackStyle = ids(),
  NotificationFeedbackType = ids(),
  AndroidHaptics = ids();
export const addNotificationResponseReceivedListener = listen,
  addNotificationReceivedListener = listen,
  addPushTokenListener = listen,
  setNotificationHandler = () => {},
  getLastNotificationResponseAsync = none,
  getLastNotificationResponse = () => null,
  clearLastNotificationResponseAsync = nothing,
  dismissAllNotificationsAsync = nothing,
  dismissNotificationAsync = nothing,
  getPresentedNotificationsAsync = async () => [],
  getPermissionsAsync = denied,
  requestPermissionsAsync = denied,
  getDevicePushTokenAsync = none,
  getNotificationChannelAsync = none,
  setNotificationChannelAsync = none,
  setBadgeCountAsync = nothing,
  useLastNotificationResponse = () => null;
export const AndroidImportance = ids(),
  IosAuthorizationStatus = ids();
export const AudioModule = {},
  RecordingPresets = { HIGH_QUALITY: {} },
  useAudioPlayerStatus = () => ({
    playing: false,
    currentTime: 0,
    duration: 0,
  }),
  createAudioPlayer = () => ({
    play() {},
    pause() {},
    remove() {},
    release() {},
    addListener: listen,
    replace() {},
  }),
  setAudioModeAsync = nothing,
  setIsAudioActiveAsync = nothing,
  getRecordingPermissionsAsync = denied,
  requestRecordingPermissionsAsync = denied,
  useAudioPlayer = () => createAudioPlayer();
export const getStringAsync = async () => "",
  setStringAsync = async () => true,
  hasStringAsync = async () => false,
  hasImageAsync = async () => false,
  addClipboardListener = listen;
export const createWidget = () => ({
    updateSnapshot() {},
    reload() {},
    updateTimeline() {},
  }),
  createLiveActivity = () => ({
    start: none,
    getInstances: () => [],
  });
export const VideoView = Nothing,
  useVideoPlayer = () => ({
    play() {},
    pause() {},
    addListener: listen,
  }),
  createVideoPlayer = () => ({
    release() {},
    addListener: listen,
  }),
  CameraView = Nothing,
  Camera = {},
  useCameraPermissions = () => [null, denied, denied];
export const applicationId = "phone.preview",
  nativeBuildVersion = "1",
  nativeApplicationVersion = "1.0.0",
  getIosPushNotificationServiceEnvironmentAsync = none,
  randomUUID = () => crypto.randomUUID(),
  getRandomBytes = (n) => crypto.getRandomValues(new Uint8Array(n)),
  getRandomBytesAsync = async (n) => getRandomBytes(n),
  getRandomValues = (a) => crypto.getRandomValues(a),
  digest = async (_a, d) => crypto.subtle.digest("SHA-256", d),
  CryptoDigestAlgorithm = { SHA256: "SHA-256" },
  CryptoEncoding = {
    HEX: "hex",
    BASE64: "base64",
  };
export const digestStringAsync = async (_a, s) =>
  [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)))]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
export const isEnabled = false,
  isEmergencyLaunch = false,
  latestContext = { restartCount: 0 },
  runtimeVersion = "phone-preview",
  updateId = null,
  channel = null,
  readLogEntriesAsync = async () => [],
  checkForUpdateAsync = async () => ({ isAvailable: false }),
  fetchUpdateAsync = async () => ({ isNew: false }),
  reloadAsync = nothing,
  useUpdates = () => ({
    isUpdateAvailable: false,
    isUpdatePending: false,
    currentlyRunning: {},
  }),
  addUpdatesStateChangeListener = listen;
export const createURL = (p) => "t3code://" + p.replace(/^\//, ""),
  getInitialURL = async () => new URLSearchParams(location.search).get("open"),
  getLinkingURL = () => new URLSearchParams(location.search).get("open"),
  clearInitialURL = () => {},
  openURL = nothing,
  openSettings = nothing,
  canOpenURL = async () => true,
  parse = (u) => ({
    path: u,
    queryParams: {},
  }),
  useURL = () => null;
export const addEventListener = listen,
  addListener = listen;
export const preventAutoHideAsync = async () => true,
  hide = () => {},
  hideAsync = nothing,
  setOptions = () => {};
export const Observe = new Proxy({}, { get: () => () => undefined });
export default Observe;
export const NetworkStateType = {
    WIFI: "WIFI",
    CELLULAR: "CELLULAR",
    NONE: "NONE",
    UNKNOWN: "UNKNOWN",
  },
  getNetworkStateAsync = async () => ({
    type: "WIFI",
    isConnected: true,
    isInternetReachable: true,
  }),
  addNetworkStateListener = listen,
  useNetworkState = () => ({
    type: "WIFI",
    isConnected: true,
    isInternetReachable: true,
  });
export const DeviceType = {
    PHONE: 1,
    TABLET: 2,
  },
  deviceType = 1,
  modelName = "iPhone Duo",
  osVersion = "27.1",
  osName = "iOS",
  manufacturer = "Apple",
  isDevice = false,
  deviceName = "Phone";
export const initial = undefined,
  setItems = nothing,
  isAvailableAsync = async () => false,
  shareAsync = nothing,
  getSharedPayloads = () => [],
  getResolvedSharedPayloadsAsync = async () => [],
  clearSharedPayloads = () => {},
  useIncomingShare = () => ({
    sharedPayloads: [],
    resolvedSharedPayloads: [],
  }),
  getAvailableVoicesAsync = async () => [],
  speak = () => {},
  stop = nothing,
  pause = nothing,
  resume = nothing,
  isSpeakingAsync = async () => false;
export const launchImageLibraryAsync = async () => ({
    canceled: true,
    assets: null,
  }),
  launchCameraAsync = launchImageLibraryAsync,
  getDocumentAsync = launchImageLibraryAsync,
  ImageManipulator = {},
  SaveFormat = ids(),
  requestReview = nothing,
  hasAction = async () => false,
  activateKeepAwakeAsync = nothing,
  deactivateKeepAwake = nothing,
  useKeepAwake = () => {},
  Accelerometer = {
    addListener: listen,
    setUpdateInterval() {},
    isAvailableAsync: async () => false,
  };
const auth = {
  isLoaded: true,
  isSignedIn: false,
  userId: null,
  sessionId: null,
  getToken: none,
  signOut: nothing,
};
export const useAuth = () => auth,
  useUser = () => ({
    isLoaded: true,
    isSignedIn: false,
    user: null,
  }),
  ClerkProvider = (p) => p.children,
  getClerkInstance = () => ({
    addListener: () => () => {},
    session: null,
    user: null,
    loaded: true,
  }),
  tokenCache = {},
  resourceCache = {},
  AuthView = Nothing,
  UserProfileView = Nothing,
  useClerk = () => ({}),
  useSignIn = () => ({}),
  useSSO = () => ({});
