internal import AVFoundation
internal import CoreMedia
internal import Foundation
internal import MediaPlayer
internal import NitroModules

final class HybridAudioPlayer: HybridAudioPlayerSpec {
  private var player: AVPlayer?
  private var timeObserver: Any?
  private var statusObservation: NSKeyValueObservation?
  private var rateObservation: NSKeyValueObservation?
  private var endObserver: NSObjectProtocol?
  private var failureObserver: NSObjectProtocol?
  private var listener: (any Callback<(AudioPlayerStatus), Void>)?
  private var didJustFinish = false
  private var errorMessage = ""
  private var rate: Float = 1
  private var nowPlaying: NowPlaying?

  deinit {
    cleanup()
  }

  func load(url: String) throws {
    DispatchQueue.main.async { [weak self] in
      self?.loadOnMain(url)
    }
  }

  func play() throws {
    DispatchQueue.main.async { [weak self] in
      guard let self, let player = self.player else { return }
      self.didJustFinish = false
      if self.nowPlaying != nil { PlaybackAudioSession.setPlaying(true, owner: ObjectIdentifier(self)) }
      try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .default)
      try? AVAudioSession.sharedInstance().setActive(true)
      player.play()
      self.emitStatus()
    }
  }

  func pause() throws {
    DispatchQueue.main.async { [weak self] in
      guard let self, let player = self.player else { return }
      player.pause()
      self.emitStatus()
    }
  }

  func seek(seconds: Double) throws {
    DispatchQueue.main.async { [weak self] in
      guard let self, let player = self.player else { return }
      self.didJustFinish = false
      let target = CMTime(seconds: max(0, seconds), preferredTimescale: 600)
      player.seek(to: target, toleranceBefore: .zero, toleranceAfter: .zero) { [weak self] _ in
        DispatchQueue.main.async {
          self?.updateNowPlaying()
          self?.emitStatus()
        }
      }
    }
  }

  func setRate(rate: Double) throws {
    DispatchQueue.main.async { [weak self] in
      guard let self, rate > 0 else { return }
      self.rate = Float(rate)
      self.applyRate()
    }
  }

  func currentTime() throws -> Double {
    let seconds = player?.currentTime().seconds ?? 0
    return seconds.isFinite && seconds >= 0 ? seconds : 0
  }

  func setNowPlaying(title: String, artist: String, listener: (any Callback<(Bool), Void>)?) throws {
    DispatchQueue.main.async { [weak self] in
      guard let self else { return }
      self.nowPlaying?.end()
      self.nowPlaying = listener.map { listener in
        NowPlaying(title: title, artist: artist) { listener.callAndForget($0) }
      }
      self.updateNowPlaying()
    }
  }

  func release() throws {
    DispatchQueue.main.async { [weak self] in
      self?.cleanup()
    }
  }

  func setOnStatus(listener: (any Callback<(AudioPlayerStatus), Void>)?) throws {
    DispatchQueue.main.async { [weak self] in
      self?.listener = listener
      self?.emitStatus()
    }
  }

  private func loadOnMain(_ urlString: String) {
    cleanup()
    guard !urlString.isEmpty, let url = URL(string: urlString) else { return }
    let item = AVPlayerItem(url: url)
    let newPlayer = AVPlayer(playerItem: item)
    player = newPlayer
    applyRate()

    statusObservation = item.observe(\.status, options: [.new]) { [weak self] item, _ in
      DispatchQueue.main.async {
        guard let self else { return }
        if item.status == .failed {
          self.errorMessage = item.error?.localizedDescription ?? "This audio could not be played."
        }
        self.emitStatus()
      }
    }

    let owner = ObjectIdentifier(self)
    rateObservation = newPlayer.observe(\.timeControlStatus, options: [.new]) { [weak self] player, _ in
      let playing = player.timeControlStatus == .playing
      let waiting = player.timeControlStatus == .waitingToPlayAtSpecifiedRate
      DispatchQueue.main.async {
        // What the lock screen can start again keeps the session, or iOS would not let it play there.
        if !waiting, playing || self?.nowPlaying == nil {
          PlaybackAudioSession.setPlaying(playing, owner: owner)
        }
        self?.updateNowPlaying()
        self?.emitStatus()
      }
    }

    let interval = CMTime(seconds: 0.25, preferredTimescale: 600)
    timeObserver = newPlayer.addPeriodicTimeObserver(forInterval: interval, queue: .main) {
      [weak self] _ in
      self?.emitStatus()
    }

    endObserver = NotificationCenter.default.addObserver(
      forName: .AVPlayerItemDidPlayToEndTime,
      object: item,
      queue: .main
    ) { [weak self] _ in
      guard let self else { return }
      self.didJustFinish = true
      self.player?.pause()
      self.emitStatus()
    }
    // A stream that breaks off once it plays leaves the item's status as it was.
    failureObserver = NotificationCenter.default.addObserver(
      forName: .AVPlayerItemFailedToPlayToEndTime,
      object: item,
      queue: .main
    ) { [weak self] note in
      guard let self else { return }
      let error = note.userInfo?[AVPlayerItemFailedToPlayToEndTimeErrorKey] as? Error
      self.errorMessage = error?.localizedDescription ?? "This audio could not be played."
      self.player?.pause()
      self.emitStatus()
    }

    emitStatus()
  }

  private func applyRate() {
    guard let player else { return }
    player.currentItem?.audioTimePitchAlgorithm = .timeDomain
    player.defaultRate = rate
    if player.timeControlStatus != .paused { player.rate = rate }
    updateNowPlaying()
  }

  private func updateNowPlaying() {
    guard let nowPlaying, let player else { return }
    nowPlaying.update(
      elapsed: player.currentTime().seconds, duration: player.currentItem?.duration.seconds ?? 0,
      rate: player.timeControlStatus == .playing ? rate : 0, defaultRate: rate)
  }

  private func emitStatus() {
    guard let listener else { return }
    let item = player?.currentItem
    let isLoaded = item?.status == .readyToPlay
    let playing = player?.timeControlStatus == .playing
    let current = player?.currentTime().seconds ?? 0
    let duration = item?.duration.seconds ?? 0
    listener.callAndForget(
      AudioPlayerStatus(
        isLoaded: isLoaded,
        playing: playing,
        waiting: player?.timeControlStatus == .waitingToPlayAtSpecifiedRate,
        currentTime: current.isFinite && current >= 0 ? current : 0,
        duration: duration.isFinite && duration > 0 ? duration : 0,
        didJustFinish: didJustFinish,
        error: errorMessage
      ))
  }

  private func cleanup() {
    if let timeObserver, let player {
      player.removeTimeObserver(timeObserver)
    }
    timeObserver = nil
    statusObservation?.invalidate()
    statusObservation = nil
    rateObservation?.invalidate()
    rateObservation = nil
    if let endObserver {
      NotificationCenter.default.removeObserver(endObserver)
      self.endObserver = nil
    }
    if let failureObserver {
      NotificationCenter.default.removeObserver(failureObserver)
      self.failureObserver = nil
    }
    player?.pause()
    player = nil
    nowPlaying?.end()
    nowPlaying = nil
    PlaybackAudioSession.setPlaying(false, owner: ObjectIdentifier(self))
    didJustFinish = false
    errorMessage = ""
  }
}

/// One player's entry on the lock screen and in Control Center, with Play and Pause.
private final class NowPlaying {
  private var info: [String: Any]
  private var targets: [(command: MPRemoteCommand, target: Any)] = []

  init(title: String, artist: String, onPlay: @escaping (Bool) -> Void) {
    info = [MPMediaItemPropertyTitle: title, MPMediaItemPropertyArtist: artist]
    let center = MPRemoteCommandCenter.shared()
    func handle(_ command: MPRemoteCommand, _ play: @escaping () -> Bool) {
      command.isEnabled = true
      targets.append((command, command.addTarget { _ in
        onPlay(play())
        return .success
      }))
    }
    handle(center.playCommand) { true }
    handle(center.pauseCommand) { false }
    handle(center.togglePlayPauseCommand) { [weak self] in
      (self?.info[MPNowPlayingInfoPropertyPlaybackRate] as? Float ?? 0) == 0
    }
  }

  func update(elapsed: Double, duration: Double, rate: Float, defaultRate: Float) {
    if elapsed.isFinite { info[MPNowPlayingInfoPropertyElapsedPlaybackTime] = max(0, elapsed) }
    if duration.isFinite, duration > 0 { info[MPMediaItemPropertyPlaybackDuration] = duration }
    info[MPNowPlayingInfoPropertyPlaybackRate] = rate
    info[MPNowPlayingInfoPropertyDefaultPlaybackRate] = defaultRate
    MPNowPlayingInfoCenter.default().nowPlayingInfo = info
  }

  func end() {
    for (command, target) in targets { command.removeTarget(target) }
    targets = []
    MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
  }
}
