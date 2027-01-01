import ExpoModulesCore
import UIKit
import UserNotifications

/// Takes alerts off the lock screen that a server says are done with, also while the app is closed.
public final class T3AlertDismissSubscriber: ExpoAppDelegateSubscriber {
  public func application(
    _ application: UIApplication,
    didReceiveRemoteNotification userInfo: [AnyHashable: Any],
    fetchCompletionHandler completionHandler: @escaping (UIBackgroundFetchResult) -> Void
  ) {
    guard let alertIds = userInfo["dismiss"] as? [String], !alertIds.isEmpty else {
      completionHandler(.noData)
      return
    }
    let center = UNUserNotificationCenter.current()
    center.getDeliveredNotifications { delivered in
      let done = delivered.map(\.request).filter { request in
        let body = request.content.userInfo["body"] as? [String: Any]
        guard let alertId = body?["alertId"] as? String else { return false }
        return alertIds.contains(alertId)
      }
      center.removeDeliveredNotifications(withIdentifiers: done.map(\.identifier))
      // Removing goes on after the call returns, and iOS suspends the app once this is answered.
      DispatchQueue.main.asyncAfter(deadline: .now() + 1) {
        completionHandler(done.isEmpty ? .noData : .newData)
      }
    }
  }
}
