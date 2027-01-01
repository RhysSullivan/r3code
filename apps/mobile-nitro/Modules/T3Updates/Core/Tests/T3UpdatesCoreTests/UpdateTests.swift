import Foundation
import XCTest

@testable import T3UpdatesCore

/// A throwaway update key, a server in memory and a clock that the test moves.
private final class Phone {
  static let key: (folder: URL, certificate: String) = {
    let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try! FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    let tool = Process()
    tool.executableURL = URL(fileURLWithPath: "/usr/bin/openssl")
    tool.currentDirectoryURL = folder
    tool.arguments = [
      "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", "key.pem", "-out", "cert.der", "-outform",
      "DER", "-subj", "/CN=test", "-days", "2",
    ]
    tool.standardError = Pipe()
    try! tool.run()
    tool.waitUntilExit()
    let der = try! Data(contentsOf: folder.appendingPathComponent("cert.der"))
    return (folder, der.base64EncodedString())
  }()

  let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
  var time = Date(timeIntervalSince1970: 1_800_000_000)
  var build = BuildInfo(
    id: UUID().uuidString.lowercased(), runtimeVersion: "r3code-nitro-ios-1-abc", framework: "framework-1",
    builtAt: 1_800_000_000_000, url: "https://updates.test", certificate: Phone.key.certificate,
    assets: ["nitro_image_known"])
  private(set) var store: UpdateStore!
  private(set) var running: UpdateStore.Running?
  var files: [String: Data] = [:]
  var offer: (body: Data, header: String)?
  var patches: [String: Data] = [:]
  var asked: [URLRequest] = []

  init() { start() }

  /// A new process. `ending` says nothing: only what is on the disk tells how the last one ended.
  func start() {
    store = UpdateStore(directory: folder, build: build, now: { self.time })
    running = store.launch()
  }

  func wait(_ seconds: TimeInterval) { time += seconds }

  /// A start as it should be: somebody looks, the app draws and stays.
  func comeUp() {
    store.becameActive()
    store.drawn()
    store.settled()
  }

  func sign(_ body: Data) -> String {
    let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try! body.write(to: file)
    let tool = Process(), output = Pipe()
    tool.executableURL = URL(fileURLWithPath: "/usr/bin/openssl")
    tool.arguments = [
      "dgst", "-sha256", "-sign", Self.key.folder.appendingPathComponent("key.pem").path, file.path,
    ]
    tool.standardOutput = output
    try! tool.run()
    let signature = output.fileHandleForReading.readDataToEndOfFile()
    tool.waitUntilExit()
    return "sig=\"\(signature.base64EncodedString())\", keyid=\"root\", alg=\"rsa-v1_5-sha256\""
  }

  private var published = 0

  @discardableResult
  func publish(
    _ code: String, framework: String? = "framework-1", runtime: String? = nil, minute: Int? = nil,
    assets: [String: Data] = [:]
  ) -> String {
    published += 1
    let id = UUID().uuidString.lowercased(), data = Data(code.utf8)
    func file(_ key: String, _ data: Data) -> [String: Any] {
      let url = "https://updates.test/assets/" + updateHash(data)
      files[url] = data
      return ["key": key, "url": url, "hash": updateHash(data), "size": data.count]
    }
    let format = ISO8601DateFormatter()
    format.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    let made = Date(timeIntervalSince1970: 1_800_000_000 + Double((minute ?? published) * 60))
    var manifest: [String: Any] = [
      "id": id, "createdAt": format.string(from: made), "runtimeVersion": runtime ?? build.runtimeVersion,
      "commit": "c", "launchAsset": file("bundle", data),
      "assets": assets.sorted { $0.key < $1.key }.map { file($0.key, $0.value) }, "metadata": [String: String](),
    ]
    if let framework { manifest["framework"] = framework }
    let body = try! JSONSerialization.data(withJSONObject: manifest)
    offer = (body, sign(body))
    return id
  }

  var client: UpdateClient {
    UpdateClient(store: store, builtInCode: URL(fileURLWithPath: "/nowhere")) { [self] request in
      asked.append(request)
      func answer(_ status: Int, _ data: Data = Data(), _ headers: [String: String] = [:]) -> (Data, HTTPURLResponse) {
        (data, HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: headers)!)
      }
      if request.url!.path == "/manifest" {
        guard let offer else { return answer(204) }
        return answer(200, offer.body, ["expo-signature": offer.header])
      }
      if request.value(forHTTPHeaderField: "A-IM") == "bsdiff", let patch = patches[request.url!.absoluteString] {
        return answer(226, patch)
      }
      return files[request.url!.absoluteString].map { answer(200, $0) } ?? answer(404)
    }
  }

  var code: String? { running.flatMap { try? String(contentsOf: $0.code, encoding: .utf8) } }
}

final class UpdateTests: XCTestCase {
  private func updated(_ code: String = "one") async throws -> Phone {
    let phone = Phone()
    phone.publish(code)
    let fetched = try await phone.client.fetch()
    XCTAssertTrue(fetched)
    phone.start()
    XCTAssertEqual(phone.code, code)
    return phone
  }

  private func assertThrows(_ expected: UpdateError? = nil, _ work: () async throws -> Void) async {
    do {
      try await work()
      XCTFail("nothing was thrown")
    } catch {
      if let expected { XCTAssertEqual(error as? UpdateError, expected) }
    }
  }

  func testRunsTheBuiltInCodeUntilAnUpdateIsHere() async throws {
    let phone = Phone()
    XCTAssertNil(phone.running)
    let nothing = try await phone.client.check()
    XCTAssertFalse(nothing)
    let first = phone.publish("one")
    let available = try await phone.client.check()
    XCTAssertTrue(available)
    XCTAssertNil(phone.store.launch(), "a check alone installs nothing")
    _ = try await phone.client.fetch()
    phone.start()
    XCTAssertEqual(phone.running?.release.id, first)
    phone.comeUp()
    let again = try await phone.client.check()
    XCTAssertFalse(again, "what runs is not offered again")
  }

  func testAPendingUpdateIsStillReportedAndNotFetchedTwice() async throws {
    let phone = Phone()
    phone.publish("one")
    _ = try await phone.client.fetch()
    phone.asked = []
    let waiting = try await phone.client.fetch()
    XCTAssertTrue(waiting)
    XCTAssertEqual(phone.asked.map { $0.url!.path }, ["/manifest"])
  }

  func testRefusesWhatIsNotSignedOrNotForThisApp() async throws {
    let phone = Phone()
    phone.publish("one")
    let good = phone.offer!
    phone.offer = (Data(String(decoding: good.body, as: UTF8.self).replacingOccurrences(of: "framework-1", with: "framework-2").utf8), good.header)
    await assertThrows(.badSignature) { _ = try await phone.client.fetch() }
    phone.offer = (good.body, "")
    await assertThrows(.badSignature) { _ = try await phone.client.fetch() }
    phone.publish("other native code", runtime: "r3code-nitro-ios-1-def")
    await assertThrows { _ = try await phone.client.fetch() }
    phone.publish("other framework", framework: "framework-2")
    await assertThrows { _ = try await phone.client.fetch() }
    phone.publish("older than the app", minute: -5)
    await assertThrows { _ = try await phone.client.fetch() }
    phone.publish("bad name", assets: ["../../x.png": Data([1])])
    await assertThrows { _ = try await phone.client.fetch() }
    phone.start()
    XCTAssertNil(phone.running)
    phone.publish("with its own framework", framework: nil)
    _ = try await phone.client.fetch()
    phone.start()
    XCTAssertEqual(phone.code, "with its own framework")
  }

  func testRefusesDamagedFiles() async throws {
    let phone = Phone()
    phone.publish("one", assets: ["nitro_image_new.png": Data([1, 2])])
    for url in phone.files.keys {
      let right = phone.files[url]
      phone.files[url] = Data("wrong".utf8)
      await assertThrows { _ = try await phone.client.fetch() }
      phone.files[url] = nil
      await assertThrows(.server(404)) { _ = try await phone.client.fetch() }
      phone.files[url] = right
    }
    phone.start()
    XCTAssertNil(phone.running)
  }

  func testAnOlderSignedUpdateDoesNotComeBack() async throws {
    let phone = Phone()
    phone.publish("one")
    let old = phone.offer
    phone.publish("two")
    _ = try await phone.client.fetch()
    phone.start()
    phone.comeUp()
    phone.offer = old
    let offered = try await phone.client.fetch()
    XCTAssertFalse(offered)
  }

  func testFetchesOnlyPicturesThatTheAppLacks() async throws {
    let phone = Phone()
    phone.publish("one", assets: ["nitro_image_known.png": Data([1]), "nitro_image_new@3x.png": Data([2])])
    _ = try await phone.client.fetch()
    phone.start()
    let names = try FileManager.default.contentsOfDirectory(atPath: phone.running!.directory.path)
    XCTAssertEqual(Set(names), ["main.hbc", "manifest.json", "signature", "nitro_image_new@3x.png"])
  }

  func testAnUpdateThatEndsTheAppIsDroppedForGood() async throws {
    let phone = try await updated()
    phone.store.becameActive()
    phone.start()  // It died there.
    XCTAssertNil(phone.running)
    let offered = try await phone.client.fetch()
    XCTAssertFalse(offered)
    phone.publish("one")  // The same code under a new name.
    let renamed = try await phone.client.fetch()
    XCTAssertFalse(renamed)
    phone.publish("two")
    _ = try await phone.client.fetch()
    phone.start()
    XCTAssertEqual(phone.code, "two")
  }

  func testDiesWhileItsCodeStartsOrRightAfterItDrew() async throws {
    for draws in [false, true] {
      let phone = try await updated()
      if draws {
        phone.store.becameActive()
        phone.store.drawn()
      }
      phone.start()
      XCTAssertNil(phone.running)
    }
  }

  func testFallsBackToTheLastOneThatWorked() async throws {
    let phone = try await updated("one")
    phone.comeUp()
    phone.publish("two")
    _ = try await phone.client.fetch()
    phone.start()
    XCTAssertEqual(phone.code, "two")
    phone.start()
    XCTAssertEqual(phone.code, "one")
    phone.start()
    XCTAssertEqual(phone.code, "one", "a proven one gets more tries")
    phone.comeUp()
    phone.start(); phone.start(); phone.start(); phone.start()
    XCTAssertNil(phone.running, "but not without end")
  }

  func testCodeThatThrowsMakesRoomAtOnce() async throws {
    let phone = try await updated("one")
    phone.comeUp()
    phone.publish("two")
    _ = try await phone.client.fetch()
    phone.start()
    phone.store.threw()
    XCTAssertEqual(phone.store.launch()?.release.launchAsset.hash, updateHash(Data("one".utf8)))
    phone.store.threw()
    XCTAssertNil(phone.store.launch())
    XCTAssertFalse(phone.store.failed(), "nothing takes the place of the built-in code")
  }

  func testAFailureScreenCountsAsAFailure() async throws {
    let phone = try await updated("one")
    phone.store.becameActive()
    XCTAssertTrue(phone.store.failed())
    XCTAssertNil(phone.store.launch())
    let proven = try await updated("one")
    proven.comeUp()
    XCTAssertFalse(proven.store.failed(), "a fault hours later is none of the update's")
    proven.start()
    XCTAssertEqual(proven.code, "one")
  }

  func testLeavingTheAppIsNoFault() async throws {
    let phone = try await updated()
    phone.store.becameActive()
    phone.wait(1)
    phone.store.enteredBackground()
    phone.start()
    XCTAssertEqual(phone.code, "one", "left before it could draw")
    phone.store.becameActive()
    phone.store.drawn()
    phone.store.enteredBackground()
    XCTAssertFalse(phone.store.isProven, "a first picture alone proves nothing")
    // iOS ends an app in the background at any time.
    phone.start()
    phone.store.rests()
    phone.start()
    XCTAssertEqual(phone.code, "one")
    // Back in front it is on trial again, and has to stay up like at the first time.
    phone.store.becameActive()
    phone.store.drawn()
    phone.store.enteredBackground()
    phone.store.arm()
    phone.store.becameActive()
    phone.start()
    XCTAssertNil(phone.running, "it died soon after somebody came back")
  }

  func testAProvenUpdateThatNoLongerDrawsStartsAnewThreeTimes() async throws {
    let phone = try await updated("one")
    phone.comeUp()
    phone.publish("two")
    _ = try await phone.client.fetch()
    phone.start()
    phone.comeUp()
    phone.start()
    func code() -> String? { phone.store.launch().flatMap { try? String(contentsOf: $0.code, encoding: .utf8) } }
    for next in ["two", "two", "one"] {
      phone.store.becameActive()
      XCTAssertTrue(phone.store.failed(), "an empty screen never stays")
      XCTAssertFalse(phone.store.failed(), "one start is one try")
      XCTAssertEqual(code(), next)
    }
    phone.comeUp()

    // The tries count over new processes too, whatever kind of end each had, and start over once it came through.
    phone.start()
    for ending in 0..<3 {
      phone.store.becameActive()
      if ending == 0 { XCTAssertTrue(phone.store.failed()) }
      if ending == 1 { phone.wait(9); phone.store.enteredBackground() }
      phone.start()
      XCTAssertEqual(phone.code, ending < 2 ? "one" : nil)
    }
    let healed = try await updated("one")
    healed.comeUp()
    for _ in 0..<4 {
      healed.start()
      healed.store.becameActive()
      XCTAssertTrue(healed.store.failed())
      XCTAssertNotNil(healed.store.launch())
      healed.comeUp()
    }
  }

  func testAnEmptyScreenIsAFault() async throws {
    let slow = try await updated()
    slow.store.becameActive()
    slow.wait(9)
    slow.store.enteredBackground()
    slow.start()
    XCTAssertNil(slow.running)
    let hasty = try await updated()
    for _ in 0..<3 {
      XCTAssertNotNil(hasty.running)
      hasty.store.becameActive()
      hasty.wait(1)
      hasty.store.enteredBackground()
      hasty.start()
    }
    XCTAssertNil(hasty.running)
  }

  func testStartedInTheBackgroundAndThenOpened() async throws {
    let phone = try await updated()
    phone.store.rests()
    phone.store.becameActive()
    phone.start()
    XCTAssertNil(phone.running, "it died once somebody looked")

    // iOS built its screen in the background, or was about to show it, and ended it there.
    let hidden = try await updated()
    hidden.store.rests()
    hidden.store.arm()
    hidden.store.rests()
    hidden.start()
    XCTAssertNotNil(hidden.running)
    hidden.store.rests()
    hidden.store.arm()
    hidden.store.enteredBackground()
    hidden.start()
    XCTAssertNotNil(hidden.running)

    let dying = try await updated()
    dying.store.rests()
    dying.store.arm()
    dying.start()
    XCTAssertNil(dying.running, "it died while its first screen was built")
  }

  func testAnythingUnreadableLeadsToTheBuiltInCode() async throws {
    let broken = try await updated()
    try Data("{".utf8).write(to: broken.folder.appendingPathComponent("journal.json"))
    broken.start()
    XCTAssertNil(broken.running)

    let changed = try await updated()
    changed.store.becameActive()
    changed.store.enteredBackground()
    try Data("two".utf8).write(to: changed.running!.code)
    changed.start()
    XCTAssertNil(changed.running)

    let halved = try await updated()
    halved.comeUp()
    try Data("on".utf8).write(to: halved.running!.code)
    halved.start()
    XCTAssertNil(halved.running)

    let full = try await updated()
    full.comeUp()
    try FileManager.default.setAttributes([.posixPermissions: 0o500], ofItemAtPath: full.folder.path)
    full.start()
    XCTAssertNil(full.running, "without a note of it nothing but the built-in code runs")
    try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: full.folder.path)
  }

  func testANewAppLeavesOldUpdatesBehind() async throws {
    let phone = try await updated()
    phone.comeUp()
    phone.build = BuildInfo(
      id: UUID().uuidString, runtimeVersion: phone.build.runtimeVersion, framework: "framework-2",
      builtAt: phone.build.builtAt, url: phone.build.url, certificate: phone.build.certificate, assets: [])
    phone.start()
    XCTAssertNil(phone.running)
  }

  func testKeepsTwoAndNoMore() async throws {
    let phone = Phone()
    for code in ["one", "two", "three", "four"] {
      phone.publish(code)
      _ = try await phone.client.fetch()
      phone.start()
      phone.comeUp()
      XCTAssertEqual(phone.code, code)
    }
    let names = try FileManager.default.contentsOfDirectory(atPath: phone.folder.path)
    XCTAssertEqual(names.filter { UUID(uuidString: $0) != nil }.count, 2)
  }

  func testPatches() async throws {
    let phone = try await updated("one")
    phone.comeUp()
    // `bsdiff` is not on every Mac, so this one is made by hand from its format.
    func bzip(_ data: [UInt8]) -> Data {
      let tool = Process(), input = Pipe(), output = Pipe()
      tool.executableURL = URL(fileURLWithPath: "/usr/bin/bzip2")
      tool.standardInput = input
      tool.standardOutput = output
      try! tool.run()
      input.fileHandleForWriting.write(Data(data))
      try! input.fileHandleForWriting.close()
      return output.fileHandleForReading.readDataToEndOfFile()
    }
    func number(_ value: Int) -> [UInt8] {
      var bytes = (0..<8).map { UInt8(truncatingIfNeeded: abs(value) >> (8 * $0)) }
      if value < 0 { bytes[7] |= 0x80 }
      return bytes
    }
    func patch(to size: Int, add: [UInt8], extra: [UInt8], move: Int? = nil) -> Data {
      let first = move.map { number(0) + number(0) + number($0) } ?? []
      let control = bzip(first + number(add.count) + number(extra.count) + number(0)), difference = bzip(add)
      return Data("BSDIFF40".utf8) + Data(number(control.count) + number(difference.count) + number(size))
        + control + difference + bzip(extra)
    }
    // "one" with one added to its last letter, and " more" behind it.
    let good = patch(to: 8, add: [0, 0, 1], extra: Array(" more".utf8))
    XCTAssertEqual(applyPatch(good, to: Data("one".utf8), size: 8), Data("onf more".utf8))
    // bsdiff writes steps that add and copy nothing and only move in the old file.
    let moving = patch(to: 8, add: [0, 0, 1], extra: Array(" more".utf8), move: 2)
    XCTAssertEqual(applyPatch(moving, to: Data("--one".utf8), size: 8), Data("onf more".utf8))
    for bad in [Data(), Data("BSDIFF40".utf8), good.prefix(60), patch(to: 8, add: [0, 0, 1], extra: []), patch(to: 4, add: [0, 0, 1], extra: [1, 2, 3])] {
      XCTAssertNil(applyPatch(Data(bad), to: Data("one".utf8), size: 8))
    }
    for at in 32..<good.count {
      var flipped = good
      flipped[at] ^= 0xFF
      _ = applyPatch(flipped, to: Data("one".utf8), size: 8)
    }

    phone.publish("onf more")
    let url = try JSONDecoder().decode(Release.self, from: phone.offer!.body).launchAsset.url
    let whole = phone.files[url]
    phone.files[url] = nil
    phone.patches[url] = good
    _ = try await phone.client.fetch()
    phone.start()
    XCTAssertEqual(phone.code, "onf more")

    // From another base the result differs, and the whole file comes instead.
    let other = try await updated("two")
    other.publish("onf more")
    other.files[url] = whole
    other.patches[url] = good
    _ = try await other.client.fetch()
    other.start()
    XCTAssertEqual(other.code, "onf more")
  }
}
