import NitroUIApp
import NitroUIDev
import NitroUIRenderer
import NitroUIRuntime
import T3Platform
import T3UIKit
import T3Updates
import UIKit
import os

@main
final class AppDelegate: NitroUIAppDelegate {
  private static let startupLog = OSLog(subsystem: "com.t3tools.nitrotrial", category: .pointsOfInterest)

  static func markStartupPhase(_ phase: String) {
    os_signpost(.event, log: startupLog, name: "Startup phase", "%{public}@", phase)
  }

  override func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
  ) -> Bool {
    Self.markStartupPhase("App delegate entered")
    T3StartupPrefetch.shared.start()
    T3RenderWarmup.start()
    nitroUIRegisterAppModules()
    registerDevLoader()
    T3AppUpdates.shared.onRestart = { [unowned self] in
      reloadRuntime()
      // Its new window comes up on main as well, and needs the launch screen's color like the first one. No other window
      // does: iOS keeps a clear one for the keyboard above the app, and painted, it covers everything.
      DispatchQueue.main.async {
        for scene in application.connectedScenes { (scene.delegate as? SceneDelegate)?.window?.showLaunchBackground() }
      }
    }
    T3FontAssets.data = { BundledAssets.data(named: $0) }
    T3AppEvents.shared.install()
    T3IntentsBridge.install()
    // apps/mobile's GLASS_HEADER_OPTIONS: transparent bar with no hairline shadow and 18 pt heavy title.
    let barAppearance = UINavigationBarAppearance()
    if #available(iOS 26.0, *) {
      barAppearance.configureWithTransparentBackground()
    } else {
      barAppearance.configureWithDefaultBackground()
    }
    barAppearance.shadowColor = .clear
    barAppearance.titleTextAttributes = [
      .font: UIFont.systemFont(ofSize: 18, weight: .heavy)
    ]
    let navigationBar = UINavigationBar.appearance()
    navigationBar.titleTextAttributes = barAppearance.titleTextAttributes
    navigationBar.standardAppearance = barAppearance
    navigationBar.scrollEdgeAppearance = barAppearance
    navigationBar.compactAppearance = barAppearance
    navigationBar.compactScrollEdgeAppearance = barAppearance
    Self.markStartupPhase("Native runtime starting")
    return super.application(application, didFinishLaunchingWithOptions: launchOptions)
  }

  func application(
    _ application: UIApplication,
    didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data
  ) {
    T3AppEvents.shared.didRegisterForRemoteNotifications(deviceToken: deviceToken)
  }

  func application(
    _ application: UIApplication,
    didFailToRegisterForRemoteNotificationsWithError error: Error
  ) {
    T3AppEvents.shared.didFailToRegisterForRemoteNotifications(error: error)
  }

  func application(
    _ application: UIApplication,
    didReceiveRemoteNotification userInfo: [AnyHashable: Any],
    fetchCompletionHandler completionHandler: @escaping (UIBackgroundFetchResult) -> Void
  ) {
    T3AppEvents.shared.didReceiveRemoteNotification(
      userInfo, completionHandler: completionHandler)
  }

  // An update that came over the air runs instead of what is built in, for as long as it works.
  override func javaScriptURL() -> URL {
    #if DEBUG
      return super.javaScriptURL()
    #else
      let javaScript = T3AppUpdates.shared.javaScript()
      BundledAssets.updateDirectory = T3AppUpdates.shared.assetDirectory
      return javaScript
    #endif
  }

  override func javaScriptFailed(at url: URL, error: any Error) -> URL? {
    let next = T3AppUpdates.shared.javaScriptThrew(at: url, error: error)
    BundledAssets.updateDirectory = T3AppUpdates.shared.assetDirectory
    return next
  }

  override func javaScriptDidRun() { T3AppUpdates.shared.javaScriptDidRun() }

  override var keyCommands: [UIKeyCommand]? {
    T3HardwareKeyboardManager.shared.keyCommands()
  }

  override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
    if action == T3HardwareKeyboardManager.commandSelector {
      return T3HardwareKeyboardManager.shared.canPerform(sender: sender)
    }
    return super.canPerformAction(action, withSender: sender)
  }

  @objc func handleT3HardwareKeyboardCommand(_ sender: UIKeyCommand) {
    T3HardwareKeyboardManager.shared.handle(sender)
  }
}
