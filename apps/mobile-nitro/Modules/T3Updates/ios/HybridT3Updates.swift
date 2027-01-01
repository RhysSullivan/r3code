internal import Foundation
internal import NitroModules
internal import T3UpdatesCore

final class HybridT3Updates: HybridT3UpdatesSpec {
  func isEnabled() throws -> Bool { T3AppUpdates.shared.client != nil }

  func runningSince() throws -> String? { T3AppUpdates.shared.store?.current?.release.createdAt }

  func runningCommit() throws -> String? { T3AppUpdates.shared.store?.current?.release.commit }

  func check() throws -> any Promise<Bool> {
    return .async { try await T3AppUpdates.shared.readable { try await $0.check() } }
  }

  func fetch() throws -> any Promise<Bool> {
    return .async { try await T3AppUpdates.shared.readable { try await $0.fetch() } }
  }

  func restart() throws { T3AppUpdates.shared.restart() }

  func restartCount() throws -> Double { Double(T3AppUpdates.shared.restartCount) }

  func readHandoff() throws -> String? { T3AppUpdates.shared.handoff }

  func writeHandoff(text: String?) throws { T3AppUpdates.shared.handoff = text }

  func isPresenting() throws -> Bool { T3AppUpdates.shared.isPresenting }

  func isTyping() throws -> Bool { T3AppUpdates.shared.isTyping }

  func markDrawn() throws { T3AppUpdates.shared.drawn() }

  func markFailed() throws { T3AppUpdates.shared.failed() }
}
