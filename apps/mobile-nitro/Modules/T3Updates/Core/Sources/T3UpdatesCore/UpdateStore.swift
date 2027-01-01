import Foundation

/// Which JavaScript runs, and what became of it the last time.
///
/// The rule behind all of it: before an update runs, the disk says so (`armed`). That note goes away once the
/// app has drawn and stayed up, or while it is left. If the note is still there at the next start, the app died with
/// that update. One that never proved itself is then dropped for good, and one that did gets a few more tries.
/// Whatever can't be read or written leads to the built-in JavaScript, which needs none of this.
public final class UpdateStore: @unchecked Sendable {
  public struct Running: Equatable {
    public let release: Release
    /// Holds `main.hbc` and the pictures and fonts that the app itself lacks.
    public let directory: URL
    public var code: URL { directory.appendingPathComponent(UpdateStore.codeFile) }
  }

  struct Journal: Codable, Equatable {
    struct Entry: Codable, Equatable {
      var id: String
      /// It has drawn and stayed up once.
      var proven = false
      /// Runs in a row that ended before that.
      var strikes = 0
    }
    var entries: [Entry] = []
    /// Never to run or to be fetched again: ids, and hashes of their code.
    var dropped: [String] = []
    /// The update that runs right now and has not come through yet.
    var armed: String?
  }

  static let codeFile = "main.hbc"
  static let manifestFile = "manifest.json"
  static let signatureFile = "signature"
  /// A proven update may die this often in a row, because a bad reply of a server can end the app as well.
  static let provenStrikes = 3
  /// Left this soon, an app without a picture says little about its update.
  static let patience: TimeInterval = 8

  /// Readable before the first unlock after a restart of the phone: iOS starts the app for a push then as well.
  #if os(iOS)
    private static let openly: Data.WritingOptions = .noFileProtection
    private static let openFolder: [FileAttributeKey: Any]? = [.protectionKey: FileProtectionType.none]
  #else
    private static let openly: Data.WritingOptions = []
    private static let openFolder: [FileAttributeKey: Any]? = nil
  #endif

  public let build: BuildInfo
  private let directory: URL
  private let verifier: Verifier
  private let now: () -> Date
  private let lock = NSLock()
  private var journal = Journal()
  private var running: Running?
  private var activeSince: Date?
  private var hasDrawn = false
  private var isSettled = false

  /// Nothing if this app takes no updates.
  public init?(directory: URL, build: BuildInfo, now: @escaping () -> Date = Date.init) {
    guard let verifier = Verifier(certificate: build.certificate) else { return nil }
    self.directory = directory
    self.build = build
    self.verifier = verifier
    self.now = now
    do {
      try FileManager.default.createDirectory(
        at: directory, withIntermediateDirectories: true, attributes: Self.openFolder)
      if let data = try? Data(contentsOf: journalFile) {
        journal = try JSONDecoder().decode(Journal.self, from: data)
      } else if FileManager.default.fileExists(atPath: journalFile.path) {
        throw CocoaError(.fileReadUnknown)
      }
    } catch {
      // Without its history, nobody knows which of the updates here ended the app.
      try? FileManager.default.removeItem(at: directory)
      try? FileManager.default.createDirectory(
        at: directory, withIntermediateDirectories: true, attributes: Self.openFolder)
      journal = Journal()
    }
    judgeLastRun()
  }

  private var journalFile: URL { directory.appendingPathComponent("journal.json") }

  private func save() throws {
    try JSONEncoder().encode(journal).write(to: journalFile, options: [.atomic, Self.openly])
  }

  public var current: Running? { lock.withLock { running } }
  public var isProven: Bool {
    lock.withLock { running.map { entry($0.release.id)?.proven == true } ?? true }
  }

  // MARK: - Starting

  /// What to run now. Nothing means the JavaScript that is built in.
  public func launch() -> Running? {
    lock.withLock {
      // A restart inside the app ends the last run in good order.
      (hasDrawn, isSettled, activeSince) = (false, false, activeSince == nil ? nil : now())
      running = nil
      guard let candidate = newestUsable() else {
        journal.armed = nil
        try? save()
        return nil
      }
      if entry(candidate.release.id) == nil { journal.entries.append(.init(id: candidate.release.id)) }
      journal.armed = candidate.release.id
      do {
        try save()
      } catch {
        // Unnoted, a crash would come back at every start.
        journal.armed = nil
        return nil
      }
      running = candidate
      return candidate
    }
  }

  /// The update runs where nobody sees it. iOS may end the app there at any time, which says nothing about it.
  public func rests() {
    lock.withLock { disarm() }
  }

  /// The app is about to show itself.
  public func arm() {
    lock.withLock {
      guard let running, !isSettled, journal.armed == nil else { return }
      journal.armed = running.release.id
      try? save()
    }
  }

  public func becameActive() {
    arm()
    lock.withLock { activeSince = now() }
  }

  /// The app was left. iOS may end it at any time from here on, which says nothing about the update.
  public func enteredBackground() {
    lock.withLock {
      let since = activeSince
      activeSince = nil
      guard let running, !isSettled else { return }
      guard let since else { return disarm() }
      // Drawn, but not for long enough to prove anything either way.
      if hasDrawn { return disarm() }
      if now().timeIntervalSince(since) >= Self.patience { return fault(running.release) }
      strike(running.release)
      disarm()
    }
  }

  public func drawn() {
    lock.withLock { hasDrawn = true }
  }

  /// The first screen has been up for a while.
  public func settled() {
    lock.withLock {
      guard let running, hasDrawn, !isSettled else { return }
      settle(running)
    }
  }

  /// The running update can't show the app. Whether to start anew right now, with the next try or what takes its place.
  public func failed() -> Bool {
    lock.withLock {
      // One that came through and fails hours later may do so because of what a server sent.
      guard let running, !isSettled else { return false }
      fault(running.release)
      isSettled = true  // Whatever else this run reports is the same fault.
      return true
    }
  }

  /// The running update threw before it got anywhere.
  public func threw() {
    lock.withLock {
      guard let running else { return }
      drop(running.release)
    }
  }

  private func judgeLastRun() {
    guard let id = journal.armed else { return }
    journal.armed = nil
    if let release = stored(id)?.release {
      fault(release)
    } else {
      journal.dropped.append(id)
    }
    try? save()
  }

  private func settle(_ running: Running) {
    isSettled = true
    if let index = journal.entries.firstIndex(where: { $0.id == running.release.id }) {
      journal.entries[index].proven = true
      journal.entries[index].strikes = 0
    }
    disarm()
    clear()
  }

  /// It didn't come through. That ends one that never did, and is one of a few tries for one that has before.
  private func fault(_ release: Release) {
    if entry(release.id)?.proven == true { strike(release) } else { drop(release) }
    disarm()
  }

  private func strike(_ release: Release) {
    guard let index = journal.entries.firstIndex(where: { $0.id == release.id }) else { return }
    journal.entries[index].strikes += 1
    if journal.entries[index].strikes >= Self.provenStrikes { drop(release) } else { try? save() }
  }

  private func drop(_ release: Release) {
    for name in [release.id, release.launchAsset.hash] where !journal.dropped.contains(name) {
      journal.dropped.append(name)
    }
    journal.dropped = journal.dropped.suffix(200)
    journal.entries.removeAll { $0.id == release.id }
    journal.armed = nil
    try? save()
  }

  private func disarm() {
    guard journal.armed != nil else { return }
    journal.armed = nil
    try? save()
  }

  private func entry(_ id: String) -> Journal.Entry? { journal.entries.first { $0.id == id } }

  // MARK: - What is on the disk

  private func folder(_ id: String) -> URL { directory.appendingPathComponent(id, isDirectory: true) }

  private func stored(_ id: String) -> Running? {
    let folder = folder(id)
    guard let body = try? Data(contentsOf: folder.appendingPathComponent(Self.manifestFile)),
      let header = try? String(contentsOf: folder.appendingPathComponent(Self.signatureFile), encoding: .utf8),
      let release = try? verifier.release(body: body, header: header), release.id == id
    else { return nil }
    return Running(release: release, directory: folder)
  }

  private var all: [Running] {
    let names = (try? FileManager.default.contentsOfDirectory(atPath: directory.path)) ?? []
    return names.compactMap { UUID(uuidString: $0) == nil ? nil : stored($0) }
      .sorted { ($0.release.time ?? 0) > ($1.release.time ?? 0) }
  }

  private func isDropped(_ release: Release) -> Bool {
    journal.dropped.contains(release.id) || journal.dropped.contains(release.launchAsset.hash)
  }

  private func fits(_ release: Release) -> Bool {
    release.runtimeVersion == build.runtimeVersion
      && (release.framework == nil || release.framework == build.framework)
      && (release.time ?? 0) > build.builtAt
  }

  private func newestUsable() -> Running? {
    all.first { candidate in
      fits(candidate.release) && !isDropped(candidate.release) && isComplete(candidate)
    }
  }

  private func isComplete(_ stored: Running) -> Bool {
    // Every file was checked against its hash before it came here. A proven one only has to be there still.
    let isProven = entry(stored.release.id)?.proven == true
    let files = [(Self.codeFile, stored.release.launchAsset)] + missing(stored.release).map { ($0.key, $0) }
    return files.allSatisfy { name, file in
      let place = stored.directory.appendingPathComponent(name)
      if isProven {
        return (try? place.resourceValues(forKeys: [.fileSizeKey]).fileSize) == file.size
      }
      guard let data = try? Data(contentsOf: place, options: .mappedIfSafe) else { return false }
      return updateHash(data) == file.hash
    }
  }

  /// The pictures and fonts of an update that this app was not built with.
  func missing(_ release: Release) -> [Release.File] {
    let known = Set(build.assets)
    return release.assets.filter { file in
      !known.contains(String(file.key.prefix { $0 != "." && $0 != "@" }))
    }
  }

  /// Keeps what runs, the last one before it that worked, and whatever is newer.
  private func clear() {
    guard let running else { return }
    let time = running.release.time ?? 0
    let older = all.filter { ($0.release.time ?? 0) < time }
    let spare = older.first { entry($0.release.id)?.proven == true && fits($0.release) }
    let names = (try? FileManager.default.contentsOfDirectory(atPath: directory.path)) ?? []
    let kept = Set(all.map(\.release.id)).subtracting(older.map(\.release.id))
      .union([spare?.release.id].compactMap { $0 })
    for name in names where UUID(uuidString: name) != nil && !kept.contains(name) {
      try? FileManager.default.removeItem(at: folder(name))
    }
    journal.entries.removeAll { !kept.contains($0.id) }
    try? save()
  }

  // MARK: - Fetching

  /// Checks an offer of the server. Nothing if this app has it already, or knows that it doesn't work.
  func accept(body: Data, header: String) throws -> Release? {
    let release = try verifier.release(body: body, header: header)
    guard UUID(uuidString: release.id) != nil, release.time != nil,
      release.assets.allSatisfy({ $0.key.range(of: "^[A-Za-z0-9_]+(@[123]x|@8x)?\\.[a-z0-9]+$", options: .regularExpression) != nil })
    else { throw UpdateError.notForThisApp("it is not a release") }
    guard fits(release) else { throw UpdateError.notForThisApp("it was made for another app") }
    return lock.withLock {
      if isDropped(release) { return nil }
      let newest = all.first { fits($0.release) && !isDropped($0.release) }
      // An older one that is signed as well must not come back this way.
      if let newest, (newest.release.time ?? 0) >= (release.time ?? 0) {
        return newest.release.id == release.id && running?.release.id != release.id ? release : nil
      }
      return release
    }
  }

  func has(_ release: Release) -> Bool {
    lock.withLock { stored(release.id).map(isComplete) ?? false }
  }

  /// Makes a fetched update the next one to run. All or nothing: the folder gets its name last.
  func install(_ release: Release, body: Data, header: String, files: [(String, Data)]) throws {
    let fresh = directory.appendingPathComponent("incoming", isDirectory: true)
    try? FileManager.default.removeItem(at: fresh)
    try FileManager.default.createDirectory(
      at: fresh, withIntermediateDirectories: true, attributes: Self.openFolder)
    let all = files + [(Self.manifestFile, body), (Self.signatureFile, Data(header.utf8))]
    for (name, data) in all {
      let place = fresh.appendingPathComponent(name)
      try data.write(to: place, options: Self.openly)
      let handle = try FileHandle(forWritingTo: place)
      try handle.synchronize()
      try handle.close()
    }
    try lock.withLock {
      try? FileManager.default.removeItem(at: folder(release.id))
      try FileManager.default.moveItem(at: fresh, to: folder(release.id))
    }
  }
}
