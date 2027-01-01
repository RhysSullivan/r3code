public import Foundation
internal import NitroModules
internal import T3UpdatesCore
internal import UIKit
internal import os

/// Ties `UpdateStore` to the app: what runs at launch, and what the screen says about it afterwards.
/// Everything but the network runs on the main thread, where the JavaScript runs too.
public final class T3AppUpdates: @unchecked Sendable {
  public static let shared = T3AppUpdates()

  /// How long the first screen has to stay up before an update counts as proven.
  private static let settleTime: TimeInterval = 10
  /// How long a screen that somebody looks at may stay empty.
  private static let drawTime: TimeInterval = 20

  private let log = Logger(subsystem: "com.t3tools.updates", category: "updates")
  /// Starts the JavaScript anew. The app delegate can, and this module doesn't know it.
  public var onRestart: (() -> Void)?
  /// Where the running update keeps the pictures and fonts that the app was built without.
  public private(set) var assetDirectory: URL?
  let store: UpdateStore?
  let client: UpdateClient?
  private let builtIn = Bundle.main.bundleURL.appendingPathComponent("main.hbc")
  private(set) var restartCount = 0
  var handoff: String?
  private var timer: Timer?
  private var hasDrawn = false
  private var isWatching = false

  private init() {
    #if DEBUG
      store = nil
      client = nil
    #else
      guard let file = Bundle.main.url(forResource: "update-build-info", withExtension: "json"),
        let build = BuildInfo.read(from: file),
        let folder = try? FileManager.default.url(
          for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true
        ).appendingPathComponent("updates", isDirectory: true),
        let store = UpdateStore(directory: folder, build: build)
      else {
        self.store = nil
        self.client = nil
        return
      }
      var excluded = folder
      var values = URLResourceValues()
      values.isExcludedFromBackup = true
      try? excluded.setResourceValues(values)
      self.store = store
      self.client = UpdateClient(store: store, builtInCode: builtIn)
    #endif
  }

  // MARK: - For the app delegate

  /// The JavaScript to run in a new runtime.
  public func javaScript() -> URL {
    timer?.invalidate()
    timer = nil
    hasDrawn = false
    guard let store else { return builtIn }
    let running = store.launch()
    assetDirectory = running?.directory
    log.notice("runs \(running?.release.id ?? "what is built in", privacy: .public)")
    watch()
    return running?.code ?? builtIn
  }

  /// `url` ended with an error. The JavaScript to run instead, or nothing if it was the built-in one.
  public func javaScriptThrew(at url: URL, error: any Error) -> URL? {
    log.error("\(url == self.builtIn ? "what is built in" : "an update", privacy: .public) threw: \(Self.kind(of: error), privacy: .public)")
    guard let store, url != builtIn else { return nil }
    store.threw()
    return javaScript()
  }

  public func javaScriptDidRun() {
    let state = MainActor.assumeIsolated { UIApplication.shared.applicationState }
    if state == .background { store?.rests() }
    // A restart in front of the user brings no notification with it.
    if state == .active { becameActive() }
  }

  /// The first screen is about to be built. Dying in there counts against the update as well.
  public func sceneWillConnect() {
    store?.arm()
    DispatchQueue.main.async { [self] in
      // iOS also connects a scene of an app that stays in the background, and may end it there at any time.
      if UIApplication.shared.applicationState == .background { store?.rests() }
    }
  }

  private func watch() {
    guard !isWatching else { return }
    isWatching = true
    let center = NotificationCenter.default
    center.addObserver(forName: UIScene.willEnterForegroundNotification, object: nil, queue: .main) { [weak self] _ in
      self?.store?.arm()
    }
    center.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main) { [weak self] _ in
      self?.becameActive()
    }
    center.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { [weak self] _ in
      self?.timer?.invalidate()
      self?.timer = nil
      self?.store?.enteredBackground()
    }
  }

  private func becameActive() {
    store?.becameActive()
    wait()
  }

  /// First for the first screen, then for it to stay.
  private func wait() {
    timer?.invalidate()
    timer = nil
    guard store?.current != nil else { return }
    timer = .scheduledTimer(withTimeInterval: hasDrawn ? Self.settleTime : Self.drawTime, repeats: false) { [weak self] _ in
      guard let self else { return }
      if self.hasDrawn { self.store?.settled() } else { self.failed() }
    }
  }

  /// What anybody may read in the log of the phone. The text of an error can hold addresses and what a server said.
  private static func kind(of error: any Error) -> String {
    if case UpdateError.server(let status) = error { return "server \(status)" }
    return "\(type(of: error)) \((error as NSError).code)"
  }

  // MARK: - For JavaScript

  func readable<A>(_ work: (UpdateClient) async throws -> A) async throws -> A {
    guard let client else { throw RuntimeError("This build takes no updates.") }
    do {
      return try await work(client)
    } catch {
      log.error("could not update: \(Self.kind(of: error), privacy: .public)")
      switch error {
      case UpdateError.server(let status): throw RuntimeError("The update server answered \(status).")
      case UpdateError.badSignature: throw RuntimeError("The update is not signed with our key.")
      case UpdateError.notForThisApp(let why): throw RuntimeError("The update does not fit this app: \(why).")
      case UpdateError.damaged: throw RuntimeError("The update arrived damaged.")
      default: throw RuntimeError(error.localizedDescription)
      }
    }
  }

  private var windows: [UIWindow] {
    MainActor.assumeIsolated {
      UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows)
    }
  }

  var isPresenting: Bool {
    MainActor.assumeIsolated {
      windows.contains { !$0.isHidden && $0.rootViewController?.presentedViewController != nil }
    }
  }

  var isTyping: Bool {
    MainActor.assumeIsolated { windows.contains { $0.isKeyWindow && Self.typingField(in: $0) != nil } }
  }

  @MainActor private static func typingField(in view: UIView) -> UIView? {
    if view.isFirstResponder { return view is any UITextInput || view is any UIKeyInput ? view : nil }
    for child in view.subviews {
      if let field = typingField(in: child) { return field }
    }
    return nil
  }

  func drawn() {
    guard !hasDrawn else { return }
    hasDrawn = true
    store?.drawn()
    let isActive = MainActor.assumeIsolated { UIApplication.shared.applicationState == .active }
    if isActive { wait() }
  }

  func failed() {
    guard let store, store.failed() else { return }
    log.error("the running update did not show the app, so it starts anew")
    restart()
  }

  func restart() {
    restartCount += 1
    MainActor.assumeIsolated {
      let application = UIApplication.shared
      // iOS stops an app that was just left before the new JavaScript is up. Then it would come up in front of the user.
      var task = UIBackgroundTaskIdentifier.invalid
      let end = {
        guard task != .invalid else { return }
        application.endBackgroundTask(task)
        task = .invalid
      }
      task = application.beginBackgroundTask(withName: "update", expirationHandler: end)
      onRestart?()
      DispatchQueue.main.asyncAfter(deadline: .now() + 5, execute: end)
    }
  }
}
