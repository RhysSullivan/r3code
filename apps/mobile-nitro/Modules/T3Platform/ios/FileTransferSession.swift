internal import Foundation

/// Sends and fetches files from disk to disk, so their size never shows in the app's memory.
/// Foundation only: it also runs, and is measured, on a Mac without the app.
final class FileTransferSession: NSObject, @unchecked Sendable {
  struct Answer {
    let status: Int
    let body: Data
    let contentType: String?
  }

  struct Piece {
    let offset: UInt64
    let length: UInt64
  }

  enum Failure: LocalizedError {
    case changed(String)
    case noAnswer

    var errorDescription: String? {
      switch self {
      case .changed(let name): "'\(name)' changed while it was uploading."
      case .noAnswer: "The server did not answer."
      }
    }
  }

  private struct Transfer {
    let continuation: CheckedContinuation<Answer, Error>
    let destination: URL?
    let onProgress: (Int64, Int64) -> Void
    var body = Data()
    var moveFailure: Error?
    var lastProgress: TimeInterval = 0
  }

  private static let piecePrefix = "t3-upload-piece-"
  private static let copyBytes = 1024 * 1024
  private static let progressInterval: TimeInterval = 0.1

  private let lock = NSLock()
  private var transfers: [Int: Transfer] = [:]
  private let piecesDirectory: URL
  private var session: URLSession!
  /// Pieces an ended app left behind, and the requests the system still runs for it.
  private var leftovers: Task<Void, Never>?

  init(configuration: URLSessionConfiguration, piecesDirectory: URL) {
    self.piecesDirectory = piecesDirectory
    super.init()
    configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
    configuration.urlCache = nil
    let queue = OperationQueue()
    queue.maxConcurrentOperationCount = 1
    session = URLSession(configuration: configuration, delegate: self, delegateQueue: queue)
    leftovers = Task { [session, piecesDirectory] in
      for task in await session!.allTasks { task.cancel() }
      let files = FileManager.default
      let names = (try? files.contentsOfDirectory(atPath: piecesDirectory.path)) ?? []
      for name in names where name.hasPrefix(Self.piecePrefix) {
        try? files.removeItem(at: piecesDirectory.appendingPathComponent(name))
      }
    }
  }

  /// Posts `file`, or one piece of it. `onRequest` is called once the bytes are about to travel.
  func upload(
    _ file: URL, piece: Piece?, to url: URL, contentType: String,
    onRequest: () -> Void, onProgress: @escaping (Int64, Int64) -> Void
  ) async throws -> Answer {
    await leftovers?.value
    var request = URLRequest(url: url)
    request.httpMethod = "POST"
    request.setValue(contentType, forHTTPHeaderField: "Content-Type")
    guard let piece else {
      onRequest()
      return try await run(session.uploadTask(with: request, fromFile: file), nil, onProgress)
    }
    // A background session only sends whole files.
    let body = piecesDirectory.appendingPathComponent(Self.piecePrefix + UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: body) }
    try Self.copy(piece, of: file, to: body)
    onRequest()
    return try await run(session.uploadTask(with: request, fromFile: body), nil, onProgress)
  }

  /// Saves what `url` serves as `destination`, unless the status is an error.
  func download(
    _ url: URL, to destination: URL, onProgress: @escaping (Int64, Int64) -> Void
  ) async throws -> Answer {
    await leftovers?.value
    return try await run(session.downloadTask(with: url), destination, onProgress)
  }

  static func copy(_ piece: Piece, of file: URL, to destination: URL) throws {
    let source = try FileHandle(forReadingFrom: file)
    defer { try? source.close() }
    try source.seek(toOffset: piece.offset)
    try Data().write(to: destination)
    let target = try FileHandle(forWritingTo: destination)
    defer { try? target.close() }
    var remaining = piece.length
    while remaining > 0 {
      try Task.checkCancellation()
      let copied = try autoreleasepool {
        let chunk = try source.read(upToCount: Int(min(UInt64(copyBytes), remaining))) ?? Data()
        try target.write(contentsOf: chunk)
        return UInt64(chunk.count)
      }
      guard copied > 0 else { throw Failure.changed(file.lastPathComponent) }
      remaining -= copied
    }
  }

  private func run(
    _ task: URLSessionTask, _ destination: URL?, _ onProgress: @escaping (Int64, Int64) -> Void
  ) async throws -> Answer {
    try await withTaskCancellationHandler {
      try await withCheckedThrowingContinuation { continuation in
        lock.withLock {
          transfers[task.taskIdentifier] = Transfer(
            continuation: continuation, destination: destination, onProgress: onProgress)
        }
        // A cancel from before this line had no transfer to end.
        if Task.isCancelled {
          take(task)?.continuation.resume(throwing: CancellationError())
          return
        }
        task.resume()
      }
    } onCancel: {
      task.cancel()
    }
  }

  private func take(_ task: URLSessionTask) -> Transfer? {
    lock.withLock { transfers.removeValue(forKey: task.taskIdentifier) }
  }

  private func report(_ task: URLSessionTask, _ bytes: Int64, _ total: Int64) {
    let now = ProcessInfo.processInfo.systemUptime
    let onProgress: ((Int64, Int64) -> Void)? = lock.withLock {
      guard let transfer = transfers[task.taskIdentifier],
        bytes == total || now - transfer.lastProgress >= Self.progressInterval
      else { return nil }
      transfers[task.taskIdentifier]?.lastProgress = now
      return transfer.onProgress
    }
    onProgress?(bytes, total)
  }
}

extension FileTransferSession: URLSessionDataDelegate, URLSessionDownloadDelegate {
  func urlSession(
    _ session: URLSession, task: URLSessionTask, didSendBodyData bytesSent: Int64,
    totalBytesSent: Int64, totalBytesExpectedToSend: Int64
  ) {
    report(task, totalBytesSent, totalBytesExpectedToSend)
  }

  func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
    lock.withLock { transfers[dataTask.taskIdentifier]?.body.append(data) }
  }

  func urlSession(
    _ session: URLSession, downloadTask: URLSessionDownloadTask, didWriteData bytesWritten: Int64,
    totalBytesWritten: Int64, totalBytesExpectedToWrite: Int64
  ) {
    report(downloadTask, totalBytesWritten, totalBytesExpectedToWrite)
  }

  func urlSession(
    _ session: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo location: URL
  ) {
    let status = (downloadTask.response as? HTTPURLResponse)?.statusCode ?? 0
    guard (200...299).contains(status),
      let destination = lock.withLock({ transfers[downloadTask.taskIdentifier]?.destination })
    else { return }
    // The system deletes the file at `location` as soon as this returns.
    do {
      try FileManager.default.moveItem(at: location, to: destination)
    } catch {
      lock.withLock { transfers[downloadTask.taskIdentifier]?.moveFailure = error }
    }
  }

  func urlSession(
    _ session: URLSession, task: URLSessionTask, didCompleteWithError error: (any Error)?
  ) {
    guard let transfer = take(task) else { return }
    if let failure = error ?? transfer.moveFailure {
      transfer.continuation.resume(throwing: failure)
    } else if let response = task.response as? HTTPURLResponse {
      transfer.continuation.resume(
        returning: Answer(
          status: response.statusCode, body: transfer.body,
          contentType: response.value(forHTTPHeaderField: "Content-Type")))
    } else {
      transfer.continuation.resume(throwing: Failure.noAnswer)
    }
  }
}
