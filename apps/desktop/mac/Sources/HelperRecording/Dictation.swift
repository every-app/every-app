import AppKit
import Foundation
import HelperCore

/// One dictation's microphone audio, in memory only (never written to disk): PCM16 24 kHz mono
/// from the same mic source as a recording. Levels come out about 20 times a second for the
/// capsule's meter.
final class DictationCapture: @unchecked Sendable {
  /// Ten minutes at 24 kHz PCM16; anything past it is dropped (main stops well before).
  static let maxBytes = 10 * 60 * 24_000 * 2

  private let lock = NSLock()
  private var audio = Data()
  private var lastLevel = Date.distantPast
  private var peak: Double = 0
  /// The loudest sample of the whole clip, 0–1: a silent clip isn't sent (a model may make words up).
  private var loudest: Double = 0
  private var source: (any AudioSource)?
  let startedAt = Date()

  /// Starts the mic. `onLevel` gets 0–1.
  func start(makeMic: RecordingPipeline.Dependencies.MakeMic, onLevel: @escaping @Sendable (Double) -> Void) throws {
    let mic = makeMic(false, { [weak self] data in self?.append(data, onLevel: onLevel) }, { _ in })
    source = mic
    try mic.start()
  }

  private func append(_ data: Data, onLevel: @Sendable (Double) -> Void) {
    var level: Double?
    lock.withLock {
      if audio.count + data.count <= Self.maxBytes { audio.append(data) }
      let p = Self.peak(data)
      peak = max(peak, p)
      loudest = max(loudest, p)
      if Date().timeIntervalSince(lastLevel) >= 0.05 {
        level = peak
        peak = 0
        lastLevel = Date()
      }
    }
    if let level { onLevel(level) }
  }

  /// Stops the mic; the audio so far and its loudest sample.
  func stop() -> (pcm: Data, loudest: Double) {
    source?.stop()
    source = nil
    return lock.withLock { (audio, loudest) }
  }

  static func peak(_ pcm: Data) -> Double {
    var m: Int32 = 0
    pcm.withUnsafeBytes { raw in
      for s in raw.bindMemory(to: Int16.self) { m = max(m, abs(Int32(Int16(littleEndian: s)))) }
    }
    return min(1, Double(m) / 32_768)
  }

  static func durationMs(_ pcm: Data) -> Int { pcm.count / 48 }
}

extension RecordingPipeline.Dependencies {
  typealias MakeMic = @Sendable (_ voiceProcessing: Bool, _ onAudio: @escaping @Sendable (Data) -> Void, _ onInterrupted: @escaping @Sendable (String?) -> Void) -> any AudioSource
}

/// Finished clips waiting to be transcribed, or kept after a failed transcription for "Try
/// again" until the app quits. In memory only; the oldest go past `limit`.
struct DictationClips {
  static let limit = 10
  private(set) var order: [String] = []
  private var clips: [String: Data] = [:]

  mutating func add(_ id: String, _ pcm: Data) {
    clips[id] = pcm
    order.append(id)
    while order.count > Self.limit { clips[order.removeFirst()] = nil }
  }

  func get(_ id: String) -> Data? { clips[id] }

  mutating func remove(_ id: String) {
    clips[id] = nil
    order.removeAll { $0 == id }
  }
}

/// The app in front, for the dictation's history entry.
public struct FrontApp: Sendable, Equatable {
  public var bundleId: String
  public var name: String
  public init(bundleId: String, name: String) {
    self.bundleId = bundleId
    self.name = name
  }

  public static func current() -> FrontApp? {
    guard let app = NSWorkspace.shared.frontmostApplication else { return nil }
    return FrontApp(bundleId: app.bundleIdentifier ?? "", name: app.localizedName ?? "")
  }
}

/// What dictation needs from the outside world, so the server's handling runs in tests.
public struct DictationEnvironment: Sendable {
  public var accessibility: @Sendable () -> Bool
  public var promptAccessibility: @Sendable () -> Bool
  /// Posts ⌘V into the app in front; false without Accessibility.
  public var paste: @Sendable () async -> Bool
  public var frontApp: @Sendable () -> FrontApp?
  public var makeKeyTap: MakeKeyTap

  public typealias MakeKeyTap = @Sendable (
    _ onAction: @escaping @Sendable (KeyAction) -> Void, _ onStatus: @escaping @Sendable (KeyTapStatus) -> Void,
    _ log: @escaping @Sendable (String) -> Void
  ) -> any KeyTapping

  public init(
    accessibility: @escaping @Sendable () -> Bool, promptAccessibility: @escaping @Sendable () -> Bool,
    paste: @escaping @Sendable () async -> Bool, frontApp: @escaping @Sendable () -> FrontApp?,
    makeKeyTap: @escaping MakeKeyTap
  ) {
    self.accessibility = accessibility
    self.promptAccessibility = promptAccessibility
    self.paste = paste
    self.frontApp = frontApp
    self.makeKeyTap = makeKeyTap
  }

  public static var live: DictationEnvironment {
    DictationEnvironment(
      accessibility: { Accessibility.trusted },
      promptAccessibility: { Accessibility.prompt() },
      paste: { await Paster.pasteFromClipboard() },
      frontApp: { FrontApp.current() },
      makeKeyTap: { KeyTap(onAction: $0, onStatus: $1, log: $2) })
  }
}
