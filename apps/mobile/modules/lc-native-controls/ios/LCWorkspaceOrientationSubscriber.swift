import ExpoModulesCore
import UIKit

public final class LCWorkspaceOrientationSubscriber: ExpoAppDelegateSubscriber {
  private static let hingeWindows = NSHashTable<UIWindow>.weakObjects()

  // Read and written on the main thread only.
  nonisolated(unsafe) private static var pageAllowsLandscape = false

  /// An iPhone stays upright except while a page that draws wider than tall is showing.
  @MainActor
  static func setPageAllowsLandscape(_ allowed: Bool) {
    guard pageAllowsLandscape != allowed else { return }
    pageAllowsLandscape = allowed
    for case let scene as UIWindowScene in UIApplication.shared.connectedScenes {
      for window in scene.windows {
        window.rootViewController?.setNeedsUpdateOfSupportedInterfaceOrientations()
      }
    }
  }

  static func allowHingeOrientations(in window: UIWindow) {
    guard !hingeWindows.contains(window) else { return }
    hingeWindows.add(window)
    window.rootViewController?.setNeedsUpdateOfSupportedInterfaceOrientations()
  }

  public func application(_ application: UIApplication, supportedInterfaceOrientationsFor window: UIWindow?) -> UIInterfaceOrientationMask {
    if UIDevice.current.userInterfaceIdiom == .pad {
      let orientations = Bundle.main.object(forInfoDictionaryKey: "UISupportedInterfaceOrientations~ipad") as? [String] ?? []
      return orientations == ["UIInterfaceOrientationPortrait"] ? .portrait : .all
    }
    return Self.pageAllowsLandscape || window.map { Self.hingeWindows.contains($0) } == true
      ? .allButUpsideDown
      : .portrait
  }
}
