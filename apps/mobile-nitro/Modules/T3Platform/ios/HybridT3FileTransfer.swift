internal import Foundation
internal import NitroModules
internal import UIKit

final class HybridT3FileTransfer: HybridT3FileTransferSpec {
  /// A background session: the request under way goes on while the app is away.
  private static let background = FileTransferSession(
    configuration: {
      let configuration = URLSessionConfiguration.background(
        withIdentifier: "\(Bundle.main.bundleIdentifier ?? "app").file-transfer")
      configuration.isDiscretionary = false
      configuration.sessionSendsLaunchEvents = false
      return configuration
    }(),
    piecesDirectory: FileManager.default.temporaryDirectory)

  func upload(
    id: String, url: String, path: String, contentType: String, offset: Double, length: Double?,
    onRequest: any Callback<(), Void>, onSent: any Callback<(Double, Double), Void>
  ) throws -> any Promise<FileUploadAnswer> {
    let file = try HybridT3Platform.cacheURL(path)
    guard let target = URL(string: url) else { throw RuntimeError("Invalid upload URL") }
    let piece = length.map {
      FileTransferSession.Piece(offset: UInt64(offset), length: UInt64($0))
    }
    let task = Task {
      let answer = try await Self.background.upload(
        file, piece: piece, to: target, contentType: contentType,
        onRequest: { onRequest.callAndForget() },
        onProgress: { onSent.callAndForget(Double($0), Double($1)) })
      return FileUploadAnswer(
        status: Double(answer.status), body: String(decoding: answer.body, as: UTF8.self))
    }
    RunningTransfers.shared.begin(id) { task.cancel() }
    return .async {
      defer { RunningTransfers.shared.end(id) }
      return try await task.value
    }
  }

  func download(
    id: String, url: String, path: String, onReceived: any Callback<(Double, Double), Void>
  ) throws -> any Promise<FileDownloadAnswer> {
    let destination = try HybridT3Platform.cacheURL(path)
    guard let source = URL(string: url) else { throw RuntimeError("Invalid download URL") }
    let task = Task {
      let files = FileManager.default
      try files.createDirectory(
        at: destination.deletingLastPathComponent(), withIntermediateDirectories: true)
      let answer = try await Self.background.download(
        source, to: destination,
        onProgress: { onReceived.callAndForget(Double($0), Double($1)) })
      let size = try? files.attributesOfItem(atPath: destination.path)[.size] as? NSNumber
      return FileDownloadAnswer(
        status: Double(answer.status), contentType: answer.contentType,
        sizeBytes: size?.doubleValue ?? 0, fileUrl: destination.absoluteString)
    }
    RunningTransfers.shared.begin(id) { task.cancel() }
    return .async {
      defer { RunningTransfers.shared.end(id) }
      return try await task.value
    }
  }

  func cancel(id: String) throws {
    RunningTransfers.shared.cancel(id)
  }

  func isReadable(path: String) throws -> any Promise<Bool> {
    let file = try HybridT3Platform.cacheURL(path)
    return .async {
      guard let handle = try? FileHandle(forReadingFrom: file) else { return false }
      try? handle.close()
      return true
    }
  }

  func removeOldFiles(directory: String, olderThanMs: Double) throws -> any Promise<Void> {
    let folder = try HybridT3Platform.cacheURL(directory)
    return .async {
      let files = FileManager.default
      let entries = try? files.contentsOfDirectory(
        at: folder, includingPropertiesForKeys: [.creationDateKey])
      let limit = Date().addingTimeInterval(-olderThanMs / 1_000)
      for entry in entries ?? [] {
        let created = try? entry.resourceValues(forKeys: [.creationDateKey]).creationDate
        if let created, created < limit { try? files.removeItem(at: entry) }
      }
    }
  }
}

/// The transfers under way. While there are some, the app asks for the half minute that iOS gives
/// one that leaves the screen, so that the next piece of an upload still starts.
private final class RunningTransfers: @unchecked Sendable {
  static let shared = RunningTransfers()

  private let lock = NSLock()
  private var cancels: [String: () -> Void] = [:]
  @MainActor private var grace = UIBackgroundTaskIdentifier.invalid

  private init() {
    let center = NotificationCenter.default
    center.addObserver(
      forName: UIApplication.willResignActiveNotification, object: nil, queue: .main
    ) { [weak self] _ in
      MainActor.assumeIsolated { self?.beginGrace() }
    }
    center.addObserver(
      forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main
    ) { [weak self] _ in
      MainActor.assumeIsolated { self?.endGrace() }
    }
  }

  func begin(_ id: String, _ cancel: @escaping () -> Void) {
    lock.withLock { cancels[id] = cancel }
  }

  func end(_ id: String) {
    lock.withLock { cancels[id] = nil }
  }

  func cancel(_ id: String) {
    lock.withLock { cancels.removeValue(forKey: id) }?()
  }

  @MainActor private func beginGrace() {
    guard grace == .invalid, !lock.withLock({ cancels.isEmpty }) else { return }
    grace = UIApplication.shared.beginBackgroundTask(withName: "File transfer") { [weak self] in
      MainActor.assumeIsolated { self?.endGrace() }
    }
  }

  @MainActor private func endGrace() {
    guard grace != .invalid else { return }
    UIApplication.shared.endBackgroundTask(grace)
    grace = .invalid
  }
}
