internal import AVFoundation
internal import Foundation
internal import NitroModules

final class HybridSpeechSynthesizer: HybridSpeechSynthesizerSpec {
  private let speaker = Speaker()

  deinit {
    let speaker = speaker
    DispatchQueue.main.async { speaker.stop() }
  }

  func voices() throws -> Promise<[SpeechVoice]> {
    // The first call reads every installed voice, which can take a moment.
    .async(.userInitiated) {
      AVSpeechSynthesisVoice.speechVoices().map {
        SpeechVoice(identifier: $0.identifier, name: $0.name, language: $0.language)
      }
    }
  }

  func speak(id: String, text: String, voice: String, language: String, rate: Double) throws {
    DispatchQueue.main.async { [speaker] in
      speaker.speak(id: id, text: text, voice: voice, language: language, rate: rate)
    }
  }

  func pause() throws {
    DispatchQueue.main.async { [speaker] in speaker.pause() }
  }

  func resume() throws {
    DispatchQueue.main.async { [speaker] in speaker.resume() }
  }

  func stop() throws {
    DispatchQueue.main.async { [speaker] in speaker.stop() }
  }

  func setOnEvent(listener: (any Callback<(SpeechEvent), Void>)?) throws {
    DispatchQueue.main.async { [speaker] in speaker.listener = listener }
  }
}

private final class Speaker: NSObject, AVSpeechSynthesizerDelegate {
  var listener: (any Callback<(SpeechEvent), Void>)?
  private var synthesizer: AVSpeechSynthesizer?
  private var ids: [ObjectIdentifier: String] = [:]
  private var interruptions: NSObjectProtocol?

  func speak(id: String, text: String, voice: String, language: String, rate: Double) {
    let utterance = AVSpeechUtterance(string: text)
    if !voice.isEmpty {
      utterance.voice = AVSpeechSynthesisVoice(identifier: voice)
    } else if !language.isEmpty {
      utterance.voice = AVSpeechSynthesisVoice(language: language)
    }
    utterance.rate = min(
      AVSpeechUtteranceMaximumSpeechRate,
      max(AVSpeechUtteranceMinimumSpeechRate, AVSpeechUtteranceDefaultSpeechRate * Float(rate)))
    let synthesizer = self.synthesizer ?? makeSynthesizer()
    ids[ObjectIdentifier(utterance)] = id
    takeAudio()
    synthesizer.speak(utterance)
  }

  func pause() {
    guard let synthesizer, synthesizer.isSpeaking, !synthesizer.isPaused else { return }
    synthesizer.pauseSpeaking(at: .immediate)
    PlaybackAudioSession.setPlaying(false, owner: ObjectIdentifier(self))
  }

  func resume() {
    guard let synthesizer, synthesizer.isPaused else { return }
    takeAudio()
    synthesizer.continueSpeaking()
  }

  func stop() {
    ids = [:]
    synthesizer?.stopSpeaking(at: .immediate)
    PlaybackAudioSession.setPlaying(false, owner: ObjectIdentifier(self))
  }

  private func takeAudio() {
    PlaybackAudioSession.setPlaying(true, owner: ObjectIdentifier(self))
    try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .default)
    try? AVAudioSession.sharedInstance().setActive(true)
  }

  private func makeSynthesizer() -> AVSpeechSynthesizer {
    let made = AVSpeechSynthesizer()
    made.usesApplicationAudioSession = true
    made.delegate = self
    synthesizer = made
    interruptions = NotificationCenter.default.addObserver(
      forName: AVAudioSession.interruptionNotification, object: nil, queue: .main
    ) { [weak self] notification in
      let type = notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt
      guard let self, type == AVAudioSession.InterruptionType.began.rawValue, !self.ids.isEmpty else { return }
      self.send("interrupted")
    }
    return made
  }

  deinit {
    if let interruptions { NotificationCenter.default.removeObserver(interruptions) }
  }

  private func send(_ kind: String, id: String = "", index: Int = 0) {
    listener?.callAndForget(SpeechEvent(kind: kind, id: id, index: Double(index)))
  }

  func speechSynthesizer(
    _ synthesizer: AVSpeechSynthesizer, willSpeakRangeOfSpeechString characterRange: NSRange,
    utterance: AVSpeechUtterance
  ) {
    guard let id = ids[ObjectIdentifier(utterance)] else { return }
    send("word", id: id, index: characterRange.location)
  }

  func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
    guard let id = ids.removeValue(forKey: ObjectIdentifier(utterance)) else { return }
    if ids.isEmpty { PlaybackAudioSession.setPlaying(false, owner: ObjectIdentifier(self)) }
    send("done", id: id)
  }
}
